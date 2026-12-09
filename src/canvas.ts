// Canvas 生词本的纯逻辑:节点文本、坐标布局、去重。
// 刻意不依赖 obsidian / DOM,便于用 node --test 直接测(build 成临时 mjs)。

export interface VocabCard {
	word: string;
	phonetic?: string;
	pos?: string;
	meaning?: string;
	/** 原句(选中的句子) */
	sentence?: string;
	/** 来源笔记名(basename,展示用) */
	source?: string;
	/** 来源笔记在 vault 里的完整路径(带 .md);有它才能双链到原文、定位原句 */
	sourcePath?: string;
	/** 来源 vault 名(写进「定位原句」链接,多 vault 时用) */
	vault?: string;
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

/** 分组节点(一篇文章的词放在一个组里)。 */
export interface CanvasGroupNode {
	id: string;
	type: "group";
	label?: string;
	x: number;
	y: number;
	width: number;
	height: number;
	color?: string;
}

/** 文件节点(本插件不生成,但用户可能自己拖进来,要原样保留)。 */
export interface CanvasFileNode {
	id: string;
	type: "file";
	file: string;
	x: number;
	y: number;
	width: number;
	height: number;
	color?: string;
}

export type CanvasAnyNode = CanvasNode | CanvasGroupNode | CanvasFileNode;

export interface CanvasEdge {
	id: string;
	fromNode: string;
	toNode: string;
	fromSide?: "top" | "right" | "bottom" | "left";
	toSide?: "top" | "right" | "bottom" | "left";
	color?: string;
	label?: string;
}

export interface CanvasDoc {
	nodes: CanvasAnyNode[];
	edges: CanvasEdge[];
}

export const CARD_W = 320;
export const CARD_H = 180;
export const GAP_X = 40;
export const GAP_Y = 40;
export const COL_X0 = 0;
export const COL_Y0 = 0;

// 按文章分组的布局:每篇文章一个组,从左到右排开,组只向下长高,所以互不重叠。
/** 分组区起点 x(在 4 列平铺区 0~1440 之右,与平铺卡片分开) */
export const GROUP_X0 = 1600;
export const GROUP_Y0 = 0;
export const GROUP_GAP = 80;
export const GROUP_PAD = 40;
/** 组内词卡列数 */
export const GROUP_COLS = 2;
export const ART_W = GROUP_COLS * CARD_W + (GROUP_COLS - 1) * GAP_X;
export const ART_H = 70;
export const GROUP_W = ART_W + GROUP_PAD * 2;
const ART_PREFIX = "rl-art-";

/** 阶段对应的节点颜色(Canvas 预设色 1-6):学习中绿色,已掌握紫色。 */
export type CardStage = "learning" | "mastered";
export function stageColor(stage: CardStage | undefined): string {
	return stage === "mastered" ? "6" : "4";
}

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
	// 来源:有完整路径时用 [[路径|名]] 双链(重名笔记也不会指错),再加一条「定位原句」链接
	if (card.sourcePath) {
		const name = card.source || basenameOf(card.sourcePath);
		lines.push("");
		lines.push(`— [[${card.sourcePath.replace(/\.md$/i, "")}|${name}]]`);
		if (card.sentence) lines.push(locateLink(card.sourcePath, card.sentence, card.vault));
	} else if (card.source) {
		lines.push("");
		lines.push(`— [[${card.source}]]`);
	}
	return lines.join("\n");
}

function basenameOf(path: string): string {
	return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

/** encodeURIComponent 不转义括号,而括号会截断 Markdown 链接,所以补上。 */
function encodeUriPart(v: string): string {
	return encodeURIComponent(v).replace(/\(/g, "%28").replace(/\)/g, "%29");
}

/** 「定位原句」的 URI:点开后插件在精读视图里定位并闪烁这一句。 */
export function locateUri(path: string, sentence: string, vault?: string): string {
	const q = sentence.replace(/\s+/g, " ").trim().slice(0, 160);
	let uri = `obsidian://read-lens?file=${encodeUriPart(path)}&q=${encodeUriPart(q)}`;
	if (vault) uri += `&vault=${encodeUriPart(vault)}`;
	return uri;
}

/** 「定位原句」链接(卡片文本里的 Markdown 写法)。 */
export function locateLink(path: string, sentence: string, vault?: string): string {
	return `[↗ 定位原句](${locateUri(path, sentence, vault)})`;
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
	let sourcePath: string | undefined;
	let vault: string | undefined;
	for (let i = 1; i < lines.length; i++) {
		const raw = lines[i];
		const s = raw.trim();
		if (!s) continue;
		if (s.startsWith("%%")) continue; // 元信息行(见 vocab/book.ts)
		if (s.startsWith(">")) {
			sentenceLines.push(s.replace(/^>\s?/, ""));
			continue;
		}
		if (s.startsWith("[↗")) {
			// 「定位原句」链接:只取 vault 名保留下来,其余由 sourcePath + sentence 重新生成
			const vm = s.match(/[?&]vault=([^&)\s]+)/);
			if (vm) {
				try {
					vault = decodeURIComponent(vm[1]);
				} catch {
					/* 坏编码就丢掉 */
				}
			}
			continue;
		}
		const src = s.match(/^—\s*\[\[([^\]]+)\]\]/);
		if (src) {
			const [target, alias] = src[1].split("|").map((x) => x.trim());
			if (alias !== undefined || target.includes("/")) {
				sourcePath = /\.md$/i.test(target) ? target : `${target}.md`;
				source = alias || basenameOf(target);
			} else {
				source = target;
			}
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
	if (sourcePath) card.sourcePath = sourcePath;
	if (vault) card.vault = vault;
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
		doc: pruneArticleNodes({
			nodes: doc.nodes.filter((n) => !removedIds.has(n.id)),
			edges: doc.edges.filter((e) => !removedIds.has(e.fromNode) && !removedIds.has(e.toNode)),
		}),
		removed,
	};
}

/** 文章节点已经没有连线(词都删光了)就一并删掉;组里没剩任何节点时也删组。 */
export function pruneArticleNodes(doc: CanvasDoc): CanvasDoc {
	const linked = new Set<string>();
	for (const e of doc.edges) {
		linked.add(e.fromNode);
		linked.add(e.toNode);
	}
	const dropIds = new Set(
		doc.nodes.filter((n) => n.id.startsWith(ART_PREFIX) && !linked.has(n.id)).map((n) => n.id)
	);
	if (dropIds.size === 0) return doc;
	const rest = doc.nodes.filter((n) => !dropIds.has(n.id));
	const nodes = rest.filter((g) => {
		if (g.type !== "group") return true;
		const dropped = doc.nodes.some((n) => dropIds.has(n.id) && insideGroup(g, n));
		if (!dropped) return true; // 不是我们清掉的文章所在的组,别动
		return rest.some((n) => n.type !== "group" && insideGroup(g, n));
	});
	return { nodes, edges: doc.edges.filter((e) => !dropIds.has(e.fromNode) && !dropIds.has(e.toNode)) };
}

/** 替换某个节点的文本(按词形定位);返回新文档与是否改动。 */
export function setCardText(
	doc: CanvasDoc,
	word: string,
	text: string,
	opts: { color?: string | null } = {}
): { doc: CanvasDoc; changed: boolean } {
	const key = word.trim().toLowerCase();
	if (!key) return { doc, changed: false };
	let changed = false;
	const nodes = doc.nodes.map((n) => {
		if (n.type !== "text" || wordFromNodeText(n.text) !== key) return n;
		changed = true;
		const next = { ...n, text };
		if (opts.color === null) delete next.color;
		else if (typeof opts.color === "string") next.color = opts.color;
		return next;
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

function insideGroup(
	g: { x: number; y: number; width: number; height: number },
	n: { x: number; y: number; width: number; height: number }
): boolean {
	const cx = n.x + n.width / 2;
	const cy = n.y + n.height / 2;
	return cx >= g.x && cx <= g.x + g.width && cy >= g.y && cy <= g.y + g.height;
}

/** 小而稳的字符串哈希(FNV-1a),用来给文章生成稳定的节点 id。 */
function shortHash(s: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h.toString(16).padStart(8, "0");
}

/** 一篇文章的节点 id(同一路径永远得到同一个 id,重复加词时能找回)。 */
export function articleNodeId(sourcePath: string): string {
	return ART_PREFIX + shortHash(sourcePath);
}
function groupNodeId(sourcePath: string): string {
	return "rl-grp-" + shortHash(sourcePath);
}

/** 文章节点文本:双链到原文。 */
export function articleNodeText(sourcePath: string, name?: string): string {
	const n = name || basenameOf(sourcePath);
	return `📄 [[${sourcePath.replace(/\.md$/i, "")}|${n}]]`;
}

/**
 * 把词放进它来源文章的分组里:
 *   组(label=文章名)包着:文章节点(双链原文) + 词卡片(2 列网格),文章 → 词 各连一条线。
 * 组按创建顺序从左到右排,只向下长高,所以不同文章的组永远不会重叠。
 */
function placeInArticleGroup(nodes: CanvasAnyNode[], edges: CanvasEdge[], card: VocabCard, text: string, stage: CardStage): void {
	const path = card.sourcePath as string;
	const name = card.source || basenameOf(path);
	const gid = groupNodeId(path);
	const aid = articleNodeId(path);

	let group = nodes.find((n): n is CanvasGroupNode => n.id === gid && n.type === "group");
	if (!group) {
		const groups = nodes.filter((n) => n.type === "group");
		const x = groups.length
			? Math.max(...groups.map((g) => g.x + g.width)) + GROUP_GAP
			: GROUP_X0;
		group = {
			id: gid,
			type: "group",
			label: name,
			x: Math.max(x, GROUP_X0),
			y: GROUP_Y0,
			width: GROUP_W,
			height: GROUP_PAD * 2 + ART_H,
			color: "5",
		};
		nodes.push(group);
	}
	let art = nodes.find((n) => n.id === aid);
	if (!art) {
		art = {
			id: aid,
			type: "text",
			text: articleNodeText(path, name),
			x: group.x + GROUP_PAD,
			y: group.y + GROUP_PAD,
			width: ART_W,
			height: ART_H,
			color: "5",
		};
		nodes.push(art);
	}

	const cardsTop = art.y + art.height + GAP_Y;
	const pos = nextFreeSlot({ nodes, edges }, CARD_W, CARD_H, {
		x0: group.x + GROUP_PAD,
		y0: cardsTop,
		cols: GROUP_COLS,
	});
	const id = makeId("rl");
	const color = stageColor(stage);
	const node: CanvasNode = { id, type: "text", text, x: pos.x, y: pos.y, width: CARD_W, height: CARD_H };
	if (color) node.color = color;
	nodes.push(node);
	edges.push({
		id: makeId("rle"),
		fromNode: aid,
		toNode: id,
		fromSide: "bottom",
		toSide: "top",
	});

	// 组随内容向下长高(新节点可能还落在组外,所以按水平范围而不是中心点判断归属)
	const g = group;
	const bottom = Math.max(
		...nodes
			.filter((n) => n.type !== "group" && n.x >= g.x && n.x + n.width <= g.x + g.width && n.y >= g.y)
			.map((n) => n.y + n.height)
	);
	g.height = Math.max(g.height, bottom + GROUP_PAD - g.y);
}

/**
 * 把若干词加进画布文档(纯函数,返回新文档 + 实际新增的词)。
 * 已存在的词跳过(去重)。有来源路径的词按文章分组并连到文章节点;没有的平铺在左侧网格。
 * textOf 可自定义节点文本(main.ts 用它附加元信息),不传则用 cardMarkdown。
 */
export function addCardsToDoc(
	doc: CanvasDoc,
	cards: VocabCard[],
	opts: { textOf?: (c: VocabCard) => string; stage?: CardStage } = {}
): { doc: CanvasDoc; added: VocabCard[] } {
	const existing = existingWords(doc);
	const nodes = doc.nodes.slice();
	const edges = doc.edges.slice();
	const added: VocabCard[] = [];
	const stage = opts.stage ?? "learning";

	for (const card of cards) {
		const key = card.word.trim().toLowerCase();
		if (!key || existing.has(key)) continue;
		const text = opts.textOf ? opts.textOf(card) : cardMarkdown(card);
		if (card.sourcePath) {
			placeInArticleGroup(nodes, edges, card, text, stage);
		} else {
			const pos = nextFreeSlot({ nodes, edges }, CARD_W, CARD_H, { cols: 4 });
			const node: CanvasNode = {
				id: makeId("rl"),
				type: "text",
				text,
				x: pos.x,
				y: pos.y,
				width: CARD_W,
				height: CARD_H,
			};
			const color = stageColor(stage);
			if (color) node.color = color;
			nodes.push(node);
		}
		existing.add(key);
		added.push(card);
	}
	return { doc: { nodes, edges }, added };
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
