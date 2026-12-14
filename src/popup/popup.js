/*!
 * x-article-to-kobo — popup.
 * Probes the active tab, extracts the article, and asks the service worker to
 * convert — delivered either as a local download or a Drive upload
 * (XATK_PROGRESS messages drive the progress bar).
 */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const els = {
    status: $("status"), title: $("title"), byline: $("byline"),
    download: $("download"), todrive: $("todrive"), result: $("result"),
    drive: $("drive"), prog: $("prog"), progbar: $("progbar"),
    fmtEpub: $("fmt-epub"), fmtPdf: $("fmt-pdf"),
    exportAnyway: $("exportanyway"),
  };

  let probe = null;
  let driveOn = false;
  let format = "epub";
  // Deliver target of the attempt that was refused as thin-content, so the
  // "export anyway" override re-runs the same download/drive action.
  let lastDeliver = "download";

  function setFormat(f) {
    format = f;
    els.fmtEpub.classList.toggle("sel", f === "epub");
    els.fmtPdf.classList.toggle("sel", f === "pdf");
  }
  els.fmtEpub.onclick = () => setFormat("epub");
  els.fmtPdf.onclick = () => setFormat("pdf");

  function showProgress(label, pct) {
    els.prog.style.display = "block";
    if (label) els.status.textContent = label;
    if (pct == null) {
      els.progbar.classList.add("ind");
      els.progbar.style.width = "";
    } else {
      els.progbar.classList.remove("ind");
      els.progbar.style.width = pct + "%";
    }
  }

  function hideProgress() {
    els.prog.style.display = "none";
    els.progbar.classList.remove("ind");
    els.progbar.style.width = "0";
  }

  chrome.runtime.onMessage.addListener((m) => {
    if (m && m.type === "XATK_PROGRESS" && m.stage === "upload") {
      showProgress(`Uploading to Drive… ${m.pct}%`, m.pct);
    }
  });

  function setBusy(busy, label) {
    els.download.disabled = busy || !probe || probe.mode !== "article";
    els.todrive.disabled = busy || !probe || probe.mode !== "article";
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

  function optionsLink() {
    const a = document.createElement("a");
    a.href = "#";
    a.id = "optlink";
    a.textContent = "options";
    return a;
  }

  async function refreshDriveStatus() {
    try {
      const s = await chrome.runtime.sendMessage({ type: "XATK_DRIVE_STATUS" });
      driveOn = !!(s && s.enabled);
      if (s && s.enabled) {
        // folderPath is user-set (options) — text nodes only, never innerHTML.
        els.drive.textContent = "Drive: on → ";
        const b = document.createElement("b");
        b.textContent = s.folderPath;
        els.drive.appendChild(b);
      } else if (s && s.oauthConfigured) {
        els.drive.textContent = "Drive: off — connect in ";
        els.drive.appendChild(optionsLink());
      } else {
        els.drive.textContent = "Drive: not configured — see ";
        els.drive.appendChild(optionsLink());
      }
      const link = document.getElementById("optlink");
      if (link) link.onclick = (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); };
    } catch (_) {
      els.drive.textContent = "";
    }
  }

  async function init() {
    setFormat("epub");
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
      // On an article URL, a detection miss usually means the read view never
      // rendered — on a logged-out tab that is the login wall.
      if (res && res.ok && res.articleRoute) {
        els.status.textContent +=
          " If this article is behind a login, sign in to X, open the article, and try again.";
      }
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
    refreshDriveStatus();
    setBusy(false);
  }

  // Extraction error codes (src/content/main.js) mapped to user-facing text.
  const EXTRACT_ERRORS = {
    "no-article": "no X article found on this page",
    "empty":
      "no article text found — if this article is behind a login, sign in to X, open the article, and try again",
    "thin-content":
      "almost no article text found — this page is likely paywalled or behind a login; sign in to X, open the article, and try again",
  };

  async function run(deliver, opts) {
    // `force` bypasses the thin-content heuristic for this attempt only —
    // the popup's "Export anyway" override.
    const force = !!(opts && opts.force);
    const tab = await activeTab();
    if (!tab) return;
    if (deliver === "drive" && !driveOn) {
      showResult("Drive not connected — connect it in options.", false);
      chrome.runtime.openOptionsPage();
      return;
    }
    lastDeliver = deliver;
    setBusy(true);
    els.exportAnyway.hidden = true;
    els.result.style.display = "none";
    showProgress("Extracting article…");

    let extract;
    try {
      extract = await chrome.tabs.sendMessage(tab.id, { type: "XATK_EXTRACT", force });
    } catch (err) {
      setBusy(false);
      hideProgress();
      showResult(`Extraction failed: ${err.message || err}`, false);
      return;
    }
    if (!extract || !extract.ok) {
      setBusy(false);
      hideProgress();
      const code = (extract && extract.error) || "unknown";
      showResult(`Extraction failed: ${EXTRACT_ERRORS[code] || code}`, false);
      if (code === "thin-content") {
        // The phrase rules can collide with an author's own wording ("keep
        // reading this article on my blog", a quoted paywall line, a Premium
        // mention), so a refused export stays overridable: offer a one-click
        // retry with the heuristic bypassed for that attempt.
        els.exportAnyway.hidden = false;
      }
      return;
    }

    showProgress(`Converting to ${format.toUpperCase()}…`);
    const conv = await chrome.runtime.sendMessage({
      type: "XATK_CONVERT",
      format,
      deliver,
      article: extract.article,
    });
    setBusy(false, "Article detected");
    hideProgress();

    if (!conv || !conv.ok) {
      showResult(`Conversion failed: ${(conv && conv.error) || "unknown"}`, false);
      return;
    }
    if (deliver === "drive") {
      if (conv.uploaded) {
        showResult(`${conv.filename} — uploaded to Drive ✓`, true);
      } else {
        showResult(`Drive upload failed: ${conv.uploadError || "?"}`, false);
      }
      return;
    }
    const parts = [];
    parts.push(conv.downloaded ? "downloaded ✓" : `download failed: ${conv.downloadError || "?"}`);
    if (conv.uploaded) parts.push("uploaded to Drive ✓");
    if (conv.uploadError) parts.push(`Drive failed: ${conv.uploadError}`);
    showResult(`${conv.filename} — ${parts.join(", ")}`, conv.downloaded && !conv.uploadError);
  }

  els.download.onclick = () => run("download");
  els.todrive.onclick = () => run("drive");
  // Thin-content override: re-run the refused attempt with the heuristic
  // bypassed (audit item #21).
  els.exportAnyway.onclick = () => run(lastDeliver, { force: true });

  init();
})();
