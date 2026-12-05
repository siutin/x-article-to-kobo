/*!
 * x-article-to-kobo — service-worker unit checks (plain Node, no tooling).
 *
 * hardening-001 A1–A3: covers the Drive folder-resolution race (A1), the
 * resumable-upload chunk retry (A2), and the "never report success without a
 * file id" guarantee (A3) — all against scripted fetch responses, no network.
 *
 * service-worker.js is a classic script (chrome.* globals), so it is loaded
 * here via vm.runInThisContext with a minimal chrome stub; a stubbed fetch
 * stands in for Google's endpoints.
 *
 *   node test/service-worker.test.mjs
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";

const require_ = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

// ---- chrome + fetch stubs ---------------------------------------------------

// Load-time needs: the listener registration at the bottom of the file.
// Runtime needs: getAuthToken (token), sendMessage (progress reports).
globalThis.chrome = {
  runtime: {
    onMessage: { addListener() {} },
    sendMessage: async () => ({}),
  },
  identity: {
    getAuthToken(_opts, cb) {
      setTimeout(() => cb("test-token"), 0);
    },
  },
};

// Scripted responses consumed in order; every call is recorded so tests can
// assert exactly which endpoints were hit. Returns the call log.
function scriptFetch(steps) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || "GET" });
    const step = steps.shift();
    if (!step) {
      throw new Error(`unexpected fetch #${calls.length}: ${opts.method || "GET"} ${url}`);
    }
    return typeof step === "function" ? step(url, opts) : step;
  };
  return calls;
}

const res = ({ status = 200, headers = {}, json = null, text = "" } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (n) => (headers[n.toLowerCase()] ?? null) },
  json: async () => (json === null ? {} : json),
  text: async () => text,
});

const search = (files) => res({ json: { files } });
const SESSION = "https://drive.example/resumable-session";
const initSession = () => res({ headers: { location: SESSION } });
const driveCalls = (calls) => calls.filter((c) => c.url.includes("googleapis"));

// ---- load the service worker ------------------------------------------------

const swSource = readFileSync(
  path.join(here, "../src/background/service-worker.js"),
  "utf8"
);
vm.runInThisContext(
  swSource + "\n;globalThis.__SW__ = { ensureFolderPath, uploadToDrive };",
  { filename: "service-worker.js" }
);
const { ensureFolderPath, uploadToDrive } = globalThis.__SW__;

// ---- helpers ----------------------------------------------------------------

let failed = 0;
function check(name, cond) {
  if (cond) {
    console.log(`  ok  ${name}`);
  } else {
    failed += 1;
    console.error(`FAIL  ${name}`);
  }
}

// ---- A1: folder-resolution race ---------------------------------------------

{
  const calls = scriptFetch([search([{ id: "f-existing" }])]);
  const id = await ensureFolderPath("t", "/Rakuten Kobo/");
  check(
    "A1: existing folder is found, not re-created",
    id === "f-existing" && driveCalls(calls).length === 1
  );
}

{
  scriptFetch([
    search([]), // search: not found
    res({ status: 409, text: "duplicate" }), // create: lost the race
    search([{ id: "f-winner" }]), // re-find: adopt the winner
  ]);
  const id = await ensureFolderPath("t", "/Rakuten Kobo/");
  check("A1: create conflict (409) re-finds and adopts the winner", id === "f-winner");
}

{
  const calls = scriptFetch([
    search([]), // search parent segment
    res({ json: { id: "f-parent" } }),
    search([]), // search leaf segment
    res({ json: { id: "f-leaf" } }),
  ]);
  const id = await ensureFolderPath("t", "/Some Parent/Leaf");
  check(
    "A1: multi-segment path resolves through its parent",
    id === "f-leaf" && driveCalls(calls).length === 4
  );
}

{
  // Two rapid uploads sharing one path must await a single find-then-create
  // instead of each creating its own folder.
  const calls = scriptFetch([search([]), res({ json: { id: "f-new" } })]);
  const [a, b] = await Promise.all([
    ensureFolderPath("t", "/Rakuten Kobo/"),
    ensureFolderPath("t", "/Rakuten Kobo/"),
  ]);
  check(
    "A1: concurrent calls resolve to the same folder with one search + one create",
    a === "f-new" && b === "f-new" && driveCalls(calls).length === 2
  );
}

// ---- A2: resumable-upload chunk retry ---------------------------------------

function base64OfSize(n) {
  return Buffer.from(new Uint8Array(n).fill(65)).toString("base64");
}

const EPUB = { filename: "a.epub", mime: "application/epub+zip", path: "/" };

{
  const calls = scriptFetch([
    initSession(),
    res({ status: 503, text: "backend" }),
    res({ status: 503, text: "backend" }),
    res({ status: 308, headers: { range: "bytes=0-2047" } }), // partial store
    res({ json: { id: "file-1" } }),
  ]);
  const file = await uploadToDrive(
    base64OfSize(4096), EPUB.filename, EPUB.mime, EPUB.path
  );
  check(
    "A2: transient 503s + partial 308 are retried to completion",
    file.id === "file-1" &&
      calls.filter((c) => c.method === "PUT").length === 4
  );
}

{
  const calls = scriptFetch([
    initSession(),
    () => { throw new Error("network blip"); }, // fetch rejects mid-chunk
    res({ json: { id: "file-2" } }),
  ]);
  const file = await uploadToDrive(
    base64OfSize(1024), EPUB.filename, EPUB.mime, EPUB.path
  );
  check(
    "A2: network failure mid-chunk is retried",
    file.id === "file-2" &&
      calls.filter((c) => c.method === "PUT").length === 2
  );
}

{
  scriptFetch([
    initSession(),
    res({ status: 500, text: "e1" }),
    res({ status: 500, text: "e2" }),
    res({ status: 500, text: "e3" }),
  ]);
  let threw = null;
  try {
    await uploadToDrive(base64OfSize(1024), EPUB.filename, EPUB.mime, EPUB.path);
  } catch (e) {
    threw = e;
  }
  check(
    "A2: exhausted retries surface a clear error",
    threw != null && /after 3 attempts/.test(threw.message)
  );
}

{
  const calls = scriptFetch([
    initSession(),
    res({ status: 400, text: "bad request" }),
  ]);
  let threw = null;
  try {
    await uploadToDrive(base64OfSize(1024), EPUB.filename, EPUB.mime, EPUB.path);
  } catch (e) {
    threw = e;
  }
  check(
    "A2: non-transient 4xx fails immediately, without retry",
    threw != null &&
      /Drive API 400/.test(threw.message) &&
      calls.filter((c) => c.method === "PUT").length === 1
  );
}

// ---- A3: never report success without a file id ------------------------------

{
  scriptFetch([initSession()]);
  let threw = null;
  let returned;
  try {
    returned = await uploadToDrive("", "empty.epub", EPUB.mime, EPUB.path);
  } catch (e) {
    threw = e;
  }
  check(
    "A3: empty payload throws instead of returning undefined",
    threw instanceof Error && returned === undefined
  );
}

{
  scriptFetch([
    initSession(),
    res({ json: {} }), // 200 OK, no id in the body
  ]);
  let threw = null;
  let returned;
  try {
    returned = await uploadToDrive(
      base64OfSize(1024), EPUB.filename, EPUB.mime, EPUB.path
    );
  } catch (e) {
    threw = e;
  }
  check(
    "A3: 200 response without a file id throws instead of returning undefined",
    threw instanceof Error && returned === undefined
  );
}

console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
if (failed) process.exitCode = 1;
