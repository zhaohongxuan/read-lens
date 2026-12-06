// ReadLens —— 插件入口。
// 选中 → 浮出小「分析」图标 → 弹出浮卡:语境解读/结构/语法(LLM) + 重点词汇(本地 ECDICT) + 翻译。

import {
	Plugin,
	Menu,
	Notice,
	TFile,
	FuzzySuggestModal,
	normalizePath,
	requestUrl,
	WorkspaceLeaf,
} from "obsidian";
import {
	ReadLensSettings,
	DEFAULT_SETTINGS,
	ReadLensSettingTab,
} from "./settings";
import { readSelection, type SelectionInfo } from "./selection";
import { TriggerIcon } from "./trigger-icon";
import { Popover, type PopoverContent, type VocabItem } from "./popover";
import { LLMClient, LLMError } from "./llm";
import { buildSystemPrompt, buildUserPrompt, parseAnalysis } from "./prompt";
import { Dictionary, type DictEntry } from "./dict";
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
	updateItem,
	LIBRARY_PATH,
	type LibraryIndex,
	type LibraryItem,
} from "./library/index";
import { extractMeta } from "./library/meta";
import { pickCover } from "./library/cover";
import {
	masteredWordsFromCanvas,
	addMasteredToDoc,
	removeMasteredFromDoc,
} from "./library/mastered";
import { LibraryView, VIEW_TYPE_LIBRARY } from "./library/view";
import {
	chunkMarkdown,
	countArticleWords,
	hashText,
	type Chunk,
} from "./article/chunk";
import { analyzeChunks } from "./article/runner";
import { collectWeakVocab } from "./article/vocab";
import {
	parseStore,
	serializeStore,
	storePath,
	type ArticleStore,
	type ChunkResult,
} from "./article/store";
import {
	addCardsToDoc,
	existingWords,
	parseCanvas,
	type CanvasDoc,
	type VocabCard,
} from "./canvas";

export default class ReadLensPlugin extends Plugin {
	settings!: ReadLensSettings;

	private icon!: TriggerIcon;
	private popover!: Popover;
	private llm!: LLMClient;
	private dict!: Dictionary;
	private settleTimer: number | null = null;
	/** 分析结果缓存:同句同上下文同模型不重复请求。 */
	private cache = new Map<string, PopoverContent>();
	/** 当前分析的序号,晚到的旧结果丢弃。 */
	private gen = 0;
	/** 最近一次有效的选区信息,供点图标时使用(点击可能清空选区)。 */
	private lastSelection: SelectionInfo | null = null;

	async onload() {
		await this.loadSettings();
		console.log("[ReadLens] onload 完成。设置:", JSON.stringify({
			base: this.settings.llmBaseUrl,
			model: this.settings.llmModel,
			canvas: this.settings.canvasPath,
		}));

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
				console.log("[ReadLens] LLM 请求:", req.url);
				const withTimeout = <T>(p: Promise<T>, ms: number) =>
					Promise.race([
						p,
						new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`超时 ${ms}ms`)), ms)),
					]);

				// 1) 先试 fetch
				try {
					const r = await withTimeout(
						fetch(req.url, { method: req.method, headers: req.headers, body: req.body }),
						60000
					);
					const text = await r.text();
					let json: unknown = undefined;
					try { json = JSON.parse(text); } catch { /* 非 json */ }
					console.log("[ReadLens] fetch 响应 status=", r.status);
					return { status: r.status, text, json: json as any };
				} catch (fe) {
					console.warn("[ReadLens] fetch 失败,回退 requestUrl:", (fe as Error).message);
				}

				// 2) 回退 requestUrl
				try {
					const resp = await withTimeout(
						requestUrl({ url: req.url, method: req.method, headers: req.headers, body: req.body }),
						60000
					);
					console.log("[ReadLens] requestUrl 响应 status=", resp.status);
					return { status: resp.status, text: resp.text, json: resp.json };
				} catch (e) {
					console.error("[ReadLens] requestUrl 也抛错:", e);
					throw e;
				}
			}
		);

		// 词典:从插件目录的 dict/ 读分片
		this.dict = new Dictionary(
			async (shard) => this.readJson(`dict/${shard}.json`),
			async () => this.readJson(`dict/_lemma.json`)
		);

		this.popover = new Popover({
			sectionOrder: () => this.settings.sectionOrder,
			maxVocab: () => this.settings.maxVocab ?? 5,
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
			}),
		});
		this.icon = new TriggerIcon({
			onActivate: () => {
				const info = this.lastSelection;
				if (!info) return;
				this.icon.hide();
				this.lastSelection = info;
				this.activateView().then((v) => v?.show(info));
			},
		});

		// 监听选区变化:去抖后决定显示/隐藏小图标
		this.registerDomEvent(document, "selectionchange", () => {
			this.onSelectionChange();
		});
		// 点击别处 / 滚动时收起小图标
		this.registerDomEvent(document, "mousedown", (ev) => {
			const t = ev.target as Node;
			if (this.icon.visible && !this.iconElContains(t)) {
				// 点击浮卡外部由 Popover 自己处理;这里只管小图标
				if (!this.popover.isOpen) this.icon.hide();
			}
		});
		this.registerDomEvent(window, "scroll", () => this.icon.hide(), true);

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

				const tryOne = async (label: string, fn: () => Promise<any>) => {
					const t0 = Date.now();
					try {
						const r = await Promise.race([
							fn(),
							new Promise((_, rej) => setTimeout(() => rej(new Error("超时8s")), 8000)),
						]) as any;
						results.push(`✅ ${label}: ${Date.now() - t0}ms status=${r?.status ?? "?"}`);
					} catch (e) {
						results.push(`❌ ${label}: ${(e as Error).message}`);
					}
				};

				await tryOne("requestUrl", () =>
					requestUrl({ url, method: "POST", headers, body })
				);
				await tryOne("fetch", () =>
					fetch(url, { method: "POST", headers, body })
				);

				console.log("[ReadLens] 诊断结果:\n" + results.join("\n"));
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
				if (!checking) this.analyzeIntoViewFromEditor(sel);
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
			id: "open-vocab-canvas",
			name: "打开生词本 Canvas",
			icon: "layout-dashboard",
			callback: async () => {
				const path = normalizePath(this.settings.canvasPath || "生词本.canvas");
				const file = this.app.vault.getAbstractFileByPath(path);
				if (file instanceof TFile) {
					await this.app.workspace.getLeaf(true).openFile(file);
				} else {
					new Notice(`生词本还不存在:${path}(先给某个词点 [+] 即可创建)`);
				}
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
			this.activateLibraryView(true);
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

		// 首次启动:词典不存在则自动下载(可在设置里关掉)
		if (this.settings.autoDownloadDict) {
			void this.downloadDictionary(false);
		}
	}

	onunload() {
		this.icon?.destroy();
		this.popover?.close();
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
			console.log("[ReadLens] 捕获选区:", { text: info.text, singleWord: info.singleWord, sentence: info.sentence.slice(0, 50) });
			this.lastSelection = info;
			this.icon.show(info.rect);
		}, this.settings.selectionSettleMs);
	}

	private iconElContains(node: Node): boolean {
		const el = document.querySelector(".read-lens-trigger");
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
		this.analyzeIntoViewFromEditor(sel);
	}

	// ------------------------------------------------------------------ 侧边栏

	/** 读取选区并附上来源笔记(用于生词本关联)。 */
	private readSelectionWithSource(): SelectionInfo | null {
		const info = readSelection(this.settings.contextBefore, this.settings.contextAfter);
		if (info) info.sourceFile = this.app.workspace.getActiveFile()?.basename;
		return info;
	}

	/** 打开(或聚焦)侧边栏视图。 */
	async activateView(): Promise<ReadLensView | null> {
		const { workspace } = this.app;
		let leaf: WorkspaceLeaf | null = null;
		const existing = workspace.getLeavesOfType(VIEW_TYPE_READLENS);
		if (existing.length > 0) {
			leaf = existing[0];
		} else {
			leaf = workspace.getRightLeaf(false);
			if (!leaf) return null;
			await leaf.setViewState({ type: VIEW_TYPE_READLENS, active: true });
		}
		if (leaf) workspace.revealLeaf(leaf);
		return (leaf?.view as ReadLensView) ?? null;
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
		view?.show(info);
	}

	/** 从编辑器选区分析到侧边栏(命令/右键用)。 */
	private async analyzeIntoViewFromEditor(sel: string): Promise<void> {
		const info =
			this.readSelectionWithSource() ?? this.withSource(this.fallbackSelection(sel));
		this.lastSelection = info;
		const view = await this.activateView();
		view?.show(info);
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
		} catch (e) {
			console.warn("[ReadLens] 读取侧车失败:", path, e);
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
			console.error("[ReadLens] 写入侧车失败:", path, e);
			new Notice(`ReadLens:保存分析结果失败:${(e as Error).message || e}`);
		}
	}

	/** 删除某篇笔记的侧车(用于「重新分析」时清缓存)。 */
	async clearArticleStore(sourcePath: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		const path = storePath(sourcePath);
		try {
			if (await adapter.exists(path)) await adapter.remove(path);
		} catch (e) {
			console.warn("[ReadLens] 删除侧车失败:", path, e);
		}
	}

	// ------------------------------------------------------------------ 离线词典

	/** 词典安装位置(插件目录下的 dict/)。 */
	private dictHost(): DictHost {
		const dir =
			this.manifest.dir ?? `${this.app.vault.configDir}/plugins/read-lens`;
		return { adapter: this.app.vault.adapter, pluginDir: dir };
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

	// ------------------------------------------------------------------ 阅读库

	// ------------------------------------------------------------------ 已掌握词汇

	private masteredPath(): string {
		return normalizePath(this.settings.masteredPath || "已掌握词汇.canvas");
	}

	/** 读取已掌握词汇表(Canvas;不存在返回空集合)。 */
	async loadMastered(): Promise<Set<string>> {
		const adapter = this.app.vault.adapter;
		const path = this.masteredPath();
		try {
			if (!(await adapter.exists(path))) return new Set();
			return masteredWordsFromCanvas(await adapter.read(path));
		} catch (e) {
			console.warn("[ReadLens] 读取已掌握词汇表失败:", e);
			return new Set();
		}
	}

	/** 把一个词加入已掌握词汇表(带词典释义,生成卡片)。 */
	async addMasteredWord(word: string): Promise<void> {
		const w = word.trim().toLowerCase();
		if (!w) return;
		const adapter = this.app.vault.adapter;
		const path = this.masteredPath();
		const raw = (await adapter.exists(path)) ? await adapter.read(path) : "";
		const doc = parseCanvas(raw);

		// 查词典,让卡片带上音标/释义
		const entry = await this.lookupWord(w);
		const r = addMasteredToDoc(doc, {
			word: w,
			phonetic: entry?.phonetic,
			pos: entry?.tag,
			meaning: entry?.translation,
		});
		if (!r.added) return;

		const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		if (dir && !(await adapter.exists(dir))) {
			await this.app.vault.createFolder(dir).catch(() => undefined);
		}
		await adapter.write(path, JSON.stringify(r.doc, null, 2));
	}

	/** 从已掌握词汇表移除一个词。 */
	async removeMasteredWord(word: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		const path = this.masteredPath();
		if (!(await adapter.exists(path))) return;
		const doc = parseCanvas(await adapter.read(path));
		const next = removeMasteredFromDoc(doc, word);
		await adapter.write(path, JSON.stringify(next, null, 2));
	}

	/** 打开已掌握词汇表 Canvas(不存在则先建一个空表)。 */
	async openMasteredNote(): Promise<void> {
		const path = this.masteredPath();
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(path))) {
			const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
			if (dir && !(await adapter.exists(dir))) {
				await this.app.vault.createFolder(dir).catch(() => undefined);
			}
			await adapter.write(path, JSON.stringify({ nodes: [], edges: [] }, null, 2));
		}
		const file = this.app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) {
			await this.app.workspace.getLeaf(true).openFile(file);
		} else {
			new Notice(`ReadLens:无法打开 ${path}`);
		}
	}

	/** 读取阅读库清单;不存在或损坏返回空清单。 */
	async loadLibrary(): Promise<LibraryIndex> {
		const adapter = this.app.vault.adapter;
		try {
			if (!(await adapter.exists(LIBRARY_PATH))) return emptyLibrary();
			return parseLibrary(await adapter.read(LIBRARY_PATH));
		} catch (e) {
			console.warn("[ReadLens] 读取阅读库失败:", e);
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
			console.error("[ReadLens] 写入阅读库失败:", e);
			new Notice(`ReadLens:保存阅读库失败:${(e as Error).message || e}`);
		}
	}

	/** 把一篇笔记加入阅读库(已存在则跳过)。返回是否真的加入。 */
	async addNoteToLibrary(file: TFile): Promise<boolean> {
		const lib = await this.loadLibrary();
		if (lib.items.some((it) => it.path === file.path)) return false;

		const md = await this.app.vault.read(file);
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as
			| Record<string, string>
			| undefined;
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
		const candidates = this.app.vault
			.getMarkdownFiles()
			.filter((f) => !inLib.has(f.path))
			.sort((a, b) => a.path.localeCompare(b.path));
		if (candidates.length === 0) {
			new Notice("ReadLens:所有笔记都已在阅读库里了");
			return;
		}
		new NotePickerModal(this, candidates).open();
	}

	/** 打开(或聚焦)阅读库视图。sidebar=true 时放右侧边栏。 */
	async activateLibraryView(sidebar = false): Promise<LibraryView | null> {
		const { workspace } = this.app;
		let leaf: WorkspaceLeaf | null = null;
		const existing = workspace.getLeavesOfType(VIEW_TYPE_LIBRARY);
		if (existing.length > 0) {
			leaf = existing[0];
		} else {
			leaf = sidebar ? workspace.getRightLeaf(false) : workspace.getLeaf("tab");
			if (!leaf) return null;
			await leaf.setViewState({ type: VIEW_TYPE_LIBRARY, active: true });
		}
		workspace.revealLeaf(leaf);
		const view = (leaf?.view as LibraryView) ?? null;
		await view?.refresh();
		return view;
	}

	/** 打开(或聚焦)整篇精读视图。 */
	async activateArticleView(): Promise<ArticleView | null> {
		const { workspace } = this.app;
		let leaf: WorkspaceLeaf | null = null;
		const existing = workspace.getLeavesOfType(VIEW_TYPE_ARTICLE);
		if (existing.length > 0) {
			leaf = existing[0];
		} else {
			leaf = workspace.getLeaf("tab");
			await leaf.setViewState({ type: VIEW_TYPE_ARTICLE, active: true });
		}
		workspace.revealLeaf(leaf);
		return (leaf.view as ArticleView) ?? null;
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
		return chunkMarkdown(md, this.settings.articleChunkWords ?? 900);
	}

	/**
	 * 对外:分析已规划好的分块(并发 LLM + 本地词典补充)。
	 * 每块完成立刻回调,视图层可流式渲染。
	 */
	async analyzeArticle(
		chunks: Chunk[],
		cb: {
			onChunkStart?: (i: number, total: number) => void;
			onChunkDone?: (i: number, r: ChunkResult) => void;
			onChunkError?: (i: number, msg: string) => void;
		},
		signal?: AbortSignal
	): Promise<ChunkResult[]> {
		return analyzeChunks(
			chunks,
			{
				chat: (system, user, opts) => this.llm.chat(system, user, opts),
				model: this.settings.llmModel,
				concurrency: this.settings.articleConcurrency ?? 2,
				maxTokens: 2500,
			},
			{
				onChunkStart: cb.onChunkStart,
				onChunkDone: async (i, r) => {
					await this.enrichVocab(r);
					cb.onChunkDone?.(i, r);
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
		return collectWeakVocab(plainText, this.dict, {
			minLevel: this.settings.articleWeakMinLevel ?? 3,
			limit: 800,
		});
	}

	/** 对外:查一个词的词典条目(文章视图手动添加词时用)。 */
	async lookupWord(word: string): Promise<DictEntry | null> {
		try {
			return await this.dict.lookup(word.trim());
		} catch (e) {
			console.warn("[ReadLens] 查词失败:", word, e);
			return null;
		}
	}

	/**
	 * 读取生词本里已有的词(小写)。
	 * 卡片上的「已添加」状态以生词本为准 —— 否则重开文章后状态会丢。
	 */
	async getCanvasWords(): Promise<Set<string>> {
		const path = normalizePath(this.settings.canvasPath || "生词本.canvas");
		const adapter = this.app.vault.adapter;
		try {
			if (!(await adapter.exists(path))) return new Set();
			return existingWords(parseCanvas(await adapter.read(path)));
		} catch (e) {
			console.warn("[ReadLens] 读取生词本失败:", e);
			return new Set();
		}
	}

	/** 对外:把文章里的一个词加入 Canvas 生词本(带来源文章与原句)。 */
	async addArticleWordToCanvas(
		v: { word: string; phonetic?: string; meaning?: string; tag?: string; reason?: string },
		sourcePath: string
	): Promise<void> {
		const n = await this.addWordsToCanvas([
			{
				word: v.word,
				phonetic: v.phonetic,
				pos: v.tag,
				meaning: v.meaning ?? v.reason,
				source: sourcePath.split("/").pop()?.replace(/\.md$/i, ""),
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
		} catch (e) {
			console.warn("[ReadLens] 词典补充失败:", e);
		}
	}

	/** 打开浮卡并异步跑分析,结果回来就回填。force=true 时忽略缓存(重新分析)。 */
	private openAndAnalyze(info: SelectionInfo, force = false): void {
		// 单个词:只查本地词典,不调 LLM(省钱、即时)
		if (info.singleWord) {
			this.openWordOnly(info);
			return;
		}

		const initial: PopoverContent = {
			sentence: info.sentence,
			llmAvailable: this.llm.available,
		};
		console.log("[ReadLens] 打开浮卡, llm.available=", this.llm.available, "singleWord=", info.singleWord);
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
				console.error("[ReadLens] 分析失败:", e);
				const msg = e instanceof LLMError ? e.message : (e instanceof Error ? e.message : String(e));
				this.popover.update(info, {
					sentence: info.sentence,
					llmAvailable: true,
					context: `分析失败:${msg}`,
				});
			});
	}

	/** 本地挑重点词并查词典 -> 词汇条目(不依赖 LLM,总能出)。按 minWordLevel 过滤。 */
	private async buildVocab(words: string[]): Promise<VocabItem[]> {
		console.log("[ReadLens] buildVocab 查询:", words.join(", "));
		const entries: DictEntry[] = await this.dict.lookupMany(words);
		const minLevel = this.settings.minWordLevel ?? 1;
		console.log("[ReadLens] 词典命中:", entries.length, "/", words.length, "minLevel=", minLevel);
		const seen = new Set<string>();
		const items: VocabItem[] = [];
		for (const e of entries) {
			if (seen.has(e.word)) continue;
			// 低于设定难度的词跳过(如入门词)
			if (e.level < minLevel) continue;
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
		console.log("[ReadLens] analyze 开始, llm.available=", this.llm.available);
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
		console.log("[ReadLens] LLM 原始返回前100字:", (raw || "").slice(0, 100));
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
		const base = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/read-lens`;
		const full = `${base}/${rel}`;
		try {
			const exists = await adapter.exists(full);
			if (!exists) {
				console.warn("[ReadLens] 词典文件不存在:", full);
				return null;
			}
			const txt = await adapter.read(full);
			return JSON.parse(txt) as T;
		} catch (e) {
			console.error("[ReadLens] 读词典失败:", full, e);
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
		return {
			word: item.word,
			phonetic: item.phonetic,
			pos: item.pos,
			meaning: item.meaning,
			sentence: sel?.sentence,
			source: sel?.sourceFile ?? this.app.workspace.getActiveFile()?.basename,
		};
	}

	/** 把词卡片写入 canvas 生词本,返回实际新增数量。 */
	private async addWordsToCanvas(cards: VocabCard[]): Promise<number> {
		const path = normalizePath(this.settings.canvasPath || "生词本.canvas");
		const vault = this.app.vault;
		const adapter = vault.adapter;
		const file = vault.getAbstractFileByPath(path);

		// 情况一:canvas 文件已存在 -> 原子读改写
		if (file instanceof TFile) {
			let added = 0;
			await vault.process(file, (raw) => {
				const doc = parseCanvas(raw);
				const r = addCardsToDoc(doc, cards);
				added = r.added.length;
				return JSON.stringify(r.doc, null, 2);
			});
			return added;
		}

		// 情况二:文件不存在 -> 确保目录 + 新建
		const empty: CanvasDoc = { nodes: [], edges: [] };
		const { doc, added } = addCardsToDoc(empty, cards);
		const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		if (dir && !(await adapter.exists(dir))) {
			await vault.createFolder(dir).catch(() => undefined);
		}
		await adapter.write(path, JSON.stringify(doc, null, 2));
		return added.length;
	}

	// ------------------------------------------------------------------ 设置

	async loadSettings() {
		const loaded = await this.loadData();
		this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded);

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
		this.setPlaceholder("选择要加入阅读库的笔记");
	}

	getItems(): TFile[] {
		return this.files;
	}

	getItemText(file: TFile): string {
		return file.path;
	}

	async onChooseItem(file: TFile): Promise<void> {
		const added = await this.plugin.addNoteToLibrary(file);
		new Notice(added ? `已加入阅读库:${file.basename}` : "已在阅读库中");
		const view = await this.plugin.activateLibraryView();
		await view?.refresh();
	}
}
