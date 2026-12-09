// 单词卡片上的「朗读」按钮。浮卡 / 侧边栏 / 精读 / 生词本四处共用,避免各写一遍。
// 不 import obsidian:只用 DOM,便于在 jsdom 里测。

/**
 * 喇叭图标(本文件内的常量 SVG,不接触用户数据)。
 *
 * **必须带 xmlns**:DOMParser 按 XML 解析,没有 xmlns 的 `<svg>` 落在无命名空间,
 * importNode 进 HTML 文档后只是普通 Element,浏览器不会当 SVG 渲染(图标空白)。
 * (走 `<template>.innerHTML` 时 HTML 解析器会自动补命名空间,换 DOMParser 后就不会了。)
 */
const SVG_SPEAKER =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/></svg>';

export type SpeakFn = (word: string) => Promise<unknown> | void;

/**
 * 把一段 SVG 源码安全地变成节点并追加到容器(不使用 innerHTML)。
 * 源码来自本文件内的常量,不含外部输入。
 */
export function appendSvg(container: HTMLElement, svgSource: string): void {
	// 用 DOMParser 解析本文件内的常量 SVG(不接触用户数据),不走 innerHTML
	const parsed = new DOMParser().parseFromString(svgSource, "image/svg+xml").documentElement;
	if (parsed.nodeName.toLowerCase() !== "svg") return;
	// importNode 跨文档导入(解析结果不属于当前窗口的 document)
	container.appendChild(container.doc.importNode(parsed, true));
}

/**
 * 在 parent 里创建一个朗读按钮。
 *
 * 点击时必须 stopPropagation:精读卡片整体有点击行为(固定/取消固定),
 * 冒泡上去会被当成「点了卡片」。
 *
 * `speak` 在点击的同步执行期间调用(音频播放要求用户手势),
 * 返回的 Promise 结束(开始播放 / 退回系统语音)后去掉「加载中」状态。
 */
export function createSpeakButton(
	parent: HTMLElement,
	word: string,
	speak: SpeakFn
): HTMLButtonElement {
	const btn = parent.createEl("button", {
		cls: "read-lens-iconbtn read-lens-word__speak",
		attr: { "aria-label": `朗读 ${word}`, title: `朗读 ${word}` },
	});
	appendSvg(btn, SVG_SPEAKER);

	btn.addEventListener("click", (ev) => {
		ev.preventDefault();
		ev.stopPropagation();
		btn.classList.add("is-loading");
		const done = (): void => btn.classList.remove("is-loading");
		try {
			void Promise.resolve(speak(word)).then(done, done);
		} catch {
			done();
		}
	});
	return btn;
}
