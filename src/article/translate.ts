// 段落翻译:纯逻辑(prompt、缓存 key、输出清洗、段落筛选、批量编排)。不依赖 DOM / obsidian。

import { countWords, hashText } from "./chunk";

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

/** 阅读模式里参与对照的块类型(按标签名判断)。 */
export type BlockKind = "heading" | "para" | "quote" | "list" | "skip";

/** 顶层块的类型:标题 / 段落 / 引用 / 列表要译,其余(代码、表格、图片、分割线等)不译。 */
export function blockKind(tag: string): BlockKind {
	const t = tag.toUpperCase();
	if (t === "H1" || t === "H2" || t === "H3" || t === "H4" || t === "H5" || t === "H6") {
		return "heading";
	}
	if (t === "P") return "para";
	if (t === "BLOCKQUOTE") return "quote";
	if (t === "UL" || t === "OL") return "list";
	return "skip";
}

/**
 * 这个块要不要翻译。
 * 标题不看长度(「真正的学习」这种短标题也要译),但至少要有两个英文词;
 * 段落 / 引用 / 列表沿用段落规则(太短、没有英文的跳过)。
 */
export function isTranslatableBlock(kind: BlockKind, text: string): boolean {
	if (kind === "skip") return false;
	if (kind === "heading") return /[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(text.trim());
	return isTranslatableParagraph(text);
}

export function buildTranslateSystemPrompt(): string {
	return [
		"你是英译中翻译助手。",
		"把用户提供的英文段落翻译成通顺、准确、符合中文表达习惯的简体中文。",
		"只输出译文本身:不要解释、不要加标题或编号、不要保留英文原文、不要输出 Markdown 代码块。",
	].join("\n");
}

/**
 * @param opts.list 列表块:每条各译一行(行数与条数一致),单元格按行显示
 */
export function buildTranslateUserPrompt(paragraph: string, opts?: { list?: boolean }): string {
	const text = paragraph.trim();
	if (!opts?.list) return text;
	return ["下面是若干条并列的句子,每条各译成一行,行数与条数一致,不要加编号。", "", text].join("\n");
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

// ---------------------------------------------------------------- 批量翻译(「翻译全文」)
//
// LLM 客户端是串行排队的(一次只跑一个请求),逐段翻译实测每段 6 秒左右,长文章要等十分钟。
// 所以「翻译全文」把相邻的几段合成一个请求(用 <<<序号>>> 标出每段),再按序号切回各段。

/** 一次请求最多带几个块。 */
export const TRANSLATE_BATCH_MAX = 6;
/** 一个批次累计词数上限:再长输出会被 max_tokens 截断。 */
export const TRANSLATE_BATCH_WORDS = 700;

/** 一个待翻译的块。 */
export interface TranslateJob {
	/** 缓存 key(paragraphKey) */
	key: string;
	/** 送去翻译的原文 */
	text: string;
	/** 列表块:每条译一行 */
	list?: boolean;
}

export interface TranslateDeps {
	/**
	 * 翻译一批块(1 ~ batchSize 个),返回与 jobs 等长的译文数组;模型漏掉的段为 null。
	 * 整批失败抛异常(由编排层隔离,不影响其它批次)。
	 */
	translate: (jobs: TranslateJob[], signal?: AbortSignal) => Promise<(string | null)[]>;
	/** 并发数,默认 2(网关是共享资源,不宜过高) */
	concurrency?: number;
	/** 一次请求最多带几个块,默认 TRANSLATE_BATCH_MAX */
	batchSize?: number;
}

export interface TranslateCallbacks {
	onStart?: (key: string) => void;
	onDone?: (key: string, text: string) => void;
	onError?: (key: string, message: string) => void;
}

/** 把相邻的块凑成批次:不超过 max 个、累计不超过 maxWords 词(单个超长的块独占一批)。 */
export function planBatches(
	jobs: TranslateJob[],
	max = TRANSLATE_BATCH_MAX,
	maxWords = TRANSLATE_BATCH_WORDS
): TranslateJob[][] {
	const batches: TranslateJob[][] = [];
	let cur: TranslateJob[] = [];
	let words = 0;
	for (const job of jobs) {
		const w = countWords(job.text);
		if (cur.length > 0 && (cur.length >= max || words + w > maxWords)) {
			batches.push(cur);
			cur = [];
			words = 0;
		}
		cur.push(job);
		words += w;
	}
	if (cur.length > 0) batches.push(cur);
	return batches;
}

export function buildBatchSystemPrompt(): string {
	return [
		"你是英译中翻译助手。",
		"用户会给出若干段英文,每段以 <<<序号>>> 开头。",
		"把每一段分别翻译成通顺、准确、符合中文表达习惯的简体中文。",
		"每段译文以同样的 <<<序号>>> 开头,序号与原文一致、顺序不变;各段之间空一行。",
		"某一段是列表时,它的译文每条各占一行。",
		"只输出带序号的译文:不要解释、不要加标题或编号、不要保留英文原文、不要输出 Markdown 代码块。",
	].join("\n");
}

export function buildBatchUserPrompt(texts: string[]): string {
	return texts.map((t, i) => `<<<${i + 1}>>>\n${t.trim()}`).join("\n\n");
}

/**
 * 解析批量译文:按 <<<序号>>> 切分,返回与 texts 等长的数组;缺号、重复或内容为空的位置为 null。
 */
export function parseBatchTranslation(raw: string, count: number): (string | null)[] {
	const out: (string | null)[] = new Array(count).fill(null);
	if (!raw) return out;
	const re = /^[ \t]*<<<(\d+)>>>/gm;
	const marks: { n: number; start: number; end: number }[] = [];
	let m: RegExpExecArray | null;
	while ((m = re.exec(raw)) !== null) {
		marks.push({ n: Number(m[1]), start: m.index, end: m.index + m[0].length });
	}
	for (let i = 0; i < marks.length; i++) {
		const { n, end } = marks[i];
		const stop = i + 1 < marks.length ? marks[i + 1].start : raw.length;
		if (n < 1 || n > count || out[n - 1] !== null) continue; // 序号越界 / 重复:忽略
		out[n - 1] = parseParagraphTranslation(raw.slice(end, stop));
	}
	return out;
}

/**
 * 翻译一组块(凑批 + 小并发)。某一批失败只回调该批的 onError,不影响其它批;
 * 已取消时未开始的批次直接跳过。不返回结果:每段完成立刻回调,视图层可以流式出译文、逐段写盘。
 */
export async function runTranslations(
	jobs: TranslateJob[],
	deps: TranslateDeps,
	cb: TranslateCallbacks = {},
	signal?: AbortSignal
): Promise<void> {
	const batches = planBatches(jobs, deps.batchSize);
	const concurrency = Math.max(1, Math.min(deps.concurrency ?? 2, batches.length || 1));
	let next = 0;

	const worker = async (): Promise<void> => {
		for (;;) {
			const i = next++;
			if (i >= batches.length) return;
			if (signal?.aborted) return;
			const batch = batches[i];
			for (const job of batch) cb.onStart?.(job.key);
			try {
				const texts = await deps.translate(batch, signal);
				batch.forEach((job, k) => {
					const text = texts[k];
					if (typeof text === "string" && text.trim()) cb.onDone?.(job.key, text.trim());
					else cb.onError?.(job.key, "模型没有返回这一段的译文");
				});
			} catch (e) {
				const msg = (e as Error)?.message || String(e);
				for (const job of batch) cb.onError?.(job.key, msg);
			}
		}
	};

	await Promise.all(Array.from({ length: concurrency }, () => worker()));
}
