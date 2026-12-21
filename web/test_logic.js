// Checks the pure logic of cdr_analyzer.html (between the LOGIC START/END markers) without a browser.
// Run:  node web/test_logic.js
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const html = fs.readFileSync(path.join(__dirname, "cdr_analyzer.html"), "utf8");
const script = html.split("<script>")[1].split("</script>")[0];
new Function(script); // the whole page script (UI included) must at least parse

const logic = html.split("// ===== LOGIC START")[1].split("// ===== LOGIC END =====")[0].replace(/^[^\n]*\n/, "");
const L = new Function(logic + "\nreturn { analyze, filterDays, normPhone, xmlDecode, isPhoneLog, parseCallTags, ingestPhone, demoPhoneXML, toMarkdown, fmtDur, ME, dowOf, weekStart, byWeekday, byWeek, filterParty, pendingMissed, filterPending, fmtWhen, PRIVATE_LABEL, missedStreaks, filterStreaks, responseStats, fmtSpan, fmtSpanEn, parseSaved, dedupeEntries, coveredPeriod, toCallsXML, archiveName, isPhoneLog };")();

const tz = "Etc/GMT-2"; // UTC+2
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log("ok  -", name); };
test("top contacts: me is never ranked, a tie goes to the smaller number", () => {
  const calls = [
    { hour: 9, src: L.ME, dst: "0541111111", seconds: 100 },
    { hour: 9, src: "0521111111", dst: L.ME, seconds: 100 },
  ];
  assert.deepStrictEqual(L.analyze(calls, (n) => n !== L.ME).top.map((t) => t.ext), ["0521111111", "0541111111"]);
});
test("date filter includes the whole last day", () => {
  const calls = [{ day: "2026-11-02" }, { day: "2026-11-03" }, { day: "2026-11-04" }];
  assert.strictEqual(L.filterDays(calls, "2026-11-03", "2026-11-03").length, 1);
  assert.strictEqual(L.filterDays(calls, "", "").length, 3);
});

// ---- phone call log ----
test("phone numbers normalize: +972 / 00972 / dashes merge, private -> label", () => {
  assert.strictEqual(L.normPhone("+972-54-123-4567"), "0541234567");
  assert.strictEqual(L.normPhone("054-1234567"), "0541234567");
  assert.strictEqual(L.normPhone("00972541234567"), "0541234567");
  assert.strictEqual(L.normPhone("-1"), "חסוי");
  assert.strictEqual(L.normPhone(""), "חסוי");
  assert.strictEqual(L.normPhone("+1 202 555 0100"), "+12025550100");
});
test("xml entities", () => {
  assert.strictEqual(L.xmlDecode("A &amp; B &quot;x&quot; &#1488; &#x5d1;"), 'A & B "x" א ב');
});
test("format detection", () => {
  assert.ok(L.isPhoneLog(L.demoPhoneXML()));
  assert.ok(!L.isPhoneLog("dateTimeOrigination,duration\n1,2"));
});
test("hand-written log: types, names, private number, bad date, voicemail", () => {
  const xml = '<calls count="6">\n' +
    '<call number="+972501112222" duration="60" date="1793878500000" type="1" contact_name="דנה &amp; רן" />\n' +
    '<call number="0501112222" duration="30" date="1793878600000" type="2" contact_name="(Unknown)" />\n' +
    '<call number="0509998888" duration="0" date="1793878700000" type="3" />\n' +
    '<call number="-1" duration="10" date="1793878800000" type="1" />\n' +
    '<call number="0501" duration="5" date="abc" type="1" />\n' +
    '<call number="0502" duration="5" date="1793878900000" type="4" />\n</calls>';
  const r = L.ingestPhone(L.parseCallTags(xml), tz);
  assert.strictEqual(r.calls.length, 3);
  assert.strictEqual(r.unanswered.length, 1);
  assert.deepStrictEqual([...r.skipped], [["invalid date", 1]]);
  assert.deepStrictEqual([...r.names], [["0501112222", "דנה & רן"]]);
  assert.deepStrictEqual(r.calls.map((c) => c.dir), ["in", "out", "in"]);
  assert.match(r.examples[0], /^6: invalid date/);
});
test("phone demo: every entry is accounted for and spellings of one number merge", () => {
  const entries = L.parseCallTags(L.demoPhoneXML());
  const r = L.ingestPhone(entries, tz);
  const skipped = [...r.skipped.values()].reduce((x, y) => x + y, 0);
  assert.strictEqual(r.calls.length + r.unanswered.length + skipped, entries.length);
  const top = L.analyze(r.calls, (n) => n !== L.ME).top;
  assert.strictEqual(top.filter((e) => e.ext === "0541234567").length, 1);
  assert.strictEqual(r.names.get(top[0].ext), "אמא");
});
test("markdown report for phone mode", () => {
  const r = L.ingestPhone(L.parseCallTags(L.demoPhoneXML()), tz);
  const a = L.analyze(r.calls, (n) => n !== L.ME);
  const md = L.toMarkdown({ source: "x", a, load: r, shown: r.calls.length, range: "", tz, mode: "phone", names: r.names, unanswered: r.unanswered.length });
  assert.ok(md.startsWith("# Phone call log report") && md.includes("| 1 | אמא (0541234567) |"));
});
// ---- weekday / week ----
test("weekday and week start (Sunday-based)", () => {
  assert.strictEqual(L.dowOf("2026-11-01"), 0); // Sunday
  assert.strictEqual(L.dowOf("2026-11-02"), 1); // Monday
  assert.strictEqual(L.dowOf("2026-11-07"), 6); // Saturday
  assert.strictEqual(L.weekStart("2026-11-01"), "2026-11-01");
  assert.strictEqual(L.weekStart("2026-11-07"), "2026-11-01");
  assert.strictEqual(L.weekStart("2026-11-08"), "2026-11-08");
  assert.strictEqual(L.weekStart("2026-01-01"), "2025-12-28"); // across a year boundary
});
test("byWeekday: average divides by every such weekday in range, including empty ones", () => {
  // Mon 2 Nov and Mon 9 Nov covered; calls only on the first Monday -> 2 Mondays, avg 1.5
  const calls = [
    { day: "2026-11-02", seconds: 10 }, { day: "2026-11-02", seconds: 20 }, { day: "2026-11-02", seconds: 30 },
    { day: "2026-11-09", seconds: 0 + 1 },
  ];
  const w = L.byWeekday(calls);
  assert.strictEqual(w.occ[1], 2);
  assert.strictEqual(w.calls[1], 4);
  assert.strictEqual(w.avg[1], 2);
  assert.strictEqual(w.seconds[1], 61);
  assert.strictEqual(L.byWeekday([]).calls.length, 7);
});
test("byWeek keeps empty weeks between the first and the last", () => {
  const wk = L.byWeek([{ day: "2026-11-02", seconds: 5 }, { day: "2026-11-03", seconds: 5 }, { day: "2026-11-17", seconds: 7 }]);
  assert.deepStrictEqual(wk.map((w) => [w.week, w.calls]), [["2026-11-01", 2], ["2026-11-08", 0], ["2026-11-15", 1]]);
  assert.deepStrictEqual(L.byWeek([]), []);
});
test("markdown includes weekday and weeks sections", () => {
  const r = L.ingestPhone(L.parseCallTags(L.demoPhoneXML()), tz);
  const a = L.analyze(r.calls, (n) => n !== L.ME);
  const md = L.toMarkdown({ source: "x", a, load: r, shown: r.calls.length, range: "", tz, mode: "phone", names: r.names, unanswered: 0, wd: L.byWeekday(r.calls), wk: L.byWeek(r.calls) });
  assert.ok(md.includes("## Calls by weekday") && md.includes("| Sun |") && md.includes("## Last "));
});
test("filterParty: only / without, both directions, extensions too", () => {
  const calls = [
    { src: "me", dst: "A", seconds: 1 }, { src: "A", dst: "me", seconds: 1 },
    { src: "me", dst: "B", seconds: 1 }, { src: "1001", dst: "1002", seconds: 1 },
  ];
  assert.strictEqual(L.filterParty(calls, "A", "only").length, 2);
  assert.strictEqual(L.filterParty(calls, "A", "without").length, 2);
  assert.strictEqual(L.filterParty(calls, "1002", "only").length, 1);
  assert.strictEqual(L.filterParty(calls, "A", "only").length + L.filterParty(calls, "A", "without").length, calls.length);
});
test("removing the top contact removes every call with it and the contact from the ranking (demo log)", () => {
  const r = L.ingestPhone(L.parseCallTags(L.demoPhoneXML()), tz);
  const party = (c) => (c.src === L.ME ? c.dst : c.src);
  const top = L.analyze(r.calls, (n) => n !== L.ME).top[0].ext;
  const without = L.filterParty(r.calls, top, "without");
  assert.ok(without.length < r.calls.length && without.every((c) => party(c) !== top));
  assert.ok(L.analyze(without, (n) => n !== L.ME).top.every((e) => e.ext !== top));
});
// ---- missed calls not called back ----
const miss = (party, ms, type = 3, dir = "in") => ({ party, ms, type, dir });
const ans = (party, ms, dir = "out") => ({ party, ms, dir });
test("pendingMissed: later outgoing attempt or answered call resolves, earlier one does not", () => {
  const r = L.pendingMissed(
    [ans("C", 2, "in"), ans("D", 0, "out")],
    [miss("A", 1), miss("B", 1), miss("B", 2, 1, "out"), miss("C", 1), miss("C", 3), miss("D", 1)],
  );
  const by = Object.fromEntries(r.list.map((x) => [x.party, x.count]));
  assert.deepStrictEqual(by, { A: 1, C: 1, D: 1 }); // B called back; C: only the miss after the answered call; D: its call-out came BEFORE
  assert.deepStrictEqual(r.list.map((x) => x.party), ["C", "A", "D"]); // most recent first; A and D tie, insertion order kept
});
test("pendingMissed: rejected/blocked ignored, private only counted, sorted by most recent", () => {
  const r = L.pendingMissed([], [
    miss("A", 10), miss("B", 30), miss("A", 20), miss("X", 5, 5), miss("Y", 6, 6), miss(L.PRIVATE_LABEL, 7), miss(L.PRIVATE_LABEL, 8),
  ]);
  assert.deepStrictEqual(r.list.map((x) => [x.party, x.count, x.firstMs, x.lastMs]), [["B", 1, 30, 30], ["A", 2, 10, 20]]);
  assert.strictEqual(r.privateCount, 2);
});
test("pendingMissed: outgoing no-answer counts as contact; same-ms is not later", () => {
  assert.strictEqual(L.pendingMissed([], [miss("A", 1), miss("A", 2, 1, "out")]).list.length, 0);
  assert.strictEqual(L.pendingMissed([ans("A", 5)], [miss("A", 5)]).list.length, 1);
});
test("filterPending: range uses the last missed day, contact filter only/without", () => {
  const ms = (d) => Date.UTC(2026, 10, d, 10, 0, 0);
  const list = [{ party: "A", count: 1, firstMs: ms(2), lastMs: ms(2) }, { party: "B", count: 1, firstMs: ms(5), lastMs: ms(5) }];
  assert.deepStrictEqual(L.filterPending(list, tz, "2026-11-03", "", "", "").map((r) => r.party), ["B"]);
  assert.deepStrictEqual(L.filterPending(list, tz, "", "2026-11-02", "", "").map((r) => r.party), ["A"]);
  assert.deepStrictEqual(L.filterPending(list, tz, "", "", "A", "without").map((r) => r.party), ["B"]);
  assert.deepStrictEqual(L.filterPending(list, tz, "", "", "A", "only").map((r) => r.party), ["A"]);
});
test("fmtWhen formats in the analysis zone; phone calls carry ms and party", () => {
  assert.strictEqual(L.fmtWhen(Date.UTC(2026, 10, 2, 8, 5), tz), "2026-11-02 10:05");
  const r = L.ingestPhone(L.parseCallTags(L.demoPhoneXML()), tz);
  assert.ok([...r.calls, ...r.unanswered].every((c) => c.ms > 0 && c.party));
  const p = L.pendingMissed(r.calls, r.unanswered);
  assert.ok(p.list.every((x) => x.count >= 1 && x.lastMs >= x.firstMs));
});
// ---- response time ----
const MIN = 60000;
test("missedStreaks: callback / reached / pending, streak measured from the first miss", () => {
  const s = L.missedStreaks(
    [ans("C", 50 * MIN, "in")],                                   // C reached me, I answered
    [miss("A", 0), miss("A", 10 * MIN), miss("A", 30 * MIN, 1, "out"), // A: two misses then my call-out at 30 min
     miss("B", 5 * MIN),                                          // B: still open
     miss("C", 20 * MIN),
     miss(L.PRIVATE_LABEL, 1)],                                   // private: ignored
  );
  const by = Object.fromEntries(s.map((x) => [x.party, x]));
  assert.strictEqual(s.length, 3);
  assert.deepStrictEqual([by.A.kind, by.A.endMs - by.A.startMs], ["callback", 30 * MIN]);
  assert.strictEqual(by.B.kind, "pending");
  assert.deepStrictEqual([by.C.kind, by.C.endMs - by.C.startMs], ["reached", 30 * MIN]);
});
test("missedStreaks: a contact BEFORE the miss does not resolve it, a new streak starts after a resolved one", () => {
  const s = L.missedStreaks([ans("A", 1 * MIN)], [miss("A", 5 * MIN), miss("A", 10 * MIN, 1, "out"), miss("A", 20 * MIN)]);
  assert.deepStrictEqual(s.map((x) => x.kind), ["callback", "pending"]);
  assert.strictEqual(L.missedStreaks([ans("A", 5 * MIN)], [miss("A", 5 * MIN)])[0].kind, "pending"); // same instant
});
test("responseStats: median (even and odd), within-hour/day shares, counts", () => {
  const mk = (min) => ({ party: "x", startMs: 0, endMs: min * MIN, kind: "callback" });
  const r = L.responseStats([mk(10), mk(30), mk(90), mk(2000), { party: "y", startMs: 0, endMs: 1, kind: "reached" }, { party: "z", startMs: 0, endMs: null, kind: "pending" }]);
  assert.deepStrictEqual([r.total, r.callbacks, r.reached, r.pending], [6, 4, 1, 1]);
  assert.strictEqual(r.medianMs, 60 * MIN); // (30 + 90) / 2
  assert.strictEqual(r.within1h, 0.5);
  assert.strictEqual(r.within24h, 0.75);
  assert.strictEqual(L.responseStats([mk(7)]).medianMs, 7 * MIN);
  assert.strictEqual(L.responseStats([]).medianMs, null);
});
test("streak model agrees with pendingMissed on the demo log and on the hand-made case", () => {
  const r = L.ingestPhone(L.parseCallTags(L.demoPhoneXML()), tz);
  const streaks = L.missedStreaks(r.calls, r.unanswered);
  assert.strictEqual(streaks.filter((s) => s.kind === "pending").length, L.pendingMissed(r.calls, r.unanswered).list.length);
  const answered = [ans("C", 2, "in"), ans("D", 0, "out")];
  const un = [miss("A", 1), miss("B", 1), miss("B", 2, 1, "out"), miss("C", 1), miss("C", 3), miss("D", 1)];
  assert.strictEqual(L.missedStreaks(answered, un).filter((s) => s.kind === "pending").length, L.pendingMissed(answered, un).list.length);
});
test("filterStreaks and span formatting", () => {
  const ms = (d) => Date.UTC(2026, 10, d, 10, 0, 0);
  const list = [{ party: "A", startMs: ms(2), endMs: null, kind: "pending" }, { party: "B", startMs: ms(5), endMs: null, kind: "pending" }];
  assert.deepStrictEqual(L.filterStreaks(list, tz, "2026-11-03", "", "", "").map((s) => s.party), ["B"]);
  assert.deepStrictEqual(L.filterStreaks(list, tz, "", "", "B", "without").map((s) => s.party), ["A"]);
  assert.deepStrictEqual([L.fmtSpan(30 * 1000), L.fmtSpan(14 * MIN), L.fmtSpan(150 * MIN), L.fmtSpan(30 * 60 * MIN), L.fmtSpan(72 * 60 * MIN)],
    ["פחות מדקה", "14 דק׳", "2.5 שעות", "30 שעות", "3 ימים"]);
  assert.deepStrictEqual([L.fmtSpanEn(14 * MIN), L.fmtSpanEn(300 * MIN), L.fmtSpanEn(4000 * MIN)], ["14 min", "5.0 h", "2.8 days"]);
});
test("parseSaved accepts exactly the saved shape and nothing else", () => {
  const good = JSON.stringify([{ name: "a.xml", text: "<calls/>" }, { name: "b.csv", text: "x" }]);
  assert.deepStrictEqual(L.parseSaved(good), [{ name: "a.xml", text: "<calls/>" }, { name: "b.csv", text: "x" }]);
  for (const bad of [null, "", "not json", "{}", "[]", '[{"name":1,"text":"x"}]', '[{"name":"a"}]', '[null]', '"str"'])
    assert.strictEqual(L.parseSaved(bad), null, String(bad));
});
test("a saved real-shaped file round-trips through storage format and still parses", () => {
  const xml = L.demoPhoneXML();
  const items = L.parseSaved(JSON.stringify([{ name: "calls-x.xml", text: xml }]));
  assert.strictEqual(items[0].text, xml);
  assert.ok(L.isPhoneLog(items[0].text) && L.parseCallTags(items[0].text).length === 420);
});
// ---- several overlapping backups ----
test("dedupeEntries: the same backup twice counts once; number spelling does not matter", () => {
  const entries = L.parseCallTags(L.demoPhoneXML());
  const d = L.dedupeEntries([...entries, ...entries]);
  assert.strictEqual(d.duplicates, entries.length);
  assert.strictEqual(d.entries.length, entries.length);
  const same = '<call number="+972541234567" duration="60" date="1793878500000" type="1" />';
  const other = '<call number="054-1234567" duration="60" date="1793878500000" type="1" />';
  assert.strictEqual(L.dedupeEntries(L.parseCallTags(same + other)).duplicates, 1);
});
test("dedupeEntries keeps genuinely different calls (date, duration or type differs)", () => {
  const xml = ['<call number="0501" duration="60" date="1000" type="1" />', '<call number="0501" duration="61" date="1000" type="1" />',
    '<call number="0501" duration="60" date="1001" type="1" />', '<call number="0501" duration="60" date="1000" type="2" />'].join("");
  assert.strictEqual(L.dedupeEntries(L.parseCallTags(xml)).duplicates, 0);
});
test("overlapping backups: merged result equals the union", () => {
  const all = L.parseCallTags(L.demoPhoneXML());
  const older = all.slice(0, 300), newer = all.slice(200);      // 100 entries overlap
  const d = L.dedupeEntries([...older, ...newer]);
  assert.strictEqual(d.duplicates, 100);
  const merged = L.ingestPhone(d.entries, tz), whole = L.ingestPhone(all, tz);
  assert.strictEqual(merged.calls.length, whole.calls.length);
  assert.strictEqual(merged.unanswered.length, whole.unanswered.length);
});
test("coveredPeriod: first and last day in the zone, bad dates ignored", () => {
  const xml = '<call date="1793878500000" duration="1" type="1" number="1" /><call date="abc" duration="1" type="1" number="1" />' +
    '<call date="1791200000000" duration="1" type="1" number="1" />';
  const p = L.coveredPeriod(L.parseCallTags(xml), tz);
  assert.deepStrictEqual(p, { from: "2026-10-05", to: "2026-11-05" });
  assert.strictEqual(L.coveredPeriod([], tz), null);
});
test("toCallsXML: the archive reads back to exactly the same entries, odd characters included", () => {
  const odd = '<call number="+972501112233" duration="12" date="1793878500000" type="1" contact_name="דנה &amp; &quot;יוסי&quot; &lt;בית&gt;&#10;שורה" />';
  const entries = [...L.parseCallTags(L.demoPhoneXML()), ...L.parseCallTags(odd)];
  const xml = L.toCallsXML(entries);
  assert.ok(L.isPhoneLog(xml));
  const back = L.parseCallTags(xml);
  assert.strictEqual(back.length, entries.length);
  const key = (e) => JSON.stringify(e.attrs);
  assert.deepStrictEqual(back.map(key).sort(), entries.map(key).sort());
  assert.ok(Number(back[0].attrs.date) >= Number(back[back.length - 1].attrs.date), "newest first");
  const a = L.ingestPhone(entries, tz), b = L.ingestPhone(back, tz);
  assert.strictEqual(b.calls.length, a.calls.length);
  assert.strictEqual(b.unanswered.length, a.unanswered.length);
});
test("archive + newer backup gives the same merge as all backups", () => {
  const all = L.parseCallTags(L.demoPhoneXML());
  const b1 = all.slice(0, 200), b2 = all.slice(150, 300), b3 = all.slice(250);
  const archive = L.parseCallTags(L.toCallsXML(L.dedupeEntries([...b1, ...b2]).entries));
  const viaArchive = L.dedupeEntries([...archive, ...b3]).entries, direct = L.dedupeEntries([...b1, ...b2, ...b3]).entries;
  assert.strictEqual(viaArchive.length, direct.length);
  assert.strictEqual(L.ingestPhone(viaArchive, tz).calls.length, L.ingestPhone(direct, tz).calls.length);
});
test("archiveName: period in the name, .txt extension", () => {
  assert.strictEqual(L.archiveName({ from: "2026-03-10", to: "2026-12-07" }), "calls-archive-20260310-20261207.txt");
  assert.strictEqual(L.archiveName(null), "calls-archive.txt");
});
test("duration format", () => {
  assert.strictEqual(L.fmtDur(154), "2:34");
  assert.strictEqual(L.fmtDur(3725), "1:02:05");
});

console.log(`\n${passed} passed`);
