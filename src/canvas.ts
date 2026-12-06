// Canvas 生词本的纯逻辑:节点文本、坐标布局、去重。
// 刻意不依赖 obsidian / DOM,便于用 node --test 直接测(build 成临时 mjs)。

export interface VocabCard {
	word: string;
	phonetic?: string;
	pos?: string;
	meaning?: string;
	/** 原句(选中的句子) */
	sentence?: string;
	/** 来源笔记路径/链接 */
	source?: string;
}

/** 一个 canvas 文本节点的最小结构。 */
export interface CanvasNode {
	id: string;
	type: "text";
	text: string;
	x: number;
	y: number;
	width: number;
	height: number;
	color?: string;
}

export interface CanvasEdge {
	id: string;
	fromNode: string;
	toNode: string;
}

export interface CanvasDoc {
	nodes: CanvasNode[];
	edges: CanvasEdge[];
}

export const CARD_W = 320;
export const CARD_H = 180;
export const GAP_X = 40;
export const GAP_Y = 40;
export const COL_X0 = 0;
export const COL_Y0 = 0;

/** 生成一个词节点的 Markdown 文本。 */
export function cardMarkdown(card: VocabCard): string {
	const lines: string[] = [];
	// 标题:词 + 音标
	let title = `**${card.word}**`;
	if (card.phonetic) title += ` / ${card.phonetic} /`;
	lines.push(title);
	// 词性 + 释义
	if (card.pos || card.meaning) {
		const posPart = card.pos ? `*${card.pos}* ` : "";
		lines.push(`${posPart}${card.meaning ?? ""}`.trim());
	}
	// 原句引用
	if (card.sentence) {
		lines.push("");
		lines.push(`> ${card.sentence}`);
	}
	// 来源
	if (card.source) {
		lines.push("");
		lines.push(`— [[${card.source}]]`);
	}
	return lines.join("\n");
}

/** 从一个画布节点文本里解析出词形(用于去重)。兼容我们生成的格式。 */
export function wordFromNodeText(text: string): string | null {
	// 第一行形如 **word** / ... /  或  **word**
	const m = text.match(/^\s*\*\*([^*]+)\*\*/);
	if (m) return m[1].trim().toLowerCase();
	return null;
}

/** 画布中已有的所有词形(小写)。 */
export function existingWords(doc: CanvasDoc): Set<string> {
	const set = new Set<string>();
	for (const n of doc.nodes) {
		if (n.type !== "text") continue;
		const w = wordFromNodeText(n.text);
		if (w) set.add(w);
	}
	return set;
}

/** 生成不冲突的节点 id。 */
export function makeId(prefix = ""): string {
	const rand =
		Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-6);
	return (prefix ? prefix + "-" : "") + rand;
}

/**
 * 计算新节点放置坐标:按网格列优先,从 (x0,y0) 起,跳过与已有矩形重叠的格子。
 * 只用已有文本节点的包围盒判断占用。
 */
export function nextFreeSlot(
	doc: CanvasDoc,
	w = CARD_W,
	h = CARD_H,
	opts: { x0?: number; y0?: number; cols?: number } = {}
): { x: number; y: number } {
	const x0 = opts.x0 ?? COL_X0;
	const y0 = opts.y0 ?? COL_Y0;
	const cols = opts.cols ?? 4;
	const boxes = doc.nodes
		.filter((n) => n.type === "text")
		.map((n) => ({ x: n.x, y: n.y, w: n.width, h: n.height }));

	const stepX = w + GAP_X;
	const stepY = h + GAP_Y;

	// 列优先:第 i 格 -> col=i/rows, row=i%rows。这里用「先填满一列再往右」的纵向优先。
	// 为简单起见,先按行优先找第一个空位(从上到下、左到右),足够直观。
	for (let row = 0; row < 1000; row++) {
		for (let col = 0; col < cols; col++) {
			const x = x0 + col * stepX;
			const y = y0 + row * stepY;
			if (!boxes.some((b) => overlaps(b, { x, y, w, h }))) {
				return { x, y };
			}
		}
	}
	return { x: x0, y: y0 };
}

function overlaps(
	a: { x: number; y: number; w: number; h: number },
	b: { x: number; y: number; w: number; h: number }
): boolean {
	return !(
		a.x + a.w <= b.x ||
		b.x + b.w <= a.x ||
		a.y + a.h <= b.y ||
		b.y + b.h <= a.y
	);
}

/**
 * 把若干词加进画布文档(纯函数,返回新文档 + 实际新增的词)。
 * 已存在的词跳过(去重)。
 */
export function addCardsToDoc(
	doc: CanvasDoc,
	cards: VocabCard[]
): { doc: CanvasDoc; added: VocabCard[] } {
	const existing = existingWords(doc);
	const nodes = doc.nodes.slice();
	const added: VocabCard[] = [];

	for (const card of cards) {
		const key = card.word.trim().toLowerCase();
		if (!key || existing.has(key)) continue;
		const pos = nextFreeSlot({ nodes, edges: doc.edges }, CARD_W, CARD_H);
		nodes.push({
			id: makeId("rl"),
			type: "text",
			text: cardMarkdown(card),
			x: pos.x,
			y: pos.y,
			width: CARD_W,
			height: CARD_H,
			color: "4",
		});
		existing.add(key);
		added.push(card);
	}
	return { doc: { nodes, edges: doc.edges }, added };
}

/** 解析 canvas 文本;空/损坏返回空文档。 */
export function parseCanvas(raw: string): CanvasDoc {
	try {
		const j = JSON.parse(raw);
		return {
			nodes: Array.isArray(j.nodes) ? j.nodes : [],
			edges: Array.isArray(j.edges) ? j.edges : [],
		};
	} catch {
		return { nodes: [], edges: [] };
	}
}
