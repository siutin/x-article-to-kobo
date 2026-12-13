# Task Spec: store-packaging-001 — Chrome Web Store preparation

> **PARKED 2026-12-05:** owner decided **against a Web Store release** (zip-only
> distribution, item 8). Kept for reference if that decision is revisited.

Approved direction: owner's release go (item 8) — "zip now + store-prep spec in
parallel". This spec covers the **store** half; the v0.1.0 zip release is handled on
item 8 by Coder. Grounded in the current `manifest.json` (0.1.0, oauth2 block with
`client_id`, `drive` scope, icons 16/32/48/128, permissions storage/offscreen/identity/
downloads, host permissions x.com/twitter.com/pbs.twimg.com/googleapis).

## Why this is heavier than a normal listing: the `drive` scope

The extension uses `https://www.googleapis.com/auth/drive` — a **restricted** scope.
`drive.file` cannot replace it (the app must find/see the user's existing
"Rakuten Kobo" folder, which `drive.file` cannot). Consequence: Chrome Web Store
submission requires **Google OAuth verification**: verified ownership of a homepage +
privacy policy, a consent-screen configured for production, permission justification,
and likely a CASA/verification wait. Plan for days, not hours. Do **not** soften this
by requesting broader scopes than `drive`.

## Work items

### 1. OAuth client prep (owner, Google Cloud Console)
- Consent screen: production mode, app name "X Article to Kobo", support email,
  homepage, privacy-policy URL, scopes list (`drive`).
- After first store upload: add the **store-issued extension ID** as an authorized
  origin to the existing OAuth client (`556227606858-…`). Note: the dev `key` in
  manifest.json pins the dev ID; the store issues its own, so the consent prompt will
  re-appear for store users.

### 2. Privacy policy + homepage (docs → hosted)
- Write `docs/privacy-policy.md`: what is collected (nothing stored remotely; article
  content processed in-browser; Drive API used only to create/upload the exported
  file into the user's chosen folder; no analytics, no third-party sharing).
- Host at a public URL (GitHub Pages from this repo is fine). The store form and the
  consent screen both need this URL.

### 3. Store listing (from README, don't invent features)
- Name: "X Article to Kobo". Summary ≤132 chars. Description: rewrite README features
  in store tone (detect article → EPUB/PDF → download or Drive).
- Category: Productivity. Language: English (note CJK support in description).
- Screenshots: popup on a real article ("Article detected" state), options page
  (Drive folder setting), the Drive folder showing an exported EPUB. 1280×800 or
  640×400 PNG.
- Single-purpose statement: "Convert an X long-form Article the user is viewing into
  an EPUB/PDF document for e-reader use."
- Permission justifications (each maps to code):
  - `storage` — options (folder path, Drive on/off) via `chrome.storage`.
  - `offscreen` — EPUB/PDF conversion away from the popup lifecycle (`offscreen.js`).
  - `identity` — Google OAuth via `chrome.identity.getAuthToken` for Drive.
  - `downloads` — saving the generated file locally.
  - host `x.com`/`twitter.com` — content script extracts the article; `pbs.twimg.com`
    — fetch article images; `googleapis` — Drive upload.
- Review notes: "Open any x.com article (long-form '/article/…' or a post with
  'Article' link), click the toolbar icon, choose Download. Drive upload requires
  connecting in options; use the test folder /Rakuten Kobo/."

### 4. Store zip packaging (Coder, one-time script if cheap)
- Zip must contain the runtime surface only: `manifest.json`, `assets/`, `src/`,
  `vendor/` (vendored jszip/pdfmake/vfs are runtime dependencies).
- Exclude: `node_modules/`, `test/`, `docs/`, `*.md`, `eslint.config.js`,
  `package*.json`, `.git*`.
- **Strip the `key` field** from the store manifest (store issues its own; keeping the
  dev key risks rejection and ID conflicts). Keep it in the repo for dev-ID stability.
- Prefer a checked-in script (`scripts/package-store.mjs`) so the zip is reproducible.

### 5. Submission + follow-up
- Upload via the Chrome Web Store Developer Dashboard ($5 one-time registration fee —
  owner action, owner account).
- Expect Google verification for the restricted scope; store listing can go live
  unverified only if Google grants the limited-use exception — otherwise the Drive
  feature waits for verification. State this honestly in the listing's known-limits
  if it ships unverified.

## Acceptance criteria
1. Privacy policy live at a public URL; linked from the listing and the consent screen.
2. Store zip built by the script, installs cleanly via the dashboard's upload preview
   (no missing icon/vendor errors).
3. Listing text + screenshots + justifications ready to paste.
4. OAuth client in production with the store extension ID authorized after first upload.
5. README gets a "Store install" note once live (and keeps the manual-zip path).

## Out of scope
Any feature change (including item 9's indent findings — separate PR), the v0.1.0
manual-install zip (item 8 / Coder), and any scope change away from `drive`.
