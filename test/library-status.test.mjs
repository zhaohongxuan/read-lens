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

const items = [{ path: "a.md" }, { path: "b.md" }, { path: "c.md" }];
const statuses = new Map([
	["a.md", "analyzed"],
	["b.md", "partial"],
	["c.md", "unanalyzed"],
]);

test("filterByStatus all returns everything", () => {
	assert.equal(S.filterByStatus(items, statuses, "all").length, 3);
});

test("filterByStatus filters each status", () => {
	assert.deepEqual(S.filterByStatus(items, statuses, "analyzed").map((i) => i.path), ["a.md"]);
	assert.deepEqual(S.filterByStatus(items, statuses, "partial").map((i) => i.path), ["b.md"]);
	assert.deepEqual(S.filterByStatus(items, statuses, "unanalyzed").map((i) => i.path), ["c.md"]);
});

test("filterByStatus defaults missing entries to unanalyzed", () => {
	const out = S.filterByStatus([{ path: "zzz.md" }], new Map(), "unanalyzed");
	assert.equal(out.length, 1);
});

test("countByStatus counts all buckets", () => {
	const c = S.countByStatus(items, statuses);
	assert.equal(c.all, 3);
	assert.equal(c.analyzed, 1);
	assert.equal(c.partial, 1);
	assert.equal(c.unanalyzed, 1);
});

test("countByStatus on empty library", () => {
	const c = S.countByStatus([], new Map());
	assert.deepEqual(c, { all: 0, unanalyzed: 0, partial: 0, analyzed: 0 });
});
