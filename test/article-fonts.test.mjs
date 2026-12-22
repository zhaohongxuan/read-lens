// 文章字体预设的纯逻辑单测 + 「预设 id 与 styles.css 里的规则一致」的核对。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadModule } from "./helper.mjs";

const F = await loadModule("article/fonts.ts");
const CSS = fs.readFileSync(new URL("../styles.css", import.meta.url), "utf8");

test("预设:id 唯一且 CSS 安全,显示名非空且不重复,默认项在最前", () => {
	const ids = F.ARTICLE_FONTS.map((f) => f.id);
	const labels = F.ARTICLE_FONTS.map((f) => f.label);
	assert.equal(new Set(ids).size, ids.length, "id 有重复");
	assert.equal(new Set(labels).size, labels.length, "显示名有重复");
	for (const f of F.ARTICLE_FONTS) {
		assert.match(f.id, /^[a-z][a-z0-9-]*$/, `id 不是 CSS 安全的:${f.id}`);
		assert.ok(f.label.trim().length > 0, `${f.id} 没有显示名`);
	}
	assert.equal(ids[0], F.DEFAULT_ARTICLE_FONT);
	assert.equal(F.DEFAULT_ARTICLE_FONT, "theme");
	// 不再用「无衬线 / 衬线」当显示名
	for (const l of labels) assert.ok(!/^(无衬线|衬线)$/.test(l), `显示名还是类别名:${l}`);
});

test("styles.css:每个预设都有一条规则,没有多余的规则", () => {
	const inCss = new Set([...CSS.matchAll(/read-lens-article--font-([a-z0-9-]+)/g)].map((m) => m[1]));
	const inTs = F.ARTICLE_FONTS.filter((f) => f.id !== F.DEFAULT_ARTICLE_FONT).map((f) => f.id);
	assert.deepEqual([...inCss].sort(), inTs.sort());
});

test("styles.css:每条规则都设了 font-family,且以通用字体族收尾", () => {
	for (const f of F.ARTICLE_FONTS) {
		if (f.id === F.DEFAULT_ARTICLE_FONT) continue;
		const re = new RegExp(`\\.${F.fontClass(f.id)} [^{]*\\{([^}]*)\\}`);
		const m = re.exec(CSS);
		assert.ok(m, `${f.id} 的规则不存在`);
		const fam = /font-family:\s*([^;]+);/.exec(m[1]);
		assert.ok(fam, `${f.id} 的规则没有 font-family`);
		assert.match(fam[1].trim(), /(sans-serif|serif)$/, `${f.id} 的字体栈没有以通用字体族收尾`);
		// 字体栈里第一个名字必须出现在显示名里(SF Pro 用的是 system-ui 关键字,单列)
		if (f.id !== "sf") {
			const first = fam[1].split(",")[0].trim().replace(/^"|"$/g, "");
			assert.ok(f.label.includes(first), `${f.id} 的显示名「${f.label}」与字体栈首项「${first}」对不上`);
		}
	}
	// 跟随主题:不能有 font-family 规则
	assert.equal(CSS.includes(`.${F.fontClass("theme")}`), false);
});

test("normalizeFontId:认识的原样返回,不认识的与空的回落到默认,旧版 id 并入具名预设", () => {
	assert.equal(F.normalizeFontId("georgia"), "georgia");
	assert.equal(F.normalizeFontId("theme"), "theme");
	assert.equal(F.normalizeFontId("sans"), "sf");
	assert.equal(F.normalizeFontId("serif"), "georgia");
	assert.equal(F.normalizeFontId("Comic Sans"), F.DEFAULT_ARTICLE_FONT);
	assert.equal(F.normalizeFontId(""), F.DEFAULT_ARTICLE_FONT);
	assert.equal(F.normalizeFontId(undefined), F.DEFAULT_ARTICLE_FONT);
	assert.equal(F.normalizeFontId(null), F.DEFAULT_ARTICLE_FONT);
	assert.equal(F.normalizeFontId(42), F.DEFAULT_ARTICLE_FONT);
	// 旧版 id 的映射目标必须存在
	for (const id of ["sf", "georgia"]) {
		assert.ok(F.ARTICLE_FONTS.some((f) => f.id === id));
	}
	assert.equal(F.fontClass("kaiti"), "read-lens-article--font-kaiti");
});
