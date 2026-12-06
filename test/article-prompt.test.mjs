import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const P = await loadModule("article/prompt.ts");

test("buildArticleSystemPrompt includes limits and JSON schema", () => {
	const s = P.buildArticleSystemPrompt({ maxVocab: 8, maxDifficult: 4 });
	assert.ok(s.includes("最多 8 个"));
	assert.ok(s.includes("最多 4 处"));
	assert.ok(s.includes('"vocab"'));
	assert.ok(s.includes('"difficult"'));
	assert.ok(s.includes("逐字"));
});

test("buildArticleSystemPrompt uses defaults", () => {
	const s = P.buildArticleSystemPrompt();
	assert.ok(s.includes("最多 12 个"));
	assert.ok(s.includes("最多 6 处"));
});

test("extractJsonObject handles clean JSON", () => {
	assert.deepEqual(P.extractJsonObject('{"a":1}'), { a: 1 });
});

test("extractJsonObject strips leading/trailing prose", () => {
	const raw = '好的,分析如下:\n{"vocab":[],"difficult":[]}\n希望有帮助。';
	assert.deepEqual(P.extractJsonObject(raw), { vocab: [], difficult: [] });
});

test("extractJsonObject strips code fences", () => {
	const raw = '```json\n{"a":2}\n```';
	assert.deepEqual(P.extractJsonObject(raw), { a: 2 });
});

test("extractJsonObject handles braces inside strings", () => {
	const raw = '{"explain":"用 {花括号} 表示","x":1}';
	const obj = P.extractJsonObject(raw);
	assert.equal(obj.x, 1);
	assert.equal(obj.explain, "用 {花括号} 表示");
});

test("extractJsonObject ignores trailing garbage braces", () => {
	const raw = '{"a":1} }} }';
	assert.deepEqual(P.extractJsonObject(raw), { a: 1 });
});

test("extractJsonObject tolerates trailing commas", () => {
	const raw = '{"a":[1,2,],"b":3,}';
	assert.deepEqual(P.extractJsonObject(raw), { a: [1, 2], b: 3 });
});

test("extractJsonObject returns null for non-JSON", () => {
	assert.equal(P.extractJsonObject("完全没有 JSON"), null);
	assert.equal(P.extractJsonObject(""), null);
});

test("parseArticleAnalysis parses vocab and difficult", () => {
	const raw = JSON.stringify({
		vocab: [
			{ word: "jaggedness", reason: "形容模型能力不均衡" },
			{ word: "reconcile", reason: "调和矛盾" },
		],
		difficult: [
			{ quote: "the economic impact seems to be dramatically behind", explain: "behind 此处指落后" },
		],
	});
	const r = P.parseArticleAnalysis(raw);
	assert.equal(r.vocab.length, 2);
	assert.equal(r.vocab[0].word, "jaggedness");
	assert.equal(r.vocab[0].reason, "形容模型能力不均衡");
	assert.equal(r.difficult.length, 1);
	assert.equal(r.difficult[0].quote, "the economic impact seems to be dramatically behind");
});

test("parseArticleAnalysis lowercases and de-dups vocab", () => {
	const raw = JSON.stringify({
		vocab: [{ word: "Rigorous" }, { word: "rigorous" }, { word: "unnerve" }],
		difficult: [],
	});
	const r = P.parseArticleAnalysis(raw);
	assert.deepEqual(r.vocab.map((v) => v.word), ["rigorous", "unnerve"]);
});

test("parseArticleAnalysis accepts vocab as plain strings", () => {
	const raw = JSON.stringify({ vocab: ["alpha", "beta"], difficult: [] });
	const r = P.parseArticleAnalysis(raw);
	assert.deepEqual(r.vocab.map((v) => v.word), ["alpha", "beta"]);
});

test("parseArticleAnalysis drops invalid vocab words", () => {
	const raw = JSON.stringify({
		vocab: [{ word: "123" }, { word: "ok-word" }, { word: "中文" }, { word: "" }],
		difficult: [],
	});
	const r = P.parseArticleAnalysis(raw);
	assert.deepEqual(r.vocab.map((v) => v.word), ["ok-word"]);
});

test("parseArticleAnalysis drops difficult without quote or explain", () => {
	const raw = JSON.stringify({
		vocab: [],
		difficult: [
			{ quote: "ok quote", explain: "讲解" },
			{ quote: "", explain: "缺 quote" },
			{ quote: "缺 explain", explain: "" },
		],
	});
	const r = P.parseArticleAnalysis(raw);
	assert.equal(r.difficult.length, 1);
	assert.equal(r.difficult[0].quote, "ok quote");
});

test("parseArticleAnalysis drops overly long quotes", () => {
	const raw = JSON.stringify({
		vocab: [],
		difficult: [{ quote: "x".repeat(400), explain: "太长" }],
	});
	assert.equal(P.parseArticleAnalysis(raw).difficult.length, 0);
});

test("parseArticleAnalysis de-dups quotes", () => {
	const raw = JSON.stringify({
		vocab: [],
		difficult: [
			{ quote: "same quote here", explain: "a" },
			{ quote: "Same Quote Here", explain: "b" },
		],
	});
	assert.equal(P.parseArticleAnalysis(raw).difficult.length, 1);
});

test("parseArticleAnalysis returns empty for garbage", () => {
	assert.deepEqual(P.parseArticleAnalysis("完全没有 JSON"), { vocab: [], difficult: [] });
	assert.deepEqual(P.parseArticleAnalysis(""), { vocab: [], difficult: [] });
});

test("parseArticleAnalysis survives wrong types", () => {
	const raw = JSON.stringify({ vocab: "not array", difficult: 42 });
	assert.deepEqual(P.parseArticleAnalysis(raw), { vocab: [], difficult: [] });
});
