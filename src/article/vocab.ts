// 整篇文章分析:本地词典「弱高亮」候选词。纯逻辑(词典通过注入提供)。
//
// 弱高亮**不调 LLM**:全文分词 -> 批量查本地 ECDICT -> 按难度过滤。
// 瞬间完成、零 token、任意长度。
//
// 注意:1 万词文章里难度 >=3 的词可能 500+,所以弱高亮样式要淡,且可在设置里关闭。

import { contentWords } from "../tokenize";
import type { DictEntry } from "../dict";

export interface WeakVocabItem {
	word: string;
	level: number;
	tag?: string;
	phonetic?: string;
	meaning?: string;
}

export interface CollectOptions {
	/** 最低难度(低于此等级的不高亮),默认取设置值。仅用于「查不到词频名次」的词 */
	minLevel?: number;
	/**
	 * 词汇水平 N:词频名次 ≤ N 的词视为已知,不高亮。
	 * 不传则不按名次过滤(只按难度)。
	 */
	minRank?: number;
	/** 最多收集多少个(防止超长文章产生过多高亮),默认 800 */
	limit?: number;
}

/** 词典最小接口:便于注入与测试。 */
export interface DictLike {
	lookupMany(words: string[]): Promise<DictEntry[]>;
}

/**
 * 收集全文里值得弱高亮的词。
 * @param text 全文纯文本(归一化后的段落拼接即可)
 */
export async function collectWeakVocab(
	text: string,
	dict: DictLike,
	opts: CollectOptions = {}
): Promise<WeakVocabItem[]> {
	const minLevel = opts.minLevel ?? 3;
	const minRank = opts.minRank;
	const limit = opts.limit ?? 800;

	const words = contentWords(text);
	if (words.length === 0) return [];

	const entries = await dict.lookupMany(words);
	const out: WeakVocabItem[] = [];
	const seen = new Set<string>();
	for (const e of entries) {
		// 有词频名次:按「词汇水平」过滤(名次 ≤ N = 已知);没有名次:退回难度过滤
		if (minRank !== undefined && e.freq && e.freq > 0) {
			if (e.freq <= minRank) continue;
		} else if (e.level < minLevel) {
			continue;
		}
		const key = e.word.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({
			word: key,
			level: e.level,
			tag: e.tag,
			phonetic: e.phonetic,
			meaning: e.translation,
		});
		if (out.length >= limit) break;
	}
	return out;
}
