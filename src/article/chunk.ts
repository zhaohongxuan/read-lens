// 整篇文章分析:markdown 归一化 + 段落切分 + 分块。
//
// 纯函数,不依赖 obsidian / DOM,可直接 node --test。
//
// 为什么要归一化:LLM 返回的 quote 是「干净文本」,而原文是 markdown
// (如 [evals](https://...))。实测在原始 markdown 上定位只有 4/6 命中,
// 在渲染后的 DOM 文本上定位 6/6。所以送给 LLM 的文本要去掉 markdown 语法,
// 这样它的 quote 与 DOM 文本天然一致。

export interface Chunk {
	/** 块序号 */
	index: number;
	/** 块内段落(已归一化) */
	paragraphs: string[];
	/** 段落用 \n\n 拼接后的文本,送给 LLM 的内容 */
	text: string;
	/** 词数 */
	words: number;
	/** 内容哈希,用于缓存与失效判断 */
	hash: string;
	/** 在全文段落数组中的起始下标(含) */
	paraStart: number;
	/** 在全文段落数组中的结束下标(不含) */
	paraEnd: number;
}

/** FNV-1a 32 位哈希,输出 8 位十六进制。纯函数、跨端稳定。 */
export function hashText(s: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(16).padStart(8, "0");
}

/** 统计词数(按空白切分)。 */
export function countWords(text: string): number {
	const m = text.trim().match(/\S+/g);
	return m ? m.length : 0;
}

/**
 * 把 markdown 归一化成「接近渲染后 DOM 文本」的纯文本段落数组。
 * 去掉:frontmatter、图片、链接语法、标题/引用/列表标记、强调标记、代码围栏。
 * 保留:实际会被渲染出来的文字。
 */
export function normalizeToParagraphs(md: string): string[] {
	let t = md;

	// 1) 去掉 YAML frontmatter
	t = t.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");

	// 2) 去掉代码围栏(整块丢弃,避免把代码当文章分析)
	t = t.replace(/```[\s\S]*?```/g, "\n\n");

	// 3) 图片 ![alt](url) -> alt(没有 alt 就丢弃)
	t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_m, alt: string) => alt || "");

	// 4) 链接 [text](url) -> text  ← 关键:模型 quote 的是 text
	t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

	// 5) 维基/内部链接 [[a|b]] -> b ; [[a]] -> a
	t = t.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2");
	t = t.replace(/\[\[([^\]]+)\]\]/g, "$1");

	// 6) 行内标记:标题、引用、列表
	t = t.replace(/^\s{0,3}#{1,6}\s+/gm, "");
	t = t.replace(/^\s{0,3}>\s?/gm, "");
	t = t.replace(/^\s{0,3}[-*+]\s+/gm, "");
	t = t.replace(/^\s{0,3}\d+\.\s+/gm, "");

	// 7) 强调 / 行内代码
	t = t.replace(/\*\*([^*]+)\*\*/g, "$1");
	t = t.replace(/__([^_]+)__/g, "$1");
	t = t.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1$2");
	t = t.replace(/(^|[^_\w])_([^_\n]+)_/g, "$1$2");
	t = t.replace(/`([^`]+)`/g, "$1");

	// 8) 表格分隔行 |---| 去掉,表格内容保留为普通文本
	t = t.replace(/^\s*\|?[\s:-]+\|[\s|:-]*$/gm, "");

	// 9) 切段:空行分段;段内多行合并成一行(与 DOM 渲染一致)
	const rawParas = t.split(/\n\s*\n+/);
	const out: string[] = [];
	for (const p of rawParas) {
		const flat = p.replace(/\s*\n\s*/g, " ").replace(/[ \t]+/g, " ").trim();
		if (!flat) continue;
		// 纯符号/无字母的段落(分隔线等)丢弃
		if (!/[A-Za-z]/.test(flat)) continue;
		out.push(flat);
	}
	return out;
}

/** 把超长段落按句子切成若干段,保证单段不超过 maxWords。 */
function splitOversizedParagraph(p: string, maxWords: number): string[] {
	if (countWords(p) <= maxWords) return [p];
	// 按句末标点切
	const sentences = p.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [p];
	const out: string[] = [];
	let buf: string[] = [];
	let n = 0;
	for (const s of sentences) {
		const w = countWords(s);
		if (n + w > maxWords && buf.length > 0) {
			out.push(buf.join(" ").replace(/\s+/g, " ").trim());
			buf = [];
			n = 0;
		}
		buf.push(s.trim());
		n += w;
	}
	if (buf.length > 0) out.push(buf.join(" ").replace(/\s+/g, " ").trim());
	return out.filter((x) => /[A-Za-z]/.test(x));
}

/**
 * 把段落分块:每块约 targetWords 词,边界落在段落上。
 * 超长段落(访谈体常见)会先按句子拆开。
 */
export function chunkParagraphs(
	paragraphs: string[],
	targetWords = 900
): Chunk[] {
	const maxParaWords = Math.max(200, Math.floor(targetWords * 0.8));

	// 先把超长段落拆成合规段落,记录映射
	const paras: string[] = [];
	for (const p of paragraphs) {
		for (const piece of splitOversizedParagraph(p, maxParaWords)) paras.push(piece);
	}

	const chunks: Chunk[] = [];
	let cur: string[] = [];
	let curWords = 0;
	let start = 0;

	const flush = (end: number) => {
		if (cur.length === 0) return;
		const text = cur.join("\n\n");
		chunks.push({
			index: chunks.length,
			paragraphs: cur.slice(),
			text,
			words: curWords,
			hash: hashText(text),
			paraStart: start,
			paraEnd: end,
		});
	};

	for (let i = 0; i < paras.length; i++) {
		const w = countWords(paras[i]);
		// 已满且再加就超 -> 先落块
		if (cur.length > 0 && curWords + w > targetWords) {
			flush(i);
			start = i;
			cur = [];
			curWords = 0;
		}
		cur.push(paras[i]);
		curWords += w;
	}
	flush(paras.length);

	return chunks;
}

/** 便捷入口:markdown -> 分块。 */
export function chunkMarkdown(md: string, targetWords = 900): Chunk[] {
	return chunkParagraphs(normalizeToParagraphs(md), targetWords);
}

/** 全文词数(按归一化后的段落统计)。 */
export function countArticleWords(md: string): number {
	return normalizeToParagraphs(md).reduce((n, p) => n + countWords(p), 0);
}
