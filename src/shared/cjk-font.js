/*!
 * x-article-to-kobo — CJK font support, shared by the EPUB and PDF builders.
 *
 * Noto Sans CJK SC (~16 MB OTF, covers zh/ja/ko) is fetched once from jsdelivr
 * (pinned to an immutable release tag — a mutable ref would let CacheStorage
 * pin whatever bytes happened to arrive), kept in CacheStorage, and subset to
 * the article's codepoints with hb-subset (HarfBuzz wasm, vendored). Produces
 * a ~100 KB font — a full embed would make every CJK export unusably large,
 * and the JS subsetters (fontkit) emit font programs real readers reject.
 * Attach points: XCONVERT.needsCjkFont, XCONVERT.getCjkFont.
 */
(function () {
  "use strict";

  const XC = (globalThis.XCONVERT = globalThis.XCONVERT || {});

  const CJK_FONT_URL =
    "https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@Sans2.004/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf";

  // CJK coverage trigger — actual CJK codepoints only. Non-CJK non-WinAnsi
  // scripts (Cyrillic, Arabic, Devanagari, emoji) must not pull the ~16 MB
  // Noto download: the EPUB falls back to the reader's own device fonts and
  // pdfmake's TTF Roboto carries Latin/Greek/Cyrillic, while Noto CJK has no
  // Arabic/Indic/emoji glyphs (an embedded "subset" would be pure dead weight).
  //   U+1100–11FF  Hangul jamo               U+3130–318F  compat. jamo
  //   U+AC00–D7AF  Hangul syllables (Korean)
  //   U+3000–30FF  CJK punctuation + kana    U+FF01–FF9F  full/halfwidth forms
  //   U+3400–4DBF  Han Ext-A                 U+4E00–9FFF  Han
  //   U+F900–FAFF  CJK compat. ideographs    U+20000–2FA1F  Han Ext-B..F
  const CJK_RANGES =
    "\u1100-\u11FF\u3130-\u318F\u3000-\u30FF" +
    "\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF" +
    "\uAC00-\uD7AF" +
    "\uFF01-\uFF9F\u{20000}-\u{2FA1F}";
  const CJK_RE = new RegExp(`[${CJK_RANGES}]`, "u");
  XC.needsCjkFont = (s) => CJK_RE.test(String(s));

  // ---- hb-subset wasm ------------------------------------------------------
  // The wasm binary is vendored; in the extension it loads from the package,
  // in tests it can be injected via globalThis.XCJK_WASM_BYTES.

  let hbPromise = null;
  async function hbExports() {
    if (!hbPromise) {
      hbPromise = (async () => {
        let bytes = globalThis.XCJK_WASM_BYTES;
        if (!bytes) {
          const url =
            globalThis.XCJK_WASM_URL ||
            (typeof chrome !== "undefined" &&
            chrome.runtime &&
            chrome.runtime.getURL
              ? chrome.runtime.getURL("vendor/harfbuzz-subset.wasm")
              : "../vendor/harfbuzz-subset.wasm");
          bytes = await (await fetch(url)).arrayBuffer();
        }
        const m = await WebAssembly.instantiate(bytes, {});
        return m.instance.exports;
      })();
    }
    return hbPromise;
  }

  const usedCodepoints = (s) => {
    const set = new Set();
    for (let i = 0x20; i <= 0x7e; i++) set.add(i);
    for (const ch of String(s)) set.add(ch.codePointAt(0));
    return set;
  };

  // Returns a new font containing only `codepoints` (+ printable ASCII so
  // mixed-script runs keep their latin glyphs).
  function subsetFont(fontBytes, codepoints, hb) {
    const src =
      fontBytes instanceof Uint8Array ? fontBytes : new Uint8Array(fontBytes);
    const inPtr = hb.malloc(src.length);
    // malloc may grow memory — create the view after the call.
    new Uint8Array(hb.memory.buffer, inPtr, src.length).set(src);
    const inBlob = hb.hb_blob_create(
      inPtr,
      src.length,
      0, // HB_MEMORY_MODE_DUPLICATE — harfbuzz copies the buffer at create
      // time, so inPtr can be freed once the blob is destroyed (hb-blob.h: 0 = duplicate)
      0,
      0
    );
    const face = hb.hb_face_create(inBlob, 0);
    const input = hb.hb_subset_input_create_or_fail();
    if (!input) throw new Error("hb_subset_input_create_or_fail failed");
    const uniSet = hb.hb_subset_input_unicode_set(input);
    for (const cp of codepoints) hb.hb_set_add(uniSet, cp);
    const outFace = hb.hb_subset_or_fail(face, input);
    if (!outFace) throw new Error("hb_subset_or_fail failed");
    const outBlob = hb.hb_face_reference_blob(outFace);
    const len = hb.hb_blob_get_length(outBlob);
    const dataPtr = hb.hb_blob_get_data(outBlob, 0);
    const out = new Uint8Array(hb.memory.buffer, dataPtr, len).slice();
    hb.hb_blob_destroy(outBlob);
    hb.hb_face_destroy(outFace);
    hb.hb_subset_input_destroy(input);
    hb.hb_face_destroy(face);
    hb.hb_blob_destroy(inBlob);
    hb.free(inPtr);
    return out;
  }

  // Raw coverage-font bytes, or null on fetch failure. CacheStorage keeps it
  // across exports; caches.put consumes the body, so store a copy.
  async function fetchCjkFontBytes() {
    const req = new Request(CJK_FONT_URL);
    let res =
      typeof caches !== "undefined"
        ? await caches.open("xatk-cjk").then((c) => c.match(req))
        : null;
    if (res && res.ok) return await res.arrayBuffer();
    const f = await fetch(CJK_FONT_URL);
    if (!f.ok) return null;
    const bytes = await f.arrayBuffer();
    if (typeof caches !== "undefined") {
      try {
        const c = await caches.open("xatk-cjk");
        await c.put(
          req,
          new Response(bytes.slice(0), {
            headers: { "Cache-Control": "public, max-age=86400" },
          })
        );
      } catch (_) {}
    }
    return bytes;
  }

  // Subsetted OTF bytes covering every codepoint in `text`, or null.
  XC.getCjkFont = async function getCjkFont(text) {
    const bytes = await fetchCjkFontBytes();
    if (!bytes) return null;
    const hb = await hbExports();
    return subsetFont(bytes, usedCodepoints(text), hb);
  };
})();
