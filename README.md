# My Medicines

A small web app for Android (works on any phone) to:

- see what to take **today**, tap **Take**, and see anything **missed** in the last 3 days
- handle **daily**, **daily in cycles** (e.g. 3 weeks on, 1 week rest), **weekly in cycles** and **every N months** (injections)
- **alternating amounts**: e.g. `1, 2` = 1 tablet one day, 2 the next, and so on
- **blood test before each new cycle**: in the rest week the app reminds her to do the test (e.g. CBC); the medicine stays paused until she taps **Results OK — start next cycle**
- track **stock**: taking a dose subtracts it; "Order arrived" adds to it
- show **when stock runs out** and the **order-by date** (run-out minus "order ahead" days)
- create **Google Calendar reminders** (a `.ics` file) so her phone alerts her even when the app is closed
- **calendar**: each day is marked green (all taken), amber (some) or red (missed); tap a day to mark doses or add mood, side effects and notes. 💉 and 🩸 mark injection and blood-test days
- make a **report for the doctor** (last 30 days: doses taken, side effects, notes), which can be printed or saved as PDF
- **back up / restore** everything to a file

All data stays on the phone (browser storage). Nothing is sent anywhere.

## Files

| File | What it is |
|---|---|
| `index.html` | Page layout and forms |
| `styles.css` | Look and feel (large text, dark mode) |
| `app.js` | Schedule, stock forecast, calendar export, backup |
| `sw.js`, `manifest.webmanifest`, `icons/` | Make it installable and work offline |

## Try it on this Mac

```bash
python3 -m http.server 8765
```

Then open http://localhost:8765.

## Put it on her phone

To be installed on Android, the app must be served over **HTTPS**. Any free static host works (GitHub Pages, Netlify, Cloudflare Pages). The code contains no personal data. Then, on her phone in Chrome: open the link, tap ⋮ → **Install app** / **Add to Home screen**.

After updating the files on the host, the phone picks up the new version the second time the app is opened.
