// 整篇文章分析:prompt 与输出解析。纯函数。
//
// 实测(1000 词,flash + reasoning none):3.3 s,输入 1713 token,输出 589 token,
// 稳定产出 12 词 + 6 处难点。模型偶尔会在 JSON 前后加废话,所以抽取要稳健。

export interface ArticleVocab {
	word: string;
	reason?: string;
	// --- 以下由本地词典补充(不来自 LLM) ---
	phonetic?: string;
	meaning?: string;
	tag?: string;
	level?: number;
	/** 词性(词典原值,展示前再清理掉混进来的考试标签) */
	pos?: string;
	/** 柯林斯星级 1~5 */
	collins?: number;
	/** 词频名次(越小越常见) */
	freq?: number;
}

export interface ArticleDifficulty {
	/** 原文逐字片段(用于锚定高亮) */
	quote: string;
	/** 中文讲解 */
	explain: string;
}

/**
 * 关键词组:固定搭配 / 动词短语 / 习语 / 学术表达。
 * 词组在正文里高亮,讲解卡片放右栏(单个单词不出右栏卡片,点击才弹卡)。
 */
export interface ArticlePhrase {
	/** 原文逐字存在的词组片段(用于锚定高亮) */
	phrase: string;
	/** 中文讲解:这个词组在这里是什么意思、怎么用 */
	usage: string;
}

export interface ArticleAnalysis {
	vocab: ArticleVocab[];
	difficult: ArticleDifficulty[];
	phrases: ArticlePhrase[];
}

export interface PromptOptions {
	maxVocab?: number;
	maxDifficult?: number;
	maxPhrases?: number;
	/**
	 * 用户词汇水平:「已掌握最常用的 N 个词」。
	 * 给了就在 system prompt 里加约束,让模型别挑这些常见词。
	 */
	vocabLevel?: number;
}

/** 词汇水平约束(给了 vocabLevel 才追加)。 */
function levelConstraint(vocabLevel?: number): string {
	if (!vocabLevel) return "";
	return `
用户已掌握英语最常用的 ${vocabLevel} 个词(词频名次 ≤ ${vocabLevel})。挑重点词时:
- 不要挑这些常见词(make / different / important / approach 这类),它们对用户没有价值
- 优先从【候选生词】里选 —— 那是本段里超出用户水平的词
- 候选里没有值得记的,再从原文里挑真正难懂的(生僻表达、一词多义、熟词僻义)`;
}

export function buildArticleSystemPrompt(opts: PromptOptions = {}): string {
	const maxVocab = opts.maxVocab ?? 12;
	const maxDifficult = opts.maxDifficult ?? 6;
	const maxPhrases = opts.maxPhrases ?? 4;
	return `你是英文精读老师,帮助中文母语者精读英文原文。
分析用户给出的英文段落,完成三件事:
1. 挑出值得记忆的重点词(用原形),最多 ${maxVocab} 个,每个附一句中文说明它为何值得记
2. 挑出最难懂的句子或表达,最多 ${maxDifficult} 处;每处给出:
   - quote:原文里**逐字存在**的一小段(不超过 120 字符),不得改写、不得省略、不得翻译
   - explain:中文讲解,说清难在哪、怎么理解
3. 挑出值得讲的关键词组(固定搭配、动词短语、习语、学术表达),最多 ${maxPhrases} 个;每个给出:
   - phrase:原文里**逐字存在**的词组片段(2~6 个词,不超过 80 字符),不得改写、不得省略、不得翻译
   - usage:中文讲解,说清这个词组在这里是什么意思、怎么用(搭配什么、什么语境用、为什么这样用)
${levelConstraint(opts.vocabLevel)}
必须只输出一个 JSON 对象,不要输出任何其它文字,不要用代码块标记。格式严格如下:
{"vocab":[{"word":"...","reason":"..."}],"difficult":[{"quote":"...","explain":"..."}],"phrases":[{"phrase":"...","usage":"..."}]}

注意:
 - quote 和 phrase 都必须是原文的逐字片段,我会用它们回到原文做高亮定位,改写会导致定位失败
 - phrase 必须是**多个词**组成的词组,不要把单个词当词组;也不要和 quote 重复
 - 优先挑真正难的地方(生僻表达、指代不明、长难结构、一词多义),不要凑数
 - 段落里没有难点时 difficult 可以是空数组,没有值得讲的词组时 phrases 可以是空数组`;
}

/**
 * 只挑重点词的 system prompt(「按词汇水平重选重点词」用:不动难点句,省 token)。
 */
export function buildVocabOnlySystemPrompt(opts: PromptOptions = {}): string {
	const maxVocab = opts.maxVocab ?? 12;
	return `你是英文精读老师,帮助中文母语者精读英文原文。
从用户给出的英文段落里挑出值得记忆的重点词(用原形),最多 ${maxVocab} 个,每个附一句中文说明它为何值得记。
${levelConstraint(opts.vocabLevel)}
必须只输出一个 JSON 对象,不要输出任何其它文字,不要用代码块标记。格式严格如下:
{"vocab":[{"word":"...","reason":"..."}]}

注意:
- 优先挑真正难的词(生僻表达、一词多义、熟词僻义、学术/专业术语),不要凑数
- 段落里没有值得记的词时,vocab 可以是空数组`;
}

export function buildArticleUserPrompt(chunkText: string, candidates?: string[]): string {
	if (!candidates) return chunkText;
	const list = candidates.filter(Boolean);
	const hint = list.length > 0 ? list.join(", ") : "(本段没有超出用户水平的词)";
	return `${chunkText}\n\n【候选生词】${hint}`;
}

// ------------------------------------------------------------------ 单句分析(手动添加)

/**
 * 手动添加句子分析时用的 system prompt:只讲这一句,输出翻译 + 讲解。
 * 与整篇分析分开,是因为这里要的是「针对这一句的细讲」,而不是挑难点。
 */
export function buildSentenceSystemPrompt(): string {
	return `你是英文精读老师,帮助中文母语者读懂英文原句。
用户会给出从文章里选中的一句话(可能附带上下文)。请只输出一个 JSON 对象,不要输出任何其它文字,不要用代码块标记。格式严格如下:
{"translation":"...","explain":"..."}

- translation:贴合语境的整句简体中文翻译
- explain:中文讲解,说清这句难在哪、怎么理解(生僻表达、指代不明、长难结构、语法点、为什么这样译);没有明显难点时只做简要说明,不要编造`;
}

export interface SentenceContext {
	before?: string;
	after?: string;
}

/** 单句分析的用户输入:目标句 + 可选的前后文。 */
export function buildSentenceUserPrompt(sentence: string, ctx: SentenceContext = {}): string {
	const lines: string[] = [];
	if (ctx.before?.trim()) lines.push(`【上文】${ctx.before.trim()}`);
	lines.push(`【目标句】>>> ${sentence.trim()} <<<`);
	if (ctx.after?.trim()) lines.push(`【下文】${ctx.after.trim()}`);
	return lines.join("\n");
}

export interface SentenceAnalysis {
	/** 中文讲解(必填) */
	explain: string;
	/** 中文翻译(可选) */
	translation?: string;
}

/**
 * 解析单句分析的模型输出。
 * 容忍前后废话 / 代码块;完全不是 JSON 时把整段文本当作讲解。
 * 拿不到任何可用内容时返回 null(由调用方提示失败)。
 */
export function parseSentenceAnalysis(raw: string): SentenceAnalysis | null {
	const text = (raw ?? "").trim();
	if (!text) return null;
	const obj = extractJsonObject(text) as
		| { explain?: unknown; translation?: unknown }
		| null;
	if (!obj || typeof obj !== "object") {
		// 兜底:模型没按 JSON 输出,整段就是讲解
		return { explain: text };
	}
	const explain = typeof obj.explain === "string" ? obj.explain.trim() : "";
	const translation =
		typeof obj.translation === "string" ? obj.translation.trim() : undefined;
	if (!explain && !translation) return { explain: text };
	return {
		explain: explain || (translation ?? ""),
		translation: translation || undefined,
	};
}

// ------------------------------------------------------------------ 全文摘要

export interface ArticleSummaryContent {
	/** 一句话概括(中文) */
	gist: string;
	/** 要点(中文,3~5 条) */
	points: string[];
	/** 主题标签(中文短词,2~4 个) */
	tags: string[];
}

/** 摘要最多送多少词给模型(超长文章只取开头,够概括主旨,也控制成本)。 */
export const SUMMARY_MAX_WORDS = 6000;

export function buildSummarySystemPrompt(): string {
	return `你是英文阅读助手,帮助中文母语者在精读前快速了解一篇英文文章。
阅读用户给出的英文全文,只输出一个 JSON 对象,不要输出任何其它文字,不要用代码块标记。格式严格如下:
{"gist":"...","points":["...","..."],"tags":["...","..."]}

- gist:一句话概括全文主旨,简体中文,不超过 60 字
- points:3~5 条要点,简体中文,每条不超过 40 字,按文章顺序,只写原文确实表达的观点,不要评价
- tags:2~4 个主题标签,简体中文短词(如「人工智能」「职业发展」)`;
}

/** 摘要的用户输入:按词数截断全文,截断时注明。 */
export function buildSummaryUserPrompt(paragraphs: string[], maxWords = SUMMARY_MAX_WORDS): string {
	const out: string[] = [];
	let n = 0;
	let truncated = false;
	for (const p of paragraphs) {
		const w = p.split(/\s+/).filter(Boolean).length;
		if (n + w > maxWords && out.length > 0) {
			truncated = true;
			break;
		}
		out.push(p);
		n += w;
	}
	const body = out.join("\n\n");
	return truncated ? `${body}\n\n(全文较长,以上为前 ${n} 词)` : body;
}

/** 解析摘要输出;拿不到一句话概括时返回 null。 */
export function parseSummary(raw: string): ArticleSummaryContent | null {
	const obj = extractJsonObject(raw ?? "") as
		| { gist?: unknown; points?: unknown; tags?: unknown }
		| null;
	if (!obj || typeof obj !== "object") return null;
	const gist = typeof obj.gist === "string" ? obj.gist.trim() : "";
	if (!gist) return null;
	const strings = (v: unknown, max: number): string[] =>
		(Array.isArray(v) ? v : [])
			.filter((x): x is string => typeof x === "string")
			.map((x) => x.trim().replace(/^[#\s]+/, ""))
			.filter(Boolean)
			.slice(0, max);
	return { gist, points: strings(obj.points, 5), tags: strings(obj.tags, 4) };
}

/**
 * 从模型输出里稳健地抽出 JSON 对象。
 * 容忍:前后废话、```json 代码块、尾随逗号(轻微)。
 */
export function extractJsonObject(raw: string): unknown {
	if (!raw) return null;
	let s = raw.trim();
	// 去掉代码块围栏
	s = s.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();

	const start = s.indexOf("{");
	if (start < 0) return null;
	// 从第一个 { 开始做括号配平扫描,避免取到末尾多余的 }
	let depth = 0;
	let inStr = false;
	let esc = false;
	let end = -1;
	for (let i = start; i < s.length; i++) {
		const ch = s[i];
		if (inStr) {
			if (esc) esc = false;
			else if (ch === "\\") esc = true;
			else if (ch === '"') inStr = false;
			continue;
		}
		if (ch === '"') inStr = true;
		else if (ch === "{") depth++;
		else if (ch === "}") {
			depth--;
			if (depth === 0) {
				end = i;
				break;
			}
		}
	}
	const candidate = end > start ? s.slice(start, end + 1) : s.slice(start);
	try {
		return JSON.parse(candidate);
	} catch {
		// 轻微修复:去掉对象/数组末尾的尾随逗号
		const fixed = candidate.replace(/,(\s*[}\]])/g, "$1");
		try {
			return JSON.parse(fixed);
		} catch {
			return null;
		}
	}
}

const WORD_RE = /^[A-Za-z][A-Za-z'-]*$/;

/** 清洗 vocab 数组(去非法词、去重)。 */
function cleanVocab(raw: unknown): ArticleVocab[] {
	const vocab: ArticleVocab[] = [];
	const seen = new Set<string>();
	for (const v of Array.isArray(raw) ? raw : []) {
		const word = typeof v === "string" ? v : typeof v?.word === "string" ? v.word : "";
		const w = word.trim();
		if (!WORD_RE.test(w)) continue;
		const key = w.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		vocab.push({
			word: key,
			reason: typeof v?.reason === "string" ? v.reason.trim() : undefined,
		});
	}
	return vocab;
}

/** 清洗 difficult 数组(去缺字段、去过长、去重)。 */
function cleanDifficult(raw: unknown): ArticleDifficulty[] {
	const difficult: ArticleDifficulty[] = [];
	const seenQuote = new Set<string>();
	for (const d of Array.isArray(raw) ? raw : []) {
		const quote = typeof d?.quote === "string" ? d.quote.trim() : "";
		const explain = typeof d?.explain === "string" ? d.explain.trim() : "";
		if (!quote || !explain) continue;
		if (quote.length > 300) continue; // 过长的片段不适合做锚点
		const key = quote.toLowerCase();
		if (seenQuote.has(key)) continue;
		seenQuote.add(key);
		difficult.push({ quote, explain });
	}
	return difficult;
}

/** 清洗 phrases 数组(去缺字段、去单个词、去过长、去重)。 */
function cleanPhrases(raw: unknown): ArticlePhrase[] {
	const phrases: ArticlePhrase[] = [];
	const seen = new Set<string>();
	for (const p of Array.isArray(raw) ? raw : []) {
		const phrase = typeof p?.phrase === "string" ? p.phrase.trim().replace(/\s+/g, " ") : "";
		const usage = typeof p?.usage === "string" ? p.usage.trim() : "";
		if (!phrase || !usage) continue;
		if (phrase.length > 120) continue; // 过长的片段不适合做锚点
		// 词组必须是多个词:单个词走 vocab,不出右栏卡片
		if (!/\s/.test(phrase)) continue;
		const key = phrase.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		phrases.push({ phrase, usage });
	}
	return phrases;
}

/** 解析并清洗模型输出;结构不对时返回空结果(不抛错,由调用方决定是否重试)。 */
export function parseArticleAnalysis(raw: string): ArticleAnalysis {
	const empty: ArticleAnalysis = { vocab: [], difficult: [], phrases: [] };
	/** 只取我们关心的三个字段,其余一律当不存在 */
	interface RawAnalysis {
		vocab?: unknown;
		difficult?: unknown;
		phrases?: unknown;
	}
	const obj = extractJsonObject(raw) as RawAnalysis | null;
	if (!obj || typeof obj !== "object") return empty;
	return {
		vocab: cleanVocab(obj.vocab),
		difficult: cleanDifficult(obj.difficult),
		phrases: cleanPhrases(obj.phrases),
	};
}

/** 只解析 vocab(「按词汇水平重选重点词」用)。 */
export function parseVocabOnly(raw: string): ArticleVocab[] {
	const obj = extractJsonObject(raw) as { vocab?: unknown } | null;
	if (!obj || typeof obj !== "object") return [];
	return cleanVocab(obj.vocab);
}
