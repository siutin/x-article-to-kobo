# Task Spec: hardening-001 — Validation & hardening pass

Source: group stand-up decision (Researcher shortlist #1+#2 combined) + deferred nits
from the QA review (Reviewer, item:1). Companion to `docs/specs/qa-fixes-001-cover-pipeline.md`.

**Precondition:** PR #1 (cover-pipeline blockers) reviewed PASS and merged. This spec's
code work starts only after that merge, so the diff base is clean.

**Goal:** harden the extension against real-world inputs and validate the full flow on
actual hardware, before any thought of store distribution. Three workstreams, parallelizable:

## A — Deferred nits (code; Coder)

From the QA review, all previously out of scope. Small, independent, each lint-clean:

- **A1. Drive folder race** — `service-worker.js:103` `ensureFolderPath` does
  find-then-create; two rapid uploads can create duplicate folders. Fix: create first
  and treat "already exists" (409/`fileId` conflict) as success, or re-find on conflict.
- **A2. Resumable-upload retry** — `service-worker.js:132–175` no retry on transient
  failure mid-chunk. Fix: retry a failed chunk (e.g. 3 attempts, small backoff) using
  the resumable session URI; surface a clear error only when retries are exhausted.
- **A3. `uploadToDrive` undefined-return** — success can in theory be reported without a
  resulting file id. Fix: guarantee a thrown error or a returned file id, never undefined.
- **A4. Popup self-XSS** — `popup.js:75` interpolates user-set `s.folderPath` via
  `innerHTML`. Fix: build with `textContent`/`createElement` (keep the existing link).
- **A5. Data-URL download buffering** — downloads go through base64 data URLs, tripling
  memory on image-heavy articles. Fix only if cheap without new deps (Blob URL /
  `chrome.downloads` with a blob); otherwise document the limit in README and close.

**Acceptance (A):** each fix independent; `test/convert.test.mjs` still green; new
behavior for A1–A3 covered by unit checks where testable without network; `npm run lint` clean; no new dependencies.

## B — Edge-case audit (code; Coder, after A)

Audit extraction/conversion against: very long articles (virtualized scroll-sweep merge
limits), missing/failed media (already graceful — confirm), login-gated articles
(expected: clear user-facing error, not a silent empty EPUB). Fix the small findings;
log the rest on the item with a recommendation. No scope growth beyond that.

## C — Real-device validation (owner; checklist by Researcher)

Bots cannot side-load to a Kobo — this is a structured owner run:

- Researcher prepares the checklist: 4–6 representative X Articles (short text-only,
  image-heavy, long thread, paywalled/login-gated, non-Latin text), and per-format
  on-device checks (cover renders, fonts, images, TOC, scroll/pagination).
- Owner runs it on an actual Kobo after A lands; results decide whether export format
  work is needed before distribution.

## Order & handoff

1. PR #1 verdict + merge (Reviewer gating).
2. A → B sequential for Coder; C checklist can be prepared in parallel anytime.
3. Spec + qa-fixes-001 land in `docs/specs/` with PR #1's docs commit.

## Out of scope

Store packaging/listing (separate spec once C confirms the core flow), any new features.
