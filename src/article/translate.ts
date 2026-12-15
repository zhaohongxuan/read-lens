// 段落翻译:纯逻辑(prompt、缓存 key、输出清洗、段落筛选)。不依赖 DOM / obsidian。

import { hashText } from "./chunk";

/** 段落翻译缓存的 key:正文归一化后的哈希 —— 段落改了就换 key,不会用到过期译文。 */
export function paragraphKey(text: string): string {
	return hashText(text.trim().replace(/\s+/g, " "));
}

/** 值得翻译的段落:太短的(标题 / 图注 / 空行)跳过。 */
export function isTranslatableParagraph(text: string): boolean {
	const t = text.trim();
	if (t.length < 40) return false;
	return /[A-Za-z]{3}/.test(t);
}

export function buildTranslateSystemPrompt(): string {
	return [
		"你是英译中翻译助手。",
		"把用户提供的英文段落翻译成通顺、准确、符合中文表达习惯的简体中文。",
		"只输出译文本身:不要解释、不要加标题或编号、不要保留英文原文、不要输出 Markdown 代码块。",
	].join("\n");
}

export function buildTranslateUserPrompt(paragraph: string): string {
	return paragraph.trim();
}

/** 清洗模型输出:去掉代码块围栏、包裹的引号和多余的空行。 */
export function parseParagraphTranslation(raw: string): string | null {
	if (!raw) return null;
	let s = raw.trim();
	s = s.replace(/^```(?:markdown|text|plain)?\s*/i, "").replace(/```\s*$/, "").trim();
	// 模型偶尔把整段译文用引号包起来
	if (/^["“”]([\s\S]*)["“”]$/.test(s)) s = s.replace(/^["“”]|["“”]$/g, "").trim();
	return s || null;
}
