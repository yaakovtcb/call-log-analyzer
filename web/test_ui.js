// Headless UI check of cdr_analyzer.html (buttons, filters, remember/forget, copy, bad files) using jsdom.
// Setup (once):   cd web && npm install jsdom@24 --no-save
// Run:            node web/test_ui.js [path-to-your-own-calls.xml]
// Without an argument it uses the page's own fake demo log. With one, your file is only read locally;
// nothing about its contents is printed (only pass/fail lines and panel titles).
const fs = require("fs");
const assert = require("assert");
const { JSDOM, VirtualConsole } = require("jsdom");

const path = require("path");
const htmlPath = path.join(__dirname, "cdr_analyzer.html");
const html = fs.readFileSync(htmlPath, "utf8");
const logic = html.split("// ===== LOGIC START")[1].split("// ===== LOGIC END =====")[0].replace(/^[^\n]*\n/, "");
const realText = process.argv[2] ? fs.readFileSync(process.argv[2], "utf8") : new Function(logic + "\nreturn demoPhoneXML();")();
const errors = [];

// shared: files that sw.js left in the "call-log-share" cache after an Android share (opened with ?shared=1)
function open(prefill, { url = "https://example.test/", shared = null } = {}) {
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push("jsdomError: " + (e.detail || e.message)));
  vc.on("error", (...a) => errors.push("console.error: " + a.join(" ")));
  return new JSDOM(html, {
    runScripts: "dangerously", url, pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      if (prefill) for (const [k, v] of Object.entries(prefill)) w.localStorage.setItem(k, v);
      if (shared) {
        const entries = new Map(shared.map((f, i) => [`shared/${i}`, f]));
        const cache = {
          keys: async () => [...entries.keys()],
          match: async (k) => { const f = entries.get(k); return f && { headers: { get: () => encodeURIComponent(f.name) }, text: async () => f.text }; },
          delete: async (k) => entries.delete(k),
        };
        w.caches = { open: async (name) => { assert.strictEqual(name, "call-log-share"); return cache; } };
        w.sharedLeft = () => entries.size;
      }
    },
  });
}
const text = (w, sel) => w.document.querySelector(sel)?.textContent ?? "";
const resultsText = (w) => w.document.getElementById("results").textContent;
const panels = (w) => [...w.document.querySelectorAll("#results > section, #results > div.note")].map((s) => s.getAttribute("aria-label") || s.className);
const fire = (w, el, type) => el.dispatchEvent(new w.Event(type, { bubbles: true }));
const fileInput = (w, files) => {
  const input = w.document.getElementById("file");
  Object.defineProperty(input, "files", { value: files, configurable: true });
  fire(w, input, "change");
};
const fakeFile = (name, body) => ({ name, text: async () => body });
const tick = () => new Promise((r) => setTimeout(r, 20));
let n = 0;
const ok = (name) => console.log("ok  -", name, ++n && "");

(async () => {
  // 1) first load: phone demo
  let dom = open();
  let w = dom.window;
  const sections = panels(w);
  console.log("demo panels:", sections.join(" | "));
  for (const must of ["תוצאות", "שיחות לפי שעה", "שיחות לפי יום בשבוע", "זמן תגובה", "שיחות שלא החזרת", "אנשי קשר מובילים"])
    assert.ok(sections.some((s) => s.includes(must)), "missing panel: " + must);
  assert.ok(w.document.getElementById("whomodewrap").hidden, "mode select hidden until a contact is picked");
  assert.ok(w.document.getElementById("who").options.length > 1, "contact dropdown populated");
  ok("initial render (phone demo) has all panels");

  // 2) the page is for the phone call log only: nothing about CDR / CUCM / extensions is left
  const pageText = w.document.body.textContent;
  for (const gone of ["CDR", "CUCM", "שלוח"]) assert.ok(!pageText.includes(gone), "leftover from the CDR version: " + gone);
  for (const id of ["demo", "maxext", "maxextwrap"]) assert.strictEqual(w.document.getElementById(id), null, "leftover element #" + id);
  ok("no CDR leftovers on the page");

  // 2c) installable app: the manifest, its icons and everything the service worker caches exist and fit
  const mfHref = w.document.querySelector('link[rel="manifest"]')?.getAttribute("href");
  assert.ok(mfHref, "page links a manifest");
  const mf = JSON.parse(fs.readFileSync(path.join(__dirname, mfHref), "utf8"));
  assert.strictEqual(mf.display, "standalone");
  assert.ok(fs.existsSync(path.join(__dirname, mf.start_url)), "start_url exists: " + mf.start_url);
  for (const ic of mf.icons) {
    const png = fs.readFileSync(path.join(__dirname, ic.src));
    const [wd, ht] = ic.sizes.split("x").map(Number);
    assert.deepStrictEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [wd, ht], ic.src + " is " + ic.sizes);
  }
  assert.ok(mf.icons.some((ic) => ic.sizes === "512x512") && mf.icons.some((ic) => ic.sizes === "192x192"), "192 and 512 icons");
  const swText = fs.readFileSync(path.join(__dirname, "sw.js"), "utf8");
  const cached = JSON.parse(swText.match(/const FILES = (\[[^\]]*\])/)[1]);
  for (const f of cached) assert.ok(fs.existsSync(path.join(__dirname, f)), "sw caches a missing file: " + f);
  assert.ok(cached.includes(mf.start_url), "sw caches the start page");
  const st = mf.share_target;
  assert.ok(st && st.method === "POST" && st.enctype === "multipart/form-data", "manifest has a file share target");
  assert.ok(swText.includes(`endsWith("/${st.action}")`), "sw handles the share target address: " + st.action);
  assert.ok(swText.includes(`form.getAll("${st.params.files[0].name}")`), "sw reads the shared field name");
  assert.ok(html.includes('const SHARE_CACHE = "call-log-share"') && swText.includes('const SHARE_CACHE = "call-log-share"'), "page and sw use the same share cache");
  ok("installable app files are in place");

  // 2d) nothing is loaded from another server: fonts sit in fonts/ and are cached for offline use
  const external = [...w.document.querySelectorAll("link[href], script[src], img[src]")]
    .map((el) => el.getAttribute("href") || el.getAttribute("src")).filter((u) => /^(https?:)?\/\//.test(u));
  assert.deepStrictEqual(external, [], "page loads from another server");
  const fontUrls = [...html.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1].replace(/["']/g, ""));
  assert.ok(fontUrls.length >= 4, "fonts declared");
  for (const u of fontUrls) {
    assert.ok(!/^(https?:)?\/\//.test(u), "font from another server: " + u);
    assert.strictEqual(fs.readFileSync(path.join(__dirname, u)).subarray(0, 4).toString(), "wOF2", u + " is a woff2 file");
    assert.ok(cached.includes(u), "sw caches " + u);
  }
  ok("no other server is contacted; fonts are local and cached");

  // 3) real call log through the file input
  fileInput(w, [fakeFile("calls-real.xml", realText)]);
  await tick();
  assert.strictEqual(w.document.getElementById("loaderr").hidden, true, "no load error: " + text(w, "#loaderr"));
  assert.strictEqual(w.document.querySelectorAll("#sources .chip").length, 1);
  assert.ok(panels(w).some((s) => s.includes("שיחות שלא החזרת")));
  assert.ok(!resultsText(w).includes("דמו"), "demo marker gone");
    ok("real file loads via the file input");

  // 3b) the same backup chosen twice: numbers must not double, and the page says what it merged
  const singleTiles = text(w, "#results .tiles");
  assert.ok(!w.document.getElementById("loadinfo").hidden && text(w, "#loadinfo").includes("היומן מכסה"), "period shown");
  fileInput(w, [fakeFile("calls-old.xml", realText), fakeFile("calls-new.xml", realText)]);
  await tick();
  assert.strictEqual(text(w, "#results .tiles"), singleTiles, "two identical backups give the same numbers as one");
  assert.ok(text(w, "#loadinfo").includes("נספרו פעם אחת"), "merge note shown");
  assert.strictEqual(w.document.querySelectorAll("#sources .chip").length, 2);
  // 3c) save the merged history as one file, then load it again: same numbers
  const archBtn = w.document.getElementById("savearchive");
  assert.ok(!w.document.getElementById("archwrap").hidden, "archive button shown for several backups");
  let saved = null, savedName = "";
  w.URL.createObjectURL = (b) => { saved = b; return "blob:test"; };
  w.URL.revokeObjectURL = () => {};
  w.HTMLAnchorElement.prototype.click = function () { savedName = this.getAttribute("download"); };
  archBtn.click();
  await tick();
  assert.ok(/^calls-archive-\d{8}-\d{8}\.txt$/.test(savedName), "archive file name: " + savedName);
  assert.ok(text(w, "#archmsg").includes(savedName), "saved message shown");
  assert.ok(!w.document.getElementById("copyarchive").hidden, "copy offered as a backup even after a save");
  const archiveText = await new Promise((res) => { const r = new w.FileReader(); r.onload = () => res(r.result); r.readAsText(saved); });
  fileInput(w, [fakeFile(savedName, archiveText)]);
  await tick();
  assert.strictEqual(text(w, "#results .tiles"), singleTiles, "the archive alone gives the same numbers");
  assert.ok(w.document.getElementById("archwrap").hidden, "no archive button for a single file");
  assert.ok(w.document.getElementById("archmsg").hidden, "old saved message cleared");
  fileInput(w, [fakeFile("calls-real.xml", realText)]);
  await tick();
  assert.ok(!text(w, "#loadinfo").includes("נספרו פעם אחת"), "merge note gone for a single file");
  ok("overlapping backups are merged, not double counted; the merged archive reloads to the same numbers");

  // 3c2) one file, then "add file": same result as picking both together
  {
    const addInput = (files) => {
      const input = w.document.getElementById("addfile");
      Object.defineProperty(input, "files", { value: files, configurable: true });
      fire(w, input, "change");
    };
    fileInput(w, [fakeFile("calls-old.xml", realText)]);
    await tick();
    assert.ok(!w.document.getElementById("addwrap").hidden, "add button shown once a real file is loaded");
    assert.ok(w.document.getElementById("archwrap").hidden, "no archive button for one file");
    addInput([fakeFile("calls-new.xml", realText)]);
    await tick();
    assert.strictEqual(w.document.querySelectorAll("#sources .chip").length, 2, "both files listed");
    assert.strictEqual(text(w, "#results .tiles"), singleTiles, "added duplicate backup is not double counted");
    assert.ok(!w.document.getElementById("archwrap").hidden, "archive button after adding a second file");
    addInput([fakeFile("calls-new.xml", realText)]);
    await tick();
    assert.strictEqual(w.document.querySelectorAll("#sources .chip").length, 2, "same name added again replaces, not repeats");
    w.document.getElementById("demophone").click();
    await tick();
    assert.ok(w.document.getElementById("addwrap").hidden, "no add button on the demo");
  }
  ok("a second backup can be added to what is loaded");

  // 3d) inside claude.ai, when the downloads capability does not come: the button still shows and explains, copy works
  {
    const dom = new JSDOM(html, {
      runScripts: "dangerously", url: "https://example.test/", pretendToBeVisual: true,
      beforeParse(w2) { w2.claude = { use: () => Promise.resolve(null) }; },
    });
    const w2 = dom.window;
    let copied = "";
    Object.defineProperty(w2.navigator, "clipboard", { value: { writeText: async (t) => { copied = t; } }, configurable: true });
    await tick();
    fileInput(w2, [fakeFile("calls-old.xml", realText), fakeFile("calls-new.xml", realText)]);
    await tick();
    assert.ok(!w2.document.getElementById("archwrap").hidden, "button shown even without the downloads capability");
    w2.document.getElementById("savearchive").click();
    await tick();
    assert.ok(text(w2, "#archmsg").includes("downloads: none"), "says why saving is unavailable");
    const copyBtn = w2.document.getElementById("copyarchive");
    assert.ok(!copyBtn.hidden, "copy offered instead");
    copyBtn.click();
    await tick();
    assert.ok(copied.startsWith("<?xml") && copied.includes("<calls count="), "archive copied to the clipboard");
    dom.window.close();
  }
  ok("without the downloads capability the page explains and offers copy instead");

  // 4) contact filter
  const who = w.document.getElementById("who");
  assert.ok(who.options.length > 5);
  who.value = who.options[1].value;
  fire(w, who, "input");
  assert.ok(!w.document.getElementById("whomodewrap").hidden, "mode select appears");
  assert.ok(resultsText(w).includes("מסונן: בלי"), "default mode is 'without'");
  const withoutTiles = text(w, "#results .tiles");
  const mode = w.document.getElementById("whomode");
  mode.value = "only"; fire(w, mode, "input");
  assert.ok(resultsText(w).includes("מסונן: רק"));
  assert.notStrictEqual(text(w, "#results .tiles"), withoutTiles, "only/without give different numbers");
  who.value = ""; fire(w, who, "input");
  assert.ok(!resultsText(w).includes("מסונן:"), "filter note gone");
  ok("contact filter: without / only / clear");

  // 5) date range + bad inputs
  const from = w.document.getElementById("from"), to = w.document.getElementById("to");
  from.value = "2026-10-01"; to.value = "2026-09-01";
  fire(w, from, "input");
  assert.strictEqual(w.document.getElementById("flterr").hidden, false, "reversed range shows an error");
  to.value = "2026-10-31"; fire(w, to, "input");
  assert.strictEqual(w.document.getElementById("flterr").hidden, true);
  assert.ok(panels(w).length >= 5);
  const tz = w.document.getElementById("tz");
  tz.value = "Not/AZone"; fire(w, tz, "input");
  assert.strictEqual(w.document.getElementById("flterr").hidden, false, "bad time zone shows an error");
  tz.value = "Asia/Jerusalem"; fire(w, tz, "input");
  assert.strictEqual(w.document.getElementById("flterr").hidden, true);
  from.value = ""; to.value = ""; fire(w, from, "input");
  ok("date range and time zone validation");

  // 6) copy button falls back to a textarea when the clipboard is unavailable
  w.document.getElementById("copybtn").click();
  await tick();
  const md = w.document.getElementById("mdout");
  assert.ok(!md.hidden && md.value.startsWith("# Phone call log report"), "markdown textarea shown");
  for (const must of ["## Calls by weekday", "## Response time to missed calls", "## Missed calls not called back"])
    assert.ok(md.value.includes(must), "markdown lacks " + must);
  ok("copy fallback shows the full markdown report");

  // 7) remember: checkbox without a file -> refused; with a file -> saved; reload -> restored; forget -> cleared
  dom = open(); w = dom.window;                       // fresh page, demo loaded, nothing saved
  const remember = w.document.getElementById("remember");
  remember.checked = true; fire(w, remember, "change");
  assert.strictEqual(remember.checked, false, "cannot remember the demo");
  assert.strictEqual(w.document.getElementById("loaderr").hidden, false);
  remember.checked = true;                             // tick first, then choose a file: it must be saved
  fileInput(w, [fakeFile("calls-real.xml", realText)]);
  await tick();
  const stored = w.localStorage.getItem("cdr-analyzer.saved.v1");
  assert.ok(stored && stored.length > 20000, "file saved");
  assert.strictEqual(w.document.getElementById("forget").hidden, false);
  ok("remember: refused for demo, saved after choosing a file");

  const dom2 = open({ "cdr-analyzer.saved.v1": stored }); const w2 = dom2.window;   // "reload"
  await tick();
  assert.strictEqual(w2.document.getElementById("remember").checked, true);
  assert.strictEqual(w2.document.getElementById("forget").hidden, false);
  assert.ok(!resultsText(w2).includes("דמו"), "restored real data, not the demo");
  assert.strictEqual(w2.document.querySelectorAll("#sources .chip").length, 1);
  ok("reload restores the saved file automatically");

  w2.document.getElementById("forget").click();
  await tick();
  assert.strictEqual(w2.localStorage.getItem("cdr-analyzer.saved.v1"), null);
  assert.strictEqual(w2.document.getElementById("remember").checked, false);
  assert.ok(w2.document.querySelector("#sources .chip").textContent.includes("דמו"), "back to demo");
  ok("forget clears storage and returns to the demo");

  const dom3 = open({ "cdr-analyzer.saved.v1": "this is not valid json" });
  assert.ok(dom3.window.document.querySelector("#sources .chip").textContent.includes("דמו"));
  assert.strictEqual(dom3.window.localStorage.getItem("cdr-analyzer.saved.v1"), null, "corrupt save is discarded");
  ok("corrupt saved data falls back to the demo");

  // 8) wrong files
  w = open().window;
  fileInput(w, [fakeFile("x.csv", "a,b\n1,2\n")]);
  await tick();
  assert.strictEqual(w.document.getElementById("loaderr").hidden, false);
  assert.ok(text(w, "#loaderr").includes("x.csv: זה לא יומן שיחות"));
  assert.ok(w.document.querySelector("#sources .chip").textContent.includes("דמו"), "page keeps the previous data");
  fileInput(w, [fakeFile("calls.xml", realText), fakeFile("notes.txt", "hello")]);
  await tick();
  assert.ok(text(w, "#loaderr").includes("notes.txt: זה לא יומן שיחות"), "the stray file is reported");
  const chips = [...w.document.querySelectorAll("#sources .chip")].map((c) => c.textContent);
  assert.deepStrictEqual(chips, ["calls.xml"], "the call log still loads, the stray file is left out");
  ok("a file that is not a call log is reported and left out, without breaking the page");

  // 9) Android "Share" into the installed app: sw.js left the file in a cache and opened ?shared=1
  const shareUrl = "https://example.test/call-log-analyzer/web/cdr_analyzer.html?shared=1";
  w = open(null, { url: shareUrl, shared: [{ name: "calls-shared.xml", text: realText }] }).window;
  await tick();
  assert.deepStrictEqual([...w.document.querySelectorAll("#sources .chip")].map((c) => c.textContent), ["calls-shared.xml"]);
  assert.strictEqual(w.document.getElementById("loaderr").hidden, true, "no error: " + text(w, "#loaderr"));
  assert.strictEqual(w.location.search, "", "?shared=1 is removed so a reload does not repeat it");
  assert.strictEqual(w.sharedLeft(), 0, "the shared copy is deleted once read");
  ok("a shared file opens straight in the page");

  // sharing a new backup while an archive is remembered: both are loaded and merged
  const rememberedItems = JSON.stringify([{ name: "calls-archive.txt", text: realText }]);
  w = open({ "cdr-analyzer.saved.v1": rememberedItems }, { url: shareUrl, shared: [{ name: "calls-new.xml", text: realText }] }).window;
  await tick();
  assert.deepStrictEqual([...w.document.querySelectorAll("#sources .chip")].map((c) => c.textContent), ["calls-archive.txt", "calls-new.xml"]);
  assert.ok(text(w, "#loadinfo").includes("נספרו פעם אחת"), "the overlap is merged and reported");
  ok("a shared backup is added to the remembered archive");

  // a share that brought nothing: the page says so and keeps working
  w = open(null, { url: shareUrl, shared: [] }).window;
  await tick();
  assert.ok(text(w, "#loaderr").includes("לא הגיע קובץ מהשיתוף"), "empty share explained: " + text(w, "#loaderr"));
  assert.ok(w.document.querySelector("#sources .chip").textContent.includes("דמו"), "demo still shown");
  ok("an empty share is explained, the page keeps working");

  console.log(errors.length ? "\nSCRIPT ERRORS:\n" + errors.join("\n") : "\nno script errors");
  console.log(`${n} UI checks passed`);
  process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error("FAILED:", e.message); if (errors.length) console.error(errors.join("\n")); process.exit(1); });
