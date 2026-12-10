// ReadLens —— 插件入口。
// 选中 → 浮出小「分析」图标 → 弹出浮卡:语境解读/结构/语法(LLM) + 重点词汇(本地 ECDICT) + 翻译。

import {
	Plugin,
	Menu,
	Notice,
	Platform,
	TFile,
	FuzzySuggestModal,
	normalizePath,
	requestUrl,
	requireApiVersion,
	WorkspaceLeaf,
	ItemView,
} from "obsidian";
import {
	ReadLensSettings,
	DEFAULT_SETTINGS,
	ReadLensSettingTab,
	SELECTION_SETTLE_MS,
	CONTEXT_SENTENCES_BEFORE,
	CONTEXT_SENTENCES_AFTER,
	ARTICLE_CHUNK_WORDS,
	FALLBACK_MIN_LEVEL,
	REMOVED_SETTING_KEYS,
} from "./settings";
import { readSelection, type SelectionInfo } from "./selection";
import { TriggerIcon } from "./trigger-icon";
import { Popover, ALL_LABEL_IDS, type PopoverContent, type VocabItem } from "./popover";
import { LLMClient, LLMError } from "./llm";
import { buildSystemPrompt, buildUserPrompt, parseAnalysis } from "./prompt";
import { Dictionary, addCoreRows, type DictEntry, type ShardData } from "./dict";
import { Pronouncer } from "./audio";
import type { Accent, PronunciationMode } from "./pronounce";
import { pickKeyWords, mergeTerms } from "./tokenize";
import { ReadLensView, VIEW_TYPE_READLENS } from "./view";
import { ArticleView, VIEW_TYPE_ARTICLE } from "./article/view";
import {
	ensureDict,
	redownloadDict,
	isDictInstalled,
	notify,
	type DictHost,
} from "./dict-download";
import {
	addItem,
	emptyLibrary,
	parseLibrary,
	removeItem,
	serializeLibrary,
	sortByCreated,
	updateItem,
	LIBRARY_PATH,
	type LibraryIndex,
	type LibraryItem,
} from "./library/index";
import { extractMeta } from "./library/meta";
import { pickCover } from "./library/cover";
import { LibraryView, VIEW_TYPE_LIBRARY } from "./library/view";
import { VocabView, VIEW_TYPE_VOCAB } from "./vocab/view";
import {
	entriesFromDoc,
	cardTextWithMeta,
	bookWords,
	masteredWords,
	mergeMasteredIntoBook,
	organizeByArticle,
	withStage,
	withTags,
	withAnki,
	type VocabAnki,
	type VocabEntry,
	type VocabMeta,
	type VocabStage,
} from "./vocab/book";
import { findSentenceInSentences, pickSourceForWord, sentencesFromMarkdown } from "./vocab/context";
import { AnkiClient } from "./anki/connect";
import { AnkiError, isDuplicateError } from "./anki/protocol";
import { ankiKey, planSync } from "./anki/sync";
import { buildExamRanks, dropInflectedForms, isProperNameGloss, type ExamRanks, type RankedWord } from "./vocab/level";
import { VocabLevelModal } from "./vocab/level-modal";
import {
	chunkMarkdown,
	countArticleWords,
	hashText,
	normalizeToParagraphs,
	type Chunk,
} from "./article/chunk";
import { analyzeChunks } from "./article/runner";
import { collectWeakVocab } from "./article/vocab";
import {
	buildSentenceSystemPrompt,
	buildSentenceUserPrompt,
	buildSummarySystemPrompt,
	buildSummaryUserPrompt,
	parseSentenceAnalysis,
	parseSummary,
	type ArticleSummaryContent,
	type SentenceAnalysis,
	type SentenceContext,
} from "./article/prompt";
import {
	parseStore,
	serializeStore,
	storePath,
	type ArticleStore,
	type ChunkResult,
} from "./article/store";
import {
	addCardsToDoc,
	parseCanvas,
	removeWordsFromDoc,
	setCardText,
	stageColor,
	type CanvasDoc,
	type VocabCard,
} from "./canvas";

/** 旧版「已掌握词汇」Canvas 的默认路径(只用于一次性迁移)。 */
const LEGACY_MASTERED_PATH = "已掌握词汇.canvas";

export default class ReadLensPlugin extends Plugin {
	settings!: ReadLensSettings;

	private icon!: TriggerIcon;
	private popover!: Popover;
	private llm!: LLMClient;
	private dict!: Dictionary;
	private pronouncer!: Pronouncer;
	private settleTimer: number | null = null;
	/** 分析结果缓存:同句同上下文同模型不重复请求。 */
	private cache = new Map<string, PopoverContent>();
	/** 当前分析的序号,晚到的旧结果丢弃。 */
	private gen = 0;
	/** 最近一次有效的选区信息,供点图标时使用(点击可能清空选区)。 */
	private lastSelection: SelectionInfo | null = null;
	/** 词频名次表缓存(词汇水平面板用) */
	private freqList: RankedWord[] | null = null;
	/** 考试词表名次分布缓存(词汇水平面板用) */
	private examRanks: ExamRanks | null = null;

	onload(): void {
		void this.init();
	}

	private async init(): Promise<void> {
		await this.loadSettings();

		// 侧边栏视图
		this.registerView(
			VIEW_TYPE_READLENS,
			(leaf) => new ReadLensView(leaf, this)
		);

		// 整篇文章精读视图(主区域全宽)
		this.registerView(
			VIEW_TYPE_ARTICLE,
			(leaf) => new ArticleView(leaf, this)
		);

		// 阅读库 Gallery 视图(可放主区域或右侧边栏)
		this.registerView(
			VIEW_TYPE_LIBRARY,
			(leaf) => new LibraryView(leaf, this)
		);

		// 生词本视图(表格管理 Canvas 生词本)
		this.registerView(
			VIEW_TYPE_VOCAB,
			(leaf) => new VocabView(leaf, this)
		);

		this.llm = new LLMClient(
			() => ({
				baseUrl: this.settings.llmBaseUrl,
				apiKey: this.settings.llmApiKey,
				model: this.settings.llmModel,
				temperature: this.settings.llmTemperature,
				reasoningEffort: this.settings.llmReasoningEffort,
			}),
			// 真实请求器:优先 fetch(对本地服务如 Ollama/magpie 通常放行 CORS),
			// 超时或失败回退 Obsidian requestUrl。带 30s 超时,避免无限挂起。
			async (req) => {
				const withTimeout = <T>(p: Promise<T>, ms: number) =>
					Promise.race([
						p,
						new Promise<T>((_, rej) => window.setTimeout(() => rej(new Error(`超时 ${ms}ms`)), ms)),
					]);

				// 1) 先试 fetch
				try {
					const r = await withTimeout(
						fetchViaWindow(req.url, { method: req.method, headers: req.headers, body: req.body }),
						60000
					);
					const text = await r.text();
					let json: unknown = undefined;
					try { json = JSON.parse(text); } catch { /* 非 json */ }
					return { status: r.status, text, json: json };
				} catch {
					// fetch 不通(常见于云端端点 CORS),继续回退 requestUrl
				}

				// 2) 回退 requestUrl
				try {
					const resp = await withTimeout(
						requestUrl({ url: req.url, method: req.method, headers: req.headers, body: req.body }),
						60000
					);
					return { status: resp.status, text: resp.text, json: resp.json };
				} catch (e) {
					// requestUrl 失败:抛给上层统一提示
					throw e instanceof Error ? e : new Error(String(e));
				}
			}
		);

		// 词典:从插件目录的 dict/ 读分片
		this.dict = new Dictionary(
			async (shard) => this.readJson(`dict/${shard}.json`),
			async () => this.readJson(`dict/_lemma.json`),
			() => this.loadCoreIndex()
		);

		// 发音:音频缓存在插件目录的 audio/(点喇叭时才联网抓,见 audio.ts)
		this.pronouncer = new Pronouncer(
			{ adapter: this.app.vault.adapter, cacheDir: `${this.pluginDir()}/audio` },
			{
				mode: () => this.settings.pronunciation,
				accent: () => this.settings.accent,
			}
		);

		this.popover = new Popover({
			sectionOrder: () => this.settings.sectionOrder,
			maxVocab: () => this.settings.maxVocab ?? 5,
			shownLabels: () => this.settings.shownLabels,
			onClose: () => this.pronouncer?.stop(),
			callbacks: () => ({
				onAddWord: async (item) => {
					const n = await this.addWordsToCanvas([this.itemToCard(item)]);
					if (n > 0) new Notice(`已加入生词本:${item.word}`);
					else new Notice(`生词本里已有:${item.word}`);
				},
				onAddAll: async (items) => {
					const n = await this.addWordsToCanvas(items.map((i) => this.itemToCard(i)));
					new Notice(`已加入生词本 ${n} 个词${n < items.length ? `（${items.length - n} 个已存在）` : ""}`);
				},
				onReanalyze: () => {
					if (this.lastSelection) this.openAndAnalyze(this.lastSelection, true);
				},
				onSpeak:
					this.settings.pronunciation === "off"
						? undefined
						: (word) => this.speakWord(word),
			}),
		});
		this.icon = new TriggerIcon({
			onActivate: () => {
				const info = this.lastSelection;
				if (!info) return;
				this.icon.hide();
				this.lastSelection = info;
				void this.activateView().then((v) => v?.show(info));
			},
		});

		// 选区监听:主窗口 + 每个弹出窗口各注册一份(弹出窗口里选词也能出小图标)
		this.registerSelectionListeners(activeWindow);
		this.registerEvent(
			this.app.workspace.on("window-open", (_win, w) => this.registerSelectionListeners(w))
		);

		// obsidian://read-lens?file=<路径>&q=<原句>:生词本卡片里的「定位原句」链接
		this.registerObsidianProtocolHandler("read-lens", (params) => {
			void this.openArticleAt(params.file ?? "", params.q);
		});

		this.addCommand({
			id: "organize-vocab-canvas",
			name: "整理生词本 Canvas(按文章分组并连线)",
			icon: "layout-dashboard",
			callback: () => {
				void this.organizeVocabCanvas();
			},
		});

		this.addCommand({
			id: "diagnose-network",
			name: "诊断:测试 LLM 网络连通",
			callback: async () => {
				const base = this.settings.llmBaseUrl.replace(/\/+$/, "");
				const url = `${base}/chat/completions`;
				const body = JSON.stringify({
					model: this.settings.llmModel,
					messages: [{ role: "user", content: "说OK" }],
					max_tokens: 5,
				});
				const headers = { "Content-Type": "application/json" };
				const results: string[] = [];

				const tryOne = async (label: string, fn: () => Promise<unknown>) => {
					const t0 = Date.now();
					try {
						const r = (await Promise.race([
							fn(),
							new Promise((_, rej) => window.setTimeout(() => rej(new Error("超时8s")), 8000)),
						])) as { status?: number } | undefined;
						results.push(`✅ ${label}: ${Date.now() - t0}ms status=${r?.status ?? "?"}`);
					} catch (e) {
						results.push(`❌ ${label}: ${(e as Error).message}`);
					}
				};

				await tryOne("requestUrl", () =>
					requestUrl({ url, method: "POST", headers, body })
				);
				await tryOne("fetch", () =>
					fetchViaWindow(url, { method: "POST", headers, body })
				);

				new Notice("ReadLens 诊断:\n" + results.join("\n"), 60000);
			},
		});

		this.addCommand({
			id: "analyze-selection",
			name: "分析选中的英文",
			icon: "book-open",
			editorCheckCallback: (checking, editor) => {
				const sel = editor.getSelection();
				if (!sel.trim()) return false;
				if (!checking) this.openCardFromEditor(editor.getSelection());
				return true;
			},
		});

		this.addCommand({
			id: "open-sidebar",
			name: "打开侧边栏",
			icon: "sidebar-right",
			callback: () => this.activateView(),
		});

		this.addCommand({
			id: "analyze-in-sidebar",
			name: "分析选中内容(侧边栏)",
			icon: "sidebar-right",
			editorCheckCallback: (checking, editor) => {
				const sel = editor.getSelection();
				if (!sel.trim()) return false;
				if (!checking) void this.analyzeIntoViewFromEditor(sel);
				return true;
			},
		});

		this.addCommand({
			id: "download-dict",
			name: "下载/修复离线词典",
			icon: "download",
			callback: () => {
				void this.downloadDictionary(true);
			},
		});

		this.addCommand({
			id: "open-library",
			name: "打开阅读库",
			icon: "library",
			callback: () => this.activateLibraryView(false),
		});

		this.addCommand({
			id: "open-library-sidebar",
			name: "打开阅读库(侧边栏)",
			icon: "library",
			callback: () => this.activateLibraryView(true),
		});

		this.addCommand({
			id: "add-to-library",
			name: "添加文章到阅读库",
			icon: "plus",
			callback: () => this.pickNotesToLibrary(),
		});

		this.addCommand({
			id: "add-current-to-library",
			name: "把当前笔记加入阅读库",
			icon: "plus",
			callback: async () => {
				const file = this.app.workspace.getActiveFile();
				if (!(file instanceof TFile) || file.extension !== "md") {
					new Notice("ReadLens:请先打开一篇 Markdown 笔记");
					return;
				}
				const added = await this.addNoteToLibrary(file);
				new Notice(added ? `已加入阅读库:${file.basename}` : "已在阅读库中");
			},
		});

		this.addCommand({
			id: "analyze-article",
			name: "分析整篇文章(双栏精读)",
			icon: "book-open",
			callback: () => this.openArticleView(true),
		});

		this.addCommand({
			id: "open-article-view",
			name: "打开精读视图(不分析)",
			icon: "book-open",
			callback: () => this.openArticleView(false),
		});

		this.addCommand({
			id: "set-vocab-level",
			name: "设置词汇水平",
			icon: "gauge",
			callback: () => {
				this.openVocabLevelModal();
			},
		});

		this.addCommand({
			id: "open-vocab-book",
			name: "打开生词本",
			icon: "bookmark",
			callback: () => {
				void this.activateVocabView();
			},
		});

		this.addCommand({
			id: "anki-test",
			name: "测试 Anki 连接",
			icon: "plug",
			callback: () => {
				void this.testAnki()
					.then((v) => new Notice(`ReadLens:Anki 连接正常(AnkiConnect v${v})`))
					.catch((e: unknown) => new Notice(`ReadLens:${(e as Error).message || e}`));
			},
		});

		this.addCommand({
			id: "anki-sync",
			name: "同步生词本到 Anki",
			icon: "send",
			callback: () => {
				void this.syncVocabToAnki().catch((e: unknown) => new Notice(`ReadLens:${(e as Error).message || e}`));
			},
		});

		this.addCommand({
			id: "open-vocab-canvas",
			name: "打开生词本 Canvas",
			icon: "layout-dashboard",
			callback: async () => {
				await this.openVocabCanvas();
			},
		});

		// 编辑器右键菜单:选中英文后右键可「分析选中内容」
		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu: Menu, editor) => {
				const sel = editor.getSelection();
				if (!sel.trim() || !/[A-Za-z]/.test(sel)) return;
				menu.addItem((item) =>
					item
						.setTitle("ReadLens：分析选中内容")
						.setIcon("book-open")
						.onClick(() => this.openCardFromEditor(sel))
				);
				menu.addItem((item) =>
					item
						.setTitle("ReadLens：发送到侧边栏")
						.setIcon("sidebar-right")
						.onClick(() => this.analyzeIntoViewFromEditor(sel))
				);
			})
		);

		// 侧栏入口:ribbon 图标(左侧竖排按钮)
		this.addRibbonIcon("library", "ReadLens 阅读库", () => {
			void this.activateLibraryView(true);
		});
		this.addRibbonIcon("bookmark", "ReadLens 生词本", () => {
			void this.activateVocabView();
		});

		// 文件列表右键:加入阅读库
		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file) => {
				if (!(file instanceof TFile) || file.extension !== "md") return;
				menu.addItem((item) =>
					item
						.setTitle("加入 ReadLens 阅读库")
						.setIcon("library")
						.onClick(async () => {
							const added = await this.addNoteToLibrary(file);
							new Notice(added ? `已加入阅读库:${file.basename}` : "已在阅读库中");
							const view = await this.activateLibraryView();
							await view?.refresh();
						})
				);
			})
		);

		this.addSettingTab(new ReadLensSettingTab(this.app, this));

		// 等 Obsidian 布局就绪后再碰词典,不拖慢启动:
		// 1) 首次启动词典不存在则自动下载(可在设置里关掉);2) 建核心索引(只在首次 / 词典变更后建一次)
		this.app.workspace.onLayoutReady(() => {
			void (async () => {
				await this.migrateMasteredCanvas().catch(() => undefined);
				if (this.settings.autoDownloadDict) await this.downloadDictionary(false);
				await this.ensureCoreIndex();
			})();
		});
	}

	onunload() {
		this.icon?.destroy();
		this.popover?.close();
		this.pronouncer?.dispose();
		if (this.settleTimer) window.clearTimeout(this.settleTimer);
	}

	// ------------------------------------------------------------------ 选区

	private onSelectionChange(): void {
		if (!this.settings.selectionIcon) {
			this.icon.hide();
			return;
		}
		if (this.settleTimer) window.clearTimeout(this.settleTimer);
		this.settleTimer = window.setTimeout(() => {
			const info = this.readSelectionWithSource();
			if (!info) {
				this.lastSelection = null;
				if (!this.popover.isOpen) this.icon.hide();
				return;
			}
			this.lastSelection = info;
			this.icon.show(info.rect);
		}, SELECTION_SETTLE_MS);
	}

	/**
	 * 在某个窗口上监听选区变化 / 点击 / 滚动。
	 * registerDomEvent 会在插件卸载时自动解绑;窗口关闭时 DOM 随之销毁,监听也一起没了。
	 */
	private registerSelectionListeners(win: Window): void {
		const doc = win.document;
		// 选区变化:去抖后决定显示/隐藏小图标
		this.registerDomEvent(doc, "selectionchange", () => {
			this.onSelectionChange();
		});
		// 点击别处 / 滚动时收起小图标
		this.registerDomEvent(doc, "mousedown", (ev) => {
			const t = ev.target as Node;
			if (this.icon.visible && !this.iconElContains(t)) {
				// 点击浮卡外部由 Popover 自己处理;这里只管小图标
				if (!this.popover.isOpen) this.icon.hide();
			}
		});
		this.registerDomEvent(win, "scroll", () => this.icon.hide(), true);
	}

	private iconElContains(node: Node): boolean {
		const el = activeDocument.querySelector(".read-lens-trigger");
		return !!el && el.contains(node);
	}

	// ------------------------------------------------------------------ 浮卡

	private openFromLastSelection(): void {
		const info = this.lastSelection;
		if (!info) return;
		this.icon.hide();
		this.openAndAnalyze(info);
	}

	private openCardFromEditor(sel: string): void {
		// 命令/右键入口:改为打开侧边栏分析(只保留侧边栏形态)
		void this.analyzeIntoViewFromEditor(sel);
	}

	// ------------------------------------------------------------------ 侧边栏

	/** 读取选区并附上来源笔记(用于生词本关联)。 */
	private readSelectionWithSource(): SelectionInfo | null {
		const info = readSelection(CONTEXT_SENTENCES_BEFORE, CONTEXT_SENTENCES_AFTER);
		if (info) info.sourceFile = this.app.workspace.getActiveFile()?.basename;
		return info;
	}

	/**
	 * 取出 leaf 上的真实视图。
	 * Obsidian 1.7+ 启动时恢复的标签页是「延迟加载」的,leaf.view 只是占位的 DeferredView
	 * (没有 refresh 等方法,直接调用会抛 TypeError)。先 loadIfDeferred() 再按类型校验;
	 * 旧版本没有该方法,特性检测即可(minAppVersion 仍是 1.4.0)。
	 * 同时把已存在的 leaf 切到前台(revealLeaf 同样做特性检测)。
	 */
	private async resolveLeafView<T extends ItemView>(
		leaf: WorkspaceLeaf | null,
		ctor: new (...args: never[]) => T
	): Promise<T | null> {
		if (!leaf) return null;
		const deferred = leaf as WorkspaceLeaf & { loadIfDeferred?: () => Promise<void> };
		if (typeof deferred.loadIfDeferred === "function") await deferred.loadIfDeferred();
		const ws = this.app.workspace as { revealLeaf?: (l: WorkspaceLeaf) => Promise<void> | void };
		if (typeof ws.revealLeaf === "function") await ws.revealLeaf(leaf);
		return leaf.view instanceof ctor ? leaf.view : null;
	}

	/** 打开(或聚焦)侧边栏视图。 */
	async activateView(): Promise<ReadLensView | null> {
		const { workspace } = this.app;
		const existing = workspace.getLeavesOfType(VIEW_TYPE_READLENS);
		let leaf: WorkspaceLeaf | null;
		if (existing.length > 0) {
			leaf = existing[0];
		} else {
			leaf = workspace.getRightLeaf(false);
			if (!leaf) return null;
			await leaf.setViewState({ type: VIEW_TYPE_READLENS, active: true });
		}
		return this.resolveLeafView(leaf, ReadLensView);
	}

	/** 从当前选区分析到侧边栏。 */
	async analyzeSelectionIntoView(): Promise<void> {
		const info = await this.getActiveSelection();
		if (!info) {
			new Notice("ReadLens:先在笔记里选中一段英文");
			return;
		}
		this.lastSelection = info;
		const view = await this.activateView();
		await view?.show(info);
	}

	/** 从编辑器选区分析到侧边栏(命令/右键用)。 */
	private async analyzeIntoViewFromEditor(sel: string): Promise<void> {
		const info =
			this.readSelectionWithSource() ?? this.withSource(this.fallbackSelection(sel));
		this.lastSelection = info;
		const view = await this.activateView();
		await view?.show(info);
	}

	/** 给选区补上来源笔记。 */
	private withSource(info: SelectionInfo): SelectionInfo {
		if (!info.sourceFile) info.sourceFile = this.app.workspace.getActiveFile()?.basename;
		return info;
	}

	/** 取当前窗口的选区(供视图调用)。 */
	async getActiveSelection(): Promise<SelectionInfo | null> {
		return this.readSelectionWithSource();
	}

	/** 对外:分析一个选区,返回可渲染的内容(视图调用)。 */
	async analyzeToContent(info: SelectionInfo): Promise<PopoverContent> {
		if (info.singleWord) {
			const entry = await this.dict.lookup(info.text.trim());
			const vocab: VocabItem[] = entry
				? [{ word: entry.word, phonetic: entry.phonetic, pos: entry.pos, meaning: entry.translation, level: entry.level, tag: entry.tag }]
				: [{ word: info.text.trim().toLowerCase() }];
			return { sentence: info.text.trim(), llmAvailable: this.llm.available, vocab };
		}
		return this.analyze(info);
	}

	/** 对外:把单个词加入生词本。 */
	async addVocabItem(item: VocabItem): Promise<void> {
		await this.addWordsToCanvas([this.itemToCard(item)]);
	}

	/** 对外:批量加入生词本。 */
	async addVocabItems(items: VocabItem[]): Promise<void> {
		await this.addWordsToCanvas(items.map((i) => this.itemToCard(i)));
	}

	// ------------------------------------------------------------------ 整篇文章

	/** 读取笔记原文。 */
	async readNote(file: TFile): Promise<string> {
		return this.app.vault.read(file);
	}

	/** 归一化后的词数(用于上限判断)。 */
	countWords(md: string): number {
		return countArticleWords(md);
	}

	/** 全文内容哈希(侧车失效判断用)。 */
	hashMarkdown(md: string): string {
		return hashText(md);
	}

	/** 读取某篇笔记的侧车分析结果;不存在或损坏返回 null。 */
	async loadArticleStore(sourcePath: string): Promise<ArticleStore | null> {
		const adapter = this.app.vault.adapter;
		const path = storePath(sourcePath);
		try {
			if (!(await adapter.exists(path))) return null;
			return parseStore(await adapter.read(path));
		} catch {
			return null;
		}
	}

	/** 写入侧车分析结果(自动建 .readlens 目录)。 */
	async saveArticleStore(store: ArticleStore): Promise<void> {
		const adapter = this.app.vault.adapter;
		const path = storePath(store.source);
		const dir = path.slice(0, path.lastIndexOf("/"));
		try {
			if (dir && !(await adapter.exists(dir))) {
				await this.app.vault.createFolder(dir).catch(() => undefined);
			}
			await adapter.write(path, serializeStore(store));
		} catch (e) {
			new Notice(`ReadLens:保存分析结果失败:${(e as Error).message || e}`);
		}
	}

	/** 删除某篇笔记的侧车(用于「重新分析」时清缓存)。 */
	async clearArticleStore(sourcePath: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		const path = storePath(sourcePath);
		try {
			if (await adapter.exists(path)) await adapter.remove(path);
		} catch {
			// 删不掉就算了
		}
	}

	// ------------------------------------------------------------------ 离线词典

	/** 插件目录(相对 vault 根)。词典与发音缓存都放在这里。 */
	private pluginDir(): string {
		return this.manifest.dir ?? `${this.app.vault.configDir}/plugins/read-lens`;
	}

	/** 词典安装位置(插件目录下的 dict/)。 */
	private dictHost(): DictHost {
		return { adapter: this.app.vault.adapter, pluginDir: this.pluginDir() };
	}

	/**
	 * 下载离线词典。
	 * @param force true=强制重新下载(修复);false=已安装则跳过
	 */
	async downloadDictionary(force = false): Promise<void> {
		const host = this.dictHost();
		if (!force && (await isDictInstalled(host))) return;

		notify(
			force ? "正在重新下载离线词典(约 17MB)…" : "首次使用:正在下载离线词典(约 17MB)…",
			8000
		);
		const r = force
			? await redownloadDict(host, (m) => notify(m, 3000))
			: await ensureDict(host, (m) => notify(m, 3000));

		if (r.ok) {
			if (!r.alreadyInstalled) {
				this.dict.resetCore();
				this.freqList = null;
				this.examRanks = null;
				void this.ensureCoreIndex();
			}
			notify(
				r.alreadyInstalled
					? "离线词典已就绪"
					: `离线词典已安装:${r.files} 个分片 / ${r.words ?? "?"} 词条`,
				5000
			);
		} else {
			notify(
				`离线词典下载失败:${r.error ?? "未知错误"}(不影响使用,重点词暂无音标释义;可稍后在设置里重试)`,
				8000
			);
		}
	}

	// ------------------------------------------------------------------ 发音

	/** 朗读一个词(单词卡片上的喇叭按钮调用)。 */
	speakWord(word: string): Promise<void> {
		return this.pronouncer.speak(word);
	}

	/** 清空发音音频缓存(设置页按钮)。 */
	async clearPronunciationCache(): Promise<boolean> {
		return this.pronouncer.clearCache();
	}

	// ------------------------------------------------------------------ 阅读库

	// ------------------------------------------------------------------ 已掌握词汇
	//
	// 已掌握 = 生词本里阶段为 mastered 的词(以前是单独的「已掌握词汇」Canvas,已合并)。

	/** 已掌握的词(小写):精读不出卡片、不做弱高亮。 */
	async loadMastered(): Promise<Set<string>> {
		const r = await this.loadVocabEntries();
		return masteredWords(r.entries);
	}

	/**
	 * 把一个词标为已掌握:生词本里有就改阶段,没有就带词典释义新建一张已掌握卡片。
	 */
	async addMasteredWord(word: string): Promise<void> {
		const w = word.trim().toLowerCase();
		if (!w) return;
		const entries = (await this.loadVocabEntries()).entries;
		if (entries.some((e) => e.word.toLowerCase() === w)) {
			await this.setVocabStage([w], "mastered");
			return;
		}
		const entry = await this.lookupWord(w);
		await this.addWordsToCanvas(
			// 释义(translation)本身已带词性前缀;tag 是考试标签,不能写进词性位
			[{ word: w, phonetic: entry?.phonetic, meaning: entry?.translation }],
			"mastered"
		);
	}

	/**
	 * 一次性迁移:把旧版「已掌握词汇」Canvas 合并进生词本(阶段 mastered),成功后删除旧文件。
	 * 旧文件不存在或已迁移过就什么都不做。
	 */
	private async migrateMasteredCanvas(): Promise<void> {
		const legacy = (this.settings as unknown as { masteredPath?: string }).masteredPath;
		const oldPath = normalizePath(legacy || LEGACY_MASTERED_PATH);
		const adapter = this.app.vault.adapter;
		if (oldPath === this.vocabCanvasPath() || !(await adapter.exists(oldPath))) {
			await this.forgetLegacyMasteredPath();
			return;
		}
		const raw = await adapter.read(oldPath);
		const masteredDoc = parseCanvas(raw);
		// 文件有内容却一张卡都解析不出来:多半是损坏或被手改过,不合并也不删,留给用户处理
		if (masteredDoc.nodes.length === 0 && raw.trim() && !/"nodes"\s*:\s*\[\s*\]/.test(raw)) return;
		const path = this.vocabCanvasPath();
		const file = this.app.vault.getAbstractFileByPath(path);
		let added = 0;
		let updated = 0;
		if (file instanceof TFile) {
			await this.app.vault.process(file, (raw) => {
				const r = mergeMasteredIntoBook(parseCanvas(raw), masteredDoc);
				added = r.added;
				updated = r.updated;
				return JSON.stringify(r.doc, null, 2);
			});
		} else {
			const r = mergeMasteredIntoBook({ nodes: [], edges: [] }, masteredDoc);
			added = r.added;
			await this.writeNewCanvas(path, r.doc);
		}
		// 合并写盘成功后才删旧文件(用 Obsidian 的回收站,和用户手动删除一致)
		const oldFile = this.app.vault.getAbstractFileByPath(oldPath);
		if (oldFile instanceof TFile) {
			// trashFile 需要 1.6.6(按用户的「删除文件」偏好处理);更老的版本用系统回收站
			if (requireApiVersion("1.6.6")) await this.app.fileManager.trashFile(oldFile);
			else await this.app.vault.trash(oldFile, true);
		}
		await this.forgetLegacyMasteredPath();
		if (added + updated > 0) {
			new Notice(`ReadLens:已把「已掌握词汇」合并进生词本(${added + updated} 个词,状态为已掌握)`, 8000);
		}
	}

	private async forgetLegacyMasteredPath(): Promise<void> {
		const s = this.settings as unknown as Record<string, unknown>;
		if ("masteredPath" in s) {
			delete s.masteredPath;
			await this.saveSettings();
		}
	}

	/** 新建一个 Canvas 文件(自动建目录)。 */
	private async writeNewCanvas(path: string, doc: CanvasDoc): Promise<void> {
		const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		if (dir && !(await this.app.vault.adapter.exists(dir))) {
			await this.app.vault.createFolder(dir).catch(() => undefined);
		}
		await this.app.vault.adapter.write(path, JSON.stringify(doc, null, 2));
	}

	/** 读取阅读库清单;不存在或损坏返回空清单。 */
	async loadLibrary(): Promise<LibraryIndex> {
		const adapter = this.app.vault.adapter;
		try {
			if (!(await adapter.exists(LIBRARY_PATH))) return emptyLibrary();
			return parseLibrary(await adapter.read(LIBRARY_PATH));
		} catch {
			return emptyLibrary();
		}
	}

	/** 写入阅读库清单(自动建 .readlens 目录)。 */
	async saveLibrary(lib: LibraryIndex): Promise<void> {
		const adapter = this.app.vault.adapter;
		const dir = LIBRARY_PATH.slice(0, LIBRARY_PATH.lastIndexOf("/"));
		try {
			if (dir && !(await adapter.exists(dir))) {
				await this.app.vault.createFolder(dir).catch(() => undefined);
			}
			await adapter.write(LIBRARY_PATH, serializeLibrary(lib));
		} catch (e) {
			new Notice(`ReadLens:保存阅读库失败:${(e as Error).message || e}`);
		}
	}

	/** 把一篇笔记加入阅读库(已存在则跳过)。返回是否真的加入。 */
	async addNoteToLibrary(file: TFile): Promise<boolean> {
		const lib = await this.loadLibrary();
		if (lib.items.some((it) => it.path === file.path)) return false;

		const md = await this.app.vault.read(file);
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
		const meta = extractMeta(md, { path: file.path, frontmatter: fm });
		const cover = pickCover(md, { frontmatter: fm });

		const item: Omit<LibraryItem, "addedAt"> = {
			path: file.path,
			title: meta.title,
			author: meta.author,
			source: meta.source,
			words: meta.words,
		};
		if (cover.source !== "none" && cover.url) item.cover = cover.url;

		const r = addItem(lib, item);
		if (r.added) await this.saveLibrary(r.lib);
		return r.added;
	}

	/** 从阅读库移出(只改清单,不删笔记与侧车)。 */
	async removeNoteFromLibrary(path: string): Promise<void> {
		const lib = await this.loadLibrary();
		await this.saveLibrary(removeItem(lib, path));
	}

	/** 更新某个条目的字段(如手动封面)。 */
	async updateLibraryItem(
		path: string,
		patch: Partial<Omit<LibraryItem, "path">>
	): Promise<void> {
		const lib = await this.loadLibrary();
		await this.saveLibrary(updateItem(lib, path, patch));
	}

	/** 弹出笔记选择器,把选中的笔记加入阅读库。 */
	async pickNotesToLibrary(): Promise<void> {
		const lib = await this.loadLibrary();
		const inLib = new Set(lib.items.map((it) => it.path));
		// 按笔记创建时间倒序:最近新建的笔记排在最前(原来是按路径字母序)
		const candidates = sortByCreated(
			this.app.vault.getMarkdownFiles().filter((f) => !inLib.has(f.path))
		);
		if (candidates.length === 0) {
			new Notice("ReadLens:所有笔记都已在阅读库里了");
			return;
		}
		new NotePickerModal(this, candidates).open();
	}

	/** 打开(或聚焦)阅读库视图。sidebar=true 时放右侧边栏。 */
	async activateLibraryView(sidebar = false): Promise<LibraryView | null> {
		const { workspace } = this.app;
		const existing = workspace.getLeavesOfType(VIEW_TYPE_LIBRARY);
		let leaf: WorkspaceLeaf | null;
		if (existing.length > 0) {
			leaf = existing[0];
		} else {
			leaf = sidebar ? workspace.getRightLeaf(false) : workspace.getLeaf("tab");
			if (!leaf) return null;
			await leaf.setViewState({ type: VIEW_TYPE_LIBRARY, active: true });
		}
		const view = await this.resolveLeafView(leaf, LibraryView);
		await view?.refresh();
		return view;
	}

	/** 打开(或聚焦)整篇精读视图。 */
	async activateArticleView(): Promise<ArticleView | null> {
		const { workspace } = this.app;
		const existing = workspace.getLeavesOfType(VIEW_TYPE_ARTICLE);
		let leaf: WorkspaceLeaf | null;
		if (existing.length > 0) {
			leaf = existing[0];
		} else {
			leaf = workspace.getLeaf("tab");
			await leaf.setViewState({ type: VIEW_TYPE_ARTICLE, active: true });
		}
		return this.resolveLeafView(leaf, ArticleView);
	}

	/** 打开当前笔记的精读视图;analyze=true 时立刻开始分析。 */
	async openArticleView(analyze: boolean): Promise<void> {
		const file = this.app.workspace.getActiveFile();
		if (!(file instanceof TFile) || file.extension !== "md") {
			new Notice("ReadLens:请先打开一篇 Markdown 笔记");
			return;
		}
		const view = await this.activateArticleView();
		if (!view) return;
		await view.openArticle(file);
		if (analyze) await view.runAnalysis();
	}

	/** 规划分块(视图层用它显示进度总数)。 */
	planChunks(md: string): Chunk[] {
		return chunkMarkdown(md, ARTICLE_CHUNK_WORDS);
	}

	/**
	 * 对外:分析已规划好的分块(并发 LLM + 本地词典补充)。
	 * 每块完成立刻回调,视图层可流式渲染。
	 *
	 * 挑重点词时会带上「词汇水平」约束:system prompt 里告诉模型用户已掌握哪些常见词,
	 * user prompt 里附上本块超出用户水平的候选生词(本地词典算,不花 token)。
	 */
	async analyzeArticle(
		chunks: Chunk[],
		cb: {
			onChunkStart?: (i: number, total: number) => void;
			onChunkDone?: (i: number, r: ChunkResult) => void;
			onChunkError?: (i: number, msg: string) => void;
		},
		signal?: AbortSignal,
		vocabOnly = false
	): Promise<ChunkResult[]> {
		const level = this.settings.vocabLevel ?? 4000;
		return analyzeChunks(
			chunks,
			{
				chat: (system, user, opts) => this.llm.chat(system, user, opts),
				model: this.settings.llmModel,
				concurrency: this.settings.articleConcurrency ?? 2,
				maxTokens: vocabOnly ? 1200 : 2500,
				vocabLevel: level,
				vocabOnly,
				candidatesFor: async (c) => {
					const items = await collectWeakVocab(c.text, this.coreDict, {
						minLevel: FALLBACK_MIN_LEVEL,
						minRank: level,
						limit: 40,
					});
					return items.map((i) => i.word);
				},
			},
			{
				onChunkStart: cb.onChunkStart,
				onChunkDone: (i, r) => {
					void this.enrichVocab(r).then(() => cb.onChunkDone?.(i, r));
				},
				onChunkError: cb.onChunkError,
			},
			signal
		);
	}

	/**
	 * 对外:收集全文里值得弱高亮的词(本地词典 + 难度过滤,不调 LLM)。
	 */
	async collectWeakWords(plainText: string) {
		return collectWeakVocab(plainText, this.coreDict, {
			minLevel: FALLBACK_MIN_LEVEL,
			minRank: this.settings.vocabLevel ?? 4000,
			limit: 800,
		});
	}

	/** 只查核心索引的词典视图:批量判断难度 / 词频名次时用,不加载大分片。 */
	private get coreDict(): { lookupMany(words: string[]): Promise<DictEntry[]> } {
		return { lookupMany: (words) => this.dict.lookupMany(words, { coreOnly: true }) };
	}

	/**
	 * 对外:查一个词的词典条目。
	 * @param rankOnly 只关心词频名次 / 难度(生词本排名、词汇水平面板):只查核心索引,更快
	 */
	async lookupWord(word: string, rankOnly = false): Promise<DictEntry | null> {
		try {
			return await this.dict.lookup(word.trim(), { coreOnly: rankOnly });
		} catch {
			return null;
		}
	}

	// ------------------------------------------------------------------ 词典核心索引
	//
	// 词典 77 万词条分在 27 个 1~5MB 的分片里;在 Obsidian 里读一片 + JSON.parse 要 0.2~0.5 秒,
	// 一篇文章的弱高亮要碰到几乎所有分片,启动时(精读视图 + 生词本一起恢复)要等 7 秒以上。
	// 但真正影响难度判断的只有「有词频或有考试标签」的约 4.8 万词(3.3MB)。
	// 这里把它们抽成一个核心索引 dict/_core.json,只在首次 / 词典变更后建一次;
	// 之后批量查难度只读这一个文件,分片只在需要完整释义时按需加载。

	private corePath = "dict/_core.json";
	private coreBuilding: Promise<void> | null = null;

	private async dictCount(): Promise<number> {
		const meta = await this.readJson<{ count?: number }>("dict/_meta.json");
		return typeof meta?.count === "number" ? meta.count : -1;
	}

	/** 读核心索引;不存在或与当前词典不匹配时返回 null(查词退回分片)。 */
	private async loadCoreIndex(): Promise<ShardData | null> {
		const core = await this.readJson<{ version?: number; dictCount?: number; entries?: ShardData }>(this.corePath);
		if (!core || core.version !== 1 || !core.entries) return null;
		if (core.dictCount !== (await this.dictCount())) return null;
		return core.entries;
	}

	/** 核心索引不存在 / 过期时,逐片扫描重建(后台进行,不阻塞查词)。 */
	ensureCoreIndex(): Promise<void> {
		if (!this.coreBuilding) {
			this.coreBuilding = this.buildCoreIndex().finally(() => {
				this.coreBuilding = null;
			});
		}
		return this.coreBuilding;
	}

	private async buildCoreIndex(): Promise<void> {
		const count = await this.dictCount();
		if (count < 0) return; // 词典还没装
		if (await this.loadCoreIndex()) return;
		const entries: ShardData = {};
		for (const key of [..."abcdefghijklmnopqrstuvwxyz".split(""), "_other"]) {
			const shard = await this.readJson<ShardData>(`dict/${key}.json`);
			if (shard) addCoreRows(entries, shard);
			// 让出主线程,避免长时间卡住界面
			await new Promise((r) => window.setTimeout(r, 0));
		}
		const base = this.pluginDir();
		try {
			await this.app.vault.adapter.write(
				`${base}/${this.corePath}`,
				JSON.stringify({ version: 1, dictCount: count, entries })
			);
		} catch {
			return; // 写不了就继续用分片
		}
		this.dict.resetCore();
	}

	/**
	 * 对外:分析文章里选中的一句话(精读视图「手动添加句子分析」用)。
	 * 只调 LLM,不查词典;失败抛 LLMError,由视图层提示。
	 */
	async analyzeSentenceForCard(
		sentence: string,
		ctx?: SentenceContext
	): Promise<SentenceAnalysis> {
		if (!this.llm.available) {
			throw new LLMError("未配置 LLM(请在设置里填写接口地址与模型)");
		}
		const raw = await this.llm.chat(
			buildSentenceSystemPrompt(),
			buildSentenceUserPrompt(sentence, ctx),
			{ maxTokens: 900 }
		);
		const parsed = parseSentenceAnalysis(raw);
		if (!parsed || !parsed.explain.trim()) {
			throw new LLMError("模型没有返回可用的讲解");
		}
		return parsed;
	}

	/**
	 * 对外:生成全文摘要(精读视图右栏顶部的摘要卡片用)。
	 * 只调 LLM;超长文章只送前 SUMMARY_MAX_WORDS 词。失败抛 LLMError。
	 */
	async summarizeArticle(markdown: string, signal?: AbortSignal): Promise<ArticleSummaryContent> {
		if (!this.llm.available) {
			throw new LLMError("未配置 LLM(请在设置里填写接口地址与模型)");
		}
		const raw = await this.llm.chat(
			buildSummarySystemPrompt(),
			buildSummaryUserPrompt(normalizeToParagraphs(markdown)),
			{ maxTokens: 800, signal }
		);
		const parsed = parseSummary(raw);
		if (!parsed) throw new LLMError("模型没有返回可用的摘要");
		return parsed;
	}

	/**
	 * 读取生词本里已有的词(小写)。
	 * 卡片上的「已添加」状态以生词本为准 —— 否则重开文章后状态会丢。
	 */
	async getCanvasWords(): Promise<Set<string>> {
		return bookWords((await this.loadVocabEntries()).entries);
	}

	/** 按名字或路径找笔记。 */
	findNote(source: string): TFile | null {
		const vault = this.app.vault;
		const s = source.trim();
		if (!s) return null;
		const direct = vault.getAbstractFileByPath(s) ?? vault.getAbstractFileByPath(`${s}.md`);
		if (direct instanceof TFile) return direct;
		const byLink = this.app.metadataCache.getFirstLinkpathDest(s.replace(/\.md$/i, ""), "");
		if (byLink) return byLink;
		return vault.getMarkdownFiles().find((f) => f.basename === s.replace(/\.md$/i, "")) ?? null;
	}

	/** 打开一篇文章的精读视图,并(如果给了原句)定位到它。 */
	async openArticleAt(source: string, sentence?: string): Promise<void> {
		const file = this.findNote(source);
		if (!file) {
			new Notice(`ReadLens:找不到笔记「${source}」`);
			return;
		}
		const view = await this.activateArticleView();
		if (!view) return;
		if (view.currentPath !== file.path) await view.openArticle(file);
		// 精读视图可能在后台标签页:切到前台再定位,否则滚动和高亮用户看不到
		this.app.workspace.setActiveLeaf(view.leaf, { focus: true });
		if (sentence && !view.locateText(sentence)) {
			new Notice("ReadLens:在原文里没找到这句话(可能已被改写)");
		}
	}

	/** 把现有生词本整理成「按文章分组 + 连到文章节点 + 按阶段上色」。 */
	async organizeVocabCanvas(): Promise<void> {
		const vaultName = this.app.vault.getName();

		// 没有来源的词(如从旧「已掌握词汇」合并来的):到阅读库的文章里找它出现最多的那篇
		const { entries } = await this.loadVocabEntries();
		const orphans = entries.filter((e) => !e.source && !e.sourcePath);
		const found = new Map<string, { path: string; sentence: string }>();
		if (orphans.length > 0) {
			const lib = await this.loadLibrary();
			const articles: { path: string; sentences: string[] }[] = [];
			for (const it of lib.items) {
				const f = this.app.vault.getAbstractFileByPath(it.path);
				if (!(f instanceof TFile)) continue;
				try {
					articles.push({ path: f.path, sentences: sentencesFromMarkdown(await this.app.vault.read(f)) });
				} catch {
					/* 读不到的文章跳过 */
				}
			}
			for (const e of orphans) {
				const hit = pickSourceForWord(articles, e.word);
				if (hit) found.set(e.word.toLowerCase(), hit);
			}
		}

		const r = await this.mutateVocabCanvas((input) => {
			let doc = input;
			if (found.size > 0) {
				for (const e of entriesFromDoc(doc)) {
					const hit = found.get(e.word.toLowerCase());
					if (!hit || e.source || e.sourcePath) continue;
					const card = {
						...e,
						source: hit.path.split("/").pop()?.replace(/\.md$/i, ""),
						sourcePath: hit.path,
						vault: vaultName,
						sentence: e.sentence ?? hit.sentence,
					};
					doc = setCardText(doc, e.word, cardTextWithMeta(card, e.meta)).doc;
				}
			}
			const out = organizeByArticle(doc, (source, sourcePath) => {
				const f = this.findNote(sourcePath ?? source);
				return f ? { path: f.path, vault: vaultName } : null;
			});
			return { doc: out.doc, result: { moved: out.moved, recolored: out.recolored, linked: found.size } };
		});
		if (r === null) new Notice("ReadLens:生词本还不存在");
		else if (r.moved === 0 && r.recolored === 0) {
			new Notice("ReadLens:没有可整理的词(卡片上没有来源,或来源笔记找不到)");
		} else {
			new Notice(
				`ReadLens:已整理:${r.moved} 个词按文章分组并连线(其中 ${r.linked} 个原本没有来源,已从阅读库文章里找到),${r.recolored} 个词按阶段补色`
			);
		}
	}

	/** 对外:把文章里的一个词加入 Canvas 生词本(带来源文章与原句)。 */
	async addArticleWordToCanvas(
		v: { word: string; phonetic?: string; meaning?: string; tag?: string; reason?: string },
		sourcePath: string,
		sentence?: string
	): Promise<void> {
		const n = await this.addWordsToCanvas([
			{
				word: v.word,
				phonetic: v.phonetic,
				meaning: v.meaning ?? v.reason,
				sentence: sentence?.trim() || undefined,
				source: sourcePath.split("/").pop()?.replace(/\.md$/i, ""),
				sourcePath,
				vault: this.app.vault.getName(),
			},
		]);
		new Notice(n > 0 ? `已加入生词本:${v.word}` : `生词本里已有:${v.word}`);
	}

	/** 用本地词典给重点词补音标/释义/标签/难度。 */
	private async enrichVocab(r: ChunkResult): Promise<void> {
		if (!r.vocab || r.vocab.length === 0) return;
		try {
			const entries = await this.dict.lookupMany(r.vocab.map((v) => v.word));
			const byWord = new Map(entries.map((e) => [e.word.toLowerCase(), e]));
			for (const v of r.vocab) {
				const e = byWord.get(v.word.toLowerCase());
				if (!e) continue;
				v.phonetic = e.phonetic;
				v.meaning = e.translation;
				v.tag = e.tag;
				v.level = e.level;
			}
		} catch {
			// 词典补充失败不影响主流程
		}
	}

	/** 打开浮卡并异步跑分析,结果回来就回填。force=true 时忽略缓存(重新分析)。 */
	private openAndAnalyze(info: SelectionInfo, force = false): void {
		// 单个词:只查本地词典,不调 LLM(省钱、即时)
		if (info.singleWord) {
			void this.openWordOnly(info);
			return;
		}

		const initial: PopoverContent = {
			sentence: info.sentence,
			llmAvailable: this.llm.available,
		};
		this.popover.open(info, initial);

		const cacheKey = [
			info.sentence,
			info.contextBefore,
			info.contextAfter,
			this.settings.llmModel,
		].join("\u0001");
		if (!force) {
			const cached = this.cache.get(cacheKey);
			if (cached) {
				this.popover.update(info, cached);
				return;
			}
		}

		const myGen = ++this.gen;
		this.analyze(info)
			.then((content) => {
				if (myGen !== this.gen) return; // 已被新的分析取代
				this.cache.set(cacheKey, content);
				this.popover.update(info, content);
			})
			.catch((e: unknown) => {
				if (myGen !== this.gen) return;
				const msg = e instanceof LLMError ? e.message : (e instanceof Error ? e.message : String(e));
				this.popover.update(info, {
					sentence: info.sentence,
					llmAvailable: true,
					context: `分析失败:${msg}`,
				});
			});
	}

	/** 本地挑重点词并查词典 -> 词汇条目(不依赖 LLM,总能出)。按「词汇水平」过滤,无词频名次的词退回 FALLBACK_MIN_LEVEL。 */
	private async buildVocab(words: string[]): Promise<VocabItem[]> {
		const entries: DictEntry[] = await this.dict.lookupMany(words);
		const minLevel = FALLBACK_MIN_LEVEL;
		const vocabLevel = this.settings.vocabLevel ?? 4000;
		const seen = new Set<string>();
		const items: VocabItem[] = [];
		for (const e of entries) {
			if (seen.has(e.word)) continue;
			// 有词频名次:名次 ≤ 词汇水平 = 已知;没有名次:按难度兜底
			if (e.freq && e.freq > 0) {
				if (e.freq <= vocabLevel) continue;
			} else if (e.level < minLevel) {
				continue;
			}
			seen.add(e.word);
			items.push({
				word: e.word,
				phonetic: e.phonetic,
				pos: e.pos,
				meaning: e.translation,
				level: e.level,
				tag: e.tag,
			});
		}
		// 词典里查不到释义(或低于难度)的词不列入浮卡——避免出现一堆只有词形没有释义的裸词
		return items;
	}

	/** 单个词:只查本地词典,展示音标/词性/释义,可加生词本。 */
	private async openWordOnly(info: SelectionInfo): Promise<void> {
		const word = info.text.trim();
		this.popover.open(info, {
			sentence: word,
			llmAvailable: this.llm.available,
			vocab: [],
		});
		const entry = await this.dict.lookup(word);
		const vocab: VocabItem[] = entry
			? [{ word: entry.word, phonetic: entry.phonetic, pos: entry.pos, meaning: entry.translation }]
			: [{ word: word.toLowerCase() }];
		this.popover.update(info, {
			sentence: word,
			llmAvailable: this.llm.available,
			context: entry ? undefined : "本地词典未收录该词。",
			vocab,
		});
	}

	/** LLM 难句分析;词汇走本地词典,LLM 的 keyTerms 作为优先候选合并。 */
	private async analyze(info: SelectionInfo): Promise<PopoverContent> {
		const localWords = pickKeyWords(info.sentence, 12);
		const useContext = this.settings.useContext;

		if (!this.llm.available) {
			return {
				sentence: info.sentence,
				llmAvailable: false,
				vocab: await this.buildVocab(localWords),
			};
		}

		const raw = await this.llm.chat(
			buildSystemPrompt(useContext),
			buildUserPrompt({
				sentence: info.sentence,
				// 不结合语境时不必送上下文,省 token、更快
				contextBefore: useContext ? info.contextBefore : "",
				contextAfter: useContext ? info.contextAfter : "",
			}),
			{ maxTokens: 1200 }
		);
		const parsed = parseAnalysis(raw);
		const merged = mergeTerms(parsed.keyTerms, localWords);
		return {
			sentence: info.sentence,
			llmAvailable: true,
			context: parsed.context,
			structure: parsed.structure,
			grammar: parsed.grammar,
			translation: parsed.translation,
			vocab: await this.buildVocab(merged),
		};
	}

	/** 读取插件目录下的 JSON 文件(不存在返回 null)。 */
	private async readJson<T>(rel: string): Promise<T | null> {
		const adapter = this.app.vault.adapter;
		const full = `${this.pluginDir()}/${rel}`;
		try {
			const exists = await adapter.exists(full);
			if (!exists) {
				return null;
			}
			const txt = await adapter.read(full);
			return JSON.parse(txt) as T;
		} catch {
			return null;
		}
	}

	private fallbackSelection(text: string): SelectionInfo {
		const rect = new DOMRect(
			window.innerWidth / 2 - 60,
			window.innerHeight / 2,
			120,
			20
		);
		return {
			text,
			sentence: text,
			contextBefore: "",
			contextAfter: "",
			rect,
			singleWord: /^[A-Za-z][A-Za-z'-]*$/.test(text),
		};
	}

	// ------------------------------------------------------------------ Canvas

	private itemToCard(item: VocabItem): VocabCard {
		const sel = this.lastSelection;
		const active = this.app.workspace.getActiveFile();
		return {
			word: item.word,
			phonetic: item.phonetic,
			pos: item.pos,
			meaning: item.meaning,
			sentence: sel?.sentence,
			source: sel?.sourceFile ?? active?.basename,
			sourcePath: active?.extension === "md" && (!sel?.sourceFile || sel.sourceFile === active.basename)
				? active.path
				: undefined,
			vault: this.app.vault.getName(),
		};
	}

	/** 把词卡片写入 canvas 生词本,返回实际新增数量。 */
	private async addWordsToCanvas(cards: VocabCard[], stage?: VocabStage): Promise<number> {
		const path = this.vocabCanvasPath();
		const vault = this.app.vault;
		const adapter = vault.adapter;
		const file = vault.getAbstractFileByPath(path);

		// 新词的节点文本带上加入时间(生词本视图按日期分组/排序要用)
		const at = new Date().toISOString();
		const meta: VocabMeta = stage ? { at, stage } : { at };
		const opts = { textOf: (c: VocabCard) => cardTextWithMeta(c, meta), stage: stage ?? "learning" };

		// 情况一:canvas 文件已存在 -> 原子读改写
		if (file instanceof TFile) {
			let added = 0;
			await vault.process(file, (raw) => {
				const r = addCardsToDoc(parseCanvas(raw), cards, opts);
				added = r.added.length;
				return JSON.stringify(r.doc, null, 2);
			});
			return added;
		}

		// 情况二:文件不存在 -> 确保目录 + 新建
		const empty: CanvasDoc = { nodes: [], edges: [] };
		const { doc, added } = addCardsToDoc(empty, cards, opts);
		void adapter;
		await this.writeNewCanvas(path, doc);
		return added.length;
	}

	// ------------------------------------------------------------------ 生词本

	// ------------------------------------------------------------------ Anki

	/** 测试 Anki 连接:返回 AnkiConnect 协议版本;失败抛 AnkiError。 */
	async testAnki(): Promise<number> {
		if (!Platform.isDesktopApp) throw new AnkiError("Anki 同步只能在桌面端使用");
		const v = await new AnkiClient(this.settings.ankiUrl, this.settings.ankiApiKey).version();
		if (typeof v !== "number" || v < 6) {
			throw new AnkiError(`AnkiConnect 版本过低(${String(v)}),请升级 AnkiConnect 插件`);
		}
		return v;
	}

	/**
	 * 把生词本推送到 Anki(单向):新增笔记、更新已同步过的笔记的字段与标签;
	 * 不动 Anki 的复习进度,也不删除 Anki 里的笔记。完成后把笔记 id 与内容哈希写回卡片元信息。
	 * 结果用 Notice 提示;连接不上等整体性失败抛 AnkiError。
	 */
	async syncVocabToAnki(): Promise<void> {
		if (!Platform.isDesktopApp) {
			new Notice("ReadLens:Anki 同步只能在桌面端使用");
			return;
		}
		const { entries, missing } = await this.loadVocabEntries();
		if (missing || entries.length === 0) {
			new Notice("ReadLens:生词本还是空的");
			return;
		}
		const scope = this.settings.ankiScope;
		const todo = entries.filter((e) => scope === "all" || (e.meta.stage ?? "learning") === "learning");

		const client = new AnkiClient(this.settings.ankiUrl, this.settings.ankiApiKey);
		await client.version();
		await client.ensureDeck(this.settings.ankiDeck);
		await client.ensureModel();

		// 1) Anki 里已有的笔记:先按卡片里记的 id 批量确认,失效的再按 key 找
		const remote = new Map<string, { id: string; hash?: string }>();
		const known = todo.filter((e) => e.meta.anki?.id);
		const alive = await client.existingIds(known.map((e) => e.meta.anki?.id ?? ""));
		for (const e of known) {
			const id = e.meta.anki?.id ?? "";
			if (alive.has(id)) remote.set(e.word.toLowerCase(), { id, hash: e.meta.anki?.hash });
		}
		for (const e of todo) {
			if (remote.has(e.word.toLowerCase())) continue;
			const id = await client.findByKey(ankiKey(e.word));
			if (id) remote.set(e.word.toLowerCase(), { id });
		}

		// 2) 计划 + 执行
		const plan = planSync(todo, this.app.vault.getName(), (e) => remote.get(e.word.toLowerCase()) ?? null);
		const at = new Date().toISOString();
		const done = new Map<string, VocabAnki>();
		let added = 0;
		let updated = 0;
		let duplicates = 0;
		const errors: string[] = [];
		for (const op of plan.ops) {
			try {
				let id: string;
				if (op.kind === "add") {
					id = await client.addNote(op.note, this.settings.ankiDeck);
					added++;
				} else {
					id = op.id ?? "";
					await client.updateNote(id, op.note);
					updated++;
				}
				done.set(op.entry.word.toLowerCase(), { id, key: op.note.key, hash: op.note.hash, at });
			} catch (e) {
				const msg = e instanceof Error ? e.message : String(e);
				if (isDuplicateError(msg)) duplicates++;
				else errors.push(`${op.entry.word}:${msg}`);
			}
		}

		// 3) 把 Anki 笔记 id / 内容哈希写回卡片元信息
		if (done.size > 0) {
			await this.mutateVocabCanvas((doc) => {
				let next = doc;
				for (const e of entriesFromDoc(doc)) {
					const anki = done.get(e.word.toLowerCase());
					if (!anki) continue;
					next = setCardText(next, e.word, cardTextWithMeta(e, withAnki(e.meta, anki))).doc;
				}
				return { doc: next, result: null };
			});
		}

		const parts = [`新增 ${added}`, `更新 ${updated}`, `未变 ${plan.unchanged}`];
		if (duplicates > 0) parts.push(`Anki 里已有同名卡片,跳过 ${duplicates}`);
		if (errors.length > 0) parts.push(`失败 ${errors.length}`);
		new Notice(
			`ReadLens:已同步到 Anki(${todo.length} 个词):${parts.join(",")}` +
				(errors.length > 0 ? `\n${errors.slice(0, 3).join("\n")}` : ""),
			errors.length > 0 ? 15000 : 6000
		);
	}

	/** 生词本 Canvas 路径。 */
	vocabCanvasPath(): string {
		return normalizePath(this.settings.canvasPath || DEFAULT_SETTINGS.canvasPath);
	}

	/**
	 * 重命名当前生词本(用 Obsidian 的 fileManager,指向它的链接会一起更新)。
	 * 文件还不存在时只改设置。返回新路径;目标已存在时抛错。
	 */
	async renameVocabCanvas(newName: string): Promise<string> {
		let name = newName.trim().replace(/\\/g, "/");
		if (!name) throw new Error("名称不能为空");
		if (!/\.canvas$/i.test(name)) name += ".canvas";
		const oldPath = this.vocabCanvasPath();
		// 只给名字时放在原来的目录里
		const dir = oldPath.includes("/") ? oldPath.slice(0, oldPath.lastIndexOf("/") + 1) : "";
		const newPath = normalizePath(name.includes("/") ? name : dir + name);
		if (newPath === oldPath) return oldPath;
		if (await this.app.vault.adapter.exists(newPath)) throw new Error(`${newPath} 已存在`);
		const file = this.app.vault.getAbstractFileByPath(oldPath);
		if (file instanceof TFile) await this.app.fileManager.renameFile(file, newPath);
		this.settings.canvasPath = newPath;
		await this.saveSettings();
		return newPath;
	}

	/** 关联到 vault 里已有的另一个 Canvas 作为生词本。 */
	async linkVocabCanvas(path: string): Promise<void> {
		this.settings.canvasPath = normalizePath(path);
		await this.saveSettings();
	}

	/** vault 里所有 Canvas 文件(设置页「关联生词本」用)。 */
	listCanvasFiles(): TFile[] {
		return this.app.vault
			.getFiles()
			.filter((f) => f.extension === "canvas")
			.sort((a, b) => a.path.localeCompare(b.path));
	}

	/** 打开生词本 Canvas(不存在则提示)。 */
	async openVocabCanvas(): Promise<void> {
		const path = this.vocabCanvasPath();
		const file = this.app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) {
			await this.app.workspace.getLeaf(true).openFile(file);
		} else {
			new Notice(`生词本还不存在:${path}(先给某个词点 [+] 即可创建)`);
		}
	}

	/** 打开(或聚焦)生词本视图。 */
	async activateVocabView(): Promise<VocabView | null> {
		const { workspace } = this.app;
		const existing = workspace.getLeavesOfType(VIEW_TYPE_VOCAB);
		let leaf: WorkspaceLeaf | null;
		if (existing.length > 0) {
			leaf = existing[0];
		} else {
			leaf = workspace.getLeaf("tab");
			await leaf.setViewState({ type: VIEW_TYPE_VOCAB, active: true });
		}
		const view = await this.resolveLeafView(leaf, VocabView);
		await view?.refresh();
		return view;
	}

	/** 读出全部生词条目;Canvas 还不存在时 missing=true。 */
	async loadVocabEntries(): Promise<{ entries: VocabEntry[]; missing: boolean }> {
		const path = this.vocabCanvasPath();
		const adapter = this.app.vault.adapter;
		try {
			if (!(await adapter.exists(path))) return { entries: [], missing: true };
			return {
				entries: entriesFromDoc(parseCanvas(await adapter.read(path))),
				missing: false,
			};
		} catch {
			return { entries: [], missing: false };
		}
	}

	/** 原子读改写生词本 Canvas(文件不存在则什么都不做,返回 null)。 */
	private async mutateVocabCanvas<T>(
		fn: (doc: CanvasDoc) => { doc: CanvasDoc; result: T }
	): Promise<T | null> {
		const file = this.app.vault.getAbstractFileByPath(this.vocabCanvasPath());
		if (!(file instanceof TFile)) return null;
		let out: T | null = null;
		await this.app.vault.process(file, (raw) => {
			const r = fn(parseCanvas(raw));
			out = r.result;
			return JSON.stringify(r.doc, null, 2);
		});
		return out;
	}

	/** 从生词本删除若干词,返回实际删除数量。 */
	async removeVocabWords(words: string[]): Promise<number> {
		const n = await this.mutateVocabCanvas((doc) => {
			const r = removeWordsFromDoc(doc, words);
			return { doc: r.doc, result: r.removed.length };
		});
		return n ?? 0;
	}

	/** 改若干词的阶段(学习中 / 不学习),返回实际改动数量。 */
	async setVocabStage(words: string[], stage: VocabStage): Promise<number> {
		const keys = new Set(words.map((w) => w.trim().toLowerCase()).filter(Boolean));
		if (keys.size === 0) return 0;
		const n = await this.mutateVocabCanvas((doc) => {
			let next = doc;
			let count = 0;
			for (const e of entriesFromDoc(doc)) {
				if (!keys.has(e.word.toLowerCase())) continue;
				next = setCardText(next, e.word, cardTextWithMeta(e, withStage(e.meta, stage)), {
					color: stageColor(stage),
				}).doc;
				count++;
			}
			return { doc: next, result: count };
		});
		return n ?? 0;
	}

	/** 给若干词追加标签,返回实际改动数量。 */
	async addVocabTags(words: string[], tags: string[]): Promise<number> {
		const keys = new Set(words.map((w) => w.trim().toLowerCase()).filter(Boolean));
		if (keys.size === 0 || tags.length === 0) return 0;
		const n = await this.mutateVocabCanvas((doc) => {
			let next = doc;
			let count = 0;
			for (const e of entriesFromDoc(doc)) {
				if (!keys.has(e.word.toLowerCase())) continue;
				next = setCardText(next, e.word, cardTextWithMeta(e, withTags(e.meta, tags))).doc;
				count++;
			}
			return { doc: next, result: count };
		});
		return n ?? 0;
	}

	/** 标记为已掌握(阶段改为 mastered,卡片留在生词本里)。 */
	async masterVocabWords(words: string[]): Promise<number> {
		return this.setVocabStage(words, "mastered");
	}

	/**
	 * 给生词本里没有上下文的词补上原句:按来源笔记找到该词所在的那一句。
	 * 返回补全数量与跳过数量(无来源 / 笔记找不到 / 笔记里没有这个词)。
	 */
	async fillVocabContexts(): Promise<{ filled: number; skipped: number }> {
		const { entries, missing } = await this.loadVocabEntries();
		if (missing) return { filled: 0, skipped: 0 };
		const todo = entries.filter((e) => !e.sentence);
		if (todo.length === 0) return { filled: 0, skipped: 0 };

		const vault = this.app.vault;
		const files = vault.getMarkdownFiles();
		/** 来源 -> 句子数组(null 表示笔记找不到) */
		const cache = new Map<string, string[] | null>();
		const found = new Map<string, string>();
		let skipped = 0;

		for (const e of todo) {
			const src = (e.source ?? "").trim();
			if (!src) {
				skipped++;
				continue;
			}
			let sentences = cache.get(src);
			if (sentences === undefined) {
				sentences = null;
				try {
					const file =
						files.find((f) => f.basename === src) ?? vault.getAbstractFileByPath(src);
					if (file instanceof TFile) {
						sentences = sentencesFromMarkdown(await vault.read(file));
					}
				} catch {
					sentences = null;
				}
				cache.set(src, sentences);
			}
			if (!sentences) {
				skipped++;
				continue;
			}
			const sentence = findSentenceInSentences(sentences, e.word);
			if (sentence) found.set(e.word.toLowerCase(), sentence);
			else skipped++;
		}

		if (found.size > 0) {
			await this.mutateVocabCanvas((doc) => {
				let next = doc;
				let count = 0;
				for (const e of entriesFromDoc(doc)) {
					const sentence = found.get(e.word.toLowerCase());
					if (!sentence || e.sentence) continue;
					next = setCardText(
						next,
						e.word,
						cardTextWithMeta({ ...e, sentence }, e.meta)
					).doc;
					count++;
				}
				return { doc: next, result: count };
			});
		}
		return { filled: found.size, skipped };
	}

	// ------------------------------------------------------------------ 词汇水平

	/**
	 * 词频名次表(按名次升序),来自 ECDICT 的 freq 字段。
	 * 首次使用时扫一遍词典分片(只留 [词, 名次]),并缓存到 vault 的 .readlens/_freq.json,
	 * 之后打开词汇水平面板就是瞬时的。词典词条数变了会自动重建。
	 */
	/**
	 * 各考试词表(四级 / 六级 / 雅思…)的词频名次分布,词汇水平面板算「覆盖了多少考试词汇」用。
	 * 来自核心索引(考试词都有标签,一定在核心索引里);核心索引没建好时现场建一次。
	 */
	async loadExamRanks(): Promise<ExamRanks> {
		if (this.examRanks) return this.examRanks;
		// 与查词共用 Dictionary 里已加载的核心索引,不再单独读一遍 4MB 文件
		let core = await this.dict.coreEntries();
		if (!core) {
			await this.ensureCoreIndex();
			core = await this.dict.coreEntries();
		}
		this.examRanks = buildExamRanks(core ?? {});
		return this.examRanks;
	}

	async loadFreqList(): Promise<RankedWord[]> {
		if (this.freqList) return this.freqList;
		const adapter = this.app.vault.adapter;
		const cachePath = ".readlens/_freq.json";

		let dictCount = -1;
		try {
			const meta = await this.readJson<{ count?: number }>("dict/_meta.json");
			if (typeof meta?.count === "number") dictCount = meta.count;
		} catch {
			/* 读不到就当作需要重建 */
		}

		// 1) 缓存可用就直接用
		try {
			if (await adapter.exists(cachePath)) {
				const cached = JSON.parse(await adapter.read(cachePath)) as {
					version?: number;
					dictCount?: number;
					entries?: [string, number][];
				};
				if (
					cached?.version === 4 &&
					cached.dictCount === dictCount &&
					Array.isArray(cached.entries)
				) {
					this.freqList = cached.entries.map(([word, rank]) => ({ word, rank }));
					return this.freqList;
				}
			}
		} catch {
			/* 缓存损坏 -> 重建 */
		}

		// 2) 扫分片重建
		const raw: RankedWord[] = [];
		const letters = "abcdefghijklmnopqrstuvwxyz".split("");
		for (const key of [...letters, "_other"]) {
			const shard = await this.readJson<Record<string, string[]>>(`dict/${key}.json`);
			if (!shard) continue;
			for (const [word, row] of Object.entries(shard)) {
				const f = row?.[5] ? parseInt(row[5], 10) : 0;
				// 名次表只用来挑「此等级的词汇」样例:只留有考试标签或柯林斯星级的词,
				// 并去掉专名 —— 否则 smith、singh、mozambique 这类人名地名会混进来(踩过)
				const curated = !!row[3] || parseInt(row[4] || "0", 10) > 0;
				if (f > 0 && curated && !isProperNameGloss(row[1])) {
					raw.push({ word: word.toLowerCase(), rank: f });
				}
			}
		}
		// 去掉变形词自己的名次(is=24648 / was=41040 这类离谱值),只留原形
		const baseOf = new Map<string, string>();
		try {
			const lemmaRaw = await this.readJson<Record<string, string>>("dict/_lemma.json");
			for (const [form, target] of Object.entries(lemmaRaw ?? {})) {
				if (typeof target !== "string") continue;
				const base = target.split("/")[0].trim().toLowerCase();
				const f = form.toLowerCase();
				if (base && base !== f) baseOf.set(f, base);
			}
		} catch {
			/* 读不到 lemma 就不过滤 */
		}
		const list = dropInflectedForms(raw, baseOf).sort(
			(a, b) => a.rank - b.rank || a.word.localeCompare(b.word)
		);
		this.freqList = list;

		// 3) 写缓存(失败不影响使用)
		try {
			if (!(await adapter.exists(".readlens"))) {
				await this.app.vault.createFolder(".readlens").catch(() => undefined);
			}
			await adapter.write(
				cachePath,
				JSON.stringify({
					version: 4,
					dictCount,
					entries: list.map((w) => [w.word, w.rank]),
				})
			);
		} catch {
			/* 忽略 */
		}
		return list;
	}

	/** 打开「词汇水平」面板(设置页按钮 / 命令)。 */
	openVocabLevelModal(onApplied?: () => void): void {
		new VocabLevelModal(this, onApplied).open();
	}

	/** 重新应用所有已打开的精读视图的弱高亮(词汇水平变更后调用)。 */
	async refreshArticleHighlights(): Promise<void> {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_ARTICLE)) {
			const view = leaf.view as ArticleView | null;
			if (!view || typeof view.applyWeakHighlight !== "function") continue;
			try {
				await view.applyWeakHighlight();
			} catch {
				/* 单个视图失败不影响其它视图 */
			}
		}
	}

	// ------------------------------------------------------------------ 设置

	async loadSettings() {
		const loaded = await this.loadData();
		this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded);

		// 发音设置:旧版本没有这两个字段,或被写成了非法值时回落到默认。
		const mode: PronunciationMode = this.settings.pronunciation;
		if (mode !== "off" && mode !== "online" && mode !== "system") {
			this.settings.pronunciation = DEFAULT_SETTINGS.pronunciation;
		}
		const accent: Accent = this.settings.accent;
		if (accent !== "us" && accent !== "uk") {
			this.settings.accent = DEFAULT_SETTINGS.accent;
		}
		// 显示的词汇标签:只保留认识的 id(旧版本没有这个字段时用默认全选)
		const shown: unknown = this.settings.shownLabels;
		if (!Array.isArray(shown)) {
			this.settings.shownLabels = DEFAULT_SETTINGS.shownLabels.slice();
		} else {
			const set = new Set(shown.filter((x): x is string => typeof x === "string"));
			this.settings.shownLabels = ALL_LABEL_IDS.filter((id) => set.has(id));
		}
		// 默认生词本名改成了 Vocabulary.canvas:没存过路径、但旧默认文件还在的用户,继续用旧文件
		if (!loaded?.canvasPath) {
			const old = normalizePath("生词本.canvas");
			if (this.app.vault.getAbstractFileByPath(old) || (await this.app.vault.adapter.exists(old))) {
				this.settings.canvasPath = old;
			}
		}
		// 已移除的设置项:不再写回 data.json(masteredPath 留到迁移完成后再删,见 migrateMasteredCanvas)
		const s = this.settings as unknown as Record<string, unknown>;
		for (const k of REMOVED_SETTING_KEYS) delete s[k];

		// 迁移:旧版本默认 sectionOrder 含 context 且顺序翻译在最后。若用户没开启 useContext,
		// 且是小节顺序仍是旧默认,则切到新默认(翻译最前、去掉语境)。
		if (loaded && Array.isArray(loaded.sectionOrder)) {
			const old = loaded.sectionOrder.join(",");
			if (old === "context,structure,grammar,vocab,translation" && !loaded.useContext) {
				this.settings.sectionOrder = DEFAULT_SETTINGS.sectionOrder.slice();
			}
		}
		// 保证 useContext=false 时 sectionOrder 不含 context
		if (!this.settings.useContext) {
			this.settings.sectionOrder = this.settings.sectionOrder.filter((x) => x !== "context");
			if (this.settings.sectionOrder.length === 0) {
				this.settings.sectionOrder = DEFAULT_SETTINGS.sectionOrder.slice();
			}
		}
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

/** 笔记选择器:模糊搜索 vault 里的 markdown 笔记。 */
class NotePickerModal extends FuzzySuggestModal<TFile> {
	constructor(
		private plugin: ReadLensPlugin,
		private files: TFile[]
	) {
		super(plugin.app);
		this.setPlaceholder("选择要加入阅读库的笔记(按创建时间倒序)");
	}

	getItems(): TFile[] {
		return this.files;
	}

	getItemText(file: TFile): string {
		return file.path;
	}

	onChooseItem(file: TFile): void {
		void this.choose(file);
	}

	private async choose(file: TFile): Promise<void> {
		const added = await this.plugin.addNoteToLibrary(file);
		new Notice(added ? `已加入阅读库:${file.basename}` : "已在阅读库中");
		const view = await this.plugin.activateLibraryView();
		await view?.refresh();
	}
}

/**
 * 通过 window 上的 fetch 发请求(与直接写 `fetch` 等价)。
 * 单独包一层是为了让「有意使用 fetch」这件事在代码里显式可见:
 * 本地网关(如 Ollama / magpie)通常放行 CORS,fetch 能直连并支持流式;
 * 失败时调用方会回退到 Obsidian 的 requestUrl。
 */
function fetchViaWindow(
	url: string,
	init: { method: string; headers: Record<string, string>; body: string }
): Promise<Response> {
	return window.fetch(url, init);
}
