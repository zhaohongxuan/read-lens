// 整篇文章分析:DOM 文本索引与高亮包裹计划。
//
// 纯逻辑:输入是「文本片段列表」(视图层用 TreeWalker 抽出来),输出是索引与包裹计划。
// 真正的 splitText / createElement 交给视图层做,这样这段最容易出错的偏移量计算可以单测。

import { blockKind, isTranslatableBlock, type BlockKind } from "./translate";

/** 块级标签(判断「换了一个块」用)。 */
export const BLOCK_TAGS = new Set([
	"P", "LI", "H1", "H2", "H3", "H4", "H5", "H6",
	"BLOCKQUOTE", "TD", "TH", "PRE", "DIV", "SECTION", "ARTICLE",
]);

/** 一个文本节点及其在拼接纯文本里的位置。 */
export interface TextPiece {
	node: Text;
	/** 该节点文本内容 */
	text: string;
	/** 在 plain 中的起始下标(含) */
	start: number;
	/** 在 plain 中的结束下标(不含) */
	end: number;
}

export interface TextIndex {
	/** 所有片段拼接后的纯文本(块之间插入 \n\n) */
	plain: string;
	pieces: TextPiece[];
}

export interface RawPiece {
	node: Text;
	text: string;
}

/**
 * 由片段列表构建索引。
 * @param rawPieces 文本节点片段(按文档顺序)
 * @param blockStarts 需要在其前面插入段落分隔的片段下标集合(通常是块级元素的首个文本节点)
 */
export function buildTextIndex(
	rawPieces: RawPiece[],
	blockStarts: Set<number> = new Set()
): TextIndex {
	const pieces: TextPiece[] = [];
	let offset = 0;
	let plain = "";
	let pendingBreak = false;
	for (let i = 0; i < rawPieces.length; i++) {
		const r = rawPieces[i];
		if (blockStarts.has(i)) pendingBreak = true;
		// 空片段不参与拼接,但要保留「待定分隔」到下一个非空片段
		if (!r.text) continue;
		if (pendingBreak && plain.length > 0) {
			plain += "\n\n";
			offset += 2;
		}
		pendingBreak = false;
		const start = offset;
		const end = offset + r.text.length;
		pieces.push({ node: r.node, text: r.text, start, end });
		plain += r.text;
		offset = end;
	}
	return { plain, pieces };
}

/**
 * 块的纯文本:块内多个子块(列表项 / 引用里的段落)各占一行。
 * 不能直接用 textContent —— 它会把相邻块级元素的文字粘在一起(「…schedule.The most…」)。
 */
export function blockText(el: Element): string {
	const lines: string[] = [];
	const walk = (node: Element): void => {
		let inline = "";
		const flush = (): void => {
			const t = inline.replace(/\s+/g, " ").trim();
			if (t) lines.push(t);
			inline = "";
		};
		for (const child of Array.from(node.childNodes)) {
			if (child.nodeType === 3) {
				inline += child.nodeValue ?? "";
			} else if (child.nodeType === 1) {
				const c = child as Element;
				// 行尾的翻译按钮不是原文
				if (c.classList.contains("read-lens-para-tr__btn")) continue;
				// 单栏里紧挨在段落下方的译文块同理不是原文
				if (c.classList.contains("read-lens-para-tr")) continue;
				if (BLOCK_TAGS.has(c.tagName)) {
					flush();
					walk(c);
				} else if (c.tagName === "BR") {
					inline += " ";
				} else {
					inline += c.textContent ?? "";
				}
			}
		}
		flush();
	};
	walk(el);
	return lines.join("\n");
}

/** 阅读模式里左栏的顶层块,以及它要不要配译文单元格。 */
export interface CellPlan {
	/** 原文块 */
	block: HTMLElement;
	/** 送去翻译的原文(子块各占一行) */
	text: string;
	kind: BlockKind;
	/** 标签名的小写形式(h1…h6 / p / blockquote / ul / ol),译文单元格按它跟原文的字号 */
	tag: string;
	/** 值得翻译(有译文单元格):标题 / 段落 / 引用 / 列表里够长的那些 */
	translatable: boolean;
	/** 没有译文、且是纯媒体块(图片 / 视频 / 嵌入):阅读模式里横跨两栏并居中 */
	media: boolean;
}

/** 纯媒体块:没有文字,但里面有图片 / 视频 / 嵌入。 */
function isMediaOnly(text: string, block: HTMLElement): boolean {
	if (text.trim()) return false;
	return !!block.querySelector("img, video, iframe, canvas, .internal-embed");
}

/**
 * 列出左栏的顶层块(按文档顺序,不含文章信息区),并标出哪些要配译文。
 * 不配译文的块(代码块、表格、图片、分割线、太短的段落)在阅读模式里横跨两栏 ——
 * 否则它右边那栏会空出一大片(图片尤其明显)。
 */
export function planCells(left: HTMLElement): CellPlan[] {
	const out: CellPlan[] = [];
	for (const el of Array.from(left.children)) {
		const block = el as HTMLElement;
		if (block.classList.contains("read-lens-article__meta")) continue;
		const kind = blockKind(block.tagName);
		const text = blockText(block);
		const translatable = isTranslatableBlock(kind, text);
		out.push({
			block,
			text,
			kind,
			tag: block.tagName.toLowerCase(),
			translatable,
			media: !translatable && isMediaOnly(text, block),
		});
	}
	return out;
}

/** 译文对照的布局:单栏 = 译文紧跟在每段下方;双栏 = 原文 | 译文并排。 */
export type ReadLayout = "single" | "double";

/**
 * 译文对照的宽度档位:双栏要容器够宽(≥ minEm)才排得下,否则回落单栏。
 * 单栏布局不看宽度 —— 它就是默认那一种。
 */
export function readTier(layout: ReadLayout, widthEm: number, minEm: number): "cols" | "stack" {
	return layout === "double" && widthEm >= minEm ? "cols" : "stack";
}

/**
 * 一段现在要不要显示译文。
 * 双栏:译文常驻右栏;单栏:看「展示译文」开关,单独点开 / 收起的段落(`override`)优先。
 */
export function showsTranslation(
	layout: ReadLayout,
	showTr: boolean,
	override?: boolean
): boolean {
	return layout === "double" ? true : (override ?? showTr);
}

/** 把区间向内收缩到非空白字符,避免把首尾空白也包进高亮。 */
export function trimRange(
	plain: string,
	start: number,
	end: number
): { start: number; end: number } {
	let s = Math.max(0, Math.min(start, plain.length));
	let e = Math.max(0, Math.min(end, plain.length));
	while (s < e && /\s/.test(plain[s])) s++;
	while (e > s && /\s/.test(plain[e - 1])) e--;
	return { start: s, end: e };
}

/** 一段需要被包裹的节点内区间。 */
export interface WrapPlan {
	node: Text;
	/** 在该节点自身文本中的起始偏移(含) */
	from: number;
	/** 在该节点自身文本中的结束偏移(不含) */
	to: number;
}

/**
 * 计算把 plain[start,end) 包裹起来需要动哪些节点。
 * 只返回**完全落在区间内**的节点区间;落在边界上的节点由视图层先 splitText 再包裹,
 * 这里用 from/to 表达,视图层据此拆分。
 */
export function planWrap(index: TextIndex, start: number, end: number): WrapPlan[] {
	if (!(end > start)) return [];
	const out: WrapPlan[] = [];
	for (const p of index.pieces) {
		if (p.end <= start || p.start >= end) continue; // 无交集
		const from = Math.max(0, start - p.start);
		const to = Math.min(p.text.length, end - p.start);
		if (to > from) out.push({ node: p.node, from, to });
	}
	return out;
}

/** 矩形(用于连线与卡片定位),与 DOMRect 结构兼容。 */
export interface Box {
	left: number;
	top: number;
	right: number;
	bottom: number;
	width: number;
	height: number;
}

/** 多个矩形的并集(高亮可能跨多个 mark)。 */
export function unionBoxes(boxes: Box[]): Box | null {
	if (boxes.length === 0) return null;
	let left = Infinity,
		top = Infinity,
		right = -Infinity,
		bottom = -Infinity;
	for (const b of boxes) {
		left = Math.min(left, b.left);
		top = Math.min(top, b.top);
		right = Math.max(right, b.right);
		bottom = Math.max(bottom, b.bottom);
	}
	return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/** 三次贝塞尔连线路径:从锚点右缘到卡片左缘。 */
export function connectorPath(
	x1: number,
	y1: number,
	x2: number,
	y2: number
): string {
	const dx = Math.max(24, Math.abs(x2 - x1) * 0.5);
	return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

/**
 * 卡片纵向排布(支持「无锚点」的卡片)。
 * - 有锚点:对齐锚点,但不与上一张重叠
 * - 无锚点(null):顺延到上一张卡片之后,避免堆在顶部
 *
 * @param start 第一张卡片最早从哪里开始(右栏顶部有摘要卡片时,卡片要排在它下面)
 *
 * 注意:绝不能用 Number.MAX_SAFE_INTEGER 之类的哨兵值 —— 它会污染
 * 后续的 minHeight / SVG 高度计算,导致整层连线被缩放到看不见(踩过)。
 */
export function layoutCardsMixed(
	anchors: (number | null)[],
	heights: number[],
	gap = 12,
	start = 0
): number[] {
	const tops: number[] = [];
	let prevBottom = -Infinity;
	const first = Math.max(0, start);
	for (let i = 0; i < anchors.length; i++) {
		const h = heights[i] ?? 0;
		const base = prevBottom === -Infinity ? first : prevBottom + gap;
		const want = anchors[i];
		const top = want === null || want === undefined ? base : Math.max(want, base);
		tops.push(top);
		prevBottom = top + h;
	}
	return tops;
}

/** 两个区间是否有重叠(严格相交,端点相接不算)。 */
export function rangesOverlap(
	a: { start: number; end: number },
	b: { start: number; end: number }
): boolean {
	return a.start < b.end && b.start < a.end;
}

/**
 * 过滤掉与「优先区间」重叠的区间(用于「句子优先于单词」)。
 * @param candidates 待过滤区间
 * @param priority 优先保留的区间
 */
export function dropOverlapping<T extends { start: number; end: number }>(
	candidates: T[],
	priority: { start: number; end: number }[]
): T[] {
	return candidates.filter((c) => !priority.some((p) => rangesOverlap(c, p)));
}

/** 「点一侧 -> 把另一侧滚进视野」的输入(全部是视口坐标,纯数值,可单测)。 */
export interface RevealInput {
	/** 滚动容器可视区的上 / 下缘 */
	viewTop: number;
	viewBottom: number;
	/** 必须露出来的目标:点正文高亮时是卡片,点卡片时是正文高亮 */
	targetTop: number;
	targetBottom: number;
	/** 尽量一起留在视野里的另一头;没有就传 null */
	otherTop: number | null;
	otherBottom: number | null;
	/** 容器当前 scrollTop 与可滚动的最大值 */
	scrollTop: number;
	maxScrollTop: number;
	/** 上下留白(目标贴边时往里收一点) */
	margin?: number;
}

/**
 * 点选一侧后,容器该滚到哪个 scrollTop;返回 null 表示不用滚。
 *
 * - 目标已经完整可见 -> 不动(最常见的情况:两者本来就挨着)。
 * - 目标和另一头**能同时放进视野** -> 滚到两者的并集居中,连线两头都看得到。
 * - 两者离得太远(并集比视口高)或没有另一头 -> 只保证目标可见,且**滚得尽量少**
 *   (另一头尽量留在原地);目标本身比视口还高时露出开头。
 *
 * 留白只决定「滚到哪」,不决定「要不要滚」:目标完整可见就一律不动。
 */
export function revealScrollTop(o: RevealInput): number | null {
	const margin = o.margin ?? 24;
	if (o.targetTop >= o.viewTop && o.targetBottom <= o.viewBottom) return null;
	const top = o.viewTop + margin;
	const bottom = o.viewBottom - margin;

	let delta: number;
	const hasOther = o.otherTop !== null && o.otherBottom !== null;
	const unionTop = hasOther ? Math.min(o.otherTop as number, o.targetTop) : o.targetTop;
	const unionBottom = hasOther ? Math.max(o.otherBottom as number, o.targetBottom) : o.targetBottom;
	if (hasOther && unionBottom - unionTop <= bottom - top) {
		const viewCenter = (o.viewTop + o.viewBottom) / 2;
		delta = (unionTop + unionBottom) / 2 - viewCenter;
	} else if (o.targetBottom - o.targetTop > bottom - top) {
		// 目标比视口还高(超长卡片 / 跨很多行的高亮):一律露出开头
		delta = o.targetTop - top;
	} else if (o.targetTop < top) {
		delta = o.targetTop - top;
	} else {
		delta = o.targetBottom - bottom;
	}

	const next = Math.max(0, Math.min(o.maxScrollTop, o.scrollTop + delta));
	return Math.abs(next - o.scrollTop) < 1 ? null : next;
}

/** 单词浮层定位的输入(全部是视口坐标,纯数值,可单测)。 */
export interface PopoverInput {
	/** 触发元素(正文里高亮的那个词)的外框;只需要左 / 上 / 下三边 */
	anchor: { left: number; top: number; bottom: number };
	/** 浮层自身的宽高 */
	width: number;
	height: number;
	/** 允许摆放的区域(视图的可视范围) */
	host: { left: number; top: number; right: number; bottom: number };
	/** 浮层与触发元素的间距 */
	gap?: number;
	/** 浮层与区域边缘的最小留白 */
	margin?: number;
}

/**
 * 单词浮层该摆在哪:默认贴着词的下方、左对齐;下方放不下就翻到上方;
 * 横向超出区域时往里收。上下都放不下时宁可盖住一点正文,也不出区域。
 */
export function placePopover(o: PopoverInput): { left: number; top: number } {
	const gap = o.gap ?? 6;
	const margin = o.margin ?? 8;
	const minLeft = o.host.left + margin;
	const maxLeft = o.host.right - margin - o.width;
	const left = Math.round(Math.max(minLeft, Math.min(o.anchor.left, maxLeft)));

	const below = o.anchor.bottom + gap;
	const above = o.anchor.top - gap - o.height;
	const minTop = o.host.top + margin;
	const maxTop = o.host.bottom - margin - o.height;
	let top = below;
	if (below > maxTop && above >= minTop) top = above;
	top = Math.round(Math.max(minTop, Math.min(top, maxTop)));
	return { left, top };
}
