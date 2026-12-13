/*!
 * x-article-to-kobo — extraction regression checks (plain Node + jsdom).
 *
 * workstream B tooling: runs the real content scripts
 * (namespace/sanitize/detector/extractor) inside a jsdom of
 * test/article-fixture.html, exercising the same XATK.detect()/XATK.extract()
 * path the popup uses — no browser required.
 *
 *   node test/extract.test.mjs
 *
 * Covering:
 *   1. Draft-flavor detection on the fixture page (mode/flavor/title,
 *      byline, publishedAt, cover URL).
 *   2. Segment walk: every block kind in the fixture (headings, inline-rich
 *      paragraphs, both list kinds, quote, code block, inline math, image).
 *   3. Sanitizer units: safe/unsafe hrefs, t.co display-URL resolution,
 *      x.com-relative links, img alt passthrough.
 *   4. Negative detection: a non-article page reports mode "none" and
 *      extracts nothing.
 * workstream B (edge-case audit):
 *   5. Semantic-flavor variant (semantic-fixture.html): title/byline/date/
 *      cover resolution + full segment walk, broken srcless figure images
 *      dropped, avatar/profile images not treated as media.
 *   6. Login-gated article (gated-fixture.html): detection reports "none"
 *      and extraction yields [] — an error surfaces, never a silent export;
 *      metadata still resolves from canonical metas.
 *   7. Draft missing media: empty / srcless tweetPhoto containers are
 *      skipped without breaking the surrounding segment sequence.
 *   8. Draft fallback variant: route + >=3 data-blocks inside <article>
 *      detects without the read-view testids (og:title fallback).
 *   9. Very long virtualized article: scroll-sweep snapshots with mutually
 *      unmounting windows merge into one complete ordered segment list.
 *   10. Draft blank list lines (br-only / "\n" placeholder) are dropped so
 *      they cannot become empty bullets on the device.
 *  12. Live-article regression (live-semantic-fixture.html, sanitized from
 *      the real server-rendered page): cover resolves on the semantic
 *      flavor via the explicit cover hook (name=orig upgrade), og:image
 *      fallback fires when the header cover is absent, a profile_images
 *      avatar is never used as cover, and a page with no og:image and no
 *      header img yields null without error.
 *  13. Snapshot-merge boundary alignment (mergeSnapshots): exact overlap
 *      still merges as before, a fuzzy boundary — the same block whose
 *      volatile details X rewrote between captures (image query params/
 *      alt, resolved link hrefs, whitespace/case) — is emitted once with
 *      the newer rendering instead of duplicating everything from the
 *      seam onward, distinct code blocks are never fuzzy-collapsed,
 *      unrelated snapshots still concatenate without loss, and a single
 *      snapshot passes through untouched. Separator segments (content-
 *      free, audit item #21) can no longer be silently consumed as
 *      overlap: a misaligned seam whose edge pair is two different <hr>s
 *      keeps both rules.
 *  14. Minimum-content heuristic (hardening item #16): a gated shell that
 *      still ships [data-article-body-html] (gated-shell-fixture.html) is
 *      rejected as thin-content through the real XATK_EXTRACT path, while
 *      the full article fixtures, an image-led short article, and the
 *      borderline-but-legitimate short article (short-article-fixture.html)
 *      all pass; shell-heavy and phrase-based gates, plus the "subscribe to
 *      my newsletter" false-positive guard, are covered synthetically.
 *      Audit item #21: the refusal carries words/gated detail, the popup's
 *      force flag ("export anyway") bypasses the heuristic for one attempt
 *      and re-arms afterwards, and a cover-only article
 *      (cover-only-fixture.html) is refused with the "empty" error code
 *      instead of shipping a cover-only book.
 *  15. End-to-end (audit item #21): one test drives scroll-sweep extraction
 *      → mergeSnapshots → assessContent together through the popup-facing
 *      XATK_EXTRACT entry — a virtualized article with a fuzzy seam image
 *      lands over the threshold, a short swept article lands under it and
 *      still exports, as designed.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { JSDOM } = require_("jsdom");

const ARTICLE_URL = "https://x.com/janedoe/article/1234567890";

// The content scripts resolve window/document/Node/NodeFilter/location as
// bare globals at call time, so a JSDOM window provides them on globalThis —
// same trick convert.test.mjs uses for fetch/FileReader/Image.
function loadPage(html, url) {
  const dom = new JSDOM(html, { url });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.location = dom.window.location;
  globalThis.Node = dom.window.Node;
  globalThis.NodeFilter = dom.window.NodeFilter;
  shimInnerText(dom.window);
  return dom;
}

// jsdom has no innerText; XATK.text falls back to textContent, which loses
// the "\n" a real innerText puts between block elements (getByline splits on
// it). Minimal approximation: "\n" around block-level children, skip
// script/style, collapse whitespace like the browser does.
const BLOCK_TAGS = new Set(
  ("ADDRESS ARTICLE ASIDE BLOCKQUOTE BR DD DIV DL DT FIELDSET FIGCAPTION FIGURE FOOTER FORM " +
    "H1 H2 H3 H4 H5 H6 HEADER HR LI MAIN NAV OL P PRE SECTION TABLE TBODY TD TFOOT TH THEAD TR UL"
  ).split(" ")
);
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT"]);

function innerTextOf(node, out) {
  for (const child of node.childNodes) {
    if (child.nodeType === node.TEXT_NODE) {
      out.push(child.nodeValue);
      continue;
    }
    if (child.nodeType !== node.ELEMENT_NODE || SKIP_TAGS.has(child.tagName))
      continue;
    const block = BLOCK_TAGS.has(child.tagName);
    if (block) out.push("\n");
    innerTextOf(child, out);
    if (block) out.push("\n");
  }
  return out;
}

function shimInnerText(w) {
  Object.defineProperty(w.HTMLElement.prototype, "innerText", {
    configurable: true,
    get() {
      return innerTextOf(this, [])
        .join("")
        .replace(/[^\S\n]+/g, " ")
        .replace(/\n{3,}/g, "\n\n");
    },
  });
}

const fixtureDom = loadPage(
  readFileSync(path.join(here, "article-fixture.html"), "utf8"),
  ARTICLE_URL
);
const { document } = fixtureDom.window;

for (const rel of [
  "namespace.js",
  "sanitize.js",
  "detector.js",
  "extractor.js",
]) {
  require_(path.join(here, "../src/content", rel));
}
const XATK = fixtureDom.window.XATK;

let failed = 0;
function check(name, cond) {
  if (cond) {
    console.log(`  ok  ${name}`);
  } else {
    failed += 1;
    console.error(`FAIL  ${name}`);
  }
}

const el = (html) => {
  const d = document.createElement("div");
  d.innerHTML = html;
  return d;
};

// ---- 1. Detection on the fixture page --------------------------------------

const detection = XATK.detect();
check("detect: mode=article", detection.mode === "article");
check("detect: flavor=draft", detection.flavor === "draft");
check("detect: title", detection.title === "A Fixture Article About Testing");
check("route: isArticleRoute on /user/article/id", XATK.isArticleRoute());

const byline = XATK.getByline(detection.container) || XATK.getByline(null);
check("meta: byline name", byline && byline.name === "Jane Doe");
check("meta: byline handle", byline && byline.handle === "@janedoe");
check(
  "meta: publishedAt",
  XATK.getPublishedAt(detection.container) === "2026-12-01T10:00:00.000Z"
);
const cover = XATK.getCoverImage(detection.container);
check("meta: cover resolves to cover.png", typeof cover === "string" && cover.endsWith("/cover.png"));

// ---- 2. Segment walk ---------------------------------------------------------

const segments = XATK.extract(detection);
const types = segments.map((s) => s.type);
check(
  "segments: ordered type sequence",
  JSON.stringify(types) ===
    JSON.stringify([
      "heading", "text", "heading", "text", "list", "list",
      "quote", "code", "text", "math", "image", "text",
    ])
);

const [h1, p1, h2, p2, ul, ol, quote, code, preMath, math, image, final] =
  segments;

check("heading h1: level + text", h1.level === 1 && h1.html === "A Fixture Article About Testing");
check("heading h2: level + text", h2.level === 2 && h2.html === "Section One");

check("p1: <strong>", p1.html.includes("<strong>first</strong>"));
check("p1: <em>", p1.html.includes("<em>emphasis</em>"));
check("p1: <code>", p1.html.includes("<code>inline code</code>"));
check(
  "p1: safe <a href>",
  p1.html.includes('<a href="https://example.com/post">link out</a>')
);

for (const tag of ["u", "s", "mark", "sup", "sub"]) {
  check(`p2: <${tag}> survives sanitizer`, p2.html.includes(`<${tag}>`));
}

check("ul: unordered, 2 items", ul.ordered === false && ul.items.length === 2);
check("ul: item keeps inline markup", ul.items[0].includes("<strong>bullet</strong>"));
check("ol: ordered, 2 items", ol.ordered === true && ol.items.length === 2);

check("quote: em preserved", quote.html.includes("<em>a quoted line</em>"));

check("code: language", code.language === "python");
check("code: text body", code.text.startsWith("def hello(name):") && code.text.includes('f"hi {name}"'));

check("pre-math text", preMath.html === "Inline math appears here:");
check("math: tex source", math.tex === "e^{i\\pi} + 1 = 0" && math.display === "inline");

check("image: src resolves", image.src.endsWith("/photo.png"));
check("image: alt text", image.alt === "A tiny test image");
check("final paragraph", final.html === "Final paragraph after the image.");

// ---- 3. Sanitizer units ------------------------------------------------------

const unsafe = XATK.sanitizeInline(
  el('<a href="javascript:alert(1)">click me</a>')
);
check("sanitize: javascript: href dropped", !unsafe.includes("javascript:") && unsafe === "click me");

const rel = XATK.sanitizeInline(el('<a href="/janedoe/status/1">a post</a>'));
check("sanitize: /path -> x.com absolute", rel === '<a href="https://x.com/janedoe/status/1">a post</a>');

const tco = XATK.sanitizeInline(
  el('<a href="https://t.co/AbCdEf">https://blog.example/long/path</a>')
);
check(
  "sanitize: t.co wrapper -> display URL",
  tco === '<a href="https://blog.example/long/path">https://blog.example/long/path</a>'
);

check(
  "sanitize: img alt becomes text",
  XATK.sanitizeInline(el('<img src="x.png" alt="chart of results">')) === "chart of results"
);
check(
  "sanitize: img without alt emits nothing",
  XATK.sanitizeInline(el('<img src="x.png">')) === ""
);
check(
  "sanitize: disallowed tag unwraps to children",
  XATK.sanitizeInline(el("<div><span>keep <iframe src='x'></iframe>me</span></div>")) === "keep me" ||
    XATK.sanitizeInline(el("<span>keep <iframe src='x'></iframe>me</span>")) === "keep me"
);

check("escapeHtml", XATK.escapeHtml(`<a href="x">&'` ) === "&lt;a href=&quot;x&quot;&gt;&amp;&#039;");
check("isFillerText: empty", XATK.isFillerText(""));
check("isFillerText: \\n placeholders", XATK.isFillerText("\\n") && XATK.isFillerText("\\n\\n"));
check("isFillerText: real text", !XATK.isFillerText("hello"));
check(
  "normalizeForCompare",
  XATK.normalizeForCompare("  Hello   WORLD\n") === "hello world"
);

// ---- 4. Negative detection -----------------------------------------------------

{
  const dom2 = loadPage(
    "<!DOCTYPE html><html><body><div data-testid='primaryColumn'><p>just a timeline</p></div></body></html>",
    "https://x.com/home"
  );
  const d2 = XATK.detect();
  check("non-article page: mode none", d2.mode === "none");
  check("non-article page: not article route", !XATK.isArticleRoute());
  check("non-article page: extract returns []", XATK.extract(d2).length === 0);
  void dom2;
}

// ---- 5. Semantic-flavor variant (semantic-fixture.html) -----------------------

{
  const dom5 = loadPage(
    readFileSync(path.join(here, "semantic-fixture.html"), "utf8"),
    "https://x.com/aprildoe/article/555"
  );
  const d5 = XATK.detect();
  check("semantic: mode article", d5.mode === "article");
  check("semantic: flavor semantic", d5.flavor === "semantic");
  check("semantic: title from preceding h1", d5.title === "A Semantic Flavor Article");

  const by5 = XATK.getByline(d5.container);
  check("semantic: byline name", by5 && by5.name === "April Doe");
  check("semantic: byline handle", by5 && by5.handle === "@aprildoe");
  check(
    "semantic: publishedAt from article time",
    XATK.getPublishedAt(d5.container) === "2026-11-03T09:00:00.000Z"
  );
  const cov5 = XATK.getCoverImage(d5.container);
  check(
    "semantic: header cover found + upgraded",
    typeof cov5 === "string" && cov5.endsWith("cover_sem.jpg?name=orig")
  );

  const segs5 = XATK.extract(d5);
  const t5 = segs5.map((s) => s.type);
  check(
    "semantic: ordered type sequence",
    JSON.stringify(t5) ===
      JSON.stringify([
        "text", "text", "heading", "list", "list", "quote", "code",
        "image", "image", "text", "separator", "text",
      ])
  );

  const [p1, p2, h3, ul5, ol5, q5, c5, img5, imgFail, afterBroken, hr5, closing] = segs5;

  check("semantic: p1 inline markup", p1.html === "Semantic <strong>opening</strong> paragraph.");
  check("semantic: p2 newline becomes <br>", p2.html === "Line one<br>Line two");
  check("semantic: h3 level", h3.level === 3 && h3.html === "Semantic Section");
  check(
    "semantic: ul items",
    ul5.ordered === false && ul5.items.length === 2 && ul5.items[0].includes("<em>one</em>")
  );
  check("semantic: ol items", ol5.ordered === true && ol5.items.length === 2);
  check("semantic: quote", q5.html === "A semantic quote");
  check(
    "semantic: code language + body",
    c5.language === "js" && c5.text === "const a = 1;"
  );
  check(
    "semantic: image alt falls back to figcaption",
    img5.src.endsWith("body_img.jpg?name=orig") && img5.alt === "Caption text"
  );
  check(
    "semantic: srcless figure img dropped",
    segs5.filter((s) => s.type === "image").length === 2 && imgFail.alt === "will 404"
  );
  check("semantic: separator", hr5.type === "separator");
  check("semantic: closing paragraph", closing.html === "Closing paragraph.");
  void dom5;
}

// ---- 6. Login-gated article (gated-fixture.html) -------------------------------

{
  const dom6 = loadPage(
    readFileSync(path.join(here, "gated-fixture.html"), "utf8"),
    "https://x.com/janedoe/article/999"
  );
  check("gated: is article route", XATK.isArticleRoute());
  const d6 = XATK.detect();
  check("gated: mode none", d6.mode === "none" && d6.container === null);
  check("gated: title cleaned from document.title", d6.title === "My Gated Article");
  check("gated: canonical title fallback", XATK.getArticleTitle(null) === "My Gated Article");
  const by6 = XATK.getByline(null);
  check("gated: byline from meta", by6 && by6.name === "Jane Doe" && by6.handle === "@janedoe");
  check("gated: publishedAt from meta", XATK.getPublishedAt(null) === "2026-11-05T12:00:00.000Z");
  check(
    "gated: cover falls back to og:image",
    (XATK.getCoverImage(null) || "").endsWith("og_cover.jpg?name=orig")
  );
  check("gated: extract returns []", XATK.extract(d6).length === 0);
  const swept = await XATK.extractComplete(d6);
  check(
    "gated: extractComplete returns [] (no silent export)",
    Array.isArray(swept) && swept.length === 0
  );
  void dom6;
}

// ---- 7. Draft flavor: missing / broken media ----------------------------------

{
  const dom7 = loadPage(
    `<!DOCTYPE html><html><body><div data-testid="twitterArticleReadView">
      <div data-block="true"><span>Before photo.</span></div>
      <div data-testid="tweetPhoto"></div>
      <div data-testid="tweetPhoto"><img></div>
      <div data-testid="tweetPhoto"><img alt="no src"></div>
      <div data-testid="tweetPhoto"><img src="photo.png" alt="ok"></div>
      <div data-block="true"><span>After photo.</span></div>
    </div></body></html>`,
    ARTICLE_URL
  );
  const d7 = XATK.detect();
  check("missing media: draft detection", d7.mode === "article" && d7.flavor === "draft");
  const segs7 = XATK.extract(d7);
  check(
    "missing media: empty/broken tweetPhoto skipped",
    JSON.stringify(segs7.map((s) => s.type)) === JSON.stringify(["text", "image", "text"])
  );
  check(
    "missing media: real image kept",
    segs7[1].src.endsWith("/photo.png") && segs7[1].alt === "ok"
  );
  void dom7;
}

// ---- 8. Draft flavor: heuristic fallback variant -------------------------------

{
  const dom8 = loadPage(
    `<!DOCTYPE html><html><head>
      <meta property="og:title" content="Fallback Detection Article">
     </head><body>
      <article>
        <div data-block="true"><span>Fallback paragraph one.</span></div>
        <div data-block="true"><span>Fallback paragraph two.</span></div>
        <div data-block="true"><span>Fallback paragraph three.</span></div>
      </article>
     </body></html>`,
    "https://x.com/janedoe/article/42"
  );
  const d8 = XATK.detect();
  check("fallback variant: mode article", d8.mode === "article");
  check("fallback variant: flavor draft", d8.flavor === "draft");
  check("fallback variant: title from og:title", d8.title === "Fallback Detection Article");
  const segs8 = XATK.extract(d8);
  check(
    "fallback variant: 3 text segments",
    segs8.length === 3 && segs8.every((s) => s.type === "text")
  );
  void dom8;
}

// ---- 9. Semantic flavor: div.x-article-body selector variant --------------------

{
  const dom9 = loadPage(
    "<!DOCTYPE html><html><body><div class='x-article-body'><p>x-article-body variant paragraph.</p></div></body></html>",
    ARTICLE_URL
  );
  const d9 = XATK.detect();
  check(
    "semantic variant: div.x-article-body detected",
    d9.mode === "article" && d9.flavor === "semantic" && XATK.extract(d9).length === 1
  );
  void dom9;
}

// ---- 10. Very long article: virtualized scroll-sweep merge ----------------------

{
  const dom10 = loadPage(
    "<!DOCTYPE html><html><body><div data-testid='twitterArticleReadView' id='rv'></div></body></html>",
    ARTICLE_URL
  );
  const doc10 = dom10.window.document;

  // 26 Draft blocks; X-style virtualization shows a 10-block window whose
  // offset follows the scroll position (2-block overlap between windows).
  const N = 26;
  const WINDOW = 10;
  const blocks = [];
  for (let i = 0; i < N; i++) {
    const d = doc10.createElement("div");
    d.setAttribute("data-block", "true");
    const s = doc10.createElement("span");
    s.textContent = `Paragraph ${i} of the long article.`;
    d.appendChild(s);
    blocks.push(d);
  }
  const renderPage = (y) => {
    const start = y < 1000 ? 0 : y < 2000 ? 8 : 16;
    const rv = doc10.getElementById("rv");
    rv.innerHTML = "";
    for (let i = start; i < Math.min(N, start + WINDOW); i++) rv.appendChild(blocks[i]);
  };
  renderPage(0);

  // jsdom has no layout engine: pin the container height and turn scrollTo
  // into the virtualization step, exactly what extractComplete sweeps against.
  dom10.window.HTMLElement.prototype.getBoundingClientRect = function () {
    return { top: 0, bottom: 3000, height: 3000, width: 700, left: 0, right: 700 };
  };
  dom10.window.scrollTo = (_x, y) => renderPage(y);

  const d10 = XATK.detect();
  check("long article: detection before sweep", d10.mode === "article" && d10.flavor === "draft");
  const segs10 = await XATK.extractComplete(d10);
  const texts10 = segs10.filter((s) => s.type === "text").map((s) => s.html);
  check("long article: every block captured", texts10.length === N);
  check(
    "long article: merged in order without duplicates",
    texts10.every((t, i) => t === `Paragraph ${i} of the long article.`)
  );
  void dom10;
}

// ---- 11. Draft flavor: blank list lines do not become empty bullets -------------

{
  const dom11 = loadPage(
    `<!DOCTYPE html><html><body><div data-testid="twitterArticleReadView">
      <ul>
        <li data-block="true"><span><br></span></li>
        <li data-block="true"><span>Real item.</span></li>
        <li data-block="true"><span>\\n<br></span></li>
      </ul>
    </div></body></html>`,
    ARTICLE_URL
  );
  const d11 = XATK.detect();
  check("blank list lines: draft detection", d11.mode === "article" && d11.flavor === "draft");
  const segs11 = XATK.extract(d11);
  check(
    "blank list lines: only the real item survives",
    segs11.length === 1 && segs11[0].type === "list" &&
      segs11[0].items.length === 1 && segs11[0].items[0] === "Real item."
  );
  void dom11;
}

// ---- 12. Live-article regression: semantic flavor cover on the real DOM -------

{
  const LIVE_URL = "https://x.com/OGMayank/article/2128725350729547849";
  const liveHtml = readFileSync(path.join(here, "live-semantic-fixture.html"), "utf8");
  // The header cover anchor, as rendered on the live page.
  const stripCover = (h) =>
    h.replace(/<a\s+aria-label="Article cover image"[\s\S]*?<\/a>/, "");

  {
    const dom12 = loadPage(liveHtml, LIVE_URL);
    const d12 = XATK.detect();
    check(
      "live semantic: mode article + flavor semantic",
      d12.mode === "article" && d12.flavor === "semantic"
    );
    const cov12 = XATK.getCoverImage(d12.container);
    check(
      "live semantic: header cover resolves + name=orig upgrade",
      cov12 === "https://pbs.twimg.com/media/HYrAaO7bEAA75oe?format=jpg&name=orig"
    );
    void dom12;
  }

  {
    const dom12b = loadPage(stripCover(liveHtml), LIVE_URL);
    const d12b = XATK.detect();
    check(
      "live semantic: still detected without header cover",
      d12b.mode === "article" && d12b.flavor === "semantic"
    );
    check(
      "live semantic: og:image fallback fires without header cover",
      XATK.getCoverImage(d12b.container) ===
        "https://pbs.twimg.com/media/HYrAaO7bEAA75oe.jpg?name=orig"
    );
    void dom12b;
  }

  {
    // Only a profile_images avatar remains outside the body and og:image is
    // empty — an avatar must never be promoted to the cover.
    const dom12c = loadPage(
      stripCover(liveHtml).replace(
        /property="og:image" content="[^"]*"/,
        'property="og:image" content=""'
      ),
      LIVE_URL
    );
    const d12c = XATK.detect();
    check("live semantic: still detected without cover + og", d12c.mode === "article");
    check(
      "live semantic: profile_images avatar never used as cover",
      XATK.getCoverImage(d12c.container) === null
    );
    void dom12c;
  }

  {
    // No og:image meta and no header img anywhere: null, no error.
    const dom12d = loadPage(
      stripCover(liveHtml).replace(
        /\n[^\n]*property="og:image" content="[^"]*"[^\n]*\n/,
        "\n"
      ),
      LIVE_URL
    );
    const d12d = XATK.detect();
    check("live semantic: still detected with no cover sources", d12d.mode === "article");
    check(
      "live semantic: no og:image + no header img -> null without error",
      XATK.getCoverImage(d12d.container) === null
    );
    void dom12d;
  }
}

// ---- 13. Snapshot merge: fuzzy-boundary duplication regression ---------------

{
  const P = (n) => ({ type: "text", html: `Paragraph ${n} of the article.` });
  const IMG = (src, alt) => ({ type: "image", src, alt: alt || "" });
  const segText = (s) => {
    switch (s.type) {
      case "text":
      case "heading":
      case "quote":
        return s.html;
      case "code":
        return s.language + " " + s.text;
      case "math":
        return s.tex;
      case "list":
        return s.items.join(" ");
      case "image":
        return s.src + " " + s.alt;
      default:
        return JSON.stringify(s);
    }
  };
  const htmls = (segs) => segs.map((s) => s.html);
  const countOf = (segs, needle) =>
    segs.filter((s) => segText(s).includes(needle)).length;

  // Single-snapshot passthrough: no merge work at all.
  const solo = [P(1), P(2)];
  check("merge: empty existing passes next through untouched",
    XATK.mergeSnapshots([], solo) === solo);
  check("merge: empty next keeps existing untouched",
    XATK.mergeSnapshots(solo, []) === solo);

  // Exact overlap (the already-working case must stay green).
  const exactMerged = XATK.mergeSnapshots(
    [P(1), P(2), P(3)],
    [P(3), P(4)]
  );
  check(
    "merge: exact suffix overlap emits the seam once",
    JSON.stringify(htmls(exactMerged)) === JSON.stringify([
      "Paragraph 1 of the article.",
      "Paragraph 2 of the article.",
      "Paragraph 3 of the article.",
      "Paragraph 4 of the article.",
    ])
  );
  const superset = [P(1), P(2), P(3), P(4)];
  check("merge: next superset of existing wins (exact)",
    XATK.mergeSnapshots([P(1), P(2)], superset) === superset);
  check("merge: existing superset of next wins (exact)",
    XATK.mergeSnapshots(superset, [P(2)]) === superset);
  // Repeated identical paragraphs must align at the longest boundary,
  // never the shortest.
  const AB = () => [P(1), P(2), P(1), P(2)];
  const repeatMerged = XATK.mergeSnapshots(AB(), [P(1), P(2), P(9)]);
  check(
    "merge: repeated paragraphs align at the longest boundary",
    htmls(repeatMerged).join("|") ===
      [P(1), P(2), P(1), P(2), P(9)].map((s) => s.html).join("|")
  );

  // Fuzzy overlap that previously duplicated the whole second window:
  // the boundary image's query params were rewritten between captures
  // (?format= added), so no exact key aligned and everything from the
  // seam onward was appended a second time.
  const fuzzyMerged = XATK.mergeSnapshots(
    [P(1), P(2), P(3), IMG("https://pbs.twimg.com/media/photo9.jpg")],
    [P(3), IMG("https://pbs.twimg.com/media/photo9.jpg?format=jpg"), P(4)]
  );
  check(
    "merge: fuzzy image overlap emits the seam once",
    fuzzyMerged.length === 5 &&
      fuzzyMerged.filter((s) => s.type === "image").length === 1
  );
  check(
    "merge: fuzzy image overlap keeps the newer capture's src",
    fuzzyMerged[3].src === "https://pbs.twimg.com/media/photo9.jpg?format=jpg"
  );
  check(
    "merge: fuzzy image overlap loses no block",
    countOf(fuzzyMerged, "Paragraph 1") === 1 &&
      countOf(fuzzyMerged, "Paragraph 2") === 1 &&
      countOf(fuzzyMerged, "Paragraph 3") === 1 &&
      countOf(fuzzyMerged, "Paragraph 4") === 1
  );

  // Fuzzy containment: the later capture superset with rewritten details
  // subsumes the earlier one instead of stacking on top of it.
  const fuzzyContainMerged = XATK.mergeSnapshots(
    [P(1), IMG("https://pbs.twimg.com/media/p.jpg", "")],
    [P(1), IMG("https://pbs.twimg.com/media/p.jpg?name=orig", "A chart"), P(2)]
  );
  check(
    "merge: fuzzy containment prefers the newer superset",
    fuzzyContainMerged.length === 3 &&
      fuzzyContainMerged[1].alt === "A chart"
  );

  // Fuzzy overlap where the content legitimately differs between
  // snapshots: X resolved the t.co wrapper to the real href after the
  // first capture, and filled the image alt in later. Visible text is
  // identical, so the block is emitted once — with the newer rendering.
  const linkMerged = XATK.mergeSnapshots(
    [P(1), { type: "text", html: '<a href="https://t.co/AbCdEf">blog.example/post</a>' }],
    [{ type: "text", html: '<a href="https://blog.example/post">blog.example/post</a>' }, P(2)]
  );
  check(
    "merge: late-resolved href emits the block once with the new href",
    linkMerged.length === 3 &&
      linkMerged[1].html ===
        '<a href="https://blog.example/post">blog.example/post</a>'
  );
  const altMerged = XATK.mergeSnapshots(
    [P(1), IMG("https://pbs.twimg.com/media/photo2.jpg", "")],
    [IMG("https://pbs.twimg.com/media/photo2.jpg", "A tiny test image"), P(2)]
  );
  check(
    "merge: alt filled in later emits the block once with the new alt",
    altMerged.length === 3 &&
      altMerged[1].alt === "A tiny test image"
  );

  // The fix must not over-merge: distinct code bodies (case-sensitive,
  // verbatim) are never fuzzy-collapsed, and completely unrelated
  // snapshots still concatenate without dropping anything.
  const codeMerged = XATK.mergeSnapshots(
    [{ type: "code", language: "python", text: "x = 1" }],
    [{ type: "code", language: "python", text: "x = 2" }, P(9)]
  );
  check(
    "merge: distinct code blocks are never fuzzy-collapsed",
    codeMerged.length === 3 &&
      codeMerged[0].text === "x = 1" &&
      codeMerged[1].text === "x = 2"
  );
  const unrelated = XATK.mergeSnapshots([P(1), P(2)], [P(5), P(6)]);
  check(
    "merge: unrelated snapshots concatenate without loss",
    htmls(unrelated).length === 4 &&
      countOf(unrelated, "Paragraph 5") === 1 &&
      countOf(unrelated, "Paragraph 6") === 1
  );

  // Separator edge guard (audit item #21): {type:"separator"} segments are
  // content-free, so before the guard any separator fuzzy-equals any other
  // and a misaligned window seam whose edge pair is two different <hr>s
  // silently consumed a boundary rule. The merge now emits both sides' edge
  // separators, so every <hr> survives and no text is duplicated either.
  const SEP_A = { type: "separator" };
  const SEP_B = { type: "separator" }; // a different <hr> element
  // Volatile rewrites of the same paragraph: distinct keys, equal core.
  const fuzzyA = (n) => ({ type: "text", html: `paragraph ${n} of the article.` });
  const fuzzyB = (n) => ({ type: "text", html: `Paragraph ${n}  of the article.` });
  const countNorm = (segs, needle) =>
    segs.filter((s) =>
      XATK.normalizeForCompare(segText(s)).includes(
        XATK.normalizeForCompare(needle)
      )
    ).length;

  // Worst case, leading edge: the seam's first pair is two different
  // separators, which used to let the fuzzy pass align one block off and
  // drop existing's boundary <hr>.
  const seamLead = XATK.mergeSnapshots(
    [P(1), SEP_A, P(2), P(3)],
    [SEP_B, fuzzyA(2), fuzzyA(3), P(4)]
  );
  check(
    "merge: different separators at the seam edge — both <hr>s survive",
    seamLead.filter((s) => s.type === "separator").length === 2
  );
  check(
    "merge: separator-edge misalignment duplicates no text",
    countNorm(seamLead, "Paragraph 1") === 1 &&
      countNorm(seamLead, "Paragraph 2") === 1 &&
      countNorm(seamLead, "Paragraph 3") === 1 &&
      countNorm(seamLead, "Paragraph 4") === 1
  );

  // Worst case, trailing edge: the seam's last pair is two different
  // separators (the exact pass cannot align because the paragraph keys
  // differ, so the fuzzy pass would previously consume SEP_A).
  const seamTrail = XATK.mergeSnapshots(
    [P(1), fuzzyA(2), SEP_A],
    [fuzzyB(2), SEP_B, P(3)]
  );
  check(
    "merge: different separators at the seam end — both <hr>s survive",
    seamTrail.filter((s) => s.type === "separator").length === 2
  );
  check(
    "merge: trailing separator-edge misalignment duplicates no text",
    countNorm(seamTrail, "Paragraph 1") === 1 &&
      countNorm(seamTrail, "Paragraph 2") === 1 &&
      countNorm(seamTrail, "Paragraph 3") === 1
  );

  // A legitimately shared <hr> inside a fuzzy seam (neighbours rewritten)
  // must still merge to a single rule — interior separator pairs keep
  // fuzzy-equaling.
  const seamInterior = XATK.mergeSnapshots(
    [P(1), SEP_A, { type: "image", src: "https://pbs.twimg.com/media/seam.jpg" }],
    [
      fuzzyA(1),
      SEP_B,
      { type: "image", src: "https://pbs.twimg.com/media/seam.jpg?format=jpg" },
      P(2),
    ]
  );
  check(
    "merge: shared <hr> inside a fuzzy seam still merges once",
    seamInterior.length === 4 &&
      seamInterior.filter((s) => s.type === "separator").length === 1
  );
}

// ---- 14. Minimum-content heuristic: gated shell vs. legitimate short article --

{
  // 14a. Gated shell: detection succeeds (the body hook renders), extraction
  // returns only the teaser, and the heuristic must reject the export.
  const dom13 = loadPage(
    readFileSync(path.join(here, "gated-shell-fixture.html"), "utf8"),
    "https://x.com/janedoe/article/777"
  );
  const d13 = XATK.detect();
  check("gated shell: mode article + flavor semantic", d13.mode === "article" && d13.flavor === "semantic");
  check("gated shell: title from header h1", d13.title === "My Gated Article");
  const segs13 = XATK.extract(d13);
  check(
    "gated shell: extraction returns the teaser paragraphs",
    segs13.length === 2 && segs13.every((s) => s.type === "text")
  );
  const a13 = XATK.assessContent(segs13, d13.container);
  check("gated shell: assessContent rejects", a13.ok === false && a13.gated === true);
  check("gated shell: below the content-word threshold", a13.words < 60);
  void dom13;
}

// 14b. Wiring through the real content-script entry point: the popup-facing
// XATK_EXTRACT response must carry the "thin-content" error code, and the
// legitimate short article must come back ok.
{
  const realSetInterval = globalThis.setInterval;
  const realChrome = globalThis.chrome;
  globalThis.setInterval = () => 0; // main.js keeps an SPA poll alive otherwise
  let onMessage = null;
  globalThis.chrome = {
    runtime: {
      onMessage: { addListener: (fn) => (onMessage = fn) },
      sendMessage: async () => {},
    },
  };
  // Each fresh jsdom window starts with an empty XATK namespace; main.js
  // captures it at load, so re-attach the populated one (its functions read
  // window/document as globals, so they follow the loadPage swaps).
  globalThis.window.XATK = XATK;
  require_(path.join(here, "../src/content/main.js"));
  globalThis.setInterval = realSetInterval;

  const extractVia = (extra) =>
    new Promise((res) =>
      onMessage({ type: "XATK_EXTRACT", ...(extra || {}) }, null, res)
    );

  {
    loadPage(
      readFileSync(path.join(here, "gated-shell-fixture.html"), "utf8"),
      "https://x.com/janedoe/article/777"
    );
    globalThis.window.XATK = XATK;
    const res = await extractVia();
    check(
      "gated shell: XATK_EXTRACT reports thin-content",
      res && res.ok === false && res.error === "thin-content"
    );
  }

  {
    loadPage(
      readFileSync(path.join(here, "short-article-fixture.html"), "utf8"),
      "https://x.com/janedoe/article/888"
    );
    globalThis.window.XATK = XATK;
    const res = await extractVia();
    check(
      "short article: XATK_EXTRACT still exports",
      !!(res && res.ok && res.article && res.article.segments.length)
    );
    const a13b = XATK.assessContent(res.article.segments, null);
    check("short article: heuristic passes", a13b.ok === true && a13b.gated === false);
    check("short article: legitimately under the 60-word threshold", a13b.words > 0 && a13b.words < 60);
  }

  // Cover-only article (audit item #21): extraction yields exactly the cover
  // image, which the cover-dedupe step consumes — the export must be refused
  // with the "empty" error code, not shipped as a cover-only book.
  {
    loadPage(
      readFileSync(path.join(here, "cover-only-fixture.html"), "utf8"),
      "https://x.com/janedoe/article/999"
    );
    globalThis.window.XATK = XATK;
    Object.defineProperty(globalThis.window.HTMLImageElement.prototype, "complete", {
      configurable: true,
      get: () => true, // skip extractComplete's image wait; not under test here
    });
    const d14c = XATK.detect();
    check("cover-only: detection succeeds on the draft read view", d14c.mode === "article" && d14c.flavor === "draft");
    const segs14c = XATK.extract(d14c);
    check(
      "cover-only: extraction returns exactly the cover image",
      segs14c.length === 1 && segs14c[0].type === "image"
    );
    const cover14c = XATK.getCoverImage(d14c.container);
    check(
      "cover-only: the cover resolves to the same image",
      !!cover14c && cover14c.split("?")[0] === segs14c[0].src.split("?")[0]
    );
    const res14c = await extractVia();
    check(
      "cover-only: XATK_EXTRACT refuses with the empty error code",
      res14c && res14c.ok === false && res14c.error === "empty"
    );
  }

  // The popup's "export anyway" override (audit item #21): the thin-content
  // refusal carries enough detail to explain itself, a force-flagged retry
  // bypasses the heuristic for that attempt, and the heuristic re-arms for
  // the next attempt.
  {
    loadPage(
      readFileSync(path.join(here, "gated-shell-fixture.html"), "utf8"),
      "https://x.com/janedoe/article/777"
    );
    globalThis.window.XATK = XATK;
    const refused14d = await extractVia();
    check(
      "override: thin-content refusal still reports without force",
      refused14d &&
        refused14d.ok === false &&
        refused14d.error === "thin-content" &&
        typeof refused14d.words === "number" &&
        refused14d.gated === true
    );
    const forced14d = await extractVia({ force: true });
    check(
      "override: force flag exports despite the thin-content refusal",
      !!(forced14d && forced14d.ok && forced14d.article && forced14d.article.segments.length)
    );
    const again14d = await extractVia();
    check(
      "override: heuristic re-arms for the next attempt",
      again14d && again14d.ok === false && again14d.error === "thin-content"
    );
  }

  globalThis.chrome = realChrome;
}

// 14c. The full (normal) article fixtures must never trigger the heuristic.
{
  loadPage(
    readFileSync(path.join(here, "article-fixture.html"), "utf8"),
    ARTICLE_URL
  );
  const dDraft = XATK.detect();
  const aDraft = XATK.assessContent(XATK.extract(dDraft), dDraft.container);
  check("normal article (draft): heuristic passes", aDraft.ok === true);

  loadPage(
    readFileSync(path.join(here, "semantic-fixture.html"), "utf8"),
    ARTICLE_URL
  );
  const dSem = XATK.detect();
  const aSem = XATK.assessContent(XATK.extract(dSem), dSem.container);
  check("normal article (semantic): heuristic passes", aSem.ok === true);
}

// 14d. Synthetic edge cases of the heuristic itself.
{
  // Gate backstop with unknown teaser wording: page chrome dwarfs the body.
  const navWords = Array.from({ length: 40 }, (_, i) => `Related article ${i} about reading`).join(" ");
  const dom13d = loadPage(
    `<!DOCTYPE html><html><body>
      <nav>${navWords}</nav>
      <div data-testid="twitterArticleReadView">
        <div data-block="true"><span>The preview stops here.</span></div>
      </div>
    </body></html>`,
    ARTICLE_URL
  );
  const d13d = XATK.detect();
  const segs13d = XATK.extract(d13d);
  const a13d = XATK.assessContent(segs13d, d13d.container);
  check(
    "thin: shell-heavy page rejected even without known phrases",
    a13d.ok === false && a13d.gated === true && a13d.words < 25
  );

  // Image-led short article: one body image + a caption is legitimate
  // content (the gated shell's cover is og:image, never a segment).
  const dom13e = loadPage(
    `<!DOCTYPE html><html><body><div data-testid="twitterArticleReadView">
      <div data-testid="tweetPhoto"><img src="photo.png" alt=""></div>
      <div data-block="true"><span>Photos from the trip last weekend.</span></div>
    </div></body></html>`,
    ARTICLE_URL
  );
  const d13e = XATK.detect();
  const a13e = XATK.assessContent(XATK.extract(d13e), d13e.container);
  check(
    "thin: image-led short article is not flagged",
    a13e.ok === true && a13e.words >= 25 && a13e.words < 60
  );

  // Gating phrase in an otherwise thin draft page rejects via the phrase rule.
  const dom13f = loadPage(
    `<!DOCTYPE html><html><body><div data-testid="twitterArticleReadView">
      <div data-block="true"><span>Log in to keep reading this article.</span></div>
    </div></body></html>`,
    ARTICLE_URL
  );
  const d13f = XATK.detect();
  const a13f = XATK.assessContent(XATK.extract(d13f), d13f.container);
  check("thin: gating phrase rejects", a13f.ok === false && a13f.gated === true);

  // The author's own sign-off must not look like a gate.
  const dom13g = loadPage(
    `<!DOCTYPE html><html><body><div data-testid="twitterArticleReadView">
      <div data-block="true"><span>Subscribe to my newsletter for monthly updates.</span></div>
    </div></body></html>`,
    ARTICLE_URL
  );
  const d13g = XATK.detect();
  const a13g = XATK.assessContent(XATK.extract(d13g), d13g.container);
  check("thin: subscribe-to-newsletter sign-off passes", a13g.ok === true);

  // Empty segments stay the "empty" error's job, not the heuristic's.
  const a13h = XATK.assessContent([], null);
  check("thin: empty segments left to the empty-error path", a13h.ok === true);
  void dom13d;
  void dom13e;
  void dom13f;
  void dom13g;
}

// ---- 15. End-to-end: scroll-sweep → mergeSnapshots → assessContent -----------
//
// Audit item #21: no single test drove the combined path. The sweep runs the
// popup-facing XATK_EXTRACT entry (main.js) on a virtualized draft article
// whose window seam is a fuzzy boundary — X rewrites the seam image's query
// params between captures — so extractComplete must sweep, merge via the
// fuzzy pass, and assessContent must judge the combined segment list.

const mainPath = path.join(here, "../src/content/main.js");
delete require_.cache[mainPath]; // re-run the IIFE for a fresh listener
const realSetInterval15 = globalThis.setInterval;
const realChrome15 = globalThis.chrome;
globalThis.setInterval = () => 0;
let onMessage15 = null;
globalThis.chrome = {
  runtime: {
    onMessage: { addListener: (fn) => (onMessage15 = fn) },
    sendMessage: async () => {},
  },
};
globalThis.window.XATK = XATK;
require_(mainPath);
globalThis.setInterval = realSetInterval15;
const extractVia15 = (extra) =>
  new Promise((res) =>
    onMessage15({ type: "XATK_EXTRACT", ...(extra || {}) }, null, res)
  );

{
  // 24 Draft blocks with a tweetPhoto at index 8 — inside the window seam
  // (windows of 10 with 2-block overlap: 0–9, 8–17, 16–23).
  const dom15 = loadPage(
    "<!DOCTYPE html><html><body><div data-testid='twitterArticleReadView' id='rv'></div></body></html>",
    ARTICLE_URL
  );
  globalThis.window.XATK = XATK;
  Object.defineProperty(dom15.window.HTMLImageElement.prototype, "complete", {
    configurable: true,
    get: () => true, // the image-wait timeout is not under test
  });
  const doc15 = dom15.window.document;
  const N15 = 24;
  const children15 = [];
  for (let i = 0; i < N15; i++) {
    if (i === 8) {
      const photo = doc15.createElement("div");
      photo.setAttribute("data-testid", "tweetPhoto");
      const img = doc15.createElement("img");
      img.src = "https://pbs.twimg.com/media/seam-photo.jpg";
      photo.appendChild(img);
      children15.push(photo);
      continue;
    }
    const block = doc15.createElement("div");
    block.setAttribute("data-block", "true");
    const span = doc15.createElement("span");
    span.textContent = `Paragraph ${i} of the end-to-end article.`;
    block.appendChild(span);
    children15.push(block);
  }
  let renders15 = 0;
  const renderPage15 = (y) => {
    const start = y < 1000 ? 0 : y < 2000 ? 8 : 16;
    const rv = doc15.getElementById("rv");
    rv.innerHTML = "";
    for (let i = start; i < Math.min(N15, start + 10); i++) {
      rv.appendChild(children15[i]);
    }
    renders15 += 1;
    // X rewrites media query params when it remounts the seam image, so the
    // seam keys never match exactly and the merge must take the fuzzy pass.
    const img = rv.querySelector("img");
    if (img) {
      img.src = renders15 % 2
        ? "https://pbs.twimg.com/media/seam-photo.jpg"
        : "https://pbs.twimg.com/media/seam-photo.jpg?format=jpg";
    }
  };
  renderPage15(0);

  // jsdom has no layout engine: pin the container height and turn scrollTo
  // into the virtualization step, exactly what extractComplete sweeps against.
  dom15.window.HTMLElement.prototype.getBoundingClientRect = function () {
    return { top: 0, bottom: 3000, height: 3000, width: 700, left: 0, right: 700 };
  };
  dom15.window.scrollTo = (_x, y) => renderPage15(y);

  const res15 = await extractVia15();
  check(
    "e2e: sweep+merge+assess exports the long article",
    !!(res15 && res15.ok && res15.article)
  );
  const segs15 = res15.article ? res15.article.segments : [];
  check(
    "e2e: every block captured exactly once (23 paragraphs + 1 image)",
    segs15.length === N15 &&
      segs15.filter((s) => s.type === "image").length === 1
  );
  const texts15 = segs15.filter((s) => s.type === "text").map((s) => s.html);
  check(
    "e2e: paragraphs merged in order across the fuzzy seam",
    texts15.length === N15 - 1 &&
      texts15.every(
        (t, i) => t === `Paragraph ${i < 8 ? i : i + 1} of the end-to-end article.`
      )
  );
  const a15 = XATK.assessContent(segs15, null);
  check(
    "e2e: combined path lands over the content threshold",
    a15.ok === true && a15.gated === false && a15.words >= 60
  );
  void dom15;
}

// The same combined path with a short swept article: two windows, no gating
// signals — it must land under the threshold and still export, as designed.
{
  const dom15b = loadPage(
    "<!DOCTYPE html><html><body><div data-testid='twitterArticleReadView' id='rvb'></div></body></html>",
    ARTICLE_URL
  );
  globalThis.window.XATK = XATK;
  const doc15b = dom15b.window.document;
  const M15 = 6;
  const blocks15b = [];
  for (let i = 0; i < M15; i++) {
    const block = doc15b.createElement("div");
    block.setAttribute("data-block", "true");
    const span = doc15b.createElement("span");
    span.textContent = `Short but complete point ${i}.`;
    block.appendChild(span);
    blocks15b.push(block);
  }
  const render15b = (y) => {
    const start = y < 1000 ? 0 : 2; // windows of 4 with a 2-block overlap
    const rv = doc15b.getElementById("rvb");
    rv.innerHTML = "";
    for (let i = start; i < Math.min(M15, start + 4); i++) {
      rv.appendChild(blocks15b[i]);
    }
  };
  render15b(0);
  dom15b.window.HTMLElement.prototype.getBoundingClientRect = function () {
    return { top: 0, bottom: 3000, height: 3000, width: 700, left: 0, right: 700 };
  };
  dom15b.window.scrollTo = (_x, y) => render15b(y);

  const res15b = await new Promise((res) =>
    onMessage15({ type: "XATK_EXTRACT" }, null, res)
  );
  check(
    "e2e: short swept article still exports",
    !!(res15b && res15b.ok && res15b.article)
  );
  check(
    "e2e: short sweep merged both windows in order",
    res15b.article &&
      res15b.article.segments.length === M15 &&
      res15b.article.segments.every(
        (s, i) => s.type === "text" && s.html === `Short but complete point ${i}.`
      )
  );
  const a15b = XATK.assessContent(res15b.article ? res15b.article.segments : [], null);
  check(
    "e2e: under-threshold verdict as designed (no gate)",
    a15b.ok === true && a15b.gated === false && a15b.words >= 25 && a15b.words < 60
  );
  void dom15b;
  globalThis.chrome = realChrome15;
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exitCode = 1;
} else {
  console.log("\nall checks passed");
}
