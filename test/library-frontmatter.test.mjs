import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const F = await loadModule("library/frontmatter.ts");

test("stripFrontmatter removes the block", () => {
	assert.equal(F.stripFrontmatter("---\na: 1\n---\nHello"), "Hello");
	assert.equal(F.stripFrontmatter("No fm here"), "No fm here");
});

test("frontmatterBlock returns raw block or null", () => {
	assert.equal(F.frontmatterBlock("---\na: 1\n---\nX"), "a: 1");
	assert.equal(F.frontmatterBlock("X"), null);
});

test("parseFrontmatter reads scalars", () => {
	const fm = F.parseFrontmatter(`---\ntitle: My Note\nauthor: "Jane Doe"\n---\nbody`);
	assert.equal(fm.title, "My Note");
	assert.equal(fm.author, "Jane Doe");
});

test("parseFrontmatter unquotes single quotes", () => {
	const fm = F.parseFrontmatter(`---\nurl: 'https://x.com/a'\n---\n`);
	assert.equal(fm.url, "https://x.com/a");
});

test("parseFrontmatter reads simple lists into comma string", () => {
	const fm = F.parseFrontmatter(`---\ntags:\n  - reading\n  - english\n---\nbody`);
	assert.equal(fm.tags, "reading, english");
});

test("parseFrontmatter keeps a scalar after a list key", () => {
	const fm = F.parseFrontmatter(`---\ntags:\n  - a\ntitle: T\n---\n`);
	assert.equal(fm.tags, "a");
	assert.equal(fm.title, "T");
});

test("parseFrontmatter returns empty for no frontmatter", () => {
	assert.deepEqual(F.parseFrontmatter("just body"), {});
	assert.deepEqual(F.parseFrontmatter(""), {});
});

test("parseFrontmatter ignores indented nested keys", () => {
	const fm = F.parseFrontmatter(`---\ntop: 1\n  nested: 2\n---\n`);
	assert.equal(fm.top, "1");
	assert.equal(fm.nested, undefined);
});

test("getField is case-insensitive and tries candidates", () => {
	const fm = { Title: "T", source: "S" };
	assert.equal(F.getField(fm, "title"), "T");
	assert.equal(F.getField(fm, "url", "source"), "S");
	assert.equal(F.getField(fm, "missing"), undefined);
});

test("getField skips empty values", () => {
	assert.equal(F.getField({ cover: "   " }, "cover", "banner"), undefined);
});

test("getField handles keys with dashes/underscores", () => {
	const fm = F.parseFrontmatter(`---\ndoc_type: hypothesis\n---\n`);
	assert.equal(fm.doc_type, "hypothesis");
	assert.equal(F.getField(fm, "doc_type"), "hypothesis");
});

test("getField tolerates non-string values (Obsidian metadataCache)", () => {
	assert.equal(F.getField({ tags: ["a", "b"] }, "tags"), "a, b");
	assert.equal(F.getField({ published: 2025 }, "published"), "2025");
	assert.equal(F.getField({ draft: false }, "draft"), "false");
});

test("getField skips objects and nulls without throwing", () => {
	assert.equal(F.getField({ author: { name: "x" } }, "author"), undefined);
	assert.equal(F.getField({ author: null }, "author"), undefined);
	assert.equal(F.getField({ author: undefined }, "author"), undefined);
});

test("getField survives null/undefined frontmatter", () => {
	assert.equal(F.getField(null, "title"), undefined);
	assert.equal(F.getField(undefined, "title"), undefined);
});

test("getField picks first candidate that has a usable value", () => {
	assert.equal(F.getField({ cover: "", banner: "b.png" }, "cover", "banner"), "b.png");
});
