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

test("lookup strips the /count suffix in lemma values (dict-v1 format)", async () => {
	// 已发布的 dict-v1 里 _lemma.json 的值是 "be/4109826" 这种形式
	const dict = makeDict(
		{
			b: { be: ["bi:", "是", "v", "zk gk", "5", "2"] },
			q: {
				question: ["", "问题", "n", "cet4 ky", "5", "41990"],
				// 变形词自己的词条:无词频 + 单个 ielts 标签 -> 会被判成 4 级
				questions: ["", "问题(复数)", "n", "ielts", "", ""],
			},
		},
		{ are: "be/4109826", were: "be/4109826", questions: "question/41990" }
	);
	assert.equal((await dict.lookup("are")).word, "be");
	assert.equal((await dict.lookup("were")).level, 1);
	// questions 自己的词条是 4 级,原形有词频 -> 用原形,降回 3 级
	const q = await dict.lookup("questions");
	assert.equal(q.word, "question");
	assert.equal(q.freq, 41990);
	assert.equal(q.level, 3);
});

test("lookup falls back to the surface form when the lemma entry is missing", async () => {
	const dict = makeDict({ r: { runs: ["", "跑", "v", "gk", "", ""] } }, { runs: "run/999" });
	const e = await dict.lookup("runs");
	assert.equal(e.word, "runs");
});

test("lookup prefers the surface form when the lemma entry is less informative", async () => {
	// data -> datum:原形没有词频/标签,自己的词条有 -> 用自己的
	const dict = makeDict(
		{
			d: {
				data: ["", "数据", "n", "gk cet4 ky ielts", "4", "552"],
				datum: ["", "数据(单数)", "n", "", "", ""],
			},
		},
		{ data: "datum/1234" }
	);
	const e = await dict.lookup("data");
	assert.equal(e.word, "data");
	assert.equal(e.freq, 552);
});

test("lookup prefers the lemma when both are equally informative", async () => {
	const dict = makeDict(
		{
			c: {
				create: ["", "创造", "v", "cet4", "3", "2000"],
				created: ["", "创造", "v", "cet4", "", ""],
			},
		},
		{ created: "create/5000" }
	);
	assert.equal((await dict.lookup("created")).word, "create");
});

test("pickBetterEntry returns null when neither exists", () => {
	assert.equal(D.pickBetterEntry(null, null), null);
});

test("pickBetterEntry scores freq above tag", () => {
	const withFreq = { word: "a", level: 1, freq: 5000 };
	const withTag = { word: "b", level: 1, tag: "ielts" };
	assert.equal(D.pickBetterEntry(withTag, withFreq), withFreq);
	assert.equal(D.pickBetterEntry(withFreq, withTag), withFreq);
	assert.equal(D.pickBetterEntry(withTag, null), withTag);
	assert.equal(D.pickBetterEntry(null, withTag), withTag);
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

test("estimateLevel caps exam-tag level by frequency band", () => {
	// 只挂 toefl/ielts 标签但其实中等常见的词,不能算「进阶」
	assert.equal(D.estimateLevel({ tag: "toefl", freq: 4280 }), 2); // dramatically
	assert.equal(D.estimateLevel({ tag: "ky toefl ielts", freq: 3500 }), 2); // reflection/multiple
	assert.equal(D.estimateLevel({ tag: "ky toefl ielts", freq: 7000 }), 3);
	assert.equal(D.estimateLevel({ tag: "gre", freq: 15000 }), 4);
	assert.equal(D.estimateLevel({ tag: "gre", freq: 25000 }), 5);
	// 标签级别更低时以标签为准
	assert.equal(D.estimateLevel({ tag: "gk cet4", freq: 15000 }), 2);
});

test("estimateLevel ignores missing frequency (no tag -> 2)", () => {
	// 词典里 94% 的词条没有词频:既不当成极常见,也不当成高阶
	assert.equal(D.estimateLevel({}), 2);
	assert.equal(D.estimateLevel({ collins: 1 }), 2);
	assert.equal(D.estimateLevel({ tag: "" }), 2);
	// 有标签无词频:仍按标签
	assert.equal(D.estimateLevel({ tag: "toefl" }), 4);
});

test("lookup fills level on entry", async () => {
	const dict = makeDict({ r: { rigorous: ["x", "严谨的", "adj", "cet6", "2", "7073"] } });
	const e = await dict.lookup("rigorous");
	assert.equal(e.level, 3);
});

test("concurrent lookups load each shard and the lemma only once", async () => {
	let shardReads = 0;
	let lemmaReads = 0;
	const shards = {
		r: { rigorous: ["x", "严谨的", "adj", "cet6", "2", "7073"], run: ["x", "跑", "v", "zk", "5", "300"] },
		s: { sway: ["x", "摇摆", "v", "", "", "7824"] },
	};
	const dict = new D.Dictionary(
		async (key) => {
			shardReads++;
			await new Promise((r) => setTimeout(r, 5));
			return shards[key] ?? null;
		},
		async () => {
			lemmaReads++;
			await new Promise((r) => setTimeout(r, 5));
			return { running: "run/100" };
		}
	);
	const words = ["rigorous", "run", "running", "sway", "rigorous", "sway"];
	const out = await Promise.all(words.map((w) => dict.lookup(w)));
	assert.equal(out[2].word, "run");
	assert.equal(lemmaReads, 1);
	assert.equal(shardReads, 2);
});

test("a missing shard is not cached, so it loads after the dictionary is installed", async () => {
	let installed = false;
	const dict = new D.Dictionary(
		async (key) => (installed && key === "r" ? { rigorous: ["x", "严谨的", "adj", "", "", "7073"] } : null),
		async () => ({})
	);
	assert.equal(await dict.lookup("rigorous"), null);
	installed = true;
	assert.equal((await dict.lookup("rigorous")).word, "rigorous");
});

test("isCoreRow keeps words with a frequency rank or an exam tag", () => {
	assert.equal(D.isCoreRow(["", "", "", "", "", "7073"]), true);
	assert.equal(D.isCoreRow(["", "", "", "cet6", "", ""]), true);
	assert.equal(D.isCoreRow(["", "人名", "", "", "", ""]), false);
	assert.equal(D.isCoreRow(["", "", "", "", "", "0"]), false);
});

test("coreOnly lookups use the core index and never load shards", async () => {
	let shardReads = 0;
	const core = {};
	D.addCoreRows(core, {
		sway: ["x", "摇摆", "v", "", "", "7824"],
		smith: ["x", "史密斯", "n", "", "", ""],
	});
	const dict = new D.Dictionary(
		async () => {
			shardReads++;
			return { smith: ["x", "史密斯", "n", "", "", ""] };
		},
		async () => ({ swayed: "sway/10" }),
		async () => core
	);
	assert.equal((await dict.lookup("swayed", { coreOnly: true })).freq, 7824);
	assert.equal(await dict.lookup("smith", { coreOnly: true }), null);
	assert.equal(shardReads, 0);
	// 完整查词时,核心索引里没有的词仍然去分片找
	assert.equal((await dict.lookup("smith")).translation, "史密斯");
	assert.equal(shardReads, 1);
});

test("without a core index, coreOnly lookups fall back to shards", async () => {
	const dict = new D.Dictionary(
		async () => ({ sway: ["x", "摇摆", "v", "", "", "7824"] }),
		async () => ({}),
		async () => null
	);
	assert.equal((await dict.lookup("sway", { coreOnly: true })).freq, 7824);
});
