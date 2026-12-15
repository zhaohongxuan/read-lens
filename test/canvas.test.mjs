import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const C = await loadModule("canvas.ts");

const empty = () => ({ nodes: [], edges: [] });

test("cardMarkdown renders word, phonetic, pos, meaning, quote, source", () => {
	const md = C.cardMarkdown({
		word: "rigorous",
		phonetic: "ˈrɪɡərəs",
		pos: "adj",
		meaning: "严谨的",
		sentence: "A rigorous approach.",
		source: "MyNote",
	});
	assert.ok(md.startsWith("**rigorous** / ˈrɪɡərəs /"));
	assert.ok(md.includes("*adj* 严谨的"));
	assert.ok(md.includes("> A rigorous approach."));
	assert.ok(md.includes("— [[MyNote]]"));
});

test("wordFromNodeText extracts the bolded word", () => {
	assert.equal(C.wordFromNodeText("**Rigorous** / x /"), "rigorous");
	assert.equal(C.wordFromNodeText("no bold here"), null);
});

test("addCardsToDoc adds new cards and skips duplicates", () => {
	const doc = { nodes: [], edges: [] };
	const r1 = C.addCardsToDoc(doc, [{ word: "alpha" }, { word: "beta" }]);
	assert.equal(r1.added.length, 2);
	assert.equal(r1.doc.nodes.length, 2);

	// 再加,alpha 已存在 -> 只加 gamma
	const r2 = C.addCardsToDoc(r1.doc, [{ word: "alpha" }, { word: "gamma" }]);
	assert.equal(r2.added.length, 1);
	assert.equal(r2.added[0].word, "gamma");
	assert.equal(r2.doc.nodes.length, 3);
});

test("addCardsToDoc is case-insensitive for de-dup", () => {
	const doc = { nodes: [], edges: [] };
	const r1 = C.addCardsToDoc(doc, [{ word: "Alpha" }]);
	const r2 = C.addCardsToDoc(r1.doc, [{ word: "alpha" }]);
	assert.equal(r2.added.length, 0);
});

test("nextFreeSlot does not overlap existing nodes", () => {
	const doc = {
		nodes: [
			{ id: "1", type: "text", text: "**a**", x: 0, y: 0, width: C.CARD_W, height: C.CARD_H },
		],
		edges: [],
	};
	const slot = C.nextFreeSlot(doc);
	const overlapsFirst =
		slot.x === 0 && slot.y === 0;
	assert.equal(overlapsFirst, false, "should not reuse the first slot");
});

test("parseCanvas tolerates empty and broken json", () => {
	assert.deepEqual(C.parseCanvas(""), { nodes: [], edges: [] });
	assert.deepEqual(C.parseCanvas("{bad json"), { nodes: [], edges: [] });
	const ok = C.parseCanvas(JSON.stringify({ nodes: [{ id: "1" }], edges: [] }));
	assert.equal(ok.nodes.length, 1);
});

test("grid layout places cards left-to-right then wraps", () => {
	const doc = { nodes: [], edges: [] };
	// cols 默认 4
	let cur = doc;
	for (let i = 0; i < 5; i++) cur = C.addCardsToDoc(cur, [{ word: "w" + i }]).doc;
	const xs = cur.nodes.map((n) => n.x);
	const ys = cur.nodes.map((n) => n.y);
	// 前 4 个同一行(y 相同),第 5 个换行(y 更大)
	assert.equal(ys[0], ys[3]);
	assert.ok(ys[4] > ys[0]);
});

// ---------------------------------------------------------------- 按文章分组 / 双链

const mk = (word, path = "Notes/Article One.md") => ({
	word,
	sentence: `A sentence with ${word} (see note).`,
	source: "Article One",
	sourcePath: path,
	vault: "My Vault",
});

test("cardMarkdown with sourcePath writes alias wikilink and locate link; parse round-trips", () => {
	const md = C.cardMarkdown(mk("rigorous"));
	assert.ok(md.includes("— [[Notes/Article One|Article One]]"));
	assert.ok(md.includes("[↗ 定位原句](obsidian://read-lens?file=Notes%2FArticle%20One.md&q="));
	assert.ok(md.includes("vault=My%20Vault"));
	// 括号被转义,不会截断 markdown 链接
	assert.ok(!/q=[^)]*\(/.test(md.split("\n").at(-1)));
	const back = C.parseCardMarkdown(md);
	assert.equal(back.source, "Article One");
	assert.equal(back.sourcePath, "Notes/Article One.md");
	assert.equal(back.vault, "My Vault");
	assert.equal(back.sentence, "A sentence with rigorous (see note).");
});

test("legacy [[name]] source still parses without sourcePath", () => {
	const back = C.parseCardMarkdown("**foo**\n\n— [[Some Note]]");
	assert.equal(back.source, "Some Note");
	assert.equal(back.sourcePath, undefined);
});

test("addCardsToDoc groups cards by article with an article node and edges", () => {
	const r = C.addCardsToDoc(empty(), [mk("alpha"), mk("beta"), mk("gamma"), mk("delta", "Other.md")]);
	const groups = r.doc.nodes.filter((n) => n.type === "group");
	assert.equal(groups.length, 2);
	const arts = r.doc.nodes.filter((n) => n.id.startsWith("rl-art-"));
	assert.equal(arts.length, 2);
	assert.ok(arts[0].text.includes("[[Notes/Article One|Article One]]"));
	assert.equal(r.doc.edges.length, 4);
	for (const e of r.doc.edges) assert.ok(e.fromNode.startsWith("rl-art-"));
	// 词卡颜色:学习中
	assert.ok(r.doc.nodes.filter((n) => n.type === "text" && !n.id.startsWith("rl-art-")).every((n) => n.color === "4"));
});

test("article groups never overlap and contain their cards", () => {
	const cards = [];
	for (let i = 0; i < 9; i++) cards.push(mk(`w${i}`));
	for (let i = 0; i < 5; i++) cards.push(mk(`v${i}`, "B.md"));
	const doc = C.addCardsToDoc(empty(), cards).doc;
	const boxes = doc.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, w: n.width, h: n.height, g: n.type === "group" }));
	for (let i = 0; i < boxes.length; i++) {
		for (let j = i + 1; j < boxes.length; j++) {
			const a = boxes[i], b = boxes[j];
			if (a.g !== b.g) continue; // 组与组、卡与卡互不重叠;卡在组里是正常的
			const overlap = !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
			assert.equal(overlap, false, `${a.id} overlaps ${b.id}`);
		}
	}
	const g = doc.nodes.find((n) => n.type === "group" && n.label === "Article One");
	const inside = doc.nodes.filter((n) => n.type === "text" && n.x >= g.x && n.x + n.width <= g.x + g.width && n.y >= g.y && n.y + n.height <= g.y + g.height);
	assert.equal(inside.length, 9 + 1); // 9 词 + 文章节点
});

test("cards without sourcePath stay in the flat grid with no edges", () => {
	const r = C.addCardsToDoc(empty(), [{ word: "plain" }]);
	assert.equal(r.doc.edges.length, 0);
	assert.equal(r.doc.nodes.length, 1);
	assert.ok(r.doc.nodes[0].x < C.GROUP_X0);
});

test("removing all words of an article removes its article node and group", () => {
	const doc = C.addCardsToDoc(empty(), [mk("alpha"), mk("beta")]).doc;
	const r1 = C.removeWordsFromDoc(doc, ["alpha"]);
	assert.equal(r1.doc.edges.length, 1);
	assert.ok(r1.doc.nodes.some((n) => n.id.startsWith("rl-art-")));
	const r2 = C.removeWordsFromDoc(r1.doc, ["beta"]);
	assert.equal(r2.doc.nodes.length, 0);
	assert.equal(r2.doc.edges.length, 0);
});

test("setCardText can recolor / clear color", () => {
	const doc = C.addCardsToDoc(empty(), [{ word: "alpha" }]).doc;
	assert.equal(C.setCardText(doc, "alpha", "**alpha**", { color: "6" }).doc.nodes[0].color, "6");
	assert.equal(C.setCardText(doc, "alpha", "**alpha**", { color: null }).doc.nodes[0].color, undefined);
});

test("phrase card keeps explanation and original sentence (round-trip)", () => {
	const card = {
		word: "offload to an agent",
		meaning: "把…交给智能体处理",
		sentence: "It's easy to offload anything to an agent.",
		source: "Note",
		sourcePath: "Resources/readlens/Note.md",
	};
	const back = C.parseCardMarkdown(C.cardMarkdown(card));
	assert.equal(back.word, "offload to an agent");
	assert.equal(back.meaning, "把…交给智能体处理");
	assert.equal(back.sentence, "It's easy to offload anything to an agent.");
	assert.equal(back.source, "Note");
	assert.equal(back.sourcePath, "Resources/readlens/Note.md");
});

test("addCardsToDoc dedupes phrases case-insensitively", () => {
	// 词组入库前会先把空白压成单个空格(见 addArticlePhraseToCanvas),这里按同样规则比较
	const r1 = C.addCardsToDoc(empty(), [{ word: "offload to an agent" }]);
	assert.equal(r1.added.length, 1);
	const r2 = C.addCardsToDoc(r1.doc, [{ word: "Offload To An Agent" }]);
	assert.equal(r2.added.length, 0);
	assert.equal(r2.doc.nodes.length, r1.doc.nodes.length);
});
