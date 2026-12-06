import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const A = await loadModule("article/anchor.ts");

// 模拟「渲染后的 DOM 文本」:markdown 链接已变成纯文本
const PLAIN =
	"Another thing that's crazy is how normal the slow takeoff feels. " +
	"How to reconcile the fact that they are doing so well on evals? " +
	"You look at the evals and you go, Those are pretty hard evals. " +
	"But the economic impact seems to be dramatically behind. " +
	"Reinforcement learning makes the models a little too single-minded and narrowly focused.";

test("exact match returns full score", () => {
	const r = A.locateQuote(PLAIN, "the economic impact seems to be dramatically behind");
	assert.ok(r);
	assert.equal(r.method, "exact");
	assert.equal(r.score, 1);
	assert.equal(PLAIN.slice(r.start, r.end), "the economic impact seems to be dramatically behind");
});

test("exact match is case-insensitive", () => {
	const r = A.locateQuote(PLAIN, "The Economic Impact Seems");
	assert.ok(r);
	assert.equal(r.method, "exact");
});

test("exact match tolerates whitespace differences", () => {
	const r = A.locateQuote(PLAIN, "they are doing   so well\non evals");
	assert.ok(r);
	assert.equal(r.method, "exact");
});

test("fuzzy recovers quotes that differ by extra words (markdown link case)", () => {
	// 模型给的是干净文本,原文里此处可能因渲染差异多/少词
	const r = A.locateQuote(PLAIN, "How to reconcile the fact that they are doing so well on evals?");
	assert.ok(r, "should locate");
	assert.equal(PLAIN.slice(r.start, r.end).toLowerCase(), "how to reconcile the fact that they are doing so well on evals?");
});

test("fuzzy handles quote with a word replaced by a link label", () => {
	const r = A.locateQuote(PLAIN, "RL training makes the models a little too single-minded and narrowly focused");
	assert.ok(r, "should locate fuzzily");
	assert.equal(r.method, "fuzzy");
	assert.ok(r.score >= 0.7, `score too low: ${r.score}`);
	// 命中的区间应包含原文里的关键片段
	const hit = PLAIN.slice(r.start, r.end);
	assert.ok(hit.includes("makes the models a little too single-minded"));
});

test("returns null when quote not present", () => {
	assert.equal(A.locateQuote(PLAIN, "this sentence does not exist anywhere in the text"), null);
});

test("short quotes skip fuzzy to avoid false hits", () => {
	// 只有 2 个词 -> 不做模糊匹配,避免乱命中
	assert.equal(A.locateQuote(PLAIN, "zzz qqq"), null);
});

test("respects scope range (from/to)", () => {
	const text = "alpha beta gamma. alpha beta gamma.";
	// 限定只在后半段找
	const r = A.locateQuote(text, "alpha beta gamma", { from: 18, to: text.length });
	assert.ok(r);
	assert.ok(r.start >= 18, `start ${r.start} should be >= 18`);
});

test("scope excludes out-of-range matches", () => {
	const text = "alpha beta gamma. alpha beta gamma.";
	const r = A.locateQuote(text, "alpha beta gamma", { from: 18, to: text.length });
	assert.ok(r);
	// 第一个命中在 0,应被跳过,取第二个
	assert.notEqual(r.start, 0);
});

test("minScore threshold rejects weak fuzzy matches", () => {
	// 只重合一小部分,提高阈值后应拒绝
	assert.equal(A.locateQuote(PLAIN, "the models are narrowly focused on evals", { minScore: 0.95 }), null);
});

test("empty inputs return null", () => {
	assert.equal(A.locateQuote("", "quote"), null);
	assert.equal(A.locateQuote(PLAIN, ""), null);
	assert.equal(A.locateQuote(PLAIN, "   "), null);
});

test("locateQuotes preserves order and nulls", () => {
	const res = A.locateQuotes(PLAIN, [
		"the economic impact seems to be dramatically behind",
		"not present at all here",
		"How to reconcile the fact that they are doing so well on evals?",
	]);
	assert.equal(res.length, 3);
	assert.ok(res[0]);
	assert.equal(res[1], null);
	assert.ok(res[2]);
});

test("buildNormIndex maps back to original indices", () => {
	const { norm, map } = A.buildNormIndex("Ab  Cd");
	assert.equal(norm, "ab cd");
	assert.equal(map.length, norm.length);
	// norm 的第 3 个字符是 'c',对应原文下标 4(跳过两个空格中的一个)
	assert.equal(map[3], 4);
});

test("fuzzy handles quote with a word missing in text", () => {
	// 原文多一个词
	const r = A.locateQuote(PLAIN, "How to reconcile fact that they are doing so well on evals");
	assert.ok(r, "should locate with LCS");
	assert.ok(r.score >= 0.7);
});

test("fuzzy handles quote whose opening words are replaced", () => {
	// 开头两个词被替换(典型:markdown 链接文字不同)
	const r = A.locateQuote(PLAIN, "RL training makes the models a little too single-minded");
	assert.ok(r, "should locate with LCS even when opening differs");
	assert.ok(r.score >= 0.7, `score ${r.score}`);
	const hit = PLAIN.slice(r.start, r.end);
	assert.ok(hit.includes("makes the models"), `hit was: ${hit}`);
});

test("fuzzy picks the best window when multiple candidates exist", () => {
	const text = "the models are here. something else entirely. the models are there.";
	const r = A.locateQuote(text, "the models are there");
	assert.ok(r);
	// 应命中后半段
	assert.ok(r.start > text.indexOf("something"), `start ${r.start} should be in second half`);
});
