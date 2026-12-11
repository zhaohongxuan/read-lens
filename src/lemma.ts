// 词形还原:查词前把变体归一到原形(past/-ing/复数/比较级等)。
//
// 词典里通常只有原形词条。用户选中 "unnerved" / "running" / "went" 时要能查到
// "unnerve" / "run" / "go"。这里不追求完美语言学,用规则 + 不规则表兜底,
// 查不到时上层再退化为查原词形。

/** 常见不规则动词三分 + 常见不规则复数/比较级(够日常阅读用)。 */
const IRREGULAR: Record<string, string> = {
	// 动词过去式/过去分词
	went: "go", gone: "go", ran: "run", came: "come", saw: "see", seen: "see",
	did: "do", done: "do", took: "take", taken: "take", gave: "give", given: "give",
	found: "find", made: "make", said: "say", got: "get", gotten: "get",
	thought: "think", knew: "know", known: "know", told: "tell", became: "become",
	left: "leave", felt: "feel", brought: "bring", began: "begin", begun: "begin",
	kept: "keep", held: "hold", wrote: "write", written: "write", stood: "stand",
	heard: "hear", let: "let", meant: "mean", met: "meet", paid: "pay",
	sat: "sit", spoke: "speak", spoken: "speak", lay: "lie", led: "lead",
	grew: "grow", grown: "grow", lost: "lose", fell: "fall", fallen: "fall",
	sent: "send", built: "build", understood: "understand", drew: "draw",
	drawn: "draw", broke: "break", broken: "break", spent: "spend", cut: "cut",
	rose: "rise", risen: "rise", drove: "drive", driven: "drive", bought: "buy",
	wore: "wear", worn: "wear", chose: "choose", chosen: "choose", ate: "eat",
	eaten: "eat", threw: "throw", thrown: "throw", caught: "catch", taught: "teach",
	fought: "fight", sought: "seek", sold: "sell", won: "win",
	// 不规则复数
	children: "child", men: "man", women: "woman", feet: "foot", teeth: "tooth",
	geese: "goose", mice: "mouse", people: "person", data: "datum",
	// 比较级/最高级
	better: "good", best: "good", worse: "bad", worst: "bad", more: "much",
	most: "much", less: "little", least: "little", further: "far", furthest: "far",
};

/** 生成候选原形(按优先级),供查词时依次尝试。 */
export function lemmaCandidates(word: string): string[] {
	const w = word.toLowerCase();
	const out: string[] = [w];
	const irr = IRREGULAR[w];
	if (irr) out.push(irr);

	// -ies -> y
	if (/ies$/.test(w)) out.push(w.slice(0, -3) + "y");
	// -es
	if (/[sxz]es$/.test(w) || /(ch|sh)es$/.test(w)) out.push(w.slice(0, -2));
	// -s
	if (/[^s]s$/.test(w) && !/ss$/.test(w)) out.push(w.slice(0, -1));
	// -ed
	if (/ied$/.test(w)) out.push(w.slice(0, -3) + "y");
	if (/ed$/.test(w)) {
		out.push(w.slice(0, -2)); // walked -> walk
		out.push(w.slice(0, -1)); // liked -> like
		if (/([b-df-hj-np-tv-z])\1ed$/.test(w)) out.push(w.slice(0, -3)); // stopped -> stop
	}
	// -ing
	if (/ing$/.test(w)) {
		out.push(w.slice(0, -3)); // walking -> walk
		out.push(w.slice(0, -3) + "e"); // making -> make
		if (/([b-df-hj-np-tv-z])\1ing$/.test(w)) out.push(w.slice(0, -4)); // running -> run
	}
	// -er / -est
	if (/ier$/.test(w)) out.push(w.slice(0, -3) + "y");
	if (/est$/.test(w)) out.push(w.slice(0, -3), w.slice(0, -2));
	if (/er$/.test(w)) out.push(w.slice(0, -2), w.slice(0, -1));
	// -ly (副词 -> 形容词)
	if (/ly$/.test(w)) out.push(w.slice(0, -2));

	// 去重保序
	return Array.from(new Set(out)).filter((x) => x.length >= 2);
}

/**
 * 反向:给一个原形,列出它在正文里可能出现的屈折形式 —— 用于「在全文里定位这个词」。
 * 与 lemmaCandidates 互为逆向,只覆盖规则变化;不规则形式(went / children)不在此列。
 * 宁可多列(多出来的形式在正文里匹配不到,无害),也不要漏掉常见变形 ——
 * 漏了的话重点词在正文里就没有高亮、也就点不出释义了(实测:plodding / dodging / diversified)。
 */
export function inflectedForms(word: string): string[] {
	const w = word.trim().toLowerCase();
	if (!w) return [];
	const out = new Set<string>([w]);
	const push = (s: string): void => {
		if (s.length >= 2) out.add(s);
	};
	const endsE = /e$/.test(w);
	const stemE = endsE ? w.slice(0, -1) : w;
	const yStem = /[^aeiou]y$/.test(w) ? w.slice(0, -1) : null;

	// 复数 / 三单
	if (yStem) push(`${yStem}ies`);
	push(`${w}s`);
	push(`${w}es`);
	// 过去式 / 过去分词 / 现在分词
	if (yStem) push(`${yStem}ied`);
	push(`${w}d`);
	push(`${w}ed`);
	push(`${w}ing`);
	if (endsE) {
		push(`${stemE}ing`); // dodging
		push(`${stemE}ed`); // dodged
	}
	// 重读闭音节双写末字母:plod -> plodded / plodding(w / x / y 结尾的不双写)
	if (/[^aeiou][aeiou][bcdfghjklmnprstvz]$/.test(w)) {
		const last = w.slice(-1);
		push(`${w}${last}ed`);
		push(`${w}${last}ing`);
	}
	return Array.from(out);
}
