/*!
 * x-article-to-kobo — service worker.
 *
 * Owns: offscreen document lifecycle, Google identity, Drive folder resolution
 * and multipart upload. Drive is strictly opt-in — nothing touches Google
 * unless `driveEnabled` is set in storage.
 */

const OAUTH_PLACEHOLDER = "PUT_YOUR_GOOGLE_OAUTH_CLIENT_ID_HERE";

async function getSettings() {
  const s = await chrome.storage.sync.get({
    driveEnabled: false,
    driveFolderPath: "/Rakuten Kobo/",
  });
  return s;
}

function oauthConfigured() {
  const id = chrome.runtime.getManifest().oauth2?.client_id || "";
  return !id.includes(OAUTH_PLACEHOLDER);
}

// ---- offscreen --------------------------------------------------------------

async function ensureOffscreen() {
  if (chrome.offscreen.hasDocument && (await chrome.offscreen.hasDocument())) {
    return;
  }
  await chrome.offscreen.createDocument({
    url: "src/offscreen/offscreen.html",
    reasons: ["BLOBS", "DOM_PARSER"],
    justification:
      "Convert extracted article data to EPUB/PDF (DOM APIs) and trigger a blob download.",
  });
}

async function convertInOffscreen(article, format) {
  await ensureOffscreen();
  const result = await chrome.runtime.sendMessage({
    target: "offscreen",
    type: "XATK_CONVERT",
    article,
    format,
  });
  // All output is in the response bytes; nothing depends on the document
  // staying alive, so it can be torn down until the next conversion.
  try {
    await chrome.offscreen.closeDocument();
  } catch (_) {}
  return result;
}

// ---- google drive ------------------------------------------------------------

function getToken(interactive) {
  return new Promise((res, rej) => {
    chrome.identity.getAuthToken({ interactive }, (result) => {
      const err = chrome.runtime.lastError;
      if (err) rej(new Error(err.message || String(err)));
      else res(typeof result === "string" ? result : result.token);
    });
  });
}

async function driveApi(token, url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...(options.headers || {}) },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Drive API ${res.status}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

async function findFolder(token, name, parentId) {
  const q =
    `name='${name.replace(/'/g, "\\'")}'` +
    ` and mimeType='application/vnd.google-apps.folder'` +
    ` and '${parentId}' in parents and trashed=false`;
  const data = await driveApi(
    token,
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id)`
  );
  return data.files && data.files[0] ? data.files[0].id : null;
}

async function createFolder(token, name, parentId) {
  const data = await driveApi(token, "https://www.googleapis.com/drive/v3/files", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name,
      mimeType: "application/vnd.google-apps.folder",
      parents: [parentId],
    }),
  });
  return data.id;
}

async function ensureFolderPath(token, path) {
  const segments = String(path || "/")
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
  let parentId = "root";
  for (const name of segments) {
    parentId =
      (await findFolder(token, name, parentId)) ||
      (await createFolder(token, name, parentId));
  }
  return parentId;
}

async function uploadToDrive(fileBase64, filename, mime, folderPath) {
  const token = await getToken(false);
  if (!token) throw new Error("not-connected");
  const parentId = await ensureFolderPath(token, folderPath);

  const boundary = `xpdf_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const metadata = { name: filename, parents: [parentId] };
  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mime}\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    `${fileBase64}\r\n` +
    `--${boundary}--`;

  const data = await driveApi(
    token,
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink",
    {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    }
  );
  return data;
}

// ---- messages ---------------------------------------------------------------

async function handleConvert(message) {
  const result = await convertInOffscreen(message.article, message.format);
  if (!result || !result.ok) {
    return { ok: false, error: result ? result.error : "conversion failed" };
  }

  const out = {
    ok: true,
    filename: result.filename,
    downloaded: false,
    uploaded: false,
  };

  // Local copy via chrome.downloads — reliable from the service worker; a
  // data: URL avoids needing a blob URL (unavailable in SW contexts).
  try {
    await chrome.downloads.download({
      url: `data:${result.mime};base64,${result.base64}`,
      filename: result.filename,
      saveAs: false,
    });
    out.downloaded = true;
  } catch (err) {
    out.downloadError = String(err && err.message ? err.message : err);
  }

  const settings = await getSettings();
  if (settings.driveEnabled && oauthConfigured()) {
    try {
      const file = await uploadToDrive(
        result.base64,
        result.filename,
        result.mime,
        settings.driveFolderPath
      );
      out.uploaded = true;
      out.driveFile = file;
    } catch (err) {
      out.uploadError = String(err && err.message ? err.message : err);
    }
  }
  return out;
}

async function handleDriveConnect() {
  if (!oauthConfigured()) {
    return { ok: false, error: "oauth-not-configured" };
  }
  const token = await getToken(true);
  if (!token) return { ok: false, error: "no-token" };
  await chrome.storage.sync.set({ driveEnabled: true });
  return { ok: true };
}

async function handleDriveDisconnect() {
  try {
    const token = await getToken(false);
    if (token) {
      await chrome.identity.removeCachedAuthToken({ token });
      await fetch(`https://oauth2.googleapis.com/revoke?token=${token}`, {
        method: "POST",
      }).catch(() => {});
    }
  } catch (_) {}
  await chrome.storage.sync.set({ driveEnabled: false });
  return { ok: true };
}

// Keep the toolbar tooltip + badge in sync with what the content script sees.
async function handlePageState(message, sender) {
  const tabId = sender && sender.tab && sender.tab.id;
  if (tabId == null) return { ok: false };
  if (message.mode === "article") {
    await chrome.action.setTitle({
      tabId,
      title: `Export to Kobo: ${message.title || "X Article"}`,
    });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: "#1d9bf0" });
    await chrome.action.setBadgeText({ tabId, text: "A" });
  } else {
    await chrome.action.setTitle({ tabId, title: "X Article to Kobo" });
    await chrome.action.setBadgeText({ tabId, text: "" });
  }
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type || message.target === "offscreen") return;

  const wrap = (p) => {
    p.then(sendResponse).catch((err) =>
      sendResponse({ ok: false, error: String(err && err.message || err) })
    );
    return true;
  };

  switch (message.type) {
    case "XATK_PAGE_STATE":
      return wrap(handlePageState(message, sender));
    case "XATK_CONVERT":
      return wrap(handleConvert(message));
    case "XATK_DRIVE_CONNECT":
      return wrap(handleDriveConnect());
    case "XATK_DRIVE_DISCONNECT":
      return wrap(handleDriveDisconnect());
    case "XATK_DRIVE_STATUS":
      return wrap(
        getSettings().then((s) => ({
          ok: true,
          enabled: s.driveEnabled,
          oauthConfigured: oauthConfigured(),
          folderPath: s.driveFolderPath,
        }))
      );
    default:
      return undefined;
  }
});
