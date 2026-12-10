import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const T = await loadModule("tokenize.ts");

test("contentWords keeps content words, lowercased and de-duplicated in order", () => {
	assert.deepEqual(
		T.contentWords("The economic historian explains the productivity paradox."),
		["economic", "historian", "explains", "productivity", "paradox"]
	);
});

test("contentWords drops stopwords and short words", () => {
	const words = T.contentWords("The cat is on the mat with a very big dog");
	assert.ok(!words.includes("the"), "stopword 'the' should be removed");
	assert.ok(!words.includes("cat"), "3-letter word should be removed");
	for (const w of words) assert.ok(w.length >= 4, `${w} too short`);
});

test("contentWords skips contractions and possessives", () => {
	const words = T.contentWords("It wasn't Paul's rigorous approach.");
	assert.ok(!words.includes("wasn't"));
	assert.ok(!words.includes("paul's"));
	assert.deepEqual(words, ["rigorous", "approach"]);
});

test("contentWords returns every candidate (no Top-N truncation)", () => {
	// 11 个词里只有 eta 不足 4 个字母,其余全部保留
	const words = T.contentWords("alpha beta gamma delta epsilon zeta eta theta iota kappa lambda");
	assert.equal(words.length, 10);
	assert.ok(!words.includes("eta"));
});
