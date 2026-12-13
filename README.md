# x-article-to-kobo

Export X (Twitter) long-form **Articles** to **EPUB** or **PDF** — for comfortable
reading on a Kobo e-reader (or anywhere else). One click downloads the file
locally; optionally, send it straight to a Google Drive folder
(e.g. `/Rakuten Kobo/`, which Kobo devices sync from automatically).

No build step, no backend, no tracking. Plain Manifest V3 JavaScript.

![Popup: detected article with EPUB/PDF, Download and To Drive actions](assets/screenshot-popup.png)

## Features

- **Detects X Articles** on `x.com/<user>/article/<id>` and `x.com/i/article/<id>`
  — toolbar badge `A` + tooltip shows the parsed title
- **Rich extraction** — headings, paragraphs with links/bold/italic/code,
  lists, quotes, code blocks, images, cover, byline, publish date
- **EPUB** — valid OCF package (jszip): cover page, embedded images, chapter
  navigation, clean stylesheet
- **PDF** — selectable text (pdfmake): styled headings, code/quote blocks,
  embedded images, page numbers
- **CJK font embedding** — articles containing CJK text (zh/ja/ko) embed a
  runtime-subsetted Noto Sans CJK (~100 KB, HarfBuzz wasm) so the output
  renders on devices without CJK system fonts; `dc:language` and `xml:lang`
  follow the dominant script. Other non-Latin scripts (Cyrillic, Arabic, …)
  are left to the reader's own font fallback — no CJK font is downloaded.
- **Two delivery options**
  - **Download** — saves locally via `chrome.downloads`, zero setup
  - **To Drive** — uploads to your configured Drive folder with a real
    progress bar (resumable chunked upload)
- **Google Drive is optional** — the extension works fully without connecting
  an account

## Install

```bash
git clone <this-repo>
```

1. Open `chrome://extensions`
2. Enable **Developer mode** (top-right)
3. **Load unpacked** → select the cloned folder

Done — open any X Article and click the toolbar icon. The extension ID is
stable across reloads (`manifest.json` ships a fixed `key`):
`cagamnnfehfamkigfedgfgedfjfddfnh`.

## Usage

1. Open an X Article page — the toolbar icon shows an `A` badge and the
   tooltip reads `Export to Kobo: <title>`
2. Click the icon — the popup shows the parsed title + byline
3. Pick **EPUB** or **PDF**, then:
   - **Download** → file lands in your downloads folder
   - **To Drive** → uploads to your Drive folder with a progress bar

## Google Drive upload (optional)

Drive upload needs a one-time (~10 min, free) OAuth setup in Google Cloud
Console — see **[SETUP.md](SETUP.md)** for the walkthrough, then
**Extension options → Connect Google Drive**. Default folder:
`/Rakuten Kobo/` (found or created; configurable in options).

Note: the extension requests the full `drive` scope — required to see a
folder created by Kobo's own Drive integration (`drive.file` can't see
folders it didn't create itself). Google will show an "unverified app"
warning for personal Testing-mode apps — expected; proceed via Advanced.

## How it works

```
x.com article page
 └─ src/content/    detect + walk the article DOM → structured segments
       │            (X has at least three render variants — handled)
       ▼
 src/offscreen/    EPUB (jszip) / PDF (pdfmake) + image fetching
       ▼
 src/background/   service worker — chrome.downloads and/or Drive upload
```

- `src/content/` — detection + extraction. X renders articles in (at least)
  three markup variants: a Draft.js read view (`twitterArticleReadView`,
  seen logged-in), a server-rendered semantic view (`[data-article-body-html]`,
  seen logged-out), and meta-tag fallbacks. All selectors live in
  `detector.js` so a future X redesign is a one-file patch.
- `src/shared/convert.js` — segment → EPUB/PDF converters (no chrome APIs,
  testable in isolation)
- `src/shared/cjk-font.js` — fetches/caches the Noto CJK coverage font and
  subsets it via vendored `harfbuzz-subset.wasm`
- `src/popup/`, `src/options/` — UI
- `vendor/` — vendored `jszip`, `pdfmake`, `vfs_fonts`, `harfbuzz-subset.wasm`
  (no bundler needed)
- `test/` — DOM fixture exercising the extraction pipeline

## Develop

```bash
npm install
npm run lint
```

Then edit, hit **reload** on `chrome://extensions`, refresh the article page.

## Permissions

| Permission | Why |
|---|---|
| `downloads` | Save the generated file locally |
| `identity` | OAuth token for Drive (only when you connect) |
| `offscreen` | EPUB/PDF conversion needs DOM APIs unavailable in a service worker |
| `storage` | Sync settings (Drive folder, connection state) |
| `x.com`, `twitter.com`, `pbs.twimg.com` | Read article pages + fetch images |
| `googleapis.com` | Drive API (only when connected) |

## Known limits

- **Memory on large downloads** — downloaded files travel through a base64
  `data:` URL (blob URLs are unavailable in service-worker contexts), so peak
  memory is roughly 3× the article's media size on image-heavy pieces; very
  large articles may be limited by available memory. Avoiding this needs a
  blob-URL handoff from the offscreen document that outlives the download —
  deferred as not worth the lifecycle risk for now.

## Acknowledgements

Content-script detection/extraction adapted from
[everettjf/x-article-export-pdf](https://github.com/everettjf/x-article-export-pdf)
(MIT License).

Subsets of [Noto Sans CJK](https://github.com/notofonts/noto-cjk)
(SimplifiedChinese, SIL Open Font License 1.1) are embedded at export time;
glyph shaping/subsetting uses the vendored
[HarfBuzz](https://github.com/harfbuzz/harfbuzz) `hb-subset` wasm build
(MIT-style license).
