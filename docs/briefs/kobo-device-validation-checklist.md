# Kobo real-device validation checklist (Workstream C)

Owner run — bots can't side-load to hardware. Fill in pass/fail per line; results
decide whether export-format work is needed before distribution (hardening-001 §C).
Run **after workstream A merges**, so the test build includes the cover-pipeline fixes.

Prep: load the unpacked extension in Chrome (`cagamnnfehfamkigfedgfgedfjfddfnh`),
connect Drive per `SETUP.md` (folder `/Rakuten Kobo/`), and have a USB cable for
manual side-load as fallback.

## 1. Test articles (4–6)

Pick real X Articles matching these profiles. Try to find ones you can re-visit,
and for #3 export **both logged-in and logged-out** — the detector handles three
markup variants (Draft.js read view logged-in, semantic view logged-out, meta-tag
fallback), and only the first two are exercised by the fixture.

| # | Profile | Why it's representative |
|---|---|---|
| 1 | Short text-only article | Baseline: extraction, title/byline, no images |
| 2 | Image-heavy article **whose cover also appears inline** | Cover collision regression fixed in PR #1 — worst case for both formats |
| 3 | Same article exported logged-in **and** logged-out | Both detector markup variants |
| 4 | Long article (many screens) | Scroll-sweep merge limits; memory buffering |
| 5 | Structure-rich: headings, lists, quotes, code blocks, links | Styling fidelity is the point of the converters |
| 6 | Non-Latin text (CJK and/or Arabic) + emoji | Font coverage on Kobo |
| 7 | Login-gated / paywalled article | Expect a clear error, never a silent empty file |

## 2. Export-side checks (browser, before device)

- [ ] Popup shows parsed title + byline for every article above
- [ ] **Download** produces `.epub` / `.pdf` for each
- [ ] **To Drive** uploads with a working progress bar; file visible in `/Rakuten Kobo/`
- [ ] Login-gated article (#7): visible, sensible error — no empty EPUB/PDF produced
- [ ] Unzip one EPUB: `images/cover.*` present, every `content.xhtml` `img src` resolves,
  exactly one `properties="cover-image"` manifest item (matches test expectations)

## 3. On-device — EPUB (side-load: USB copy, or Kobo Drive sync if configured)

- [ ] Cover thumbnail shows in the Kobo library
- [ ] Opens without a parse error; title + byline page renders first
- [ ] Inline images render, in the right order, right after their text
- [ ] Cover renders inline where the article repeats it (#2)
- [ ] TOC entry present and navigates to the article
- [ ] Headings render distinct from body (bigger, sans-serif vs Georgia-ish serif)
- [ ] Code blocks / quotes visually distinct; `pre` text not clipped
- [ ] Long article (#4): page-through whole thing, no truncation or stuck rendering
- [ ] Non-Latin text (#6) renders correctly (no tofu), emoji acceptable-or-noted

## 4. On-device — PDF

- [ ] Cover page renders (correctly sized, not stretched)
- [ ] Text is selectable (not rasterized)
- [ ] Page numbers present in footer
- [ ] Headings styled, code/quote blocks distinct
- [ ] Images render; oversized images don't overflow the page
- [ ] Long article (#4): all pages present, no blank-page gaps
- [ ] Note: pdfmake links may not survive on Kobo — record whether in-article
  links are tappable, acceptable, or dead (known PDF-on-e-ink trade-off)

## 5. Verdict

- Pass/fail per format; anything failing goes back to Architect as a finding with
  the article used, the step number, and (if possible) a photo of the device screen.
- Gate: **both formats readable on-device** → store packaging spec may be drafted.
  Fails on format level (fonts, images, pagination) → export-format work first.
