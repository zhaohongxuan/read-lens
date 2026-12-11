import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const L = await loadModule("library/index.ts");

const item = (path, extra = {}) => ({ path, addedAt: "2026-12-06T00:00:00.000Z", ...extra });

test("emptyLibrary has version and no items", () => {
	const lib = L.emptyLibrary();
	assert.equal(lib.version, L.LIBRARY_VERSION);
	assert.deepEqual(lib.items, []);
});

test("LIBRARY_PATH is under .readlens", () => {
	assert.equal(L.LIBRARY_PATH, ".readlens/library.json");
});

test("parseLibrary round-trips", () => {
	let lib = L.emptyLibrary();
	lib = L.addItem(lib, { path: "a.md", title: "A" }).lib;
	const back = L.parseLibrary(L.serializeLibrary(lib));
	assert.equal(back.items.length, 1);
	assert.equal(back.items[0].path, "a.md");
	assert.equal(back.items[0].title, "A");
});

test("parseLibrary tolerates garbage and wrong version", () => {
	assert.deepEqual(L.parseLibrary(null).items, []);
	assert.deepEqual(L.parseLibrary("").items, []);
	assert.deepEqual(L.parseLibrary("{bad").items, []);
	assert.deepEqual(L.parseLibrary(JSON.stringify({ version: 999, items: [] })).items, []);
	assert.deepEqual(L.parseLibrary(JSON.stringify({ version: 1, items: "x" })).items, []);
});

test("parseLibrary drops malformed items and de-dupes", () => {
	const raw = JSON.stringify({
		version: 1,
		items: [item("a.md"), { path: "" }, null, { nope: 1 }, item("a.md")],
	});
	const lib = L.parseLibrary(raw);
	assert.equal(lib.items.length, 1);
	assert.equal(lib.items[0].path, "a.md");
});

test("addItem appends with addedAt", () => {
	const r = L.addItem(L.emptyLibrary(), { path: "a.md" }, "2026-01-01T00:00:00.000Z");
	assert.equal(r.added, true);
	assert.equal(r.lib.items[0].addedAt, "2026-01-01T00:00:00.000Z");
});

test("addItem refuses duplicates and keeps original", () => {
	const first = L.addItem(L.emptyLibrary(), { path: "a.md", title: "Original" }, "t1").lib;
	const second = L.addItem(first, { path: "a.md", title: "New" }, "t2");
	assert.equal(second.added, false);
	assert.equal(second.lib.items.length, 1);
	assert.equal(second.lib.items[0].title, "Original");
});

test("addItem refuses empty path", () => {
	const r = L.addItem(L.emptyLibrary(), { path: "  " });
	assert.equal(r.added, false);
	assert.equal(r.lib.items.length, 0);
});

test("removeItem removes only that path", () => {
	let lib = L.addItem(L.emptyLibrary(), { path: "a.md" }).lib;
	lib = L.addItem(lib, { path: "b.md" }).lib;
	const out = L.removeItem(lib, "a.md");
	assert.equal(out.items.length, 1);
	assert.equal(out.items[0].path, "b.md");
});

test("removeItem on missing path is a no-op", () => {
	const lib = L.addItem(L.emptyLibrary(), { path: "a.md" }).lib;
	assert.equal(L.removeItem(lib, "zzz.md").items.length, 1);
});

test("updateItem patches fields", () => {
	const lib = L.addItem(L.emptyLibrary(), { path: "a.md", title: "Old" }).lib;
	const out = L.updateItem(lib, "a.md", { title: "New", cover: "c.png" });
	assert.equal(out.items[0].title, "New");
	assert.equal(out.items[0].cover, "c.png");
	assert.equal(out.items[0].path, "a.md");
});

test("updateItem on missing path returns unchanged", () => {
	const lib = L.addItem(L.emptyLibrary(), { path: "a.md" }).lib;
	assert.equal(L.updateItem(lib, "zzz.md", { title: "X" }).items[0].title, undefined);
});

test("hasItem / findItem", () => {
	const lib = L.addItem(L.emptyLibrary(), { path: "a.md", title: "A" }).lib;
	assert.equal(L.hasItem(lib, "a.md"), true);
	assert.equal(L.hasItem(lib, "b.md"), false);
	assert.equal(L.findItem(lib, "a.md").title, "A");
	assert.equal(L.findItem(lib, "b.md"), undefined);
});

test("sortItems by added desc (default)", () => {
	const items = [
		item("old.md", { addedAt: "2026-01-01T00:00:00.000Z" }),
		item("new.md", { addedAt: "2026-12-01T00:00:00.000Z" }),
		item("mid.md", { addedAt: "2026-06-01T00:00:00.000Z" }),
	];
	assert.deepEqual(L.sortItems(items).map((i) => i.path), ["new.md", "mid.md", "old.md"]);
});

test("sortItems by words desc", () => {
	const items = [item("a.md", { words: 100 }), item("b.md", { words: 900 }), item("c.md", {})];
	assert.deepEqual(L.sortItems(items, "words").map((i) => i.path), ["b.md", "a.md", "c.md"]);
});

test("sortItems by title asc", () => {
	const items = [item("c.md", { title: "Charlie" }), item("a.md", { title: "Alpha" })];
	assert.deepEqual(L.sortItems(items, "title").map((i) => i.path), ["a.md", "c.md"]);
});

test("sortItems by title falls back to filename", () => {
	const items = [item("z.md"), item("a.md", { title: "AAA" })];
	const out = L.sortItems(items, "title");
	assert.equal(out[0].path, "a.md");
});

test("sortItems does not mutate input", () => {
	const items = [item("a.md", { addedAt: "2026-01-01" }), item("b.md", { addedAt: "2026-12-01" })];
	const before = items.map((i) => i.path);
	L.sortItems(items);
	assert.deepEqual(items.map((i) => i.path), before);
});

test("staleItems finds missing notes", () => {
	const lib = { version: 1, items: [item("a.md"), item("gone.md")] };
	const stale = L.staleItems(lib, (p) => p === "a.md");
	assert.equal(stale.length, 1);
	assert.equal(stale[0].path, "gone.md");
});

test("pruneStale removes missing notes", () => {
	const lib = { version: 1, items: [item("a.md"), item("gone.md")] };
	const out = L.pruneStale(lib, (p) => p === "a.md");
	assert.equal(out.items.length, 1);
	assert.equal(out.items[0].path, "a.md");
});

test("neighbors returns prev/next by order", () => {
	const items = [item("a.md"), item("b.md"), item("c.md")];
	const r = L.neighbors(items, "b.md");
	assert.equal(r.index, 1);
	assert.equal(r.prev.path, "a.md");
	assert.equal(r.next.path, "c.md");
});

test("neighbors at boundaries", () => {
	const items = [item("a.md"), item("b.md")];
	const first = L.neighbors(items, "a.md");
	assert.equal(first.prev, undefined);
	assert.equal(first.next.path, "b.md");
	const last = L.neighbors(items, "b.md");
	assert.equal(last.prev.path, "a.md");
	assert.equal(last.next, undefined);
});

test("neighbors on missing path", () => {
	const r = L.neighbors([item("a.md")], "zzz.md");
	assert.equal(r.index, -1);
	assert.equal(r.prev, undefined);
	assert.equal(r.next, undefined);
});

test("neighbors respects sort order passed in", () => {
	const items = L.sortItems(
		[item("a.md", { addedAt: "2026-01-01" }), item("b.md", { addedAt: "2026-12-01" })],
		"added"
	);
	// 加入时间倒序 -> b 在前
	const r = L.neighbors(items, "b.md");
	assert.equal(r.index, 0);
	assert.equal(r.next.path, "a.md");
});

test("formatAddedAt formats ISO to local YYYY-MM-DD", () => {
	const d = new Date(2026, 11, 6, 10, 30); // 2026-12-06 本地时间
	assert.equal(L.formatAddedAt(d.toISOString()), "2026-12-06");
});

test("formatAddedAt pads month and day", () => {
	const d = new Date(2026, 0, 5, 9, 0); // 2026-01-05
	assert.equal(L.formatAddedAt(d.toISOString()), "2026-01-05");
});

test("formatAddedAt returns empty for missing/invalid", () => {
	assert.equal(L.formatAddedAt(undefined), "");
	assert.equal(L.formatAddedAt(null), "");
	assert.equal(L.formatAddedAt(""), "");
	assert.equal(L.formatAddedAt("not a date"), "");
});

test("sortByCreated orders notes newest first, ties by path", () => {
	const files = [
		{ path: "b.md", stat: { ctime: 100 } },
		{ path: "a.md", stat: { ctime: 300 } },
		{ path: "c.md", stat: { ctime: 100 } },
	];
	assert.deepEqual(L.sortByCreated(files).map((f) => f.path), ["a.md", "b.md", "c.md"]);
	// 不改原数组
	assert.equal(files[0].path, "b.md");
});

// ---------------------------------------------------------------- 已读 / 未读

test("isRead: no readAt or invalid readAt -> unread", () => {
	assert.equal(L.isRead({}), false);
	assert.equal(L.isRead({ readAt: "" }), false);
	assert.equal(L.isRead({ readAt: "not a date" }), false);
	assert.equal(L.isRead({ readAt: "2026-12-11T00:00:00.000Z" }), true);
});

test("setRead marks read with a timestamp and keeps other fields", () => {
	const lib = L.addItem(L.emptyLibrary(), { path: "a.md", title: "A" }).lib;
	const out = L.setRead(lib, "a.md", true, "2026-12-11T10:00:00.000Z");
	assert.equal(out.items[0].readAt, "2026-12-11T10:00:00.000Z");
	assert.equal(out.items[0].title, "A");
	assert.equal(out.items[0].path, "a.md");
	assert.equal(lib.items[0].readAt, undefined, "input library must not be mutated");
});

test("setRead true keeps the original read time", () => {
	let lib = L.addItem(L.emptyLibrary(), { path: "a.md" }).lib;
	lib = L.setRead(lib, "a.md", true, "2026-12-11T10:00:00.000Z");
	const again = L.setRead(lib, "a.md", true, "2026-12-12T10:00:00.000Z");
	assert.equal(again.items[0].readAt, "2026-12-11T10:00:00.000Z");
});

test("setRead false clears readAt and survives serialization", () => {
	let lib = L.addItem(L.emptyLibrary(), { path: "a.md" }).lib;
	lib = L.setRead(lib, "a.md", true, "2026-12-11T10:00:00.000Z");
	lib = L.setRead(lib, "a.md", false);
	assert.equal(L.isRead(lib.items[0]), false);
	assert.ok(!L.serializeLibrary(lib).includes("readAt"));
});

test("setRead on a missing path returns the same library", () => {
	const lib = L.addItem(L.emptyLibrary(), { path: "a.md" }).lib;
	assert.equal(L.setRead(lib, "zzz.md", true), lib);
});

test("readAt survives parseLibrary round-trip; old items stay unread", () => {
	let lib = L.addItem(L.emptyLibrary(), { path: "a.md" }).lib;
	lib = L.addItem(lib, { path: "b.md" }).lib;
	lib = L.setRead(lib, "a.md", true, "2026-12-11T10:00:00.000Z");
	const back = L.parseLibrary(L.serializeLibrary(lib));
	assert.equal(back.items[0].readAt, "2026-12-11T10:00:00.000Z");
	assert.equal(back.items[1].readAt, undefined);
});
