/* MO Fuel Refund: private, on-device receipt tracker for Missouri Form 4923-H.
   Everything is stored in this browser's IndexedDB on the phone. No network calls
   except loading the app's own files from the site it is installed from. */
'use strict';

const APP_VERSION = '1.3.6';

/* ---------------- Missouri rules ----------------
   Refund = Missouri tax rate on the purchase date minus the old 17-cent rate
   (Senate Bill 262, 2021). Rates from the DOR Motor Fuel Tax FAQ:
   Oct 1 2021 19.5c, Jul 1 2022 22c, Jul 1 2023 24.5c, Jul 1 2024 27c, Jul 1 2025 29.5c.
   Claim period = state fiscal year, July 1 - June 30.
   Filing window = July 1 - September 30 right after the fiscal year ends. */
const RATE_TABLE = [
  ['2021-10-01', 0.025],
  ['2022-07-01', 0.05],
  ['2023-07-01', 0.075],
  ['2024-07-01', 0.10],
  ['2025-07-01', 0.125],
];
const FUTURE_FROM = '2026-07-01';
const DEFAULT_FUTURE_RATE = 0.125;
const MYTAX_URL = 'https://mytax.mo.gov/rptp/portal/home/';
const FORM_URL = 'https://dor.mo.gov/forms/4923-H.pdf';
const FAQ_URL = 'https://dor.mo.gov/faq/taxation/business/motor-fuel.html';

/* ---------------- tiny helpers ---------------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const pad = (n) => String(n).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const money = (n) => (n == null || isNaN(n) ? '' : '$' + Number(n).toFixed(2));
const gal3 = (n) => (n == null || isNaN(n) ? '' : Number(n).toFixed(3));
const num = (v) => { if (v == null || v === '') return null; const n = parseFloat(String(v).replace(/[$,\s]/g, '')); return isNaN(n) ? null : n; };
const round2 = (n) => Math.round(n * 100 + Number.EPSILON) / 100;
const round3 = (n) => Math.round(n * 1000 + Number.EPSILON) / 1000;
function niceDate(s) {
  if (!s) return '';
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
function usDate(s) { if (!s) return ''; const [y, m, d] = s.split('-'); return `${m}/${d}/${y}`; }
function daysBetween(a, b) { const p = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); }; return Math.round((p(b) - p(a)) / 86400000); }
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}

/* ---------------- storage (IndexedDB) ---------------- */
const STORES = ['receipts', 'photos', 'vehicles', 'settings'];
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open('mo-fuel-refund', 1);
    r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode); const s = t.objectStore(store);
    const out = fn(s);
    t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
    t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
const getAll = (s) => tx(s, 'readonly', (st) => st.getAll());
const getOne = (s, id) => tx(s, 'readonly', (st) => st.get(id));
const putOne = (s, obj) => tx(s, 'readwrite', (st) => st.put(obj));
const delOne = (s, id) => tx(s, 'readwrite', (st) => st.delete(id));

/* ---------------- state ---------------- */
const state = { receipts: [], vehicles: [], settings: {}, view: 'receipts', editing: null };
async function loadAll() {
  state.receipts = await getAll('receipts');
  state.vehicles = (await getAll('vehicles')).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  const s = await getAll('settings');
  state.settings = Object.fromEntries(s.map((x) => [x.id, x.value]));
}
async function setSetting(id, value) { state.settings[id] = value; await putOne('settings', { id, value }); }
const futureRate = () => { const r = num(state.settings.futureRate); return r == null ? DEFAULT_FUTURE_RATE : r; };

/* ---------------- rules ---------------- */
function rateFor(date) {
  if (!date) return 0;
  if (date >= FUTURE_FROM) return futureRate();
  let r = 0; for (const [d, v] of RATE_TABLE) if (date >= d) r = v; return r;
}
function fyOf(date) { const y = +date.slice(0, 4), m = +date.slice(5, 7); return m >= 7 ? y + 1 : y; }
function fyInfo(Y) {
  return {
    Y, start: `${Y - 1}-07-01`, end: `${Y}-06-30`, fileFrom: `${Y}-07-01`, fileBy: `${Y}-09-30`,
    label: `July 1, ${Y - 1} – June 30, ${Y}`, short: `FY ${Y - 1}–${String(Y).slice(2)}`,
  };
}
function fyStatus(fy, today = todayStr()) {
  if (today <= fy.end) return 'collecting';
  if (today < fy.fileFrom) return 'upcoming';
  if (today <= fy.fileBy) return 'file-now';
  return 'closed';
}
const STATUS_TEXT = { collecting: 'Collecting receipts', upcoming: 'Filing opens soon', 'file-now': 'Filing is open', closed: 'Filing window closed' };

/* Form 4923-H worksheet wants Street, City, State, ZIP in separate columns. */
function splitAddress(a) {
  const out = { street: '', city: '', state: '', zip: '' };
  if (!a) return out;
  let s = a.trim();
  const z = s.match(/\b(\d{5})(-\d{4})?\s*$/); if (z) { out.zip = z[0].trim(); s = s.slice(0, z.index).trim(); }
  const st = s.match(/,?\s*\b(MO|MISSOURI|[A-Z]{2})\.?\s*,?$/i);
  if (st) { out.state = /^mi/i.test(st[1]) && st[1].length > 2 ? 'MO' : st[1].toUpperCase(); s = s.slice(0, st.index).trim(); }
  s = s.replace(/,\s*$/, '');
  const parts = s.split(',').map((x) => x.trim()).filter(Boolean);
  if (parts.length >= 2) { out.city = parts.pop(); out.street = parts.join(', '); }
  else out.street = parts[0] || '';
  return out;
}
const MAIL_TO = 'Taxation Division, PO Box 800, Jefferson City, MO 65105-0800';

/* ---------------- keeping station addresses consistent ----------------
   Addresses from earlier receipts are grouped into "places". A new address (read from a photo
   or typed) that matches a place is swapped for the spelling you've already used. */
const ADDR_WORDS = { DRIVE: 'DR', STREET: 'ST', ROAD: 'RD', AVENUE: 'AVE', AV: 'AVE', HIGHWAY: 'HWY', HIWAY: 'HWY', BOULEVARD: 'BLVD', LANE: 'LN',
  PARKWAY: 'PKWY', COURT: 'CT', PLACE: 'PL', CIRCLE: 'CIR', TERRACE: 'TER', TRAIL: 'TRL', ROUTE: 'RT', RTE: 'RT', SUITE: 'STE',
  NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW', MISSOURI: 'MO', SAINT: 'ST', MOUNT: 'MT', FORT: 'FT' };
function normAddr(a) {
  return String(a || '').toUpperCase().replace(/(\d{5})-\d{4}/g, '$1').replace(/[^A-Z0-9 ]+/g, ' ')
    .split(/\s+/).filter(Boolean).map((w) => ADDR_WORDS[w] || w).join(' ');
}
function bigrams(s) { const g = new Map(); const t = s.replace(/ /g, ''); for (let i = 0; i < t.length - 1; i++) { const k = t.slice(i, i + 2); g.set(k, (g.get(k) || 0) + 1); } return g; }
function dice(a, b) {
  if (!a || !b) return 0; if (a === b) return 1;
  const A = bigrams(a), B = bigrams(b); let inter = 0, na = 0, nb = 0;
  for (const v of A.values()) na += v; for (const v of B.values()) nb += v;
  for (const [k, v] of A) if (B.has(k)) inter += Math.min(v, B.get(k));
  return na + nb ? (2 * inter) / (na + nb) : 0;
}
function sameAddress(a, b) {
  const x = normAddr(a), y = normAddr(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const nx = (x.match(/^\d+/) || [])[0], ny = (y.match(/^\d+/) || [])[0];
  const zx = (x.match(/\b\d{5}\b(?!.*\b\d{5}\b)/) || [])[0], zy = (y.match(/\b\d{5}\b(?!.*\b\d{5}\b)/) || [])[0];
  // A slashed zero is often read as 8 ("2288" for 2200): with the same ZIP, count those numbers as equal.
  const z8 = (n) => n.replace(/8/g, '0');
  if (nx && ny && nx !== ny && !(zx && zy && zx === zy && z8(nx) === z8(ny))) return false; // different street numbers = different places
  if (zx && zy && zx !== zy) return false;            // different ZIPs = different places
  if (!(nx && ny)) return dice(x, y) >= 0.9;
  // Same house number: compare just the street names ("GRANVILLE DR" vs "GRANVILE DR"), so 100 Main St ≠ 100 Elm St.
  const sa = streetName(a), sb = streetName(b);
  // W Broadway and E Broadway are different places
  const dir = (s) => (s.match(/(?:^| )(N|S|E|W|NE|NW|SE|SW)(?= |$)/g) || []).map((x) => x.trim()).join(' ');
  if (dir(sa) && dir(sb) && dir(sa) !== dir(sb)) return false;
  // one may include the city when typed without commas ("2200 Granville Dr Wentzville")
  const d = sa && sb && (sa.startsWith(sb + ' ') || sb.startsWith(sa + ' ')) ? 1 : dice(sa, sb);
  return zx && zy ? d >= 0.6 : d >= 0.8;
}
function streetName(a) {
  const s = splitAddress(a).street || a;
  return normAddr(s).replace(/^\d+\s*/, '').replace(/\s+MO(\s+\d{5})?$/, '').replace(/\s+\d{5}$/, '');
}
function mostCommon(map) { let best = null, n = -1; for (const [k, v] of map) if (v > n) { best = k; n = v; } return best; }
function knownPlaces(excludeId) {
  const places = [];
  const rs = state.receipts.filter((r) => r.address && r.id !== excludeId).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  for (const r of rs) {
    let p = places.find((pl) => sameAddress(pl.rep, r.address));
    if (!p) { p = { rep: r.address, variants: new Map(), stations: new Map(), ids: [] }; places.push(p); }
    p.variants.set(r.address, (p.variants.get(r.address) || 0) + 1);
    if (r.station) p.stations.set(r.station, (p.stations.get(r.station) || 0) + 1);
    p.ids.push(r.id);
  }
  for (const p of places) { p.address = mostCommon(p.variants); p.station = mostCommon(p.stations) || ''; p.count = p.ids.length; }
  return places;
}
function matchPlace(address, excludeId) {
  if (!address) return null;
  return knownPlaces(excludeId).find((p) => sameAddress(p.address, address) || [...p.variants.keys()].some((v) => sameAddress(v, address))) || null;
}

function receiptIssues(r) {
  const out = [];
  if (!r.date) out.push('date');
  if (!r.vehicleId || !state.vehicles.find((v) => v.id === r.vehicleId)) out.push('vehicle');
  if (!(r.gallons > 0)) out.push('gallons');
  if (!r.station) out.push('station name');
  if (!r.address) out.push('station address');
  else {
    const a = splitAddress(r.address);
    if (!a.street || !a.city || !a.zip) out.push('full station address (street, city, ZIP)');
  }
  return out;
}

/* ---------------- OCR (on-device, Tesseract) ---------------- */
let ocrWorkerP = null;
function getOcrWorker(onProgress) {
  if (!ocrWorkerP) {
    const base = new URL('ocr', location.href).href;
    ocrWorkerP = Tesseract.createWorker('eng', 1, {
      workerPath: base + '/worker.min.js',
      corePath: base,
      langPath: base,
      workerBlobURL: false,
      gzip: true,
      logger: (m) => ocrWorkerP && ocrWorkerP._cb && ocrWorkerP._cb(m),
    }).catch((e) => { ocrWorkerP = null; throw e; });
  }
  ocrWorkerP._cb = onProgress;
  return ocrWorkerP;
}
async function prepForOcr(blob, crop, adaptive) {
  const img = await blobToImage(blob);
  const scale = Math.min(1, 3000 / Math.max(img.width, img.height)); // more detail helps narrow receipts in big photos
  let c = document.createElement('canvas');
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  let g = c.getContext('2d'); g.drawImage(img, 0, 0, c.width, c.height);
  if (crop) {
    // Receipts photographed on lined notebook paper: keep only the widest band of columns with no blue ruled lines
    // (the receipt), so handwriting beside it isn't read as part of it.
    const W = c.width, H = c.height, d0 = g.getImageData(0, 0, W, H).data;
    const clean = [];
    for (let x = 0; x < W; x++) {
      let n = 0;
      for (let y = 0; y < H; y += 2) { const i = (y * W + x) * 4; if (d0[i + 2] - d0[i] > 45 && d0[i + 2] - d0[i + 1] > 15) n++; }
      clean.push(n / (H / 2) < 0.004);
    }
    let best = null, cur = -1;
    for (let x = 0; x <= W; x++) {
      if (x < W && clean[x]) { if (cur < 0) cur = x; }
      else if (cur >= 0) { if (!best || x - 1 - cur > best[1] - best[0]) best = [cur, x - 1]; cur = -1; }
    }
    if (best && best[1] - best[0] >= W * 0.2 && best[1] - best[0] <= W * 0.95) {
      const pad = Math.round(W * 0.01), x0 = best[0] + pad, cw = best[1] - pad - x0 + 1;
      const c2 = document.createElement('canvas'); c2.width = cw; c2.height = H;
      c2.getContext('2d').drawImage(c, x0, 0, cw, H, 0, 0, cw, H);
      c = c2; g = c.getContext('2d');
    }
  }
  const px = g.getImageData(0, 0, c.width, c.height); const d = px.data;
  if (adaptive) {
    // Faded thermal print: compare each pixel with its own neighborhood, so faint gray digits turn solid black.
    const W = c.width, H = c.height, n = W * H, Y = new Float32Array(n);
    for (let i = 0; i < n; i++) Y[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    const S = new Float64Array((W + 1) * (H + 1)); // running sums for fast neighborhood averages
    for (let y = 0; y < H; y++) { let s = 0; for (let x = 0; x < W; x++) { s += Y[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + s; } }
    const r = Math.max(8, Math.round(W / 30));
    for (let y = 0; y < H; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(H - 1, y + r);
      for (let x = 0; x < W; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(W - 1, x + r);
        const sum = S[(y1 + 1) * (W + 1) + x1 + 1] - S[y0 * (W + 1) + x1 + 1] - S[(y1 + 1) * (W + 1) + x0] + S[y0 * (W + 1) + x0];
        const v = Y[y * W + x] < (sum / ((x1 - x0 + 1) * (y1 - y0 + 1))) * 0.85 ? 0 : 255;
        const o = (y * W + x) * 4; d[o] = d[o + 1] = d[o + 2] = v;
      }
    }
    g.putImageData(px, 0, 0);
    return c;
  }
  for (let i = 0; i < d.length; i += 4) {
    let y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    y = (y - 128) * 1.5 + 128; // boost contrast for faded thermal paper
    y = y < 0 ? 0 : y > 255 ? 255 : y;
    d[i] = d[i + 1] = d[i + 2] = y;
  }
  g.putImageData(px, 0, 0);
  return c;
}

const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const BRANDS = [
  ["CASEY", "Casey's"], ['QUIKTRIP', 'QuikTrip'], ['QUIK TRIP', 'QuikTrip'], ['PHILLIPS 66', 'Phillips 66'], ['PHILLIPS', 'Phillips 66'],
  ['MFA OIL', 'MFA Oil'], ['BREAK TIME', 'Break Time'], ['CONOCO', 'Conoco'], ['SHELL', 'Shell'], ['EXXON', 'Exxon'], ['MOBIL', 'Mobil'],
  ['SINCLAIR', 'Sinclair'], ['CITGO', 'Citgo'], ['MARATHON', 'Marathon'], ['VALERO', 'Valero'], ['MURPHY', 'Murphy USA'],
  ["SAM'S", "Sam's Club"], ['SAMS CLUB', "Sam's Club"], ['WALMART', 'Walmart'], ['WAL-MART', 'Walmart'], ['COSTCO', 'Costco'],
  ['HY-VEE', 'Hy-Vee'], ['HYVEE', 'Hy-Vee'], ['SCHNUCK', 'Schnucks'], ['DIERBERG', 'Dierbergs'], ['KUM & GO', 'Kum & Go'], ['KUM&GO', 'Kum & Go'],
  ["LOVE'S", "Love's"], ['LOVES TRAVEL', "Love's"], ['PILOT', 'Pilot'], ['FLYING J', 'Flying J'], ['SPEEDWAY', 'Speedway'], ['CIRCLE K', 'Circle K'],
  ['MOTOMART', 'MotoMart'], ['FAST LANE', 'Fastlane'], ['FASTLANE', 'Fastlane'], ['ZX ', 'ZX'], ['KWIK', 'Kwik'], ['BUC-EE', "Buc-ee's"],
  ['MAVERIK', 'Maverik'], ['7-ELEVEN', '7-Eleven'], ['BP ', 'BP'], ['SUNOCO', 'Sunoco'], ['ON THE RUN', 'On The Run'], ['GATE', 'Gate'],
  ['CIRCLEK', 'Circle K'], ['INNER CIRCLE', 'Circle K'], ['CIRCLE ', 'Circle K'], // Circle K, when the "K" is misread
];

function parseReceipt(text) {
  const out = {};
  const raw = text.replace(/\r/g, '');
  // Many receipt printers slash their zeros (Ø), which the reader sees as O, @ or Ø. Inside number-like words, treat those as 0.
  const zeroFix = (line) => line.split(/(\s+)/).map((tok) => (/\d/.test(tok) && /^[\dOoØ@$.,:\/\-#]+$/.test(tok) ? tok.replace(/[OoØ@]/g, '0') : tok)).join('');
  const lines = raw.split('\n').map((s) => zeroFix(s.replace(/\s+/g, ' ').trim())).filter(Boolean);
  const U = lines.join('\n').toUpperCase();
  const today = todayStr();
  const fix = (s) => s.replace(/,/g, '.');

  // --- date ---
  const dates = [];
  const validDate = (y, m, d) => {
    y = +y; m = +m; d = +d; if (y < 100) y += 2000;
    if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2021) return null;
    const s = `${y}-${pad(m)}-${pad(d)}`;
    return s > today ? null : s;
  };
  // A slashed 0 is also often read as 8 ("87/23/2826" for 07/23/2026): if a date is impossible, try 8 -> 0.
  const variants = (s) => { const v = new Set([s, s.replace(/8/g, '0')]); for (let i = 0; i < s.length; i++) if (s[i] === '8') v.add(s.slice(0, i) + '0' + s.slice(i + 1)); return [...v]; };
  const tryDate = (y, m, d, idx) => {
    let s = validDate(y, m, d);
    if (!s) outer: for (const yy of variants(String(y))) for (const mm of variants(String(m))) for (const dd of variants(String(d))) { s = validDate(yy, mm, dd); if (s) break outer; }
    if (s) dates.push([idx, s]);
  };
  let m;
  // also handles a date run into the time with no space: "7/23/202617:51"
  const r1 = /(?:^|[^\d])(\d{1,2}) ?[\/\-.] ?(\d{1,2}) ?[\/\-.] ?(2\d{3}|\d{2}(?!\d))/g; // "10/ 20/2026" too
  while ((m = r1.exec(U))) tryDate(m[3], m[1], m[2], m.index);
  const r2 = /\b(20\d{2})[\/\-.](\d{1,2})[\/\-.](\d{1,2})\b/g;
  while ((m = r2.exec(U))) tryDate(m[1], m[2], m[3], m.index);
  const r3 = /\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\.?\s*(\d{1,2}),?\s*(\d{4}|\d{2})\b/g;
  while ((m = r3.exec(U))) tryDate(m[3], MONTHS[m[1]], m[2], m.index);
  const r4 = /\b(\d{1,2})[\s\-]?(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*[\s\-,]*(\d{4}|\d{2})\b/g;
  while ((m = r4.exec(U))) tryDate(m[3], MONTHS[m[2]], m[1], m.index);
  // Many receipts print the date twice: go with the date read most often (ties: the first one printed).
  if (dates.length) {
    dates.sort((a, b) => a[0] - b[0]);
    const votes = new Map(); for (const [, s] of dates) votes.set(s, (votes.get(s) || 0) + 1);
    out.date = dates.reduce((best, [, s]) => (votes.get(s) > votes.get(best) ? s : best), dates[0][1]);
  }

  // --- gallons ---
  // Strongest first: "20.432 Gallons @ $5.749/Gal" (Circle K and many others) gives both numbers at once.
  const galCands = []; const priceCands = [];
  const both = /(\d{1,3}[.,]\d{1,3})\s*(?:GALLONS|GALLON|GALS|GAL|G)\b\.?\s*[@X]\s*\$?\s*(\d[.,]\d{2,3})/g;
  while ((m = both.exec(U))) { galCands.push(+fix(m[1])); priceCands.push(+fix(m[2])); }
  // "12.345 GAL" / "12.345G": number right before the unit
  const kw2 = /(\d{1,3}[.,]\d{2,3})\s*(GALLONS|GALLON|GALS|GAL|G)\b/g;
  while ((m = kw2.exec(U))) galCands.push(+fix(m[1]));
  // "REGULAR 6.810G" with the G misread as 6 ("6.8106")
  // (any line without a price on it, since the fuel name itself is often misread: "FEGULAR")
  for (const line of U.split('\n')) {
    if (/\$|PRICE|\/|TOTAL|@/.test(line)) continue;
    const g = line.match(/(?:^|\s)(\d{1,3}[.,]\d{3})[6G](?!\d)/);
    if (g) galCands.push(+fix(g[1]));
  }
  // "GALLONS 12.345" / "VOLUME: 12.345": unit word, then the number (but never across "@" or "$", which start a price)
  const kw1 = /(GALLONS|GALLON|GALS|GAL|VOLUME|VOL|QTY|QUANTITY)\b[^0-9\n@$]{0,12}(\d{1,3}[.,]\d{1,3})/g;
  while ((m = kw1.exec(U))) {
    const before = U[m.index - 1] || ' ';
    if (before === '/') continue; // "$3.19/GAL" is a price
    galCands.push(+fix(m[2]));
  }
  const gals = galCands.filter((g) => g >= 0.2 && g <= 300);
  if (gals.length) out.gallons = gals[0];

  // --- price per gallon ---
  const p2 = /\$?\s*(\d[.,]\d{2,3})\s*\/\s*(GAL|G)\b/g;
  while ((m = p2.exec(U))) priceCands.push(+fix(m[1]));
  const p1 = /(PRICE\s*\/?\s*GAL|PRICE\s*\/?\s*G|PPG|UNIT PRICE|PRICE|PR\/G|\$\/G)\b[^0-9\n]{0,8}(\d[.,]\d{2,3})/g;
  while ((m = p1.exec(U))) priceCands.push(+fix(m[2]));
  const p3 = /@\s*\$?\s*(\d[.,]\d{2,3})/g;
  while ((m = p3.exec(U))) priceCands.push(+fix(m[1]));
  const prices = priceCands.filter((p) => p >= 1 && p <= 9.99);
  if (prices.length) out.price = prices[0];

  // --- total ---
  const totals = [];
  for (const line of U.split('\n')) {
    if (!/TOTAL|SALE|AMOUNT|AMT|FUEL|PURCHASE|CREDIT|DEBIT|VISA|MASTERCARD|USD|PAID/.test(line)) continue;
    if (/TAX\b/.test(line) && !/TOTAL/.test(line)) continue;
    const mm = line.match(/\$?\s*\d{1,4}[.,]\d{2}(?!\d)/g) || [];
    for (const v of mm) { const n = +fix(v.replace(/[$\s]/g, '')); if (n >= 1 && n <= 600) totals.push(n); }
  }
  if (totals.length) out.total = Math.max(...totals);

  // --- reconcile numbers ---
  // Prefer the first gallons/price/total combination that agrees (gallons x price = total, allowing for small discounts).
  const agrees = (g, p, t) => Math.abs(g * p - t) <= Math.max(0.06, t * 0.03);
  const exact = (g, p, t) => Math.abs(g * p - t) <= 0.015;   // matches to the cent
  // Slashed zeros read as 8: "6.818" may really be 6.810
  const zv = (n, dec) => { const s = n.toFixed(dec); const v = new Set([s.replace(/8/g, '0')]); for (let i = 0; i < s.length; i++) if (s[i] === '8') v.add(s.slice(0, i) + '0' + s.slice(i + 1)); v.delete(s); return [...v].map(Number); };
  let matched = false;
  const tryCombos = (gs, ps, ok) => {
    for (const g of gs) for (const p of ps) {
      const t = totals.find((x) => ok(g, p, x));
      if (t != null) { out.gallons = g; out.price = p; out.total = t; return true; }
    }
    return false;
  };
  const galsAlt = [...new Set(gals.flatMap((g) => zv(g, 3)))], pricesAlt = [...new Set(prices.flatMap((p) => zv(p, 3)))];
  matched = tryCombos(gals, prices, exact)
    || tryCombos([...gals, ...galsAlt], [...prices, ...pricesAlt], exact)
    || tryCombos(gals, prices, agrees);
  out._agree = matched;
  if (!matched) {
    if (out.gallons == null && out.total != null && out.price != null) out.gallons = round3(out.total / out.price);
    if (out.price == null && out.total != null && out.gallons) {
      const p = out.total / out.gallons; if (p >= 1 && p <= 9.99) out.price = Math.round(p * 1000) / 1000;
    }
    if (out.total == null && out.gallons != null && out.price != null) out.total = round2(out.gallons * out.price);
  }

  // --- address ---
  // City + state + ZIP. Missouri ZIPs are 63xxx-65xxx; the city may run into "MO" ("WentzvilleMO 63385").
  const cityZipRe = /([A-Za-z][A-Za-z .'-]*?)\s*,?\s*(?:MO|M0|MISSOURI)\.?,?\s*(6[3-5]\d{3})(?:-\d{4})?(?!\d)/i;
  const cityLooseRe = /([A-Za-z][A-Za-z .'-]*?),?\s+(?:MO|M0|MISSOURI)\b\.?/i;
  const cityMdRe = /([A-Za-z][A-Za-z .'-]*?)\s*,\s*MD\b/i; // "MO" misread as "MD": only trusted with a Missouri ZIP on the next line
  let cityIdx = lines.findIndex((l) => cityZipRe.test(l));
  let cityPart = '';
  if (cityIdx >= 0) { const c = lines[cityIdx].match(cityZipRe); cityPart = `${titleCase(c[1].replace(/[\s,]+$/, '').trim())}, MO ${c[2]}`; }
  else {
    // ZIP printed on the next line, possibly misread ("BS262" for 65262)
    const nextZip = (i) => (lines[i + 1] || '').split(' ').map(zipFix).find(Boolean);
    cityIdx = lines.findIndex((l) => cityLooseRe.test(l));
    let cm = cityIdx >= 0 ? lines[cityIdx].match(cityLooseRe) : null;
    if (!cm) { cityIdx = lines.findIndex((l, i) => cityMdRe.test(l) && nextZip(i)); cm = cityIdx >= 0 ? lines[cityIdx].match(cityMdRe) : null; }
    if (cm) {
      cityPart = `${titleCase(cm[1].trim())}, MO`;
      const zip = nextZip(cityIdx);
      if (zip) cityPart += ' ' + zip;
    }
  }
  let streetIdx = -1, street = '';
  if (cityIdx >= 0) {
    for (let i = cityIdx; i >= Math.max(0, cityIdx - 2); i--) {
      const s = lines[i].match(/\b\d{1,6}\s+[A-Za-z][A-Za-z0-9 .'-]{2,}/);
      if (s && !/(MO|MISSOURI)\s*\d{5}/i.test(s[0])) {
        // drop stray lowercase bits picked up next to an ALL-CAPS receipt line ("3259 COUNTY ROAD 2 y")
        const toks = s[0].trim().split(' ');
        const wordy = toks.filter((t) => /[A-Za-z]/.test(t));
        if (wordy.filter((t) => !/[a-z]/.test(t)).length > wordy.length / 2) while (toks.length > 2 && /[a-z]/.test(toks[toks.length - 1])) toks.pop();
        street = titleCase(toks.join(' ')).replace(/\b([NSEW])\1\b/gi, (x) => x[0].toUpperCase()); streetIdx = i; break; // "Ww" -> "W"
      }
    }
    if (cityPart.replace(/,? MO.*/, '').length >= 2) out.address = [street, cityPart].filter(Boolean).join(', ');
  } else {
    streetIdx = lines.findIndex((l) => /^\d{2,6}\s+[A-Za-z0-9 .]+\b(ST|AVE|RD|HWY|DR|BLVD|LN|PKWY|WAY|STREET|ROAD|HIGHWAY|ROUTE|RT|US)\b/i.test(l));
    if (streetIdx >= 0) out.address = titleCase(lines[streetIdx]);
  }

  // --- station ---
  for (const [k, name] of BRANDS) {
    if (U.includes(k)) {
      const line = lines.find((l) => l.toUpperCase().includes(k)) || name;
      const store = line.match(/#\s*\d{2,6}/);
      out.station = store ? `${name} ${store[0].replace(/\s+/g, '')}` : name;
      break;
    }
  }
  if (!out.station) {
    // The station's name is normally printed just above its street address. Leave it blank rather than guess from noise.
    const above = streetIdx > 0 ? lines[streetIdx - 1] : '';
    const name = above.replace(/\b\d{4,}\b/g, '').replace(/[^A-Za-z0-9&#' .-]/g, '').trim();
    if (/[A-Za-z]{3,}/.test(name) && !/RECEIPT|WELCOME|THANK|ORDER|DATE|TIME/i.test(name)) out.station = titleCase(name).slice(0, 60);
  }

  if (/DIESEL/.test(U)) out.fuel = 'diesel';
  else if (/UNLEAD|UNL\b|REGULAR|PREMIUM|SUPER|E10|E15|E85|MIDGRADE|PLUS/.test(U)) out.fuel = 'gasoline';
  return out;
}
/* A Missouri ZIP (63xxx-65xxx) that the reader may have garbled: S->5, B->8/6, O/Ø/@->0, I/l->1, Z->2, G->6. */
function zipFix(tok) {
  if (!tok || tok.length !== 5 || !/^[\dSBOØ@IlZG]{5}$/i.test(tok) || (tok.match(/\d/g) || []).length < 3) return null;
  let z = tok.toUpperCase().replace(/S/g, '5').replace(/[OØ@]/g, '0').replace(/[IL]/g, '1').replace(/Z/g, '2').replace(/G/g, '6').replace(/B/g, '8');
  if (z[0] !== '6') z = '6' + z.slice(1);                    // every Missouri ZIP starts with 6
  if (!/[345]/.test(z[1])) return null;                      // ...and then 3, 4 or 5
  return z;
}
function titleCase(s) {
  return s.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase())
    .replace(/\b(Mo|Us|Hwy|Nw|Ne|Sw|Se|N|S|E|W)\b/g, (w) => (w.length <= 2 ? w.toUpperCase() : w))
    .replace(/'S\b/g, "'s");
}

/* ---------------- images ---------------- */
function blobToImage(blob) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(blob); const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Could not open that image')); };
    img.src = url;
  });
}
async function compressPhoto(file) {
  const img = await blobToImage(file);
  const scale = Math.min(1, 1800 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob((b) => res(b || file), 'image/jpeg', 0.72));
}
const urlCache = new Map();
async function photoURL(photoId) {
  if (!photoId) return null;
  if (urlCache.has(photoId)) return urlCache.get(photoId);
  const p = await getOne('photos', photoId);
  if (!p) return null;
  const u = URL.createObjectURL(p.blob); urlCache.set(photoId, u); return u;
}

/* ---------------- navigation ---------------- */
const TITLES = { receipts: 'Receipts', edit: 'Receipt', claims: 'Claims', settings: 'Settings' };
function show(view) {
  state.view = view;
  for (const v of ['receipts', 'edit', 'claims', 'settings']) $('#view-' + v).hidden = v !== view;
  $('#title').textContent = TITLES[view];
  $$('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.view === view || (view === 'edit' && b.dataset.view === 'receipts')));
  if (view === 'receipts') renderReceipts();
  if (view === 'claims') renderClaims();
  if (view === 'settings') renderSettings();
  window.scrollTo(0, 0);
}

/* ---------------- receipts list ---------------- */
function vehicleName(id) { const v = state.vehicles.find((x) => x.id === id); return v ? v.name : 'No vehicle'; }
function renderBanner() {
  const el = $('#banner'); const today = todayStr(); const parts = [];
  if (!state.vehicles.length) parts.push(`<div class="banner warn"><b>Start here: add your vehicle</b>Go to Settings → Add vehicle. You'll need its VIN for the claim.</div>`);
  const fys = [...new Set(state.receipts.map((r) => fyOf(r.date)).filter(Boolean))];
  for (const Y of fys.sort()) {
    const fy = fyInfo(Y); const st = fyStatus(fy, today);
    const filed = (state.settings.filed || {})[Y];
    if (filed) continue;
    const left = daysBetween(today, fy.fileBy);
    if (st === 'file-now') parts.push(`<div class="banner ${left <= 21 ? 'bad' : 'ok'}"><b>Time to file: ${esc(fy.label)}</b>The state is accepting claims now. Deadline: September 30, ${Y} (${left} day${left === 1 ? '' : 's'} left). Open the Claims tab.</div>`);
    else if (st === 'upcoming' || (st === 'collecting' && daysBetween(today, fy.end) <= 14)) parts.push(`<div class="banner ok"><b>Filing opens July 1, ${Y}</b>for receipts from ${esc(fy.label)}. Deadline September 30, ${Y}.</div>`);
  }
  el.innerHTML = parts.join('');
}
async function renderReceipts() {
  renderBanner();
  const list = $('#receipt-list');
  if (!state.receipts.length) {
    list.innerHTML = `<div class="empty"><p><b>No receipts yet.</b></p><ol>
      <li>Add your vehicle in <b>Settings</b>.</li>
      <li>Each time you buy gas, tap <b>Snap a receipt</b>.</li>
      <li>Check the filled-in numbers and tap <b>Save</b>.</li>
      <li>From July 1 to September 30, open <b>Claims</b> to file.</li></ol></div>`;
    return;
  }
  const sorted = [...state.receipts].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));
  let html = ''; let lastFY = null;
  for (const r of sorted) {
    const Y = r.date ? fyOf(r.date) : 'none';
    if (Y !== lastFY) { html += `<div class="fy-head">${Y === 'none' ? 'No date' : esc(fyInfo(Y).label)}</div>`; lastFY = Y; }
    const issues = receiptIssues(r);
    const refund = r.gallons ? round2(r.gallons * rateFor(r.date)) : null;
    html += `<div class="rcpt" data-id="${esc(r.id)}">
      ${r.photoId ? `<img data-photo="${esc(r.photoId)}" alt="">` : '<div class="noimg">🧾</div>'}
      <div class="info"><div class="l1">${esc(r.station || 'Unknown station')}</div>
        <div class="l2">${esc(niceDate(r.date))} · ${r.gallons ? gal3(r.gallons) + ' gal' : '? gal'} · ${esc(vehicleName(r.vehicleId))}</div>
        ${issues.length ? `<div class="flag">⚠ Missing: ${esc(issues.join(', '))}</div>` : ''}</div>
      <div class="amt">${refund != null ? money(refund) : ''}</div></div>`;
  }
  list.innerHTML = html;
  for (const img of $$('img[data-photo]', list)) photoURL(img.dataset.photo).then((u) => { if (u) img.src = u; });
  $$('.rcpt', list).forEach((el) => el.addEventListener('click', () => openEdit(state.receipts.find((r) => r.id === el.dataset.id))));
}

/* ---------------- edit / add receipt ---------------- */
function fillVehicleSelect(sel, chosen) {
  sel.innerHTML = (state.vehicles.length ? '' : '<option value="">Add a vehicle in Settings first</option>') +
    state.vehicles.map((v) => `<option value="${esc(v.id)}">${esc(v.name)}${v.vin ? ' · …' + esc(v.vin.slice(-6)) : ''}</option>`).join('');
  if (chosen) sel.value = chosen;
}
let pendingPhoto = null; // Blob not yet saved
async function openEdit(r, photoBlob, ocrSource) {
  const isNew = !r;
  r = r || { id: uid(), date: todayStr(), vehicleId: state.settings.lastVehicle || (state.vehicles[0] && state.vehicles[0].id) || '' };
  state.editing = { ...r, isNew };
  pendingPhoto = photoBlob || null;
  const f = $('#edit-form');
  f.reset();
  $$('input,select', f).forEach((i) => i.classList.remove('auto', 'missing'));
  fillVehicleSelect(f.vehicleId, r.vehicleId);
  f.date.value = r.date || '';
  f.gallons.value = r.gallons != null ? gal3(r.gallons) : '';
  f.price.value = r.price != null ? r.price : '';
  f.total.value = r.total != null ? r.total.toFixed(2) : '';
  f.station.value = r.station || '';
  f.address.value = r.address || '';
  f.notes.value = r.notes || '';
  $('#edit-delete').hidden = isNew;
  $('#ocr-status').hidden = true;
  fillPlaceLists(r.id);
  $('#addr-hint').hidden = true;
  const url = photoBlob ? URL.createObjectURL(photoBlob) : await photoURL(r.photoId);
  $('#edit-photo-wrap').hidden = !url;
  $('#edit-rescan').hidden = !url;
  if (url) $('#edit-photo').src = url;
  updateEstimate();
  show('edit');
  if (photoBlob) runOcr(photoBlob); // same copy "Read photo again" uses, so both give the same result
}
function updateEstimate() {
  const f = $('#edit-form');
  const g = num(f.gallons.value); const d = f.date.value;
  if (!g || !d) { $('#edit-estimate').textContent = ''; return; }
  const rate = rateFor(d);
  const fy = fyInfo(fyOf(d));
  $('#edit-estimate').textContent = rate
    ? `Refund for this receipt: about ${money(g * rate)} (${(rate * 100).toFixed(1)}¢ × ${gal3(g)} gal). Claim period ${fy.label}.`
    : 'Purchases before October 1, 2021 are not eligible.';
  ['date', 'gallons', 'station', 'address'].forEach((n) => f[n].classList.toggle('missing', !f[n].value.trim()));
}
function uniquePlaceForStation(station, excludeId) {
  const s = normAddr(station);
  if (!s) return null;
  const hits = knownPlaces(excludeId).filter((p) => p.station && normAddr(p.station) === s);
  return hits.length === 1 ? hits[0] : null;
}
function fillPlaceLists(excludeId) {
  const places = knownPlaces(excludeId);
  $('#dl-stations').innerHTML = [...new Set(places.map((p) => p.station).filter(Boolean))].map((s) => `<option value="${esc(s)}">`).join('');
  $('#dl-addresses').innerHTML = places.map((p) => `<option value="${esc(p.address)}">${esc(p.station)}</option>`).join('');
}
/* While typing: offer the saved spelling of a matching address, or the address for a station used at only one place. */
function checkAddressHint() {
  const f = $('#edit-form'); const hint = $('#addr-hint'); const id = state.editing && state.editing.id;
  const addr = f.address.value.trim(); let place = null, msg = '';
  if (addr) {
    place = matchPlace(addr, id);
    if (place && place.address === addr && (!place.station || place.station === f.station.value.trim())) place = null;
    if (place) msg = 'You saved this station before as:';
  } else if (f.station.value.trim()) {
    place = uniquePlaceForStation(f.station.value, id);
    if (place) msg = `Address you used for ${place.station}:`;
  }
  if (!place) { hint.hidden = true; return; }
  hint.innerHTML = `${esc(msg)} <b>${esc(place.station ? place.station + ', ' : '')}${esc(place.address)}</b> `;
  const use = document.createElement('button'); use.type = 'button'; use.className = 'linkbtn'; use.textContent = 'Use that';
  use.onclick = () => { f.address.value = place.address; if (place.station) f.station.value = place.station; hint.hidden = true; updateEstimate(); };
  hint.appendChild(use); hint.hidden = false;
}
async function runOcr(blob) {
  const st = $('#ocr-status');
  st.hidden = false; st.className = 'ocr-status'; st.textContent = 'Reading the receipt on your phone… (the first time takes longer)';
  try {
    if (typeof Tesseract === 'undefined') throw new Error('Reader not loaded');
    let phase = 'Reading the receipt';
    const worker = await getOcrWorker((m) => {
      if (m.status === 'recognizing text') st.textContent = `${phase}… ${Math.round(m.progress * 100)}%`;
      else if (m.status) st.textContent = 'Getting ready to read… ' + (m.progress ? Math.round(m.progress * 100) + '%' : '');
    });
    const { data } = await worker.recognize(await prepForOcr(blob));
    if (!state.editing) return;
    let text = data.text;
    let p = parseReceipt(text);
    // If anything is missing or doubtful, take more looks at the photo prepared differently, and keep the best of each field.
    // Look 2: cropped to the receipt, faint print darkened. Look 3: cropped only.
    const split = (a) => { if (!a) return {}; const m = a.match(/^(\d[^,]*),\s*(.*)$/); return m ? { street: m[1], city: m[2] } : /^\d/.test(a) ? { street: a } : { city: a }; };
    const needMore = (q) => ['date', 'gallons', 'price', 'total'].some((k) => q[k] == null) || !q._agree || !/^\d.*\b6[3-5]\d{3}\b/.test(q.address || '');
    const texts = [text];
    for (const [crop, adaptive] of [[true, true], [true, false]]) {
      if (!needMore(p)) break;
      phase = 'Taking a closer look';
      const more = await worker.recognize(await prepForOcr(blob, crop, adaptive));
      if (!state.editing) return;
      texts.push(more.data.text);
      const p2 = parseReceipt(more.data.text), all = parseReceipt(texts.join('\n'));
      const merged = { ...p2, ...p };                      // earlier reads win; later ones fill gaps
      if (all._agree && !p._agree) { merged.gallons = all.gallons; merged.price = all.price; merged.total = all.total; merged._agree = true; }
      // address: the street from whichever read has one, and the city with a ZIP if any read has it
      const a = split(p.address), b = split(p2.address);
      const street = a.street || b.street;
      const city = (a.city && /\d{5}/.test(a.city)) || !b.city ? a.city : b.city;
      if (street || city) merged.address = [street, city].filter(Boolean).join(', ');
      if (!p.date && all.date) merged.date = all.date;
      p = merged;
    }
    text = texts.join('\n----\n');
    delete p._agree;
    state.editing.ocrText = text;
    const f = $('#edit-form'); const got = [];
    const setF = (name, val, label) => {
      if (val == null || val === '') return;
      f[name].value = val; f[name].classList.add('auto'); got.push(label);
    };
    if (p.date) setF('date', p.date, 'date');
    if (p.gallons != null) setF('gallons', gal3(p.gallons), 'gallons');
    if (p.price != null) setF('price', p.price, 'price');
    if (p.total != null) setF('total', p.total.toFixed(2), 'total');
    // Use the same spelling as earlier receipts from this station, if there are any.
    const read = { station: p.station, address: p.address };
    let place = p.address ? matchPlace(p.address, state.editing.id) : null;
    if (!place && !p.address && p.station) place = uniquePlaceForStation(p.station, state.editing.id);
    if (place) { p.address = place.address; if (place.station) p.station = place.station; }
    if (p.station) setF('station', p.station, 'station');
    if (p.address) setF('address', p.address, 'address');
    if (p.fuel) {
      const match = state.vehicles.filter((v) => v.fuel === p.fuel);
      const cur = state.vehicles.find((v) => v.id === f.vehicleId.value);
      if (match.length === 1 && (!cur || cur.fuel !== p.fuel)) { f.vehicleId.value = match[0].id; f.vehicleId.classList.add('auto'); }
    }
    updateEstimate();
    st.className = 'ocr-status ' + (got.length ? 'done' : 'err');
    st.textContent = got.length
      ? `Filled in: ${got.join(', ')} (shaded blue). Please check them against the photo, and type anything missing.`
      : "Couldn't read this one. Type the details in by hand. Tip: lay the receipt flat in good light.";
    const changed = place && (read.address !== place.address || (place.station && read.station !== place.station));
    if (changed) {
      const note = document.createElement('div'); note.className = 'match-note';
      note.innerHTML = `📍 Matched a station you've used before (${place.count} receipt${place.count === 1 ? '' : 's'}), so the name and address are written the same way. `;
      const undo = document.createElement('button'); undo.type = 'button'; undo.className = 'linkbtn'; undo.textContent = 'Undo';
      undo.onclick = () => { f.station.value = read.station || ''; f.address.value = read.address || ''; note.remove(); updateEstimate(); checkAddressHint(); };
      note.appendChild(undo); st.appendChild(note);
    }
    checkAddressHint();
  } catch (e) {
    console.error(e);
    st.className = 'ocr-status err';
    st.textContent = 'The receipt reader is not available right now (' + e.message + '). You can type the details in by hand.';
  }
}
async function saveEdit(ev) {
  ev.preventDefault();
  const f = $('#edit-form'); const e = state.editing; if (!e) return;
  const gallons = num(f.gallons.value);
  if (!f.date.value) return toast('Please enter the date.');
  if (!(gallons > 0)) return toast('Please enter the gallons.');
  if (!f.vehicleId.value) return toast('Please add a vehicle in Settings first.');
  const r = {
    id: e.id, createdAt: e.createdAt || Date.now(), updatedAt: Date.now(),
    date: f.date.value, vehicleId: f.vehicleId.value, gallons: round3(gallons),
    price: num(f.price.value), total: num(f.total.value),
    station: f.station.value.trim(), address: f.address.value.trim(), notes: f.notes.value.trim(),
    photoId: e.photoId || null, ocrText: e.ocrText || null,
  };
  const dup = state.receipts.find((x) => x.id !== r.id && x.date === r.date && Math.abs((x.gallons || 0) - r.gallons) < 0.002);
  if (dup && !confirm('You already have a receipt for this date with the same gallons. Save anyway?')) return;
  if (pendingPhoto) {
    const pid = r.photoId || uid();
    await putOne('photos', { id: pid, blob: pendingPhoto });
    urlCache.delete(pid);
    r.photoId = pid; pendingPhoto = null;
  }
  await putOne('receipts', r);
  await setSetting('lastVehicle', r.vehicleId);
  const i = state.receipts.findIndex((x) => x.id === r.id);
  if (i >= 0) state.receipts[i] = r; else state.receipts.push(r);
  state.editing = null;
  toast('Saved');
  show('receipts');
}
async function deleteEdit() {
  const e = state.editing; if (!e) return;
  if (!confirm('Delete this receipt and its photo from the app? This cannot be undone.')) return;
  await delOne('receipts', e.id);
  if (e.photoId) await delOne('photos', e.photoId);
  state.receipts = state.receipts.filter((r) => r.id !== e.id);
  state.editing = null;
  toast('Deleted');
  show('receipts');
}
async function onPhotoChosen(ev) {
  const file = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  try {
    const blob = await compressPhoto(file);
    openEdit(null, blob, file);
  } catch (e) { toast(e.message); }
}

/* ---------------- claims ---------------- */
function claimData(Y) {
  const fy = fyInfo(Y);
  const rs = state.receipts.filter((r) => r.date && fyOf(r.date) === Y).sort((a, b) => a.date.localeCompare(b.date));
  const rate = rateFor(fy.end);
  const byVeh = new Map();
  for (const r of rs) {
    const k = r.vehicleId || '';
    if (!byVeh.has(k)) byVeh.set(k, []);
    byVeh.get(k).push(r);
  }
  const vehicles = [...byVeh.entries()].map(([vid, list]) => {
    const v = state.vehicles.find((x) => x.id === vid) || { id: vid, name: 'No vehicle chosen' };
    const gallons = round3(list.reduce((s, r) => s + (r.gallons || 0), 0));
    // Form 4923-H page 1: "Enter the Rounded Total for Each Vehicle from Worksheet(s)", then x $0.125
    const rounded = Math.round(gallons);
    return { v, list, gallons, rounded, refund: round2(rounded * rate) };
  });
  const gallons = round3(rs.reduce((s, r) => s + (r.gallons || 0), 0));
  const refundTotal = round2(vehicles.reduce((s, x) => s + x.refund, 0));
  const issues = [];
  for (const r of rs) { const i = receiptIssues(r); if (i.length) issues.push(`${niceDate(r.date)} ${r.station || ''}: missing ${i.join(', ')}`); }
  for (const { v } of vehicles) {
    if (!v.vin || v.vin.length !== 17) issues.push(`${v.name}: VIN missing or not 17 characters`);
    if (v.under26k === false) issues.push(`${v.name}: over 26,000 lb, not eligible`);
  }
  if (vehicles.length > 10) issues.push('More than 10 vehicles: on paper, use a second Form 4923-H for the extra vehicles');
  return { fy, rs, rate, vehicles, gallons, refund: refundTotal, issues };
}
function renderClaims() {
  const today = todayStr();
  const years = new Set(state.receipts.filter((r) => r.date).map((r) => fyOf(r.date)));
  years.add(fyOf(today));
  const el = $('#claims');
  const filedMap = state.settings.filed || {};
  el.innerHTML = [...years].sort((a, b) => b - a).map((Y) => {
    const c = claimData(Y); const st = fyStatus(c.fy, today); const filed = filedMap[Y];
    const left = daysBetween(today, c.fy.fileBy);
    let when;
    if (filed) when = `Filed ${esc(niceDate(filed.date))}${filed.conf ? ' · confirmation ' + esc(filed.conf) : ''}.`;
    else if (st === 'collecting') when = `Keep adding receipts through June 30, ${Y}. File between July 1 and September 30, ${Y}.`;
    else if (st === 'upcoming') when = `File between July 1 and September 30, ${Y}.`;
    else if (st === 'file-now') when = `<b>File by September 30, ${Y}</b> (${left} day${left === 1 ? '' : 's'} left).`;
    else when = `The deadline was September 30, ${Y}. The state does not accept late claims for this period.`;
    return `<div class="card">
      <span class="status ${filed ? 'file-now' : st}">${filed ? 'Filed' : STATUS_TEXT[st]}</span>
      <h2>${esc(c.fy.label)}</h2>
      <p class="muted">${when}</p>
      <div class="stats">
        <div><b>${c.rs.length}</b><span>receipts</span></div>
        <div><b>${c.gallons.toFixed(1)}</b><span>gallons</span></div>
        <div><b>${money(c.refund)}</b><span>refund at ${(c.rate * 100).toFixed(1)}¢</span></div>
      </div>
      ${c.vehicles.length ? `<table class="mini"><tr><th>Vehicle</th><th class="n">Gallons</th><th class="n">Refund</th></tr>
        ${c.vehicles.map((x) => `<tr><td>${esc(x.v.name)}</td><td class="n">${gal3(x.gallons)}</td><td class="n">${money(x.refund)}</td></tr>`).join('')}</table>` : ''}
      ${c.issues.length ? `<div class="issues"><b>Fix before filing:</b><ul>${c.issues.slice(0, 8).map((i) => `<li>${esc(i)}</li>`).join('')}${c.issues.length > 8 ? `<li>…and ${c.issues.length - 8} more</li>` : ''}</ul></div>` : ''}
      ${c.rs.length ? `<div class="btn-row">
        <button class="btn primary" data-act="pdf" data-y="${Y}">🖊️ Fill in Form 4923-H (PDF)</button></div>
        <div class="btn-row">
        <button class="btn" data-act="sheet" data-y="${Y}">📄 Claim worksheet</button>
        <button class="btn" data-act="csv" data-y="${Y}">📊 Spreadsheet</button></div>` : ''}
      ${c.rs.length && (st === 'file-now' || st === 'upcoming' || filed) ? fileSteps(c, filed) : ''}
    </div>`;
  }).join('') + `<p class="muted small">Rates and dates follow the Missouri Department of Revenue's Motor Fuel Tax FAQ and Form 4923-H. Check <a href="${FAQ_URL}" target="_blank" rel="noopener">dor.mo.gov</a> each year in case the rules change.</p>`;
  $$('[data-act]', el).forEach((b) => b.addEventListener('click', () => {
    const Y = +b.dataset.y;
    if (b.dataset.act === 'sheet') openSheet(Y);
    if (b.dataset.act === 'csv') exportCSV(Y);
    if (b.dataset.act === 'pdf') fillOfficialForm(Y);
    if (b.dataset.act === 'filed') markFiled(Y);
    if (b.dataset.act === 'unfile') unmarkFiled(Y);
  }));
}
function fileSteps(c, filed) {
  const Y = c.fy.Y;
  return `<details ${filed ? '' : 'open'}><summary>How to file this claim</summary><ol>
    <li>Fix anything listed under “Fix before filing”.</li>
    <li>Optional: tap <b>Claim worksheet</b>, then <b>Print / PDF</b> or <b>Share</b>, for an easy-to-read summary of every receipt by vehicle.</li>
    <li><b>Online (fastest):</b> open <a href="${MYTAX_URL}" target="_blank" rel="noopener">MyTax Missouri</a>, choose <i>Individuals → File Motor Fuel Consumer Refund Highway Use Claim</i>, and type in each vehicle's VIN and receipts from your worksheet. You'll need your Social Security number there (and your spouse's, if filing together).</li>
    <li><b>Or by mail:</b> tap <b>Fill in Form 4923-H</b>. The app fills in your name and address, each vehicle's VIN, the rounded gallons, lines 11–12, and every receipt on the per-vehicle worksheet pages. Save it to Files, then open it there and add what the app never stores: your Social Security number (and your spouse's, if filing together) and, for direct deposit, your bank routing and account numbers. Print it, <b>sign and date</b> page 1 (unsigned claims are returned), and mail it to <b>${MAIL_TO}</b>, postmarked between July 1 and September 30, ${Y}. Please look over every page before mailing.</li>
    <li>Don't send your receipts. Keep them (the photos in this app plus the paper copies) for at least 3 years.</li>
    <li>Questions: (573) 751-7671 or motorfuelrefunds@dor.mo.gov. If you don't get a confirmation number online, email them.</li>
  </ol>
  ${filed ? `<button class="btn" data-act="unfile" data-y="${Y}">Undo “filed”</button>` : `<button class="btn primary" data-act="filed" data-y="${Y}">✅ I filed this claim</button>`}
  </details>`;
}
async function markFiled(Y) {
  const conf = prompt('Filed! Enter the confirmation number if you have one (optional):', '');
  if (conf === null) return;
  const filed = { ...(state.settings.filed || {}) };
  filed[Y] = { date: todayStr(), conf: conf.trim() };
  await setSetting('filed', filed); renderClaims(); toast('Marked as filed');
}
async function unmarkFiled(Y) {
  const filed = { ...(state.settings.filed || {}) }; delete filed[Y];
  await setSetting('filed', filed); renderClaims();
}

function worksheetHTML(Y) {
  const c = claimData(Y); const p = state.settings.profile || {};
  const addr = [p.street, [p.city, p.state].filter(Boolean).join(', '), p.zip].filter(Boolean).join(' ');
  const rateC = (c.rate * 100).toFixed(1);
  const ymm = (v) => [v.year, v.make, v.model].filter(Boolean).join(' ');
  const fuelName = (f) => (f === 'diesel' ? 'Clear diesel' : 'Gasoline');
  return `<div class="ws">
  <h1>Form 4923-H: Highway Use Motor Fuel Refund Claim for Rate Increases (copy-over sheet)</h1>
  <p class="sub">Fuel purchased ${esc(c.fy.label)} · Must be postmarked July 1 – September 30, ${Y}<br>
  Claimant: ${esc(p.name || '________________')} · ${esc(addr || '________________')}</p>
  <h2>Page 1, lines 1–12</h2>
  <table class="summary"><tr><th>Line</th><th>Vehicle Identification Number (VIN)</th><th>26,000 lb or less</th><th class="n">Total gasoline gallons (rounded)</th><th class="n">Total diesel gallons (rounded)</th><th class="n">Tax increase paid (gallons × $${c.rate.toFixed(3)})</th></tr>
  ${c.vehicles.map((x, i) => `<tr><td>${i + 1}.</td><td>${esc(x.v.vin || 'MISSING')}<br><small>${esc(ymm(x.v) || x.v.name)}</small></td><td>${x.v.under26k === false ? 'NO, not eligible' : '☑ Yes'}</td><td class="n">${x.v.fuel !== 'diesel' ? x.rounded : ''}</td><td class="n">${x.v.fuel === 'diesel' ? x.rounded : ''}</td><td class="n">${money(x.refund)}</td></tr>`).join('')}
  <tfoot><tr><td>11.</td><td colspan="4">Total (add lines 1–10)</td><td class="n">${money(c.refund)}</td></tr>
  <tr><td>12.</td><td colspan="4">Refund claimed (amount from line 11)</td><td class="n">${money(c.refund)}</td></tr></tfoot></table>
  ${c.vehicles.length > 10 ? '<p class="note"><b>More than 10 vehicles:</b> on paper, put vehicles 11 and up on an additional Form 4923-H.</p>' : ''}
  ${c.vehicles.map((x) => `<div class="veh"><h2>Worksheet of Missouri Motor Fuel Tax Paid by Vehicle: ${esc(x.v.name)}</h2>
    <p class="sub">VIN ${esc(x.v.vin || 'MISSING')} · Year ${esc(x.v.year || '____')} · Make/Model ${esc([x.v.make, x.v.model].filter(Boolean).join(' ') || '________')} · Type of fuel: ${fuelName(x.v.fuel)}</p>
    <table><thead><tr><th>Date fuel purchased</th><th>Seller name</th><th>Seller address (street)</th><th>City</th><th>State</th><th>ZIP code</th><th class="n">Exact gallons purchased</th></tr></thead>
    <tbody>${x.list.map((r) => { const a = splitAddress(r.address); return `<tr><td>${esc(usDate(r.date))}</td><td>${esc(r.station)}</td><td>${esc(a.street)}</td><td>${esc(a.city)}</td><td>${esc(a.state)}</td><td>${esc(a.zip)}</td><td class="n">${gal3(r.gallons)}</td></tr>`; }).join('')}</tbody>
    <tfoot><tr><td colspan="6">Total (${x.list.length} receipt${x.list.length === 1 ? '' : 's'}). Rounded for page 1: ${x.rounded} gallons</td><td class="n">${gal3(x.gallons)}</td></tr></tfoot></table></div>`).join('')}
  <p class="note">Tax increase = rounded gallons × ${rateC}¢ (Missouri's rate for this period minus the original 17¢), as on Form 4923-H.
  Remember to sign and date the form; unsigned claims are returned. Mail to ${esc(MAIL_TO)}. Keep your original receipts at least 3 years; don't mail them.
  Prepared ${esc(niceDate(todayStr()))} with MO Fuel Refund (unofficial helper). Check the figures before filing.</p></div>`;
}
let sheetYear = null;
function openSheet(Y) {
  sheetYear = Y;
  $('#sheet').innerHTML = worksheetHTML(Y);
  $('#sheet-overlay').hidden = false;
}
async function shareSheet() {
  const css = [...document.styleSheets].flatMap((s) => { try { return [...s.cssRules].map((r) => r.cssText); } catch { return []; } })
    .filter((t) => t.startsWith('.ws')).join('\n');
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MO fuel refund worksheet ${sheetYear}</title><style>body{margin:16px}${css}</style></head><body>${worksheetHTML(sheetYear)}</body></html>`;
  await shareFile(new File([html], `MO-fuel-refund-worksheet-FY${sheetYear}.html`, { type: 'text/html' }));
}
function csvCell(v) { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
async function exportCSV(Y) {
  const c = claimData(Y);
  const rows = [['Claim period', 'Vehicle', 'Year', 'Make', 'Model', 'VIN', 'Fuel', 'Date', 'Seller name', 'Seller address', 'Gallons', 'Price per gallon', 'Total paid', 'Refund rate', 'Refund', 'Notes']];
  for (const x of c.vehicles) for (const r of x.list) {
    rows.push([c.fy.label, x.v.name, x.v.year, x.v.make, x.v.model, x.v.vin, x.v.fuel, usDate(r.date), r.station, r.address,
      gal3(r.gallons), r.price ?? '', r.total != null ? r.total.toFixed(2) : '', c.rate.toFixed(3), ((r.gallons || 0) * c.rate).toFixed(2), r.notes]);
  }
  rows.push(['TOTAL', '', '', '', '', '', '', '', '', '', gal3(c.gallons), '', '', c.rate.toFixed(3), c.refund.toFixed(2), '']);
  const csv = rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
  await shareFile(new File(['﻿' + csv], `MO-fuel-refund-FY${Y}.csv`, { type: 'text/csv' }));
}

/* ---------------- fill the official Form 4923-H PDF ----------------
   Uses pdf-lib (loaded on demand from this app's own files). Page 1 fields are found by name;
   the 10 per-vehicle worksheet pages (25 rows each) are found by their position on the page,
   because their internal field names are inconsistent. Runs entirely on the phone. */
function loadScriptOnce(src) {
  loadScriptOnce.p = loadScriptOnce.p || {};
  return (loadScriptOnce.p[src] = loadScriptOnce.p[src] || new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src; s.onload = res;
    s.onerror = () => { delete loadScriptOnce.p[src]; rej(new Error('Could not load ' + src)); };
    document.head.appendChild(s);
  }));
}
const pdfSafe = (s) => String(s ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
function splitName(full) {
  const parts = (full || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { first: '', mi: '', last: '' };
  if (parts.length === 1) return { first: parts[0], mi: '', last: '' };
  const first = parts.shift(); const last = parts.pop();
  return { first, mi: parts.length ? parts[0][0].toUpperCase() : '', last };
}
function mapWorksheetPages(doc, form) {
  const { PDFTextField, PDFDropdown, PDFCheckBox } = PDFLib;
  const pages = doc.getPages();
  const byPage = new Map();
  for (const f of form.getFields()) {
    const w = f.acroField.getWidgets()[0]; if (!w) continue;
    const pi = pages.findIndex((p) => p.ref === w.P());
    if (pi < 1) continue;
    if (!byPage.has(pi)) byPage.set(pi, []);
    byPage.get(pi).push({ f, r: w.getRectangle() });
  }
  const sheets = [];
  for (const [pi, list] of [...byPage.entries()].sort((a, b) => a[0] - b[0])) {
    const cols = { date: [], seller: [], street: [], city: [], state: [], zip: [], gal: [] };
    const s = { page: pi, header: {}, pageNo: [], total: null, fuel: null, rows: [] };
    for (const { f, r } of list) {
      if (f instanceof PDFCheckBox) { if (/Type of Fuel/i.test(f.getName())) s.fuel = f; continue; }
      if (!(f instanceof PDFTextField || f instanceof PDFDropdown)) continue;
      const { x, y } = r;
      if (y > 560) s.pageNo.push({ f, x });
      else if (y > 495 && y < 530) s.header[x < 400 ? 'vin' : x < 600 ? 'year' : x < 680 ? 'make' : 'model'] = f;
      else if (y < 45) s.total = f;
      else cols[x < 90 ? 'date' : x < 200 ? 'seller' : x < 400 ? 'street' : x < 560 ? 'city' : x < 620 ? 'state' : x < 660 ? 'zip' : 'gal'].push({ f, y });
    }
    const n = Math.min(...Object.values(cols).map((a) => a.length));
    if (!n || !s.header.vin) continue;
    for (const k in cols) cols[k].sort((a, b) => b.y - a.y);
    for (let i = 0; i < n; i++) s.rows.push(Object.fromEntries(Object.keys(cols).map((k) => [k, cols[k][i].f])));
    s.pageNo.sort((a, b) => a.x - b.x);
    sheets.push(s);
  }
  return sheets;
}
async function getFormBytes() {
  const custom = await getOne('settings', 'formPdf');
  if (custom && custom.value) return { bytes: await custom.value.arrayBuffer(), custom: true };
  const res = await fetch('pdf/4923-H.pdf');
  if (!res.ok) throw new Error('The blank form is missing from the app');
  return { bytes: await res.arrayBuffer(), custom: false };
}
async function fillOfficialForm(Y) {
  toast('Filling in Form 4923-H…', 4000);
  try {
    await loadScriptOnce('pdf/pdf-lib.min.js');
    const { PDFDocument, PDFName, PDFTextField, PDFDropdown, PDFCheckBox } = PDFLib;
    const { bytes } = await getFormBytes();
    const doc = await PDFDocument.load(bytes);
    const form = doc.getForm();
    const problems = [];
    // Some boxes on the state's form are flagged "rich text", which pdf-lib can't redraw. Make them plain text.
    for (const f of form.getFields()) {
      if (!(f instanceof PDFTextField)) continue;
      try { f.acroField.setFlagTo(PDFLib.AcroTextFlags.RichText, false); f.acroField.dict.delete(PDFName.of('RV')); } catch {}
    }
    const set = (fieldOrName, value) => {
      let f = fieldOrName;
      if (typeof f === 'string') { try { f = form.getField(f); } catch { problems.push(`form box "${fieldOrName}" not found`); return; } }
      if (value == null || value === '') return;
      let v = pdfSafe(value);
      try {
        if (f instanceof PDFDropdown) { const opts = f.getOptions(); const m = opts.find((o) => o.trim().toUpperCase() === v.trim().toUpperCase()); if (m) f.select(m); else { f.enableEditing?.(); f.select(v); } }
        else if (f instanceof PDFTextField) { const max = f.getMaxLength(); if (max && v.length > max) v = v.slice(0, max); f.setText(v); }
      } catch (e) { problems.push(`${f.getName()}: ${e.message}`); }
    };
    const check = (name) => { try { form.getCheckBox(name).check(); } catch { problems.push(`check box "${name}" not found`); } };
    const pickChoice = (cb, on) => {
      cb.acroField.dict.set(PDFName.of('V'), PDFName.of(on));
      for (const w of cb.acroField.getWidgets()) { const v = w.getOnValue(); w.setAppearanceState(v && v.toString() === '/' + on ? v : PDFName.of('Off')); }
    };

    const c = claimData(Y);
    const eligible = c.vehicles.filter((x) => x.v.under26k !== false && x.v.vin);
    const skipped = c.vehicles.filter((x) => !eligible.includes(x)).map((x) => x.v.name);
    const onForm = eligible.slice(0, 10);
    if (eligible.length > 10) skipped.push(...eligible.slice(10).map((x) => x.v.name + ' (over 10 vehicles: use a second form)'));

    // --- Page 1: claimant ---
    const p = state.settings.profile || {};
    const nm = splitName(p.name);
    set('First Name', nm.first); set('Middle Initial 2.0', nm.mi); set('Last Name', nm.last);
    set('Mailing Address', p.street); set('City', p.city); set('State', (p.state || 'MO').toUpperCase()); set('Zip Code', (p.zip || '').replace(/\D/g, '').slice(0, 5));
    set('Email Address', p.email); set('Phone Number', (p.phone || '').replace(/\D/g, ''));
    set('nameprint', p.name);

    // --- Page 1: lines 1-12 ---
    let gasT = 0, dslT = 0, taxT = 0;
    onForm.forEach((x, i) => {
      const n = i + 1; const diesel = x.v.fuel === 'diesel';
      set('VIN ' + n, x.v.vin.toUpperCase());
      check(`1Check Box.${i}.0`);
      set((diesel ? 'Diesel Gallons ' : 'Gasoline Gallons ') + n, String(x.rounded));
      set('MO Fuel Tax ' + n, x.refund.toFixed(2));
      if (diesel) dslT += x.rounded; else gasT += x.rounded; taxT += x.refund;
    });
    taxT = round2(taxT);
    set('Total Gasoline Gallons', String(gasT)); set('Total Diesel Gallons', String(dslT));
    set('MO Fuel Tax Total', taxT.toFixed(2)); set('Refund CJaimed', taxT.toFixed(2));

    // --- Worksheets: one vehicle per page, 25 receipts per page ---
    const sheets = mapWorksheetPages(doc, form);
    let si = 0; const leftOver = [];
    for (const x of onForm) {
      const chunks = []; for (let k = 0; k < x.list.length; k += 25) chunks.push(x.list.slice(k, k + 25));
      chunks.forEach((chunk, ci) => {
        const s = sheets[si++];
        if (!s) { leftOver.push(...chunk); return; }
        set(s.header.vin, x.v.vin.toUpperCase()); set(s.header.year, x.v.year); set(s.header.make, x.v.make); set(s.header.model, x.v.model);
        if (s.fuel) try { pickChoice(s.fuel, x.v.fuel === 'diesel' ? 'CD' : 'G'); } catch (e) { problems.push('fuel type: ' + e.message); }
        if (s.pageNo.length >= 2) { set(s.pageNo[0].f, String(ci + 1)); set(s.pageNo[1].f, String(chunks.length)); }
        chunk.forEach((r, ri) => {
          const row = s.rows[ri]; if (!row) return; const a = splitAddress(r.address);
          const [yy, mm, dd] = r.date.split('-');
          set(row.date, mm + dd + yy); set(row.seller, r.station); set(row.street, a.street); set(row.city, a.city);
          set(row.state, a.state || 'MO'); set(row.zip, a.zip.slice(0, 5)); set(row.gal, gal3(r.gallons));
        });
        if (s.total) set(s.total, gal3(chunk.reduce((t, r) => t + (r.gallons || 0), 0)));
      });
    }

    // The blank form carries an Adobe "Reader extensions" signature that breaks once filled; remove it.
    doc.catalog.delete(PDFName.of('Perms'));
    const out = await doc.save();
    const notes = [];
    if (skipped.length) notes.push('Not on the form: ' + skipped.join(', ') + ' (VIN missing, over 26,000 lb, or over 10 vehicles).');
    if (leftOver.length) notes.push(`${leftOver.length} receipts didn't fit on the form's 10 worksheet pages; attach the app's worksheet printout for those.`);
    if (problems.length) { console.warn(problems); notes.push(`${problems.length} box(es) couldn't be filled; check the form.`); }
    if (notes.length) alert(notes.join('\n\n'));
    await shareFile(new File([out], `Form-4923-H-${Y}-filled.pdf`, { type: 'application/pdf' }));
    return { problems, skipped, leftOver: leftOver.length };
  } catch (e) {
    console.error(e);
    alert('Could not fill in the form: ' + e.message + '\n\nYou can still use the Claim worksheet and copy it onto the form by hand.');
  }
}

/* ---------------- share / download ---------------- */
async function shareFile(file) {
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: file.name });
      return;
    }
  } catch (e) { if (e.name === 'AbortError') return; console.warn(e); }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

/* ---------------- settings ---------------- */
function renderSettings() {
  $('#vehicle-list').innerHTML = state.vehicles.length
    ? state.vehicles.map((v) => `<div class="vrow" data-id="${esc(v.id)}"><div><b>${esc(v.name)}</b><small>${esc([v.year, v.make, v.model].filter(Boolean).join(' '))}${v.vin ? ' · VIN …' + esc(v.vin.slice(-6)) : ' · <span style="color:var(--warn)">no VIN yet</span>'}</small></div><span>›</span></div>`).join('')
    : '<p class="muted">No vehicles yet.</p>';
  $$('.vrow').forEach((el) => el.addEventListener('click', () => editVehicle(state.vehicles.find((v) => v.id === el.dataset.id))));
  const p = state.settings.profile || {}; const f = $('#profile-form');
  for (const k of ['name', 'street', 'city', 'state', 'zip', 'phone', 'email']) f[k].value = p[k] || (k === 'state' ? 'MO' : '');
  $('#future-rate').value = futureRate().toFixed(3);
  $('#version').textContent = 'Version ' + APP_VERSION;
  getOne('settings', 'formPdf').then((x) => {
    const on = !!(x && x.value);
    $('#form-info').textContent = on ? `Using your loaded form (${x.name || 'PDF'}, loaded ${niceDate(x.loaded)}).` : 'Using the built-in form (Revised 09-2026).';
    $('#form-reset').hidden = !on;
  });
  if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then((e) => {
    $('#storage-info').textContent = `${state.receipts.length} receipts stored, using about ${(e.usage / 1048576).toFixed(1)} MB on this phone.`;
  });
}
function editVehicle(v) {
  const d = $('#vehicle-dialog'); const f = $('#vehicle-form');
  f.reset();
  f.name.value = v?.name || ''; f.year.value = v?.year || ''; f.make.value = v?.make || ''; f.model.value = v?.model || '';
  f.vin.value = v?.vin || ''; f.fuel.value = v?.fuel || 'gasoline'; f.under26k.checked = v ? v.under26k !== false : true;
  $('#vehicle-delete').hidden = !v;
  // Handle the buttons on submit rather than the dialog's "close" event, which some browsers don't fire reliably.
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const act = ev.submitter ? ev.submitter.value : 'save';
    d.close();
    if (act === 'save') {
      const vin = f.vin.value.trim().toUpperCase().replace(/\s/g, '');
      if (vin && !/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) toast('Saved, but that VIN doesn\'t look right: it should be 17 letters/numbers (no I, O, Q).', 4500);
      const nv = { id: v?.id || uid(), name: f.name.value.trim() || 'My vehicle', year: f.year.value.trim(), make: f.make.value.trim(), model: f.model.value.trim(), vin, fuel: f.fuel.value, under26k: f.under26k.checked };
      await putOne('vehicles', nv);
    } else if (act === 'delete' && v) {
      const used = state.receipts.filter((r) => r.vehicleId === v.id).length;
      if (used && !confirm(`${used} receipt(s) use this vehicle. Delete the vehicle anyway? (The receipts stay, but will need a vehicle picked.)`)) return;
      await delOne('vehicles', v.id);
    } else return;
    await loadAll(); renderSettings();
  };
  d.returnValue = '';
  d.showModal();
}

/* ---------------- tidy up station addresses ---------------- */
function renderTidy() {
  const el = $('#tidy-list');
  const groups = knownPlaces().map((p) => {
    const combos = new Map();
    for (const id of p.ids) {
      const r = state.receipts.find((x) => x.id === id);
      const k = JSON.stringify([r.station || '', r.address]);
      combos.set(k, (combos.get(k) || 0) + 1);
    }
    return { p, combos: [...combos.entries()].sort((a, b) => b[1] - a[1]) };
  }).filter((g) => g.combos.length > 1);
  if (!groups.length) { el.innerHTML = '<p class="muted">✅ All your station addresses are consistent.</p>'; return; }
  el.innerHTML = `<p class="muted">${groups.length} station${groups.length === 1 ? '' : 's'} saved more than one way. Tap <b>Use this</b> on the version that's right, and every receipt from that station will be changed to match.</p>` +
    groups.map((g, gi) => `<div class="tidy-group">${g.combos.map(([k, n], ci) => { const [s, a] = JSON.parse(k);
      return `<div class="var"><div><b>${esc(s || '(no name)')}</b><br>${esc(a)}<br><span class="muted">${n} receipt${n === 1 ? '' : 's'}</span></div><button class="btn" type="button" data-g="${gi}" data-c="${ci}">Use this</button></div>`; }).join('')}</div>`).join('');
  $$('button[data-g]', el).forEach((b) => b.addEventListener('click', async () => {
    const g = groups[+b.dataset.g]; const [s, a] = JSON.parse(g.combos[+b.dataset.c][0]);
    if (!confirm(`Change ${g.p.ids.length} receipts to:\n${s}\n${a}?`)) return;
    for (const id of g.p.ids) {
      const r = state.receipts.find((x) => x.id === id);
      const nr = { ...r, address: a, station: s || r.station, updatedAt: Date.now() };
      await putOne('receipts', nr); Object.assign(r, nr);
    }
    toast('Updated ' + g.p.ids.length + ' receipts'); renderTidy();
  }));
}

/* ---------------- backup / restore ---------------- */
function blobToDataURL(b) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); }); }
async function dataURLToBlob(u) { return (await fetch(u)).blob(); }
async function makeBackup() {
  const withPhotos = $('#backup-photos').checked;
  toast('Preparing backup…');
  const data = { app: 'mo-fuel-refund', version: 1, exported: new Date().toISOString(), receipts: await getAll('receipts'), vehicles: await getAll('vehicles'), settings: (await getAll('settings')).filter((s) => s.id !== 'formPdf'), photos: [] };
  if (withPhotos) for (const p of await getAll('photos')) data.photos.push({ id: p.id, data: await blobToDataURL(p.blob) });
  await shareFile(new File([JSON.stringify(data)], `MO-fuel-refund-backup-${todayStr()}.json`, { type: 'application/json' }));
  await setSetting('lastBackup', todayStr());
}
async function restoreBackup(ev) {
  const file = ev.target.files && ev.target.files[0]; ev.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'mo-fuel-refund') throw new Error('That is not a MO Fuel Refund backup file.');
    if (!confirm(`Restore ${data.receipts.length} receipts and ${data.vehicles.length} vehicles from ${niceDate(String(data.exported).slice(0, 10))}? Existing items with the same ID will be replaced; nothing else is deleted.`)) return;
    for (const v of data.vehicles) await putOne('vehicles', v);
    for (const r of data.receipts) await putOne('receipts', r);
    for (const s of data.settings) await putOne('settings', s);
    for (const p of data.photos || []) await putOne('photos', { id: p.id, blob: await dataURLToBlob(p.data) });
    urlCache.clear();
    await loadAll(); renderSettings(); toast('Backup restored');
  } catch (e) { alert('Could not restore: ' + e.message); }
}

/* ---------------- updates ---------------- */
let swReg = null;
async function checkForUpdate() {
  toast('Checking for updates…');
  try {
    const txt = await (await fetch('app.js?check=' + Date.now(), { cache: 'no-store' })).text();
    const latest = (txt.match(/APP_VERSION = '([^']+)'/) || [])[1];
    if (!latest) throw new Error('could not read the version');
    if (latest === APP_VERSION) { toast(`You have the latest version (${APP_VERSION}).`); return; }
    toast(`Updating to version ${latest}…`, 6000);
    // Throw away the stored copy of the app's files (never your receipts), then load fresh ones.
    if (window.caches) for (const k of await caches.keys()) await caches.delete(k);
    if (swReg) await swReg.update().catch(() => {});
    setTimeout(() => location.reload(), 1500);
  } catch (e) {
    toast("Couldn't check for updates. Are you online?", 4000);
  }
}

/* ---------------- wire up ---------------- */
async function init() {
  await loadAll();
  $$('.tabbar button').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
  $('#cam-input').addEventListener('change', onPhotoChosen);
  $('#lib-input').addEventListener('change', onPhotoChosen);
  $('#manual-btn').addEventListener('click', () => openEdit(null));
  $('#edit-form').addEventListener('submit', saveEdit);
  $('#edit-form').addEventListener('input', (e) => { e.target.classList.remove('auto'); updateEstimate(); });
  $('#edit-cancel').addEventListener('click', () => { state.editing = null; pendingPhoto = null; show('receipts'); });
  $('#edit-delete').addEventListener('click', deleteEdit);
  const ef = $('#edit-form');
  ef.address.addEventListener('change', checkAddressHint);
  ef.station.addEventListener('change', checkAddressHint);
  $('#tidy-btn').addEventListener('click', renderTidy);
  $('#edit-rescan').addEventListener('click', async () => {
    const blob = pendingPhoto || (state.editing?.photoId && (await getOne('photos', state.editing.photoId))?.blob);
    if (blob) runOcr(blob);
  });
  $('#edit-photo').addEventListener('click', () => { $('#viewer-img').src = $('#edit-photo').src; $('#viewer').hidden = false; });
  $('#viewer-close').addEventListener('click', () => ($('#viewer').hidden = true));
  $('#viewer').addEventListener('click', (e) => { if (e.target.id === 'viewer') $('#viewer').hidden = true; });
  $('#add-vehicle').addEventListener('click', () => editVehicle(null));
  $('#profile-form').addEventListener('submit', async (e) => {
    e.preventDefault(); const f = e.target;
    await setSetting('profile', Object.fromEntries(['name', 'street', 'city', 'state', 'zip', 'phone', 'email'].map((k) => [k, f[k].value.trim()])));
    toast('Saved');
  });
  $('#save-rate').addEventListener('click', async () => {
    const r = num($('#future-rate').value);
    if (r == null || r < 0 || r > 1) return toast('Enter a rate like 0.125');
    await setSetting('futureRate', r); toast('Rate saved');
  });
  $('#form-input').addEventListener('change', async (ev) => {
    const file = ev.target.files && ev.target.files[0]; ev.target.value = '';
    if (!file) return;
    try {
      await loadScriptOnce('pdf/pdf-lib.min.js');
      const doc = await PDFLib.PDFDocument.load(await file.arrayBuffer());
      if (!doc.getForm().getFields().some((f) => /^VIN 1$/.test(f.getName()))) throw new Error("That PDF doesn't look like a fillable Form 4923-H.");
      await putOne('settings', { id: 'formPdf', value: file, name: file.name, loaded: todayStr() });
      renderSettings(); toast('Form loaded');
    } catch (e) { alert(e.message); }
  });
  $('#form-reset').addEventListener('click', async () => { await delOne('settings', 'formPdf'); renderSettings(); toast('Using built-in form'); });
  $('#backup-btn').addEventListener('click', makeBackup);
  $('#restore-input').addEventListener('change', restoreBackup);
  $('#sheet-close').addEventListener('click', () => ($('#sheet-overlay').hidden = true));
  $('#sheet-print').addEventListener('click', () => window.print());
  $('#sheet-share').addEventListener('click', shareSheet);

  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    const hadController = !!navigator.serviceWorker.controller;
    // When a new version takes over, reload once so you see it right away.
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !window.__reloading) { window.__reloading = true; location.reload(); } });
    navigator.serviceWorker.register('sw.js').then((reg) => {
      swReg = reg;
      // iPhone home-screen apps often resume instead of restarting, so also check when the app comes back to the front.
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    }).catch((e) => console.warn('SW', e));
  }
  $('#update-btn').addEventListener('click', checkForUpdate);
  show('receipts');
}
document.addEventListener('DOMContentLoaded', init);
// exposed for testing
window.__mofuel = { parseReceipt, rateFor, fyOf, fyInfo, fyStatus, fillOfficialForm, splitAddress, sameAddress, matchPlace, knownPlaces };
