// 词汇水平(「我认识最常用的 N 个词」)的纯逻辑:分档、单词三态分类、覆盖率、档位样例词、预览分片。
// 不依赖 obsidian / DOM,可单测。
//
// 模型(与 Language Reactor 的做法一致):
//   已知   rank ≤ N
//   学习中 N < rank ≤ 2N
//   罕见   rank > 2N
// rank 来自 ECDICT 的词频名次;查不到名次的词由调用方决定(默认当已知,避免把人名/缩写全标出来)。

/** 可选档位(与截图一致:0 表示「还没有」)。 */
export const LEVEL_BANDS: readonly number[] = [
	0, 100, 200, 300, 500, 700, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 8000, 10000,
];

export type WordStatus = "known" | "learning" | "rare";

export interface RankedWord {
	word: string;
	rank: number;
}

/** 把任意数字夹到最近的可选档位。 */
export function nearestBand(n: number): number {
	if (!Number.isFinite(n) || n <= 0) return 0;
	let best = LEVEL_BANDS[0];
	for (const b of LEVEL_BANDS) {
		if (Math.abs(b - n) < Math.abs(best - n)) best = b;
	}
	return best;
}

/**
 * 单词三态分类。
 * @param rank 词频名次;undefined / ≤0 表示查不到
 * @param level 词汇水平 N
 * @param unknownIsKnown 查不到名次时是否当「已知」(默认 true)
 */
export function classifyWord(
	rank: number | undefined,
	level: number,
	unknownIsKnown = true
): WordStatus {
	if (rank === undefined || rank <= 0) return unknownIsKnown ? "known" : "rare";
	if (rank <= level) return "known";
	if (rank <= level * 2) return "learning";
	return "rare";
}

/** 该词是否需要高亮(未知 = 学习中 + 罕见)。 */
export function isUnknown(rank: number | undefined, level: number, unknownIsKnown = true): boolean {
	return classifyWord(rank, level, unknownIsKnown) !== "known";
}

/**
 * 某档的样例词:在该档的 rank 区间里等距取样(按名次升序的 list)。
 * 只取纯字母、长度 ≥ 3 的词,避免把缩写和符号放进样例。
 */
export function bandSamples(
	list: RankedWord[],
	lo: number,
	hi: number,
	max = 6
): string[] {
	const inBand = list.filter(
		(w) => w.rank > lo && w.rank <= hi && w.word.length >= 3 && /^[a-z][a-z'-]*$/.test(w.word)
	);
	if (inBand.length === 0) return [];
	const step = Math.max(1, Math.floor(inBand.length / max));
	const out: string[] = [];
	for (let i = 0; i < inBand.length && out.length < max; i += step) out.push(inBand[i].word);
	return out;
}

export interface PreviewSegment {
	text: string;
	/** 只有词才有;分隔符(空格/标点)为 undefined */
	status?: WordStatus;
}

/** 文本里的词 token(小写)与它们在原文中的区间。 */
export function wordTokens(text: string): { word: string; start: number; end: number }[] {
	const out: { word: string; start: number; end: number }[] = [];
	const re = /[A-Za-z][A-Za-z'-]*/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text)) !== null) {
		out.push({ word: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length });
	}
	return out;
}

/**
 * 把文本切成「词 / 非词」片段并给词标状态(预览着色用)。
 * @param rankOf 词 -> 名次;查不到返回 undefined
 */
export function previewSegments(
	text: string,
	rankOf: (word: string) => number | undefined,
	level: number,
	unknownIsKnown = true
): PreviewSegment[] {
	const out: PreviewSegment[] = [];
	let cursor = 0;
	for (const t of wordTokens(text)) {
		if (t.start > cursor) out.push({ text: text.slice(cursor, t.start) });
		out.push({
			text: text.slice(t.start, t.end),
			status: classifyWord(rankOf(t.word), level, unknownIsKnown),
		});
		cursor = t.end;
	}
	if (cursor < text.length) out.push({ text: text.slice(cursor) });
	return out;
}

/** 三态占比(按词次统计,合计为 1)。 */
export function statusShares(
	text: string,
	rankOf: (word: string) => number | undefined,
	level: number,
	unknownIsKnown = true
): { known: number; learning: number; rare: number } {
	const counts = { known: 0, learning: 0, rare: 0 };
	const tokens = wordTokens(text);
	if (tokens.length === 0) return { known: 0, learning: 0, rare: 0 };
	for (const t of tokens) counts[classifyWord(rankOf(t.word), level, unknownIsKnown)]++;
	return {
		known: counts.known / tokens.length,
		learning: counts.learning / tokens.length,
		rare: counts.rare / tokens.length,
	};
}

/** 覆盖率:文本里「已知」的词次占比(0~1)。 */
export function coverageOf(
	text: string,
	rankOf: (word: string) => number | undefined,
	level: number,
	unknownIsKnown = true
): number {
	return statusShares(text, rankOf, level, unknownIsKnown).known;
}

/** 由名次表建「词 -> 名次」映射(名次表需按名次升序,同词取最小名次)。 */
export function buildRankMap(list: RankedWord[]): Map<string, number> {
	const map = new Map<string, number>();
	for (const w of list) {
		const key = w.word.toLowerCase();
		const cur = map.get(key);
		if (cur === undefined || w.rank < cur) map.set(key, w.rank);
	}
	return map;
}

/**
 * 去掉「变形词自己的名次」,只保留原形。
 *
 * ECDICT 里变形词常常自带一个**很离谱**的名次(实测:is=24648、was=41040、
 * knowing=14767,而原形 be=2、know=49)。名次表只用来展示档位样例词,
 * 留着这些词会让「此等级的词汇」里出现 is / was 这种明显不属于该档的词。
 *
 * @param baseOf 变形词 -> 原形(来自 _lemma.json,已去掉 `/词次` 后缀)
 */
export function dropInflectedForms(
	list: RankedWord[],
	baseOf: Map<string, string>
): RankedWord[] {
	const ranked = new Set(list.map((w) => w.word.toLowerCase()));
	return list.filter((w) => {
		const base = baseOf.get(w.word.toLowerCase());
		return !(base && base !== w.word.toLowerCase() && ranked.has(base));
	});
}
