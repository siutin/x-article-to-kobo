/*!
 * x-article-to-kobo — CJK font embedding checks (plain Node, no tooling).
 *
 * Exercises src/shared/cjk-font.js + the CJK paths in convert.js against the
 * vendored JSZip/pdfmake builds. The coverage font fetch is stubbed with
 * test/cjk-source.otf — a real OTTO (CFF) font already subset to the fixture
 * article's codepoints — and the hb-subset wasm comes from
 * vendor/harfbuzz-subset.wasm via the XCJK_WASM_BYTES hook.
 *
 *   node test/convert-cjk.test.mjs
 *
 * Covers:
 *   1. needsCjkFont: CJK true; latin/CP1252 punctuation/NBSP false.
 *   2. getCjkFont: fetches the coverage font, hb-subsets to used codepoints,
 *      returns bytes smaller than the source.
 *   3. EPUB zh article: OEBPS/fonts/cjk.otf packaged (valid OTTO), manifest
 *      item font/otf, @font-face + "XATK CJK" fallbacks in style.css,
 *      dc:language zh.
 *   4. EPUB en article: untouched — no font entry, no @font-face, lang en.
 *   5. PDF zh article: subset registered in pdfMake.vfs/fonts, every text
 *      node containing non-WinAnsi chars routed to XATKCJK, latin runs keep
 *      the default font, and the PDF actually builds.
 */
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

globalThis.JSZip = require_(path.join(here, "../vendor/jszip.min.js"));
globalThis.pdfMake = require_(path.join(here, "../vendor/pdfmake.min.js"));
// Mirror the browser: vfs_fonts.js declares global `var vfs` and registers it
// via addVirtualFileSystem — convert.js mutates that object to add fonts.
globalThis.vfs = require_(path.join(here, "../vendor/vfs_fonts.js"));
globalThis.pdfMake.addVirtualFileSystem(globalThis.vfs);
// cjk-font.js before convert.js — same load order as offscreen.html.
require_(path.join(here, "../src/shared/cjk-font.js"));
require_(path.join(here, "../src/shared/convert.js"));

// ---- browser primitives ----------------------------------------------------

function decodeSize(bytes) {
  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
    return { w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) };
  }
  return null;
}

globalThis.FileReader = class FileReader {
  readAsDataURL(blob) {
    blob.arrayBuffer().then((ab) => {
      this.result = `data:${blob.type || "application/octet-stream"};base64,${Buffer.from(ab).toString("base64")}`;
      this.onload && this.onload();
    });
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

if (!globalThis.DOMParser) {
  const { JSDOM } = require_("jsdom");
  globalThis.Node = new JSDOM("").window.Node;
  globalThis.DOMParser = class DOMParser {
    parseFromString(html) {
      return new JSDOM(String(html)).window.document;
    }
  };
}

// ---- font fixtures -----------------------------------------------------------

const SOURCE_FONT = readFileSync(path.join(here, "cjk-source.otf"));
const FONT_URL =
  "https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@main/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf";
globalThis.XCJK_WASM_BYTES = readFileSync(
  path.join(here, "../vendor/harfbuzz-subset.wasm")
).buffer;

const FIXTURES = {
  "cover.png": { mime: "image/png", bytes: readFileSync(path.join(here, "cover.png")) },
};

globalThis.fetch = async (url) => {
  const u = String(url);
  if (u === FONT_URL) {
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () =>
        SOURCE_FONT.buffer.slice(
          SOURCE_FONT.byteOffset,
          SOURCE_FONT.byteOffset + SOURCE_FONT.byteLength
        ),
    };
  }
  const f = FIXTURES[u];
  if (!f) return { ok: false, status: 404, blob: async () => null };
  return { ok: true, status: 200, blob: async () => new Blob([f.bytes], { type: f.mime }) };
};

let pdfContent = null;
const realCreatePdf = globalThis.pdfMake.createPdf.bind(globalThis.pdfMake);
globalThis.pdfMake.createPdf = (docDefinition) => {
  pdfContent = docDefinition.content;
  return realCreatePdf(docDefinition);
};

// ---- helpers ---------------------------------------------------------------

const CJK_ARTICLE = {
  title: "金錢心理學：致富心態第一章",
  url: "https://x.com/cjkuser/article/9876543210",
  byline: { name: "中文作者", handle: "@cjkuser" },
  publishedAt: "2026-12-14T10:00:00.000Z",
  segments: [
    { type: "heading", level: 2, html: "第一章 財富與人性" },
    { type: "text", html: "這是一段混合 English 的文字。投資理財需要長期視角，复利效应是关键。" },
    { type: "quote", html: "风险管理的第一课：安全边陱" },
    { type: "list", items: ["長期主义", "注释一：你好世界"] },
    { type: "text", html: "日本語のテキストと한국어도 가능です。" },
  ],
};

const article = (over) =>
  Object.assign({ title: "Plain Article", url: "https://x.com/a/article/1" }, { segments: [] }, over);

async function unzip(blob) {
  return JSZip.loadAsync(Buffer.from(await blob.arrayBuffer()));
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

// ---- 1 + 2: detection and subsetting ----------------------------------------

check("needsCjk: CJK detected", XCONVERT.needsCjkFont("中文 한국어 日本語"));
check("needsCjk: latin not CJK", !XCONVERT.needsCjkFont("hello world"));
check("needsCjk: cp1252 punctuation not CJK", !XCONVERT.needsCjkFont("it\u2019s a \u20AC5 \u201Cquote\u201D"));
check("needsCjk: NBSP not CJK", !XCONVERT.needsCjkFont("a\u00A0b"));

{
  const subset = await XCONVERT.getCjkFont(JSON.stringify(CJK_ARTICLE));
  check("subset: bytes returned", subset instanceof Uint8Array && subset.length > 1000);
  check("subset: valid OTTO signature", subset && subset[0] === 0x4f && subset[1] === 0x54 && subset[2] === 0x54 && subset[3] === 0x4f);
  check("subset: smaller than source font", subset.length < SOURCE_FONT.length);
}

// ---- 3. EPUB zh --------------------------------------------------------------

{
  const { blob } = await XCONVERT.buildEpub(CJK_ARTICLE);
  const zip = await unzip(blob);
  const opf = await zip.file("OEBPS/content.opf").async("string");
  const css = await zip.file("OEBPS/style.css").async("string");
  const fontFile = zip.file("OEBPS/fonts/cjk.otf");

  check("epub zh: fonts/cjk.otf packaged", fontFile != null);
  if (fontFile) {
    const bytes = await fontFile.async("uint8array");
    check(
      "epub zh: embedded font is valid OTTO",
      bytes[0] === 0x4f && bytes[1] === 0x54 && bytes[2] === 0x54 && bytes[3] === 0x4f
    );
    check("epub zh: embedded font is a subset (<1MB)", bytes.length < 1024 * 1024);
  }
  check("epub zh: manifest declares font/otf", opf.includes('id="font-cjk"') && opf.includes('media-type="font/otf"'));
  check("epub zh: css declares @font-face", css.includes('@font-face') && css.includes('"XATK CJK"'));
  check("epub zh: body font stack falls back to XATK CJK", /font-family:[^;}]*"XATK CJK"/.test(css));
  check("epub zh: dc:language zh", opf.includes("<dc:language>zh</dc:language>"));
}

// ---- 4. EPUB en regression -----------------------------------------------------

{
  const a = article({ segments: [{ type: "text", html: "all latin, no CJK" }] });
  const { blob } = await XCONVERT.buildEpub(a);
  const zip = await unzip(blob);
  const opf = await zip.file("OEBPS/content.opf").async("string");
  const css = await zip.file("OEBPS/style.css").async("string");

  check("epub en: no font file", zip.file("OEBPS/fonts/cjk.otf") == null);
  check("epub en: no font manifest item", !opf.includes("font-cjk"));
  check("epub en: no @font-face", !css.includes("@font-face"));
  check("epub en: dc:language en", opf.includes("<dc:language>en</dc:language>"));
}

// ---- 5. PDF zh -----------------------------------------------------------------

{
  const { blob } = await XCONVERT.buildPdf(CJK_ARTICLE);
  const buf = Buffer.from(await blob.arrayBuffer());
  check("pdf zh: valid PDF built", buf.subarray(0, 5).toString() === "%PDF-");
  check("pdf zh: subset registered in vfs", typeof vfs["xatk-cjk.otf"] === "string");

  const nodes = [];
  const walk = (n) => {
    if (!n || typeof n !== "object") return;
    nodes.push(n);
    for (const v of Object.values(n)) if (v && typeof v === "object") walk(v);
  };
  walk(pdfContent);
  const textNodes = nodes.filter((n) => typeof n.text === "string" && n.text.length);
  const cjkNodes = textNodes.filter((n) => XCONVERT.needsCjkFont(n.text));
  const latinNodes = textNodes.filter((n) => !XCONVERT.needsCjkFont(n.text) && /[a-zA-Z]/.test(n.text));

  check("pdf zh: CJK text nodes exist", cjkNodes.length > 0);
  check(
    "pdf zh: every CJK text node routed to XATKCJK",
    cjkNodes.every((n) => n.font === "XATKCJK")
  );
  check(
    "pdf zh: latin-only runs keep default font",
    latinNodes.every((n) => n.font !== "XATKCJK")
  );
  check(
    "pdf zh: title routed (contains CJK)",
    textNodes.some((n) => n.text === CJK_ARTICLE.title && n.font === "XATKCJK")
  );

  // Keep the built PDF around for manual poppler inspection.
  writeFileSync("/tmp/ext-cjk.pdf", buf);
}

// ---- 6. PDF en regression --------------------------------------------------------

{
  const a = article({ segments: [{ type: "text", html: "all latin" }] });
  delete vfs["xatk-cjk.otf"]; // the zh build legitimately leaves it registered
  const { blob } = await XCONVERT.buildPdf(a);
  const buf = Buffer.from(await blob.arrayBuffer());
  check("pdf en: valid PDF built", buf.subarray(0, 5).toString() === "%PDF-");
  check("pdf en: no CJK vfs entry added by this build", vfs["xatk-cjk.otf"] === undefined);
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exitCode = 1;
} else {
  console.log("\nall checks passed");
}
