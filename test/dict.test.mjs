import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const D = await loadModule("dict.ts");

// 造一个假的 shard loader
function makeDict(shards, lemma = {}) {
	return new D.Dictionary(
		async (key) => shards[key] ?? null,
		async () => lemma
	);
}

test("lookup finds exact word", async () => {
	const dict = makeDict({
		r: { rigorous: ["ˈrɪɡərəs", "严谨的", "adj", "cet6 ky toefl", "2", "7073"] },
	});
	const e = await dict.lookup("rigorous");
	assert.equal(e.word, "rigorous");
	assert.equal(e.phonetic, "ˈrɪɡərəs");
	assert.equal(e.translation, "严谨的");
	assert.equal(e.pos, "adj");
});

test("lookup is case-insensitive", async () => {
	const dict = makeDict({ r: { rigorous: ["x", "严谨的", "adj", "gk", "3", "3000"] } });
	const e = await dict.lookup("Rigorous");
	assert.equal(e.word, "rigorous");
});

test("lookup uses lemma fallback for inflections", async () => {
	const dict = makeDict(
		{u: { unnerve: ["", "使不安", "v", "toefl", "2", "8000"] }},
		{ unnerved: "unnerve" }
	);
	const e = await dict.lookup("unnerved");
	assert.equal(e.word, "unnerve");
});

test("lookup returns null when not found", async () => {
	const dict = makeDict({z: {}});
	assert.equal(await dict.lookup("zzzz"), null);
});

test("lookupMany de-dups and preserves order", async () => {
	const dict = makeDict({
		a: { alpha: ["", "阿尔法", "", "", "", ""] },
		b: { beta: ["", "贝塔", "", "", "", ""] },
	});
	const list = await dict.lookupMany(["beta", "alpha", "beta"]);
	assert.deepEqual(list.map((e) => e.word), ["beta", "alpha"]);
});

test("estimateLevel takes the LOWEST exam tag", () => {
	assert.equal(D.estimateLevel({ tag: "zk" }), 1);
	assert.equal(D.estimateLevel({ tag: "zk gk" }), 1); // 含中考 -> 1
	assert.equal(D.estimateLevel({ tag: "gk" }), 2);
	assert.equal(D.estimateLevel({ tag: "gk cet4 cet6 ky ielts" }), 2); // 取最低高考 -> 2
	assert.equal(D.estimateLevel({ tag: "cet4" }), 3);
	assert.equal(D.estimateLevel({ tag: "ky toefl ielts" }), 4);
	assert.equal(D.estimateLevel({ tag: "gre" }), 5);
});

test("estimateLevel frequency veto forces common words to level 1", () => {
	// 极高频词即使带高难度标签也算入门
	assert.equal(D.estimateLevel({ tag: "gk cet4 ky ielts gre", freq: 1000 }), 1);
	assert.equal(D.estimateLevel({ tag: "gre", freq: 2500 }), 1);
});

test("estimateLevel falls back to frequency", () => {
	assert.equal(D.estimateLevel({ freq: 1000 }), 1);
	assert.equal(D.estimateLevel({ freq: 5000 }), 2);
	assert.equal(D.estimateLevel({ freq: 30000 }), 5);
});

test("lookup fills level on entry", async () => {
	const dict = makeDict({ r: { rigorous: ["x", "严谨的", "adj", "cet6", "2", "7073"] } });
	const e = await dict.lookup("rigorous");
	assert.equal(e.level, 3);
});
