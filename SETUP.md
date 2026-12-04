# Setup: x-article-to-kobo

## 1. Load the extension

1. Open `chrome://extensions`
2. Enable **Developer mode** (top-right toggle)
3. **Load unpacked** → select this folder
4. Note the **extension ID** shown under the name — it is stable across
   reloads because `manifest.json` ships a fixed `key`.

The extension now works for **local downloads** — open any
`x.com/<user>/article/<id>` page and click the toolbar icon. No further setup
is needed if you don't want Google Drive upload.

## 2. Google Drive upload (optional, ~10 min, free)

Drive upload needs an OAuth client ID you create in Google Cloud Console.

### a. Create a Google Cloud project

1. Go to https://console.cloud.google.com/
2. Create a project (e.g. `x-article-to-kobo`).
3. **APIs & Services → Library** → search "Google Drive API" → **Enable**.

### b. Configure the OAuth consent screen

1. **APIs & Services → OAuth consent screen**
2. User type: **External** → app name `x-article-to-kobo`, your email as support email.
3. **Scopes** → Add → `https://www.googleapis.com/auth/drive`
   (full Drive access — required so the extension can see your *existing*
   `Rakuten Kobo` folder; the narrower `drive.file` scope cannot).
4. **Test users** → add your own Google email → save.

### c. Create the OAuth client ID

1. **APIs & Services → Credentials → Create Credentials → OAuth client ID**
2. Application type: **Chrome Extension**
3. Item ID: the extension ID from step 1
4. Copy the generated **Client ID**.

### d. Wire it up

1. Paste the client ID into `manifest.json`:
   ```json
   "oauth2": {
     "client_id": "12345-abc.apps.googleusercontent.com",
     ...
   }
   ```
2. Reload the extension at `chrome://extensions`.
3. Extension → right-click → **Options** → **Connect Google Drive**.
4. Google shows an "unverified app" warning (expected — your app is in
   Testing mode): **Advanced → Go to x-article-to-kobo → Allow**.
5. Set the destination folder (default `/Rakuten Kobo/`) → **Save**.

Done — every export now downloads locally **and** uploads to that Drive
folder, which Kobo's Google Drive sync picks up.

## Verify the pipeline without X

```bash
cd x-article-to-kobo
python3 -m http.server 8000
# open http://localhost:8000/test/article-fixture.html
# click: 1. Detect → 2. Extract → 3. EPUB / 4. PDF
```

The fixture mimics the X article DOM and runs the real extractor + converters.
