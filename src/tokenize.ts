// 从句子挑「重点词」:分词 + 去停用词 + 简单打分排序。
//
// 本地优先(不花 token):先给候选词,再查词典拿音标/释义。
// LLM 若给了 keyTerms,则与本地候选合并(LLM 的优先)。

const STOPWORDS = new Set(
	`a an the and or but if then else for of to in on at by with from as is are was were be been being
	am do does did done have has had having will would shall should can could may might must
	this that these those it its they them their he she his her him we us our you your i me my
	not no nor so than too very just only also into onto upon about above below over under again
	more most less least such same own other some any each every all both few many much
	what which who whom whose when where why how there here out up down off
	said says say get got go went going come came make made take took know knew
	one two three first second`.split(/\s+/).map((w) => w.toLowerCase())
);

/** 简单英文分词:抓 [A-Za-z][A-Za-z'-]* 。 */
export function tokenize(text: string): string[] {
	return (text.match(/[A-Za-z][A-Za-z'-]*/g) ?? []).map((w) => w.toLowerCase());
}

/**
 * 全文内容词(用于整篇弱高亮):去停用词、去缩写/所有格、去短词,**去重保序**。
 * 与 pickKeyWords 不同:不做 Top-N 截断,返回所有候选。
 */
export function contentWords(text: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const raw of text.match(/[A-Za-z][A-Za-z'-]*/g) ?? []) {
		if (/'/.test(raw)) continue; // 缩写/所有格
		const w = raw.toLowerCase().replace(/^-+|-+$/g, "");
		if (w.length < 4) continue;
		if (STOPWORDS.has(w)) continue;
		if (seen.has(w)) continue;
		seen.add(w);
		out.push(w);
	}
	return out;
}

export interface ScoredWord {
	word: string;
	score: number;
}

/**
 * 从句子挑重点词。
 * 打分维度:长度(长词更可能是学术/低频词)、非停用词、首字母大写专名降权。
 * 返回去重后的词形(原样小写),按分数从高到低。
 *
 * @param sentence 目标句
 * @param limit 最多返回几个
 */
export function pickKeyWords(sentence: string, limit = 8): string[] {
	const counts = new Map<string, number>();
	for (const raw of sentence.match(/[A-Za-z][A-Za-z'-]*/g) ?? []) {
		// 跳过缩写/所有格(wasn't / Paul's)和带连字符一半的情况
		if (/'/.test(raw)) continue;
		const w = raw.toLowerCase().replace(/^-+|-+$/g, "");
		if (w.length < 4) continue;
		if (STOPWORDS.has(w)) continue;
		counts.set(w, (counts.get(w) ?? 0) + 1);
	}

	const scored: ScoredWord[] = [];
	for (const [word, n] of counts) {
		let score = 0;
		score += Math.min(word.length, 12); // 长度
		score += n * 2; // 出现次数
		if (/-/.test(word)) score += 1; // 复合词
		scored.push({ word, score });
	}

	scored.sort((a, b) => b.score - a.score || a.word.localeCompare(b.word));
	return scored.slice(0, limit).map((s) => s.word);
}

/** 合并本地候选与 LLM 给定的词,去重保序(LLM 的优先,取其原形小写)。 */
export function mergeTerms(llmTerms: string[] | undefined, localWords: string[]): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	const push = (w: string) => {
		const k = w.toLowerCase().trim();
		if (!k || seen.has(k)) return;
		seen.add(k);
		out.push(k);
	};
	for (const w of llmTerms ?? []) push(w);
	for (const w of localWords) push(w);
	return out;
}
