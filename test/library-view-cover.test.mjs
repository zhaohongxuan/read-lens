// 验证封面降级行为:图片加载失败时必须露出渐变封面,不留白。
// 视图层依赖 Obsidian,这里用 jsdom 复刻视图的封面渲染逻辑来验证行为。

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { loadModule } from "./helper.mjs";

const C = await loadModule("library/cover.ts");

let dom;
before(() => {
	dom = new JSDOM(`<!DOCTYPE html><body><div id="grid"></div></body>`);
	globalThis.document = dom.window.document;
	globalThis.HTMLElement = dom.window.HTMLElement;
});
after(() => dom?.window.close());

/** 复刻视图 renderCard 的封面部分。 */
function renderCover(grid, title, coverUrl) {
	const card = document.createElement("div");
	card.className = "read-lens-lib-card";
	const cover = document.createElement("div");
	cover.className = "read-lens-lib-card__cover";
	const fb = C.fallbackCover(title);
	cover.style.background = `linear-gradient(135deg, ${fb.from}, ${fb.to})`;
	const initial = document.createElement("div");
	initial.className = "read-lens-lib-card__initial";
	initial.textContent = fb.initial;
	cover.appendChild(initial);

	let img = null;
	if (coverUrl) {
		img = document.createElement("img");
		img.className = "read-lens-lib-card__img";
		img.src = coverUrl;
		img.addEventListener("error", () => img.remove());
		cover.appendChild(img);
	}
	card.appendChild(cover);
	grid.appendChild(card);
	return { cover, img, fb };
}

test("cover with image keeps fallback gradient underneath", () => {
	const grid = document.getElementById("grid");
	grid.innerHTML = "";
	const { cover } = renderCover(grid, "Hello", "https://x.com/a.jpg");
	// jsdom 会把 hex 归一成 rgb(),所以只断言渐变存在
	assert.ok(cover.style.background.includes("linear-gradient"), "gradient should be set");
	assert.ok(cover.querySelector(".read-lens-lib-card__initial"), "initial should exist");
	assert.ok(cover.querySelector("img"), "img should exist");
});

test("image error removes img and reveals gradient", () => {
	const grid = document.getElementById("grid");
	grid.innerHTML = "";
	const { cover, img, fb } = renderCover(grid, "Hello", "https://x.com/404.jpg");
	assert.ok(img);
	img.dispatchEvent(new dom.window.Event("error"));
	assert.equal(cover.querySelector("img"), null, "img should be removed on error");
	// 渐变与首字仍在 -> 不会留白
	assert.ok(cover.style.background.includes("linear-gradient"));
	assert.equal(cover.querySelector(".read-lens-lib-card__initial").textContent, fb.initial);
});

test("no cover url still renders gradient + initial", () => {
	const grid = document.getElementById("grid");
	grid.innerHTML = "";
	const { cover, img } = renderCover(grid, "系统架构", undefined);
	assert.equal(img, null);
	assert.ok(cover.style.background.includes("linear-gradient"));
	assert.equal(cover.querySelector(".read-lens-lib-card__initial").textContent, "系");
});

test("fallback gradients spread across titles so cards are distinguishable", () => {
	// 渐变只有 10 种,两个标题可能撞色;关键是整体要散开
	const grid = document.getElementById("grid");
	const seen = new Set();
	for (let i = 0; i < 20; i++) {
		grid.innerHTML = "";
		const { cover } = renderCover(grid, `Some Article Title ${i}`, undefined);
		seen.add(cover.style.background);
	}
	assert.ok(seen.size >= 5, `expected spread, got ${seen.size} distinct gradients`);
});
