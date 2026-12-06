import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const C = await loadModule("article/chunk.ts");

test("hashText is stable and differs for different text", () => {
	assert.equal(C.hashText("hello"), C.hashText("hello"));
	assert.notEqual(C.hashText("hello"), C.hashText("hello!"));
	assert.match(C.hashText("x"), /^[0-9a-f]{8}$/);
});

test("countWords counts whitespace-separated tokens", () => {
	assert.equal(C.countWords("one two three"), 3);
	assert.equal(C.countWords("  "), 0);
	assert.equal(C.countWords("a\nb\tc"), 3);
});

test("normalizeToParagraphs strips frontmatter", () => {
	const md = `---\ntitle: "X"\ntags: [a, b]\n---\nHello world.`;
	assert.deepEqual(C.normalizeToParagraphs(md), ["Hello world."]);
});

test("normalizeToParagraphs turns markdown links into plain text", () => {
	const md = `Another thing that's crazy is how normal the [slow takeoff](https://example.com/x) feels.`;
	const out = C.normalizeToParagraphs(md);
	assert.equal(out.length, 1);
	assert.ok(out[0].includes("the slow takeoff feels"));
	assert.ok(!out[0].includes("http"));
	assert.ok(!out[0].includes("]("));
});

test("normalizeToParagraphs strips images, headings, quotes, lists, emphasis", () => {
	const md = [
		"## Heading Here",
		"",
		"> quoted text here",
		"",
		"- item one",
		"- item two",
		"",
		"Some **bold** and *italic* and `code` words.",
		"",
		"![alt text](img.png)",
	].join("\n");
	const out = C.normalizeToParagraphs(md);
	const joined = out.join(" ");
	assert.ok(joined.includes("Heading Here"));
	assert.ok(joined.includes("quoted text here"));
	assert.ok(joined.includes("item one"));
	assert.ok(joined.includes("Some bold and italic and code words."));
	assert.ok(joined.includes("alt text"));
	assert.ok(!joined.includes("**"));
	assert.ok(!joined.includes("##"));
});

test("normalizeToParagraphs drops code fences and symbol-only paragraphs", () => {
	const md = "Intro text.\n\n```js\nconst x = 1;\n```\n\n---\n\nAfter text.";
	const out = C.normalizeToParagraphs(md);
	assert.ok(!out.join(" ").includes("const x"));
	assert.ok(out.some((p) => p.includes("Intro text.")));
	assert.ok(out.some((p) => p.includes("After text.")));
});

test("normalizeToParagraphs merges wrapped lines within a paragraph", () => {
	const md = "line one\nline two\nline three";
	assert.deepEqual(C.normalizeToParagraphs(md), ["line one line two line three"]);
});

test("chunkParagraphs respects target word count", () => {
	const paras = Array.from({ length: 20 }, (_, i) => `word `.repeat(50) + `p${i}`);
	const chunks = C.chunkParagraphs(paras, 200);
	assert.ok(chunks.length >= 4, `expected several chunks, got ${chunks.length}`);
	for (const c of chunks) assert.ok(c.words <= 250, `chunk too big: ${c.words}`);
});

test("chunkParagraphs keeps paragraph boundaries and continuity", () => {
	const paras = ["a a a a", "b b b b", "c c c c"];
	const chunks = C.chunkParagraphs(paras, 4);
	// 所有段落都应被覆盖且不重复
	const all = chunks.flatMap((c) => c.paragraphs);
	assert.deepEqual(all, paras);
	// paraStart/paraEnd 连续
	assert.equal(chunks[0].paraStart, 0);
	assert.equal(chunks[chunks.length - 1].paraEnd, paras.length);
});

test("chunkParagraphs splits oversized single paragraph", () => {
	const huge = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} has several words in it.`).join(" ");
	const chunks = C.chunkParagraphs([huge], 200);
	assert.ok(chunks.length > 1, "oversized paragraph should be split");
	for (const c of chunks) assert.ok(c.words <= 260, `chunk too big: ${c.words}`);
});

test("chunk hash changes when content changes", () => {
	const a = C.chunkParagraphs(["same text here"], 100);
	const b = C.chunkParagraphs(["same text here!"], 100);
	assert.notEqual(a[0].hash, b[0].hash);
});

test("chunkMarkdown end-to-end", () => {
	const md = `---\ntitle: t\n---\n# Title\n\nFirst [para](u) here.\n\nSecond para here.`;
	const chunks = C.chunkMarkdown(md, 100);
	assert.ok(chunks.length >= 1);
	assert.ok(chunks[0].text.includes("First para here."));
});

test("countArticleWords ignores frontmatter and markup", () => {
	const md = `---\ntitle: t\n---\nOne two [three](u) four.`;
	assert.equal(C.countArticleWords(md), 4);
});
