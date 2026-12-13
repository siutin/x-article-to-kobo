/*!
 * x-article-to-kobo — conversion regression checks (plain Node, no tooling).
 *
 * qa-fixes-001: runs the real src/shared/convert.js against the vendored
 * JSZip/pdfmake builds, with small stubs for the browser-only primitives
 * convert.js touches (fetch, FileReader, Image, and — for PDF text segments —
 * DOMParser/Node via jsdom). The Image stub sniffs
 * PNG/JPEG/GIF headers, so an undecodable image reports w = 0 exactly like a
 * failed decode in the browser (imageDims -> { w: 0, h: 0 }).
 *
 *   node test/convert.test.mjs
 *
 * Covering the qa-fixes-001 acceptance criteria:
 *   1. EPUB with the cover URL repeated as an inline image: images/cover.<ext>
 *      packaged, no dangling <img src>, exactly one resolvable
 *      properties="cover-image" item.
 *   2. PDF with a cover that downloads but does not decode: export succeeds,
 *      document renders without the cover image.
 *   3. Regressions: cover-only / inline-only / no-image articles keep their
 *      previous structure.
 * workstream B (edge-case audit):
 *   4. Missing/failed media: a body image whose fetch 404s is skipped by the
 *      EPUB (no dangling <img>, no manifest entry) and replaced by a
 *      placeholder in the PDF; an image (cover or inline) that downloads but
 *      does not decode is dropped from the EPUB too, mirroring the PDF guard.
 * kobo-render-001 (e-ink indent/line-break audit):
 *   5. Break hygiene + stylesheet: edge `<br>`s dropped, `<br>` runs split
 *      into real paragraphs (EPUB) / real blocks (PDF), whitespace hugging a
 *      hard break dropped, single hard breaks preserved; the stylesheet
 *      declares text-indent: 0, leaves page margins to the device, and lets
 *      the long source URL wrap.
 *   6. Blank text/heading/quote segments and blank list items never reach
 *      either output (on the PDF they rendered as blank bullet items, quote
 *      tables, and heading gaps); real hard breaks survive. The EPUB
 *      stylesheet carries no background fills (they dither to gray slabs on
 *      e-ink); pre/hr borders are dark enough to remain the visual cue.
 * rendering cosmetics round (item #15):
 *   8. CJK-only font trigger (no font for Cyrillic/emoji), detectLang range
 *      gaps (Han Ext-A, hangul jamo), quote runs flowing as one block, e-ink
 *      contrast (no light grays/blue accents), and the PDF header URL
 *      wrapping long unbreakable runs (locked in at stream level).
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

globalThis.JSZip = require_(path.join(here, "../vendor/jszip.min.js"));
// pdfMake must exist before vfs_fonts.js registers its fonts into it.
globalThis.pdfMake = require_(path.join(here, "../vendor/pdfmake.min.js"));
globalThis.pdfMake.addVirtualFileSystem(
  require_(path.join(here, "../vendor/vfs_fonts.js"))
);
// vfs_fonts.js declares a top-level `var vfs` in the offscreen page's classic
// scripts — a real global there. Mirror it so convert.js sees the same vfs.
globalThis.vfs = require_(path.join(here, "../vendor/vfs_fonts.js"));
// cjk-font.js registers XCONVERT.needsCjkFont/getCjkFont — loaded before
// convert.js exactly like offscreen.html does. The vendored hb-subset wasm
// is injected so the real subsetting path runs without chrome.runtime.
globalThis.XCJK_WASM_BYTES = readFileSync(
  path.join(here, "../vendor/harfbuzz-subset.wasm")
);
require_(path.join(here, "../src/shared/cjk-font.js"));
require_(path.join(here, "../src/shared/convert.js"));

// ---- browser primitives ----------------------------------------------------

// PNG: IHDR dims at offsets 16/20. JPEG: scan for a SOF marker. GIF: logical
// screen size at 6/8. Anything else -> null, mirroring a failed decode.
function decodeSize(bytes) {
  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
    return { w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) };
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    for (let i = 2; i < bytes.length - 9; ) {
      if (bytes[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = bytes[i + 1];
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        return { h: bytes.readUInt16BE(i + 5), w: bytes.readUInt16BE(i + 7) };
      }
      i += 2 + bytes.readUInt16BE(i + 2);
    }
  }
  if (bytes.length > 10 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return { w: bytes.readUInt16LE(6), h: bytes.readUInt16LE(8) };
  }
  return null;
}

globalThis.FileReader = class FileReader {
  readAsDataURL(blob) {
    blob.arrayBuffer().then(
      (ab) => {
        this.result = `data:${blob.type || "application/octet-stream"};base64,${Buffer.from(ab).toString("base64")}`;
        this.onload && this.onload();
      },
      (err) => this.onerror && this.onerror(err)
    );
  }
};

globalThis.Image = class Image {
  set src(url) {
    const m = /^data:[^,]*;base64,(.*)$/s.exec(String(url));
    const size = m && decodeSize(Buffer.from(m[1], "base64"));
    setTimeout(() => {
      if (size) {
        this.naturalWidth = size.w;
        this.naturalHeight = size.h;
        this.onload && this.onload();
      } else {
        this.onerror && this.onerror();
      }
    }, 0);
  }
};

// htmlToRuns (PDF text/heading/quote/list segments) parses inline HTML with
// DOMParser and walks it with Node.* — jsdom supplies both.
if (!globalThis.DOMParser) {
  const { JSDOM } = require_("jsdom");
  globalThis.Node = new JSDOM("").window.Node;
  globalThis.DOMParser = class DOMParser {
    parseFromString(html) {
      return new JSDOM(String(html)).window.document;
    }
  };
}

const FIXTURES = {
  "cover.png": { mime: "image/png", bytes: readFileSync(path.join(here, "cover.png")) },
  "photo.png": { mime: "image/png", bytes: readFileSync(path.join(here, "photo.png")) },
  // Downloads fine, but is not a decodable image (corrupt-cover variant).
  "corrupt-cover.png": { mime: "image/png", bytes: Buffer.from("definitely not a PNG") },
  // Real coverage font for the CJK path: a committed NotoSansCJK subset
  // (ASCII + a spread of han/kana/hangul/CJK punctuation) standing in for
  // the ~16 MB jsdelivr download. exercises the real hb-subset wasm path.
  // Must mirror CJK_FONT_URL in src/shared/cjk-font.js (pinned release tag).
  "https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@Sans2.004/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf": {
    mime: "font/otf",
    bytes: readFileSync(path.join(here, "cjk-fixture.otf")),
  },
};

globalThis.fetch = async (url) => {
  const key = typeof url === "string" ? url : String(url.url || url);
  const f = FIXTURES[key];
  if (!f) return { ok: false, status: 404, blob: async () => null };
  const ab = f.bytes.buffer.slice(
    f.bytes.byteOffset,
    f.bytes.byteOffset + f.bytes.byteLength
  );
  return {
    ok: true,
    status: 200,
    blob: async () => new Blob([f.bytes], { type: f.mime }),
    arrayBuffer: async () => ab,
  };
};

// Capture every pdfmake document definition so tests can inspect the content
// nodes convert.js produced.
let pdfContent = null;
const realCreatePdf = globalThis.pdfMake.createPdf.bind(globalThis.pdfMake);
globalThis.pdfMake.createPdf = (docDefinition) => {
  pdfContent = docDefinition.content;
  return realCreatePdf(docDefinition);
};

// ---- helpers ---------------------------------------------------------------

const ARTICLE = {
  title: "Fixture Article",
  url: "https://x.com/janedoe/article/1234567890",
  byline: { name: "Jane Doe", handle: "@janedoe" },
  publishedAt: "2026-12-01T10:00:00.000Z",
};

const article = (over) => Object.assign({}, ARTICLE, { segments: [] }, over);

async function unzip(blob) {
  return JSZip.loadAsync(Buffer.from(await blob.arrayBuffer()));
}

function imgSrcs(xhtml) {
  return [...xhtml.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1]);
}

let failed = 0;
function check(name, cond) {
  if (cond) {
    console.log(`  ok  ${name}`);
  } else {
    failed += 1;
    console.error(`FAIL  ${name}`);
  }
}

// ---- 1. EPUB: cover URL reused as inline image -----------------------------

{
  const a = article({
    coverUrl: "cover.png",
    segments: [
      { type: "text", html: "before" },
      { type: "image", src: "cover.png", alt: "repeated cover" },
    ],
  });
  const { blob } = await XCONVERT.buildEpub(a);
  const zip = await unzip(blob);
  const names = Object.keys(zip.files);
  const xhtml = await zip.file("OEBPS/content.xhtml").async("string");
  const opf = await zip.file("OEBPS/content.opf").async("string");

  check("epub dup: OEBPS/images/cover.png packaged", zip.file("OEBPS/images/cover.png") != null);
  check("epub dup: no duplicate imgN entry", !names.some((n) => /^OEBPS\/images\/img\d+\./.test(n)));
  const srcs = imgSrcs(xhtml);
  check("epub dup: body <img> reuses images/cover.png", srcs.filter((s) => s === "images/cover.png").length === 2);
  check("epub dup: every <img src> resolves in the zip", srcs.every((s) => zip.file(`OEBPS/${s}`) != null));
  const coverItems = opf.match(/<item [^>]*properties="cover-image"\/>/g) || [];
  check("epub dup: exactly one cover-image item", coverItems.length === 1);
  const item = coverItems[0] || "";
  const href = (/href="([^"]+)"/.exec(item) || [])[1];
  check("epub dup: cover-image item id=cover-img", item.includes('id="cover-img"'));
  check("epub dup: cover-image href packaged", href != null && zip.file(`OEBPS/${href}`) != null);
}

// ---- 2. PDF: cover that downloads but does not decode -----------------------

{
  const a = article({ coverUrl: "corrupt-cover.png" });
  try {
    const { blob } = await XCONVERT.buildPdf(a);
    const head = Buffer.from(await blob.slice(0, 5).arrayBuffer()).toString();
    check("pdf bad-cover: export succeeds", head === "%PDF-");
    check("pdf bad-cover: no cover image node", !(pdfContent || []).some((n) => n.image));
  } catch (e) {
    check("pdf bad-cover: export succeeds", false);
    console.error(e);
  }
}

// ---- 3. Regressions ---------------------------------------------------------

{
  const a = article({ coverUrl: "cover.png" });
  const { blob } = await XCONVERT.buildEpub(a);
  const zip = await unzip(blob);
  const srcs = imgSrcs(await zip.file("OEBPS/content.xhtml").async("string"));
  const opf = await zip.file("OEBPS/content.opf").async("string");
  check("epub cover-only: cover packaged and referenced", zip.file("OEBPS/images/cover.png") != null && srcs.join() === "images/cover.png");
  check("epub cover-only: one cover-image item", (opf.match(/properties="cover-image"/g) || []).length === 1);
  await XCONVERT.buildPdf(a);
  check("pdf cover-only: cover node present", (pdfContent || []).filter((n) => n.image).length === 1);
}

{
  const a = article({ segments: [{ type: "image", src: "photo.png", alt: "photo" }] });
  const { blob } = await XCONVERT.buildEpub(a);
  const zip = await unzip(blob);
  const srcs = imgSrcs(await zip.file("OEBPS/content.xhtml").async("string"));
  const opf = await zip.file("OEBPS/content.opf").async("string");
  check("epub inline-only: img1 packaged and referenced", zip.file("OEBPS/images/img1.png") != null && srcs.join() === "images/img1.png");
  check("epub inline-only: no cover-image property", !opf.includes("cover-image"));
  await XCONVERT.buildPdf(a);
  check("pdf inline-only: image node present", (pdfContent || []).some((n) => n.image));
}

{
  const a = article({});
  const { blob } = await XCONVERT.buildEpub(a);
  const zip = await unzip(blob);
  check("epub no-image: no image entries", !Object.keys(zip.files).some((n) => n.startsWith("OEBPS/images/")));
  await XCONVERT.buildPdf(a);
  check("pdf no-image: no image nodes", !(pdfContent || []).some((n) => n.image));
}

// ---- 4. Missing / failed media -------------------------------------------------

{
  // A body image whose fetch fails (404) must not break either export.
  const a = article({
    segments: [
      { type: "text", html: "around" },
      { type: "image", src: "missing.png", alt: "gone" },
    ],
  });
  const { blob } = await XCONVERT.buildEpub(a);
  const zip = await unzip(blob);
  const xhtml = await zip.file("OEBPS/content.xhtml").async("string");
  check(
    "epub media-404: no image entries",
    !Object.keys(zip.files).some((n) => n.startsWith("OEBPS/images/"))
  );
  check("epub media-404: no dangling <img src>", imgSrcs(xhtml).length === 0);
  check("epub media-404: text survives", xhtml.includes("<p>around</p>"));
  await XCONVERT.buildPdf(a);
  check(
    "pdf media-404: placeholder text node",
    (pdfContent || []).some((n) => n.text === "[image: missing.png]")
  );
}

{
  // A cover that fetches but does not decode is dead bytes — dropped from the
  // EPUB as well (mirrors the pdf bad-cover guard): no packaged file, no
  // manifest item, no <img> pointing at it.
  const a = article({ coverUrl: "corrupt-cover.png" });
  const { blob } = await XCONVERT.buildEpub(a);
  const zip = await unzip(blob);
  const opf = await zip.file("OEBPS/content.opf").async("string");
  check(
    "epub bad-cover: no image entries",
    !Object.keys(zip.files).some((n) => n.startsWith("OEBPS/images/"))
  );
  check("epub bad-cover: no cover-image property", !opf.includes("cover-image"));
}

{
  // Same guard for an undecodable inline image: EPUB skips it, PDF falls back
  // to its placeholder (dims.w = 0).
  const a = article({
    segments: [{ type: "image", src: "corrupt-cover.png", alt: "corrupt" }],
  });
  const { blob } = await XCONVERT.buildEpub(a);
  const zip = await unzip(blob);
  check(
    "epub bad-inline: image dropped",
    !Object.keys(zip.files).some((n) => n.startsWith("OEBPS/images/"))
  );
  await XCONVERT.buildPdf(a);
  check(
    "pdf bad-inline: placeholder node",
    (pdfContent || []).some((n) => n.text === "[image: corrupt-cover.png]")
  );
}

// ---- 5. Kobo e-ink rendering: break hygiene + stylesheet -----------------------

const isBlankRun = (r) => typeof r.text === "string" && /^\s*$/.test(r.text);

{
  const a = article({
    url: "https://example.com/a/very/long/unbreakable/article/url/slug-9876543210",
    segments: [
      { type: "text", html: "trailing break<br>" },
      { type: "text", html: "para one<br><br>para two" },
      { type: "text", html: "<br>leading break" },
      { type: "text", html: "verse:<br>  line two<br>  line three" },
      { type: "heading", level: 2, html: "Section One<br>" },
      {
        type: "list",
        ordered: false,
        items: [
          "bullet one<br><br>bullet one continued",
          "bullet three with a trailing break<br>",
        ],
      },
      { type: "quote", html: "quoted first<br><br>quoted second" },
    ],
  });
  const { blob } = await XCONVERT.buildEpub(a);
  const zip = await unzip(blob);
  const xhtml = await zip.file("OEBPS/content.xhtml").async("string");
  const css = await zip.file("OEBPS/style.css").async("string");

  check(
    "kobo epub: trailing <br> dropped from paragraph",
    xhtml.includes("<p>trailing break</p>")
  );
  check(
    "kobo epub: <br> run splits into real paragraphs",
    xhtml.includes("<p>para one</p>") && xhtml.includes("<p>para two</p>")
  );
  check(
    "kobo epub: leading <br> dropped from paragraph",
    xhtml.includes("<p>leading break</p>")
  );
  check(
    "kobo epub: no <p> starts or ends with a break",
    !/<p>(?:\s|<br\/>)/.test(xhtml) && !/(?:<br\/>|\s)<\/p>/.test(xhtml)
  );
  check(
    "kobo epub: single hard break kept, hugging whitespace dropped",
    xhtml.includes("verse:<br/>line two<br/>line three")
  );
  check(
    "kobo epub: heading trailing <br> dropped",
    xhtml.includes("<h2>Section One</h2>")
  );
  check(
    "kobo epub: list item <br> run collapses to one hard break",
    xhtml.includes("<li>bullet one<br/>bullet one continued</li>")
  );
  check(
    "kobo epub: list item trailing <br> dropped",
    xhtml.includes("<li>bullet three with a trailing break</li>")
  );
  check(
    "kobo epub: quote <br> run splits into paragraphs",
    xhtml.includes("<blockquote><p>quoted first</p><p>quoted second</p></blockquote>")
  );
  check(
    "kobo epub: no empty paragraphs",
    !/<p>(?:\s|<br\/>)*<\/p>/.test(xhtml)
  );
  check(
    "kobo epub: css declares text-indent: 0 (Kobo default indent)",
    css.includes("text-indent: 0")
  );
  check(
    "kobo epub: css leaves page margins to the device",
    /body \{[^}]*margin: 0/.test(css)
  );
  check(
    "kobo epub: css lets the long source URL wrap",
    /p\.source \{[^}]*overflow-wrap: break-word/.test(css) &&
      /p\.source \{[^}]*word-wrap: break-word/.test(css)
  );

  await XCONVERT.buildPdf(a);
  const runNodes = (pdfContent || []).filter((n) => Array.isArray(n.text));
  const allRuns = runNodes.flatMap((n) => n.text);
  check(
    "kobo pdf: no blank-line runs (no adjacent newline-only runs)",
    !allRuns.some(
      (r, i) => isBlankRun(r) && i > 0 && isBlankRun(allRuns[i - 1])
    )
  );
  check(
    "kobo pdf: no paragraph starts or ends on a blank line",
    runNodes.every((n) => !isBlankRun(n.text[0]) && !isBlankRun(n.text[n.text.length - 1]))
  );
  check(
    "kobo pdf: fake paragraph spacing becomes real blocks",
    runNodes.some((n) => JSON.stringify(n.text) === JSON.stringify([{ text: "para one", fontSize: 11, lineHeight: 1.45 }])) &&
      runNodes.some((n) => JSON.stringify(n.text) === JSON.stringify([{ text: "para two", fontSize: 11, lineHeight: 1.45 }]))
  );
  check(
    "kobo pdf: no stray indent after a hard break",
    allRuns.every(
      (r, i) => i === 0 || !(typeof r.text === "string" && /^ /.test(r.text) && isBlankRun(allRuns[i - 1]))
    )
  );
}

// ---- 6. Rendering hygiene: blank segments + e-ink fills ------------------------

{
  // Kobo device report: "some indents and line breakings don't look good".
  // Blank blocks (<br>-only or whitespace-only markup) render as stray empty
  // lines with the device's default paragraph indent — and on the PDF, blank
  // list items became empty bullets, blank quotes an empty quote table.
  const a = article({
    segments: [
      { type: "text", html: "<br>" },
      { type: "text", html: "   " },
      { type: "text", html: "real" },
      { type: "text", html: "hard<br>break kept" },
      { type: "list", items: ["<br>", "keep", "   "] },
      { type: "quote", html: "<br>" },
      { type: "heading", level: 2, html: "<br>" },
    ],
  });
  const { blob } = await XCONVERT.buildEpub(a);
  const zip = await unzip(blob);
  const xhtml = await zip.file("OEBPS/content.xhtml").async("string");
  const css = await zip.file("OEBPS/style.css").async("string");

  check("epub hygiene: br-only paragraph dropped", !xhtml.includes("<p><br/></p>"));
  check("epub hygiene: whitespace-only paragraph dropped", !/<p>\s+<\/p>/.test(xhtml));
  check("epub hygiene: real text kept", xhtml.includes("<p>real</p>"));
  check("epub hygiene: hard line break kept", xhtml.includes("<p>hard<br/>break kept</p>"));
  check(
    "epub hygiene: blank list items dropped",
    !xhtml.includes("<li><br/></li>") && !/<li>\s+<\/li>/.test(xhtml)
  );
  check("epub hygiene: real list item kept", xhtml.includes("<li>keep</li>"));
  check("epub hygiene: blank quote dropped", !xhtml.includes("<blockquote>"));
  check("epub hygiene: blank heading dropped", !/<h2>\s*<\/h2>/.test(xhtml));
  check(
    "epub hygiene: no background fills (they dither to gray slabs on e-ink)",
    !/background\s*:/.test(css)
  );
  check(
    "epub hygiene: pre keeps a visible border as its cue",
    /pre \{[^}]*border: 1px solid #999/.test(css)
  );
  check(
    "epub hygiene: hr darkened for e-ink contrast",
    /hr \{[^}]*border-top: 1px solid #999/.test(css)
  );

  await XCONVERT.buildPdf(a);
  const blankNode = (n) =>
    n.text !== undefined &&
    (Array.isArray(n.text) ? n.text : [n]).every((r) => String(r.text ?? "").trim() === "");
  check("pdf hygiene: no blank paragraphs", !(pdfContent || []).some(blankNode));
  const ul = (pdfContent || []).find((n) => n.ul);
  check("pdf hygiene: blank list items dropped", !!ul && ul.ul.length === 1);
  check(
    "pdf hygiene: blank quote dropped",
    !(pdfContent || []).some((n) => n.table) // the only table would be the quote
  );
}

// ---- 7. CJK: font embed, dc:language, xml:lang -------------------------------

// (kobo item #12 — Chinese article on a Kobo without CJK system fonts showed
// tofu; the fix embeds a subsetted font, derives dc:language from the
// dominant script, and mirrors it as xml:lang on the xhtml roots.)

const opfLang = (opf) => (opf.match(/<dc:language>([^<]+)<\/dc:language>/) || [])[1];

// Every docDefinition node carrying a plain-string text run, nested deeply.
const allStringRuns = (nodes, out = []) => {
  for (const n of Array.isArray(nodes) ? nodes : [nodes]) {
    if (n == null || typeof n !== "object") continue;
    if (typeof n.text === "string") out.push(n);
    for (const v of Object.values(n)) allStringRuns(v, out);
  }
  return out;
};

{
  // Full CJK path: real cjk-font.js + vendored hb-subset wasm subset the
  // committed fixture font to the article's codepoints, and the EPUB
  // packages it with a per-glyph fallback @font-face.
  const a = article({
    title: "中文测试",
    segments: [
      { type: "text", html: "这是一段<b>中文</b>测试文本。" },
      { type: "heading", level: 2, html: "小标题" },
    ],
  });
  const { blob } = await XCONVERT.buildEpub(a);
  const zip = await unzip(blob);
  const xhtml = await zip.file("OEBPS/content.xhtml").async("string");
  const nav = await zip.file("OEBPS/nav.xhtml").async("string");
  const opf = await zip.file("OEBPS/content.opf").async("string");
  const css = await zip.file("OEBPS/style.css").async("string");
  const font = zip.file("OEBPS/fonts/cjk.otf");

  check("cjk epub: content text is valid UTF-8", xhtml.includes("这是一段"));
  check("cjk epub: fonts/cjk.otf packaged non-empty", font != null && (await font.async("uint8array")).length > 1000);
  check("cjk epub: font in manifest as font/otf", /<item id="font-cjk" href="fonts\/cjk\.otf" media-type="font\/otf"\/>/.test(opf));
  check("cjk epub: @font-face declared", css.includes('@font-face { font-family: "XATK CJK"'));
  check("cjk epub: body font stack falls back to XATK CJK", css.includes('Georgia, "Times New Roman", "XATK CJK", serif'));
  check("cjk epub: heading stack includes XATK CJK", css.includes('Helvetica, Arial, "XATK CJK", sans-serif'));
  check("cjk epub: dc:language is zh", opfLang(opf) === "zh");
  check("cjk epub: content root carries xml:lang/lang", /<html [^>]*xml:lang="zh" lang="zh"/.test(xhtml));
  check("cjk epub: nav root carries xml:lang/lang", /<html [^>]*xml:lang="zh" lang="zh"/.test(nav));

  // PDF: runs with CJK text are routed wholesale to the embedded font
  // (pdfmake has no per-glyph fallback; the font carries latin glyphs too).
  await XCONVERT.buildPdf(a);
  const cjkRuns = allStringRuns(pdfContent || []).filter((n) => XCONVERT.needsCjkFont(n.text));
  check("cjk pdf: vfs carries the subset font", (globalThis.vfs || {})["xatk-cjk.otf"] != null);
  check("cjk pdf: CJK runs routed to XATKCJK", cjkRuns.length > 0 && cjkRuns.every((n) => n.font === "XATKCJK"));
  check("cjk pdf: latin runs keep the default font", cjkRuns.length > 0 && allStringRuns(pdfContent || []).every((n) => !XCONVERT.needsCjkFont(n.text) || n.font === "XATKCJK"));
  delete (globalThis.vfs || {})["xatk-cjk.otf"];
}

{
  // Language detection drives dc:language/xml:lang (Kobo keys CJK
  // line-breaking off it): japanese (kana), korean (hangul), english.
  const cases = [
    ["日本語のテキスト", "ja"],
    ["한국어 텍스트", "ko"],
    ["plain english text", "en"],
    // han below the kana 20% threshold still reads as zh when no kana: pure han
    ["汉字与 English mixed", "zh"],
  ];
  for (const [text, want] of cases) {
    const a = article({ segments: [{ type: "text", html: text }] });
    const { blob } = await XCONVERT.buildEpub(a);
    const zip = await unzip(blob);
    const opf = await zip.file("OEBPS/content.opf").async("string");
    const xhtml = await zip.file("OEBPS/content.xhtml").async("string");
    check(`cjk lang: "${text.slice(0, 8)}" -> ${want}`, opfLang(opf) === want && xhtml.includes(`xml:lang="${want}"`));
  }
}

{
  // Graceful degradation: font fetch/subset failure must not break the
  // export — same output as before the fix, minus the font.
  const realGetCjkFont = XCONVERT.getCjkFont;
  XCONVERT.getCjkFont = async () => null;
  try {
    const a = article({
      title: "中文测试",
      segments: [{ type: "text", html: "这是一段中文测试文本。" }],
    });
    const { blob } = await XCONVERT.buildEpub(a);
    const zip = await unzip(blob);
    const css = await zip.file("OEBPS/style.css").async("string");
    const opf = await zip.file("OEBPS/content.opf").async("string");
    check("cjk degraded: no font packaged", zip.file("OEBPS/fonts/cjk.otf") == null);
    check("cjk degraded: no font manifest item", !opf.includes("font-cjk"));
    check("cjk degraded: no @font-face", !css.includes("@font-face"));
    check("cjk degraded: text survives", css.includes("Georgia"));
    check("cjk degraded: dc:language still zh", opfLang(opf) === "zh");
  } finally {
    XCONVERT.getCjkFont = realGetCjkFont;
  }
}

{
  // English-only articles must not get a font at all (previous behavior).
  const a = article({ segments: [{ type: "text", html: "plain english" }] });
  const { blob } = await XCONVERT.buildEpub(a);
  const zip = await unzip(blob);
  const css = await zip.file("OEBPS/style.css").async("string");
  const opf = await zip.file("OEBPS/content.opf").async("string");
  check("latin epub: no font packaged", zip.file("OEBPS/fonts/cjk.otf") == null);
  check("latin epub: no @font-face", !css.includes("@font-face"));
  check("latin epub: dc:language is en", opfLang(opf) === "en");
}

// ---- 8. Rendering cosmetics round (item #15) ---------------------------------

{
  // Font trigger restricted to actual CJK ranges: non-CJK non-WinAnsi scripts
  // (Cyrillic, Arabic, Devanagari, emoji) used to pull the ~16 MB Noto
  // download and embed a subset with no useful glyphs.
  const cases = [
    // [text, should trigger]
    ["中文测试", true],
    ["ひらがなカタカナ", true],
    ["한글 \u1100\u1161 jamo", true], // jamo + syllables
    ["한국어", true], // precomposed hangul syllables only
    ["\u3400\u34A6 Ext-A han", true],
    ["\uFF21\uFF32 fullwidth", true],
    ["\u3002\u300C CJK punctuation", true],
    ["\uF900\uF901 compat ideographs", true],
    ["Привет мир", false],
    ["مرحبا بالعالم", false],
    ["नमस्ते दुनिया", false],
    ["hello \u{1F600} emoji", false],
    ["café — em dash «»", false],
  ];
  for (const [text, want] of cases) {
    check(
      `trigger: "${text.slice(0, 10)}" -> ${want}`,
      XCONVERT.needsCjkFont(text) === want
    );
  }

  // End to end: a Cyrillic article must not package a font at all.
  const a = article({
    title: "Тест",
    segments: [{ type: "text", html: "Привет мир — эмодзи \u{1F600}" }],
  });
  const { blob } = await XCONVERT.buildEpub(a);
  const zip = await unzip(blob);
  check("trigger: cyrillic article packages no font", zip.file("OEBPS/fonts/cjk.otf") == null);
  check("trigger: cyrillic article has no @font-face", !(await zip.file("OEBPS/style.css").async("string")).includes("@font-face"));
}

{
  // detectLang range gaps: Han Ext-A and hangul jamo (before: "en").
  const cases = [
    ["\u3400\u34A6 只有扩展A汉字", "zh"],
    ["\u1100\u1161\uC548\uB155 jamo + syllables", "ko"],
  ];
  for (const [text, want] of cases) {
    const a = article({ segments: [{ type: "text", html: text }] });
    const { blob } = await XCONVERT.buildEpub(a);
    const zip = await unzip(blob);
    const opf = await zip.file("OEBPS/content.opf").async("string");
    check(`cjk lang: ext ranges -> ${want}`, opfLang(opf) === want);
  }
}

{
  // Quote runs: Draft.js emits one <blockquote> per source line, so adjacent
  // quote segments must flow as ONE blockquote (EPUB) / ONE quote cell with a
  // paragraph stack (PDF) — not as separate bordered blocks with gaps.
  const a = article({
    segments: [
      { type: "quote", html: "quoted line one" },
      { type: "quote", html: "quoted line two" },
    ],
  });
  const { blob } = await XCONVERT.buildEpub(a);
  const zip = await unzip(blob);
  const xhtml = await zip.file("OEBPS/content.xhtml").async("string");
  const bqs = xhtml.match(/<blockquote>[\s\S]*?<\/blockquote>/g) || [];
  check("quote run: exactly one blockquote", bqs.length === 1);
  check(
    "quote run: both lines flow inside it as paragraphs",
    bqs[0] === "<blockquote><p>quoted line one</p><p>quoted line two</p></blockquote>"
  );

  await XCONVERT.buildPdf(a);
  const quoteNodes = (pdfContent || []).filter((n) => n.table);
  check("quote run: pdf renders one quote table", quoteNodes.length === 1);
  const cell = quoteNodes[0]?.table?.body?.[0]?.[0] || {};
  const stack = Array.isArray(cell.stack) ? cell.stack : [];
  check(
    "quote run: pdf quote cell stacks real paragraphs",
    stack.length === 2 &&
      JSON.stringify(stack[0].text) === JSON.stringify([{ text: "quoted line one", fontSize: 11, lineHeight: 1.45 }]) &&
      JSON.stringify(stack[1].text) === JSON.stringify([{ text: "quoted line two", fontSize: 11, lineHeight: 1.45 }])
  );

  // A single break inside a quote is a hard line break, not a paragraph.
  const verse = article({
    segments: [
      { type: "quote", html: "verse A<br>verse B" },
      { type: "quote", html: "verse C" },
    ],
  });
  await XCONVERT.buildPdf(verse);
  const vCell = ((pdfContent || []).filter((n) => n.table)[0]?.table?.body?.[0]?.[0]) || {};
  const vStack = Array.isArray(vCell.stack) ? vCell.stack : [];
  check(
    "quote run: single hard break stays a line inside one paragraph",
    vStack.length === 2 &&
      JSON.stringify(vStack[0].text) ===
        JSON.stringify([
          { text: "verse A", fontSize: 11, lineHeight: 1.45 },
          { text: "\n" },
          { text: "verse B", fontSize: 11, lineHeight: 1.45 },
        ]) &&
      JSON.stringify(vStack[1].text) ===
        JSON.stringify([{ text: "verse C", fontSize: 11, lineHeight: 1.45 }])
  );
}

{
  // E-ink contrast: secondary text and links darkened; block cues keep the
  // PR #7 border convention (#999) instead of Twitter-blue accents that
  // dither to light gray on a 6" grayscale panel.
  const a = article({
    byline: { name: "Jane Doe" },
    segments: [
      { type: "text", html: "text with <a href=\"https://x.com\">a link</a>" },
      { type: "quote", html: "quoted" },
      { type: "separator" },
      { type: "image", src: "photo.png", alt: "caption" },
    ],
  });
  const { blob } = await XCONVERT.buildEpub(a);
  const zip = await unzip(blob);
  const css = await zip.file("OEBPS/style.css").async("string");
  check("e-ink epub: no twitter-blue accents left", !css.includes("#1d9bf0"));
  check("e-ink epub: byline darkened", /p\.byline \{ color: #333/.test(css));
  check("e-ink epub: source link darkened + underlined", /p\.source a \{ color: #333; text-decoration: underline/.test(css));
  check("e-ink epub: quote border matches the pre/hr cue (#999)", /blockquote \{[^}]*border-left: 3px solid #999/.test(css));
  check("e-ink epub: figcaption darkened", /figcaption \{[^}]*color: #333/.test(css));

  await XCONVERT.buildPdf(a);
  const stringRun = (nodes, pred) => allStringRuns(nodes).filter(pred);
  const blue = (n) => String(n.color || "").toLowerCase() === "#1d9bf0";
  check("e-ink pdf: no twitter-blue text runs", stringRun(pdfContent || [], blue).length === 0);
  check(
    "e-ink pdf: header URL darkened",
    stringRun(pdfContent || [], (n) => String(n.text || "").startsWith("https://x.com/janedoe")).every((n) => n.color === "#333")
  );
  check(
    "e-ink pdf: byline darkened",
    stringRun(pdfContent || [], (n) => String(n.text || "").startsWith("by Jane Doe")).every((n) => n.color === "#333")
  );
  const canvases = [];
  const walk = (n) => {
    if (n == null || typeof n !== "object") return;
    if (Array.isArray(n.canvas)) canvases.push(...n.canvas);
    for (const v of Object.values(n)) walk(v);
  };
  (pdfContent || []).forEach(walk);
  check(
    "e-ink pdf: separators/quote border darkened",
    canvases.length === 2 && canvases.every((c) => c.lineColor === "#999")
  );
}

{
  // PDF header URL overflow: pdfmake wraps long URLs, force-breaking
  // unbreakable runs at the measure. Lock the behavior in at the produced
  // PDF-stream level: a 300-char unbreakable URL must wrap onto 3+ lines,
  // and every drawn line must start inside the right margin (555.28 = page
  // width 595.28 - 40pt margin).
  const inflate = async (b) => {
    const zlib = await import("node:zlib");
    const buf = Buffer.from(await b.arrayBuffer());
    const chunks = [];
    for (let i = 0; i < buf.length; ) {
      const s = buf.indexOf("stream\n", i);
      if (s < 0) break;
      const e = buf.indexOf("endstream", s);
      if (e < 0) break;
      try { chunks.push(zlib.inflateSync(buf.subarray(s + 7, e - 1)).toString("latin1")); } catch {}
      i = e + 9;
    }
    return chunks.join("\n");
  };
  const headerLines = (streams) => {
    // text-drawing ops on page 1: track Tm line starts; same-y fragments
    // belong to the same visual line. Footer (y ≈ 32) is excluded.
    const ys = [];
    let x = 0, y = 0;
    for (const raw of streams.split("\n")) {
      const line = raw.trim();
      const tm = /^1 0 0 1 ([\d.-]+) ([\d.-]+) Tm$/.exec(line);
      if (tm) {
        x = parseFloat(tm[1]);
        y = parseFloat(tm[2]);
        continue;
      }
      if (/TJ$/.test(line) && y > 40 && ys.every((v) => v.y !== y)) ys.push({ y, x });
    }
    return ys;
  };

  const long = `https://x.com/${"d".repeat(300)}`;
  const a = article({ url: long, segments: [] });
  const { blob } = await XCONVERT.buildPdf(a);
  const ys = headerLines(await inflate(blob));
  // baseline lines: title, byline, first URL line, …
  check("pdf header url: page has text at all", ys.length >= 4);
  check("pdf header url: long unbreakable URL wraps to 3+ lines", ys.length >= 6);
  check(
    "pdf header url: every drawn line starts inside the right margin",
    ys.every((v) => v.x < 555.28)
  );
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exitCode = 1;
} else {
  console.log("\nall checks passed");
}
