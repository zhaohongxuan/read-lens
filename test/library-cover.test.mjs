import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const C = await loadModule("library/cover.ts");

test("isNoiseImage flags icons, avatars, emoji, tracking pixels", () => {
	for (const u of [
		"https://h5.sinaimg.cn/upload/timeline_card_small_weibo_default.png",
		"https://x.com/assets/avatar.png",
		"https://x.com/emoji/smile.png",
		"https://x.com/favicon.ico",
		"https://x.com/logo.svg",
		"data:image/png;base64,AAA",
		"https://x.com/pixel.gif",
		"https://x.com/1x1.png",
	]) {
		assert.equal(C.isNoiseImage(u), true, `should be noise: ${u}`);
	}
});

test("isNoiseImage allows real photos", () => {
	for (const u of [
		"https://www.ruanyifeng.com/blogimg/asset/2017/bg2017042401.jpg",
		"attachments/cover.png",
		"https://example.com/hero.webp",
	]) {
		assert.equal(C.isNoiseImage(u), false, `should NOT be noise: ${u}`);
	}
});

test("isNoiseImage treats empty as noise", () => {
	assert.equal(C.isNoiseImage(""), true);
	assert.equal(C.isNoiseImage("   "), true);
});

test("extractImages finds markdown images", () => {
	const md = `text ![alt](https://x.com/a.png) more ![](https://x.com/b.jpg)`;
	assert.deepEqual(C.extractImages(md), ["https://x.com/a.png", "https://x.com/b.jpg"]);
});

test("extractImages finds html images", () => {
	const md = `<img src="https://x.com/c.png" width="10">`;
	assert.deepEqual(C.extractImages(md), ["https://x.com/c.png"]);
});

test("extractImages handles title in link and angle brackets", () => {
	const md = `![a](<https://x.com/d.png> "title")`;
	assert.deepEqual(C.extractImages(md), ["https://x.com/d.png"]);
});

test("extractImages ignores frontmatter images", () => {
	const md = `---\ncover: https://x.com/fm.png\n---\n![](https://x.com/body.png)`;
	assert.deepEqual(C.extractImages(md), ["https://x.com/body.png"]);
});

test("extractImages de-dupes", () => {
	const md = `![](a.png) ![](a.png) ![](b.png)`;
	assert.deepEqual(C.extractImages(md), ["a.png", "b.png"]);
});

test("pickCover prefers manual cover", () => {
	const md = `---\ncover: https://x.com/fm.png\n---\n![](https://x.com/body.png)`;
	const r = C.pickCover(md, { manual: "https://x.com/manual.png" });
	assert.equal(r.source, "manual");
	assert.equal(r.url, "https://x.com/manual.png");
});

test("pickCover falls back to frontmatter", () => {
	const md = `---\ncover: https://x.com/fm.png\n---\n![](https://x.com/body.png)`;
	const r = C.pickCover(md);
	assert.equal(r.source, "frontmatter");
	assert.equal(r.url, "https://x.com/fm.png");
});

test("pickCover accepts banner/image/thumbnail fields", () => {
	for (const key of ["banner", "image", "thumbnail"]) {
		const md = `---\n${key}: https://x.com/${key}.png\n---\n`;
		const r = C.pickCover(md);
		assert.equal(r.source, "frontmatter", key);
	}
});

test("pickCover uses first non-noise body image", () => {
	const md = `![](https://x.com/icon.png)\n![](https://x.com/real.jpg)`;
	const r = C.pickCover(md);
	assert.equal(r.source, "body");
	assert.equal(r.url, "https://x.com/real.jpg");
});

test("pickCover returns none when only noise images", () => {
	const md = `![](https://x.com/avatar.png)\n![](https://x.com/emoji.png)`;
	assert.deepEqual(C.pickCover(md), { source: "none" });
});

test("pickCover returns none for no images", () => {
	assert.deepEqual(C.pickCover("just text"), { source: "none" });
});

test("pickCover skips noise frontmatter cover", () => {
	const md = `---\ncover: https://x.com/logo.svg\n---\n![](https://x.com/real.jpg)`;
	const r = C.pickCover(md);
	assert.equal(r.source, "body");
});

test("pickCover accepts pre-parsed frontmatter", () => {
	const r = C.pickCover("body", { frontmatter: { cover: "https://x.com/p.png" } });
	assert.equal(r.source, "frontmatter");
});

test("fallbackCover is deterministic per title", () => {
	const a = C.fallbackCover("Hello World");
	const b = C.fallbackCover("Hello World");
	assert.deepEqual(a, b);
});

test("fallbackCover differs across titles", () => {
	const colors = new Set();
	for (let i = 0; i < 30; i++) colors.add(C.fallbackCover(`title ${i}`).from);
	assert.ok(colors.size > 3, "should spread across gradients");
});

test("fallbackCover takes uppercase initial for latin", () => {
	assert.equal(C.fallbackCover("critical thinking").initial, "C");
});

test("fallbackCover takes first char for CJK", () => {
	assert.equal(C.fallbackCover("系统架构原则").initial, "系");
});

test("fallbackCover handles empty title", () => {
	const r = C.fallbackCover("");
	assert.equal(r.initial, "?");
	assert.ok(r.from && r.to);
});

test("fallbackCover skips leading markdown markers", () => {
	assert.equal(C.fallbackCover("## Heading").initial, "H");
});
