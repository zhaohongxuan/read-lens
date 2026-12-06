// 难句分析的 prompt 与输出解析。
//
// 核心诉求(用户强调):分析要**结合上下文**说明「这句话在当前语境里到底是什么意思」,
// 而不是孤立的机械直译。所以输入带正文前后句,输出第一节就是「语境解读」。

export interface AnalysisInput {
	sentence: string;
	contextBefore: string;
	contextAfter: string;
	/** 文章标题(有则给,帮助理解主题) */
	title?: string;
	/** 是否要求结合上下文分析(默认 false,更快)。 */
	useContext?: boolean;
}

/**
 * 生成 system prompt。默认(useContext=false)只做翻译 + 结构 + 语法 + 重点词,
 * 不做费时的「语境解读」;useContext=true 时追加语境小节。
 */
export function buildSystemPrompt(useContext = false): string {
	const parts: string[] = [
		"你是一位专业的英文精读老师,帮助中文母语者读懂英文原句。",
		"必须严格按下面小节输出,每个小节以 ### 开头,不要输出任何其它内容或寒暄。",
		"",
	];
	if (useContext) {
		parts.push(
			"### 语境解读",
			"结合【上文】与【下文】,说明代词指代、逻辑关系、作者态度、这句在段落中的作用,最后用一句话直说这句在当前语境里的意思。"
		);
	}
	parts.push(
		"### 语法点",
		"列出难懂的语法现象(虚拟语气/倒装/非谓语/省略/强调句等),每条一两句话解释。",
		"### 难点讲解",
		"点出这句话最容易读错或看不懂的地方(如生僻表达、指代不明、长难结构、文化背景),用通俗中文讲清怎么理解。若这句没有明显难点,本小节留空(只写小节标题,不要编造内容)。",
		"### 翻译",
		"给出贴合语境的整句简体中文翻译。",
		"### 重点词",
		'只输出一个 JSON 数组,列出句中值得记忆的词的原形,例如 ["rigorous","unnerve"]。不要解释。'
	);
	return parts.join("\n");
}

/** 兼容旧调用:无上下文版本的 system prompt。 */
export const SYSTEM_PROMPT = buildSystemPrompt(false);

export function buildUserPrompt(input: AnalysisInput): string {
	const lines: string[] = [];
	if (input.title) lines.push(`【文章标题】${input.title}`);
	if (input.contextBefore) lines.push(`【上文】${input.contextBefore}`);
	lines.push(`【目标句】>>> ${input.sentence} <<<`);
	if (input.contextAfter) lines.push(`【下文】${input.contextAfter}`);
	return lines.join("\n");
}

export interface ParsedAnalysis {
	context?: string;
	structure?: string;
	grammar?: string;
	translation?: string;
	keyTerms?: string[];
}

/** 把模型输出按 ### 小节切开并映射到字段。容错:缺小节也能拿到有的。 */
export function parseAnalysis(raw: string): ParsedAnalysis {
	const out: ParsedAnalysis = {};
	const KNOWN = ["语境解读", "难点讲解", "结构", "语法点", "翻译", "重点词"];

	// 按 "### 标题" 行切分:先找出每个标题的位置,再取到下一个标题前的内容
	const lines = raw.split(/\r?\n/);
	let currentTitle: string | null = null;
	let buf: string[] = [];

	const flush = () => {
		if (!currentTitle) return;
		const body = buf.join("\n").trim();
		if (currentTitle === "语境解读") out.context = body || undefined;
		else if (currentTitle === "难点讲解" || currentTitle === "结构") out.structure = body || undefined;
		else if (currentTitle === "语法点") out.grammar = body || undefined;
		else if (currentTitle === "翻译") out.translation = body || undefined;
		else if (currentTitle === "重点词") out.keyTerms = parseTerms(body);
		buf = [];
	};

	for (const line of lines) {
		const m = line.match(/^\s*#{2,4}\s*(语境解读|难点讲解|结构|语法点|翻译|重点词)\s*$/);
		if (m) {
			flush();
			currentTitle = m[1];
		} else if (currentTitle) {
			buf.push(line);
		}
	}
	flush();

	// 兜底:模型没按格式输出,至少有内容就给到语境解读
	if (!out.context && !out.structure && !out.translation) {
		out.context = raw.trim();
	}
	return out;
}

/** 从「重点词」小节文本里尽力抠出词数组:优先 JSON(字符串或对象数组),其次逗号/空白。 */
function parseTerms(body: string): string[] {
	// 匹配从第一个 [ 到最后一个 ]（支持数组内含对象/换行）
	const start = body.indexOf("[");
	const end = body.lastIndexOf("]");
	if (start >= 0 && end > start) {
		try {
			const arr = JSON.parse(body.slice(start, end + 1));
			if (Array.isArray(arr)) {
				const words = arr
					.map((x) => {
						if (typeof x === "string") return x.trim();
						if (x && typeof x === "object" && typeof x.word === "string") {
							return x.word.trim();
						}
						return "";
					})
					.filter((x) => /^[A-Za-z][A-Za-z'-]*$/.test(x));
				if (words.length) return words;
			}
		} catch {
			/* 落到下面 */
		}
	}
	return body
		.replace(/[\[\]"'`]/g, " ")
		.split(/[,\s、;]+/)
		.map((s) => s.trim())
		.filter((s) => /^[A-Za-z][A-Za-z'-]{1,}$/.test(s));
}
