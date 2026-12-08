// 选区捕获与句子边界。
//
// 本期只做「选中」触发(不做悬停)。这里的责任:
//   1. 判断当前选区是否落在笔记正文里(而不是 Obsidian 的界面壳)。
//   2. 抓取选区文本、它所在的整句,以及用于语境解读的前后文。
//
// 刻意不 import obsidian:这个文件要能在纯 DOM 环境(测试/预览)里跑。
// 需要 Obsidian 的信息由调用端注入。

/** 正文容器的白名单。Obsidian 的 UI 是无界的,反过来列「内文会出现在哪」才有界。 */
const CONTENT_SELECTOR = [
	".cm-content", // 编辑 / 即时预览(CodeMirror 6 可编辑区)
	".markdown-preview-view", // 阅读模式
	".markdown-rendered", // 内嵌渲染、Canvas 卡片里的 Markdown
].join(", ");

/** 内容里仍要跳过的:代码、frontmatter、属性面板、本插件自己的浮卡。 */
const SKIP_TAGS = new Set([
	"CODE",
	"PRE",
	"KBD",
	"SAMP",
	"TEXTAREA",
	"INPUT",
]);
const SKIP_CLASS_PARTS = ["code", "frontmatter", "metadata", "read-lens"];

/**
 * 跨窗口安全的类型判断:弹出窗口里的节点属于另一个 window 的 Element,
 * `instanceof Element` 会判错;按 nodeType 判断与窗口无关。
 */
function isElement(node: Node | null | undefined): node is Element {
	return !!node && node.nodeType === 1;
}
function isHTMLElement(node: Node | null | undefined): node is HTMLElement {
	return isElement(node) && "style" in node && typeof (node as HTMLElement).focus === "function";
}

/** 这个节点是不是在笔记正文里(而不是 Obsidian 的侧边栏/菜单/状态栏等)。 */
export function inNoteContent(node: Node | null): boolean {
	const el = isElement(node) ? node : node?.parentElement ?? null;
	return !!el?.closest?.(CONTENT_SELECTOR);
}

/**
 * 从起点的祖先链判断是否落在要跳过的上下文(代码块等)。
 * 只查到正文容器(.cm-content / .markdown-preview-view / .markdown-rendered)为止:
 * 再往上是 Obsidian 的界面壳,主题和 Style Settings 会往 <body> 加 `code-default`、
 * `metadata-default` 之类的类名,一路查到 body 会把所有选区都判成「代码」而跳过(踩过)。
 */
export function inSkippedContext(start: Node | null): boolean {
	let n: Node | null = start;
	while (n) {
		if (isElement(n)) {
			if (SKIP_TAGS.has(n.tagName)) return true;
			const cls = n.classList;
			if (cls) {
				for (const part of SKIP_CLASS_PARTS) {
					if (Array.from(cls).some((c) => c.toLowerCase().includes(part))) {
						return true;
					}
				}
			}
			if (n.matches?.(CONTENT_SELECTOR)) return false; // 到正文容器为止
		}
		n = n.parentElement;
	}
	return false;
}

export interface SelectionInfo {
	/** 选中的原文 */
	text: string;
	/** 选区所在的完整句子(用于 LLM 分析与 Canvas 原句引用) */
	sentence: string;
	/** 上文若干句(语境解读用) */
	contextBefore: string;
	/** 下文若干句(语境解读用) */
	contextAfter: string;
	/** 选区的屏幕矩形,用来定位小图标 */
	rect: DOMRect;
	/** 是否只是单个词(决定走查词快路径还是句子分析) */
	singleWord: boolean;
	/** 选区来源笔记(文件名 basename),由调用端注入,用于生词本关联。 */
	sourceFile?: string;
}

/**
 * 读取当前 window 的选区的信息。
 *
 * @param before 取上文多少句
 * @param after  取下文多少句
 * @returns 不在正文内 / 空选区 / 非英文,返回 null
 */
export function readSelection(before = 2, after = 1): SelectionInfo | null {
	// 读当前活动窗口的选区(弹出窗口里选词时不是主窗口);非 Obsidian 环境退回 window
	const win: Window = typeof activeWindow !== "undefined" ? activeWindow : window;
	const sel = win.getSelection();
	if (!sel || sel.isCollapsed) return null;

	const text = sel.toString().replace(/\s+/g, " ").trim();
	if (!text) return null;

	const anchor = sel.anchorNode;
	if (!anchor || !inNoteContent(anchor) || inSkippedContext(anchor)) return null;

	// 含至少一个拉丁字母才处理(纯中文/纯符号跳过)
	if (!/[A-Za-z]/.test(text)) return null;

	const range = sel.getRangeAt(0);
	const rect = range.getBoundingClientRect();
	if (rect.width === 0 && rect.height === 0) return null;

	// 取选区所在「块」的纯文本(段落/行),用它在里面定位句子上下文。
	const block = closestBlockText(anchor);
	const { sentence, contextBefore, contextAfter } = block
		? splitContextAroundSelection(block.text, text, before, after)
		: { sentence: text, contextBefore: "", contextAfter: "" };

	const singleWord = /^[A-Za-z][A-Za-z'-]*$/.test(text);

	return { text, sentence, contextBefore, contextAfter, rect, singleWord };
}

/** 往上找最近的、有整体文本的块元素(段落 / 列表项 / 表格单元 / 代码以外的容器)。 */
function closestBlockText(node: Node): { text: string } | null {
	let el: HTMLElement | null =
		isHTMLElement(node) ? node : node.parentElement;
	while (el) {
		const tag = el.tagName;
		if (
			tag === "P" ||
			tag === "LI" ||
			tag === "TD" ||
			tag === "BLOCKQUOTE" ||
			tag === "H1" ||
			tag === "H2" ||
			tag === "H3" ||
			tag === "H4" ||
			tag === "H5" ||
			tag === "H6"
		) {
			const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
			if (text) return { text };
		}
		el = el.parentElement;
	}
	// CodeMirror 行:用 .cm-line 或整个 .cm-content 兜底
	const cmLine = (node.parentElement)?.closest?.(".cm-line") as
		| HTMLElement
		| null;
	if (cmLine) {
		const text = (cmLine.textContent ?? "").replace(/\s+/g, " ").trim();
		if (text) return { text };
	}
	return null;
}

/** 常见缩写(句点不该被当成句末)。 */
const ABBREVIATIONS = [
	"Mr", "Mrs", "Ms", "Dr", "Prof", "St", "vs", "etc",
	"e.g", "i.e", "Inc", "Ltd", "Jr", "Sr",
];

/**
 * 把一段文本按句切开(简单规则:. ! ? 后接空白,含缩写兜底)。
 *
 * 不用 lookbehind(iOS 16.4 以下不支持),也不用控制字符占位:
 * 改为「先按句末标点切,再把标点接回前一句」。
 */
export function splitSentences(text: string): string[] {
	// 保护缩写:把缩写后的句点临时换成不会参与切分的标记
	const GUARD = "\u2060"; // word joiner,不可见且不是标点
	let guarded = text;
	for (const abbr of ABBREVIATIONS) {
		guarded = guarded.split(abbr + ".").join(abbr + GUARD);
	}

	// 在句末标点后插入分隔符,再切分(避免 lookbehind)
	const marked = guarded.replace(/([.!?])(\s+)/g, "$1\n$2");
	const parts = marked
		.split("\n")
		.map((p) => p.split(GUARD).join(".").trim())
		.filter(Boolean);
	return parts;
}

/**
 * 在一段文本里定位「选区所在句」以及它的前后文。
 * 用选区文本在块文本中第一次出现的位置来定位句子。
 */
export function splitContextAroundSelection(
	blockText: string,
	selection: string,
	before: number,
	after: number
): { sentence: string; contextBefore: string; contextAfter: string } {
	const sentences = splitSentences(blockText);
	if (sentences.length === 0) {
		return { sentence: selection, contextBefore: "", contextAfter: "" };
	}

	// 找到包含选区的句子索引
	let idx = sentences.findIndex((s) =>
		s.toLowerCase().includes(selection.toLowerCase())
	);
	if (idx < 0) {
		// 选区跨句/匹配不到,退化为选区本身
		idx = sentences.findIndex((s) => selection.includes(s.slice(0, 12)));
	}
	if (idx < 0) idx = 0;

	const sentence = sentences[idx];
	const contextBefore = sentences.slice(Math.max(0, idx - before), idx).join(" ");
	const contextAfter = sentences.slice(idx + 1, idx + 1 + after).join(" ");
	return { sentence, contextBefore, contextAfter };
}
