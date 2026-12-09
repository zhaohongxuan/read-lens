// 内联 SVG 图标必须落在 SVG 命名空间,否则浏览器不会渲染(按钮在、能点、图标空白)。
//
// 回归来源:0.5.x 为过 lint 把 `<template>.innerHTML` 换成 DOMParser。
// HTML 解析器会自动把 `<svg>` 放进 SVG 命名空间,XML 解析器不会 —— 源码里必须写 xmlns。
// 这个测试直接断言最终 DOM 里的节点是真正的 SVG 元素。

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { loadModule } from "./helper.mjs";

const SVG_NS = "http://www.w3.org/2000/svg";

let dom;
let S, T, P;

before(async () => {
	dom = new JSDOM(`<!DOCTYPE html><body></body>`);
	const { document, HTMLElement } = dom.window;
	globalThis.window = dom.window;
	globalThis.document = document;
	globalThis.HTMLElement = HTMLElement;
	globalThis.DOMParser = dom.window.DOMParser;
	globalThis.MutationObserver = dom.window.MutationObserver;
	globalThis.activeDocument = document;

	const applyOpts = (el, opts) => {
		if (opts?.cls) el.className = opts.cls;
		if (opts?.text) el.textContent = opts.text;
		if (opts?.attr) for (const [k, v] of Object.entries(opts.attr)) el.setAttribute(k, v);
		return el;
	};
	const create = (tag, opts) => applyOpts(document.createElement(tag), opts);

	// Obsidian 的 DOM 扩展(视图层用到的那些)
	const proto = HTMLElement.prototype;
	proto.createEl = function (tag, opts) {
		const el = create(tag, opts);
		this.appendChild(el);
		return el;
	};
	proto.createDiv = function (opts) {
		return this.createEl("div", opts);
	};
	proto.createSpan = function (opts) {
		return this.createEl("span", opts);
	};
	proto.empty = function () {
		while (this.firstChild) this.removeChild(this.firstChild);
	};
	proto.setText = function (t) {
		this.textContent = t;
	};
	proto.addClass = function (...cls) {
		this.classList.add(...cls);
	};
	proto.removeClass = function (...cls) {
		this.classList.remove(...cls);
	};
	proto.toggleClass = function (cls, on) {
		this.classList.toggle(cls, on);
	};
	proto.setCssProps = function () {
		/* 定位用的计算值,测试里不需要 */
	};
	Object.defineProperty(proto, "doc", {
		get() {
			return this.ownerDocument;
		},
	});
	Object.defineProperty(proto, "win", {
		get() {
			return this.ownerDocument.defaultView;
		},
	});
	globalThis.createDiv = (opts) => create("div", opts);
	globalThis.createEl = create;

	S = await loadModule("speak-button.ts");
	T = await loadModule("trigger-icon.ts");
	P = await loadModule("popover.ts");
});

after(() => dom?.window.close());

/** 断言一个容器里的图标是真正的 SVG 元素(而不是无命名空间的同名 Element)。 */
function assertRealSvg(container, selector, label) {
	const svg = container.querySelector(selector);
	assert.ok(svg, `${label}: 应有图标节点`);
	assert.equal(svg.namespaceURI, SVG_NS, `${label}: 图标必须在 SVG 命名空间,否则不渲染`);
	assert.equal(svg.constructor.name, "SVGSVGElement", `${label}: 应是 SVGSVGElement`);
}

test("朗读按钮的喇叭图标在 SVG 命名空间", () => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	S.createSpeakButton(host, "unnerved", () => {});
	assertRealSvg(host, ".read-lens-word__speak svg", "喇叭");
});

test("选区旁触发图标的镜片在 SVG 命名空间", () => {
	const icon = new T.TriggerIcon({ onActivate: () => {} });
	icon.show({ left: 10, top: 10, right: 60, bottom: 30 });
	assertRealSvg(document.body, ".read-lens-trigger svg", "触发图标");
	icon.destroy();
});

test("浮卡里的小节图标、加生词本图标、喇叭都在 SVG 命名空间", () => {
	const popover = new P.Popover({
		sectionOrder: () => ["vocab"],
		callbacks: () => ({ onSpeak: () => {} }),
	});
	popover.open(
		{ sentence: "The result was unnerved.", rect: { left: 0, top: 0, right: 100, bottom: 20 } },
		{
			sentence: "The result was unnerved.",
			llmAvailable: true,
			vocab: [{ word: "unnerved", phonetic: "ʌnˈnɜːvd", meaning: "使紧张" }],
		}
	);
	const el = document.querySelector(".read-lens-popover");
	assert.ok(el, "浮卡应已挂到 body");
	assertRealSvg(el, ".read-lens-chip__icon svg", "小节图标");
	assertRealSvg(el, ".read-lens-word__add svg", "加生词本图标");
	assertRealSvg(el, ".read-lens-word__speak svg", "喇叭");
	popover.close();
});
