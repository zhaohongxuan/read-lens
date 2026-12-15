import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const C = await loadModule("canvas.ts");
const B = await loadModule("vocab/book.ts");

const card = (over = {}) => ({
	word: "rigorous",
	phonetic: "ˈrɪɡərəs",
	pos: "adj",
	meaning: "严谨的",
	sentence: "A rigorous approach to the problem.",
	source: "MyNote",
	...over,
});

const node = (text, id = "n1") => ({
	id,
	type: "text",
	text,
	x: 0,
	y: 0,
	width: 320,
	height: 180,
});

// ------------------------------------------------ 卡片文本反向解析

test("parseCardMarkdown round-trips cardMarkdown", () => {
	const c = card();
	const back = C.parseCardMarkdown(C.cardMarkdown(c));
	assert.deepEqual(back, c);
});

test("parseCardMarkdown handles a card with only a word", () => {
	assert.deepEqual(C.parseCardMarkdown("**alpha**"), { word: "alpha" });
});

test("parseCardMarkdown returns null without a bolded word", () => {
	assert.equal(C.parseCardMarkdown("随便一段文字"), null);
});

test("parseCardMarkdown keeps multi-line quotes and skips meta lines", () => {
	const text = [
		"**alpha** /ˈælfə/",
		"*n* 阿尔法",
		"> first line",
		"> second line",
		"",
		"— [[Note A]]",
		"",
		'%% rl:{"at":"2026-12-07T00:00:00.000Z"} %%',
	].join("\n");
	const c = C.parseCardMarkdown(text);
	assert.equal(c.word, "alpha");
	assert.equal(c.phonetic, "ˈælfə");
	assert.equal(c.pos, "n");
	assert.equal(c.meaning, "阿尔法");
	assert.equal(c.sentence, "first line second line");
	assert.equal(c.source, "Note A");
});

test("parseCardMarkdown tolerates a meaning line without pos", () => {
	const c = C.parseCardMarkdown("**alpha**\n阿尔法");
	assert.equal(c.pos, undefined);
	assert.equal(c.meaning, "阿尔法");
});

// ------------------------------------------------ 删词 / 改文本

test("removeWordsFromDoc removes matching nodes and their edges", () => {
	const doc = {
		nodes: [node("**alpha**", "a"), node("**beta**", "b")],
		edges: [{ id: "e1", fromNode: "a", toNode: "b" }],
	};
	const r = C.removeWordsFromDoc(doc, ["ALPHA"]);
	assert.deepEqual(r.removed, ["alpha"]);
	assert.deepEqual(r.doc.nodes.map((n) => n.id), ["b"]);
	assert.deepEqual(r.doc.edges, []);
});

test("removeWordsFromDoc is a no-op for unknown or empty input", () => {
	const doc = { nodes: [node("**alpha**", "a")], edges: [] };
	assert.equal(C.removeWordsFromDoc(doc, ["zzz"]).removed.length, 0);
	assert.equal(C.removeWordsFromDoc(doc, []).doc, doc);
});

test("setCardText replaces only the matching node", () => {
	const doc = { nodes: [node("**alpha**", "a"), node("**beta**", "b")], edges: [] };
	const r = C.setCardText(doc, "Alpha", "**alpha**\n新释义");
	assert.equal(r.changed, true);
	assert.equal(r.doc.nodes[0].text, "**alpha**\n新释义");
	assert.equal(r.doc.nodes[1].text, "**beta**");
	assert.equal(C.setCardText(doc, "zzz", "x").changed, false);
});

// ------------------------------------------------ 元信息

test("encodeMeta / decodeMeta round-trip", () => {
	const meta = { at: "2026-12-07T07:00:00.000Z", stage: "mastered", tags: ["tech", "ai"] };
	const text = `**alpha**\n\n${B.encodeMeta(meta)}`;
	assert.deepEqual(B.decodeMeta(text), meta);
});

test("decodeMeta maps the removed 'ignored' stage to mastered", () => {
	assert.equal(B.decodeMeta(`**alpha**\n\n%% rl:{"stage":"ignored"} %%`).stage, "mastered");
});

test("decodeMeta returns empty for missing or broken meta", () => {
	assert.deepEqual(B.decodeMeta("**alpha**"), {});
	assert.deepEqual(B.decodeMeta("%% rl:{bad json} %%"), {});
	assert.deepEqual(B.decodeMeta("%% rl:42 %%"), {});
});

test("decodeMeta drops invalid stage and non-string tags", () => {
	const meta = B.decodeMeta('%% rl:{"at":"x","stage":"weird","tags":["ok",3,null]} %%');
	assert.deepEqual(meta, { at: "x", tags: ["ok"] });
});

test("normalizeTag strips leading # and replaces spaces", () => {
	assert.equal(B.normalizeTag("  #machine learning "), "machine-learning");
	assert.equal(B.normalizeTag("a,b"), "a-b");
});

test("cardTextWithMeta keeps the body untouched and appends one meta line", () => {
	const c = card();
	const text = B.cardTextWithMeta(c, { at: "2026-12-07T00:00:00.000Z" });
	assert.ok(text.startsWith(C.cardMarkdown(c)));
	assert.equal(text.split("\n").filter((l) => l.startsWith("%%")).length, 1);
	// 解析回来:正文不丢,元信息也在
	assert.deepEqual(C.parseCardMarkdown(text), c);
	assert.equal(B.decodeMeta(text).at, "2026-12-07T00:00:00.000Z");
});

test("cardTextWithMeta writes no meta line for empty meta", () => {
	assert.equal(B.cardTextWithMeta(card(), {}), C.cardMarkdown(card()));
});

test("withStage / withTags do not mutate", () => {
	const meta = { at: "x", tags: ["a"] };
	assert.deepEqual(B.withStage(meta, "mastered"), { at: "x", tags: ["a"], stage: "mastered" });
	assert.deepEqual(B.withTags(meta, ["b", "#a", " "]), { at: "x", tags: ["a", "b"] });
	assert.deepEqual(meta, { at: "x", tags: ["a"] });
});

// ------------------------------------------------ 条目与查询

const docWith = (cards) => ({
	nodes: cards.map((c, i) => node(B.cardTextWithMeta(c.card, c.meta ?? {}), `n${i}`)),
	edges: [],
});

const entries = () =>
	B.entriesFromDoc(
		docWith([
			{ card: card({ word: "rigorous", meaning: "严谨的", source: "A" }), meta: { at: "2026-12-01T00:00:00.000Z", tags: ["tech"] } },
			{ card: card({ word: "unnerve", meaning: "使不安", source: "B", sentence: "It unnerved the whole team." }), meta: { at: "2026-12-03T00:00:00.000Z", stage: "mastered" } },
			{ card: card({ word: "jaggedness", meaning: "参差不齐", source: "A", sentence: "the jaggedness of the curve" }), meta: {} },
		])
	);

test("entriesFromDoc parses card + meta and skips non-word nodes", () => {
	const doc = {
		nodes: [node(B.cardTextWithMeta(card(), { at: "2026-12-07T00:00:00.000Z" }), "a"), node("没有词形的节点", "b")],
		edges: [],
	};
	const list = B.entriesFromDoc(doc);
	assert.equal(list.length, 1);
	assert.equal(list[0].word, "rigorous");
	assert.equal(list[0].nodeId, "a");
	assert.equal(list[0].meta.at, "2026-12-07T00:00:00.000Z");
});

test("entryKind classifies words and phrases by whitespace", () => {
	assert.equal(B.entryKind({ word: "rigorous" }), "word");
	assert.equal(B.entryKind({ word: "  offload  to an agent " }), "phrase");
});

test("queryEntries filters by kind (word / phrase)", () => {
	const list = [
		{ ...card({ word: "rigorous" }), meta: {} },
		{ ...card({ word: "offload to an agent" }), meta: {} },
	];
	assert.deepEqual(B.queryEntries(list, { kind: "word" }).map((e) => e.word), ["rigorous"]);
	assert.deepEqual(B.queryEntries(list, { kind: "phrase" }).map((e) => e.word), ["offload to an agent"]);
	assert.equal(B.queryEntries(list, { kind: "any" }).length, 2);
	assert.equal(B.queryEntries(list).length, 2);
});

test("countByKind counts words and phrases", () => {
	const list = [
		{ ...card({ word: "rigorous" }), meta: {} },
		{ ...card({ word: "offload to an agent" }), meta: {} },
		{ ...card({ word: "a healthy dose of skepticism" }), meta: {} },
	];
	assert.deepEqual(B.countByKind(list), { all: 3, word: 1, phrase: 2 });
});

test("queryEntries searches word, meaning, sentence, source and tags", () => {
	const list = entries();
	assert.deepEqual(B.queryEntries(list, { q: "RIGOR" }).map((e) => e.word), ["rigorous"]);
	assert.deepEqual(B.queryEntries(list, { q: "参差" }).map((e) => e.word), ["jaggedness"]);
	assert.deepEqual(B.queryEntries(list, { q: "curve" }).map((e) => e.word), ["jaggedness"]);
	assert.deepEqual(B.queryEntries(list, { q: "tech" }).map((e) => e.word), ["rigorous"]);
	assert.equal(B.queryEntries(list, { q: "不存在" }).length, 0);
});

test("queryEntries filters by stage ('all' hides mastered, 'any' does not filter)", () => {
	const list = entries();
	assert.equal(B.queryEntries(list, { stage: "all" }).length, 2);
	assert.deepEqual(B.queryEntries(list, { stage: "learning" }).map((e) => e.word), ["rigorous", "jaggedness"]);
	assert.deepEqual(B.queryEntries(list, { stage: "mastered" }).map((e) => e.word), ["unnerve"]);
	assert.equal(B.queryEntries(list, { stage: "any" }).length, 3);
});

test("queryEntries filters by source and tag", () => {
	const list = entries();
	assert.deepEqual(B.queryEntries(list, { source: "A" }).map((e) => e.word), ["rigorous", "jaggedness"]);
	assert.deepEqual(B.queryEntries(list, { source: "" }).length, 0);
	assert.deepEqual(B.queryEntries(list, { tag: "#tech" }).map((e) => e.word), ["rigorous"]);
});

test("queryEntries sorts by date desc, putting undated last", () => {
	const list = entries();
	assert.deepEqual(B.queryEntries(list, { stage: "any", sort: "added" }).map((e) => e.word), [
		"unnerve",
		"rigorous",
		"jaggedness",
	]);
});

test("queryEntries sorts by rank asc with unknown ranks last", () => {
	const list = entries();
	const rankOf = (w) => ({ rigorous: 7000, unnerve: 20000 })[w];
	assert.deepEqual(B.queryEntries(list, { stage: "any", sort: "rank", rankOf }).map((e) => e.word), [
		"rigorous",
		"unnerve",
		"jaggedness",
	]);
});

test("queryEntries sorts by word", () => {
	assert.deepEqual(B.queryEntries(entries(), { stage: "any", sort: "word" }).map((e) => e.word), [
		"jaggedness",
		"rigorous",
		"unnerve",
	]);
});

test("queryEntries does not mutate the input", () => {
	const list = entries();
	const before = list.map((e) => e.word);
	B.queryEntries(list, { sort: "word" });
	assert.deepEqual(list.map((e) => e.word), before);
});

test("countByStage counts all / learning / mastered", () => {
	const list = entries();
	assert.deepEqual(B.countByStage(list), { all: 3, learning: 2, mastered: 1 });
});

test("listSources counts by source", () => {
	const list = entries();
	assert.deepEqual(B.listSources(list), [
		{ source: "A", count: 2 },
		{ source: "B", count: 1 },
	]);
});

test("groupByDay groups by local day, newest first, undated last", () => {
	const groups = B.groupByDay(entries());
	assert.equal(groups.length, 3);
	assert.equal(groups[groups.length - 1].day, "");
	assert.equal(groups[groups.length - 1].items[0].word, "jaggedness");
	assert.ok(groups[0].day > groups[1].day);
});

test("dayKey handles missing and invalid dates", () => {
	assert.equal(B.dayKey(undefined), "");
	assert.equal(B.dayKey("not a date"), "");
	assert.match(B.dayKey("2026-12-07T07:00:00.000Z"), /^\d{4}-\d{2}-\d{2}$/);
});

test("paginate clamps page and reports totals", () => {
	const items = Array.from({ length: 250 }, (_, i) => i);
	const p1 = B.paginate(items, 1, 100);
	assert.equal(p1.items.length, 100);
	assert.equal(p1.pages, 3);
	assert.equal(p1.total, 250);
	assert.equal(B.paginate(items, 99, 100).page, 3);
	assert.equal(B.paginate(items, 0, 100).page, 1);
	assert.equal(B.paginate([], 1, 100).pages, 1);
	assert.equal(B.paginate(items, 1, 100).items[0], 0);
});

// ------------------------------------------------ 已掌握(合并自旧的「已掌握词汇」Canvas)

const docOf = (entries) => {
	let doc = { nodes: [], edges: [] };
	for (const { card: c, meta } of entries) {
		doc = C.addCardsToDoc(doc, [c]).doc;
		doc = C.setCardText(doc, c.word, B.cardTextWithMeta(c, meta ?? {})).doc;
	}
	return doc;
};

test("mastered stage round-trips and is hidden from 'all'", () => {
	const doc = docOf([
		{ card: card({ word: "rigorous" }) },
		{ card: card({ word: "unnerve" }) },
		{ card: card({ word: "jaggedness" }), meta: { stage: "mastered" } },
	]);
	const list = B.entriesFromDoc(doc);
	assert.equal(list.find((e) => e.word === "jaggedness").meta.stage, "mastered");
	assert.deepEqual(B.queryEntries(list, { stage: "all" }).map((e) => e.word).sort(), ["rigorous", "unnerve"]);
	assert.deepEqual(B.queryEntries(list, { stage: "mastered" }).map((e) => e.word), ["jaggedness"]);
	assert.deepEqual([...B.masteredWords(list)], ["jaggedness"]);
	assert.deepEqual([...B.bookWords(list)].sort(), ["rigorous", "unnerve"]);
});

test("mergeMasteredIntoBook marks existing words and adds missing ones as mastered", () => {
	const book = docOf([
		{ card: card({ word: "rigorous" }), meta: { at: "2026-12-01T00:00:00.000Z", tags: ["a"] } },
		{ card: card({ word: "unnerve" }) },
	]);
	const mastered = docOf([{ card: { word: "rigorous" } }, { card: { word: "ephemeral", meaning: "短暂的" } }]);
	const r = B.mergeMasteredIntoBook(book, mastered);
	assert.equal(r.updated, 1);
	assert.equal(r.added, 1);
	const list = B.entriesFromDoc(r.doc);
	const rig = list.find((e) => e.word === "rigorous");
	assert.equal(rig.meta.stage, "mastered");
	assert.equal(rig.meta.at, "2026-12-01T00:00:00.000Z"); // 保留原时间与标签
	assert.deepEqual(rig.meta.tags, ["a"]);
	assert.equal(rig.meaning, "严谨的"); // 保留生词本里的卡片内容
	const eph = list.find((e) => e.word === "ephemeral");
	assert.equal(eph.meta.stage, "mastered");
	assert.equal(eph.meaning, "短暂的");
	assert.equal(list.find((e) => e.word === "unnerve").meta.stage, undefined);
	// 再合并一次不会重复
	const again = B.mergeMasteredIntoBook(r.doc, mastered);
	assert.equal(again.added + again.updated, 0);
});

// ---------------------------------------------------------------- organizeByArticle

test("organizeByArticle regroups a flat canvas, is idempotent, keeps meta", async () => {
	const C = await loadModule("canvas.ts");
	const flat = C.addCardsToDoc(
		{ nodes: [], edges: [] },
		[
			{ word: "alpha", source: "Art A", sentence: "alpha one." },
			{ word: "beta", source: "Art A" },
			{ word: "gamma", source: "Missing" },
			{ word: "delta" },
		],
		{ textOf: (c) => B.cardTextWithMeta(c, { at: "2026-01-01T00:00:00.000Z", stage: "mastered" }) }
	).doc;
	const resolve = (source) => (source === "Art A" ? { path: "Dir/Art A.md", vault: "V" } : null);
	const r = B.organizeByArticle(flat, resolve);
	assert.equal(r.moved, 2);
	assert.equal(r.doc.edges.length, 2);
	assert.equal(r.doc.nodes.filter((n) => n.type === "group").length, 1);
	const entries = B.entriesFromDoc(r.doc);
	const alpha = entries.find((e) => e.word === "alpha");
	assert.equal(alpha.sourcePath, "Dir/Art A.md");
	assert.equal(alpha.meta.stage, "mastered");
	assert.equal(alpha.meta.at, "2026-01-01T00:00:00.000Z");
	assert.equal(entries.length, 4);
	// 幂等
	const again = B.organizeByArticle(r.doc, resolve);
	assert.equal(again.doc.nodes.length, r.doc.nodes.length);
	assert.equal(again.doc.edges.length, 2);
});

test("recolorByStage recolors default colors by stage but keeps manual colors", async () => {
	const C2 = await loadModule("canvas.ts");
	const mk = (word, stage, color) => ({
		id: word, type: "text", x: 0, y: 0, width: 1, height: 1, color,
		text: B.cardTextWithMeta({ word }, { stage }),
	});
	const doc = {
		nodes: [mk("a", "mastered", "4"), mk("b", "learning", "4"), mk("c", "mastered", "1"), mk("d", undefined, undefined), mk("e", "mastered", undefined)],
		edges: [],
	};
	const r = B.recolorByStage(doc);
	const by = Object.fromEntries(r.doc.nodes.map((n) => [n.id, n.color]));
	assert.equal(by.a, "6");
	assert.equal(by.b, "4");
	assert.equal(by.c, "1"); // 手动颜色不动
	assert.equal(by.d, "4"); // 没颜色、没阶段 -> 学习中
	assert.equal(by.e, "6"); // 没颜色、已掌握
	assert.equal(r.count, 3);
	assert.equal(B.recolorByStage(r.doc).count, 0); // 幂等
	void C2;
});

test("anki sync info round-trips and withAnki does not mutate", () => {
	const meta = { at: "2026-12-07T00:00:00.000Z", stage: "mastered" };
	const anki = { id: "1700000000000", key: "rl1234abcd", hash: "deadbeef", at: "2026-12-08T00:00:00.000Z" };
	const next = B.withAnki(meta, anki);
	assert.deepEqual(next.anki, anki);
	assert.equal(meta.anki, undefined);
	const text = `**alpha**\n\n${B.encodeMeta(next)}`;
	assert.deepEqual(B.decodeMeta(text), { ...meta, anki });
	assert.equal(B.isEmptyMeta({ anki }), false);
	// 不完整的 anki 信息整段丢弃
	assert.deepEqual(B.decodeMeta(`**alpha**\n\n%% rl:{"anki":{"id":"1"}} %%`), {});
});
