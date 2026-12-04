/*!
 * x-article-to-kobo — offscreen document.
 *
 * Has a real DOM (JSZip/pdfmake/FileReader/Image all available) and extension
 * fetch privileges, so image downloads bypass page CORS. Returns file bytes to
 * the service worker, which owns the local download and the optional Drive
 * upload.
 */
(function () {
  "use strict";

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.target !== "offscreen") return;
    if (message.type !== "XATK_CONVERT") return;

    XCONVERT.convert(message.article, message.format)
      .then(({ filename, mime, base64, fetchedImages }) => {
        sendResponse({ ok: true, filename, mime, base64, fetchedImages });
      })
      .catch((err) => {
        console.error("[x-article-to-kobo] conversion failed", err);
        sendResponse({ ok: false, error: String(err && err.message || err) });
      });
    return true; // async response
  });
})();
