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
}

export interface ArticleDifficulty {
	/** 原文逐字片段(用于锚定高亮) */
	quote: string;
	/** 中文讲解 */
	explain: string;
}

export interface ArticleAnalysis {
	vocab: ArticleVocab[];
	difficult: ArticleDifficulty[];
}

export interface PromptOptions {
	maxVocab?: number;
	maxDifficult?: number;
}

export function buildArticleSystemPrompt(opts: PromptOptions = {}): string {
	const maxVocab = opts.maxVocab ?? 12;
	const maxDifficult = opts.maxDifficult ?? 6;
	return `你是英文精读老师,帮助中文母语者精读英文原文。
分析用户给出的英文段落,完成两件事:
1. 挑出值得记忆的重点词(用原形),最多 ${maxVocab} 个,每个附一句中文说明它为何值得记
2. 挑出最难懂的句子或表达,最多 ${maxDifficult} 处;每处给出:
   - quote:原文里**逐字存在**的一小段(不超过 120 字符),不得改写、不得省略、不得翻译
   - explain:中文讲解,说清难在哪、怎么理解

必须只输出一个 JSON 对象,不要输出任何其它文字,不要用代码块标记。格式严格如下:
{"vocab":[{"word":"...","reason":"..."}],"difficult":[{"quote":"...","explain":"..."}]}

注意:
- quote 必须是原文的逐字片段,我会用它回到原文做高亮定位,改写会导致定位失败
- 优先挑真正难的地方(生僻表达、指代不明、长难结构、一词多义),不要凑数
- 段落里没有难点时,difficult 可以是空数组`;
}

export function buildArticleUserPrompt(chunkText: string): string {
	return chunkText;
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

/** 解析并清洗模型输出;结构不对时返回空结果(不抛错,由调用方决定是否重试)。 */
export function parseArticleAnalysis(raw: string): ArticleAnalysis {
	const empty: ArticleAnalysis = { vocab: [], difficult: [] };
	/** 只取我们关心的两个字段,其余一律当不存在 */
	interface RawAnalysis {
		vocab?: unknown;
		difficult?: unknown;
	}
	const obj = extractJsonObject(raw) as RawAnalysis | null;
	if (!obj || typeof obj !== "object") return empty;

	const vocab: ArticleVocab[] = [];
	const seen = new Set<string>();
	for (const v of Array.isArray(obj.vocab) ? obj.vocab : []) {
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

	const difficult: ArticleDifficulty[] = [];
	const seenQuote = new Set<string>();
	for (const d of Array.isArray(obj.difficult) ? obj.difficult : []) {
		const quote = typeof d?.quote === "string" ? d.quote.trim() : "";
		const explain = typeof d?.explain === "string" ? d.explain.trim() : "";
		if (!quote || !explain) continue;
		if (quote.length > 300) continue; // 过长的片段不适合做锚点
		const key = quote.toLowerCase();
		if (seenQuote.has(key)) continue;
		seenQuote.add(key);
		difficult.push({ quote, explain });
	}

	return { vocab, difficult };
}
