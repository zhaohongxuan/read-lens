// 词汇水平(「我认识最常用的 N 个词」)的纯逻辑:分档、单词三态分类、覆盖率、档位样例词、预览分片。
// 不依赖 obsidian / DOM,可单测。
//
// 模型(与 Language Reactor 的做法一致):
//   已知   rank ≤ N
//   稍难   N < rank ≤ 2N   (代码里叫 learning;界面不叫「学习中」,避免和生词本阶段撞名)
//   生僻   rank > 2N        (代码里叫 rare)
// rank 来自 ECDICT 的词频名次;查不到名次的词由调用方决定(默认当已知,避免把人名/缩写全标出来)。

/**
 * 可选档位(0 表示「还没有」),参考词汇量研究的通行分档:
 *   - Nation & Schmitt 的 Vocabulary Levels Test 用 1000 / 2000 / 3000 / 5000 / 10000 档;
 *   - Nation (2006):读懂一般书面语约需 8000~9000 词族(98% 覆盖),口语约 6000~7000。
 * 低段按 1000 一档(高频词差异大),高段按约 1.6 倍递增(词频越低,多认识 1000 个词带来的覆盖率越少)。
 * 注意:这里的名次来自 ECDICT 的词频排名(单词,不是词族),同等水平下数字会比文献里的词族数大一些。
 * 一个档位可能同时挂多个考试徽标(例如 8000 = 高考 · 四级 · 考研),比切得很细更好选。
 */
export const LEVEL_BANDS: readonly number[] = [0, 1000, 2000, 3000, 5000, 8000, 12000, 20000];

/** 每档一句话说明(大致对应能读的材料,只是参考)。 */
export const BAND_NOTES: Readonly<Record<number, string>> = {
	0: "刚开始学",
	1000: "最常用的基础词",
	2000: "简单的日常交流",
	3000: "日常对话、分级读物",
	5000: "通俗文章、社交媒体",
	8000: "新闻报道、大部分原版书",
	12000: "专业文章、文学作品",
	20000: "接近母语者的阅读量",
};

// ------------------------------------------------------------------ 考试词表

export interface ExamInfo {
	/** ECDICT 的考试标签 */
	tag: string;
	label: string;
	/** 大纲 / 常见说法的词汇量要求(约数) */
	words: number;
	/** 档位列表上挂徽标的档位 */
	band: number;
}

/**
 * 考试词表,按难度排序。
 *
 * 档位徽标按**大纲词汇量**挂,不按词频推算:
 * 曾用「词频名次 ≤ N 覆盖该词表 80%」来定档,结果高考、四级都落到 8000 档,明显偏高(踩过)——
 * 考试词表里有大量课本常见、但成人语料里少见的词(goldfish、hamburger、thermometer、punctual…),
 * 以及按小写统计、名次被压到很后面的专名(french、shanghai),会把 80% 线拖高。
 * 「最常用的 N 个词」和「考试大纲词汇」口径不同,不能互相推。
 *
 * words 为常见说法的约数(待按最新大纲核对),band 取与之对应的档位。
 * 右侧「考试词汇覆盖」百分比仍按词频估算,只作参考。
 */
export const EXAMS: readonly ExamInfo[] = [
	{ tag: "zk", label: "中考", words: 1600, band: 2000 },
	{ tag: "gk", label: "高考", words: 3500, band: 3000 },
	{ tag: "cet4", label: "四级", words: 4500, band: 5000 },
	{ tag: "ky", label: "考研", words: 5500, band: 5000 },
	{ tag: "cet6", label: "六级", words: 6000, band: 8000 },
	{ tag: "ielts", label: "雅思", words: 7000, band: 8000 },
	{ tag: "toefl", label: "托福", words: 8000, band: 8000 },
	{ tag: "gre", label: "GRE", words: 12000, band: 12000 },
];

/** 某考试词表里每个词的词频名次(升序;没有名次的记 Infinity,永远算「没覆盖」)。 */
export type ExamRanks = Map<string, number[]>;

/**
 * 从词典行(`[音标, 释义, 词性, 考试标签, 柯林斯, 词频]`)汇总各考试词表的名次分布。
 * 只统计纯字母词(去掉词组与缩写)。
 */
export function buildExamRanks(rows: Record<string, readonly string[]>): ExamRanks {
	const out: ExamRanks = new Map(EXAMS.map((e) => [e.tag, [] as number[]]));
	for (const [word, row] of Object.entries(rows)) {
		const tags = row?.[3];
		if (!tags || !/^[a-z]+$/.test(word)) continue;
		const f = row[5] ? parseInt(row[5], 10) : 0;
		const rank = f > 0 ? f : Infinity;
		for (const t of tags.toLowerCase().split(/\s+/)) out.get(t)?.push(rank);
	}
	for (const list of out.values()) list.sort((a, b) => a - b);
	return out;
}

/** 词汇水平 N 覆盖了该词表的多少(0~1):名次 ≤ N 的词占比。 */
export function examCoverage(sortedRanks: readonly number[], level: number): number {
	if (sortedRanks.length === 0) return 0;
	// 二分:第一个 > level 的位置
	let lo = 0;
	let hi = sortedRanks.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (sortedRanks[mid] <= level) lo = mid + 1;
		else hi = mid;
	}
	return lo / sortedRanks.length;
}

/** 档位 -> 挂在该档的考试(按大纲词汇量,见 EXAMS)。 */
export function examBadges(exams: readonly ExamInfo[] = EXAMS): Map<number, ExamInfo[]> {
	const out = new Map<number, ExamInfo[]>();
	for (const e of exams) {
		const arr = out.get(e.band) ?? [];
		arr.push(e);
		out.set(e.band, arr);
	}
	return out;
}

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

/** 该词是否需要高亮(未知 = 稍难 + 生僻)。 */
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

/**
 * 词典释义是否只是专名(人名 / 地名 / 品牌):如「n. 理查兹（姓氏）」「n. 辛格（印度总理）」。
 * 这类词有词频名次,却不适合当「此等级的词汇」样例。
 */
export function isProperNameGloss(translation: string | undefined): boolean {
	if (!translation) return false;
	return /（[^）]*(姓氏|人名|男子名|女子名|男名|女名|地名|城市|首都|州名|品牌|公司|总理|总统|国王|电影名|歌手|演员)[^）]*）/.test(translation);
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
