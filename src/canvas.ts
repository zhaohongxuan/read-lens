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

/**
 * 把卡片文本解析回结构(生词本视图用)。只认本插件生成的格式:
 *   **word** / phonetic /
 *   *pos* meaning
 *   > sentence
 *   — [[source]]
 * 认不出的字段留空;连词形都认不出则返回 null。
 */
export function parseCardMarkdown(text: string): VocabCard | null {
	const word = wordFromNodeText(text);
	if (!word) return null;
	const lines = text.split(/\r?\n/);

	// 音标:第一行 **word** 之后的 / ... /
	let phonetic: string | undefined;
	const head = lines[0] ?? "";
	const ph = head.match(/\*\*[^*]+\*\*\s*\/\s*([^/]*?)\s*\//);
	if (ph && ph[1].trim()) phonetic = ph[1].trim();

	// 词性 + 释义:第一个非空、非引用、非来源、非元信息的行
	let pos: string | undefined;
	let meaning: string | undefined;
	const sentenceLines: string[] = [];
	let source: string | undefined;
	for (let i = 1; i < lines.length; i++) {
		const raw = lines[i];
		const s = raw.trim();
		if (!s) continue;
		if (s.startsWith("%%")) continue; // 元信息行(见 vocab/book.ts)
		if (s.startsWith(">")) {
			sentenceLines.push(s.replace(/^>\s?/, ""));
			continue;
		}
		const src = s.match(/^—\s*\[\[([^\]]+)\]\]/);
		if (src) {
			source = src[1].trim();
			continue;
		}
		if (meaning === undefined) {
			const pm = s.match(/^\*([^*]+)\*\s*(.*)$/);
			if (pm) {
				pos = pm[1].trim() || undefined;
				meaning = pm[2].trim() || undefined;
			} else {
				meaning = s;
			}
		}
	}
	const sentence = sentenceLines.join(" ").trim() || undefined;
	const card: VocabCard = { word };
	if (phonetic) card.phonetic = phonetic;
	if (pos) card.pos = pos;
	if (meaning) card.meaning = meaning;
	if (sentence) card.sentence = sentence;
	if (source) card.source = source;
	return card;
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

/** 从画布里删掉若干词(连同指向它们的连线);返回新文档与实际删除的词。 */
export function removeWordsFromDoc(
	doc: CanvasDoc,
	words: string[]
): { doc: CanvasDoc; removed: string[] } {
	const targets = new Set(words.map((w) => w.trim().toLowerCase()).filter(Boolean));
	if (targets.size === 0) return { doc, removed: [] };
	const removedIds = new Set<string>();
	const removed: string[] = [];
	for (const n of doc.nodes) {
		if (n.type !== "text") continue;
		const w = wordFromNodeText(n.text);
		if (w && targets.has(w)) {
			removedIds.add(n.id);
			removed.push(w);
		}
	}
	if (removedIds.size === 0) return { doc, removed: [] };
	return {
		doc: {
			nodes: doc.nodes.filter((n) => !removedIds.has(n.id)),
			edges: doc.edges.filter((e) => !removedIds.has(e.fromNode) && !removedIds.has(e.toNode)),
		},
		removed,
	};
}

/** 替换某个节点的文本(按词形定位);返回新文档与是否改动。 */
export function setCardText(
	doc: CanvasDoc,
	word: string,
	text: string
): { doc: CanvasDoc; changed: boolean } {
	const key = word.trim().toLowerCase();
	if (!key) return { doc, changed: false };
	let changed = false;
	const nodes = doc.nodes.map((n) => {
		if (n.type !== "text" || wordFromNodeText(n.text) !== key) return n;
		changed = true;
		return { ...n, text };
	});
	return changed ? { doc: { nodes, edges: doc.edges }, changed } : { doc, changed };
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
