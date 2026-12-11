import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const S = await loadModule("article/store.ts");

const chunk = (hash, extra = {}) => ({
	hash,
	vocab: [{ word: "alpha" }],
	difficult: [{ quote: "q", explain: "e" }],
	...extra,
});

test("storeFileName sanitizes path", () => {
	assert.equal(S.storeFileName("Notes/My Note.md"), "Notes_My_Note.json");
	assert.equal(S.storeFileName("a/b:c*d?.md"), "a_b_c_d_.json");
});

test("storePath puts file under .readlens by default", () => {
	assert.equal(S.storePath("Notes/X.md"), ".readlens/Notes_X.json");
	assert.equal(S.storePath("Notes/X.md", ".cache"), ".cache/Notes_X.json");
});

test("emptyStore has version and no chunks", () => {
	const s = S.emptyStore("A.md", "h1", "m1");
	assert.equal(s.version, S.STORE_VERSION);
	assert.equal(s.source, "A.md");
	assert.equal(s.contentHash, "h1");
	assert.equal(s.model, "m1");
	assert.deepEqual(s.chunks, []);
});

test("parseStore round-trips", () => {
	const s = S.emptyStore("A.md", "h", "m");
	s.chunks.push(chunk("c1"));
	const back = S.parseStore(S.serializeStore(s));
	assert.equal(back.source, "A.md");
	assert.equal(back.chunks.length, 1);
	assert.equal(back.chunks[0].hash, "c1");
});

test("parseStore rejects garbage and wrong version", () => {
	assert.equal(S.parseStore(null), null);
	assert.equal(S.parseStore(""), null);
	assert.equal(S.parseStore("{bad"), null);
	assert.equal(S.parseStore(JSON.stringify({ version: 999, source: "a", chunks: [] })), null);
	assert.equal(S.parseStore(JSON.stringify({ version: S.STORE_VERSION, chunks: [] })), null);
});

test("parseStore drops malformed chunks", () => {
	const raw = JSON.stringify({
		version: S.STORE_VERSION,
		source: "A.md",
		chunks: [chunk("ok"), { hash: "bad" }, null],
	});
	const s = S.parseStore(raw);
	assert.equal(s.chunks.length, 1);
	assert.equal(s.chunks[0].hash, "ok");
});

test("findChunk returns cached chunk and skips errored ones", () => {
	const s = S.emptyStore("A.md", "h");
	s.chunks.push(chunk("c1"), chunk("c2", { error: "boom" }));
	assert.equal(S.findChunk(s, "c1").hash, "c1");
	assert.equal(S.findChunk(s, "c2"), undefined, "errored chunk should not count as cached");
	assert.equal(S.findChunk(null, "c1"), undefined);
});

test("pendingHashes returns all when no store", () => {
	assert.deepEqual(S.pendingHashes(null, ["a", "b"]), ["a", "b"]);
});

test("pendingHashes returns only missing", () => {
	const s = S.emptyStore("A.md", "h");
	s.chunks.push(chunk("a"));
	assert.deepEqual(S.pendingHashes(s, ["a", "b", "c"]), ["b", "c"]);
});

test("pendingHashes returns all when model changed", () => {
	const s = S.emptyStore("A.md", "h", "old-model");
	s.chunks.push(chunk("a"));
	assert.deepEqual(S.pendingHashes(s, ["a", "b"], "new-model"), ["a", "b"]);
});

test("isComplete reflects pending", () => {
	const s = S.emptyStore("A.md", "h");
	s.chunks.push(chunk("a"));
	assert.equal(S.isComplete(s, ["a"]), true);
	assert.equal(S.isComplete(s, ["a", "b"]), false);
});

test("mergeChunks appends new results", () => {
	const s = S.emptyStore("A.md", "h");
	const merged = S.mergeChunks(s, [chunk("a"), chunk("b")], ["a", "b"]);
	assert.equal(merged.chunks.length, 2);
	assert.deepEqual(merged.chunks.map((c) => c.hash), ["a", "b"]);
});

test("mergeChunks replaces by hash", () => {
	const s = S.emptyStore("A.md", "h");
	s.chunks.push(chunk("a", { vocab: [{ word: "old" }] }));
	const merged = S.mergeChunks(s, [chunk("a", { vocab: [{ word: "new" }] })], ["a"]);
	assert.equal(merged.chunks.length, 1);
	assert.equal(merged.chunks[0].vocab[0].word, "new");
});

test("mergeChunks prunes stale chunks and keeps current order", () => {
	const s = S.emptyStore("A.md", "h");
	s.chunks.push(chunk("stale"), chunk("keep"));
	const merged = S.mergeChunks(s, [], ["keep", "fresh"]);
	// stale 被剪掉;keep 复用;fresh 尚无结果则不出现
	assert.deepEqual(merged.chunks.map((c) => c.hash), ["keep"]);
});

test("mergeChunks sets updatedAt", () => {
	const s = S.emptyStore("A.md", "h");
	const merged = S.mergeChunks(s, [chunk("a")], ["a"]);
	assert.ok(merged.updatedAt);
	assert.match(merged.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("summarize counts vocab, difficult, phrases, failed", () => {
	const chunks = [
		chunk("a", { phrases: [{ phrase: "take off", usage: "u" }] }),
		{ ...chunk("b"), vocab: [{ word: "x" }, { word: "y" }], difficult: [] },
		{ ...chunk("c"), error: "boom" },
	];
	const r = S.summarize(chunks);
	assert.equal(r.chunks, 3);
	// a:1词1难点, b:2词0难点, c:1词1难点
	assert.equal(r.vocab, 4);
	assert.equal(r.difficult, 2);
	assert.equal(r.failed, 1);
	// 只有 a 带词组;旧版侧车(没有 phrases 字段)按 0 计
	assert.equal(r.phrases, 1);
});

test("missingPhrases finds cached chunks from before the phrases feature", () => {
	const s = S.emptyStore("A.md", "h");
	s.chunks.push(chunk("old")); // 没有 phrases 字段
	s.chunks.push(chunk("new", { phrases: [] }));
	s.chunks.push(chunk("empty", { phrases: [{ phrase: "take off", usage: "u" }] }));
	assert.deepEqual(S.missingPhrases(s, ["old", "new", "empty"]), ["old"]);
});

test("missingPhrases ignores unknown and failed chunks (they are already pending)", () => {
	const s = S.emptyStore("A.md", "h");
	s.chunks.push(chunk("bad", { error: "boom" }));
	assert.deepEqual(S.missingPhrases(s, ["bad", "never-seen"]), []);
	assert.deepEqual(S.missingPhrases(null, ["a"]), []);
});

test("parseStore keeps old chunks without phrases (so they can be detected as stale)", () => {
	const s = S.emptyStore("A.md", "h");
	s.chunks.push(chunk("old"));
	const back = S.parseStore(S.serializeStore(s));
	assert.equal(back.chunks.length, 1);
	assert.equal(back.chunks[0].phrases, undefined);
});

test("mergeVocab keeps cached phrases", () => {
	const s = S.emptyStore("A.md", "h");
	s.chunks.push(chunk("a", { phrases: [{ phrase: "take off", usage: "u" }] }));
	const out = S.mergeVocab(s, [{ hash: "a", vocab: [{ word: "new" }] }], ["a"]);
	assert.deepEqual(out.chunks[0].phrases, [{ phrase: "take off", usage: "u" }]);
});

// ------------------------------------------------ 手动词 / 删除词

const storeWith = (extra = {}) => {
	const s = S.emptyStore("A.md", "h", "m");
	return { ...s, ...extra };
};

test("addManualWord adds and normalizes", () => {
	const r = S.addManualWord(storeWith(), "  Rigorous  ", "学术词");
	assert.equal(r.added, true);
	assert.deepEqual(r.store.manualVocab, [{ word: "rigorous", reason: "学术词" }]);
});

test("addManualWord refuses duplicates", () => {
	const s = S.addManualWord(storeWith(), "rigorous").store;
	const r = S.addManualWord(s, "RIGOROUS");
	assert.equal(r.added, false);
	assert.equal(r.store.manualVocab.length, 1);
});

test("addManualWord refuses empty", () => {
	assert.equal(S.addManualWord(storeWith(), "   ").added, false);
});

test("addManualWord un-removes a previously removed word", () => {
	let s = S.removeWord(storeWith(), "rigorous");
	assert.equal(S.isRemoved(s, "rigorous"), true);
	s = S.addManualWord(s, "rigorous").store;
	assert.equal(S.isRemoved(s, "rigorous"), false);
	assert.equal(s.manualVocab.length, 1);
});

test("removeWord hides from manual vocab and records removal", () => {
	let s = S.addManualWord(storeWith(), "rigorous").store;
	s = S.removeWord(s, "rigorous");
	assert.equal(s.manualVocab.length, 0);
	assert.deepEqual(s.removedWords, ["rigorous"]);
});

test("removeWord hides words coming from chunk results", () => {
	const s = storeWith({ chunks: [chunk("c1")] }); // chunk 默认含 alpha
	const out = S.removeWord(s, "alpha");
	assert.equal(S.isRemoved(out, "alpha"), true);
	assert.equal(S.visibleVocab(out).length, 0);
});

test("removeWord is idempotent and case-insensitive", () => {
	let s = S.removeWord(storeWith(), "Alpha");
	s = S.removeWord(s, "alpha");
	assert.equal(s.removedWords.length, 1);
});

test("isRemoved handles null store", () => {
	assert.equal(S.isRemoved(null, "x"), false);
});

test("visibleVocab puts manual words first and dedupes", () => {
	const s = storeWith({
		manualVocab: [{ word: "rigorous" }],
		chunks: [chunk("c1")], // alpha
	});
	const out = S.visibleVocab(s);
	assert.deepEqual(out.map((v) => v.word), ["rigorous", "alpha"]);
});

test("visibleVocab excludes removed words", () => {
	const s = storeWith({
		manualVocab: [{ word: "rigorous" }],
		removedWords: ["rigorous"],
		chunks: [chunk("c1")],
	});
	assert.deepEqual(S.visibleVocab(s).map((v) => v.word), ["alpha"]);
});

test("visibleVocab on null store is empty", () => {
	assert.deepEqual(S.visibleVocab(null), []);
});

test("parseStore sanitizes manualVocab and removedWords", () => {
	const raw = JSON.stringify({
		version: S.STORE_VERSION,
		source: "A.md",
		chunks: [],
		manualVocab: [{ word: "ok" }, { word: "" }, null, { nope: 1 }],
		removedWords: ["a", "", 3, null],
	});
	const s = S.parseStore(raw);
	assert.deepEqual(s.manualVocab, [{ word: "ok" }]);
	assert.deepEqual(s.removedWords, ["a"]);
});

test("parseStore defaults missing manualVocab/removedWords to empty arrays", () => {
	const s = S.parseStore(JSON.stringify({ version: S.STORE_VERSION, source: "A.md", chunks: [] }));
	assert.deepEqual(s.manualVocab, []);
	assert.deepEqual(s.removedWords, []);
});

test("mergeChunks preserves manualVocab and removedWords", () => {
	const s = storeWith({ manualVocab: [{ word: "x" }], removedWords: ["y"] });
	const out = S.mergeChunks(s, [chunk("c1")], ["c1"]);
	assert.deepEqual(out.manualVocab, [{ word: "x" }]);
	assert.deepEqual(out.removedWords, ["y"]);
});

// ------------------------------------------------ 删除难点句

test("removeQuote records the quote", () => {
	const s = S.removeQuote(S.emptyStore("A.md", "h"), "the economic impact seems behind");
	assert.equal(S.isQuoteRemoved(s, "the economic impact seems behind"), true);
});

test("isQuoteRemoved ignores whitespace and case differences", () => {
	const s = S.removeQuote(S.emptyStore("A.md", "h"), "The  Economic   Impact");
	assert.equal(S.isQuoteRemoved(s, "the economic impact"), true);
});

test("isQuoteRemoved handles null store and empty quote", () => {
	assert.equal(S.isQuoteRemoved(null, "x"), false);
	assert.equal(S.isQuoteRemoved(S.emptyStore("A.md", "h"), "  "), false);
});

test("removeQuote is idempotent", () => {
	let s = S.removeQuote(S.emptyStore("A.md", "h"), "same quote");
	s = S.removeQuote(s, "SAME QUOTE");
	assert.equal(s.removedQuotes.length, 1);
});

test("removeQuote does not affect words", () => {
	const s = S.removeQuote(S.emptyStore("A.md", "h"), "quote");
	assert.deepEqual(s.removedWords ?? [], []);
});

test("parseStore sanitizes removedQuotes", () => {
	const raw = JSON.stringify({
		version: S.STORE_VERSION,
		source: "A.md",
		chunks: [],
		removedQuotes: ["ok", "", 3, null],
	});
	assert.deepEqual(S.parseStore(raw).removedQuotes, ["ok"]);
});

test("parseStore defaults removedQuotes to empty array", () => {
	const s = S.parseStore(JSON.stringify({ version: S.STORE_VERSION, source: "A.md", chunks: [] }));
	assert.deepEqual(s.removedQuotes, []);
});

test("mergeChunks preserves removedQuotes", () => {
	const s = { ...S.emptyStore("A.md", "h"), removedQuotes: ["q"] };
	const out = S.mergeChunks(s, [chunk("c1")], ["c1"]);
	assert.deepEqual(out.removedQuotes, ["q"]);
});

// ------------------------------------------------ 手动句子分析

test("addManualQuote adds trimmed entry", () => {
	const r = S.addManualQuote(storeWith(), "  The slow takeoff feels normal. ", "  讲清 takeoff 的隐喻  ", " 缓慢起飞显得很正常 ");
	assert.equal(r.added, true);
	assert.deepEqual(r.store.manualQuotes, [
		{
			quote: "The slow takeoff feels normal.",
			explain: "讲清 takeoff 的隐喻",
			translation: "缓慢起飞显得很正常",
		},
	]);
});

test("addManualQuote omits empty translation", () => {
	const r = S.addManualQuote(storeWith(), "q", "e", "   ");
	assert.equal(r.added, true);
	assert.equal(r.store.manualQuotes[0].translation, undefined);
});

test("addManualQuote refuses empty quote or explain", () => {
	assert.equal(S.addManualQuote(storeWith(), "  ", "e").added, false);
	assert.equal(S.addManualQuote(storeWith(), "q", "  ").added, false);
});

test("addManualQuote refuses duplicates ignoring case and whitespace", () => {
	const s = S.addManualQuote(storeWith(), "The  slow takeoff", "a").store;
	const r = S.addManualQuote(s, "the slow   takeoff", "b");
	assert.equal(r.added, false);
	assert.equal(r.store.manualQuotes.length, 1);
	assert.equal(r.store.manualQuotes[0].explain, "a");
});

test("addManualQuote un-removes a previously removed quote", () => {
	let s = S.removeQuote(storeWith(), "same quote");
	assert.equal(S.isQuoteRemoved(s, "same quote"), true);
	s = S.addManualQuote(s, "Same Quote", "e").store;
	assert.equal(S.isQuoteRemoved(s, "same quote"), false);
	assert.equal(S.isManualQuote(s, "same quote"), true);
});

test("findManualQuote / isManualQuote handle null store and empty quote", () => {
	assert.equal(S.findManualQuote(null, "q"), undefined);
	assert.equal(S.isManualQuote(null, "q"), false);
	assert.equal(S.isManualQuote(storeWith(), "  "), false);
});

test("updateManualQuote overwrites existing entry", () => {
	const s = S.addManualQuote(storeWith(), "q", "old", "t1").store;
	const out = S.updateManualQuote(s, "Q", "new", "t2");
	assert.equal(out.manualQuotes.length, 1);
	assert.equal(out.manualQuotes[0].explain, "new");
	assert.equal(out.manualQuotes[0].translation, "t2");
});

test("updateManualQuote appends when missing", () => {
	const out = S.updateManualQuote(storeWith(), "q", "e");
	assert.equal(out.manualQuotes.length, 1);
});

test("updateManualQuote ignores empty input", () => {
	const s = S.addManualQuote(storeWith(), "q", "old").store;
	assert.equal(S.updateManualQuote(s, "q", "   ").manualQuotes[0].explain, "old");
});

test("removeManualQuote drops only that quote", () => {
	let s = S.addManualQuote(storeWith(), "one", "e1").store;
	s = S.addManualQuote(s, "two", "e2").store;
	const out = S.removeManualQuote(s, "ONE");
	assert.deepEqual(out.manualQuotes.map((q) => q.quote), ["two"]);
	assert.deepEqual(out.removedQuotes ?? [], []);
});

test("removeManualQuote is a no-op for unknown quote", () => {
	const s = S.addManualQuote(storeWith(), "one", "e1").store;
	assert.equal(S.removeManualQuote(s, "nope"), s);
});

test("parseStore sanitizes manualQuotes", () => {
	const raw = JSON.stringify({
		version: S.STORE_VERSION,
		source: "A.md",
		chunks: [],
		manualQuotes: [
			{ quote: "  ok  ", explain: "  e  ", translation: "  t  " },
			{ quote: "", explain: "e" },
			{ quote: "q", explain: "" },
			{ quote: "q2" },
			null,
			"nope",
		],
	});
	assert.deepEqual(S.parseStore(raw).manualQuotes, [
		{ quote: "ok", explain: "e", translation: "t" },
	]);
});

test("parseStore defaults manualQuotes to empty array", () => {
	const s = S.parseStore(JSON.stringify({ version: S.STORE_VERSION, source: "A.md", chunks: [] }));
	assert.deepEqual(s.manualQuotes, []);
});

test("mergeChunks preserves manualQuotes", () => {
	const s = S.addManualQuote(storeWith(), "q", "e").store;
	const out = S.mergeChunks(s, [chunk("c1")], ["c1"]);
	assert.equal(out.manualQuotes.length, 1);
});

// ------------------------------------------------ 只重选重点词

test("mergeVocab replaces vocab and keeps cached difficult sentences", () => {
	const s = storeWith({ chunks: [chunk("a", { difficult: [{ quote: "keep me", explain: "讲解" }] })] });
	const out = S.mergeVocab(s, [{ hash: "a", vocab: [{ word: "new", reason: "r" }] }], ["a"]);
	assert.deepEqual(out.chunks[0].vocab, [{ word: "new", reason: "r" }]);
	assert.deepEqual(out.chunks[0].difficult, [{ quote: "keep me", explain: "讲解" }]);
});

test("mergeVocab creates a chunk when none was cached", () => {
	const out = S.mergeVocab(storeWith(), [{ hash: "a", vocab: [{ word: "x" }] }], ["a"]);
	assert.equal(out.chunks.length, 1);
	assert.deepEqual(out.chunks[0].difficult, []);
	assert.deepEqual(out.chunks[0].vocab, [{ word: "x" }]);
});

test("mergeVocab clears a previous chunk error and keeps order / prunes stale", () => {
	const s = storeWith({ chunks: [chunk("stale"), chunk("a", { error: "boom" }), chunk("b")] });
	const out = S.mergeVocab(s, [{ hash: "a", vocab: [{ word: "x" }] }], ["a", "b"]);
	assert.deepEqual(out.chunks.map((c) => c.hash), ["a", "b"]);
	assert.equal(out.chunks[0].error, undefined);
	assert.deepEqual(out.chunks[1].vocab, [{ word: "alpha" }], "untouched chunk keeps its vocab");
});

test("mergeVocab preserves manual records", () => {
	const s = S.addManualWord(storeWith(), "rigorous").store;
	const out = S.mergeVocab(s, [{ hash: "a", vocab: [] }], ["a"]);
	assert.equal(out.manualVocab.length, 1);
});

test("quoteKey normalizes whitespace and case", () => {
	assert.equal(S.quoteKey("  The   Slow\tTakeoff "), "the slow takeoff");
});

// ------------------------------------------------------------------ 全文摘要

test("summary round-trips through parseStore and is fresh only for the same content", () => {
	const base = S.emptyStore("A.md", "h1", "m1");
	const withSum = S.setSummary(base, {
		gist: "一句话",
		points: ["a", "b"],
		tags: ["t"],
		contentHash: "h1",
		model: "m1",
	});
	const back = S.parseStore(S.serializeStore(withSum));
	assert.equal(back.summary.gist, "一句话");
	assert.deepEqual(back.summary.points, ["a", "b"]);
	assert.equal(S.isSummaryFresh(back, "h1"), true);
	assert.equal(S.isSummaryFresh(back, "h2"), false);
	assert.equal(S.isSummaryFresh(back, "h1", "m2"), false);
	assert.equal(S.isSummaryFresh(null, "h1"), false);
});

test("parseStore drops a malformed summary", () => {
	const raw = JSON.stringify({ ...S.emptyStore("A.md", "h1"), summary: { points: ["x"] } });
	assert.equal(S.parseStore(raw).summary, undefined);
});
