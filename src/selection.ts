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

/** 这个节点是不是在笔记正文里(而不是 Obsidian 的侧边栏/菜单/状态栏等)。 */
export function inNoteContent(node: Node | null): boolean {
	const el = node instanceof Element ? node : node?.parentElement ?? null;
	return !!el?.closest?.(CONTENT_SELECTOR);
}

/** 从起点的祖先链判断是否落在要跳过的上下文(代码块等)。 */
export function inSkippedContext(start: Node | null): boolean {
	let n: Node | null = start;
	while (n) {
		if (n instanceof Element) {
			if (SKIP_TAGS.has(n.tagName)) return true;
			const cls = n.classList;
			if (cls) {
				for (const part of SKIP_CLASS_PARTS) {
					if (Array.from(cls).some((c) => c.toLowerCase().includes(part))) {
						return true;
					}
				}
			}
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
	const sel = window.getSelection();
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
		node instanceof HTMLElement ? node : node.parentElement;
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
	const cmLine = (node.parentElement as HTMLElement | null)?.closest?.(".cm-line") as
		| HTMLElement
		| null;
	if (cmLine) {
		const text = (cmLine.textContent ?? "").replace(/\s+/g, " ").trim();
		if (text) return { text };
	}
	return null;
}

/** 把一段文本按句切开(简单规则:. ! ? 后接空白,含缩写兜底)。 */
export function splitSentences(text: string): string[] {
	// 先保护常见缩写里的句点
	const guarded = text
		.replace(/\b(Mr|Mrs|Ms|Dr|Prof|St|vs|etc|e\.g|i\.e|Inc|Ltd|Jr|Sr)\./g, "$1\u0000");
	const parts = guarded.split(/(?<=[.!?])\s+/);
	return parts.map((p) => p.replace(/\u0000/g, ".").trim()).filter(Boolean);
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
