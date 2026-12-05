# Task Spec: qa-fixes-001 — Cover-pipeline fixes from QA review

Source: QA/review pass of the conversion pipeline (findings logged by Reviewer, item:1).
Both defects verified against `src/shared/convert.js` on `main` (e83e28a).
Scope: **blocking fixes only**. The non-blocking nits from the same review are deferred
to the later hardening pass (see IMPLEMENTATION_PLAN follow-ups) — do not fold them in here.

## Fix 1 — EPUB: cover URL reused as inline image breaks the package

**File:** `src/shared/convert.js`, `segmentsToXhtml()` (~lines 144–190)

**Root cause:** the cover is seeded into `imgIds` as `images/cover.<ext>` before the
segment loop. When a body segment's `seg.src === article.coverUrl`, the image case
unconditionally does `imgIds.set(seg.src, images/imgN.<ext>)`, overwriting the cover
entry. Result:

- the zip loop writes only `images/imgN.ext`, so `content.xhtml`'s cover figure
  references an `images/cover.ext` file that is never packaged (dangling reference);
- the `properties="cover-image"` declaration then attaches to the `imgN` manifest item.

**Fix:** in the image case, if `seg.src === article.coverUrl`, reuse the existing
`imgIds` entry (`images/cover.<ext>`) instead of allocating a new `imgN` — the body
`<img>` should reference the same href as the cover. No new zip entry, no duplicate.

**Constraints:**
- manifest keeps exactly one item for that URL: `id="cover-img"`,
  `properties="cover-image"`, href `images/cover.<ext>`, correct media-type;
- EPUB must remain valid: every `src` in `content.xhtml` resolves to a packaged file;
- inline-only and cover-only articles behave exactly as before.

## Fix 2 — PDF: cover with undecodable image can kill the whole document

**File:** `src/shared/convert.js`, `pushCover()` (~lines 389–401)

**Root cause:** `pushCover` reads `c.dims` and pushes a pdfmake image node with
`width: w * scale` without checking dimensions. The inline-image path already guards
with `if (!fetched || !fetched.dims.w) continue;` (~line 473); `pushCover` does not,
so a cover that downloads but fails to decode (`w` = 0/NaN) reaches pdfmake and can
throw, failing the entire PDF export.

**Fix:** extend the guard in `pushCover` to `if (!c || !c.dims || !(c.dims.w > 0)) return;`
— same semantics as the inline path. Article exports without the cover; body is intact.

## Acceptance criteria

1. EPUB built from an article whose cover URL also appears as an inline image:
   - `OEBPS/images/cover.<ext>` exists in the zip;
   - no dangling `images/cover.ext` reference in `content.xhtml`;
   - exactly one manifest item carries `properties="cover-image"` and its href resolves.
2. PDF built from an article whose cover downloads but decodes to width 0/NaN:
   export succeeds; document renders without the cover page image; no throw.
3. Regressions: cover-only article, inline-only article, and no-image article all
   produce output identical in structure to before (byte-identical is not required).
4. `npm run lint` clean; no new dependencies.

## Test expectations

Repo has no test runner yet (by design, "no build step"). For this task:
- minimum: a documented manual check per criterion 1–2 using `test/article-fixture.html`
  (variant with `coverUrl` repeated as an inline image; variant with a corrupt cover);
- optional, preferred if cheap: a small Node script `test/convert.test.mjs` covering the
  two cases via the existing vendored libs — only if it needs no new tooling.

## Out of scope (deferred to hardening pass)

Data-URL download buffering, `ensureFolderPath` race, resumable-upload retry,
popup `innerHTML` from user-set folder path, `uploadToDrive` undefined-return path.
