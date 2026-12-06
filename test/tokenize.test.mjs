import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const T = await loadModule("tokenize.ts");

test("tokenize extracts latin words lowercased", () => {
	assert.deepEqual(T.tokenize("The Quick, brown-fox!"), ["the", "quick", "brown-fox"]);
});

test("pickKeyWords drops stopwords and short words", () => {
	const words = T.pickKeyWords("The economic historian explains the productivity paradox.", 10);
	assert.ok(!words.includes("the"), "stopword 'the' should be removed");
	for (const w of words) assert.ok(w.length >= 4, `${w} too short`);
});

test("pickKeyWords skips contractions and possessives", () => {
	const words = T.pickKeyWords("It wasn't Paul's rigorous rigorous approach.", 10);
	assert.ok(!words.includes("wasn't"));
	assert.ok(!words.includes("paul's"));
	assert.ok(words.includes("rigorous"));
});

test("pickKeyWords ranks longer / repeated content words higher", () => {
	const words = T.pickKeyWords("productivity productivity manifest discrepancy a an the", 3);
	// productivity 出现两次,应排第一
	assert.equal(words[0], "productivity");
});

test("pickKeyWords respects limit", () => {
	const words = T.pickKeyWords("alpha beta gamma delta epsilon zeta eta theta iota kappa lambda", 4);
	assert.equal(words.length, 4);
});

test("mergeTerms puts LLM terms first, de-dups case-insensitively", () => {
	const merged = T.mergeTerms(["Rigorous", "unnerve"], ["rigorous", "machine", "factories"]);
	assert.deepEqual(merged, ["rigorous", "unnerve", "machine", "factories"]);
});

test("mergeTerms handles undefined llm terms", () => {
	assert.deepEqual(T.mergeTerms(undefined, ["a", "b"]), ["a", "b"]);
});
