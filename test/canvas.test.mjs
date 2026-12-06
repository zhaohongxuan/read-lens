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
