/*!
 * x-article-to-kobo — article → EPUB/PDF converters.
 *
 * Pure browser code (no chrome.* APIs): consumed by the offscreen document and
 * by test/article-fixture.html. Expects globals: JSZip (EPUB), pdfMake (PDF).
 */
(function () {
  "use strict";

  const XC = (globalThis.XCONVERT = globalThis.XCONVERT || {});

  const MAX_IMG_WIDTH_PT = 460;
  const MAX_IMG_HEIGHT_PT = 600;

  // ---- filenames -------------------------------------------------------------

  XC.safeFilename = function safeFilename(article, ext) {
    const base = String(article.title || "x-article")
      .replace(/[\\/:*?"<>|]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80)
      .replace(/[^\p{L}\p{N} ._-]/gu, "")
      .replace(/\s+/g, "-")
      .replace(/^-+|-+$/g, "") || "x-article";
    const d = article.publishedAt ? new Date(article.publishedAt) : new Date();
    const stamp = isNaN(d)
      ? new Date().toISOString().slice(0, 10)
      : d.toISOString().slice(0, 10);
    return `${base}-${stamp.replace(/-/g, "")}.${ext}`;
  };

  // ---- images ---------------------------------------------------------------

  function extFromMime(mime, url) {
    const m = String(mime || "").toLowerCase();
    if (m === "image/png") return "png";
    if (m === "image/gif") return "gif";
    if (m === "image/webp") return "webp";
    if (m === "image/svg+xml") return "svg";
    if (m === "image/jpeg" || m === "image/jpg") return "jpg";
    const tail = /\.(png|gif|webp|jpe?g|svg)(?:\?|$)/i.exec(String(url));
    return tail ? tail[1].toLowerCase().replace("jpeg", "jpg") : "jpg";
  }

  function blobToDataUrl(blob) {
    return new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result);
      fr.onerror = () => rej(fr.error);
      fr.readAsDataURL(blob);
    });
  }

  function imageDims(dataUrl) {
    return new Promise((res) => {
      const img = new Image();
      img.onload = () => res({ w: img.naturalWidth, h: img.naturalHeight });
      img.onerror = () => res({ w: 0, h: 0 });
      img.src = dataUrl;
    });
  }

  // Fetch every distinct image URL once. Returns Map<url, fetched>.
  async function fetchImages(article) {
    const urls = new Set();
    if (article.coverUrl) urls.add(article.coverUrl);
    for (const seg of article.segments) {
      if (seg.type === "image" && seg.src) urls.add(seg.src);
    }
    const map = new Map();
    await Promise.all(
      [...urls].map(async (url) => {
        try {
          const res = await fetch(url);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const blob = await res.blob();
          const dataUrl = await blobToDataUrl(blob);
          const dims = await imageDims(dataUrl);
          map.set(url, {
            blob,
            dataUrl,
            mime: blob.type || "image/jpeg",
            ext: extFromMime(blob.type, url),
            dims,
          });
        } catch (_) {
          map.set(url, null); // image fetch failure must not kill the export
        }
      })
    );
    return map;
  }

  // ---- shared helpers --------------------------------------------------------

  const esc = (s) =>
    String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");

  // Sanitized inline HTML -> XHTML-safe. Whitespace hugging a hard break
  // renders as a stray space at the start of the next line (reads as a small
  // indent on e-ink), so drop it and normalize the tag while we are here.
  function xhtmlInline(html) {
    return String(html || "").replace(/\s*<br\s*\/?>\s*/gi, "<br/>");
  }

  // A break at the edge of a block renders as an empty line on e-ink — trim
  // it (plus the whitespace it hugs) from both ends.
  function trimEdgeBreaks(html) {
    return String(html || "")
      .replace(/^\s*(?:<br\s*\/?>\s*)+/i, "")
      .replace(/(?:\s*<br\s*\/?>)+\s*$/i, "")
      .trim();
  }

  // For blocks that cannot contain paragraphs (li, hN, and every PDF block):
  // trim edge breaks, then collapse runs of two or more breaks to a single
  // hard break so fake paragraph spacing stops rendering as blank lines.
  function collapseBreaks(html) {
    return xhtmlInline(trimEdgeBreaks(html)).replace(/(?:<br\/>){2,}/gi, "<br/>");
  }

  // Split inline HTML at runs of two or more `<br>`s into paragraph parts.
  // The source used doubled breaks as fake paragraph spacing; packaged inside
  // one <p> they render as stray blank lines whose post-break lines also miss
  // the paragraph's first-line treatment on e-ink readers. A single break is
  // a legitimate hard line break (verse, addresses) and is preserved.
  function splitBreakParagraphs(html) {
    return trimEdgeBreaks(html)
      .split(/(?:\s*<br\s*\/?>\s*){2,}/i)
      .map((part) => xhtmlInline(part).trim())
      .filter(Boolean);
  }

  function bylineText(article) {
    const b = article.byline;
    if (!b) return "";
    return b.handle ? `${b.name} (${b.handle})` : b.name;
  }

  // A segment whose markup carries no visible text ("", "   ", "<br>") renders
  // as a stray empty line with the device's default paragraph indent on e-ink
  // readers (and as a blank bullet item in the PDF). Drop those once, here,
  // for both output formats.
  function hasVisibleText(html) {
    return !!xhtmlInline(html).replace(/<br\s*\/?>/g, "").trim();
  }

  // Draft.js emits one `<blockquote data-block>` per source line, so a
  // multi-line quote arrives as a run of adjacent quote segments. Rendered
  // as-is they become N separate bordered blocks with gaps between them; a
  // quotation should flow as one continuous block. Join the run with a break
  // pair so the block-level treatment (EPUB: <p> split; PDF: paragraph stack)
  // fans it back out inside a single blockquote.
  function mergeQuoteRuns(segments) {
    const out = [];
    for (const seg of segments) {
      const prev = out[out.length - 1];
      if (seg.type === "quote" && prev && prev.type === "quote") {
        prev.html = `${prev.html}<br><br>${seg.html}`;
      } else {
        out.push(Object.assign({}, seg));
      }
    }
    return out;
  }

  function visibleSegments(article) {
    return mergeQuoteRuns(
      (article.segments || [])
        .filter((seg) => {
          switch (seg.type) {
            case "text":
            case "heading":
            case "quote":
              return hasVisibleText(seg.html);
            case "list":
              return (seg.items || []).some(hasVisibleText);
            default:
              return true;
          }
        })
        .map((seg) =>
          seg.type === "list"
            ? Object.assign({}, seg, { items: seg.items.filter(hasVisibleText) })
            : seg
        )
    );
  }

  // ---- EPUB ------------------------------------------------------------------

  // Styled for 6" e-ink (Kobo): no background fills — large low-contrast
  // fills dither to gray slabs on e-ink, so blocks are cued by borders
  // alone, dark enough to survive the device's grayscale panel. Spacing
  // and indent are governed by the `p`/`body` rules (see kobo-render-001).
  // When a CJK font is embedded it sits after the latin faces as a
  // per-glyph fallback.
  const EPUB_CSS = (cjk) => `
${cjk ? '@font-face { font-family: "XATK CJK"; src: url("fonts/cjk.otf"); }\n' : ""}body { font-family: Georgia, "Times New Roman"${cjk ? ', "XATK CJK"' : ""}, serif; margin: 0; line-height: 1.55; color: #111; text-indent: 0; }
h1.title { font-size: 1.5em; margin-bottom: 0.2em; }
p.byline { color: #333; font-size: 0.9em; margin-top: 0; }
p.source { font-size: 0.8em; word-wrap: break-word; overflow-wrap: break-word; }
p.source a { color: #333; text-decoration: underline; }
h1,h2,h3,h4,h5,h6 { font-family: Helvetica, Arial${cjk ? ', "XATK CJK"' : ""}, sans-serif; line-height: 1.25; }
p { margin: 0 0 0.9em 0; text-indent: 0; orphans: 2; widows: 2; }
blockquote { margin: 1em 0; padding: 0.4em 1em; border-left: 3px solid #999; color: #333; }
pre { border: 1px solid #999; padding: 0.7em; font-family: "Courier New"${cjk ? ', "XATK CJK"' : ""}, monospace; font-size: 0.85em; white-space: pre-wrap; word-wrap: break-word; }
code { font-family: "Courier New"${cjk ? ', "XATK CJK"' : ""}, monospace; font-size: 0.9em; }
figure { margin: 1em 0; text-align: center; }
figure img { max-width: 100%; height: auto; }
figcaption { font-size: 0.8em; color: #333; margin-top: 0.3em; }
div.math { font-style: italic; color: #333; margin: 0.8em 0; padding: 0.5em; }
div.math.display { text-align: center; }
hr { border: none; border-top: 1px solid #999; margin: 1.5em 0; }
`;

  function segmentsToXhtml(article, images) {
    const parts = [];
    const imgIds = new Map(); // url -> item id/href

    if (article.coverUrl && images.get(article.coverUrl)) {
      // Mirror the PDF path: an image that downloads but decodes to w = 0 is
      // broken bytes — packaging it gives a dead <img> on the device.
      const cover = images.get(article.coverUrl);
      if (cover.dims.w > 0) {
        imgIds.set(article.coverUrl, `images/cover.${cover.ext}`);
        parts.push(
          `<figure><img src="images/cover.${cover.ext}" alt="cover"/></figure>`
        );
      }
    }

    let imgN = 0;
    for (const seg of visibleSegments(article)) {
      switch (seg.type) {
        case "heading": {
          const lvl = Math.min(6, Math.max(1, seg.level || 2));
          const html = collapseBreaks(seg.html);
          if (html) parts.push(`<h${lvl}>${html}</h${lvl}>`);
          break;
        }
        case "text":
          for (const part of splitBreakParagraphs(seg.html)) {
            parts.push(`<p>${part}</p>`);
          }
          break;
        case "list": {
          const tag = seg.ordered ? "ol" : "ul";
          const items = seg.items
            .map((i) => collapseBreaks(i))
            .filter(Boolean)
            .map((i) => `<li>${i}</li>`)
            .join("");
          if (items) parts.push(`<${tag}>${items}</${tag}>`);
          break;
        }
        case "quote": {
          const paras = splitBreakParagraphs(seg.html)
            .map((part) => `<p>${part}</p>`)
            .join("");
          if (paras) parts.push(`<blockquote>${paras}</blockquote>`);
          break;
        }
        case "code":
          parts.push(
            `<pre><code${seg.language ? ` class="language-${esc(seg.language)}"` : ""}>${esc(seg.text)}</code></pre>`
          );
          break;
        case "math":
          parts.push(
            `<div class="math ${seg.display === "block" ? "display" : ""}">${esc(seg.tex)}</div>`
          );
          break;
        case "image": {
          const fetched = images.get(seg.src);
          // Same guard as the cover: undecodable bytes never enter the book.
          if (!fetched || !(fetched.dims.w > 0)) break; // skip unfetchable/broken images
          // The cover seeds imgIds with images/cover.<ext> before this loop;
          // when the cover URL also appears inline, reuse that entry instead
          // of allocating a new imgN — overwriting it would leave the packaged
          // cover file unreferenced and attach properties="cover-image" to the
          // imgN manifest item.
          let href;
          if (seg.src === article.coverUrl && imgIds.has(seg.src)) {
            href = imgIds.get(seg.src);
          } else {
            imgN += 1;
            href = `images/img${imgN}.${fetched.ext}`;
            imgIds.set(seg.src, href);
          }
          const alt = seg.alt ? `<figcaption>${esc(seg.alt)}</figcaption>` : "";
          parts.push(
            `<figure><img src="${href}" alt="${esc(seg.alt || "image")}"/>${alt}</figure>`
          );
          break;
        }
        case "separator":
          parts.push("<hr/>");
          break;
        default:
          break;
      }
    }
    return { body: parts.join("\n"), imgIds };
  }

  function mimeFromExt(ext) {
    switch (ext) {
      case "png": return "image/png";
      case "gif": return "image/gif";
      case "webp": return "image/webp";
      case "svg": return "image/svg+xml";
      default: return "image/jpeg";
    }
  }

  // Dominant-script guess for dc:language — Kobo uses it for CJK line-breaking.
  // Han covers Ext-A (U+3400–4DBF) alongside the URO; hangul covers the jamo
  // blocks (U+1100–11FF compat. U+3130–318F) as well as precomposed syllables,
  // or Korean titles written in jamo would read as "en".
  function detectLang(article) {
    const s = JSON.stringify(article);
    let han = 0,
      kana = 0,
      hangul = 0;
    for (const ch of s) {
      const c = ch.codePointAt(0);
      if ((c >= 0x3400 && c <= 0x4dbf) || (c >= 0x4e00 && c <= 0x9fff)) han++;
      else if (c >= 0x3040 && c <= 0x30ff) kana++;
      else if (
        (c >= 0x1100 && c <= 0x11ff) ||
        (c >= 0x3130 && c <= 0x318f) ||
        (c >= 0xac00 && c <= 0xd7af)
      )
        hangul++;
    }
    if (hangul > han + kana) return "ko";
    if (kana > 0 && kana >= han * 0.2) return "ja";
    if (han > 0) return "zh";
    return "en";
  }

  XC.buildEpub = async function buildEpub(article) {
    const images = await fetchImages(article);
    const { body, imgIds } = segmentsToXhtml(article, images);
    const byline = bylineText(article);
    const modified = new Date().toISOString().replace(/\.\d+Z$/, "Z");
    const uid = `urn:x-article-to-kobo:${Date.now()}`;

    // Embed a CJK font subset when the article needs it — Kobos without CJK
    // system fonts render tofu otherwise. Font failure degrades gracefully.
    const allText = JSON.stringify(article);
    let font = null;
    if (XC.needsCjkFont(allText)) {
      try {
        font = await XC.getCjkFont(allText);
      } catch (e) {
        console.warn("[x-article-to-kobo] CJK font embed failed:", e);
      }
    }

    const manifestImgs = [...imgIds.entries()]
      .map(([url, href]) => {
        const id = href === "images/cover." + images.get(url).ext
          ? "cover-img"
          : href.replace(/^images\/|\..+$/g, "");
        const coverProp =
          url === article.coverUrl ? ' properties="cover-image"' : "";
        return `<item id="${id}" href="${href}" media-type="${mimeFromExt(images.get(url).ext)}"${coverProp}/>`;
      })
      .join("\n    ");

    const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${esc(article.url || uid)}</dc:identifier>
    <dc:title>${esc(article.title)}</dc:title>
    ${byline ? `<dc:creator>${esc(byline)}</dc:creator>` : ""}
    <dc:language>${detectLang(article)}</dc:language>
    <dc:source>${esc(article.url || "")}</dc:source>
    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="style.css" media-type="text/css"/>
    <item id="content" href="content.xhtml" media-type="application/xhtml+xml"/>
    ${font ? '<item id="font-cjk" href="fonts/cjk.otf" media-type="font/otf"/>' : ""}
    ${manifestImgs}
  </manifest>
  <spine toc="ncx">
    <itemref idref="content"/>
  </spine>
</package>`;

    // xml:lang on the roots mirrors dc:language — reading systems key
    // font/shaping decisions off the document language too.
    const lang = detectLang(article);
    const contentXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}">
<head>
  <title>${esc(article.title)}</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
  <h1 class="title">${esc(article.title)}</h1>
  ${byline ? `<p class="byline">${esc(byline)}${article.publishedAt ? ` · ${esc(article.publishedAt.slice(0, 10))}` : ""}</p>` : ""}
  <p class="source"><a href="${esc(article.url || "")}">${esc(article.url || "")}</a></p>
  <hr/>
${body}
</body>
</html>`;

    const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}">
<head><title>${esc(article.title)}</title></head>
<body><nav epub:type="toc"><ol><li><a href="content.xhtml">${esc(article.title)}</a></li></ol></nav></body>
</html>`;

    const ncx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="${esc(article.url || uid)}"/></head>
  <docTitle><text>${esc(article.title)}</text></docTitle>
  <navMap><navPoint id="n1" playOrder="1"><navLabel><text>${esc(article.title)}</text></navLabel><content src="content.xhtml"/></navPoint></navMap>
</ncx>`;

    const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;

    const zip = new JSZip();
    zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
    zip.file("META-INF/container.xml", containerXml);
    zip.file("OEBPS/content.opf", opf);
    zip.file("OEBPS/style.css", EPUB_CSS(!!font));
    if (font) zip.file("OEBPS/fonts/cjk.otf", font, { binary: true });
    zip.file("OEBPS/content.xhtml", contentXhtml);
    zip.file("OEBPS/nav.xhtml", navXhtml);
    zip.file("OEBPS/toc.ncx", ncx);

    for (const [url, href] of imgIds) {
      const fetched = images.get(url);
      if (fetched) {
        zip.file(`OEBPS/${href}`, await fetched.blob.arrayBuffer(), {
          binary: true,
        });
      }
    }

    const blob = await zip.generateAsync({
      type: "blob",
      mimeType: "application/epub+zip",
      compression: "DEFLATE",
    });
    return { blob, fetchedImages: [...imgIds.keys()].length };
  };

  // ---- PDF (pdfmake) ---------------------------------------------------------

  // Walk sanitized inline HTML and emit pdfmake inline text objects.
  function htmlToRuns(html, base) {
    // collapseBreaks keeps leading/trailing `<br>` from rendering as blank
    // first/last lines and stops break runs from becoming blank lines
    // mid-paragraph (BR below maps a single break to "\n").
    const doc = new DOMParser().parseFromString(
      `<div>${collapseBreaks(html)}</div>`,
      "text/html"
    );
    const runs = [];

    function push(node, style) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.nodeValue) runs.push(Object.assign({ text: node.nodeValue }, style));
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const tag = node.tagName.toUpperCase();
      const s = Object.assign({}, style);
      switch (tag) {
        case "STRONG": s.bold = true; break;
        case "EM": s.italics = true; break;
        case "U": s.decoration = "underline"; break;
        case "S": s.decoration = "lineThrough"; break;
        case "CODE": s.background = "#eef1f3"; s.fontSize = (base.fontSize || 11) * 0.88; break;
        case "MARK": s.background = "#fff3b0"; break;
        case "SUP": s.fontFeatures = ["sups"]; s.fontSize = (base.fontSize || 11) * 0.8; break;
        case "SUB": s.fontFeatures = ["subs"]; s.fontSize = (base.fontSize || 11) * 0.8; break;
        case "BR": runs.push({ text: "\n" }); return;
        case "A": {
          const href = node.getAttribute("href") || "";
          s.link = href;
          s.color = "#333";
          s.decoration = "underline";
          break;
        }
        default: break;
      }
      for (const child of node.childNodes) push(child, s);
    }

    for (const child of doc.body.firstChild
      ? doc.body.firstChild.childNodes
      : []) {
      push(child, base);
    }
    if (!runs.length) runs.push({ text: " " });
    return runs;
  }

  const NO_BORDER = {
    hLineWidth: () => 0,
    vLineWidth: () => 0,
    paddingLeft: () => 8,
    paddingRight: () => 8,
    paddingTop: () => 6,
    paddingBottom: () => 6,
  };

  const QUOTE_LAYOUT = {
    hLineWidth: () => 0,
    vLineWidth: (i) => (i === 0 ? 3 : 0),
    vLineColor: () => "#999",
    paddingLeft: () => 10,
    paddingRight: () => 8,
    paddingTop: () => 5,
    paddingBottom: () => 5,
  };

  const BODY = { fontSize: 11, lineHeight: 1.45 };

  function segmentsToPdfContent(article, images) {
    const content = [];

    const pushCover = () => {
      const c = article.coverUrl && images.get(article.coverUrl);
      // Mirror the inline-image guard below: a cover that downloads but
      // decodes to w = 0/NaN must be dropped, or pdfmake gets width/height 0
      // and the whole PDF export can throw.
      if (!c || !c.dims || !(c.dims.w > 0)) return;
      const { w, h } = c.dims;
      const scale = w > MAX_IMG_WIDTH_PT ? MAX_IMG_WIDTH_PT / w : 1;
      content.push({
        image: c.dataUrl,
        width: w * scale,
        height: h * scale,
        alignment: "center",
        margin: [0, 0, 0, 14],
      });
    };
    pushCover();

    for (const seg of visibleSegments(article)) {
      switch (seg.type) {
        case "heading": {
          const sizes = { 1: 20, 2: 17, 3: 14.5, 4: 13, 5: 12, 6: 11.5 };
          content.push({
            text: htmlToRuns(seg.html, { fontSize: sizes[seg.level] || 14, bold: true }),
            margin: [0, 14, 0, 6],
          });
          break;
        }
        case "text":
          // Mirror the EPUB body: a `<br>` run inside one source block is fake
          // paragraph spacing, so emit real paragraphs with real margins.
          for (const part of splitBreakParagraphs(seg.html)) {
            content.push({ text: htmlToRuns(part, BODY), margin: [0, 0, 0, 9] });
          }
          break;
        case "list": {
          const items = seg.items.map((i) => htmlToRuns(i, BODY));
          content.push(
            seg.ordered
              ? { ol: items, margin: [0, 0, 0, 9] }
              : { ul: items, margin: [0, 0, 0, 9] }
          );
          break;
        }
        case "quote": {
          // Mirror the EPUB blockquote: a <br> run inside one source block is
          // fake paragraph spacing, so the cell carries a stack of real
          // paragraphs (the runs cell below keeps the left-border cue).
          const paras = splitBreakParagraphs(seg.html);
          content.push({
            table: {
              widths: ["*"],
              body: [[{
                stack: paras.map((part, i) => ({
                  text: htmlToRuns(part, BODY),
                  margin: [0, 0, 0, i < paras.length - 1 ? 9 : 0],
                })),
              }]],
            },
            layout: QUOTE_LAYOUT,
            margin: [0, 0, 0, 10],
          });
          break;
        }
        case "code":
          content.push({
            table: {
              widths: ["*"],
              body: [[{
                text: [
                  ...(seg.language
                    ? [{ text: seg.language + "\n", color: "#444", fontSize: 8 }]
                    : []),
                  { text: seg.text, fontSize: 9, preserveLeadingSpaces: true },
                ],
                fillColor: "#f5f8fa",
              }]],
            },
            layout: NO_BORDER,
            margin: [0, 0, 0, 10],
          });
          break;
        case "math":
          content.push({
            table: {
              widths: ["*"],
              body: [[{
                text: seg.tex,
                italics: true,
                fontSize: 10,
                color: "#333",
                alignment: seg.display === "block" ? "center" : "left",
                fillColor: "#f7f9f9",
              }]],
            },
            layout: NO_BORDER,
            margin: [0, 0, 0, 10],
          });
          break;
        case "image": {
          const fetched = images.get(seg.src);
          if (!fetched || !fetched.dims.w) {
            content.push({
              text: `[image: ${seg.src}]`,
              color: "#444",
              fontSize: 9,
              margin: [0, 0, 0, 9],
            });
            break;
          }
          const { w, h } = fetched.dims;
          const scale = Math.min(
            1,
            MAX_IMG_WIDTH_PT / w,
            MAX_IMG_HEIGHT_PT / h
          );
          content.push({
            image: fetched.dataUrl,
            width: w * scale,
            height: h * scale,
            alignment: "center",
            margin: [0, 0, 0, seg.alt ? 2 : 10],
          });
          if (seg.alt) {
            content.push({
              text: seg.alt,
              fontSize: 9,
              color: "#444",
              alignment: "center",
              margin: [0, 0, 0, 10],
            });
          }
          break;
        }
        case "separator":
          content.push({
            canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineColor: "#999" }],
            margin: [0, 4, 0, 12],
          });
          break;
        default:
          break;
      }
    }
    return content;
  }

  // Uint8Array -> base64 for pdfMake.vfs (btoa can't take a large blob at once).
  function u8ToB64(u8) {
    let s = "";
    for (let i = 0; i < u8.length; i += 0x8000)
      s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }

  // pdfmake has no per-glyph font fallback, so any text node containing CJK
  // text is routed wholesale to the embedded CJK font (it carries latin
  // glyphs too). Non-CJK non-WinAnsi runs (Cyrillic etc.) stay on Roboto,
  // whose TTF covers them. Walks text/ul/ol/table/columns/stack subtrees.
  function routeCjkRuns(node, font) {
    if (!font || node == null || typeof node !== "object") return;
    if (typeof node.text === "string" && XC.needsCjkFont(node.text))
      node.font = font;
    for (const v of Object.values(node)) {
      if (v && typeof v === "object") routeCjkRuns(v, font);
    }
  }

  XC.buildPdf = async function buildPdf(article) {
    const images = await fetchImages(article);
    const byline = bylineText(article);

    // pdfkit (inside pdfmake) embeds CFF OTFs correctly, so the same subset
    // serves the EPUB. Failure keeps the default Roboto-only output.
    const allText = JSON.stringify(article);
    let cjkName = null;
    if (XC.needsCjkFont(allText)) {
      try {
        const font = await XC.getCjkFont(allText);
        // vfs_fonts.js declares a top-level `var vfs` (a real global in the
        // offscreen's classic scripts) and registers it via
        // addVirtualFileSystem — mutating that object is how a new font file
        // reaches pdfkit. pdfMake.vfs covers manual-vfs setups; when neither
        // is exposed, a created document holds the module-internal vfs by
        // reference (this pdfmake keeps it private otherwise).
        const vfs =
          globalThis.vfs ||
          globalThis.pdfMake.vfs ||
          (pdfMake.createPdf({}) || {}).vfs;
        if (font && vfs) {
          vfs["xatk-cjk.otf"] = u8ToB64(font);
          // addFonts installs an override font map that REPLACES pdfmake's
          // built-in Roboto map, so Roboto must be re-declared alongside.
          pdfMake.addFonts({
            Roboto: {
              normal: "Roboto-Regular.ttf",
              bold: "Roboto-Medium.ttf",
              italics: "Roboto-Italic.ttf",
              bolditalics: "Roboto-MediumItalic.ttf",
            },
            XATKCJK: {
              normal: "xatk-cjk.otf",
              bold: "xatk-cjk.otf",
              italics: "xatk-cjk.otf",
              bolditalics: "xatk-cjk.otf",
            },
          });
          cjkName = "XATKCJK";
        }
      } catch (e) {
        console.warn("[x-article-to-kobo] CJK font embed failed:", e);
      }
    }
    const header = [
      { text: article.title || "X Article", fontSize: 22, bold: true, margin: [0, 0, 0, 6] },
      ...(byline
        ? [{
            text: `by ${byline}${article.publishedAt ? ` · ${article.publishedAt.slice(0, 10)}` : ""}`,
            color: "#333",
            fontSize: 11,
            margin: [0, 0, 0, 3],
          }]
        : []),
      ...(article.url
        ? [{ text: article.url, link: article.url, color: "#333", fontSize: 9 }]
        : []),
      {
        canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineColor: "#999" }],
        margin: [0, 8, 0, 16],
      },
    ];

    const docDefinition = {
      pageSize: "A4",
      pageMargins: [40, 48, 40, 48],
      info: {
        title: article.title,
        author: byline || undefined,
        subject: article.url,
      },
      footer: (current, total) => ({
        text: `${current} / ${total}`,
        alignment: "center",
        fontSize: 8,
        color: "#666",
        margin: [0, 8, 0, 0],
      }),
      content: [...header, ...segmentsToPdfContent(article, images)],
    };
    if (cjkName) routeCjkRuns(docDefinition.content, cjkName);

    const blob = await new Promise((res, rej) => {
      try {
        pdfMake.createPdf(docDefinition).getBlob((b) => res(b));
      } catch (e) {
        rej(e);
      }
    });
    return {
      blob,
      fetchedImages: [...images.values()].filter(Boolean).length,
    };
  };

  // ---- entry point -----------------------------------------------------------

  XC.convert = async function convert(article, format) {
    let result, ext, mime;
    if (format === "epub") {
      result = await XC.buildEpub(article);
      ext = "epub";
      mime = "application/epub+zip";
    } else if (format === "pdf") {
      result = await XC.buildPdf(article);
      ext = "pdf";
      mime = "application/pdf";
    } else {
      throw new Error(`unknown format: ${format}`);
    }
    const filename = XC.safeFilename(article, ext);
    const base64 = (await blobToDataUrl(result.blob)).split(",")[1] || "";
    return {
      blob: result.blob,
      filename,
      mime,
      base64,
      fetchedImages: result.fetchedImages,
    };
  };
})();
