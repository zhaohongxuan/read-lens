// 分词 + 去停用词:给整篇弱高亮挑候选词(纯函数,可单测)。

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

/**
 * 全文内容词(用于整篇弱高亮):去停用词、去缩写/所有格、去短词,**去重保序**。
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
