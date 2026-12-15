// 生词本的纯逻辑:从 Canvas 卡片文本里读回结构、读写元信息、搜索/筛选/排序/分组。
// 不依赖 obsidian / DOM,可直接单测(存储仍然是 Canvas,见 src/canvas.ts)。
//
// 元信息(加入时间 / 阶段 / 标签)写在卡片文本末尾的一行隐藏注释里:
//   %% rl:{"at":"2026-12-07T07:00:00.000Z","stage":"ignored","tags":["tech"]} %%
// Obsidian 渲染 Markdown 时会隐藏 %%…%%,所以在 Canvas 里看不到,却能读回来;
// 而且不依赖 Canvas 的 JSON 字段(那些字段 Obsidian 保存时可能丢掉)。

import {
	addCardsToDoc,
	cardMarkdown,
	parseCardMarkdown,
	setCardText,
	stageColor,
	type CanvasDoc,
	type VocabCard,
} from "../canvas";

/**
 * 生词本里的阶段(刻意不做间隔重复:本插件是阅读助手,不是复习工具)。
 *   learning 学习中(默认) / mastered 已掌握
 * 「已掌握」的词不出精读卡片、不做弱高亮;以前存在单独的「已掌握词汇」Canvas,现在合并为一个阶段。
 * 旧版的 ignored(不学习)已移除:读到旧卡片时按 mastered 处理,免得这些词重新出现在精读里。
 */
export type VocabStage = "learning" | "mastered";

const STAGE_SET = new Set<string>(["learning", "mastered"]);
const isStage = (v: unknown): v is VocabStage => typeof v === "string" && STAGE_SET.has(v);

/** Anki 同步信息:Anki 笔记 id、幂等 key、上次同步时的内容哈希、同步时间。 */
export interface VocabAnki {
	id: string;
	key: string;
	hash: string;
	at: string;
}

export interface VocabMeta {
	/** 加入时间(ISO) */
	at?: string;
	/** learning=学习中(默认);mastered=已掌握(精读里不再出卡片和高亮) */
	stage?: VocabStage;
	tags?: string[];
	/** 已推送到 Anki 的笔记(没同步过就没有) */
	anki?: VocabAnki;
}

export interface VocabEntry extends VocabCard {
	meta: VocabMeta;
	/** 所在 Canvas 节点 id */
	nodeId: string;
}

const META_RE = /^\s*%%\s*rl:(\{.*\})\s*%%\s*$/;

/** 标签归一化:去掉前导 #、首尾空白,空白与逗号换成连字符,统一小写(筛选时不区分大小写)。 */
export function normalizeTag(tag: string): string {
	return tag.trim().replace(/^#+/, "").replace(/[\s,]+/g, "-").toLowerCase();
}

/** 把元信息编码成一行隐藏注释。 */
export function encodeMeta(meta: VocabMeta): string {
	const clean: VocabMeta = {};
	if (meta.at) clean.at = meta.at;
	if (isStage(meta.stage)) clean.stage = meta.stage;
	const tags = (meta.tags ?? []).map(normalizeTag).filter(Boolean);
	if (tags.length > 0) clean.tags = Array.from(new Set(tags));
	if (meta.anki?.id && meta.anki.key && meta.anki.hash) {
		clean.anki = { id: meta.anki.id, key: meta.anki.key, hash: meta.anki.hash, at: meta.anki.at };
	}
	return `%% rl:${JSON.stringify(clean)} %%`;
}

/** 从卡片文本里读出元信息;没有或损坏返回空对象。 */
export function decodeMeta(text: string): VocabMeta {
	for (const line of text.split(/\r?\n/)) {
		const m = line.match(META_RE);
		if (!m) continue;
		try {
			const j = JSON.parse(m[1]) as Partial<VocabMeta> | null;
			if (!j || typeof j !== "object") return {};
			const meta: VocabMeta = {};
			if (typeof j.at === "string" && j.at.trim()) meta.at = j.at;
			if (isStage(j.stage)) meta.stage = j.stage;
			else if (j.stage === "ignored") meta.stage = "mastered"; // 旧版「不学习」已移除
			if (Array.isArray(j.tags)) {
				const tags = j.tags
					.filter((t): t is string => typeof t === "string")
					.map(normalizeTag)
					.filter(Boolean);
				if (tags.length > 0) meta.tags = Array.from(new Set(tags));
			}
			const a = j.anki as Partial<VocabAnki> | undefined;
			if (a && typeof a.id === "string" && typeof a.key === "string" && typeof a.hash === "string") {
				meta.anki = { id: a.id, key: a.key, hash: a.hash, at: typeof a.at === "string" ? a.at : "" };
			}
			return meta;
		} catch {
			return {};
		}
	}
	return {};
}

/** 元信息是否为空(空则不写那一行,保持旧卡片文本原样)。 */
export function isEmptyMeta(meta: VocabMeta): boolean {
	return !meta.at && !meta.stage && !meta.anki && !(meta.tags && meta.tags.length > 0);
}

/** 卡片文本 = 正文 + 元信息行(有元信息才加)。 */
export function cardTextWithMeta(card: VocabCard, meta: VocabMeta): string {
	const body = cardMarkdown(card);
	return isEmptyMeta(meta) ? body : `${body}\n\n${encodeMeta(meta)}`;
}

/** 从 Canvas 文档读出全部生词条目(认不出词形的节点跳过)。 */
export function entriesFromDoc(doc: CanvasDoc): VocabEntry[] {
	const out: VocabEntry[] = [];
	for (const n of doc.nodes) {
		if (n.type !== "text") continue;
		const card = parseCardMarkdown(n.text);
		if (!card) continue;
		out.push({ ...card, meta: decodeMeta(n.text), nodeId: n.id });
	}
	return out;
}

/** 改阶段(返回新元信息,不原地改)。 */
export function withStage(meta: VocabMeta, stage: VocabStage): VocabMeta {
	return { ...meta, stage };
}

/** 追加标签(去重)。 */
export function withTags(meta: VocabMeta, tags: string[]): VocabMeta {
	const next = new Set((meta.tags ?? []).map(normalizeTag).filter(Boolean));
	for (const t of tags) {
		const n = normalizeTag(t);
		if (n) next.add(n);
	}
	return { ...meta, tags: Array.from(next) };
}

/** 记录 Anki 同步信息(返回新元信息,不原地改)。 */
export function withAnki(meta: VocabMeta, anki: VocabAnki): VocabMeta {
	return { ...meta, anki };
}

// ------------------------------------------------------------------ 查询

export type VocabSort = "added" | "rank" | "word";

/** 词条类型:单词 / 词组。词组就是「含空格的词形」(精读里的词组一定是多个词)。 */
export type VocabKind = "word" | "phrase";

/** 判一个词条是单词还是词组。 */
export function entryKind(e: { word: string }): VocabKind {
	return /\s/.test(e.word.trim()) ? "phrase" : "word";
}

export interface VocabQuery {
	/** 关键词:匹配词形 / 释义 / 原句 / 来源 / 标签 */
	q?: string;
	/** any=不按阶段筛;all=全部(不含已掌握);否则按阶段筛 */
	stage?: "any" | "all" | VocabStage;
	/** 来源筛选:"all"=全部;""=无来源;否则精确匹配 */
	source?: string;
	/** 标签筛选(精确匹配) */
	tag?: string;
	/** 类型筛选:any=全部;否则只留单词或只留词组 */
	kind?: "any" | VocabKind;
	sort?: VocabSort;
	/** 词频名次(越小越常见);查不到返回 undefined */
	rankOf?: (word: string) => number | undefined;
}

/** 搜索 + 筛选 + 排序。 */
export function queryEntries(entries: VocabEntry[], query: VocabQuery = {}): VocabEntry[] {
	const q = (query.q ?? "").trim().toLowerCase();
	const stage = query.stage ?? "all";
	const source = query.source ?? "all";
	const tag = query.tag ? normalizeTag(query.tag) : "";
	const kind = query.kind ?? "any";

	let out = entries.filter((e) => {
		const st = e.meta.stage ?? "learning";
		// 「全部」= 还在生词本里的词;已掌握的只在「已掌握」筛选下出现;any 不按阶段筛
		if (stage !== "any" && (stage === "all" ? st === "mastered" : st !== stage)) return false;
		if (source !== "all" && (e.source ?? "") !== source) return false;
		if (tag && !(e.meta.tags ?? []).map(normalizeTag).includes(tag)) return false;
		if (kind !== "any" && entryKind(e) !== kind) return false;
		if (q) {
			const hay = [
				e.word,
				e.meaning ?? "",
				e.sentence ?? "",
				e.source ?? "",
				...(e.meta.tags ?? []),
			]
				.join(" ")
				.toLowerCase();
			if (!hay.includes(q)) return false;
		}
		return true;
	});

	const sort = query.sort ?? "added";
	const rankOf = query.rankOf;
	out = out.slice().sort((a, b) => {
		if (sort === "word") return a.word.localeCompare(b.word);
		if (sort === "rank") {
			const ra = rankOf?.(a.word);
			const rb = rankOf?.(b.word);
			if (ra === undefined && rb === undefined) return a.word.localeCompare(b.word);
			if (ra === undefined) return 1; // 查不到名次的排最后
			if (rb === undefined) return -1;
			return ra - rb || a.word.localeCompare(b.word);
		}
		// added:新的在前;没有时间的排最后
		const ta = a.meta.at ?? "";
		const tb = b.meta.at ?? "";
		if (!ta && !tb) return a.word.localeCompare(b.word);
		if (!ta) return 1;
		if (!tb) return -1;
		return tb.localeCompare(ta) || a.word.localeCompare(b.word);
	});
	return out;
}

/** 各阶段数量:all=全部;learning=学习中(含没写阶段的);mastered=已掌握。 */
export function countByStage(entries: VocabEntry[]): {
	all: number;
	learning: number;
	mastered: number;
} {
	let learning = 0;
	let mastered = 0;
	for (const e of entries) {
		if ((e.meta.stage ?? "learning") === "mastered") mastered++;
		else learning++;
	}
	return { all: entries.length, learning, mastered };
}

/** 各类型数量:all=全部;word=单词;phrase=词组。 */
export function countByKind(entries: VocabEntry[]): {
	all: number;
	word: number;
	phrase: number;
} {
	let word = 0;
	let phrase = 0;
	for (const e of entries) {
		if (entryKind(e) === "phrase") phrase++;
		else word++;
	}
	return { all: entries.length, word, phrase };
}

/** 已掌握的词(小写):精读不出卡片、不做弱高亮。 */
export function masteredWords(entries: VocabEntry[]): Set<string> {
	const out = new Set<string>();
	for (const e of entries) if (e.meta.stage === "mastered") out.add(e.word.toLowerCase());
	return out;
}

/** 还算「在生词本里」的词(小写,不含已掌握):卡片上的「已添加」状态用。 */
export function bookWords(entries: VocabEntry[]): Set<string> {
	const out = new Set<string>();
	for (const e of entries) if (e.meta.stage !== "mastered") out.add(e.word.toLowerCase());
	return out;
}

/**
 * 把旧版「已掌握词汇」Canvas 的词合并进生词本:
 *   - 生词本里已有的词 -> 改为 mastered(保留原有卡片内容与时间、标签)
 *   - 没有的词 -> 新建卡片,阶段 mastered
 * 返回合并后的文档与新增 / 改阶段的数量。纯函数。
 */
export function mergeMasteredIntoBook(
	book: CanvasDoc,
	mastered: CanvasDoc
): { doc: CanvasDoc; added: number; updated: number } {
	const existing = new Map(entriesFromDoc(book).map((e) => [e.word.toLowerCase(), e]));
	let doc = book;
	let updated = 0;
	const toAdd: VocabCard[] = [];
	for (const m of entriesFromDoc(mastered)) {
		const key = m.word.toLowerCase();
		const cur = existing.get(key);
		if (cur) {
			if (cur.meta.stage === "mastered") continue;
			doc = setCardText(doc, cur.word, cardTextWithMeta(cur, withStage(cur.meta, "mastered")), {
				color: stageColor("mastered"),
			}).doc;
			updated++;
		} else if (!toAdd.some((c) => c.word.toLowerCase() === key)) {
			const { meta: _meta, nodeId: _id, ...card } = m;
			toAdd.push(card);
		}
	}
	const r = addCardsToDoc(doc, toAdd);
	doc = r.doc;
	for (const c of r.added) {
		const orig = entriesFromDoc(mastered).find((m) => m.word.toLowerCase() === c.word.toLowerCase());
		doc = setCardText(doc, c.word, cardTextWithMeta(c, withStage(orig?.meta ?? {}, "mastered")), {
			color: stageColor("mastered"),
		}).doc;
	}
	return { doc, added: r.added.length, updated };
}

/** 来源列表(按数量降序),含「无来源」一项。 */
export function listSources(entries: VocabEntry[]): { source: string; count: number }[] {
	const map = new Map<string, number>();
	for (const e of entries) {
		const s = e.source ?? "";
		map.set(s, (map.get(s) ?? 0) + 1);
	}
	return Array.from(map.entries())
		.map(([source, count]) => ({ source, count }))
		.sort((a, b) => b.count - a.count || a.source.localeCompare(b.source));
}

/** 按本地日期分组(YYYY-MM-DD);没有时间的归到空串组,并排在最后。 */
export function groupByDay(entries: VocabEntry[]): { day: string; items: VocabEntry[] }[] {
	const map = new Map<string, VocabEntry[]>();
	for (const e of entries) {
		const day = dayKey(e.meta.at);
		const list = map.get(day);
		if (list) list.push(e);
		else map.set(day, [e]);
	}
	return Array.from(map.entries())
		.map(([day, items]) => ({ day, items }))
		.sort((a, b) => {
			if (!a.day && !b.day) return 0;
			if (!a.day) return 1;
			if (!b.day) return -1;
			return b.day.localeCompare(a.day);
		});
}

/** ISO 时间 -> 本地日期键;无效/缺失返回空串。 */
export function dayKey(at: string | undefined): string {
	if (!at) return "";
	const d = new Date(at);
	if (Number.isNaN(d.getTime())) return "";
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, "0");
	const day = String(d.getDate()).padStart(2, "0");
	return `${y}-${m}-${day}`;
}

/** 分页(页码从 1 开始;越界自动夹到有效范围)。 */
export function paginate<T>(
	items: T[],
	page: number,
	size: number
): { items: T[]; page: number; pages: number; total: number } {
	const per = Math.max(1, Math.floor(size));
	const total = items.length;
	const pages = Math.max(1, Math.ceil(total / per));
	const p = Math.min(Math.max(1, Math.floor(page) || 1), pages);
	return { items: items.slice((p - 1) * per, p * per), page: p, pages, total };
}

/**
 * 把已有的生词本整理成「按文章分组 + 连到文章节点 + 按阶段上色」的样子(旧版是平铺的)。
 * resolve 把卡片上的来源名解析成笔记完整路径(找不到返回 null,该卡片保持原位不动)。
 * 幂等:已经带路径的卡片会重新排布,连线与文章节点按稳定 id 复用。
 */
export function organizeByArticle(
	doc: CanvasDoc,
	resolve: (source: string, sourcePath?: string) => { path: string; vault?: string } | null
): { doc: CanvasDoc; moved: number; recolored: number } {
	// 先按阶段补色:只改「没颜色 / 本插件默认的绿 4 / 紫 6」,用户手动设的其他颜色不动
	const recolored = recolorByStage(doc);
	doc = recolored.doc;
	const entries = entriesFromDoc(doc);
	const movable: { entry: VocabEntry; path: string; vault?: string }[] = [];
	for (const e of entries) {
		const src = e.sourcePath ?? e.source;
		if (!src) continue;
		const hit = resolve(e.source ?? "", e.sourcePath);
		if (hit) movable.push({ entry: e, path: hit.path, vault: hit.vault ?? e.vault });
	}
	if (movable.length === 0) return { doc, moved: 0, recolored: recolored.count };

	// 先拿掉这些词卡片、它们的连线,以及旧的文章节点 / 分组,再按顺序重新放入
	const ids = new Set(movable.map((m) => m.entry.nodeId));
	const kept = doc.nodes.filter(
		(n) => !ids.has(n.id) && n.type !== "group" && !n.id.startsWith("rl-art-")
	);
	const keptGroups = doc.nodes.filter((n) => n.type === "group" && !n.id.startsWith("rl-grp-"));
	const edges = doc.edges.filter(
		(e) => !ids.has(e.fromNode) && !ids.has(e.toNode) && !e.fromNode.startsWith("rl-art-") && !e.toNode.startsWith("rl-art-")
	);
	let next: CanvasDoc = { nodes: [...kept, ...keptGroups], edges };
	// 同一篇文章的词挨在一起;文章按词数从多到少排
	const counts = new Map<string, number>();
	for (const m of movable) counts.set(m.path, (counts.get(m.path) ?? 0) + 1);
	movable.sort(
		(a, b) =>
			(counts.get(b.path) ?? 0) - (counts.get(a.path) ?? 0) ||
			a.path.localeCompare(b.path) ||
			(a.entry.meta.at ?? "").localeCompare(b.entry.meta.at ?? "")
	);
	for (const m of movable) {
		const card: VocabCard = {
			word: m.entry.word,
			phonetic: m.entry.phonetic,
			pos: m.entry.pos,
			meaning: m.entry.meaning,
			sentence: m.entry.sentence,
			source: m.entry.source ?? (m.path.split("/").pop() ?? m.path).replace(/\.md$/i, ""),
			sourcePath: m.path,
			vault: m.vault,
		};
		next = addCardsToDoc(next, [card], {
			textOf: (c) => cardTextWithMeta(c, m.entry.meta),
			stage: m.entry.meta.stage ?? "learning",
		}).doc;
	}
	return { doc: next, moved: movable.length, recolored: recolored.count };
}

/** 按阶段给词卡补色;只覆盖「没颜色 / 4 / 6」,返回新文档与改动数量。 */
export function recolorByStage(doc: CanvasDoc): { doc: CanvasDoc; count: number } {
	const want = new Map<string, string | null>();
	for (const e of entriesFromDoc(doc)) want.set(e.nodeId, stageColor(e.meta.stage ?? "learning"));
	let count = 0;
	const nodes = doc.nodes.map((n) => {
		if (n.type !== "text" || !want.has(n.id)) return n;
		const cur = n.color;
		if (cur !== undefined && cur !== "4" && cur !== "6") return n;
		const target = want.get(n.id) ?? undefined;
		if (cur === target) return n;
		count++;
		const next = { ...n };
		if (target === undefined) delete next.color;
		else next.color = target;
		return next;
	});
	return { doc: count > 0 ? { nodes, edges: doc.edges } : doc, count };
}
