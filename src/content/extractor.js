/*!
 * x-article-to-kobo — article extractor.
 * Adapted from everettjf/x-article-export-pdf (MIT License).
 *
 * Turns the detected read-view container into an ordered list of segments
 * (headings, paragraphs, code, math, lists, quotes, images) that the EPUB and
 * PDF converters both consume.
 *
 * The Article read view is a Draft.js tree:
 *   - block-level content  ->  [data-block="true"] elements (H1..H6 / LI / DIV)
 *   - code blocks          ->  [data-testid="markdown-code-block"]
 *   - images               ->  [data-testid="tweetPhoto"] > img
 *   - math                 ->  .katex spans (LaTeX source in <annotation>)
 */
(function () {
  "use strict";

  const XATK = (window.XATK = window.XATK || {});
  const { sanitizeInline, plainText, normalizeForCompare, isFillerText } = XATK;

  function extractArticle(container) {
    const segments = [];
    const seenBlocks = new WeakSet();
    const seenCode = new WeakSet();

    let pendingList = null; // { ordered, items: [] }

    const flushList = () => {
      if (pendingList && pendingList.items.length) segments.push(pendingList);
      pendingList = null;
    };

    const walker = document.createTreeWalker(
      container,
      NodeFilter.SHOW_ELEMENT,
      null
    );

    while (walker.nextNode()) {
      const el = walker.currentNode;
      if (!el.getAttribute) continue;

      const testId = el.getAttribute("data-testid");

      // ----- Code blocks --------------------------------------------------
      if (testId === "markdown-code-block") {
        if (seenCode.has(el)) continue;
        seenCode.add(el);
        flushList();

        // Mark Draft blocks inside the code container as consumed so their
        // duplicated plain-text rendering is not picked up again.
        el.querySelectorAll('[data-block="true"]').forEach((n) =>
          seenBlocks.add(n)
        );
        const ancestor = el.closest('[data-block="true"]');
        if (ancestor) seenBlocks.add(ancestor);

        const langSpan = el.querySelector("span");
        const language = langSpan ? XATK.text(langSpan).trim() : "";
        const pre = el.querySelector("pre");
        const text = pre ? (pre.textContent || "").replace(/\s+$/, "") : "";

        if (text) segments.push({ type: "code", language, text });
        continue;
      }

      // ----- Images -------------------------------------------------------
      if (testId === "tweetPhoto") {
        const img = el.querySelector("img");
        if (img && img.src) {
          flushList();
          segments.push({
            type: "image",
            src: upgradeImageUrl(img.src),
            alt: img.alt || "",
          });
        }
        continue;
      }

      // ----- Block-level Draft content -----------------------------------
      if (el.getAttribute("data-block") === "true") {
        if (seenBlocks.has(el)) continue;
        seenBlocks.add(el);

        const tag = el.tagName.toUpperCase();

        if (tag === "LI") {
          const ordered = !!el.closest("ol");
          if (!pendingList || pendingList.ordered !== ordered) {
            flushList();
            pendingList = { type: "list", ordered, items: [] };
          }
          const html = sanitizeInline(el);
          // Same filler guard as text blocks: a blank Draft line inside a
          // list would otherwise become an empty bullet on the device.
          if (html && !isFillerText(plainText(el))) pendingList.items.push(html);
          continue;
        }

        flushList();

        if (/^H[1-6]$/.test(tag)) {
          const level = Number(tag.slice(1));
          const clone = el.cloneNode(true);
          clone.querySelectorAll(".katex").forEach((n) => n.remove());
          const html = sanitizeInline(clone);
          if (html) segments.push({ type: "heading", level, html });
          pushMath(el, segments);
          continue;
        }

        if (tag === "BLOCKQUOTE") {
          const html = sanitizeInline(el);
          if (html) segments.push({ type: "quote", html });
          continue;
        }

        // Block containing math: emit the prose, then each formula.
        if (el.querySelector(".katex")) {
          const clone = el.cloneNode(true);
          clone.querySelectorAll(".katex").forEach((n) => n.remove());
          const html = sanitizeInline(clone);
          if (html && !isFillerText(plainText(clone))) {
            segments.push({ type: "text", html });
          }
          pushMath(el, segments);
          continue;
        }

        const html = sanitizeInline(el);
        if (html && !isFillerText(plainText(el))) {
          segments.push({ type: "text", html });
        }
        continue;
      }
    }

    flushList();
    return dedupeCodeEcho(segments);
  }

  // KaTeX markup carries the LaTeX source in an <annotation> element; emit it
  // as a math segment (e-readers can't run KaTeX, so TeX source is the most
  // faithful portable representation).
  function pushMath(el, segments) {
    el.querySelectorAll(".katex").forEach((span) => {
      const ann = span.querySelector('annotation[encoding="application/x-tex"]');
      const mathNode = span.querySelector("math");
      const display =
        mathNode && mathNode.getAttribute("display") === "block"
          ? "block"
          : "inline";
      const tex = ann
        ? (ann.textContent || "").trim()
        : (span.textContent || "").trim();
      if (tex) segments.push({ type: "math", tex, display });
    });
  }

  // Draft sometimes emits a paragraph that is just the unstyled echo of the code
  // block that follows it ("python\n<same code>"). Drop those.
  function dedupeCodeEcho(segments) {
    const out = [];
    for (let i = 0; i < segments.length; i++) {
      const cur = segments[i];
      const next = segments[i + 1];
      if (cur && cur.type === "text" && next && next.type === "code") {
        const textNorm = normalizeForCompare(stripTags(cur.html));
        const codeNorm = normalizeForCompare(next.text);
        const langCode = normalizeForCompare(
          (next.language || "") + " " + next.text
        );
        if (textNorm === codeNorm || textNorm === langCode) continue;
      }
      out.push(cur);
    }
    return out;
  }

  function stripTags(html) {
    return String(html || "").replace(/<[^>]*>/g, " ");
  }

  function upgradeImageUrl(src) {
    try {
      const u = new URL(src);
      if (/pbs\.twimg\.com\/media\//.test(u.href)) {
        u.searchParams.set("name", "orig");
      }
      return u.href;
    } catch (_) {
      return src;
    }
  }

  // ---- Semantic (server-rendered) article view -------------------------------
  //
  // The newer article view is plain semantic HTML inside
  // [data-article-body-html]: <p> paragraphs (whitespace-pre-wrap), <h1..h6>,
  // <ul>/<ol>, <blockquote>, <pre>, <figure><a><img>. We map tags directly to
  // segments; inline emphasis/links go through the shared sanitizer.

  // Tags whose entire subtree is skipped.
  const SEM_SKIP = new Set([
    "STYLE", "SCRIPT", "NOSCRIPT", "TEMPLATE", "SVG", "BUTTON", "IFRAME",
    "SELECT", "TEXTAREA", "FORM", "NAV", "FOOTER", "HEADER",
  ]);

  // Tags emitted atomically — their subtree is consumed, never descended into.
  function markSubtree(el, seen) {
    seen.add(el);
    el.querySelectorAll("*").forEach((n) => seen.add(n));
  }

  const nl2br = (html) => html.replace(/\n/g, "<br>");

  function extractSemantic(container) {
    const segments = [];
    const seen = new WeakSet();

    const walker = document.createTreeWalker(
      container,
      NodeFilter.SHOW_ELEMENT,
      null
    );

    while (walker.nextNode()) {
      const el = walker.currentNode;
      if (seen.has(el)) continue;
      const tag = el.tagName.toUpperCase();

      if (SEM_SKIP.has(tag)) {
        markSubtree(el, seen);
        continue;
      }

      if (tag === "PRE") {
        markSubtree(el, seen);
        const codeEl = el.querySelector("code") || el;
        const cls = codeEl.className || el.className || "";
        const language = /language-([\w-]+)/.exec(cls)?.[1] || "";
        const text = (codeEl.textContent || "").replace(/\s+$/, "");
        if (text) segments.push({ type: "code", language, text });
        continue;
      }

      if (tag === "UL" || tag === "OL") {
        markSubtree(el, seen);
        const items = Array.from(el.children)
          .filter((c) => c.tagName.toUpperCase() === "LI")
          .map((li) => nl2br(sanitizeInline(li)))
          .filter(Boolean);
        if (items.length) {
          segments.push({ type: "list", ordered: tag === "OL", items });
        }
        continue;
      }

      if (tag === "BLOCKQUOTE") {
        markSubtree(el, seen);
        const html = nl2br(sanitizeInline(el));
        if (html) segments.push({ type: "quote", html });
        continue;
      }

      if (/^H[1-6]$/.test(tag)) {
        markSubtree(el, seen);
        const level = Number(tag.slice(1));
        const clone = el.cloneNode(true);
        clone.querySelectorAll(".katex").forEach((n) => n.remove());
        const html = sanitizeInline(clone);
        if (html) segments.push({ type: "heading", level, html });
        pushMath(el, segments);
        continue;
      }

      if (tag === "IMG") {
        seen.add(el);
        const src = el.src || el.getAttribute("src") || "";
        if (!src) continue; // broken/absent media — never emit a srcless image
        const parentLink = el.closest("a");
        const linkSrc =
          parentLink && /pbs\.twimg\.com\/media\//.test(parentLink.href || "")
            ? parentLink.href
            : null;
        const isMedia =
          /pbs\.twimg\.com\/media\//.test(src) || !!linkSrc ||
          !!el.closest("figure");
        if (!isMedia) continue; // avatars, emoji, UI chrome
        const fig = el.closest("figure");
        const cap = fig && fig.querySelector("figcaption");
        segments.push({
          type: "image",
          src: upgradeImageUrl(linkSrc || src),
          alt: el.alt || (cap ? XATK.text(cap).trim() : ""),
        });
        continue;
      }

      if (tag === "HR") {
        seen.add(el);
        segments.push({ type: "separator" });
        continue;
      }

      if (tag === "P") {
        // Math inside a paragraph: prose first, then each formula.
        if (el.querySelector(".katex")) {
          const clone = el.cloneNode(true);
          clone.querySelectorAll(".katex").forEach((n) => n.remove());
          const html = nl2br(sanitizeInline(clone));
          if (html && !isFillerText(plainText(clone))) {
            segments.push({ type: "text", html });
          }
          pushMath(el, segments);
          continue;
        }
        const html = nl2br(sanitizeInline(el));
        if (html && !isFillerText(plainText(el))) {
          segments.push({ type: "text", html });
        }
        continue;
      }

      // Everything else (DIV, SPAN, A, FIGURE, SECTION, ...) — descend.
    }

    return segments;
  }

  XATK.extract = function extract(detection) {
    if (!detection || detection.mode !== "article") return [];
    if (detection.flavor === "semantic") {
      return extractSemantic(detection.container);
    }
    return extractArticle(detection.container);
  };

  function waitForImages(imgs, timeoutMs) {
    const pending = imgs.filter((i) => !i.complete);
    if (!pending.length) return Promise.resolve();
    return Promise.race([
      Promise.all(
        pending.map(
          (img) =>
            new Promise((res) => {
              img.addEventListener("load", res, { once: true });
              img.addEventListener("error", res, { once: true });
            })
        )
      ),
      delay(timeoutMs),
    ]);
  }

  // Merge successive views of a virtualized article. X may unmount blocks as
  // the user scrolls, so extracting only after the sweep can omit its start.
  //
  // Boundary alignment runs in two passes:
  //   1. exact — segment keys (JSON) must match verbatim;
  //   2. fuzzy — the same logical block whose volatile details X rewrote
  //      between captures (image query params/alt, resolved link hrefs,
  //      whitespace/case) still counts as the same block.
  // The fuzzy pass only runs when exact alignment fails, and it never drops
  // unmatched segments: whatever does not align is concatenated, which is the
  // historical (safe) fallback.
  function mergeSnapshots(existing, next) {
    if (!next.length) return existing;
    if (!existing.length) return next;
    const oldKeys = existing.map((s) => JSON.stringify(s));
    const newKeys = next.map((s) => JSON.stringify(s));
    const same = (a, b) => a === b;
    const contains = (haystack, needle, eq) => {
      for (let i = 0; i <= haystack.length - needle.length; i++) {
        if (needle.every((key, j) => eq(haystack[i + j], key))) return true;
      }
      return false;
    };
    // Longest suffix of `a` that pairwise-equals a prefix of `b`.
    const boundaryOverlap = (a, b, eq) => {
      for (let n = Math.min(a.length, b.length); n > 0; n--) {
        let aligned = true;
        for (let i = 0; i < n; i++) {
          if (!eq(a[a.length - n + i], b[i])) {
            aligned = false;
            break;
          }
        }
        if (aligned) return n;
      }
      return 0;
    };

    // Pass 1: exact keys (the previously-working behavior, unchanged).
    if (contains(newKeys, oldKeys, same)) return next;
    if (contains(oldKeys, newKeys, same)) return existing;
    const exactOverlap = boundaryOverlap(oldKeys, newKeys, same);
    if (exactOverlap > 0) return existing.concat(next.slice(exactOverlap));

    // Pass 2: fuzzy keys. The overlap region must be emitted exactly once,
    // keeping the newer capture's rendering of shared blocks.
    //
    // Separator guard (audit item #21): `{type:"separator"}` segments carry
    // no content, so fuzzySegEqual pairs any <hr> with any other. A
    // misaligned window seam whose edge pair is two different separators
    // could then silently consume a boundary rule. Requiring exact identity
    // instead would make a legitimately shared <hr> at a fuzzy seam fall
    // through to the concatenation fallback and duplicate whole blocks, so
    // the overlap is kept but both sides' edge separators are emitted — a
    // boundary <hr> is never silently dropped, no text is duplicated, and
    // the worst case is two rules rendering stacked (the same <hr>
    // remounted between captures).
    if (contains(next, existing, fuzzySegEqual)) return next;
    if (contains(existing, next, fuzzySegEqual)) return existing;
    const fuzzyOverlap = fuzzyBoundaryOverlap(existing, next);
    if (fuzzyOverlap.n > 0) {
      const n = fuzzyOverlap.n;
      const head = existing.slice(0, existing.length - n);
      const parts = [head];
      if (fuzzyOverlap.leadSep) {
        parts.push([existing[existing.length - n]]);
      }
      parts.push(next.slice(0, n));
      if (fuzzyOverlap.trailSep && !(n === 1 && fuzzyOverlap.leadSep)) {
        parts.push([existing[existing.length - 1]]);
      }
      parts.push(next.slice(n));
      return [].concat(...parts);
    }
    return existing.concat(next);
  }

  // Volatile-detail-insensitive comparison for one pair of segments. Two
  // segments are the same logical block when their stable core matches even
  // if X rewrote volatile parts between captures (whitespace/case, link
  // hrefs resolved late, image query params or alt filled in later).
  // Fuzzy boundary alignment with the separator edge guard described at the
  // pass-2 call site: same shape as boundaryOverlap, but the result records
  // when the first (leadSep) or last (trailSep) pair of the alignment is two
  // different separator segments, so the merge can emit both sides' rule
  // instead of consuming one.
  function fuzzyBoundaryOverlap(a, b) {
    const isSep = (s) => !!s && s.type === "separator";
    for (let n = Math.min(a.length, b.length); n > 0; n--) {
      let aligned = true;
      let leadSep = false;
      let trailSep = false;
      for (let i = 0; i < n; i++) {
        const x = a[a.length - n + i];
        const y = b[i];
        if (!fuzzySegEqual(x, y)) {
          aligned = false;
          break;
        }
        if (i === 0 && isSep(x) && isSep(y) && x !== y) leadSep = true;
        if (i === n - 1 && isSep(x) && isSep(y) && x !== y) trailSep = true;
      }
      if (aligned) return { n, leadSep, trailSep };
    }
    return { n: 0, leadSep: false, trailSep: false };
  }

  function fuzzySegEqual(a, b) {
    if (a === b) return true;
    if (!a || !b || a.type !== b.type) return false;
    const normText = (s) => normalizeForCompare(String(s || ""));
    // Case-preserving variant for verbatim content (code, TeX): collapsing
    // whitespace is safe there, lowercasing is not ("\\Pi" != "\\pi").
    const flat = (s) => String(s || "").replace(/\s+/g, " ").trim();
    switch (a.type) {
      case "image": {
        const pa = imageUrlPath(a.src);
        return !!pa && pa === imageUrlPath(b.src);
      }
      case "heading":
        return (
          a.level === b.level &&
          normText(stripTags(a.html)) === normText(stripTags(b.html))
        );
      case "quote":
      case "text":
        return normText(stripTags(a.html)) === normText(stripTags(b.html));
      case "code":
        return (
          (a.language || "") === (b.language || "") &&
          flat(a.text) === flat(b.text)
        );
      case "math":
        return a.display === b.display && flat(a.tex) === flat(b.tex);
      case "list":
        return (
          a.ordered === b.ordered &&
          a.items.length === b.items.length &&
          a.items.every(
            (item, i) =>
              normText(stripTags(item)) === normText(stripTags(b.items[i]))
          )
        );
      case "separator":
        // Content-free: any separator pairs with any other. The merge's
        // fuzzyBoundaryOverlap refuses such a pair at an overlap edge so a
        // misaligned seam cannot silently consume a boundary <hr>.
        return true;
      default:
        return JSON.stringify(a) === JSON.stringify(b);
    }
  }

  // Path-only identity for image sources: X may rewrite query params
  // (?name=, ?format=) between captures without changing the media itself.
  function imageUrlPath(src) {
    const s = String(src || "");
    if (!s) return "";
    try {
      return new URL(s).pathname;
    } catch (_) {
      return s.split("?")[0];
    }
  }

  // Capture each viewport before X can unmount it. A tall article is swept
  // even when it has no images; otherwise text-only articles can be truncated.
  // mergeSnapshots is exposed alongside it for regression tests.
  XATK.mergeSnapshots = mergeSnapshots;
  XATK.extractComplete = async function extractComplete(detection) {
    if (!detection || detection.mode !== "article") return XATK.extract(detection);
    const scope =
      detection && detection.container && detection.container.querySelectorAll
        ? detection.container
        : document;

    const initial = XATK.extract(detection);
    const imgs = Array.from(scope.querySelectorAll("img"));
    const rect = scope.getBoundingClientRect();
    const needsSweep =
      rect.height > window.innerHeight * 1.2 ||
      imgs.some((img) => !img.complete);
    if (!needsSweep) return initial;

    const startX = window.scrollX;
    const startY = window.scrollY;
    const top = Math.max(0, rect.top + startY);
    const bottom = top + Math.max(rect.height, scope.scrollHeight);
    const step = Math.max(window.innerHeight * 0.8, 500);
    let captured = [];

    try {
      for (let y = top; y <= bottom; y += step) {
        window.scrollTo(startX, y);
        await delay(140);
        const current = XATK.detect();
        if (current.mode === "article") {
          captured = mergeSnapshots(captured, XATK.extract(current));
        }
      }
    } finally {
      window.scrollTo(startX, startY);
    }
    await delay(120);
    await waitForImages(Array.from(scope.querySelectorAll("img")), 2500);
    return captured.length >= initial.length ? captured : initial;
  };

  function delay(ms) {
    return new Promise((res) => setTimeout(res, ms));
  }

  // ---- Minimum-content heuristic (thin/gated pages) ---------------------------
  //
  // A gated page can still ship the article shell (canonical metas, title h1,
  // a [data-article-body-html] hook holding only the free preview), so
  // detection succeeds and extraction returns just the teaser — which used to
  // convert into a near-empty EPUB/PDF with no warning. assessContent() runs
  // on the extracted segments and rejects the export when the text volume is
  // too small to be a real article.
  //
  // What counts as "content": plain words from text/heading/quote/list/code/
  // math segments. Each image counts as IMAGE_WORD_EQUIVALENT words so an
  // image-led short article is not falsely flagged (a gated shell shows its
  // cover via og:image, which is never a segment).
  //
  // Rejection (ok=false, gated=true) fires on either signal, checked only
  // below the MIN_CONTENT_WORDS comfort threshold:
  //   1. Gating boilerplate — "sign up to keep reading"-style phrases in the
  //      extracted text or the detected container. Wording is kept specific
  //      (a phrase around read/reading) so an author's own "subscribe to my
  //      newsletter" sign-off cannot trigger it.
  //   2. Shell-heavy page — content so small (VERY_THIN_WORDS) that page
  //      chrome (text outside the detected container) is both substantial
  //      (MIN_BOILERPLATE_WORDS) and dwarfs it (BOILERPLATE_RATIO). This
  //      catches gates whose teaser wording we do not know yet. A real
  //      article body this short is implausible for the longform format.
  // Everything else under the threshold — the borderline short article with
  // no gating signals — is exported as-is: skipping a legitimate short
  // article would be a worse failure than a short book.

  const MIN_CONTENT_WORDS = 60;
  const IMAGE_WORD_EQUIVALENT = 40;
  const VERY_THIN_WORDS = 25;
  const MIN_BOILERPLATE_WORDS = 150;
  const BOILERPLATE_RATIO = 5;

  const GATING_PATTERNS = [
    /sign (?:up|in) to (?:keep )?read(?:ing)?/,
    /log ?in to (?:keep )?read(?:ing)?/,
    /subscribe to (?:keep )?read(?:ing)?/,
    /create (?:an|your) (?:free )?account to (?:keep )?read/,
    /to keep reading this (?:article|story|post)/,
    /(?:unlock|read) the (?:rest|full) (?:of )?this (?:article|story|post)/,
    /(?:available|exclusive) to (?:x|twitter) premium/,
  ];

  function segmentText(segment) {
    switch (segment.type) {
      case "text":
      case "quote":
      case "heading":
        return stripTags(segment.html);
      case "list":
        return (segment.items || []).map(stripTags).join(" ");
      case "code":
        return segment.text || "";
      case "math":
        return segment.tex || "";
      default:
        return "";
    }
  }

  function countWords(text) {
    return String(text || "").split(/\s+/).filter(Boolean).length;
  }

  // Page text outside the detected container = shell/nav boilerplate.
  function boilerplateWords(container) {
    const body = document.body;
    if (!body) return 0;
    if (!container || !container.contains) return countWords(XATK.text(body));
    // The container is a subtree of the body, so subtracting its text from
    // the body's text is the boilerplate regardless of nesting depth.
    return Math.max(
      0,
      countWords(XATK.text(body)) - countWords(XATK.text(container))
    );
  }

  XATK.assessContent = function assessContent(segments, container) {
    const verdict = { ok: true, gated: false, words: 0, boilerplate: 0 };
    if (!Array.isArray(segments) || !segments.length) return verdict;

    let words = 0;
    const extractedTexts = [];
    for (const s of segments) {
      const text = segmentText(s);
      if (s.type === "image") words += IMAGE_WORD_EQUIVALENT;
      if (text) {
        words += countWords(text);
        extractedTexts.push(text);
      }
    }
    verdict.words = words;
    if (words >= MIN_CONTENT_WORDS) return verdict;

    const containerText = container ? XATK.text(container) : "";
    const haystack = normalizeForCompare(
      extractedTexts.join("\n") + "\n" + containerText
    );
    if (GATING_PATTERNS.some((re) => re.test(haystack))) {
      verdict.ok = false;
      verdict.gated = true;
      return verdict;
    }

    if (words < VERY_THIN_WORDS) {
      const boilerplate = boilerplateWords(container);
      verdict.boilerplate = boilerplate;
      if (
        boilerplate >= MIN_BOILERPLATE_WORDS &&
        boilerplate >= words * BOILERPLATE_RATIO
      ) {
        verdict.ok = false;
        verdict.gated = true;
      }
    }
    return verdict;
  };
})();
