# Agent guidelines — x-article-to-kobo (browser extension)

## Anonymity & secrets — read before ANY commit

This repo is **public**. Everything you write — code, comments, docs,
fixtures, commit messages, filenames — is permanently published.

- Never commit: real hostnames/machine names, external IPs, absolute
  paths containing `/home/<user>`, email addresses, OAuth client secrets
  or tokens, Google account details beyond what docs already state.
- Use placeholders in docs/examples: `<SERVER_IP>`, `<USER>`, `<CLIENT_ID>`.
- Secrets live ONLY in `chrome.storage` / GCP console — never inline.
  `.dev.vars`, `.env*`, `client_secret*.json`, `*.pem/p12/key` are refused
  by the pre-commit hook — never `-f` add.
- Extend `.githooks/denylist.local` (untracked) with private strings the
  hook can't pattern-match (your hostname, IP, etc.).
- **No agent attribution in commits** — no "Generated with",
  "Co-Authored-By", or tool-name trailers.
- Before publishing, zipping for the store, or force-pushing: audit full
  history with the `git-secret-scrub` skill.
- If you find a leak: say so immediately — rotate the secret FIRST, then
  scrub history. Never silently rewrite.

## Project specifics

- MV3, **classic scripts only** (no bundler/modules in extension pages) —
  everything hangs off the `XCONVERT`/`XATK` globals. Load order matters:
  vendor → `shared/cjk-font.js` → `shared/convert.js` → page script.
- Offscreen document does conversion: `src/offscreen/offscreen.html`.
- CJK: `cjk-font.js` fetches NotoSansCJKsc, subsets via vendored
  `harfbuzz-subset.wasm`; EPUB embeds it, PDF registers it into pdfmake's
  vfs (mutate the `vfs` object, `addFonts` REPLACES the whole map —
  Roboto must be re-declared).
- Verify: `npm run lint` + `npm test` (node harness in `test/` — stubs
  fetch/FileReader/Image/DOMParser, fixture font `test/cjk-fixture.otf`).
