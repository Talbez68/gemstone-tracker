# 💎 Gemstone Trader Tracker

A single-file, offline replacement for your dad's Excel workbook. No install, no
internet required, no server. Just **double-click `gemstone-tracker.html`** and it
opens in his browser (Chrome/Edge recommended on Windows).

It mirrors the original Excel exactly — Hebrew / right-to-left, the same columns
(מספר, סריה, משקל, מספר אבנים, צורה, עלות לקראט, סה"כ עלות, הערות, מכירה לקראט,
סה"כ מכירה, נמכר), a **tab per vendor**, and a **"סיכום כל הספקים"** tab that
combines everyone — like the old `Main` sheet.

## What it does
- **No formulas to break.** He types only the inputs; `סה"כ עלות` (= משקל × עלות
  לקראט) and `סה"כ מכירה` (= משקל × מכירה לקראט) calculate automatically.
- **Trips / business travels.** Each trip is its own saved workbook. Create a new
  trip, duplicate a past one, switch between them, and reopen old trips anytime.
- **Vendors.** Add / rename / delete vendors per trip (replaces copying Excel tabs).
- **Bring a vendor over from an earlier trip.** 📥 (next to ➕ ספק חדש) lists every
  vendor that has stones in another trip, with each trip's date, stone and certificate
  count. Pick one and a preview shows exactly what will be copied: every stone with its
  serial, notes and certificate photo. The earlier trip is never touched: stones are
  copied with ids of their own, and each photo is copied to a new file filed under the
  new trip. If the vendor is already in this trip, what is there stays as it is and the
  imported stones go after it; stones already imported are skipped, and a serial already
  taken gets the next free number. Two devices importing the same vendor at once end up
  with one set of stones after syncing. **↶ בטל ייבוא** removes exactly what was imported.
- **Auto-save** to the browser, always on — nothing to remember.
- **Print / PDF** — the 🖨️ button gives a clean printout (or "Save as PDF").
- **משלוח — a shipping invoice per trip.** 📦 prints the company's invoice form,
  logo and all, for the selected trip. It always carries **one line**: the trip's
  total carats and total USD, described as `POLISHED DIAMONDS`. The **To** block is
  free text — whatever the consignee's details happen to be. A trip's invoice opens
  with the **last consignee he shipped to** (empty the very first time), and what he
  types is saved with that trip. The **invoice number runs on by itself**, carrying
  on from the invoices already written by hand (64910 → 64911, 64912 …): a trip is
  issued its number the first time its form is opened, and keeps it. The **date is
  the day the invoice was generated**, frozen from then on — he can still correct it
  by hand, but a reprint months later shows the original date.
- **Export to Excel** — ⬇️ writes a UTF-8 CSV (opens in Excel, Hebrew intact).
- **Backup / Restore** — 💾 saves a full backup file of everything, named with the
  date *and time* (`gemstones_backup_2026-10-15_0912.json`). ↺ first shows what is
  in the file (when it was saved, trips, stones per vendor, photos) and then offers
  **"bring back what's missing"** (the default: only trips, vendors, stones and empty
  cells, photo links included, that the backup has and the app lacks; nothing newer
  is touched) or **"replace everything"**. Either way a safety copy is taken first
  and a **↶ undo** button appears.
- **Versions.** In the browser: one every 4 hours for the last 2 days, then one per
  day for 14 days, plus a safety copy before every restore or first merge. In Drive:
  a dated file per day under `backups/` (30 days). **↩️ שחזר גרסה קודמת** lists
  both and restores through the same preview.

## Setup (one time)
1. Put `gemstone-tracker.html` somewhere easy — e.g. his Desktop.
2. Double-click it. Optionally right-click → "Pin to taskbar" / make a shortcut.
3. (Recommended) In the app, open **"איך משתמשים?"** once together.

## Helping him remotely
Two pieces, both free and serverless:

**1. Live support — operate/see his screen.**
Install **Chrome Remote Desktop** (https://remotedesktop.google.com) on his PC.
You can then view or control his screen to fix things or show him how.

**2. Sync his laptop and his Android phone — ☁️ Google Drive.**
In the app's menu, under **סנכרון בענן**, click **☁️ סנכרן עם Google Drive** and
sign in. Do that once per device with the **same Google account** and everything
syncs by itself, through a single `gemstones.json` in his own Drive.

- Works on desktop *and* Android.
- Everything lands in one Drive folder, **מעקב אבני חן**, kept tidy by the app:

  ```
  מעקב אבני חן/
    gemstones.json
    trips/
      <trip name>/
        certificates/     ← that trip's certificate photos
  ```

  **Photos sync across devices too**: one taken on the laptop is pulled from Drive
  the first time the phone shows that row, then cached locally for offline use.
  Renaming a trip re-files its photos under the new folder name, and photos left
  loose by earlier versions are moved into place on connect. Reads look files up
  by name rather than by path, so rearranging folders in Drive can't break sync.
- Uses the `drive.file` scope, so the app can only ever see what it created
  itself. Nothing else in his Drive is visible to it.
- **Drive holds the one real copy; edits merge stone by stone.** Every trip, vendor
  and stone has an id, and every field remembers when it was last changed (a
  hybrid-clock stamp, so a device whose clock is off can't keep winning). Syncing
  merges field by field: edits to different stones or fields on two devices both
  survive; the same field changed on both keeps the later edit and shows a note.
  Deletes leave a marker so they reach the other device, but a stone deleted on one
  device and edited on the other is kept. Duplicate serials or invoice numbers from
  two devices adding at once are renumbered. Which trip/tab is open stays per device.
- Each sync reads Drive's version number first, merges if Drive changed, then
  uploads. If another device wrote between our read and our write, its copy is read
  back from Drive's revision history and merged in. A damaged file falls back to the
  last revision that parses. Edits wait on the device until Drive confirms them,
  even across closing the app; the menu shows "N changes waiting".
- Older versions of the app left open see a far-future `savedAt` in the file and
  take Drive's copy instead of pushing theirs; if one writes anyway, its edits are
  merged and nothing it lacks is treated as deleted.
- If the app isn't connected: a window on start, a banner that stays, and a notice
  every 2 minutes. Without internet the notice only starts once changes have waited
  10 minutes. Removed photos go to a `trash/` folder in Drive for 30 days.
- Only works when the app is opened from the **web link**, not from a copy
  downloaded to disk — OAuth can't authorize a `file://` page.

> An older desktop-only sync (🔗 חבר קובץ נתונים) was removed once Drive sync
> landed: it was built on the File System Access API, which no mobile browser
> implements, so it could never include his phone.

## 📱 Android app
An installable Android app lives in [`android/`](android/README.md). It's a Trusted
Web Activity: it opens this same web app full-screen, on the same web address, so
Drive sync works unchanged and the phone and PC share one `gemstones.json`. On
the phone, install `gemstone-tracker.apk` from the
[android-latest release](https://github.com/Talbez68/gemstone-tracker/releases/tag/android-latest),
then sign in to Drive with the same Google account as the PC.

## 🤖 Ask an AI assistant (Claude)
[`mcp/`](mcp/README.md) is an MCP server that lets Claude read and update the same
data by chat ("how much did I spend with שפירא this trip?", "add a 1.2 ct oval
from מזרחי at $4,000 a carat"). It signs in with his Google account and edits
the same `gemstones.json` in Drive, merging stone by stone like a third device.
Setup for him and the one-time deploy are in [`mcp/README.md`](mcp/README.md).

## Files
- `gemstone-tracker.html` — the entire app (open this).
- `android/` — the Android app wrapper and how to build/install it.
- `mcp/` — the MCP server for AI assistants.
- `original_template.xlsx` — his original Excel, kept locally for reference only
  (git-ignored; not committed).
