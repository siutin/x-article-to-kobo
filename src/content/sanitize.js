/*!
 * x-article-to-kobo — inline sanitizer.
 * Adapted from everettjf/x-article-export-pdf (MIT License).
 *
 * Walks the rendered Draft.js DOM and re-emits a small allowlist of inline
 * tags, escaping everything else. Keeps emphasis and hyperlinks; resolves
 * t.co wrappers to the human-readable URL X displays.
 */
(function () {
  "use strict";

  const XATK = (window.XATK = window.XATK || {});
  const escapeHtml = XATK.escapeHtml;

  const INLINE_TAGS = {
    A: "a",
    B: "strong",
    STRONG: "strong",
    I: "em",
    EM: "em",
    U: "u",
    S: "s",
    STRIKE: "s",
    DEL: "s",
    CODE: "code",
    MARK: "mark",
    SUP: "sup",
    SUB: "sub",
    BR: "br",
  };

  function isSafeHref(href) {
    if (!href) return false;
    const v = href.trim().toLowerCase();
    return (
      v.startsWith("http://") ||
      v.startsWith("https://") ||
      v.startsWith("mailto:") ||
      v.startsWith("/")
    );
  }

  function resolveHref(anchor) {
    const raw = anchor.getAttribute("href") || "";
    const text = (anchor.textContent || "").trim();
    if (/^https?:\/\/\S+$/i.test(text)) return text;
    if (raw.startsWith("/")) return "https://x.com" + raw;
    return raw;
  }

  function serializeNode(node, out) {
    if (node.nodeType === Node.TEXT_NODE) {
      out.push(escapeHtml(node.nodeValue));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const el = node;
    const tag = el.tagName.toUpperCase();

    if (tag === "IMG") {
      const alt = el.getAttribute("alt");
      if (alt) out.push(escapeHtml(alt));
      return;
    }

    const mapped = INLINE_TAGS[tag];

    if (mapped === "br") {
      out.push("<br>");
      return;
    }

    if (mapped === "a") {
      const href = resolveHref(el);
      if (isSafeHref(href)) {
        out.push(`<a href="${escapeHtml(href)}">`);
        for (const child of el.childNodes) serializeNode(child, out);
        out.push("</a>");
        return;
      }
      for (const child of el.childNodes) serializeNode(child, out);
      return;
    }

    if (mapped) {
      out.push(`<${mapped}>`);
      for (const child of el.childNodes) serializeNode(child, out);
      out.push(`</${mapped}>`);
      return;
    }

    for (const child of el.childNodes) serializeNode(child, out);
  }

  XATK.sanitizeInline = function sanitizeInline(el) {
    if (!el) return "";
    const out = [];
    for (const child of el.childNodes) serializeNode(child, out);
    return out.join("").replace(/\s+\n/g, "\n").trim();
  };

  XATK.plainText = function plainText(el) {
    return XATK.text(el).trim();
  };
})();
