import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const S = await loadModule("anki/sync.ts");

const entry = (over = {}) => ({
	word: "rigorous",
	phonetic: "ˈrɪɡərəs",
	pos: "adj",
	meaning: "严谨的",
	sentence: "A rigorous approach works.",
	source: "My Note",
	sourcePath: "Notes/My Note.md",
	meta: {},
	nodeId: "n1",
	...over,
});

test("ankiKey is stable, case-insensitive and word-specific", () => {
	assert.equal(S.ankiKey("Rigorous"), S.ankiKey(" rigorous "));
	assert.notEqual(S.ankiKey("rigorous"), S.ankiKey("rigour"));
	assert.match(S.ankiKey("rigorous"), /^rl[0-9a-f]{8}$/);
});

test("noteFor builds front / back HTML, tags and the id field", () => {
	const n = S.noteFor(entry({ meta: { tags: ["tech", "two words"] } }), "My Vault");
	assert.equal(n.key, S.ankiKey("rigorous"));
	assert.equal(n.fields[S.ANKI_ID_FIELD], n.key);
	assert.ok(n.fields.Front.includes('<div class="rl-word">rigorous</div>'));
	assert.ok(n.fields.Front.includes("/ˈrɪɡərəs/"));
	assert.ok(n.fields.Back.includes("<i>adj.</i> 严谨的"));
	assert.ok(n.fields.Back.includes("<b>rigorous</b>"), "目标词在原句里加粗");
	assert.ok(n.fields.Back.includes('href="obsidian://read-lens?file=Notes%2FMy%20Note.md&amp;q='));
	assert.ok(n.fields.Back.includes("vault=My%20Vault"));
	assert.deepEqual(n.tags, ["readlens", "tech", "two_words"]);
});

test("noteFor escapes HTML and copes with missing sentence / source", () => {
	const n = S.noteFor(
		entry({
			word: "a<b",
			meaning: "x & y",
			sentence: undefined,
			source: undefined,
			sourcePath: undefined,
			phonetic: undefined,
			pos: undefined,
		}),
		"V"
	);
	assert.ok(n.fields.Front.includes("a&lt;b"));
	assert.ok(n.fields.Back.includes("x &amp; y"));
	assert.ok(!n.fields.Back.includes("rl-sentence"));
	assert.ok(!n.fields.Back.includes("rl-source"));
});

test("noteFor drops legacy exam tags from the part of speech", () => {
	const n = S.noteFor(entry({ pos: "cet4 cet6 ky", meaning: "n. 小部分" }), "V");
	assert.ok(n.fields.Back.includes("小部分"));
	assert.ok(!n.fields.Back.includes("cet4"));
});

test("noteFor links to the note itself when there is no sentence", () => {
	const n = S.noteFor(entry({ sentence: undefined }), "My Vault");
	assert.ok(n.fields.Back.includes('href="obsidian://open?vault=My%20Vault&amp;file=Notes%2FMy%20Note.md"'));
});

test("note hash changes only when content changes", () => {
	const a = S.noteFor(entry(), "V");
	assert.equal(S.noteFor(entry(), "V").hash, a.hash);
	assert.notEqual(S.noteFor(entry({ meaning: "严格的" }), "V").hash, a.hash);
	assert.notEqual(S.noteFor(entry({ meta: { tags: ["x"] } }), "V").hash, a.hash);
});

test("planSync: add when unknown, update when changed or hash unknown, skip when unchanged", () => {
	const list = [entry({ word: "alpha" }), entry({ word: "beta" }), entry({ word: "gamma" }), entry({ word: "delta" })];
	const hashes = Object.fromEntries(list.map((e) => [e.word, S.noteFor(e, "V").hash]));
	const plan = S.planSync(list, "V", (e) => {
		if (e.word === "alpha") return null;
		if (e.word === "beta") return { id: "1", hash: hashes.beta };
		if (e.word === "gamma") return { id: "2", hash: "stale" };
		return { id: "3" }; // 按 key 找回来的,没有哈希:更新一次确保内容一致
	});
	assert.deepEqual(
		plan.ops.map((o) => [o.kind, o.entry.word, o.id]),
		[
			["add", "alpha", undefined],
			["update", "gamma", "2"],
			["update", "delta", "3"],
		]
	);
	assert.equal(plan.unchanged, 1);
});
