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
    const err = new Error(`Drive API ${res.status}: ${body.slice(0, 200)}`);
    err.status = res.status;
    throw err;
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

// Folder path resolution is find-then-create, but two rapid uploads can both
// see "not found" and each create its own folder. Resolutions are therefore
// shared while in flight (per path), and a create that reports an
// already-exists conflict (409) adopts the winner's folder.
const pendingFolders = new Map();

async function ensureFolderPath(token, path) {
  const segments = String(path || "/")
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
  const key = segments.join("/");
  const pending = pendingFolders.get(key);
  if (pending) return pending;
  const resolved = resolveFolderPath(token, segments);
  const tracked = resolved.finally(() => {
    if (pendingFolders.get(key) === tracked) pendingFolders.delete(key);
  });
  pendingFolders.set(key, tracked);
  return resolved;
}

async function resolveFolderPath(token, segments) {
  let parentId = "root";
  for (const name of segments) {
    const found = await findFolder(token, name, parentId);
    if (found) {
      parentId = found;
      continue;
    }
    try {
      parentId = await createFolder(token, name, parentId);
    } catch (err) {
      // A concurrent upload may have created the folder after our search —
      // Drive reports that as a 409 conflict; adopt its folder instead.
      if (!err || err.status !== 409) throw err;
      const winner = await findFolder(token, name, parentId);
      if (!winner) throw err;
      parentId = winner;
    }
  }
  return parentId;
}

function reportProgress(stage, pct) {
  chrome.runtime
    .sendMessage({ type: "XATK_PROGRESS", stage, pct })
    .catch(() => {});
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}

// Resumable upload (chunks of 256 KiB, the protocol's required multiple) so
// the popup can show real upload progress.
async function uploadToDrive(fileBase64, filename, mime, folderPath) {
  const token = await getToken(false);
  if (!token) throw new Error("not-connected");
  const parentId = await ensureFolderPath(token, folderPath);
  const bytes = b64ToBytes(fileBase64);

  const init = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": mime,
        "X-Upload-Content-Length": String(bytes.length),
      },
      body: JSON.stringify({ name: filename, parents: [parentId] }),
    }
  );
  if (!init.ok) {
    const body = await init.text().catch(() => "");
    throw new Error(`Drive API ${init.status}: ${body.slice(0, 200)}`);
  }
  const session = init.headers.get("Location");
  if (!session) throw new Error("Drive API: no resumable session URI");

  const CHUNK = 262144; // resumable protocol requires 256 KiB multiples
  const CHUNK_ATTEMPTS = 3;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let start = 0;
  while (start < bytes.length) {
    const end = Math.min(start + CHUNK, bytes.length);
    // A transient failure mid-chunk (network blip, 429/5xx) is retried against
    // the same session URI — the resumable protocol replays from the server's
    // stored offset, so no uploaded data is lost. Anything else fails
    // immediately; transient errors surface once retries are exhausted.
    let res;
    for (let attempt = 1; ; attempt += 1) {
      try {
        res = await fetch(session, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Range": `bytes ${start}-${end - 1}/${bytes.length}`,
          },
          body: bytes.subarray(start, end),
        });
      } catch (err) {
        if (attempt >= CHUNK_ATTEMPTS) {
          throw new Error(
            `Drive upload: chunk failed after ${attempt} attempts: ` +
              String(err && err.message ? err.message : err)
          );
        }
        await sleep(250 * attempt);
        continue;
      }
      if (res.ok || res.status === 308) break;
      const transient = res.status === 429 || res.status >= 500;
      if (!transient || attempt >= CHUNK_ATTEMPTS) {
        const body = await res.text().catch(() => "");
        throw new Error(
          `Drive API ${res.status}` +
            (transient ? ` (after ${attempt} attempts)` : "") +
            `: ${body.slice(0, 200)}`
        );
      }
      await sleep(250 * attempt);
    }
    if (res.status === 308) {
      // Resume Incomplete — server tells us how much it stored.
      const range = res.headers.get("Range"); // "bytes=0-N"
      start = range ? parseInt(range.split("-")[1], 10) + 1 : end;
      reportProgress("upload", Math.round((start / bytes.length) * 100));
      continue;
    }
    const file = await res.json();
    if (!file || !file.id) {
      throw new Error("Drive upload: success response without a file id");
    }
    reportProgress("upload", 100);
    return file;
  }
  // Zero-byte payloads skip the chunk loop entirely, so nothing has verified
  // the upload — fail rather than report success without a file id.
  throw new Error("Drive upload: no final response from resumable session");
}

// ---- messages ---------------------------------------------------------------

async function handleConvert(message) {
  const deliver = message.deliver || "download"; // 'download' | 'drive' | 'both'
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
  // data: URL avoids needing a blob URL (unavailable in SW contexts). Tradeoff:
  // the base64 data URL roughly triples peak memory on image-heavy articles —
  // see "Known limits" in the README (hardening-001 A5).
  if (deliver === "download" || deliver === "both") {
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
  }

  if (deliver === "drive" || deliver === "both") {
    const settings = await getSettings();
    if (!settings.driveEnabled) {
      out.uploadError = "drive-not-connected";
    } else if (!oauthConfigured()) {
      out.uploadError = "oauth-not-configured";
    } else {
      try {
        reportProgress("upload", 0);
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
