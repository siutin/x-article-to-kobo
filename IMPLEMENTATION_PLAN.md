# Implementation Plan: x-article-to-kobo

## Stage 1: Skeleton + extraction
**Goal**: Loadable MV3 extension; content script detects X article pages and
extracts structured article JSON (title, author, date, ordered blocks:
heading/paragraph/list/quote/code/image/separator, image URLs).
**Success Criteria**: Popup shows title + block count on a real article page
and on `test/article-fixture.html`; disabled state elsewhere.
**Status**: Complete — verified via Playwright: content script injected on a
routed `x.com/<u>/article/<id>` page, probe + extract returned correct
segments, byline, cover, publishedAt.

## Stage 2: EPUB conversion
**Goal**: Offscreen document converts article JSON → valid EPUB (OPF, NCX/nav,
XHTML chapters, embedded images fetched with host permissions).
**Success Criteria**: EPUB downloads locally, opens in an EPUB reader /
`epubcheck`-clean structure, images render.
**Status**: Complete — verified: mimetype STORED first, all XML parses,
images embedded, `chrome.downloads` completes the file.

## Stage 3: PDF conversion
**Goal**: Same JSON → pdfmake document (title page info, flowed body, embedded
images, page numbers) → PDF bytes → local download.
**Success Criteria**: PDF downloads locally, text selectable, images present.
**Status**: Complete — verified: valid %PDF-1.3, download completes, images +
cover embedded, links/annotations present.

## Stage 4: Google Drive upload (optional)
**Goal**: `chrome.identity` OAuth (full `drive` scope); resolve/create the
configured folder path; multipart upload; options page for folder path +
connect/disconnect; SETUP.md OAuth walkthrough. Extension works end-to-end
without this stage.
**Success Criteria**: File appears in the configured Drive folder; disconnect
and error states handled; SETUP.md followed end-to-end on a fresh profile.
**Status**: Implemented — gated paths verified (status/connect/disconnect
messaging, oauthConfigured detection, defaults). Live upload requires the
user's OAuth client ID per SETUP.md; verified as far as possible without one.
