// 离线词典查询(ECDICT 分片)。
//
// dict/ 下按首字母分片(a.json..z.json)。查词时只加载该词首字母那一片,
// 首次加载后缓存进内存。查不到时用 lemma 归一再查(unnerved -> unnerve)。
//
// 插件通过 main.ts 的 registerLoadedDict()/loadDict 提供文件读取能力,
// 这样 dict.ts 本身不直接依赖 Obsidian,便于测试。

export interface DictEntry {
	word: string;
	phonetic?: string;
	/** 中文释义(可能用；分隔多义项) */
	translation?: string;
	/** 词性 */
	pos?: string;
	/** 考试标签:zk 中考 gk 高考 cet4 cet6 ky 考研 toefl ielts gre */
	tag?: string;
	/** 柯林斯星级 1-5 */
	collins?: number;
	/** 词频(越小越常见) */
	freq?: number;
	/** 难度等级 1~5(1=入门 5=高阶) */
	level: number;
}

/**
 * 由 tag/collins/freq 估算难度等级:
 *   1 入门   —— 中考 / 极高频(freq<3000)
 *   2 初阶   —— 高考
 *   3 中阶   —— 四六级
 *   4 进阶   —— 考研 / 托福 / 雅思
 *   5 高阶   —— GRE / 冷僻低频
 *
 * 判定要点(避免把 counter/form/different 这类基础词当难题):
 *   1) 取所有考试标签里**最低**的级别(被高考收录说明它是高考级基础词);
 *   2) **词频一票否决**:freq 很小(越常见)的词直接压到 1 级。
 */
export function estimateLevel(e: { tag?: string; collins?: number; freq?: number }): number {
	const tags = (e.tag || "").toLowerCase().split(/\s+/).filter(Boolean);
	const tagLevel = (t: string): number => {
		if (t === "zk") return 1;
		if (t === "gk") return 2;
		if (t === "cet4" || t === "cet6") return 3;
		if (t === "ky" || t === "toefl" || t === "ielts") return 4;
		if (t === "gre") return 5;
		return 0;
	};
	let level = 0;
	for (const t of tags) {
		const l = tagLevel(t);
		if (l > 0 && (level === 0 || l < level)) level = l; // 取最低
	}

	// 词频一票否决:最高频的约 3000 词视为入门级
	const f = e.freq ?? 0;
	if (f > 0 && f < 3000) return 1;

	if (level > 0) return level;

	// 无考试标签:用词频兜底
	if (f < 6000) return 2;
	if (f < 12000) return 3;
	if (f < 20000) return 4;
	if (f > 0) return 5;
	return e.collins ? 3 : 4;
}

type ShardData = Record<string, [string, string, string, string, string, string]>; // [phonetic, translation, pos, tag, collins, freq]

export type ShardLoader = (shard: string) => Promise<ShardData | null>;
export type LemmaLoader = () => Promise<Record<string, string> | null>;

export class Dictionary {
	private shards = new Map<string, ShardData>();
	private lemma: Record<string, string> | null = null;
	private lemmaLoaded = false;

	constructor(
		private loadShard: ShardLoader,
		private loadLemma: LemmaLoader
	) {}

	private shardKey(word: string): string {
		const c = word[0]?.toLowerCase();
		return c && /[a-z]/.test(c) ? c : "_other";
	}

	private async getShard(key: string): Promise<ShardData | null> {
		if (this.shards.has(key)) return this.shards.get(key)!;
		const data = await this.loadShard(key);
		if (data) this.shards.set(key, data);
		return data;
	}

	private async getLemma(): Promise<Record<string, string>> {
		if (this.lemmaLoaded) return this.lemma ?? {};
		this.lemma = (await this.loadLemma()) ?? {};
		this.lemmaLoaded = true;
		return this.lemma;
	}

	/** 查单个词形(精确,不归一)。 */
	private async lookupExact(word: string): Promise<DictEntry | null> {
		const lower = word.toLowerCase();
		const shard = await this.getShard(this.shardKey(lower));
		if (!shard) return null;
		const hit = shard[lower];
		if (!hit) return null;
		const collinsNum = hit[4] ? parseInt(hit[4], 10) : undefined;
		const freqNum = hit[5] ? parseInt(hit[5], 10) : undefined;
		return {
			word: lower,
			phonetic: hit[0] || undefined,
			translation: hit[1] || undefined,
			pos: hit[2] || undefined,
			tag: hit[3] || undefined,
			collins: isNaN(collinsNum as number) ? undefined : collinsNum,
			freq: isNaN(freqNum as number) ? undefined : freqNum,
			level: estimateLevel({ tag: hit[3], collins: collinsNum, freq: freqNum }),
		};
	}

	/** 查词:优先 lemma 原形词条(更干净),再精确,再规则候选。 */
	async lookup(word: string): Promise<DictEntry | null> {
		const lower = word.toLowerCase();

		// 1) 先尝试 lemma 原形(浮动卡显示原形词条更规范)
		const lemmaMap = await this.getLemma();
		const base = lemmaMap[lower];
		if (base && base !== lower) {
			const hit = await this.lookupExact(base);
			if (hit) return hit;
		}

		// 2) 精确
		const exact = await this.lookupExact(word);
		if (exact) return exact;

		return null;
	}

	/**
	 * 批量查词,返回能查到的条目(保序)。
	 * 传入的 words 可以是任意词形。
	 */
	async lookupMany(words: string[]): Promise<DictEntry[]> {
		const out: DictEntry[] = [];
		const seen = new Set<string>();
		for (const w of words) {
			const key = w.toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			const e = await this.lookup(w);
			if (e) out.push(e);
		}
		return out;
	}
}
