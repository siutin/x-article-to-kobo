/*!
 * x-article-to-kobo — shared content-script namespace.
 * Adapted from everettjf/x-article-export-pdf (MIT License).
 */
(function () {
  "use strict";

  const XATK = (window.XATK = window.XATK || {});

  XATK.escapeHtml = function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  };

  XATK.normalizeForCompare = function normalizeForCompare(str) {
    return String(str || "").replace(/\s+/g, " ").trim().toLowerCase();
  };

  // Draft.js sprinkles literal "\n" placeholder blocks through empty paragraphs.
  XATK.isFillerText = function isFillerText(text) {
    const t = String(text || "").trim();
    return t === "" || t === "\\n" || t === "\\n\\n" || /^(\\n)+$/.test(t);
  };

  XATK.text = function text(el) {
    if (!el) return "";
    const it = el.innerText;
    return (it != null ? it : el.textContent || "").toString();
  };

  XATK.log = function log(...args) {
    console.debug("[x-article-to-kobo]", ...args);
  };
})();
