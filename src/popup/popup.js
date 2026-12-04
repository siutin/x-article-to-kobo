/*!
 * x-article-to-kobo — popup.
 * Probes the active tab, extracts the article, and asks the service worker to
 * convert (download + optional Drive upload).
 */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const els = {
    status: $("status"), title: $("title"), byline: $("byline"),
    epub: $("epub"), pdf: $("pdf"), result: $("result"), drive: $("drive"),
  };

  let probe = null;

  function setBusy(busy, label) {
    els.epub.disabled = busy || !probe || probe.mode !== "article";
    els.pdf.disabled = els.epub.disabled;
    if (label) els.status.textContent = label;
  }

  function showResult(text, ok) {
    els.result.className = ok ? "ok" : "err";
    els.result.textContent = text;
  }

  async function activeTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab;
  }

  async function refreshDriveStatus() {
    try {
      const s = await chrome.runtime.sendMessage({ type: "XATK_DRIVE_STATUS" });
      if (s && s.enabled) {
        els.drive.innerHTML = `Drive: on → <b>${s.folderPath}</b>`;
      } else if (s && s.oauthConfigured) {
        els.drive.innerHTML = `Drive: off — connect in <a href="#" id="optlink">options</a>`;
      } else {
        els.drive.innerHTML = `Drive: not configured — see <a href="#" id="optlink">options</a>`;
      }
      const link = document.getElementById("optlink");
      if (link) link.onclick = (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); };
    } catch (_) {
      els.drive.textContent = "";
    }
  }

  async function init() {
    const tab = await activeTab();
    if (!tab || !/^https?:\/\/(www\.)?(x|twitter)\.com\//.test(tab.url || "")) {
      els.status.textContent = "Open an X article page to export.";
      refreshDriveStatus();
      return;
    }

    let res;
    try {
      res = await chrome.tabs.sendMessage(tab.id, { type: "XATK_PROBE" });
    } catch (_) {
      res = null;
    }
    if (!res || !res.ok || res.mode !== "article") {
      els.status.textContent = "No X article detected on this page.";
      if (res && res.title) {
        els.title.textContent = res.title;
        els.title.style.display = "block";
        els.title.style.color = "#657786";
        els.title.style.fontWeight = "400";
      }
      refreshDriveStatus();
      return;
    }

    probe = res;
    els.status.textContent = "Article detected";
    els.title.textContent = res.title;
    els.title.style.display = "block";
    if (res.byline) {
      els.byline.textContent = `${res.byline.name} ${res.byline.handle}`;
      els.byline.style.display = "block";
    }
    setBusy(false);
    refreshDriveStatus();
  }

  async function run(format) {
    const tab = await activeTab();
    if (!tab) return;
    setBusy(true, "Extracting article…");
    els.result.style.display = "none";

    let extract;
    try {
      extract = await chrome.tabs.sendMessage(tab.id, { type: "XATK_EXTRACT" });
    } catch (err) {
      setBusy(false);
      showResult(`Extraction failed: ${err.message || err}`, false);
      return;
    }
    if (!extract || !extract.ok) {
      setBusy(false);
      showResult(`Extraction failed: ${(extract && extract.error) || "unknown"}`, false);
      return;
    }

    els.status.textContent = `Converting to ${format.toUpperCase()}…`;
    const conv = await chrome.runtime.sendMessage({
      type: "XATK_CONVERT",
      format,
      article: extract.article,
    });
    setBusy(false, "Article detected");

    if (!conv || !conv.ok) {
      showResult(`Conversion failed: ${(conv && conv.error) || "unknown"}`, false);
      return;
    }
    const parts = [];
    parts.push(conv.downloaded ? "downloaded ✓" : `download failed: ${conv.downloadError || "?"}`);
    if (conv.uploaded) parts.push("uploaded to Drive ✓");
    if (conv.uploadError) parts.push(`Drive failed: ${conv.uploadError}`);
    showResult(`${conv.filename} — ${parts.join(", ")}`, conv.downloaded && !conv.uploadError);
  }

  els.epub.onclick = () => run("epub");
  els.pdf.onclick = () => run("pdf");

  init();
})();
