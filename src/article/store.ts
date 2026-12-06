// 整篇文章分析:侧车 JSON 的读写与失效判断。纯函数(文件 IO 由调用方做)。
//
// 侧车位置:vault 内 .readlens/<路径编码>.json
//   - 放 vault 内是为了能随 iCloud 同步、多设备共享
//   - 隐藏目录,不污染笔记列表
//
// 失效策略:按**分块哈希**判断。笔记改动后只有哈希变了的块需要重算,
// 其余块直接复用缓存。

import type { ArticleAnalysis } from "./prompt";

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
	/** 用户删除(隐藏)的词 —— 渲染时跳过,重新分析也不会再出现 */
	removedWords?: string[];
	/** 用户删除(隐藏)的难点句(按 quote 原文匹配) */
	removedQuotes?: string[];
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
		j.removedWords = Array.isArray(j.removedWords)
			? j.removedWords.filter((w) => typeof w === "string" && w.trim())
			: [];
		j.removedQuotes = Array.isArray(j.removedQuotes)
			? j.removedQuotes.filter((q) => typeof q === "string" && q.trim())
			: [];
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

/** 汇总统计(用于进度/结果展示)。 */
export function summarize(chunks: ChunkResult[]): {
	chunks: number;
	vocab: number;
	difficult: number;
	failed: number;
} {
	return {
		chunks: chunks.length,
		vocab: chunks.reduce((n, c) => n + c.vocab.length, 0),
		difficult: chunks.reduce((n, c) => n + c.difficult.length, 0),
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
