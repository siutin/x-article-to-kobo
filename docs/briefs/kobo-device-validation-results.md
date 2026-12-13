# Kobo validation — export-side gate results (section 2)

**Build under test:** `main` @ `f1c61bb` (post-PR-#1 merge)
**Run:** 2026-12-05, automated — headless Chromium 159 + Playwright driving the
extension's real message paths (`XATK_PROBE`/`XATK_EXTRACT` on tabs,
`XATK_CONVERT`/`XATK_DRIVE_*` on the service worker), plus the real `popup.js`
UI against a live tab.
**Logged-out semantic view** was exercised for every article (the logged-in
Draft.js variant needs the owner's X session).

## Articles used

| # | Article | Segments | Profile match |
|---|---------|----------|---------------|
| 1 | `x.com/DimitrisPapail/article/2026531440414925307` — "You Don't Need to Run Every Eval" | 113 (text, headings, 9 imgs) | baseline + images |
| 2 | `x.com/bloggersarvesh/article/2088983373859725755` — "If I woke up bankrupt…" | 90 (headings, quotes, 3 imgs) | image-heavy |
| 3 | `x.com/thedankoe/article/2010751592346030461` — "How to fix your entire life in 1 day" | 163 (headings, lists, quotes, separators, 2 imgs) | long + structure-rich |
| 4 | `x.com/0xKiyoro/article/2107135100911563017` — "24/7 AI Trading Desk (Full Course)" | 117 (headings, lists, separators, 7 imgs) | long + structure-rich |
| 5 | `x.com/0xjmori/article/2109648700897116554` — "Grok Bot + Opus 5.5: 12 Steps" | 25 (headings, separators, 2 imgs) | short baseline |

Coverage gaps vs §1: no article in this set repeats its **cover inline**
(PR #1 collision path not triggered); **logged-in Draft.js view** untested;
**CJK** — no live URL in set, but a prior export in `~/Downloads`
(`Gemini-4-实现了-Agentic-软件工程-20261203.epub`, produced by this extension)
passes the same package checks below (CJK text in content.xhtml, cover + 10
images, valid OCF). Font rendering on-device remains a §3 question.

## §2 Export-side checks — results

- [x] **Popup shows parsed title + byline for every article** — all 6 probes
  returned `mode:"article"` with correct title/byline via the semantic
  detector. Real `popup.js` verified on the Dan Koe article: status "Article
  detected", title, `DAN KOE @thedankoe` byline, both buttons enabled.
  Toolbar badge `A` + tooltip `Export to Kobo: <title>` confirmed via
  `chrome.action.getBadgeText/getTitle`.
- [x] **Download produces `.epub` / `.pdf` for each** — 10/10 conversions
  `ok`, `downloaded:true`, real filenames (`<title>-<yyyymmdd>.<ext>`).
  Verified through the actual popup buttons too: EPUB and PDF clicks each
  ended in "… — downloaded ✓".
- [ ] **To Drive uploads with a working progress bar** — **BLOCKED: owner
  step.** OAuth client ID is configured (`oauthConfigured:true`,
  `driveEnabled:false`). The not-connected gate itself verified: popup shows
  "Drive: off — connect in options"; clicking To Drive shows "Drive not
  connected — connect it in options." and opens the options page. Actual
  consent + upload needs a headed browser with the owner's Google account
  (`getAuthToken({interactive:true})` cannot complete headless).
- [x] **Login-gated article: visible, sensible error** — `x.com/i/article/…`
  logged out redirects to login onboarding; probe returns `mode:"none"` →
  popup would show "No X article detected on this page." and both buttons
  stay disabled. No empty file produced.
- [x] **Unzip EPUB structure** — all 5 EPUBs: `mimetype` first + STORED,
  `application/epub+zip`, exactly **one** `properties="cover-image"` manifest
  item, `OEBPS/images/cover.jpg` + N inline images, every `content.xhtml`
  `img src` resolves, `nav.xhtml` + `toc.ncx` present.
- [x] **PDF sanity** — all 5 PDFs: `%PDF-1.3` header, `%%EOF` trailer,
  3–15 pages, sizes 0.4–2.3 MB.

## Artifacts

- EPUBs + PDFs: `/tmp/xatk-validate/dl/` (10 files, GUID→filename mapped)
- Popup screenshot: `/tmp/xatk-validate/popup-article.png`
- Harness + logs: `/tmp/xatk-validate/harness.js`, `run3.log`, `results.json`

## Handoff notes for the owner run

1. Connect Drive once in a real browser (options → Connect), then re-run the
   To Drive leg — progress bar + `/Rakuten Kobo/` folder.
2. For the logged-in Draft.js variant, load the same URLs in signed-in Chrome.
3. To hit the PR #1 collision case, pick an article where the cover image
   also appears mid-body (check `coverUrl` vs inline `img src` media IDs).
4. On-device sections 3–4 still need the Kobo + USB/Drive sync.
