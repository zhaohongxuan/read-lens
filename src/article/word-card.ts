// 单词卡片展示用的纯格式化函数:把词典条目里的词性、难度、柯林斯星级、词频名次
// 变成可直接显示的文本。不依赖 DOM / obsidian,便于单测;精读浮层与右栏单词卡片共用。

import { ALL_EXAM_TAGS } from "../labels";

/** 难度等级 -> 中文名(1 入门 / 2 初阶 / 3 中阶 / 4 进阶 / 5 高阶)。 */
const LEVEL_NAMES = ["", "入门", "初阶", "中阶", "进阶", "高阶"];

export function levelName(level?: number): string | null {
	if (!level || level < 1 || level > 5) return null;
	return LEVEL_NAMES[level] ?? null;
}

/** 柯林斯星级(1~5)-> "★★★☆☆";无效值返回 null。 */
export function collinsStars(collins?: number): string | null {
	if (!collins || collins < 1 || collins > 5) return null;
	return "★".repeat(collins) + "☆".repeat(5 - collins);
}

/** 词频名次 -> "#1234";名次 <= 0 视为无数据。 */
export function freqRankLabel(freq?: number): string | null {
	if (!freq || freq <= 0) return null;
	return `#${freq}`;
}

/**
 * 清理词性:ECDICT 的 pos 有时混进考试标签(如 "cet4 cet6 n."),剥掉它们。
 * 返回可直接显示的字符串;没有有效词性时返回 null。
 */
export function displayPos(pos?: string): string | null {
	if (!pos) return null;
	const parts = pos
		.split(/\s+/)
		.map((t) => t.replace(/\.$/, ""))
		.filter((t) => t && !ALL_EXAM_TAGS.has(t.toLowerCase()));
	const out = parts.join(" ").trim();
	return out || null;
}

/** 把原句压成一行,过长时截断(卡片里不宜放整段)。 */
export function shortenContext(text: string | undefined, max = 260): string | null {
	const t = (text ?? "").replace(/\s+/g, " ").trim();
	if (!t) return null;
	return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

export interface WordCardMeta {
	tag?: string;
	level?: number;
	collins?: number;
	freq?: number;
}

/**
 * 生成「难度 / 柯林斯 / 词频」小标签。
 * 考试标签在标题行单独显示,这里不含;没有数据的项直接跳过。
 */
export function metaChips(meta: WordCardMeta): { text: string; title: string }[] {
	const out: { text: string; title: string }[] = [];
	const lv = levelName(meta.level);
	if (lv) out.push({ text: lv, title: `难度等级 ${meta.level}/5` });
	const stars = collinsStars(meta.collins);
	if (stars) out.push({ text: stars, title: `柯林斯星级 ${meta.collins}/5` });
	const rank = freqRankLabel(meta.freq);
	if (rank) out.push({ text: rank, title: `词频排名 ${meta.freq}(越小越常用)` });
	return out;
}
