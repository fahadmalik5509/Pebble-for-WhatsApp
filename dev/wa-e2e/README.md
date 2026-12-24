# Pebble real-account E2E tools

Local-only Playwright helpers that drive a logged-in WhatsApp Web account with
the unpacked `extension/` loaded in Edge. They are not part of the extension
package.

## Prerequisites

- Windows with Edge installed.
- Playwright. Install it next to this repository (`npm i playwright`) or set
  `PEBBLE_PLAYWRIGHT_ROOT` to a directory containing Playwright's
  `package.json`.
- An Edge profile signed in to WhatsApp Web. The login helper uses
  `PEBBLE_WA_PHONE` in international format, prints a pairing code, and saves
  the session to `pebble-wa-profile` in your temp folder.

## Typical session

```powershell
# 1. Log in once (prints an 8-character pairing code for the phone).
$env:PEBBLE_WA_PHONE = "+<country code and phone number>"
node dev/wa-e2e/login.mjs
Remove-Item Env:PEBBLE_WA_PHONE

# 2. Keep one instrumented browser session open on CDP port 9333.
node dev/wa-e2e/browser.mjs

# 3. In a second terminal, use the extension ID printed by browser.mjs.
$env:PEBBLE_EXT_ID = "<extension ID>"
$env:PEBBLE_WA_CHAT = "<test chat name>"
node dev/wa-e2e/reload.mjs

# 4. Check blur strength on the live account.
node dev/wa-e2e/verify-uniform.mjs
```

Use a test chat with a visible text message, photo, document, and inline
link. The chat list also needs a contact name, avatar, and message preview.
A missing sample fails the check. The runner checks all three blur strengths,
then tests each surface's switch, single-item hover, and re-blur on exit.

## Extension-owned checks

These require only the repo and no account:

```powershell
node dev/browser-check.cjs
```

Then open `http://127.0.0.1:8765` and run the main button and the three links.
Expected: 75/75 browser checks, 9/9 lifecycle checks, and PASS on both delayed
playback pages. `run-harness2.mjs` and `run-harness-extra2.mjs` automate that
with Playwright while the harness server runs. Both commands exit with a
nonzero status if a check fails.
