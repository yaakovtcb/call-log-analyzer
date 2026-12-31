// Checks web/sw.js in Node with a small in-memory Cache Storage: share target, offline fallback, cache cleanup.
// Run: node web/test_sw.js   (no packages needed; Node 18+ has Request, Response, FormData and File)
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const SCOPE = "https://example.test/call-log-analyzer/web/";

function fakeCaches() {
  const stores = new Map();
  const strip = (u) => u.split("?")[0];
  const makeCache = () => {
    const m = new Map(); // url -> Response
    return {
      async put(req, res) { m.set(typeof req === "string" ? new URL(req, SCOPE).href : req.url, res); },
      async addAll(urls) { for (const u of urls) m.set(new URL(u, SCOPE).href, new Response("cached " + u)); },
      async keys() { return [...m.keys()].map((u) => new Request(u)); },
      async delete(req) { return m.delete(typeof req === "string" ? req : req.url); },
      async match(req, opts = {}) {
        const u = typeof req === "string" ? req : req.url;
        if (m.has(u)) return m.get(u).clone();
        if (opts.ignoreSearch) for (const [k, v] of m) if (strip(k) === strip(u)) return v.clone();
        return undefined;
      },
    };
  };
  return {
    stores,
    async open(name) { if (!stores.has(name)) stores.set(name, makeCache()); return stores.get(name); },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
    async match(req, opts) { for (const c of stores.values()) { const r = await c.match(req, opts); if (r) return r; } },
  };
}

function loadWorker({ online }) {
  const listeners = {};
  const caches = fakeCaches();
  const self = {
    registration: { scope: SCOPE },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: async () => {}, clients: { claim: async () => {} },
  };
  const fetch = async (req) => { if (!online) throw new TypeError("offline"); return new Response("network " + req.url); };
  const ctx = { self, caches, fetch, location: new URL(SCOPE + "sw.js"), Request, Response, URL, console };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "sw.js"), "utf8"), ctx);
  const run = (type, extra = {}) => {
    let waited = Promise.resolve(), responded;
    listeners[type]({ ...extra, waitUntil: (p) => { waited = p; }, respondWith: (p) => { responded = p; } });
    return { waited, responded };
  };
  return { caches, run };
}

let passed = 0;
const ok = (name) => { passed++; console.log("ok  - " + name); };

(async () => {
  // 1) share target: the files are kept and the page is opened with ?shared=1
  {
    const w = loadWorker({ online: true });
    const form = new FormData();
    form.append("calls", new File(["<calls count=\"1\"></calls>"], "calls-שיתוף.xml", { type: "text/xml" }));
    form.append("calls", new File(["second"], "calls-2.xml", { type: "text/xml" }));
    const req = new Request(SCOPE + "share-target", { method: "POST", body: form });
    const { responded } = w.run("fetch", { request: req });
    assert.ok(responded, "the worker answers the share POST");
    const res = await responded;
    assert.strictEqual(res.status, 303);
    assert.strictEqual(res.headers.get("Location"), SCOPE + "cdr_analyzer.html?shared=1");
    const share = await w.caches.open("call-log-share");
    const keys = await share.keys();
    assert.strictEqual(keys.length, 2, "both shared files are kept");
    const first = await share.match(keys[0]);
    assert.strictEqual(decodeURIComponent(first.headers.get("X-File-Name")), "calls-שיתוף.xml", "Hebrew file name survives");
    assert.strictEqual(await first.text(), "<calls count=\"1\"></calls>");
    ok("share target keeps the files and opens the page with ?shared=1");

    // a second share replaces what an earlier share left behind
    const form2 = new FormData();
    form2.append("calls", new File(["third"], "calls-3.xml"));
    await w.run("fetch", { request: new Request(SCOPE + "share-target", { method: "POST", body: form2 }) }).responded;
    assert.strictEqual((await share.keys()).length, 1);
    ok("a new share replaces leftovers from an earlier one");
  }

  // 2) a share with no file still opens the page (which then says no file arrived)
  {
    const w = loadWorker({ online: true });
    const res = await w.run("fetch", { request: new Request(SCOPE + "share-target", { method: "POST", body: new FormData() }) }).responded;
    assert.strictEqual(res.status, 303);
    assert.strictEqual((await (await w.caches.open("call-log-share")).keys()).length, 0);
    ok("an empty share still opens the page");
  }

  // 3) activate removes old app caches but keeps files waiting to be picked up
  {
    const w = loadWorker({ online: true });
    await w.caches.open("call-log-v0");
    await w.caches.open("timer144-v1"); // another app on the same github.io origin
    await (await w.caches.open("call-log-share")).put(SCOPE + "shared/0", new Response("x"));
    await w.run("activate").waited;
    const names = await w.caches.keys();
    assert.ok(!names.includes("call-log-v0"), "old cache removed");
    assert.ok(names.includes("call-log-share"), "shared files kept");
    assert.ok(names.includes("timer144-v1"), "another app's cache on the same origin is left alone");
    ok("activate cleans only its own old caches and keeps shared files");
  }

  // 4) offline: the page comes from the cache, ?shared=1 included; online: from the network
  {
    const off = loadWorker({ online: false });
    await off.run("install").waited;
    const res = await off.run("fetch", { request: new Request(SCOPE + "cdr_analyzer.html?shared=1") }).responded;
    assert.strictEqual(await res.text(), "cached cdr_analyzer.html");
    const on = loadWorker({ online: true });
    const res2 = await on.run("fetch", { request: new Request(SCOPE + "cdr_analyzer.html") }).responded;
    assert.ok((await res2.text()).startsWith("network "));
    const font = on.run("fetch", { request: new Request("https://fonts.googleapis.com/css2?family=Heebo") });
    assert.strictEqual(font.responded, undefined, "other sites are left to the browser");
    ok("network first, cache when offline, other sites untouched");
  }

  console.log(`\n${passed} service worker checks passed`);
})().catch((e) => { console.error("FAIL:", e.message); process.exit(1); });
