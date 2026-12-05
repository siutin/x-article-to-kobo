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
 * kobo-rendering (e-ink device report: "some indents and line breakings
 * don't look good"):
 *   5. Blank <br>/whitespace-only segments never reach either output (they
 *      render as stray empty lines with the device's default paragraph
 *      indent), real hard breaks survive, and the EPUB stylesheet follows
 *      e-ink conventions: explicit paragraph indents (device defaults never
 *      guess), no background fills (they dither to gray slabs), and a
 *      wrappable source URL.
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
};

globalThis.fetch = async (url) => {
  const f = FIXTURES[String(url)];
  if (!f) return { ok: false, status: 404, blob: async () => null };
  return { ok: true, status: 200, blob: async () => new Blob([f.bytes], { type: f.mime }) };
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

// ---- 5. Rendering hygiene: blank segments + e-ink stylesheet --------------------

{
  // Kobo device report: "some indents and line breakings don't look good".
  // Blank blocks (<br>-only or whitespace-only markup) render as stray empty
  // lines with the device's default paragraph indent, in both outputs.
  const a = article({
    segments: [
      { type: "text", html: "<br>" },
      { type: "text", html: "   " },
      { type: "text", html: "real" },
      { type: "text", html: "hard<br>break kept" },
      { type: "list", items: ["<br>", "keep", "   "] },
      { type: "quote", html: "<br>" },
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
  check(
    "epub hygiene: paragraphs indent explicitly (device defaults never guess)",
    css.includes("p { text-indent: 1.2em")
  );
  check(
    "epub hygiene: byline/source exempt from indent",
    /p\.byline \{[^}]*text-indent: 0/.test(css) && /p\.source \{[^}]*text-indent: 0/.test(css)
  );
  check("epub hygiene: no background fills (they dither on e-ink)", !/background\s*:/.test(css));
  check(
    "epub hygiene: source URL wraps cleanly",
    /p\.source a \{[^}]*overflow-wrap/.test(css)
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

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exitCode = 1;
} else {
  console.log("\nall checks passed");
}
