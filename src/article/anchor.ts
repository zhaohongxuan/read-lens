// 整篇文章分析:把 LLM 返回的 quote 定位回文本。
//
// 纯函数:输入是「纯文本」(视图层从渲染后的 DOM 抽出的文本),输出是字符区间。
//
// 实测依据:在原始 markdown 上精确命中只有 4/6;失败原因是 markdown 链接语法。
// 改为在 DOM 文本上匹配 + token 模糊兜底后,6/6 全部可定位。
//
// 策略(按顺序):
//   1) 精确:在「大小写归一 + 空白归一」的文本里做子串查找(带原索引映射)
//   2) 模糊:按词序列滑窗,取 token 重合率最高的一段,要求 ≥ minScore
//   3) 都不行 -> null(视图层选择「不高亮,只在卡片里列 quote」,宁可少高亮不可错高亮)

export interface AnchorRange {
	/** 在原文纯文本中的起始字符下标(含) */
	start: number;
	/** 结束字符下标(不含) */
	end: number;
	/** 匹配度 0~1(精确为 1) */
	score: number;
	/** 命中方式 */
	method: "exact" | "fuzzy";
}

export interface LocateOptions {
	/** 模糊匹配最低得分,默认 0.7 */
	minScore?: number;
	/** 限定搜索范围(原文本下标),默认全文 */
	from?: number;
	to?: number;
	/** quote 少于这么多个词时不做模糊匹配(太短容易误命中),默认 3 */
	minFuzzyTokens?: number;
}

interface NormIndex {
	/** 归一化后的文本(小写、空白折叠为单空格) */
	norm: string;
	/** norm[i] 对应原文的下标 */
	map: number[];
}

/** 大小写归一 + 空白折叠,并保留到原文下标的映射。 */
export function buildNormIndex(plain: string): NormIndex {
	let norm = "";
	const map: number[] = [];
	let prevSpace = false;
	for (let i = 0; i < plain.length; i++) {
		const ch = plain[i];
		if (/\s/.test(ch)) {
			if (prevSpace) continue;
			norm += " ";
			map.push(i);
			prevSpace = true;
		} else {
			norm += ch.toLowerCase();
			map.push(i);
			prevSpace = false;
		}
	}
	return { norm, map };
}

/** 在归一化文本里做子串查找,返回原文区间。 */
function exactFind(
	plain: string,
	quote: string,
	from: number,
	to: number
): AnchorRange | null {
	const { norm, map } = buildNormIndex(plain);
	// quote 同样归一化
	const q = quote.replace(/\s+/g, " ").trim().toLowerCase();
	if (!q) return null;

	// 归一化文本里的搜索范围:把原区间换算过去(保守起见用全量再按原下标过滤)
	let idx = norm.indexOf(q);
	while (idx >= 0) {
		const start = map[idx];
		const lastIdx = idx + q.length - 1;
		const end = (map[lastIdx] ?? plain.length - 1) + 1;
		if (start >= from && end <= to) {
			return { start, end, score: 1, method: "exact" };
		}
		idx = norm.indexOf(q, idx + 1);
	}
	return null;
}

interface Token {
	w: string;
	/** 该词首字符在归一化文本里的下标 */
	ni: number;
}

/** 把文本切成词,记录每个词在归一化文本中的起始下标。 */
function tokenizeWithIndex(norm: string): Token[] {
	const out: Token[] = [];
	const re = /[a-z0-9]+/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(norm)) !== null) {
		out.push({ w: m[0], ni: m.index });
	}
	return out;
}

/**
 * LCS 对齐:返回按顺序能匹配上的 quote token 数占比,以及匹配到的文本 token 范围。
 * 允许两边都跳词 —— 因此能应对「多一个词 / 少一个词 / 开头被替换」等情况。
 */
function align(
	q: string[],
	w: { w: string }[]
): { score: number; first: number; last: number } {
	const n = q.length;
	const m = w.length;
	if (n === 0 || m === 0) return { score: 0, first: -1, last: -1 };
	const dp: Int32Array[] = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
	for (let j = 1; j <= n; j++) {
		for (let k = 1; k <= m; k++) {
			dp[j][k] =
				q[j - 1] === w[k - 1].w
					? dp[j - 1][k - 1] + 1
					: Math.max(dp[j - 1][k], dp[j][k - 1]);
		}
	}
	// 回溯找出被匹配上的文本 token 位置
	let j = n;
	let k = m;
	let first = Infinity;
	let last = -1;
	while (j > 0 && k > 0) {
		if (q[j - 1] === w[k - 1].w) {
			if (k - 1 < first) first = k - 1;
			if (k - 1 > last) last = k - 1;
			j--;
			k--;
		} else if (dp[j - 1][k] >= dp[j][k - 1]) {
			j--;
		} else {
			k--;
		}
	}
	return { score: dp[n][m] / n, first: first === Infinity ? -1 : first, last };
}

/**
 * token 模糊匹配(LCS 对齐)。
 * 得分 = 按顺序匹配上的 quote token 数 / quote token 总数。
 * 为控制耗时:只在「quote 中最稀有的 token」出现的位置附近做候选窗口评估。
 */
function fuzzyFind(
	plain: string,
	quote: string,
	from: number,
	to: number,
	minScore: number,
	minFuzzyTokens: number,
	slack = 2
): AnchorRange | null {
	const { norm, map } = buildNormIndex(plain);
	const qTokens = quote.toLowerCase().match(/[a-z0-9]+/g) ?? [];
	if (qTokens.length < minFuzzyTokens) return null;

	const tokens = tokenizeWithIndex(norm);
	if (tokens.length === 0) return null;

	const qlen = qTokens.length;
	const L = qlen + slack;

	// 选最稀有的 quote token 作为锚,大幅减少候选窗口
	const counts = new Map<string, number>();
	for (const t of tokens) counts.set(t.w, (counts.get(t.w) ?? 0) + 1);
	let anchorTok = "";
	let anchorIdx = -1;
	let anchorCount = Infinity;
	qTokens.forEach((w, idx) => {
		const c = counts.get(w) ?? 0;
		if (c > 0 && c < anchorCount) {
			anchorCount = c;
			anchorTok = w;
			anchorIdx = idx;
		}
	});
	if (anchorIdx < 0) return null; // quote 的词一个都不在文本里

	let best: { score: number; start: number; first: number; last: number } | null = null;
	for (let p = 0; p < tokens.length; p++) {
		if (tokens[p].w !== anchorTok) continue;
		// 锚 token 在窗口里的可能偏移
		const lo = Math.max(0, anchorIdx - slack);
		const hi = Math.min(qlen - 1, anchorIdx + slack);
		for (let o = lo; o <= hi; o++) {
			const start = p - o;
			if (start < 0) continue;
			const win = tokens.slice(start, start + L);
			if (win.length === 0) continue;
			const r = align(qTokens, win);
			if (r.first < 0) continue;
			if (!best || r.score > best.score) {
				best = { score: r.score, start, first: r.first, last: r.last };
				if (best.score === 1) break;
			}
		}
		if (best?.score === 1) break;
	}

	if (!best || best.score < minScore) return null;

	const firstTok = tokens[best.start + best.first];
	const lastTok = tokens[best.start + best.last];
	const start = map[firstTok.ni] ?? 0;
	const end = (map[lastTok.ni] ?? plain.length - 1) + lastTok.w.length;
	const s = Math.max(start, from);
	const e = Math.min(end, to);
	if (s >= e) return null;
	return { start: s, end: e, score: best.score, method: "fuzzy" };
}

/**
 * 在纯文本里定位 quote。
 * @returns 命中区间;未命中返回 null
 */
export function locateQuote(
	plain: string,
	quote: string,
	opts: LocateOptions = {}
): AnchorRange | null {
	if (!plain || !quote || !quote.trim()) return null;
	const from = Math.max(0, opts.from ?? 0);
	const to = Math.min(plain.length, opts.to ?? plain.length);
	if (from >= to) return null;

	const exact = exactFind(plain, quote, from, to);
	if (exact) return exact;

	return fuzzyFind(
		plain,
		quote,
		from,
		to,
		opts.minScore ?? 0.7,
		opts.minFuzzyTokens ?? 3
	);
}

/** 批量定位:返回每条 quote 的结果(未命中为 null),保持顺序。 */
export function locateQuotes(
	plain: string,
	quotes: string[],
	opts: LocateOptions = {}
): (AnchorRange | null)[] {
	return quotes.map((q) => locateQuote(plain, q, opts));
}
