import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const M = await loadModule("library/meta.ts");

const clipping = `---
doc_type: hypothesis-highlights
url: 'https://coolshell.cn/articles/21672.html'
tags:
  - article
  - architecture
---

# 我做系统架构的一些原则 | 酷 壳 - CoolShell

## Metadata
- Author: [coolshell.cn]()
- Title: 我做系统架构的一些原则 | 酷 壳 - CoolShell
- Reference: https://coolshell.cn/articles/21672.html

Some English body text here for word counting purposes.
`;

test("extractMeta prefers frontmatter title", () => {
	const md = `---\ntitle: FM Title\n---\n# Heading Title\n\nbody`;
	assert.equal(M.extractMeta(md).title, "FM Title");
});

test("extractMeta falls back to first heading", () => {
	const md = `# Heading Title\n\nbody text`;
	assert.equal(M.extractMeta(md).title, "Heading Title");
});

test("extractMeta falls back to filename", () => {
	const r = M.extractMeta("no title here", { path: "Notes/My Note.md" });
	assert.equal(r.title, "My Note");
});

test("extractMeta cleans markdown from heading", () => {
	const md = `# **Bold** and [link](http://x.com) title`;
	assert.equal(M.extractMeta(md).title, "Bold and link title");
});

test("extractMeta reads frontmatter author", () => {
	const md = `---\nauthor: Jane Doe\n---\nbody`;
	assert.equal(M.extractMeta(md).author, "Jane Doe");
});

test("extractMeta reads author from metadata line", () => {
	assert.equal(M.extractMeta(clipping).author, "coolshell.cn");
});

test("extractMeta reads frontmatter source/url", () => {
	const md = `---\nurl: https://a.com/x\n---\nbody`;
	assert.equal(M.extractMeta(md).source, "https://a.com/x");
});

test("extractMeta falls back to Reference line", () => {
	const md = `## Metadata\n- Reference: https://b.com/y\n`;
	assert.equal(M.extractMeta(md).source, "https://b.com/y");
});

test("extractMeta falls back to first url in body", () => {
	const md = `See https://c.com/z for details.`;
	assert.equal(M.extractMeta(md).source, "https://c.com/z");
});

test("extractMeta handles clipping sample end-to-end", () => {
	const r = M.extractMeta(clipping, { path: "Resources/Clippings/x.md" });
	assert.equal(r.title, "我做系统架构的一些原则 | 酷 壳 - CoolShell");
	assert.equal(r.author, "coolshell.cn");
	assert.equal(r.source, "https://coolshell.cn/articles/21672.html");
	assert.ok(r.words > 0);
});

test("extractMeta counts words ignoring frontmatter", () => {
	const md = `---\ntitle: T\n---\none two three four five`;
	assert.equal(M.extractMeta(md).words, 5);
});

test("extractMeta accepts pre-parsed frontmatter", () => {
	const r = M.extractMeta("body", { frontmatter: { title: "Pre", author: "A" } });
	assert.equal(r.title, "Pre");
	assert.equal(r.author, "A");
});

test("extractMeta returns undefined author/source when absent", () => {
	const r = M.extractMeta("just plain text");
	assert.equal(r.author, undefined);
	assert.equal(r.source, undefined);
});

test("extractMeta handles empty input", () => {
	const r = M.extractMeta("");
	assert.equal(r.title, "未命名");
	assert.equal(r.words, 0);
});

test("titleFromPath strips extension and folders", () => {
	assert.equal(M.titleFromPath("a/b/c.md"), "c");
	assert.equal(M.titleFromPath("a/b/c.MD"), "c");
	assert.equal(M.titleFromPath("noext"), "noext");
});

test("extractMeta skips structural headings like References", () => {
	const md = `## References\n- [a](http://x.com)\n\n# Real Title\n\nbody`;
	assert.equal(M.extractMeta(md).title, "Real Title");
});

test("extractMeta prefers H1 over earlier H2", () => {
	const md = `## Some Section\n\n# Actual Title\n\nbody`;
	assert.equal(M.extractMeta(md).title, "Actual Title");
});

test("extractMeta uses H2 when no H1 and it is not structural", () => {
	const md = `## A Real Section Title\n\nbody`;
	assert.equal(M.extractMeta(md).title, "A Real Section Title");
});

test("extractMeta ignores structural H2 entirely", () => {
	const md = `## References\n\n## Metadata\n\nbody text only`;
	// 没有可用标题 -> 退回文件名
	assert.equal(M.extractMeta(md, { path: "a/Note.md" }).title, "Note");
});

test("extractMeta skips Chinese structural headings", () => {
	const md = `## 参考\n\n# 真正的标题\n`;
	assert.equal(M.extractMeta(md).title, "真正的标题");
});

test("extractMeta reads published / created from frontmatter", () => {
	const md = `---\ntitle: T\npublished: 2026-11-17\ncreated: 2026-12-09\n---\nbody`;
	const r = M.extractMeta(md);
	assert.equal(r.published, "2026-11-17");
	assert.equal(r.created, "2026-12-09");
});

test("extractMeta falls back to raw frontmatter when a value is not a string", () => {
	const md = `---\ntitle: T\npublished: 2026-11-17\ncreated: 2026-12-09\n---\nbody`;
	// 模拟 Obsidian 缓存:日期被解析成对象,getField 取不到
	const r = M.extractMeta(md, { frontmatter: { title: "T", published: new Date("2026-11-17"), created: {} } });
	assert.equal(r.published, "2026-11-17");
	assert.equal(r.created, "2026-12-09");
});

test("extractMeta has no times when frontmatter lacks them", () => {
	const r = M.extractMeta(`---\ntitle: T\n---\nbody`);
	assert.equal(r.published, undefined);
	assert.equal(r.created, undefined);
});

test("bodyHasHeading detects an H1 / H2 equal to the title", () => {
	assert.equal(M.bodyHasHeading("# Same Title\n\nbody", "Same Title"), true);
	assert.equal(M.bodyHasHeading("## same title\n\nbody", "Same Title"), true);
	assert.equal(M.bodyHasHeading("---\ntitle: Same Title\n---\n# Same Title\n\nbody", "Same Title"), true);
	assert.equal(M.bodyHasHeading("# Other\n\nbody", "Same Title"), false);
	assert.equal(M.bodyHasHeading("no heading", "Same Title"), false);
});

test("bodyHasHeading ignores a same-named heading that appears later in the body", () => {
	const md = `![cover](x.png)\n\nFirst paragraph.\n\n## Same Title\n\nmore`;
	assert.equal(M.bodyHasHeading(md, "Same Title"), false);
});

test("bodyHasHeading allows images / comments before the leading heading", () => {
	assert.equal(M.bodyHasHeading(`![cover](x.png)\n\n# Same Title\n\nbody`, "Same Title"), true);
	assert.equal(M.bodyHasHeading(`<!-- note -->\n## Same Title\n\nbody`, "Same Title"), true);
});
