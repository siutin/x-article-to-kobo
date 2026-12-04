/*!
 * x-article-to-kobo — options page.
 * Drive folder path + optional Google account connect/disconnect.
 */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const msg = (text, ok) => {
    $("msg").textContent = text;
    $("msg").className = ok ? "ok" : "err";
  };

  async function load() {
    const s = await chrome.storage.sync.get({ driveFolderPath: "/Rakuten Kobo/" });
    $("folder").value = s.driveFolderPath;

    const status = await chrome.runtime.sendMessage({ type: "XATK_DRIVE_STATUS" });
    const state = $("drivestate");
    const body = $("drivebody");
    body.innerHTML = "";

    if (!status || !status.oauthConfigured) {
      state.textContent =
        "Drive upload is not configured yet — this needs a Google Cloud OAuth client ID (one-time setup).";
      const p = document.createElement("p");
      p.innerHTML =
        "Open <code>SETUP.md</code> in the extension folder for the step-by-step walkthrough, then paste your client ID into <code>manifest.json</code> and reload the extension.";
      p.style.fontSize = "13px";
      body.appendChild(p);
      return;
    }

    if (status.enabled) {
      state.textContent = "Google Drive is connected — exports upload automatically.";
      const btn = document.createElement("button");
      btn.className = "secondary";
      btn.textContent = "Disconnect Google Drive";
      btn.onclick = async () => {
        btn.disabled = true;
        await chrome.runtime.sendMessage({ type: "XATK_DRIVE_DISCONNECT" });
        load();
      };
      body.appendChild(btn);
    } else {
      state.textContent = "Google Drive is not connected — exports only download locally.";
      const btn = document.createElement("button");
      btn.textContent = "Connect Google Drive";
      btn.onclick = async () => {
        btn.disabled = true;
        const res = await chrome.runtime.sendMessage({ type: "XATK_DRIVE_CONNECT" });
        if (res && res.ok) {
          msg("Connected — uploads enabled.", true);
          load();
        } else {
          btn.disabled = false;
          msg(`Connect failed: ${(res && res.error) || "unknown"}`, false);
        }
      };
      body.appendChild(btn);
    }
  }

  $("save").onclick = async () => {
    let path = $("folder").value.trim() || "/Rakuten Kobo/";
    if (!path.startsWith("/")) path = "/" + path;
    if (!path.endsWith("/")) path += "/";
    $("folder").value = path;
    await chrome.storage.sync.set({ driveFolderPath: path });
    msg("Saved.", true);
  };

  load();
})();
