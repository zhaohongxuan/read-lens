import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const V = await loadModule("article/vocab.ts");

/** 假词典:按预设返回条目。 */
function fakeDict(map) {
	return {
		async lookupMany(words) {
			return words.map((w) => map[w.toLowerCase()]).filter(Boolean);
		},
	};
}

const entry = (word, level, extra = {}) => ({
	word,
	level,
	translation: `${word} 的释义`,
	phonetic: `/${word}/`,
	tag: extra.tag,
	...extra,
});

test("collectWeakVocab keeps only words at or above minLevel", async () => {
	const dict = fakeDict({
		productivity: entry("productivity", 4),
		obvious: entry("obvious", 1),
		different: entry("different", 1),
		rigorous: entry("rigorous", 3),
	});
	const out = await V.collectWeakVocab(
		"The productivity is obvious and different from rigorous work.",
		dict,
		{ minLevel: 3 }
	);
	const words = out.map((x) => x.word).sort();
	assert.deepEqual(words, ["productivity", "rigorous"]);
});

test("collectWeakVocab respects minLevel boundary", async () => {
	const dict = fakeDict({ alpha: entry("alpha", 3), beta: entry("beta", 2) });
	const at3 = await V.collectWeakVocab("alpha beta", dict, { minLevel: 3 });
	assert.deepEqual(at3.map((x) => x.word), ["alpha"]);
	const at2 = await V.collectWeakVocab("alpha beta", dict, { minLevel: 2 });
	assert.deepEqual(at2.map((x) => x.word).sort(), ["alpha", "beta"]);
});

test("collectWeakVocab skips stopwords and short words", async () => {
	const dict = fakeDict({ the: entry("the", 5), and: entry("and", 5) });
	const out = await V.collectWeakVocab("the and of it", dict, { minLevel: 1 });
	assert.equal(out.length, 0, "stopwords should never be looked up");
});

test("collectWeakVocab skips contractions", async () => {
	let asked = [];
	const dict = {
		async lookupMany(words) {
			asked = words;
			return [];
		},
	};
	await V.collectWeakVocab("wasn't rigorous", dict, { minLevel: 1 });
	assert.ok(!asked.includes("wasn't"));
	assert.ok(asked.includes("rigorous"));
});

test("collectWeakVocab dedupes repeated words", async () => {
	const dict = fakeDict({ rigorous: entry("rigorous", 4) });
	const out = await V.collectWeakVocab("rigorous rigorous rigorous", dict, { minLevel: 3 });
	assert.equal(out.length, 1);
});

test("collectWeakVocab carries phonetic, meaning, tag", async () => {
	const dict = fakeDict({ rigorous: entry("rigorous", 4, { tag: "cet6 ky" }) });
	const out = await V.collectWeakVocab("rigorous", dict, { minLevel: 3 });
	assert.equal(out[0].phonetic, "/rigorous/");
	assert.equal(out[0].meaning, "rigorous 的释义");
	assert.equal(out[0].tag, "cet6 ky");
	assert.equal(out[0].level, 4);
});

test("collectWeakVocab respects limit", async () => {
	const map = {};
	const words = Array.from({ length: 20 }, (_, i) => "word" + String.fromCharCode(97 + i));
	for (const w of words) map[w] = entry(w, 4);
	const dict = fakeDict(map);
	const out = await V.collectWeakVocab(words.join(" "), dict, { minLevel: 3, limit: 5 });
	assert.equal(out.length, 5);
});

test("collectWeakVocab returns empty for empty text", async () => {
	const out = await V.collectWeakVocab("", fakeDict({}), { minLevel: 1 });
	assert.deepEqual(out, []);
});

test("unifyVocab marks LLM words as strong tier 1", () => {
	const weak = [entry("rigorous", 4), entry("obvious", 1)].map((e) => ({
		word: e.word,
		level: e.level,
		tag: e.tag,
		phonetic: e.phonetic,
		meaning: e.translation,
	}));
	const out = V.unifyVocab([{ word: "rigorous", reason: "学术高频" }], weak);
	const strong = out.filter((x) => x.tier === 1);
	assert.equal(strong.length, 1);
	assert.equal(strong[0].word, "rigorous");
	assert.equal(strong[0].reason, "学术高频");
	// 强词应带上词典信息
	assert.equal(strong[0].meaning, "rigorous 的释义");
	assert.equal(strong[0].level, 4);
});

test("unifyVocab keeps weak words as tier 2 and dedupes", () => {
	const weak = [
		{ word: "rigorous", level: 4 },
		{ word: "obvious", level: 1 },
	];
	const out = V.unifyVocab([{ word: "rigorous" }], weak);
	assert.equal(out.length, 2, "rigorous should appear once");
	assert.equal(out[0].tier, 1);
	assert.equal(out[1].tier, 2);
	assert.equal(out[1].word, "obvious");
});

test("unifyVocab handles strong word missing from dict", () => {
	const out = V.unifyVocab([{ word: "agentic", reason: "新造词" }], []);
	assert.equal(out.length, 1);
	assert.equal(out[0].tier, 1);
	assert.equal(out[0].meaning, undefined);
	assert.equal(out[0].level, 3, "fallback level for unknown word");
});

test("unifyVocab de-dupes case-insensitively", () => {
	const out = V.unifyVocab([{ word: "Rigorous" }, { word: "rigorous" }], []);
	assert.equal(out.length, 1);
	assert.equal(out[0].word, "rigorous");
});
