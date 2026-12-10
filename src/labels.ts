// 单词卡片上的词汇标签:ECDICT 的考试标签 / 难度等级 -> 显示用文字。
// 纯函数,不依赖 DOM / obsidian(精读 / 生词本 / 设置页共用)。

/** 难度等级 -> 中文标签(无考试标签时兜底用)。 */
export const LEVEL_LABELS: Record<number, string> = {
	1: "入门",
	2: "高考",
	3: "四六级",
	4: "进阶",
	5: "高阶",
};

/**
 * ECDICT 考试标签 -> 显示用的大写英文。只标这五个,其余(中考 / 高考 / 考研…)一律不标。
 * 对象里的顺序就是显示顺序:四级、六级、雅思、托福、GRE。
 */
export const TAG_LABELS: Record<string, string> = {
	cet4: "CET4",
	cet6: "CET6",
	ielts: "IELTS",
	toefl: "TOEFL",
	gre: "GRE",
};

/** ECDICT 的全部考试标签(含不再显示的)。旧卡片里它们会混进词性 / 释义,要认得出才能剥掉。 */
export const ALL_EXAM_TAGS: ReadonlySet<string> = new Set([
	"zk", "gk", "cet4", "cet6", "ky", "toefl", "ielts", "gre",
]);

/** 把原始 tag 串(如 "zk gk cet4 ky")转成要显示的考试标签,固定顺序、去重。 */
export function examLabels(tag: string | undefined, enabled?: readonly string[]): string[] {
	const have = new Set((tag || "").toLowerCase().split(/\s+/).filter(Boolean));
	return Object.keys(TAG_LABELS)
		.filter((k) => have.has(k) && (!enabled || enabled.includes(k)))
		.map((k) => TAG_LABELS[k]);
}

/**
 * 设置页里可选的标签:五个考试标签 + 难度等级兜底。
 * id 存进 `settings.shownLabels`(可多选);不传 enabled 时视为全选。
 * `short` 是收起的下拉按钮上显示的短名(完整说明放在浮层里)。
 */
export const LABEL_OPTIONS: { id: string; label: string; short: string }[] = [
	...Object.entries(TAG_LABELS).map(([id, label]) => ({ id, label, short: label })),
	{ id: "level", label: "难度等级(没有考试标签时)", short: "难度等级" },
];

/** 全部可选标签的 id(默认全选)。 */
export const ALL_LABEL_IDS: string[] = LABEL_OPTIONS.map((o) => o.id);

/**
 * 把词的原始 tag 转成显示用的标签数组;没有考试标签时用难度等级兜底。
 * `enabled` 是设置里勾选的标签 id;关掉「难度等级」后兜底标签也不显示。
 */
export function tagDisplay(
	w: { tag?: string; level?: number },
	enabled?: readonly string[]
): { text: string; level?: number }[] {
	const out: { text: string; level?: number }[] = examLabels(w.tag, enabled).map((text) => ({ text }));
	const levelOn = !enabled || enabled.includes("level");
	if (out.length === 0 && w.level && levelOn) {
		out.push({ text: LEVEL_LABELS[w.level] ?? `L${w.level}`, level: w.level });
	}
	return out;
}
