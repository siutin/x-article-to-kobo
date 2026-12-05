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

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exitCode = 1;
} else {
  console.log("\nall checks passed");
}
