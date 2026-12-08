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
 *   2) **词频参与定级**:标签级别与词频级别取较小者。
 *      雅思/托福/考研词表里有很多中等常见词(dramatically / reflection / multiple),
 *      只挂着一个 toefl 标签就被判成「进阶」是错的(实测:这类词占了弱高亮的 1/4~1/3)。
 *   3) 词频缺失(词典里 94% 的词条没有词频)时**不参与**定级:既不当成「极其常见」,
 *      也不当成高阶 —— 无标签无词频一律 2 级,不参与高亮(无词频的尾巴里人名/缩写很多)。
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

	// 词频分档(0 = 无词频,不参与定级)
	const f = e.freq ?? 0;
	const freqLevel = f <= 0 ? 0 : f < 3000 ? 1 : f < 6000 ? 2 : f < 12000 ? 3 : f < 20000 ? 4 : 5;

	// 标签级别与词频级别取较小者
	if (level > 0 && freqLevel > 0) return Math.min(level, freqLevel);
	if (level > 0) return level;
	if (freqLevel > 0) return freqLevel;

	// 无标签无词频:保持 2 级(不参与高亮)
	return 2;
}

/** 词条的信息量:有词频 2 分,有考试标签 1 分(都没有则 0)。 */
function infoScore(e: DictEntry | null): number {
	if (!e) return -1;
	return (e.freq && e.freq > 0 ? 2 : 0) + (e.tag ? 1 : 0);
}

/**
 * 变形词在「原形词条」与「自身词条」之间二选一。
 * 取信息量更大的那条;打平时优先原形(词条更规范)。
 *
 * 为什么不能一律用原形:lemma 表里有些映射反而更差 —— 例如 `data → datum`,
 * 原形没有词频/标签,自己的词条却有(freq 552 + 一串考试标签)。
 * 为什么不能一律用自身:变形词自己的词条常常是「无词频 + 单个 ielts 标签」
 * (questions / skills / goals…),难度会被高估。
 */
export function pickBetterEntry(
	base: DictEntry | null,
	exact: DictEntry | null
): DictEntry | null {
	const sb = infoScore(base);
	const se = infoScore(exact);
	if (sb < 0 && se < 0) return null;
	return sb >= se ? base : exact;
}

export type ShardRow = [string, string, string, string, string, string]; // [phonetic, translation, pos, tag, collins, freq]
export type ShardData = Record<string, ShardRow>;

export type ShardLoader = (shard: string) => Promise<ShardData | null>;
export type LemmaLoader = () => Promise<Record<string, string> | null>;
/** 核心索引加载器:返回 null 表示还没建好(此时退回分片)。 */
export type CoreLoader = () => Promise<ShardData | null>;

export interface LookupOptions {
	/**
	 * 只查核心索引(有词频或考试标签的约 4.8 万词)。
	 * 用于弱高亮、词频名次这类只关心「难不难」的批量查词:
	 * 不在核心索引里的词没有词频也没有标签,难度恒为 2,本来就不会被高亮,
	 * 所以结果等价,却不用加载 27 个大分片。核心索引还没建好时自动退回分片。
	 */
	coreOnly?: boolean;
}

/** 词条是否进核心索引:有词频名次或有考试标签。 */
export function isCoreRow(row: ShardRow | undefined): boolean {
	if (!row) return false;
	const f = row[5] ? parseInt(row[5], 10) : 0;
	return f > 0 || !!row[3];
}

/** 从分片里挑出核心词条(调用方逐片喂入,避免同时持有全部分片)。 */
export function addCoreRows(into: ShardData, shard: ShardData): void {
	for (const [word, row] of Object.entries(shard)) {
		if (isCoreRow(row)) into[word.toLowerCase()] = row;
	}
}

export class Dictionary {
	/**
	 * 分片与 lemma 都按「进行中的 Promise」缓存。
	 * 只缓存结果不够:并发查词(Promise.all)时每个调用都看不到缓存,会各自读一遍
	 * 5MB 的分片和 2.5MB 的 lemma 再 JSON.parse —— 实测 57 个词并发查要 8.5 秒、
	 * 读 lemma 57 次;启动时精读视图 + 生词本同时查词就会卡很久(踩过)。
	 */
	private shards = new Map<string, Promise<ShardData | null>>();
	private lemma: Promise<Record<string, string>> | null = null;
	private core: Promise<ShardData | null> | null = null;

	constructor(
		private loadShard: ShardLoader,
		private loadLemma: LemmaLoader,
		private loadCore?: CoreLoader
	) {}

	/** 核心索引刚建好 / 词典重装后调用,下次查词重新加载。 */
	resetCore(): void {
		this.core = null;
	}

	/** 核心索引内容(与查词共用同一份已加载数据;没建好时为 null)。 */
	coreEntries(): Promise<ShardData | null> {
		return this.getCore();
	}

	private getCore(): Promise<ShardData | null> {
		if (!this.loadCore) return Promise.resolve(null);
		if (!this.core) {
			this.core = this.loadCore().then(
				(data) => {
					if (!data) this.core = null; // 还没建好:不缓存,建好后能用上
					return data;
				},
				() => {
					this.core = null;
					return null;
				}
			);
		}
		return this.core;
	}

	private shardKey(word: string): string {
		const c = word[0]?.toLowerCase();
		return c && /[a-z]/.test(c) ? c : "_other";
	}

	private getShard(key: string): Promise<ShardData | null> {
		let p = this.shards.get(key);
		if (!p) {
			p = this.loadShard(key).then(
				(data) => {
					// 读不到(词典还没下载)不缓存,下次再试
					if (!data) this.shards.delete(key);
					return data;
				},
				() => {
					this.shards.delete(key);
					return null;
				}
			);
			this.shards.set(key, p);
		}
		return p;
	}

	private getLemma(): Promise<Record<string, string>> {
		if (!this.lemma) {
			this.lemma = this.buildLemma().then((m) => {
				if (!m) this.lemma = null; // 读不到不缓存
				return m ?? {};
			});
		}
		return this.lemma;
	}

	private async buildLemma(): Promise<Record<string, string> | null> {
		let raw: Record<string, string> | null;
		try {
			raw = await this.loadLemma();
		} catch {
			raw = null;
		}
		if (!raw) return null;
		// 兼容两种格式:
		//   { 变体: "原形" }            —— 本仓库 build-dict 修好后的格式
		//   { 变体: "原形/词次" }       —— 已发布的 dict-v1 实际格式(lemma.en.txt 的
		//                                 `be/4109826 -> is,was,are…` 没去掉 /词次)
		// 不去掉后缀的话,所有变形词(are/things/questions…)都查不到原形,只能退回
		// 自己的词条 —— 而变形词词条常常是「无词频 + 单个 ielts 标签」,于是被当成
		// 4 级高亮(实测踩过:be/goal/question/skill/idea… 全被高亮)。
		const cleaned: Record<string, string> = {};
		for (const [form, target] of Object.entries(raw)) {
			if (typeof target !== "string") continue;
			const base = target.split("/")[0].trim().toLowerCase();
			if (base) cleaned[form.toLowerCase()] = base;
		}
		return cleaned;
	}

	/** 查单个词形(精确,不归一)。先查核心索引,查不到再加载分片(coreOnly 时不加载)。 */
	private async lookupExact(word: string, coreOnly = false): Promise<DictEntry | null> {
		const lower = word.toLowerCase();
		const core = await this.getCore();
		let hit = core?.[lower];
		if (!hit) {
			if (core && coreOnly) return null;
			const shard = await this.getShard(this.shardKey(lower));
			hit = shard?.[lower];
		}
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

	/**
	 * 查词:变形词同时查「原形」和「自己」,取信息量更大的那条。
	 * 信息量 = 有词频(2 分) + 有考试标签(1 分);打平时优先原形(词条更规范)。
	 */
	async lookup(word: string, opts: LookupOptions = {}): Promise<DictEntry | null> {
		const lower = word.toLowerCase();
		const coreOnly = !!opts.coreOnly;

		const lemmaMap = await this.getLemma();
		const base = lemmaMap[lower];
		if (base && base !== lower) {
			const [baseHit, exactHit] = await Promise.all([
				this.lookupExact(base, coreOnly),
				this.lookupExact(lower, coreOnly),
			]);
			return pickBetterEntry(baseHit, exactHit);
		}

		return this.lookupExact(lower, coreOnly);
	}

	/**
	 * 批量查词,返回能查到的条目(保序)。
	 * 传入的 words 可以是任意词形。
	 */
	async lookupMany(words: string[], opts: LookupOptions = {}): Promise<DictEntry[]> {
		const out: DictEntry[] = [];
		const seen = new Set<string>();
		for (const w of words) {
			const key = w.toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			const e = await this.lookup(w, opts);
			if (e) out.push(e);
		}
		return out;
	}
}
