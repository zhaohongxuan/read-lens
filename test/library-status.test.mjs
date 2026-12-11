import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const S = await loadModule("library/status.ts");
const ST = await loadModule("article/store.ts");

const chunk = (hash, extra = {}) => ({
	hash,
	vocab: [{ word: "alpha" }],
	difficult: [{ quote: "q", explain: "e" }],
	...extra,
});

const store = (chunks) => ({
	version: ST.STORE_VERSION,
	source: "a.md",
	contentHash: "h",
	chunks,
});

test("statusFromStore: null -> unanalyzed", () => {
	const r = S.statusFromStore(null);
	assert.equal(r.status, "unanalyzed");
	assert.equal(r.chunks, 0);
});

test("statusFromStore: empty chunks -> unanalyzed", () => {
	assert.equal(S.statusFromStore(store([])).status, "unanalyzed");
});

test("statusFromStore: all good -> analyzed", () => {
	const r = S.statusFromStore(store([chunk("a"), chunk("b")]));
	assert.equal(r.status, "analyzed");
	assert.equal(r.chunks, 2);
	assert.equal(r.vocab, 2);
	assert.equal(r.difficult, 2);
	assert.equal(r.failed, 0);
});

test("statusFromStore: any error -> partial", () => {
	const r = S.statusFromStore(store([chunk("a"), chunk("b", { error: "boom" })]));
	assert.equal(r.status, "partial");
	assert.equal(r.failed, 1);
});

test("statusFromStore tolerates malformed store", () => {
	assert.equal(S.statusFromStore({}).status, "unanalyzed");
	assert.equal(S.statusFromStore({ chunks: "x" }).status, "unanalyzed");
});

test("statusLabel maps to Chinese", () => {
	assert.equal(S.statusLabel("analyzed"), "已分析");
	assert.equal(S.statusLabel("partial"), "部分分析");
	assert.equal(S.statusLabel("unanalyzed"), "未分析");
});

// ---------------------------------------------------------------- 已读 / 未读

const readItems = [
	{ path: "a.md", readAt: "2026-12-11T00:00:00.000Z" },
	{ path: "b.md" },
	{ path: "c.md", readAt: "2026-12-10T00:00:00.000Z" },
	{ path: "d.md" },
];

test("filterByRead keeps everything for all", () => {
	assert.deepEqual(S.filterByRead(readItems, "all").map((i) => i.path), ["a.md", "b.md", "c.md", "d.md"]);
});

test("filterByRead splits unread and read", () => {
	assert.deepEqual(S.filterByRead(readItems, "unread").map((i) => i.path), ["b.md", "d.md"]);
	assert.deepEqual(S.filterByRead(readItems, "read").map((i) => i.path), ["a.md", "c.md"]);
});

test("countByRead counts each state", () => {
	assert.deepEqual(S.countByRead(readItems), { all: 4, unread: 2, read: 2 });
	assert.deepEqual(S.countByRead([]), { all: 0, unread: 0, read: 0 });
});

test("groupByRead keeps input order inside each group", () => {
	const g = S.groupByRead(readItems);
	assert.deepEqual(g.unread.map((i) => i.path), ["b.md", "d.md"]);
	assert.deepEqual(g.read.map((i) => i.path), ["a.md", "c.md"]);
});

test("groupByRead handles an all-unread library", () => {
	const g = S.groupByRead([{ path: "a.md" }]);
	assert.deepEqual(g.unread.map((i) => i.path), ["a.md"]);
	assert.deepEqual(g.read, []);
});
