// 生词本「上下文」:找到某个词所在的原句。纯函数,可单测。
//
// 两个入口:
//   - 精读视图里已经知道词在全文中的区间 -> sentenceAround(plain, start, end)
//   - 只有词形和来源笔记 -> findSentenceInMarkdown(md, word)(生词本补全用)

import { normalizeToParagraphs } from "../article/chunk";

/** 常见缩写(句点不该被当成句末)。 */
const ABBREVIATIONS = [
	"Mr", "Mrs", "Ms", "Dr", "Prof", "St", "vs", "etc",
	"e.g", "i.e", "Inc", "Ltd", "Jr", "Sr",
];

/**
 * 把一段文本按句切开(简单规则:. ! ? 后接空白,含缩写兜底)。
 *
 * 不用 lookbehind(iOS 16.4 以下不支持),也不用控制字符占位:
 * 改为「先按句末标点切,再把标点接回前一句」。
 */
export function splitSentences(text: string): string[] {
	// 保护缩写:把缩写后的句点临时换成不会参与切分的标记
	const GUARD = "\u2060"; // word joiner,不可见且不是标点
	let guarded = text;
	for (const abbr of ABBREVIATIONS) {
		guarded = guarded.split(abbr + ".").join(abbr + GUARD);
	}

	// 在句末标点后插入分隔符,再切分(避免 lookbehind)
	const marked = guarded.replace(/([.!?])(\s+)/g, "$1\n$2");
	const parts = marked
		.split("\n")
		.map((p) => p.split(GUARD).join(".").trim())
		.filter(Boolean);
	return parts;
}

/** 词形匹配:词本身 + 常见变形(与生词本视图里高亮原句用的规则一致)。 */
export function wordPattern(word: string): RegExp {
	return new RegExp(`\\b${escapeRegExp(word.trim())}(?:s|es|ed|ing|d)?\\b`, "i");
}

/**
 * 在纯文本里找包含该词的第一句。
 * 优先返回长度适中的句子(太短的多半是标题/碎片),找不到返回 null。
 */
export function findSentenceWithWord(text: string, word: string): string | null {
	const re = wordPattern(word);
	if (!word.trim() || !text) return null;
	const hits = splitSentences(text).filter((s) => re.test(s));
	if (hits.length === 0) return null;
	const nice = hits.find((s) => s.length >= 30 && s.length <= 320);
	return nice ?? hits[0];
}

/** markdown -> 句子数组(先归一化掉 markdown 语法,再按句切)。 */
export function sentencesFromMarkdown(md: string): string[] {
	const out: string[] = [];
	for (const p of normalizeToParagraphs(md)) {
		for (const s of splitSentences(p)) {
			if (/[A-Za-z]/.test(s)) out.push(s);
		}
	}
	return out;
}

/** 在已切好的句子里找包含该词的那句。 */
export function findSentenceInSentences(sentences: string[], word: string): string | null {
	const re = wordPattern(word);
	if (!word.trim()) return null;
	const hits = sentences.filter((s) => re.test(s));
	if (hits.length === 0) return null;
	const nice = hits.find((s) => s.length >= 30 && s.length <= 320);
	return nice ?? hits[0];
}

/**
 * 在若干篇文章里为一个词挑「来源文章」:出现次数最多的那篇(并列取靠前的),
 * 并返回该篇里的一句原句。哪篇都没出现返回 null。
 */
export function pickSourceForWord(
	articles: { path: string; sentences: string[] }[],
	word: string
): { path: string; sentence: string; count: number } | null {
	if (!word.trim()) return null;
	const re = wordPattern(word);
	let best: { path: string; sentence: string; count: number } | null = null;
	for (const a of articles) {
		const hits = a.sentences.filter((s) => re.test(s));
		if (hits.length === 0) continue;
		if (best && hits.length <= best.count) continue;
		const nice = hits.find((s) => s.length >= 30 && s.length <= 320);
		best = { path: a.path, sentence: nice ?? hits[0], count: hits.length };
	}
	return best;
}

/** 从 markdown 里找包含该词的句子。 */
export function findSentenceInMarkdown(md: string, word: string): string | null {
	return findSentenceInSentences(sentencesFromMarkdown(md), word);
}

/**
 * 取「区间所在句」:先缩到所在段落(段落之间用空行分隔),再在段落里按句定位。
 * 定位不到时退化为区间前后各一段文本,保证不返回空串。
 */
export function sentenceAround(text: string, start: number, end: number): string {
	const s = Math.max(0, Math.min(start, text.length));
	const e = Math.max(s, Math.min(end, text.length));
	const piece = text.slice(s, e).trim();
	if (!piece) return "";

	const sep = text.lastIndexOf("\n\n", Math.max(0, s - 1));
	const paraStart = sep < 0 ? 0 : sep + 2;
	const nl = text.indexOf("\n\n", e);
	const paraEnd = nl < 0 ? text.length : nl;
	const para = text.slice(paraStart, paraEnd);

	const hit = findSentenceWithWord(para, piece);
	if (hit) return hit;

	// 兜底:区间前后各取一段
	const from = Math.max(0, s - 160);
	const to = Math.min(text.length, e + 160);
	return text.slice(from, to).replace(/\s+/g, " ").trim();
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
