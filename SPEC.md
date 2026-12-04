# Spec: x-article-to-kobo — X Articles → EPUB/PDF → Google Drive

## Objective

A Chrome extension (MV3) that detects long-form X Articles
(`x.com/<USER>/article/<id>` and `x.com/i/article/<id>`), extracts the article
content, converts it to a clean EPUB and/or PDF, and saves a local copy via
browser download.

**Optional**: if the user connects a Google account in options, each conversion
also uploads the file to a configurable Drive folder (default
`/Rakuten Kobo/`) — intended for Kobo's Google Drive sync. The extension is
fully functional for local download without any OAuth configuration.

Primary user: the owner, reading X articles on a Rakuten Kobo e-reader.

## Tech Stack

- Chrome Extension, Manifest V3, plain JavaScript — **no build step**.
- Vendored libraries in `vendor/`:
  - `jszip` — EPUB packaging (EPUB = ZIP of XHTML/OPF/NCX files).
  - `pdfmake` + `vfs_fonts` — real text PDFs (not screenshots).
- Google OAuth via `chrome.identity.getAuthToken`.
- Google Drive API v3 multipart upload via `fetch`.

### Why not MOBI
MOBI cannot be generated client-side (requires Calibre/kindlegen) and Kobo
devices do not read MOBI. EPUB is the Kobo-native format. Out of scope.

### Drive scope decision (optional feature)
`drive.file` scope can only see files the app itself created — it cannot see a
pre-existing `Rakuten Kobo` folder. We use the full
`https://www.googleapis.com/auth/drive` scope so the extension can locate a
folder the user already has. Consequence: OAuth consent shows the
"unverified app" warning; the user proceeds as their own test user.

The `oauth2.client_id` in manifest.json ships as a placeholder; the options
page detects the placeholder and shows the SETUP.md walkthrough instead of a
Connect button. No Drive code path runs unless `driveEnabled` is set in
`chrome.storage`.

## Commands

- Load dev build: `chrome://extensions` → Developer mode → "Load unpacked" → repo root
- Reload after changes: `chrome://extensions` → reload icon on the card
- View SW logs: `chrome://extensions` → "Service Worker" link on the card
- No build, no test runner (see Testing Strategy)

## Project Structure

```
manifest.json        → MV3 manifest (oauth2 block gets real client_id at setup)
src/background/
  service-worker.js  → Orchestration: chrome.identity token, Drive API calls,
                       local download via chrome.downloads (data: URL),
                       offscreen document lifecycle
src/content/         → Content scripts on x.com: namespace, sanitize,
  *.js                 detector, extractor (Draft.js DOM → structured JSON),
                       main (XATK_PROBE / XATK_EXTRACT handlers)
src/shared/convert.js→ chrome-free article → EPUB/PDF converters (also loaded
                       by test/article-fixture.html)
src/offscreen/       → Offscreen document: runs convert.js (jszip, pdfmake),
  offscreen.html/.js   fetches article images, returns bytes (base64) to the SW
src/popup/           → Extension popup: article status, EPUB/PDF buttons,
  popup.html/.js       Drive/connect status
src/options/         → Settings: Drive folder path, connect/disconnect
  options.html/.js     Google account
test/                → article-fixture.html harness + cover/photo PNGs
vendor/              → jszip.min.js, pdfmake.min.js, vfs_fonts.js
assets/              → extension icons
SETUP.md             → Step-by-step Google Cloud OAuth client setup guide
SPEC.md              → this file
IMPLEMENTATION_PLAN.md → staged plan (removed when all stages complete)
```

## Code Style

```js
// background.js — small async functions, chrome API promises, no classes
async function ensureFolderPath(token, path) {
  const segments = path.split("/").filter(Boolean);
  let parentId = "root";
  for (const name of segments) {
    parentId = await findOrCreateFolder(token, name, parentId);
  }
  return parentId;
}
```

- `const`/`let`, async/await, early returns, no classes unless stateful.
- Descriptive names (`articleId`, `folderPath`); camelCase throughout.
- Errors surface to the popup via `{ ok: false, error }` message results —
  never silently swallowed.
- No comments unless the "why" is non-obvious (e.g. Drive scope quirks).

## Testing Strategy

No test framework — pragmatic manual verification plus one fixture:

- `test/article-fixture.html` — static page mimicking the X article DOM so the
  extractor can be exercised without a live article.
- Manual checklist per stage in `IMPLEMENTATION_PLAN.md`.
- Verification: load unpacked, open fixture + a real `x.com/*/article/*` URL,
  click through to Drive upload; check folder contents in Drive web UI.

## Boundaries

- **Always:** verify each stage's checklist before moving on; keep manifest
  permissions minimal; sanitized filenames.
- **Ask first:** adding a build system or npm dependencies; requesting broader
  scopes; publishing to Chrome Web Store.
- **Never:** commit the OAuth client secret or tokens; request `drive.file` and
  assume it sees existing folders; scrape beyond the article DOM on the page.

## Success Criteria

- [ ] Popup shows "Article detected" + title on an `x.com/<u>/article/<id>` page,
      and a disabled state on non-article pages.
- [ ] One click produces an EPUB with title, author, publish date, body
      (headings, paragraphs, lists, quotes, code blocks), and embedded images.
      Opens in Calibre/Kobo without errors (validated EPUB structure).
- [ ] One click produces a PDF with selectable text, embedded images, page
      numbers.
- [ ] A local copy is saved via the browser download flow, with no Google
      setup required.
- [ ] With a Google account connected in options, the file also uploads to the
      configured Drive folder (default resolves or creates `/Rakuten Kobo/`)
      and appears in the Drive web UI; without a connection, conversion and
      local download work unchanged.
- [ ] Filename is `<sanitized-title>-<YYYYMMDD>.<ext>`.

## Open Questions

- Cover image handling in EPUB (article `cover_media` → EPUB cover) — implement
  if present, skip gracefully if absent.
- KaTeX/math blocks: render as image fallback or plain text placeholder —
  start with plain text, refine if needed.
