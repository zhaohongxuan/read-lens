// 整篇文章分析:侧车 JSON 的读写与失效判断。纯函数(文件 IO 由调用方做)。
//
// 侧车位置:vault 内 .readlens/<路径编码>.json
//   - 放 vault 内是为了能随 iCloud 同步、多设备共享
//   - 隐藏目录,不污染笔记列表
//
// 失效策略:按**分块哈希**判断。笔记改动后只有哈希变了的块需要重算,
// 其余块直接复用缓存。

import type { ArticleAnalysis, ArticleSummaryContent } from "./prompt";

export const STORE_VERSION = 1;

export interface ChunkResult extends ArticleAnalysis {
	/** 该块的内容哈希(与 chunk.ts 的 hash 一致) */
	hash: string;
	/** 块内词数(便于统计与展示) */
	words?: number;
	/** 分析所用模型(便于判断是否需要重算) */
	model?: string;
	/** 分析时间(ISO) */
	at?: string;
	/** 该块分析失败时的错误信息(存在则视为未完成) */
	error?: string;
}

/** 用户手动添加的句子分析(选中一句后手动分析,优先于 LLM 结果展示)。 */
export interface ManualQuote {
	/** 原文逐字片段(用户选中的那句) */
	quote: string;
	/** 中文讲解 */
	explain: string;
	/** 中文翻译(可选) */
	translation?: string;
}

/** 全文摘要(LLM 生成,按全文哈希失效)。 */
export interface ArticleSummary extends ArticleSummaryContent {
	/** 生成时的全文哈希;与当前不一致说明原文改过 */
	contentHash: string;
	model?: string;
	at?: string;
}

export interface ArticleStore {
	version: number;
	/** 笔记路径(相对 vault) */
	source: string;
	/** 全文内容哈希 */
	contentHash: string;
	/** 目标模型;与当前设置不同则需要重算 */
	model?: string;
	/** 各分块结果 */
	chunks: ChunkResult[];
	/** 最近更新时间(ISO) */
	updatedAt?: string;
	/** 用户手动添加的词(优先于 LLM 结果展示) */
	manualVocab?: { word: string; reason?: string }[];
	/** 用户手动添加的句子分析(选中句子后手动分析) */
	manualQuotes?: ManualQuote[];
	/** 用户删除(隐藏)的词 —— 渲染时跳过,重新分析也不会再出现 */
	removedWords?: string[];
	/** 用户删除(隐藏)的难点句(按 quote 原文匹配) */
	removedQuotes?: string[];
	/** 全文摘要 */
	summary?: ArticleSummary;
}

/** 侧车文件名:把笔记路径编码成安全的文件名。 */
export function storeFileName(sourcePath: string): string {
	// 保留可读性,同时去掉路径分隔符等危险字符
	const safe = sourcePath
		.replace(/\.md$/i, "")
		.replace(/[\\/:*?"<>|]+/g, "_")
		.replace(/\s+/g, "_")
		.slice(0, 120);
	return `${safe}.json`;
}

/** 侧车相对 vault 的完整路径。 */
export function storePath(sourcePath: string, dir = ".readlens"): string {
	return `${dir}/${storeFileName(sourcePath)}`;
}

export function emptyStore(source: string, contentHash: string, model?: string): ArticleStore {
	return { version: STORE_VERSION, source, contentHash, model, chunks: [] };
}

/** 解析侧车内容;空/损坏/版本不符返回 null。 */
export function parseStore(raw: string | null | undefined): ArticleStore | null {
	if (!raw) return null;
	try {
		const j = JSON.parse(raw) as ArticleStore;
		if (!j || typeof j !== "object") return null;
		if (j.version !== STORE_VERSION) return null;
		if (typeof j.source !== "string") return null;
		if (!Array.isArray(j.chunks)) return null;
		// 清洗:丢掉结构不对的块
		j.chunks = j.chunks.filter(
			(c) => c && typeof c.hash === "string" && Array.isArray(c.vocab) && Array.isArray(c.difficult)
		);
		// 清洗手动词与已删除词
		j.manualVocab = Array.isArray(j.manualVocab)
			? j.manualVocab.filter((v) => v && typeof v.word === "string" && v.word.trim())
			: [];
		// 清洗手动句子(只保留结构完整的条目,字段统一 trim)
		j.manualQuotes = Array.isArray(j.manualQuotes)
			? j.manualQuotes
					.filter(
						(q): q is ManualQuote =>
							!!q &&
							typeof q.quote === "string" &&
							q.quote.trim().length > 0 &&
							typeof q.explain === "string" &&
							q.explain.trim().length > 0
					)
					.map((q) => {
						const out: ManualQuote = { quote: q.quote.trim(), explain: q.explain.trim() };
						if (typeof q.translation === "string" && q.translation.trim()) {
							out.translation = q.translation.trim();
						}
						return out;
					})
			: [];
		j.removedWords = Array.isArray(j.removedWords)
			? j.removedWords.filter((w) => typeof w === "string" && w.trim())
			: [];
		j.removedQuotes = Array.isArray(j.removedQuotes)
			? j.removedQuotes.filter((q) => typeof q === "string" && q.trim())
			: [];
		j.summary = cleanSummary(j.summary);
		return j;
	} catch {
		return null;
	}
}

export function serializeStore(store: ArticleStore): string {
	return JSON.stringify(store, null, 2) + "\n";
}

/** 找出已有缓存(按哈希)。 */
export function findChunk(store: ArticleStore | null, hash: string): ChunkResult | undefined {
	if (!store) return undefined;
	return store.chunks.find((c) => c.hash === hash && !c.error);
}

/**
 * 判断哪些块需要(重新)分析。
 * @param currentHashes 当前全文分块的哈希列表(顺序即块序)
 * @param model 当前模型;与缓存不同则全部重算
 */
export function pendingHashes(
	store: ArticleStore | null,
	currentHashes: string[],
	model?: string
): string[] {
	if (!store) return currentHashes.slice();
	if (model && store.model && model !== store.model) return currentHashes.slice();
	return currentHashes.filter((h) => !findChunk(store, h));
}

/**
 * 找出「有缓存、但还是旧版结果(没有 phrases 字段)」的块。
 * 词组是后来加的分析项:旧缓存里没有,得重新分析这一块才能补上。
 * 解析侧车时**不会**把缺失的 phrases 补成空数组,正是为了在这里认出旧结果。
 */
export function missingPhrases(
	store: ArticleStore | null,
	currentHashes: string[]
): string[] {
	if (!store) return [];
	return currentHashes.filter((h) => {
		const c = findChunk(store, h);
		return !!c && !Array.isArray(c.phrases);
	});
}

/** 是否所有块都有缓存。 */
export function isComplete(
	store: ArticleStore | null,
	currentHashes: string[],
	model?: string
): boolean {
	return pendingHashes(store, currentHashes, model).length === 0;
}

/**
 * 合并新结果:按哈希替换/追加,然后**只保留当前仍存在的块**(剪掉过期块)。
 */
export function mergeChunks(
	store: ArticleStore,
	results: ChunkResult[],
	currentHashes: string[]
): ArticleStore {
	const byHash = new Map<string, ChunkResult>();
	for (const c of store.chunks) byHash.set(c.hash, c);
	for (const r of results) byHash.set(r.hash, r);

	const keep = new Set(currentHashes);
	const chunks = currentHashes
		.map((h) => byHash.get(h))
		.filter((c): c is ChunkResult => !!c && keep.has(c.hash));

	return {
		...store,
		version: STORE_VERSION,
		chunks,
		updatedAt: new Date().toISOString(),
	};
}

/**
 * 只替换各块的**重点词**,保留已缓存的难点句(「按词汇水平重选重点词」用)。
 * 块不存在时新建(难点句为空);过期块照样剪掉。
 */
export function mergeVocab(
	store: ArticleStore,
	results: { hash: string; vocab: ArticleAnalysis["vocab"]; model?: string; at?: string }[],
	currentHashes: string[]
): ArticleStore {
	const byHash = new Map<string, ChunkResult>();
	for (const c of store.chunks) byHash.set(c.hash, c);
	const incoming = new Map(results.map((r) => [r.hash, r]));

	const chunks = currentHashes
		.map((h) => {
			const existing = byHash.get(h);
			const r = incoming.get(h);
			if (!existing && !r) return undefined;
			const base: ChunkResult = existing ?? {
				hash: h,
				vocab: [],
				difficult: [],
				phrases: [],
			};
			if (!r) return base;
			return {
				...base,
				vocab: r.vocab,
				model: r.model ?? base.model,
				at: r.at ?? base.at,
				// 重选成功:清掉之前「整块失败」的标记
				error: undefined,
			};
		})
		.filter((c): c is ChunkResult => !!c);

	return {
		...store,
		version: STORE_VERSION,
		chunks,
		updatedAt: new Date().toISOString(),
	};
}

/** 汇总统计(用于进度/结果展示)。 */
export function summarize(chunks: ChunkResult[]): {
	chunks: number;
	vocab: number;
	difficult: number;
	phrases: number;
	failed: number;
} {
	return {
		chunks: chunks.length,
		vocab: chunks.reduce((n, c) => n + c.vocab.length, 0),
		difficult: chunks.reduce((n, c) => n + c.difficult.length, 0),
		// 旧版侧车没有 phrases 字段,按 0 计
		phrases: chunks.reduce((n, c) => n + (c.phrases?.length ?? 0), 0),
		failed: chunks.filter((c) => !!c.error).length,
	};
}

// ---------------------------------------------------------------- 手动词 / 删除词

const normWord = (w: string): string => w.trim().toLowerCase();

/** 手动添加一个词(已存在或已被删除则不重复加)。 */
export function addManualWord(
	store: ArticleStore,
	word: string,
	reason?: string
): { store: ArticleStore; added: boolean } {
	const w = normWord(word);
	if (!w) return { store, added: false };
	const manual = store.manualVocab ?? [];
	if (manual.some((v) => normWord(v.word) === w)) return { store, added: false };
	// 若该词此前被删过,加回来时从删除列表移除
	const removed = (store.removedWords ?? []).filter((x) => normWord(x) !== w);
	return {
		store: {
			...store,
			manualVocab: [...manual, { word: w, reason }],
			removedWords: removed,
			updatedAt: new Date().toISOString(),
		},
		added: true,
	};
}

/** 删除一个词(从手动词与所有分块结果里隐藏,并记入 removedWords)。 */
export function removeWord(store: ArticleStore, word: string): ArticleStore {
	const w = normWord(word);
	if (!w) return store;
	const removed = new Set((store.removedWords ?? []).map(normWord));
	removed.add(w);
	return {
		...store,
		manualVocab: (store.manualVocab ?? []).filter((v) => normWord(v.word) !== w),
		removedWords: Array.from(removed),
		updatedAt: new Date().toISOString(),
	};
}

/** 该词是否已被用户删除。 */
export function isRemoved(store: ArticleStore | null, word: string): boolean {
	if (!store) return false;
	const w = normWord(word);
	return (store.removedWords ?? []).some((x) => normWord(x) === w);
}

/** 汇总时把手动词也算进重点词,并排除已删除的词。 */
export function visibleVocab(store: ArticleStore | null): { word: string; reason?: string }[] {
	if (!store) return [];
	const removed = new Set((store.removedWords ?? []).map(normWord));
	const out: { word: string; reason?: string }[] = [];
	const seen = new Set<string>();
	// 手动词优先
	for (const v of store.manualVocab ?? []) {
		const w = normWord(v.word);
		if (removed.has(w) || seen.has(w)) continue;
		seen.add(w);
		out.push({ word: w, reason: v.reason });
	}
	for (const c of store.chunks) {
		for (const v of c.vocab) {
			const w = normWord(v.word);
			if (removed.has(w) || seen.has(w)) continue;
			seen.add(w);
			out.push({ word: w, reason: v.reason });
		}
	}
	return out;
}

// ---------------------------------------------------------------- 删除难点句

/** 归一化 quote(忽略首尾空白与大小写差异)。 */
const normQuote = (q: string): string => q.trim().replace(/\s+/g, " ").toLowerCase();

/** 对外:quote 的比较键(视图层用它判断「是不是同一句」)。 */
export const quoteKey = normQuote;

/** 删除一个难点句(记入 removedQuotes,重新分析也不会再出现)。 */
export function removeQuote(store: ArticleStore, quote: string): ArticleStore {
	const key = normQuote(quote);
	if (!key) return store;
	const set = new Set((store.removedQuotes ?? []).map(normQuote));
	set.add(key);
	return {
		...store,
		removedQuotes: Array.from(set),
		updatedAt: new Date().toISOString(),
	};
}

/** 该难点句是否已被用户删除。 */
export function isQuoteRemoved(store: ArticleStore | null, quote: string): boolean {
	if (!store) return false;
	const key = normQuote(quote);
	if (!key) return false;
	return (store.removedQuotes ?? []).some((q) => normQuote(q) === key);
}

// ---------------------------------------------------------------- 手动句子分析

/** 找出侧车里手动添加的某句(按归一化 quote 匹配)。 */
export function findManualQuote(
	store: ArticleStore | null,
	quote: string
): ManualQuote | undefined {
	if (!store) return undefined;
	const key = normQuote(quote);
	if (!key) return undefined;
	return (store.manualQuotes ?? []).find((q) => normQuote(q.quote) === key);
}

/** 该句是否是用户手动添加的。 */
export function isManualQuote(store: ArticleStore | null, quote: string): boolean {
	return !!findManualQuote(store, quote);
}

/**
 * 手动添加一句的分析(已存在则不重复加)。
 * 若该句此前被删过,加回来时从删除列表里移除。
 */
export function addManualQuote(
	store: ArticleStore,
	quote: string,
	explain: string,
	translation?: string
): { store: ArticleStore; added: boolean } {
	const q = quote.trim();
	const e = explain.trim();
	if (!q || !e) return { store, added: false };
	const key = normQuote(q);
	const manual = store.manualQuotes ?? [];
	if (manual.some((m) => normQuote(m.quote) === key)) return { store, added: false };
	const entry: ManualQuote = { quote: q, explain: e };
	if (translation?.trim()) entry.translation = translation.trim();
	return {
		store: {
			...store,
			manualQuotes: [...manual, entry],
			removedQuotes: (store.removedQuotes ?? []).filter((x) => normQuote(x) !== key),
			updatedAt: new Date().toISOString(),
		},
		added: true,
	};
}

/** 覆盖更新某句手动分析(重新分析时用;不存在则追加)。 */
export function updateManualQuote(
	store: ArticleStore,
	quote: string,
	explain: string,
	translation?: string
): ArticleStore {
	const q = quote.trim();
	const e = explain.trim();
	if (!q || !e) return store;
	const key = normQuote(q);
	const entry: ManualQuote = { quote: q, explain: e };
	if (translation?.trim()) entry.translation = translation.trim();
	const manual = store.manualQuotes ?? [];
	const next = manual.some((m) => normQuote(m.quote) === key)
		? manual.map((m) => (normQuote(m.quote) === key ? entry : m))
		: [...manual, entry];
	return {
		...store,
		manualQuotes: next,
		removedQuotes: (store.removedQuotes ?? []).filter((x) => normQuote(x) !== key),
		updatedAt: new Date().toISOString(),
	};
}

/** 移除某句手动分析(只从 manualQuotes 里删,不影响 removedQuotes)。 */
export function removeManualQuote(store: ArticleStore, quote: string): ArticleStore {
	const key = normQuote(quote);
	if (!key) return store;
	const manual = store.manualQuotes ?? [];
	if (!manual.some((m) => normQuote(m.quote) === key)) return store;
	return {
		...store,
		manualQuotes: manual.filter((m) => normQuote(m.quote) !== key),
		updatedAt: new Date().toISOString(),
	};
}

// ---------------------------------------------------------------- 全文摘要

function cleanSummary(raw: unknown): ArticleSummary | undefined {
	const s = raw as Partial<ArticleSummary> | null | undefined;
	if (!s || typeof s !== "object") return undefined;
	if (typeof s.gist !== "string" || !s.gist.trim() || typeof s.contentHash !== "string") {
		return undefined;
	}
	const strings = (v: unknown) =>
		(Array.isArray(v) ? v : []).filter((x): x is string => typeof x === "string" && !!x.trim());
	return {
		gist: s.gist.trim(),
		points: strings(s.points),
		tags: strings(s.tags),
		contentHash: s.contentHash,
		model: typeof s.model === "string" ? s.model : undefined,
		at: typeof s.at === "string" ? s.at : undefined,
	};
}

/** 写入摘要(覆盖旧的)。 */
export function setSummary(store: ArticleStore, summary: ArticleSummary): ArticleStore {
	return { ...store, summary, updatedAt: new Date().toISOString() };
}

/** 摘要是否可直接复用:存在、原文没改、(给了 model 时)模型一致。 */
export function isSummaryFresh(
	store: ArticleStore | null,
	contentHash: string,
	model?: string
): boolean {
	const s = store?.summary;
	if (!s || s.contentHash !== contentHash) return false;
	return !model || !s.model || s.model === model;
}
