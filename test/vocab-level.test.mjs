import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const L = await loadModule("vocab/level.ts");

const list = (ranks) => ranks.map(([word, rank]) => ({ word, rank }));

test("LEVEL_BANDS starts at 0 and is ascending", () => {
	assert.equal(L.LEVEL_BANDS[0], 0);
	for (let i = 1; i < L.LEVEL_BANDS.length; i++) {
		assert.ok(L.LEVEL_BANDS[i] > L.LEVEL_BANDS[i - 1]);
	}
});

test("nearestBand snaps to the closest band", () => {
	assert.equal(L.nearestBand(0), 0);
	assert.equal(L.nearestBand(-5), 0);
	assert.equal(L.nearestBand(90), 100);
	assert.equal(L.nearestBand(4000), 4000);
	assert.equal(L.nearestBand(4300), 4000);
	assert.equal(L.nearestBand(7000), 8000);
	assert.equal(L.nearestBand(NaN), 0);
});

test("classifyWord splits into known / learning / rare", () => {
	assert.equal(L.classifyWord(500, 1000), "known");
	assert.equal(L.classifyWord(1000, 1000), "known");
	assert.equal(L.classifyWord(1001, 1000), "learning");
	assert.equal(L.classifyWord(2000, 1000), "learning");
	assert.equal(L.classifyWord(2001, 1000), "rare");
});

test("classifyWord treats level 0 as nothing known", () => {
	assert.equal(L.classifyWord(1, 0), "rare");
	assert.equal(L.classifyWord(50, 0), "rare");
});

test("classifyWord handles unknown ranks", () => {
	assert.equal(L.classifyWord(undefined, 3000), "known");
	assert.equal(L.classifyWord(0, 3000), "known");
	assert.equal(L.classifyWord(undefined, 3000, false), "rare");
});

test("isUnknown mirrors classifyWord", () => {
	assert.equal(L.isUnknown(500, 1000), false);
	assert.equal(L.isUnknown(1500, 1000), true);
	assert.equal(L.isUnknown(undefined, 1000), false);
});

test("bandSamples picks evenly spaced words inside the band", () => {
	const l = list([
		["able", 101], ["acid", 102], ["acre", 103], ["aged", 104], ["aide", 105], ["aims", 106],
		["beam", 201], ["coax", 50],
	]);
	const s = L.bandSamples(l, 100, 200, 3);
	assert.equal(s.length, 3);
	assert.deepEqual(s, ["able", "acre", "aide"]);
	assert.deepEqual(L.bandSamples(l, 200, 300, 6), ["beam"]);
	assert.deepEqual(L.bandSamples(l, 300, 400, 6), []);
});

test("bandSamples skips short words and non-alphabetic entries", () => {
	const l = list([["ab", 101], ["ok-word", 102], ["x1", 103], ["good", 104], ["日本語", 105]]);
	assert.deepEqual(L.bandSamples(l, 100, 200, 6), ["ok-word", "good"]);
});

test("wordTokens finds words with offsets (ASCII letters only)", () => {
	const text = "Hello, world! It's fine.";
	const toks = L.wordTokens(text);
	assert.deepEqual(toks.map((t) => t.word), ["hello", "world", "it's", "fine"]);
	assert.equal(text.slice(toks[0].start, toks[0].end), "Hello");
});

test("previewSegments keeps separators and classifies words", () => {
	const rankOf = (w) => ({ the: 1, cat: 5000, sat: 9000 })[w];
	const segs = L.previewSegments("The cat sat.", rankOf, 3000);
	assert.deepEqual(segs, [
		{ text: "The", status: "known" },
		{ text: " " },
		{ text: "cat", status: "learning" },
		{ text: " " },
		{ text: "sat", status: "rare" },
		{ text: "." },
	]);
});

test("previewSegments on empty text", () => {
	assert.deepEqual(L.previewSegments("", () => undefined, 1000), []);
});

test("statusShares adds up to 1 and counts by occurrence", () => {
	const rankOf = (w) => ({ a: 10, b: 1500, c: 9000 })[w];
	const s = L.statusShares("a b c a", rankOf, 1000);
	assert.equal(s.known, 0.5);
	assert.equal(s.learning, 0.25);
	assert.equal(s.rare, 0.25);
	assert.deepEqual(L.statusShares("", rankOf, 1000), { known: 0, learning: 0, rare: 0 });
});

test("coverageOf equals the known share", () => {
	const rankOf = (w) => ({ a: 10, b: 9000 })[w];
	assert.equal(L.coverageOf("a b a a", rankOf, 1000), 0.75);
});

test("coverageOf rises with the level", () => {
	const rankOf = (w) => ({ a: 100, b: 900, c: 3000, d: 9000 })[w];
	const text = "a b c d";
	const c1 = L.coverageOf(text, rankOf, 500);
	const c2 = L.coverageOf(text, rankOf, 2000);
	const c3 = L.coverageOf(text, rankOf, 5000);
	assert.ok(c1 < c2 && c2 < c3);
	// 5000 档:d(9000) 落在「学习中」(≤ 2N),所以覆盖率是 3/4
	assert.equal(c1, 0.25);
	assert.equal(c2, 0.5);
	assert.equal(c3, 0.75);
});

test("buildRankMap lowercases and keeps the smallest rank", () => {
	const map = L.buildRankMap(list([["Alpha", 500], ["alpha", 300], ["beta", 900]]));
	assert.equal(map.get("alpha"), 300);
	assert.equal(map.get("beta"), 900);
	assert.equal(map.get("ALPHA"), undefined);
});

test("unknown words count as known by default (so names are not flagged)", () => {
	const s = L.statusShares("grok agents", () => undefined, 1000);
	assert.equal(s.known, 1);
	const s2 = L.statusShares("grok agents", () => undefined, 1000, false);
	assert.equal(s2.rare, 1);
});

test("dropInflectedForms removes forms whose base is also ranked", () => {
	const l = list([
		["be", 2], ["is", 24648], ["was", 41040], ["know", 49], ["knowing", 14767],
		["vocabulary", 4802],
	]);
	const baseOf = new Map([
		["is", "be"], ["was", "be"], ["knowing", "know"],
	]);
	const out = L.dropInflectedForms(l, baseOf);
	assert.deepEqual(out.map((w) => w.word), ["be", "know", "vocabulary"]);
});

test("dropInflectedForms keeps forms whose base is not ranked", () => {
	const l = list([["jagged", 12000], ["vocabulary", 4802]]);
	const baseOf = new Map([["jagged", "jaggedness"]]);
	// 原形 jaggedness 不在名次表里 -> 只能保留变形词自己的名次
	assert.deepEqual(L.dropInflectedForms(l, baseOf).map((w) => w.word), ["jagged", "vocabulary"]);
});

test("dropInflectedForms ignores self-mappings and unknown forms", () => {
	const l = list([["alpha", 100], ["beta", 200]]);
	const baseOf = new Map([["alpha", "alpha"], ["gamma", "delta"]]);
	assert.equal(L.dropInflectedForms(l, baseOf).length, 2);
	assert.equal(L.dropInflectedForms(l, new Map()).length, 2);
});
