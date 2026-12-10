// 朗读按钮的 DOM 行为(jsdom):
//   - 点击必须 stopPropagation(精读卡片整体有点击行为,冒泡会被当成「点了卡片」)
//   - speak 在点击的同步执行期间调用(音频播放要求用户手势)
//   - 「加载中」状态在 Promise 结束后必须清掉(成功 / 失败 / 同步抛错都要清)

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { loadModule } from "./helper.mjs";

const S = await loadModule("speak-button.ts");

let dom;
before(() => {
	dom = new JSDOM(`<!DOCTYPE html><body><div id="card"></div></body>`);
	const { document, HTMLElement } = dom.window;
	globalThis.document = document;
	globalThis.HTMLElement = HTMLElement;
	globalThis.DOMParser = dom.window.DOMParser;
	globalThis.createEl = (tag, opts) => {
		const el = document.createElement(tag);
		if (opts?.cls) el.className = opts.cls;
		if (opts?.attr) for (const [k, v] of Object.entries(opts.attr)) el.setAttribute(k, v);
		return el;
	};
	// Obsidian 给 HTMLElement 加的扩展:createEl(往自己里面建元素)、doc(所在窗口的 document)
	HTMLElement.prototype.createEl = function (tag, opts) {
		const el = globalThis.createEl(tag, opts);
		this.appendChild(el);
		return el;
	};
	Object.defineProperty(HTMLElement.prototype, "doc", {
		get() {
			return this.ownerDocument;
		},
	});
});
after(() => dom?.window.close());

function setup() {
	const card = document.getElementById("card");
	card.innerHTML = "";
	let bubbled = 0;
	card.onclick = () => bubbled++;
	return { card, bubbledCount: () => bubbled };
}

test("按钮带图标与无障碍标签", () => {
	const { card } = setup();
	const btn = S.createSpeakButton(card, "unnerved", () => {});
	assert.ok(btn.classList.contains("read-lens-iconbtn"));
	assert.ok(btn.classList.contains("read-lens-word__speak"));
	assert.equal(btn.getAttribute("aria-label"), "朗读 unnerved");
	assert.ok(btn.querySelector("svg"), "应包含喇叭图标");
});

test("点击:同步调用 speak,事件不冒泡", () => {
	const { card, bubbledCount } = setup();
	const calls = [];
	const btn = S.createSpeakButton(card, "unnerved", (w) => {
		calls.push(w);
		// 同步期间就该被调用(用户手势)
		assert.ok(btn.classList.contains("is-loading"));
	});
	btn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
	assert.deepEqual(calls, ["unnerved"]);
	assert.equal(bubbledCount(), 0, "点击不能冒泡到卡片");
});

test("加载中状态在 Promise 结束后清除(成功)", async () => {
	const { card } = setup();
	let resolve;
	const btn = S.createSpeakButton(card, "unnerved", () => new Promise((r) => (resolve = r)));
	btn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
	assert.ok(btn.classList.contains("is-loading"));
	resolve();
	await Promise.resolve();
	await Promise.resolve();
	assert.ok(!btn.classList.contains("is-loading"));
});

test("加载中状态在 Promise 失败后也要清除(不卡在 loading)", async () => {
	const { card } = setup();
	const btn = S.createSpeakButton(card, "unnerved", () => Promise.reject(new Error("boom")));
	btn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
	await Promise.resolve();
	await Promise.resolve();
	assert.ok(!btn.classList.contains("is-loading"));
});

test("speak 同步抛错时也要清除加载中状态", () => {
	const { card } = setup();
	const btn = S.createSpeakButton(card, "unnerved", () => {
		throw new Error("boom");
	});
	btn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
	assert.ok(!btn.classList.contains("is-loading"));
});
