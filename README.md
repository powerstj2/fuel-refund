# MO Fuel Refund: install on your iPhone

A private iPhone app that photographs gas receipts and prepares your Missouri motor fuel tax refund claim (Form 4923-H).
Your receipts, photos and personal details are stored **only on your phone**. The website that delivers the app holds
the app's program files and nothing else.

---

## What the state's rules are (checked December 2026, dor.mo.gov)

- **Refund:** the part of Missouri's gas tax above the old 17¢. For gas bought from July 1, 2025 on, that's **12.5¢ a gallon**.
  Earlier years use lower amounts, and the app knows them.
- **Claim period:** the state's fiscal year, **July 1 to June 30**.
- **When to file:** **July 1 to September 30** right after the period ends. Late claims aren't accepted.
  - Gas bought July 1, 2026 to June 30, 2027 → file July 1 to Sept 30, 2027.
  - The window for July 2025 to June 2026 gas closed on Sept 30, 2026.
- **What each purchase needs:** date, seller name and address, gallons, and the vehicle's VIN.
  Vehicles must weigh 26,000 lb or less. Each vehicle gets its own worksheet.
- **Receipts:** you don't mail them in. Keep them, plus the photos in this app, for **3 years** after filing.
- **How to file:** online at MyTax Missouri (mytax.mo.gov, then Individuals → "File Motor Fuel Consumer Refund Highway Use Claim"),
  or by mailing Form 4923-H (Revised 09-2026) with one worksheet per vehicle to
  **Taxation Division, PO Box 800, Jefferson City, MO 65105-0800**. Sign it, because unsigned claims are returned.
  Page 1 takes each vehicle's **rounded** total gallons, times $0.125. One fuel type per vehicle (gasoline or clear diesel).

---

## Step 1: Put the app on a free website (one time, about 15 minutes, on your PC)

The iPhone needs to load the app from a secure web address once. GitHub Pages is free and stores only the app's files.

1. Go to **github.com** and create a free account (or sign in).
2. Click the **+** at the top right → **New repository**.
   - Repository name: `fuel-refund`
   - Choose **Public**. Free accounts need this; only the app's program is public, never your data.
   - Click **Create repository**.
3. On the new page, click the link **"uploading an existing file"**.
4. Open File Explorer to `Documents\MO-Fuel-Refund-App`. Select **everything inside it**
   (the `icons` and `ocr` folders and all the files), then drag it all onto the GitHub page.
   Wait until every file appears in the list, then click **Commit changes**.
5. Click **Settings** (top of the repository) → **Pages** (left side).
   Under "Branch," pick **main** and **/(root)**, then click **Save**.
6. Wait 1 to 2 minutes, then refresh. GitHub shows your address, like:
   **`https://YOUR-USERNAME.github.io/fuel-refund/`**

## Step 2: Install it on the iPhone

1. On the iPhone, open **Safari** (it must be Safari) and go to the address from Step 1.
   Use Wi-Fi the first time: the app downloads its receipt reader (about 11 MB).
2. Tap the **Share** button (square with an up arrow) → **Add to Home Screen** → **Add**.
3. From now on, open it from the **Fuel Refund** icon on your home screen. Don't use the Safari tab,
   because the home-screen app keeps its own separate storage.
4. It works without internet after the first load.

## Step 3: Set it up (2 minutes)

1. **Settings → Add vehicle:** nickname, year, make, model and the **17-character VIN**
   (on your registration or insurance card). Repeat for each vehicle.
2. **Settings → Your name and address:** used on the printed worksheet.
3. **Settings → Add reminders to Calendar:** adds yearly reminders on July 1, Sept 1 and Sept 23.
   If nothing happens, open `https://YOUR-USERNAME.github.io/fuel-refund/reminders.ics` in Safari instead.

## Every time you buy gas

1. Tap **Snap a receipt** and take the photo. Allow camera access the first time.
2. Wait a few seconds while the phone reads it. Fields it filled in are **shaded blue**: check them against the photo.
3. Make sure the **vehicle** is right, fix anything that's off, and tap **Save receipt**.
   - Prepaid receipts often don't list gallons. Type in the gallons from the pump.
   - **Type it in** lets you add a receipt without a photo.

## At filing time (July 1 to September 30)

1. Open **Claims**. The past period says **Filing is open** and shows total gallons and refund.
2. Fix anything under **Fix before filing**.
3. **To mail it:** tap **Fill in Form 4923-H (PDF)** → **Save to Files**. The app fills in the state's own form:
   - Your name, address, phone and email.
   - Each vehicle's VIN, the 26,000 lb box, and the rounded gallons.
   - Lines 11 and 12 (total and refund).
   - Every receipt on the per-vehicle worksheet pages, with fuel type and page numbers.

   Then open the PDF in the **Files** app and tap the boxes to add what the app never stores:
   your **Social Security number** (and your spouse's, if filing together) and, if you want
   direct deposit, your **bank routing and account numbers**. Print it, **sign and date** page 1,
   look over every page, and mail it to Taxation Division, PO Box 800, Jefferson City, MO 65105-0800,
   postmarked by September 30.
   - The form holds 10 vehicles and 10 worksheet pages of 25 receipts each. If you have more, the app
     tells you; print the app's **Claim worksheet** for the rest.
4. **Or file online** at MyTax Missouri, typing in the vehicle and receipt lines from the app's
   **Claim worksheet** (tap it, then **Print / PDF** or **Share**).
5. Tap **I filed this claim** and enter the confirmation number.

If the state releases a new version of Form 4923-H, download it to your phone and load it under
**Settings → Official form → Load newer form PDF**. Check the filled result carefully.

## Backups (important)

Your receipts exist only inside the app on this phone. **Deleting the home-screen icon, or losing the phone, loses them.**

- About once a month: **Settings → Make backup file** → **Save to Files** (iCloud Drive or On My iPhone), or save it wherever you like.
- To move to a new phone, install the app there, then **Settings → Restore from backup**.

## Privacy

- Receipts are read **on the phone itself**. No photo or number is sent anywhere.
- The app never asks for your Social Security or bank numbers. You enter those on the state's site when you file.
- GitHub only delivers the app's files, like any website you visit.

## Changing the app later

Upload the changed files to the same GitHub repository. In `sw.js`, also change `mofuel-v1` to `mofuel-v2`
(and so on) so phones pick up the new version. Close and reopen the app twice to load it.
