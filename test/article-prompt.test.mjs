import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const P = await loadModule("article/prompt.ts");

test("buildArticleSystemPrompt includes limits and JSON schema", () => {
	const s = P.buildArticleSystemPrompt({ maxVocab: 8, maxDifficult: 4, maxPhrases: 3 });
	assert.ok(s.includes("最多 8 个"));
	assert.ok(s.includes("最多 4 处"));
	assert.ok(s.includes("最多 3 个"));
	assert.ok(s.includes('"vocab"'));
	assert.ok(s.includes('"difficult"'));
	assert.ok(s.includes('"phrases"'));
	assert.ok(s.includes('"usage"'));
	assert.ok(s.includes("逐字"));
});

test("buildArticleSystemPrompt uses defaults", () => {
	const s = P.buildArticleSystemPrompt();
	assert.ok(s.includes("最多 12 个"));
	assert.ok(s.includes("最多 6 处"));
	assert.ok(s.includes("最多 4 个"));
});

test("buildArticleSystemPrompt adds the vocabulary-level constraint when given", () => {
	const s = P.buildArticleSystemPrompt({ vocabLevel: 4000 });
	assert.ok(s.includes("最常用的 4000 个词"));
	assert.ok(s.includes("不要挑这些常见词"));
	assert.ok(s.includes("候选生词"));
	// 不给水平时不该出现这段
	assert.ok(!P.buildArticleSystemPrompt().includes("不要挑这些常见词"));
});

test("buildVocabOnlySystemPrompt asks only for vocab and keeps the level constraint", () => {
	const s = P.buildVocabOnlySystemPrompt({ maxVocab: 8, vocabLevel: 3000 });
	assert.ok(s.includes("最多 8 个"));
	assert.ok(s.includes('"vocab"'));
	assert.ok(!s.includes('"difficult"'), "vocab-only prompt must not ask for difficult sentences");
	assert.ok(s.includes("最常用的 3000 个词"));
});

test("buildArticleUserPrompt appends candidate words", () => {
	assert.equal(P.buildArticleUserPrompt("text"), "text");
	const withCands = P.buildArticleUserPrompt("text", ["alpha", "beta", ""]);
	assert.ok(withCands.startsWith("text"));
	assert.ok(withCands.includes("【候选生词】alpha, beta"));
	const empty = P.buildArticleUserPrompt("text", []);
	assert.ok(empty.includes("本段没有超出用户水平的词"));
});

test("parseVocabOnly parses and cleans like parseArticleAnalysis", () => {
	const raw = JSON.stringify({ vocab: [{ word: "Rigorous", reason: "学术词" }, { word: "123" }], difficult: [{ quote: "q", explain: "e" }] });
	assert.deepEqual(P.parseVocabOnly(raw), [{ word: "rigorous", reason: "学术词" }]);
	assert.deepEqual(P.parseVocabOnly("没有 JSON"), []);
	assert.deepEqual(P.parseVocabOnly('{"vocab":"not array"}'), []);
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
	assert.deepEqual(P.parseArticleAnalysis("完全没有 JSON"), {
		vocab: [],
		difficult: [],
		phrases: [],
	});
	assert.deepEqual(P.parseArticleAnalysis(""), { vocab: [], difficult: [], phrases: [] });
});

test("parseArticleAnalysis survives wrong types", () => {
	const raw = JSON.stringify({ vocab: "not array", difficult: 42, phrases: 7 });
	assert.deepEqual(P.parseArticleAnalysis(raw), { vocab: [], difficult: [], phrases: [] });
});

// ------------------------------------------------ 关键词组

test("parseArticleAnalysis parses phrases", () => {
	const raw = JSON.stringify({
		vocab: [],
		difficult: [],
		phrases: [
			{ phrase: "  spill the beans  ", usage: "  说漏嘴  " },
			{ phrase: "in the long run", usage: "从长远看" },
		],
	});
	assert.deepEqual(P.parseArticleAnalysis(raw).phrases, [
		{ phrase: "spill the beans", usage: "说漏嘴" },
		{ phrase: "in the long run", usage: "从长远看" },
	]);
});

test("parseArticleAnalysis drops single-word phrases (those belong to vocab)", () => {
	const raw = JSON.stringify({
		vocab: [],
		difficult: [],
		phrases: [
			{ phrase: "jaggedness", usage: "单个词不是词组" },
			{ phrase: "take off", usage: "起飞" },
		],
	});
	assert.deepEqual(P.parseArticleAnalysis(raw).phrases, [{ phrase: "take off", usage: "起飞" }]);
});

test("parseArticleAnalysis drops phrases without phrase or usage", () => {
	const raw = JSON.stringify({
		vocab: [],
		difficult: [],
		phrases: [
			{ phrase: "ok phrase here", usage: "讲解" },
			{ phrase: "", usage: "缺 phrase" },
			{ phrase: "missing usage", usage: "  " },
			{ phrase: 42, usage: "类型不对" },
		],
	});
	assert.deepEqual(P.parseArticleAnalysis(raw).phrases, [
		{ phrase: "ok phrase here", usage: "讲解" },
	]);
});

test("parseArticleAnalysis drops overly long phrases and de-dups", () => {
	const raw = JSON.stringify({
		vocab: [],
		difficult: [],
		phrases: [
			{ phrase: "x".repeat(200), usage: "太长" },
			{ phrase: "same phrase here", usage: "a" },
			{ phrase: "Same Phrase Here", usage: "b" },
		],
	});
	assert.deepEqual(P.parseArticleAnalysis(raw).phrases, [{ phrase: "same phrase here", usage: "a" }]);
});

test("parseArticleAnalysis has no phrases when the model omits the field", () => {
	assert.deepEqual(P.parseArticleAnalysis('{"vocab":[],"difficult":[]}').phrases, []);
});

// ------------------------------------------------ 单句分析(手动添加)

test("buildSentenceSystemPrompt asks for translation + explain JSON", () => {
	const s = P.buildSentenceSystemPrompt();
	assert.ok(s.includes('"translation"'));
	assert.ok(s.includes('"explain"'));
	assert.ok(s.includes("JSON"));
});

test("buildSentenceUserPrompt marks target sentence and optional context", () => {
	const only = P.buildSentenceUserPrompt("  The slow takeoff feels normal. ");
	assert.ok(only.includes(">>> The slow takeoff feels normal. <<<"));
	assert.ok(!only.includes("【上文】"));
	assert.ok(!only.includes("【下文】"));

	const full = P.buildSentenceUserPrompt("target", { before: " before ", after: " after " });
	assert.ok(full.includes("【上文】before"));
	assert.ok(full.includes("【目标句】>>> target <<<"));
	assert.ok(full.includes("【下文】after"));
});

test("parseSentenceAnalysis parses clean JSON", () => {
	const r = P.parseSentenceAnalysis('{"translation":"译","explain":"讲"}');
	assert.deepEqual(r, { explain: "讲", translation: "译" });
});

test("parseSentenceAnalysis tolerates prose and code fences", () => {
	const raw = '好的:\n```json\n{"translation":"译","explain":"讲"}\n```\n希望有用';
	assert.deepEqual(P.parseSentenceAnalysis(raw), { explain: "讲", translation: "译" });
});

test("parseSentenceAnalysis keeps explain when translation missing", () => {
	assert.deepEqual(P.parseSentenceAnalysis('{"explain":"只有讲解"}'), {
		explain: "只有讲解",
		translation: undefined,
	});
});

test("parseSentenceAnalysis falls back to translation when explain missing", () => {
	const r = P.parseSentenceAnalysis('{"translation":"只有翻译"}');
	assert.equal(r.explain, "只有翻译");
	assert.equal(r.translation, "只有翻译");
});

test("parseSentenceAnalysis falls back to raw text when not JSON", () => {
	assert.deepEqual(P.parseSentenceAnalysis("这句的意思是……"), {
		explain: "这句的意思是……",
	});
});

test("parseSentenceAnalysis falls back to raw text when JSON has no usable fields", () => {
	assert.deepEqual(P.parseSentenceAnalysis('{"foo":1}'), { explain: '{"foo":1}' });
});

test("parseSentenceAnalysis returns null for empty output", () => {
	assert.equal(P.parseSentenceAnalysis(""), null);
	assert.equal(P.parseSentenceAnalysis("   "), null);
	assert.equal(P.parseSentenceAnalysis(null), null);
});

// ------------------------------------------------------------------ 全文摘要

test("parseSummary reads gist, points and tags", () => {
	const s = P.parseSummary(
		'好的:{"gist":"讲如何用好 AI 代理","points":["要点一"," 要点二 ",""],"tags":["#人工智能","效率"]}'
	);
	assert.equal(s.gist, "讲如何用好 AI 代理");
	assert.deepEqual(s.points, ["要点一", "要点二"]);
	assert.deepEqual(s.tags, ["人工智能", "效率"]);
});

test("parseSummary returns null without a gist", () => {
	assert.equal(P.parseSummary('{"points":["x"]}'), null);
	assert.equal(P.parseSummary("not json"), null);
});

test("parseSummary caps points at 5 and tags at 4", () => {
	const s = P.parseSummary(
		JSON.stringify({ gist: "g", points: ["1", "2", "3", "4", "5", "6"], tags: ["a", "b", "c", "d", "e"] })
	);
	assert.equal(s.points.length, 5);
	assert.equal(s.tags.length, 4);
});

test("buildSummaryUserPrompt truncates long articles and says so", () => {
	const para = Array(100).fill("word").join(" ");
	const all = P.buildSummaryUserPrompt([para, para, para], 250);
	assert.ok(all.includes("前 200 词"));
	assert.equal(all.split("\n\n").length, 3); // 两段 + 截断说明
	assert.ok(!P.buildSummaryUserPrompt([para], 250).includes("前 "));
});
