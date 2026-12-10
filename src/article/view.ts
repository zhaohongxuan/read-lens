// 整篇文章分析:双栏精读视图(MarginNote 式)。
//
// 布局:左右两栏放在**同一个滚动容器**里 —— 因此不需要做滚动同步。
//   左栏:渲染后的原文,重点词/难点句用 <mark> 高亮
//   右栏:讲解卡片,绝对定位到锚点的 y 坐标
//   SVG 覆盖层:从高亮右缘到卡片左缘的贝塞尔连线
//
// 纯逻辑(偏移量计算、卡片排布、连线路径)都在 article/domtext.ts 里,可单测;
// 本文件只做 DOM 操作与 Obsidian API 交互。

import {
	ButtonComponent,
	ItemView,
	MarkdownRenderer,
	Menu,
	Modal,
	Notice,
	setIcon,
	TFile,
	WorkspaceLeaf,
	type ViewStateResult,
} from "obsidian";
import type ReadLensPlugin from "../main";
import type { Chunk } from "./chunk";
import type { ArticleVocab } from "./prompt";
import type { DictEntry } from "../dict";
import { isMastered } from "../library/mastered";
import { createSpeakButton } from "../speak-button";
import {
	layoutGroups,
	MAX_CHILDREN_SHOWN,
} from "./tree";
import { formatAddedAt } from "../library/index";
import { bodyHasHeading, extractMeta } from "../library/meta";
import {
	emptyStore,
	findChunk,
	mergeChunks,
	pendingHashes,
	addManualWord,
	removeWord,
	isRemoved,
	removeQuote,
	isQuoteRemoved,
	addManualQuote,
	updateManualQuote,
	removeManualQuote,
	mergeVocab,
	quoteKey,
	setSummary,
	isSummaryFresh,
	type ArticleStore,
	type ArticleSummary,
	type ChunkResult,
} from "./store";
import { locateQuote } from "./anchor";
import { sentenceAround } from "../vocab/context";
import { examLabels } from "../popover";
import {
	buildTextIndex,
	planWrap,
	trimRange,
	dropOverlapping,
	unionBoxes,
	connectorPath,
	connectorPathVertical,
	revealScrollTop,
	type TextIndex,
	type Box,
} from "./domtext";

import { VIEW_TYPE_ARTICLE, VIEW_TYPE_LIBRARY } from "../view-types";
export { VIEW_TYPE_ARTICLE };

/** 一个锚点 = 左栏高亮 + 右栏卡片 + 连线。 */
interface Anchor {
	id: string;
	kind: "difficult" | "vocab";
	/** 难点:原文片段;词汇:词形 */
	text: string;
	/** 讲解(难点) */
	explain?: string;
	/** 翻译(手动添加的句子才有) */
	translation?: string;
	/** 用户手动添加(选中句子后手动分析)—— 卡片上标「手动添加」 */
	manual?: boolean;
	/** 词汇条目 */
	vocab?: ArticleVocab;
	/** 左栏高亮元素(可能多个) */
	marks: HTMLElement[];
	/** 右栏卡片 */
	card: HTMLElement | null;
	/** 连线 */
	path: SVGPathElement | null;
	/** 锚点在容器内的几何(每次重排更新) */
	geom: { right: number; centerY: number; top: number } | null;
	/** 锚点在 plain 里的区间(用于避免与后加入的高亮重叠) */
	range?: { start: number; end: number };
	/** 重新定位已尝试次数(防止死循环) */
	reanchorTries?: number;
	/** 父锚点 id(句中词:挂在所属难点句上,渲染在第二列) */
	parentId?: string;
	/** 该父锚点的子项是否已展开(超过 3 个时折叠) */
	expanded?: boolean;
	/** 「展开其余 N 个 / 收起」按钮(需要参与定位) */
	toggleEl?: HTMLElement | null;
	/** 被搜索过滤隐藏 */
	hidden?: boolean;
	/** 包裹不了高亮时的兜底定位(文本节点 + 节点内偏移) */
	domRange?: { node: Text; start: number; end: number } | null;
}

const BLOCK_TAGS = new Set([
	"P", "LI", "H1", "H2", "H3", "H4", "H5", "H6",
	"BLOCKQUOTE", "TD", "TH", "PRE", "DIV", "SECTION", "ARTICLE",
]);

/** 卡片比原文锚点上移的像素数,让卡片视觉上贴近对应的句子。 */
const CARD_ANCHOR_LIFT = 40;
/** 摘要卡片与下面第一张讲解卡片的间距。 */
const SUMMARY_GAP = 16;
/** 阅读速度估算(词/分钟),用于摘要卡片的「约 N 分钟」。 */
const READING_WPM = 200;
/**
 * 点击高亮后延迟这么久才滚动:双击选词时第二次点击会先到,滚动必须让路,
 * 否则正文会在鼠标底下跳走、选不中词(实测会打断「双击查词」)。
 */
const REVEAL_DELAY_MS = 220;

/** CSS Custom Highlight API 的最小类型(lib.dom 版本不一定带)。 */
interface LocateHighlightRegistry {
	set(name: string, h: unknown): void;
	delete(name: string): boolean;
}

export class ArticleView extends ItemView {
	private plugin: ReadLensPlugin;

	private crumbEl!: HTMLElement;
	private crumbTitleEl!: HTMLElement;
	private toolbarEl!: HTMLElement;
	private cancelBtn!: HTMLButtonElement;
	/** 主操作按钮:随文章状态在「分析本文 / 重新分析」之间切换,分析进行中隐藏 */
	private analyzeBtn!: HTMLButtonElement;
	/** 主操作旁边的下拉(其余分析操作) */
	private analyzeMenuBtn!: HTMLButtonElement;
	private statusEl!: HTMLElement;
	private addedEl!: HTMLElement;
	private scrollEl!: HTMLElement;
	private innerEl!: HTMLElement;
	private leftEl!: HTMLElement;
	private rightEl!: HTMLElement;
	private svgEl!: SVGSVGElement;

	private sourcePath = "";
	private markdown = "";
	private chunks: Chunk[] = [];
	/** 侧车缓存(已落盘的分析结果) */
	private store: ArticleStore | null = null;
	/** 弱高亮元素(本地词典标注,无卡片无连线) */
	private weakMarks: HTMLElement[] = [];
	/** 被点击固定的卡片 id(鼠标移开也保持高亮) */
	private pinnedId: string | null = null;
	/** 已绑定过联动事件的高亮元素(重建高亮后避免重复绑定) */
	private boundMarks = new WeakSet<HTMLElement>();
	/** 借用来定位的高亮元素(属于别的锚点,不能抢它的事件) */
	private borrowedMarks = new WeakSet<HTMLElement>();
	/** 等待执行的「滚到卡片」定时器,以及它对应的锚点 id */
	private revealTimer: number | null = null;
	private revealId: string | null = null;

	// ---- 搜索 ----
	private searchBarEl!: HTMLElement;
	private searchInputEl!: HTMLInputElement;
	private searchCountEl!: HTMLElement;
	private searchDefEl!: HTMLElement;
	/** 当前搜索命中的卡片锚点(按文中顺序) */
	private searchHits: Anchor[] = [];
	private searchPos = -1;
	private searchTimer: number | null = null;
	/** 搜索栏是否展开 */
	private searchVisible = false;
	/** 生词本里已有的词(小写),用于卡片显示「已添加」 */
	private canvasWords = new Set<string>();
	/** 已掌握的词(生词本里阶段为已掌握):这些词不出卡片、不做高亮 */
	private mastered = new Set<string>();
	private anchors: Anchor[] = [];
	private anchorSeq = 0;
	private abort: AbortController | null = null;
	private running = false;
	/**
	 * 分析轮次编号:开始分析 / 打开文章 / 取消 / 关闭视图都会 +1。
	 * 回调里对不上就说明这一轮已过期(关了视图、换了文章、被取消),不能再动界面和当前 store。
	 */
	private runSeq = 0;
	private resizeObs: ResizeObserver | null = null;
	/** 弱高亮开关(A4) */
	private weakOn = true;
	/** 渲染缓存结果时是否跳过重点词(「只重选重点词」用:先不画旧词卡) */
	private skipVocab = false;
	/** onOpen 之前就收到的恢复路径(setState 可能早于 onOpen 完成) */
	private pendingSourcePath: string | null = null;

	// ---- 摘要卡片(右栏顶部) ----
	private summaryEl: HTMLElement | null = null;
	private summaryMetaEl: HTMLElement | null = null;
	/** 摘要收起(只留一句话概括);整个会话内对所有文章生效 */
	private summaryCollapsed = false;
	/** 正在生成摘要的文章路径(切换文章后丢弃旧结果) */
	private summarizingPath: string | null = null;
	private summaryError: string | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: ReadLensPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TYPE_ARTICLE;
	}
	getDisplayText(): string {
		return this.sourcePath ? `精读:${this.sourcePath.split("/").pop()}` : "ReadLens 精读";
	}
	getIcon(): string {
		return "book-open";
	}

	async onOpen(): Promise<void> {
		const root = this.contentEl;
		root.empty();
		root.addClass("read-lens-article");

		// 单行头部:左侧面包屑,中间状态,右侧操作(全部带文字)
		const header = root.createDiv({ cls: "read-lens-article__header" });

		const backBtn = this.iconBtn(header, "library", "", "", "返回阅读库");
		backBtn.addEventListener("click", () => this.goLibrary());
		// 分隔符用 › 箭头(面包屑的常见写法),比斜杠柔和
		setIcon(header.createSpan({ cls: "read-lens-article__crumb-sep" }), "chevron-right");

		// 标题区:标题 + 打开本地笔记 + 加入时间 + 状态。
		// 整组和右侧工具条按中线对齐;组内字号不同的文字按基线对齐(按中线会一高一低)。
		const crumb = header.createDiv({ cls: "read-lens-article__heading" });
		this.crumbTitleEl = crumb.createSpan({ cls: "read-lens-article__crumb-title" });
		this.crumbTitleEl.setText("未打开文章");
		const noteBtn = this.iconBtn(crumb, "file-text", "", "", "打开本地笔记");
		noteBtn.addEventListener("click", () => {
			void this.openNote();
		});
		this.addedEl = crumb.createSpan({ cls: "read-lens-article__added" });
		this.statusEl = crumb.createDiv({ cls: "read-lens-article__status" });

		const actions = header.createDiv({ cls: "read-lens-article__actions" });

		// 搜索单词
		const searchBtn = this.iconBtn(actions, "search", "搜索", "", "搜索单词");
		searchBtn.addEventListener("click", () => this.toggleSearch());

		// 主操作:一个按钮,随文章状态变 —— 还有缺块「分析本文」/ 已全部分析「重新分析」/ 进行中「取消」
		this.analyzeBtn = this.iconBtn(actions, "sparkles", "分析本文", "read-lens-btn--accent");
		this.analyzeBtn.addEventListener("click", () => {
			// 重新分析会覆盖已有结果,先二次确认
			if (this.isFullyAnalyzed()) {
				this.confirmReanalyze();
				return;
			}
			void this.runAnalysis(false);
		});

		// 弱高亮开关(开启时强调色)
		const weakToggle = this.iconBtn(
			actions,
			"highlighter",
			"弱高亮",
			"",
			"弱高亮:用本地词典标出较难的词(不耗 AI)"
		);
		weakToggle.toggleClass("is-on", this.plugin.settings.articleWeakHighlight);
		weakToggle.addEventListener("click", () => {
			void this.toggleWeakHighlight(weakToggle);
		});

		// 更多(下拉):其余分析操作,放在工具条最后
		this.analyzeMenuBtn = this.iconBtn(actions, "chevron-down", "", "read-lens-btn--icon", "更多分析操作");
		this.analyzeMenuBtn.addEventListener("click", (ev) => {
			const menu = new Menu();
			menu.addItem((item) =>
				item
					.setTitle("按词汇水平重选重点词")
					.setIcon("list-filter")
					.onClick(() => {
						void this.reanalyzeVocab();
					})
			);
			menu.showAtMouseEvent(ev);
		});

		// 取消只在分析进行中出现,平时完全隐藏
		this.cancelBtn = this.iconBtn(actions, "x", "取消", "read-lens-btn--llm");
		this.cancelBtn.addClass("read-lens-hidden");
		this.cancelBtn.addEventListener("click", () => this.cancel());

		// 生词本入口(纯图标,放在工具条最右)
		const vocabBtn = this.iconBtn(actions, "bookmark", "", "", "打开生词本");
		vocabBtn.addEventListener("click", () => {
			void this.plugin.activateVocabView();
		});

		// 搜索栏(默认隐藏)
		this.searchBarEl = root.createDiv({ cls: "read-lens-al-search" });
		this.searchBarEl.addClass("read-lens-hidden");
		const sIcon = this.searchBarEl.createSpan({ cls: "read-lens-btn__icon" });
		setIcon(sIcon, "search");
		this.searchInputEl = this.searchBarEl.createEl("input", {
			cls: "read-lens-al-search__input",
			attr: { type: "text", placeholder: "搜索单词卡片…" },
		});
		this.searchCountEl = this.searchBarEl.createSpan({ cls: "read-lens-al-search__count" });
		this.searchDefEl = this.searchBarEl.createSpan({ cls: "read-lens-al-search__def" });
		const prevBtn = this.iconBtn(this.searchBarEl, "chevron-up", "", "", "上一个匹配");
		prevBtn.addEventListener("click", () => this.gotoMatch(-1));
		const nextBtn = this.iconBtn(this.searchBarEl, "chevron-down", "", "", "下一个匹配");
		nextBtn.addEventListener("click", () => this.gotoMatch(1));
		const closeBtn = this.iconBtn(this.searchBarEl, "x", "", "", "关闭搜索");
		closeBtn.addEventListener("click", () => this.toggleSearch(false));

		this.searchInputEl.addEventListener("input", () => {
			if (this.searchTimer) window.clearTimeout(this.searchTimer);
			this.searchTimer = window.setTimeout(() => {
				void this.runSearch(this.searchInputEl.value);
			}, 200);
		});
		this.searchInputEl.addEventListener("keydown", (ev) => {
			if (ev.key === "Enter") {
				ev.preventDefault();
				this.gotoMatch(ev.shiftKey ? -1 : 1);
			} else if (ev.key === "Escape") {
				this.toggleSearch(false);
			}
		});

		this.scrollEl = root.createDiv({ cls: "read-lens-article__scroll" });
		this.innerEl = this.scrollEl.createDiv({ cls: "read-lens-article__inner" });
		this.leftEl = this.innerEl.createDiv({ cls: "read-lens-article__left markdown-rendered" });
		this.rightEl = this.innerEl.createDiv({ cls: "read-lens-article__right" });
		this.svgEl = createSvg("svg");
		this.svgEl.addClass("read-lens-article__lines");
		this.innerEl.appendChild(this.svgEl);

		// 选中单词 -> 右键 -> 加入重点词汇 / 加入生词本
		this.registerDomEvent(this.leftEl, "contextmenu", (ev) => {
			void this.onArticleContextMenu(ev);
		});

		this.applyHighlightTheme();

		this.resizeObs = new ResizeObserver(() => this.relayout());
		this.resizeObs.observe(this.innerEl);

		this.renderEmpty();

		// 布局恢复:setState 可能早于 onOpen 完成,那时路径先存着,这里补上
		if (this.pendingSourcePath) {
			const path = this.pendingSourcePath;
			this.pendingSourcePath = null;
			await this.restoreArticle(path);
		}
	}

	/**
	 * 视图状态:把当前文章路径存进工作区布局。
	 * 不实现的话,重载/重启后 Obsidian 只能恢复出一个空的精读视图(踩过)。
	 */
	getState(): Record<string, unknown> {
		return { ...super.getState(), sourcePath: this.sourcePath };
	}

	/** 布局恢复:按保存的路径重新打开文章。 */
	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		await super.setState(state, result);
		const path = (state as { sourcePath?: unknown } | null)?.sourcePath;
		if (typeof path !== "string" || !path) return;
		if (!this.leftEl) {
			// DOM 还没建好(onOpen 未完成) -> 交给 onOpen 收尾
			this.pendingSourcePath = path;
			return;
		}
		await this.restoreArticle(path);
	}

	/** 按路径恢复文章;文件已不存在(被改名/删除)则保持空态。 */
	private async restoreArticle(path: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return;
		try {
			await this.openArticle(file);
		} catch (e) {
			new Notice(`ReadLens:恢复文章失败:${(e as Error).message || e}`);
		}
	}

	async onClose(): Promise<void> {
		this.cancel();
		this.cancelReveal();
		this.resizeObs?.disconnect();
		this.resizeObs = null;
	}

	/** 卡片上的小图标按钮(纯图标 + 提示)。 */
	private iconAction(
		parent: HTMLElement,
		icon: string,
		tooltip: string,
		extraCls = ""
	): HTMLButtonElement {
		const btn = parent.createEl("button", {
			cls: `read-lens-iconbtn ${extraCls}`.trim(),
			attr: { "aria-label": tooltip, title: tooltip },
		});
		setIcon(btn.createSpan({ cls: "read-lens-btn__icon" }), icon);
		return btn;
	}

	/**
	 * 创建带图标的按钮。
	 * @param iconAfter 图标放在文字之后(用于「下一篇」这类方向按钮)
	 */
	/**
	 * 创建带图标的按钮。
	 * @param text 文字;传空字符串则为纯图标按钮(用 title 做提示)
	 * @param extraCls 附加 class
	 */
	private iconBtn(
		parent: HTMLElement,
		icon: string,
		text: string,
		extraCls = "",
		tooltip?: string
	): HTMLButtonElement {
		const iconOnly = !text;
		const btn = parent.createEl("button", {
			cls: `read-lens-btn ${iconOnly ? "read-lens-btn--icon" : ""} ${extraCls}`.trim(),
		});
		const iconSpan = btn.createSpan({ cls: "read-lens-btn__icon" });
		setIcon(iconSpan, icon);
		if (!iconOnly) {
			btn.createSpan({ cls: "read-lens-btn__text", text });
		}
		const tip = tooltip ?? text;
		if (tip) {
			btn.setAttribute("title", tip);
			btn.setAttribute("aria-label", tip);
		}
		return btn;
	}

	/** 只改按钮文字,保留图标。 */
	private setBtnText(btn: HTMLButtonElement, text: string): void {
		const t = btn.querySelector(".read-lens-btn__text");
		if (t) t.textContent = text;
		else btn.setText(text);
	}

	// ------------------------------------------------------------------ 搜索(单词卡片列表)

	/** 显示/隐藏搜索栏。 */
	toggleSearch(show?: boolean): void {
		const next = show ?? !this.searchVisible;
		this.searchVisible = next;
		this.searchBarEl.toggleClass("read-lens-hidden", !next);
		if (next) {
			this.searchInputEl.focus();
			this.searchInputEl.select();
		} else {
			this.clearSearch();
		}
	}

	/** 清除过滤,恢复全部单词卡片。 */
	clearSearch(): void {
		let changed = false;
		for (const a of this.anchors) {
			if (a.kind !== "vocab" || !a.hidden) continue;
			a.hidden = false;
			if (a.card) a.card.removeClass("read-lens-hidden");
			changed = true;
		}
		this.searchHits = [];
		this.searchPos = -1;
		this.searchCountEl.setText("");
		this.searchDefEl?.setText("");
		if (changed) this.relayout();
	}

	/**
	 * 在**单词卡片列表**里搜索:只保留匹配的词卡片(按词形或释义匹配),其余隐藏。
	 * 难点句卡片不受影响。
	 */
	async runSearch(query: string): Promise<void> {
		// 先恢复上一次的结果
		for (const a of this.anchors) {
			if (a.kind !== "vocab") continue;
			a.hidden = false;
			if (a.card) a.card.setCssProps({ display: "" });
		}

		const q = query.trim().toLowerCase();
		if (!q) {
			this.searchHits = [];
			this.searchPos = -1;
			this.searchCountEl.setText("");
			this.searchDefEl?.setText("");
			this.relayout();
			return;
		}

		const hits: Anchor[] = [];
		let total = 0;
		for (const a of this.anchors) {
			if (a.kind !== "vocab") continue;
			total++;
			const word = (a.vocab?.word ?? a.text).toLowerCase();
			const meaning = (a.vocab?.meaning ?? "").toLowerCase();
			const reason = (a.vocab?.reason ?? "").toLowerCase();
			const match = word.includes(q) || meaning.includes(q) || reason.includes(q);
			a.hidden = !match;
			if (a.card) a.card.toggleClass("read-lens-hidden", !match);
			if (!match && a.path) {
				a.path.remove();
				a.path = null;
			}
			if (match) hits.push(a);
		}

		this.searchHits = hits;
		this.searchPos = -1;
		this.searchCountEl.setText(hits.length > 0 ? `${hits.length} / ${total}` : `0 / ${total}`);
		this.relayout();
		if (hits.length > 0) this.gotoMatch(0);

		// 顺带显示该词的本地词典释义(查不到就算了)
		try {
			const entry = await this.plugin.lookupWord(q);
			if (entry && this.searchDefEl) {
				const parts: string[] = [];
				if (entry.phonetic) parts.push(`/${entry.phonetic}/`);
				if (entry.translation) parts.push(entry.translation);
				this.searchDefEl.setText(parts.join("  "));
			} else if (this.searchDefEl) {
				this.searchDefEl.setText("");
			}
		} catch {
			/* 忽略 */
		}
	}

	/** 在匹配的卡片间跳转(并固定选中当前这张)。 */
	gotoMatch(delta: number): void {
		const n = this.searchHits.length;
		if (n === 0) return;
		if (this.searchPos < 0) this.searchPos = 0;
		else this.searchPos = (this.searchPos + delta + n) % n;
		const a = this.searchHits[this.searchPos];
		a.card?.scrollIntoView({ block: "center", behavior: "smooth" });
		// 固定选中,便于对照正文高亮
		if (this.pinnedId !== a.id) {
			if (this.pinnedId) this.setActive(this.pinnedId, false);
			this.pinnedId = a.id;
			this.setActive(a.id, true);
		}
		this.searchCountEl.setText(`${this.searchPos + 1} / ${n}`);
	}

	/** 点击卡片:固定/取消固定选中(选中时整张卡片高亮,鼠标移开也保持)。 */
	private togglePin(id: string): void {
		const prev = this.pinnedId;
		if (prev === id) {
			this.pinnedId = null;
			this.setActive(id, false);
			return;
		}
		if (prev) this.setActive(prev, false);
		this.pinnedId = id;
		this.setActive(id, true);
	}

	/** 切换弱高亮开关并重画。 */
	private async toggleWeakHighlight(btn: HTMLElement): Promise<void> {
		const next = !this.plugin.settings.articleWeakHighlight;
		this.plugin.settings.articleWeakHighlight = next;
		await this.plugin.saveSettings();
		btn.toggleClass("is-on", next);
		await this.applyWeakHighlight();
	}

	/** 把词加入 Canvas 生词本(带上原句作为上下文),并把按钮置为已添加。 */
	private async addWordToCanvas(
		a: Anchor,
		btn: HTMLElement,
		wordKey: string
	): Promise<void> {
		const v = a.vocab;
		if (!v) return;
		if (this.canvasWords.has(wordKey)) {
			new Notice(`${wordKey} 已在生词本里`);
			return;
		}
		await this.plugin.addArticleWordToCanvas(
			v,
			this.sourcePath,
			this.sentenceForAnchor(a)
		);
		this.canvasWords.add(wordKey);
		const iconSpan = btn.querySelector(".read-lens-btn__icon");
		if (iconSpan) setIcon(iconSpan as HTMLElement, "check");
		btn.addClass("is-added");
	}

	/** 取某个锚点(词)所在的原句,作为生词本的上下文。 */
	private sentenceForAnchor(a: Anchor): string | undefined {
		const index = this.buildIndex();
		if (a.range) {
			const s = sentenceAround(index.plain, a.range.start, a.range.end);
			if (s) return s;
		}
		return this.sentenceForWord(index.plain, a.text);
	}

	/** 在全文里找某个词所在的原句(没有区间时用)。 */
	private sentenceForWord(plain: string, word: string): string | undefined {
		const re = new RegExp(`\\b${escapeRegExp(word)}(?:s|es|ed|ing|d)?\\b`, "i");
		const m = re.exec(plain);
		if (!m) return undefined;
		return sentenceAround(plain, m.index, m.index + m[0].length) || undefined;
	}

	/** 按设置应用单词高亮主题(整词高亮 / 下划线)。 */
	applyHighlightTheme(): void {
		const style = this.plugin.settings.vocabHighlightStyle ?? "fill";
		this.contentEl.toggleClass("read-lens-article--hl-fill", style === "fill");
		this.contentEl.toggleClass("read-lens-article--hl-underline", style === "underline");
		this.contentEl.toggleClass("read-lens-article--hl-dashed", style === "dashed");
	}

	// ------------------------------------------------------------------ 入口

	/** 当前打开的文章路径(空 = 还没打开)。 */
	get currentPath(): string {
		return this.sourcePath;
	}

	/**
	 * 在左栏原文里定位一句话(生词本「定位原句」双链用):滚到屏幕中间并短暂高亮。
	 * 先精确匹配,再 LCS 模糊匹配(原文改过几个词也能找到)。返回是否找到。
	 */
	locateText(q: string): boolean {
		const quote = q.trim();
		if (!quote) return false;
		const index = this.buildIndex();
		const hit = locateQuote(index.plain, quote, { minScore: 0.6 });
		if (!hit) return false;
		const r = trimRange(index.plain, hit.start, hit.end);
		const plan = planWrap(index, r.start, r.end);
		if (plan.length === 0) return false;

		const doc = this.leftEl.doc;
		const range = doc.createRange();
		range.setStart(plan[0].node, plan[0].from);
		range.setEnd(plan[plan.length - 1].node, plan[plan.length - 1].to);

		// 滚动:以句子的第一个文本节点所在元素为准
		const anchorEl = plan[0].node.parentElement;
		anchorEl?.scrollIntoView({ block: "center", behavior: "smooth" });

		// 高亮:优先用 CSS Custom Highlight API(不改 DOM,不会破坏已有 <mark> 与锚点);不支持就闪一下整段
		const reg = (this.leftEl.win as unknown as { CSS?: { highlights?: LocateHighlightRegistry } }).CSS?.highlights;
		const HighlightCtor = (this.leftEl.win as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
		if (reg && HighlightCtor) {
			reg.set("read-lens-locate", new HighlightCtor(range));
			window.setTimeout(() => reg.delete("read-lens-locate"), 3500);
		} else {
			let block: Element | null = anchorEl;
			while (block && block !== this.leftEl && !BLOCK_TAGS.has(block.tagName)) block = block.parentElement;
			if (block && block !== this.leftEl) {
				block.addClass("read-lens-locate-flash");
				window.setTimeout(() => block?.removeClass("read-lens-locate-flash"), 3500);
			}
		}
		return true;
	}

	/** 打开某篇笔记做精读:渲染原文,并尽量从侧车缓存恢复结果。 */
	async openArticle(file: TFile): Promise<void> {
		// 上一篇文章如果还在分析:让它失效,否则它的回调会写进这篇文章的侧车
		this.invalidateRun();
		this.sourcePath = file.path;
		// 让 Obsidian 把新路径存进布局(否则重载后恢复的还是旧文章)
		void this.app.workspace.requestSaveLayout();
		this.updateBreadcrumb(file.basename);
		this.applyHighlightTheme();
		void this.updateAddedAt();
		// 「已添加」状态以生词本为准,重开文章后不会丢
		this.canvasWords = await this.plugin.getCanvasWords();
		this.mastered = await this.plugin.loadMastered();
		this.markdown = await this.plugin.readNote(file);
		this.clearResults();
		await this.renderArticle(file);

		this.chunks = this.plugin.planChunks(this.markdown);
		this.store = await this.plugin.loadArticleStore(this.sourcePath);
		this.summaryError = null;
		this.renderSummary();
		const model = this.plugin.settings.llmModel;
		const hashes = this.chunks.map((c) => c.hash);
		const pending = pendingHashes(this.store, hashes, model);
		const cached = this.chunks.length - pending.length;
		this.refreshAnalyzeButton();

		// 先把命中缓存的块渲染出来(零成本)
		// 手动添加的句子排在最前:这样 LLM 的重点词落在句内时会挂到它下面,而不是重复高亮
		this.applyManualQuotes();
		this.applyCached();
		await this.applyManualVocabEnriched();

		if (this.chunks.length === 0) {
			this.setStatus("没有可分析的英文内容");
		} else if (pending.length === 0) {
			this.setStatus(
				`已从缓存加载:${this.chunks.length} 块,${this.countAnchors()} 条讲解`
			);
		} else if (cached > 0) {
			this.setStatus(
				`缓存命中 ${cached}/${this.chunks.length} 块,还有 ${pending.length} 块待分析 —— 点「分析本文」`
			);
		} else {
			this.setStatus(
				`共 ${this.plugin.countWords(this.markdown)} 词 / ${this.chunks.length} 块 —— 点「分析本文」开始`
			);
		}
	}

	/** 把侧车里命中当前分块哈希的结果渲染出来。 */
	private applyCached(): void {
		if (!this.store) return;
		for (const c of this.chunks) {
			const r = findChunk(this.store, c.hash);
			if (r) this.applyChunkResult(r);
		}
	}

	private countAnchors(): number {
		return this.anchors.length;
	}

	/** 显示该文章加入阅读库的时间(不在库里则隐藏)。 */
	private async updateAddedAt(): Promise<void> {
		if (!this.addedEl) return;
		const lib = await this.plugin.loadLibrary();
		const item = lib.items.find((it) => it.path === this.sourcePath);
		const added = formatAddedAt(item?.addedAt);
		this.addedEl.setText(added ? `加入于 ${added}` : "");
	}

	/** 更新面包屑标题。 */
	private updateBreadcrumb(title: string): void {
		this.crumbTitleEl?.setText(title || "未命名");
	}

	/** 在新标签页打开当前文章对应的本地笔记(方便直接编辑)。 */
	private async openNote(): Promise<void> {
		const file = this.sourcePath
			? this.app.vault.getAbstractFileByPath(this.sourcePath)
			: null;
		if (!(file instanceof TFile)) {
			new Notice("ReadLens:还没有打开文章");
			return;
		}
		await this.app.workspace.getLeaf("tab").openFile(file);
	}

	/** 返回阅读库(同一 leaf 内切换,保持「一个视图」的连贯感)。 */
	goLibrary(): void {
		void this.leaf.setViewState({ type: VIEW_TYPE_LIBRARY, active: true });
	}


	/** 重新渲染左栏原文。 */
	private async renderArticle(file?: TFile): Promise<void> {
		this.leftEl.empty();
		await MarkdownRenderer.render(
			this.app,
			this.markdown,
			this.leftEl,
			this.sourcePath,
			this
		);
		if (file) this.renderArticleMeta(file);
	}

	/**
	 * 正文顶部补一段文章信息:标题 + 作者 / 时间 / 来源 / 篇幅。
	 * 正文里已经有同名标题时不重复渲染标题。
	 */
	private renderArticleMeta(file: TFile): void {
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
		const meta = extractMeta(this.markdown, { path: file.path, frontmatter: fm });
		const words = this.plugin.countWords(this.markdown);
		const minutes = Math.max(1, Math.round(words / READING_WPM));

		const head = createDiv({ cls: "read-lens-article__meta" });
		if (!bodyHasHeading(this.markdown, meta.title)) {
			head.createDiv({
				cls: "read-lens-article__meta-title",
				text: meta.title,
				attr: { role: "heading", "aria-level": "1" },
			});
		}
		const line = head.createDiv({ cls: "read-lens-article__meta-line" });
		// 每项前面一个单色图标(跟文字同色)
		const item = (icon: string, text: string): void => {
			const it = line.createSpan({ cls: "read-lens-article__meta-item" });
			setIcon(it.createSpan({ cls: "read-lens-article__meta-icon" }), icon);
			it.createSpan({ text });
		};
		if (meta.author) item("user", meta.author);
		if (meta.published) item("calendar", `发布于 ${shortDate(meta.published)}`);
		item("file-text", `${words.toLocaleString("en-US")} 词`);
		item("clock", `约 ${minutes} 分钟`);
		if (meta.source) {
			const url = meta.source.trim();
			if (/^https?:\/\//i.test(url)) {
				const it = line.createSpan({ cls: "read-lens-article__meta-item" });
				setIcon(it.createSpan({ cls: "read-lens-article__meta-icon" }), "external-link");
				const link = it.createEl("a", {
					cls: "read-lens-article__meta-link",
					attr: { href: url, title: url },
				});
				link.setText(`来源 ${hostOf(url)}`);
				link.addEventListener("click", (ev) => {
					ev.preventDefault();
					ev.stopPropagation();
					// openExternalUrl 不在旧版类型声明里,做特性检测;没有就交给 Obsidian 默认的链接处理
					const open = (this.app as { openExternalUrl?: (u: string) => void }).openExternalUrl;
					if (typeof open === "function") open.call(this.app, url);
				});
			} else {
				item("link", `来源 ${url}`);
			}
		}
		this.leftEl.insertBefore(head, this.leftEl.firstChild);
	}

	private renderEmpty(): void {
		this.leftEl.empty();
		this.leftEl.createDiv({ cls: "read-lens-sidebar__empty" }).setText(
			"用命令「ReadLens:分析整篇文章」打开一篇笔记开始精读。打开后选中句子右键,可单独分析这一句。"
		);
	}

	// ------------------------------------------------------------------ 分析

	/**
	 * 分析本文。行为:
	 *   - 只分析侧车里**缺失**的分块(按哈希判断),已缓存的直接复用
	 *   - 每块完成立刻渲染并**写盘**,中途取消也不丢已完成的块
	 *   - force=true 时清空缓存全部重算
	 */
	async runAnalysis(force = false): Promise<void> {
		if (this.running) return;
		if (!this.markdown) {
			new Notice("ReadLens:请先用命令打开一篇笔记");
			return;
		}
		const limit = this.plugin.settings.articleMaxWords ?? 20000;
		const words = this.plugin.countWords(this.markdown);
		if (words > limit) {
			new Notice(`ReadLens:文章 ${words} 词,超过上限 ${limit} 词,请拆分后再试`);
			return;
		}

		const runId = ++this.runSeq;
		const runPath = this.sourcePath;
		const runContentHash = this.plugin.hashMarkdown(this.markdown);
		this.running = true;
		this.abort = new AbortController();
		this.refreshAnalyzeButton();
		this.clearResults();

		const model = this.plugin.settings.llmModel;
		this.chunks = this.plugin.planChunks(this.markdown);
		const allHashes = this.chunks.map((c) => c.hash);
		if (this.chunks.length === 0) {
			this.setStatus("没有可分析的英文内容");
			this.running = false;
			this.abort = null;
			this.refreshAnalyzeButton();
			return;
		}

		// 读缓存(force 时丢弃分块结果,但**保留用户手动添加/删除的记录** ——
		// 否则「重新分析」会把手动词、手动句子、已删除项一起清掉)
		if (force) {
			const prev =
				this.store ?? (await this.plugin.loadArticleStore(this.sourcePath));
			this.store = {
				...emptyStore(this.sourcePath, this.plugin.hashMarkdown(this.markdown), model),
				manualVocab: prev?.manualVocab,
				manualQuotes: prev?.manualQuotes,
				removedWords: prev?.removedWords,
				removedQuotes: prev?.removedQuotes,
			};
		} else if (!this.store || this.store.model !== model) {
			this.store =
				(await this.plugin.loadArticleStore(this.sourcePath)) ??
				emptyStore(this.sourcePath, this.plugin.hashMarkdown(this.markdown), model);
		}

		// 摘要:先画已有的;没有或已过期就先生成(LLM 串行排队,摘要排在第一个,先出全文概览)
		this.renderSummary();
		if (force || !isSummaryFresh(this.store, this.plugin.hashMarkdown(this.markdown), model)) {
			void this.generateSummary();
		}

		const pending = new Set(pendingHashes(this.store, allHashes, model));
		const todo = this.chunks.filter((c) => pending.has(c.hash));

		// 先渲染已缓存的块(手动句子最先,理由同 openArticle)
		this.applyManualQuotes();
		this.applyCached();
		await this.applyManualVocabEnriched();

		if (todo.length === 0) {
			await this.applyWeakHighlight();
			this.setStatus(`全部命中缓存:${this.chunks.length} 块,${this.countAnchors()} 条讲解`);
			this.running = false;
			this.abort = null;
			return;
		}

		const cachedCount = this.chunks.length - todo.length;
		let done = 0;

		try {
			await this.plugin.analyzeArticle(
				todo,
				{
					onChunkStart: () => undefined,
					onChunkDone: (_i, result) => {
						done++;
						if (runId !== this.runSeq) {
							// 这一轮已过期:不动界面,只把结果写回它所属文章的侧车
							void this.saveLateResult(runPath, runContentHash, result, allHashes, false);
							return;
						}
						this.applyChunkResult(result);
						this.setStatus(
							`分析中 ${done}/${todo.length}` +
								(cachedCount ? `(另有 ${cachedCount} 块走缓存)` : "") +
								` · 已出 ${this.countAnchors()} 条`
						);
						// 每块完成立刻合并 + 写盘,取消也不丢
						this.store = mergeChunks(this.store!, [result], allHashes);
						void this.plugin.saveArticleStore(this.store);
					},
					onChunkError: (i, msg) => {
						done++;
						if (runId !== this.runSeq) return;
						this.setStatus(`分析中 ${done}/${todo.length} · 第 ${i + 1} 块失败:${msg}`);
					},
				},
				this.abort.signal
			);
			if (runId !== this.runSeq) return; // 过期了:后面的界面更新都不做

			await this.applyWeakHighlight();
			const failed = (this.store?.chunks ?? []).filter((c) => c.error).length;
			this.setStatus(
				`完成:${this.chunks.length} 块,` +
					`${this.anchors.filter((a) => a.kind === "difficult").length} 处难点,` +
					`${this.anchors.filter((a) => a.kind === "vocab").length} 个重点词` +
					(failed ? `(${failed} 块失败,点「分析本文」可重试)` : "")
			);
		} catch (e) {
			if (runId === this.runSeq) this.setStatus(`分析失败:${(e as Error).message || e}`);
		} finally {
			// 过期的那一轮不要动新一轮的状态
			if (runId === this.runSeq) {
				this.running = false;
				this.abort = null;
				this.refreshAnalyzeButton();
			}
		}
	}

	cancel(): void {
		if (this.abort) {
			this.setStatus("已取消");
			this.invalidateRun();
		}
	}

	/**
	 * 让正在跑的那一轮失效:取消还没开始的块;已经在跑的块跑完后只写回它自己文章的侧车。
	 * 打开别的文章、取消、关闭视图时都要调用,否则旧回调会写进当前文章的侧车(踩过)。
	 */
	private invalidateRun(): void {
		this.runSeq++;
		this.abort?.abort();
		this.abort = null;
		this.running = false;
		this.refreshAnalyzeButton();
	}

	/** 二次确认:重新分析会全部重算并覆盖已有结果。 */
	private confirmReanalyze(): void {
		const modal = new Modal(this.app);
		modal.titleEl.setText("重新分析本文?");
		modal.contentEl.createEl("p", {
			text: "会重新分析全部段落,覆盖已有的讲解和重点词,并消耗 AI 额度。",
		});
		modal.contentEl.createEl("p", {
			text: "手动添加的句子和词、已删除的记录会保留。",
		});
		const row = modal.contentEl.createDiv({ cls: "read-lens-confirm__buttons" });
		new ButtonComponent(row).setButtonText("取消").onClick(() => modal.close());
		new ButtonComponent(row)
			.setButtonText("重新分析")
			.setCta()
			.onClick(() => {
				modal.close();
				void this.runAnalysis(true);
			});
		modal.open();
	}

	/** 是否所有分块都已分析(没有待分析 / 失败的块)。 */
	private isFullyAnalyzed(): boolean {
		if (!this.store || this.chunks.length === 0) return false;
		const model = this.plugin.settings.llmModel;
		return pendingHashes(this.store, this.chunks.map((c) => c.hash), model).length === 0;
	}

	/**
	 * 刷新主操作按钮:有缺块 →「分析本文」(强调色);全部已分析 →「重新分析」;进行中 → 只显示「取消」。
	 */
	private refreshAnalyzeButton(): void {
		if (!this.analyzeBtn || !this.cancelBtn) return;
		const running = this.running;
		this.analyzeBtn.toggleClass("read-lens-hidden", running);
		this.analyzeMenuBtn?.toggleClass("read-lens-hidden", running);
		this.cancelBtn.toggleClass("read-lens-hidden", !running);
		if (running) return;
		const done = this.isFullyAnalyzed();
		this.setBtnText(this.analyzeBtn, done ? "重新分析" : "分析本文");
		const iconSpan = this.analyzeBtn.querySelector(".read-lens-btn__icon");
		if (iconSpan) setIcon(iconSpan as HTMLElement, done ? "refresh-cw" : "sparkles");
		this.analyzeBtn.toggleClass("read-lens-btn--accent", !done);
		const tip = done
			? "重新分析本文(全部重算,会覆盖已有结果)"
			: "分析本文(只算还没分析的段落)";
		this.analyzeBtn.setAttribute("title", tip);
		this.analyzeBtn.setAttribute("aria-label", tip);
	}

	/**
	 * 过期的那一轮里,已经在跑的块跑完了:不动界面,按路径重新读盘,只把结果合并进它所属文章的侧车。
	 * 不依赖视图当前的 store,所以不会写错文章。
	 */
	private async saveLateResult(
		sourcePath: string,
		contentHash: string,
		result: ChunkResult,
		hashes: string[],
		vocabOnly: boolean
	): Promise<void> {
		try {
			const model = this.plugin.settings.llmModel;
			const store =
				(await this.plugin.loadArticleStore(sourcePath)) ??
				emptyStore(sourcePath, contentHash, model);
			const next = vocabOnly
				? mergeVocab(store, [result], hashes)
				: mergeChunks(store, [result], hashes);
			await this.plugin.saveArticleStore(next);
		} catch {
			/* 写盘失败不影响其它流程 */
		}
	}

	/**
	 * 按当前词汇水平**只重选重点词**(不动已缓存的难点句)。
	 * 词汇水平改了以后用:旧词卡是按旧水平挑的,重选一遍更准,也比重跑整篇便宜。
	 */
	async reanalyzeVocab(): Promise<void> {
		if (this.running) return;
		if (!this.markdown) {
			new Notice("ReadLens:请先用命令打开一篇笔记");
			return;
		}
		const level = this.plugin.settings.vocabLevel ?? 4000;
		const model = this.plugin.settings.llmModel;

		const runId = ++this.runSeq;
		const runPath = this.sourcePath;
		const runContentHash = this.plugin.hashMarkdown(this.markdown);
		this.running = true;
		this.abort = new AbortController();
		this.refreshAnalyzeButton();
		this.clearResults();

		this.chunks = this.plugin.planChunks(this.markdown);
		const allHashes = this.chunks.map((c) => c.hash);
		if (this.chunks.length === 0) {
			this.setStatus("没有可分析的英文内容");
			this.running = false;
			this.abort = null;
			this.refreshAnalyzeButton();
			return;
		}
		if (!this.store || this.store.model !== model) {
			this.store =
				(await this.plugin.loadArticleStore(this.sourcePath)) ??
				emptyStore(this.sourcePath, this.plugin.hashMarkdown(this.markdown), model);
		}

		this.renderSummary();
		// 难点句走缓存,重点词全部重选(缓存里的旧词卡先不画)
		this.skipVocab = true;
		this.applyManualQuotes();
		this.applyCached();
		await this.applyManualVocabEnriched();
		this.skipVocab = false;

		let done = 0;
		try {
			await this.plugin.analyzeArticle(
				this.chunks,
				{
					onChunkStart: () => undefined,
					onChunkDone: (_i, r) => {
						done++;
						if (runId !== this.runSeq) {
							void this.saveLateResult(runPath, runContentHash, r, allHashes, true);
							return;
						}
						this.applyVocabList(r.vocab);
						this.renderCards();
						this.relayout();
						this.setStatus(
							`按词汇水平 ${level} 重选重点词 ${done}/${this.chunks.length}` +
								` · 已出 ${this.anchors.filter((a) => a.kind === "vocab").length} 个`
						);
						this.store = mergeVocab(this.store!, [r], allHashes);
						void this.plugin.saveArticleStore(this.store);
					},
					onChunkError: (i, msg) => {
						done++;
						if (runId !== this.runSeq) return;
						this.setStatus(`重选重点词 ${done}/${this.chunks.length} · 第 ${i + 1} 块失败:${msg}`);
					},
				},
				this.abort.signal,
				true
			);
			if (runId !== this.runSeq) return;

			await this.applyWeakHighlight();
			this.setStatus(
				`重点词已按词汇水平 ${level} 重选:` +
					`${this.anchors.filter((a) => a.kind === "vocab").length} 个` +
					`(难点句沿用缓存)`
			);
		} catch (e) {
			if (runId === this.runSeq) this.setStatus(`重选失败:${(e as Error).message || e}`);
		} finally {
			if (runId === this.runSeq) {
				this.skipVocab = false;
				this.running = false;
				this.abort = null;
				this.refreshAnalyzeButton();
			}
		}
	}

	/** 清空连线图层(SVGElement 不一定有 Obsidian 的 empty() 扩展,这里用最原始的方式)。 */
	private clearSvg(): void {
		const svg = this.svgEl;
		if (!svg) return;
		while (svg.firstChild) svg.removeChild(svg.firstChild);
	}

	private setStatus(s: string): void {
		this.statusEl?.setText(s);
	}

	private clearResults(): void {
		this.cancelReveal();
		for (const a of this.anchors) {
			// 注意:不能直接 remove <mark>,那会把它包着的文本节点一起删掉。
			// 必须「解包」:把 mark 换成它自己的子节点,保留原文。
			for (const m of a.marks) {
				const parent = m.parentNode;
				if (!parent) continue;
				while (m.firstChild) parent.insertBefore(m.firstChild, m);
				parent.removeChild(m);
				parent.normalize(); // 合并被拆开的相邻文本节点
			}
			a.card?.remove();
			a.path?.remove();
		}
		// 弱高亮(无锚点 / 无卡片)
		for (const m of this.weakMarks) {
			const parent = m.parentNode;
			if (!parent) continue;
			while (m.firstChild) parent.insertBefore(m.firstChild, m);
			parent.removeChild(m);
			parent.normalize();
		}
		this.weakMarks = [];
		this.pinnedId = null;
		this.anchors = [];
		this.anchorSeq = 0;
		this.rightEl?.empty();
		this.summaryEl = null;
		this.summaryMetaEl = null;
		this.clearSvg();
		this.clearSearch();
	}

	// ------------------------------------------------------------------ 高亮

	/** 从左栏 DOM 抽文本索引(每次包裹后重建,保证偏移量有效)。 */
	private buildIndex(): TextIndex {
		const raw: { node: Text; text: string }[] = [];
		const blockStarts = new Set<number>();
		const walker = this.leftEl.doc.createTreeWalker(this.leftEl, NodeFilter.SHOW_TEXT);
		let lastBlock: Element | null = null;
		let n: Node | null;
		while ((n = walker.nextNode())) {
			const t = n as Text;
			// 顶部补的文章信息不算原文:不进文本索引,也就不会被定位 / 弱高亮
			if (t.parentElement?.closest(".read-lens-article__meta")) continue;
			let block: Element | null = t.parentElement;
			while (block && block !== this.leftEl && !BLOCK_TAGS.has(block.tagName)) {
				block = block.parentElement;
			}
			if (block !== lastBlock) {
				blockStarts.add(raw.length);
				lastBlock = block;
			}
			raw.push({ node: t, text: t.nodeValue ?? "" });
		}
		return buildTextIndex(raw, blockStarts);
	}

	/** 把一个分块的分析结果落到高亮与卡片上。 */
	private applyChunkResult(result: ChunkResult): void {
		// ---- 1) 难点句:先在未修改的索引上算出全部区间,再按起点降序包裹 ----
		// (splitText 会改变节点长度,边算边包会让后续锚点偏移失效)
		const index = this.buildIndex();
		type SentencePending = {
			id: string;
			start: number;
			end: number;
			anchor: Omit<Anchor, "marks" | "card" | "path" | "geom">;
		};
		const sentencePendings: SentencePending[] = [];
		for (const d of result.difficult) {
			if (isQuoteRemoved(this.store, d.quote)) continue;
			// 用户已手动分析过同一句 -> 以手动卡片为准,不重复出卡
			if (this.anchors.some((a) => a.manual && quoteKey(a.text) === quoteKey(d.quote))) continue;
			const hit = locateQuote(index.plain, d.quote, { minScore: 0.7 });
			if (!hit) continue; // 定位不到 -> 不高亮(卡片也不出,避免错配)
			const r = trimRange(index.plain, hit.start, hit.end);
			sentencePendings.push({
				id: `rl-a${++this.anchorSeq}`,
				start: r.start,
				end: r.end,
				anchor: {
					id: `rl-a${this.anchorSeq}`,
					kind: "difficult",
					text: d.quote,
					explain: d.explain,
					range: { start: r.start, end: r.end },
				},
			});
		}
		sentencePendings.sort((a, b) => b.start - a.start);
		for (const p of sentencePendings) {
			const marks = this.applyWrap(
				planWrap(index, p.start, p.end),
				"read-lens-al-hl read-lens-al-hl--strong",
				p.id
			);
			this.anchors.push({
				...p.anchor,
				marks,
				card: null,
				path: null,
				geom: null,
			});
		}

		// ---- 2) 重点词(「只重选重点词」时先跳过,避免旧词卡混进来) ----
		if (!this.skipVocab) this.applyVocabList(result.vocab);

		this.renderCards();
		this.relayout();
	}

	/**
	 * 把一批重点词落到高亮与卡片上(整篇分析 / 只重选重点词共用)。
	 * 每个词都重新建索引,依次尝试各出现位置,取第一个能测到的
	 * (第一次出现可能在不可见元素里 —— 笔记顶部属性区、折叠块等,那时测不到位置,
	 *  卡片会被丢到末尾、连线变兜底虚线;实测踩过)。
	 */
	private applyVocabList(vocab: ArticleVocab[]): void {
		for (const v of vocab) {
			if (isRemoved(this.store, v.word)) continue;
			if (isMastered(this.mastered, v.word)) continue; // 已掌握:不出卡片不高亮
			const w = v.word.toLowerCase();
			if (this.anchors.some((a) => a.kind === "vocab" && a.text.toLowerCase() === w)) {
				continue; // 已有同词卡片
			}
			const idx = this.buildIndex();
			const ranges = this.findOccurrences(idx, w);
			this.createVocabAnchorPreferMeasurable(w, v, idx, ranges);
		}
	}

	/** 按计划把文本节点包进 <mark>。 */
	private applyWrap(
		plan: { node: Text; from: number; to: number }[],
		cls: string,
		id: string
	): HTMLElement[] {
		const marks: HTMLElement[] = [];
		for (const p of plan) {
			let node = p.node;
			const parent = node.parentElement;
			if (!parent || parent.tagName === "MARK") continue; // 已被包过
			const len = node.nodeValue?.length ?? 0;
			// 防御:计划可能因先前的 splitText 而过期,钳制到节点实际长度,绝不越界
			const from = Math.max(0, Math.min(p.from, len));
			const to = Math.max(from, Math.min(p.to, len));
			if (to <= from) continue;
			if (to < len) node.splitText(to);
			if (from > 0) node = node.splitText(from);
			const mark = createEl("mark");
			mark.className = cls;
			mark.dataset.anchorId = id;
			node.parentNode?.insertBefore(mark, node);
			mark.appendChild(node);
			marks.push(mark);
		}
		return marks;
	}

	/**
	 * 弱高亮:用本地词典标注全文里够难的词(不调 LLM、不建卡片、不连线)。
	 * 跳过已被强高亮/重点词覆盖的文本。
	 */
	async applyWeakHighlight(): Promise<void> {
		// 先清掉旧的弱高亮
		for (const m of this.weakMarks) {
			const parent = m.parentNode;
			if (!parent) continue;
			while (m.firstChild) parent.insertBefore(m.firstChild, m);
			parent.removeChild(m);
			parent.normalize();
		}
		this.weakMarks = [];

		if (!this.plugin.settings.articleWeakHighlight) return;

		const index = this.buildIndex();
		const items = await this.plugin.collectWeakWords(index.plain);
		if (items.length === 0) return;

		const strongWords = new Set(
			this.anchors
				.filter((a) => a.kind === "vocab")
				.map((a) => a.text.toLowerCase())
		);

		// 收集所有命中区间(跳过已在 mark 内的),再从后往前包裹,避免偏移失效
		const ranges: { start: number; end: number }[] = [];
		for (const it of items) {
			if (strongWords.has(it.word)) continue;
			if (isMastered(this.mastered, it.word)) continue;
			const re = new RegExp(`\\b${escapeRegExp(it.word)}(?:s|es|ed|ing|d)?\\b`, "gi");
			let m: RegExpExecArray | null;
			let guard = 0;
			while ((m = re.exec(index.plain)) !== null && guard++ < 200) {
				ranges.push({ start: m.index, end: m.index + m[0].length });
			}
		}
		// 弱高亮不能压到已有的句子/重点词高亮上(会拆分节点、割裂高亮)
		const taken = this.anchors
			.map((a) => a.range)
			.filter((r): r is { start: number; end: number } => !!r);
		const safeRanges = dropOverlapping(ranges, taken);
		safeRanges.sort((a, b) => b.start - a.start);

		for (const r of safeRanges) {
			const t = trimRange(index.plain, r.start, r.end);
			const plan = planWrap(index, t.start, t.end);
			const marks = this.applyWrap(
				plan,
				"read-lens-al-hl read-lens-al-hl--weak",
				`weak-${this.weakMarks.length}`
			);
			this.weakMarks.push(...marks);
		}

		// 弱高亮会拆分文本节点,可能让已失效的锚点恢复可测 —— 重新排布一次
		this.relayout();
	}

	// ------------------------------------------------------------------ 手动词 / 手动句 / 删除

	/**
	 * 左栏右键:
	 *   - 选中单个单词 -> 「加入重点词汇 / 加入生词本」
	 *   - 选中一句(或一段) -> 「分析这句话」,结果作为**手动添加**的卡片
	 */
	private async onArticleContextMenu(ev: MouseEvent): Promise<void> {
		const index = this.buildIndex();
		const r = this.selectionToRange(index);
		if (!r) return; // 没选中 -> 不拦截,让 Obsidian 默认菜单出来

		const range = trimRange(index.plain, r.start, r.end);
		const text = index.plain.slice(range.start, range.end);
		if (!text || !/[A-Za-z]/.test(text)) return; // 没有英文 -> 不拦截

		ev.preventDefault();
		const menu = new Menu();

		if (/^[A-Za-z][A-Za-z'-]*$/.test(text)) {
			const word = text.toLowerCase();
			menu.addItem((item) =>
				item
					.setTitle(`加入重点词汇:${word}`)
					.setIcon("plus")
					.onClick(() => {
						void this.addManualWord(word, r);
					})
			);
			menu.addItem((item) =>
				item
					.setTitle(`加入生词本:${word}`)
					.setIcon("bookmark")
					.onClick(async () => {
						const e = await this.plugin.lookupWord(word);
						await this.plugin.addArticleWordToCanvas(
							{ word, phonetic: e?.phonetic, meaning: e?.translation, tag: e?.tag },
							this.sourcePath,
							sentenceAround(index.plain, range.start, range.end) || undefined
						);
					})
			);
		} else {
			menu.addItem((item) =>
				item
					.setTitle("分析这句话(加入右侧卡片)")
					.setIcon("sparkles")
					.onClick(() => {
						void this.addManualSentence(text, range);
					})
			);
		}
		// 我们拦掉了默认菜单,补一个「复制」免得选中后没法复制
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle("复制")
				.setIcon("copy")
				.onClick(() => {
					void navigator.clipboard?.writeText(text);
				})
		);
		menu.showAtMouseEvent(ev);
	}

	/**
	 * 把当前选区换算成 plain 里的字符区间。
	 * 选区端点可能在元素上(而非文本节点),此时取其内部首个/末个文本片段。
	 */
	private selectionToRange(index: TextIndex): { start: number; end: number } | null {
		const sel = window.getSelection();
		if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
		const range = sel.getRangeAt(0);
		if (!this.leftEl.contains(range.commonAncestorContainer)) return null;

		const startOf = (node: Node, offset: number, isStart: boolean): number | null => {
			if (node.nodeType === Node.TEXT_NODE) {
				const piece = index.pieces.find((p) => p.node === node);
				if (!piece) return null;
				return piece.start + Math.min(offset, piece.text.length);
			}
			// 元素节点:取其内部第一个(或最后一个)文本片段
			const inside = index.pieces.filter((p) => node.contains(p.node));
			if (inside.length === 0) return null;
			return isStart ? inside[0].start : inside[inside.length - 1].end;
		};

		const start = startOf(range.startContainer, range.startOffset, true);
		const end = startOf(range.endContainer, range.endOffset, false);
		if (start === null || end === null || end <= start) return null;
		return { start, end };
	}

	/**
	 * 手动添加一个单词。
	 * @param range 指定锚定区间(来自选区);不给则锚定到第一次出现
	 */
	async addManualWord(word: string, range?: { start: number; end: number }): Promise<void> {
		if (!this.store) {
			this.store = emptyStore(
				this.sourcePath,
				this.plugin.hashMarkdown(this.markdown),
				this.plugin.settings.llmModel
			);
		}
		if (isMastered(this.mastered, word)) {
			new Notice(`ReadLens:${word} 在生词本里已标为已掌握,不会展示`);
			return;
		}
		const w0 = word.trim().toLowerCase();
		if (this.anchors.some((a) => a.kind === "vocab" && a.text.toLowerCase() === w0)) {
			new Notice(`ReadLens:${word} 已经有卡片了`);
			return;
		}
		const r = addManualWord(this.store, word);
		if (!r.added) {
			new Notice(`ReadLens:${word} 已在词汇卡片里`);
			return;
		}
		this.store = r.store;
		await this.plugin.saveArticleStore(this.store);

		// 查词典补全
		const entry = await this.plugin.lookupWord(word);
		const v = {
			word: word.trim().toLowerCase(),
			reason: "手动添加",
			phonetic: entry?.phonetic,
			meaning: entry?.translation,
			tag: entry?.tag,
			level: entry?.level,
		};

		// 锚定:有选区区间就用它;否则依次尝试各个出现位置,取第一个能测到的
		const index = this.buildIndex();
		if (range) {
			this.createVocabAnchor(v.word, v, index, trimRange(index.plain, range.start, range.end));
		} else {
			this.createVocabAnchorPreferMeasurable(v.word, v, index, this.findOccurrences(index, v.word));
		}

		this.renderCards();
		this.relayout();
		new Notice(`ReadLens:已添加 ${v.word}`);
	}

	// ------------------------------------------------------------------ 手动句子分析

	/**
	 * 手动添加一句的分析:选中句子 → 调 LLM 讲解 → 右栏出卡片(标「手动添加」)并写入侧车。
	 * 先出占位卡片,结果回来再回填 —— 让用户立刻看到这句话被接住了。
	 */
	async addManualSentence(
		quote: string,
		range?: { start: number; end: number }
	): Promise<void> {
		const text = quote.trim();
		if (!text) return;
		if (!this.markdown) {
			new Notice("ReadLens:请先打开一篇笔记");
			return;
		}
		if (!this.store) {
			this.store = emptyStore(
				this.sourcePath,
				this.plugin.hashMarkdown(this.markdown),
				this.plugin.settings.llmModel
			);
		}
		if (this.hasSentenceAnchor(text)) {
			new Notice("ReadLens:这句话已经有卡片了");
			return;
		}

		// 1) 先建锚点与占位卡片
		const anchor = this.createSentenceAnchor(
			{ quote: text, explain: "正在分析…" },
			range ?? null,
			true
		);
		this.renderCards();
		this.relayout();
		this.setStatus("正在分析选中的句子…");
		window.getSelection()?.removeAllRanges();

		// 2) 调 LLM,回填并落盘
		try {
			const res = await this.plugin.analyzeSentenceForCard(
				text,
				range ? this.contextAround(range) : undefined
			);
			anchor.explain = res.explain;
			anchor.translation = res.translation;
			const r = addManualQuote(this.store, text, res.explain, res.translation);
			this.store = r.store;
			await this.plugin.saveArticleStore(this.store);
			this.refreshCard(anchor);
			this.setStatus("已添加句子分析(手动添加)");
			new Notice("ReadLens:已添加句子分析");
		} catch (e) {
			const msg = (e as Error).message || String(e);
			this.undoAnchor(anchor);
			this.renderCards();
			this.relayout();
			this.setStatus(`句子分析失败:${msg}`);
			new Notice(`ReadLens:句子分析失败:${msg}`);
		}
	}

	/** 重新分析一条手动添加的句子(覆盖侧车里的旧讲解)。 */
	private async reanalyzeManualSentence(a: Anchor): Promise<void> {
		try {
			const res = await this.plugin.analyzeSentenceForCard(
				a.text,
				a.range ? this.contextAround(a.range) : undefined
			);
			a.explain = res.explain;
			a.translation = res.translation;
			if (this.store) {
				this.store = updateManualQuote(this.store, a.text, res.explain, res.translation);
				await this.plugin.saveArticleStore(this.store);
			}
			this.refreshCard(a);
			new Notice("ReadLens:已重新分析这句话");
		} catch (e) {
			new Notice(`ReadLens:重新分析失败:${(e as Error).message || e}`);
		}
	}

	/** 重建某张卡片(内容变了之后)。 */
	private refreshCard(a: Anchor): void {
		a.card?.remove();
		a.card = null;
		a.path?.remove();
		a.path = null;
		this.renderCards();
		this.relayout();
	}

	/** 是否已有同一句的卡片(忽略首尾空白与大小写)。 */
	private hasSentenceAnchor(quote: string): boolean {
		const key = quoteKey(quote);
		return this.anchors.some((a) => a.kind === "difficult" && quoteKey(a.text) === key);
	}

	/** 取某区间前后各一段文本作为语境(单句分析用)。 */
	private contextAround(range: { start: number; end: number }): {
		before: string;
		after: string;
	} {
		const index = this.buildIndex();
		const span = 300;
		return {
			before: index.plain.slice(Math.max(0, range.start - span), range.start).trim(),
			after: index.plain
				.slice(range.end, Math.min(index.plain.length, range.end + span))
				.trim(),
		};
	}

	/**
	 * 建一个句子锚点(难点句 / 手动添加的句子共用)。
	 * @param range 已知区间(来自选区);不给则按 quote 在全文里定位
	 * @param manual 是否为手动添加
	 */
	private createSentenceAnchor(
		item: { quote: string; explain: string; translation?: string },
		range: { start: number; end: number } | null,
		manual: boolean
	): Anchor {
		const id = `rl-a${++this.anchorSeq}`;
		const index = this.buildIndex();
		let r = range;
		if (!r) {
			const hit = locateQuote(index.plain, item.quote, { minScore: 0.7 });
			if (hit) r = trimRange(index.plain, hit.start, hit.end);
		}
		let marks: HTMLElement[] = [];
		if (r) {
			marks = this.applyWrap(
				planWrap(index, r.start, r.end),
				`read-lens-al-hl read-lens-al-hl--strong${manual ? " read-lens-al-hl--manual" : ""}`,
				id
			);
			// 注意:这里**不**借用已有高亮元素(与词汇不同)—— 借用后删除/清空会把
			// 别人的高亮一起解包。包裹不到就留空,靠 range 兜底测量位置。
		}
		const a: Anchor = {
			id,
			kind: "difficult",
			text: item.quote,
			explain: item.explain,
			translation: item.translation,
			manual,
			marks,
			card: null,
			path: null,
			geom: null,
			range: r ?? undefined,
		};
		this.anchors.push(a);
		return a;
	}

	/** 渲染侧车里手动添加的句子(打开文章 / 重新分析后调用)。 */
	private applyManualQuotes(): void {
		const list = this.store?.manualQuotes ?? [];
		if (list.length === 0) return;
		for (const mq of list) {
			if (isQuoteRemoved(this.store, mq.quote)) continue;
			if (this.hasSentenceAnchor(mq.quote)) continue;
			this.createSentenceAnchor(mq, null, true);
		}
		this.renderCards();
		this.relayout();
	}

	/**
	 * 删除一个单词卡片:移除高亮/卡片/连线,并记入侧车(重新分析也不会再出现)。
	 */
	async deleteWord(word: string): Promise<void> {
		if (!this.store) return;
		this.store = removeWord(this.store, word);
		await this.plugin.saveArticleStore(this.store);

		const target = word.trim().toLowerCase();
		const keep: Anchor[] = [];
		for (const a of this.anchors) {
			if (a.kind === "vocab" && a.text.toLowerCase() === target) {
				// 解包高亮,保留原文
				for (const m of a.marks) {
					const parent = m.parentNode;
					if (!parent) continue;
					while (m.firstChild) parent.insertBefore(m.firstChild, m);
					parent.removeChild(m);
					parent.normalize();
				}
				a.card?.remove();
				a.path?.remove();
			} else {
				keep.push(a);
			}
		}
		this.anchors = keep;
		this.renderCards();
		this.relayout();
	}

	/** 删除一条难点(仅本篇;记入侧车,重新分析也不会再出现)。手动添加的句子会同时从手动列表里移除。 */
	async deleteQuote(quote: string): Promise<void> {
		if (!this.store) return;
		this.store = removeQuote(this.store, quote);
		this.store = removeManualQuote(this.store, quote);
		await this.plugin.saveArticleStore(this.store);

		const key = quote.trim().replace(/\s+/g, " ").toLowerCase();
		const removedIds = new Set(
			this.anchors
				.filter(
					(a) =>
						a.kind === "difficult" &&
						a.text.trim().replace(/\s+/g, " ").toLowerCase() === key
				)
				.map((a) => a.id)
		);
		const keep: Anchor[] = [];
		for (const a of this.anchors) {
			// 该难点句本身,以及挂在它上面的句中词,一起移除
			const isTarget =
				removedIds.has(a.id) || (a.parentId !== undefined && removedIds.has(a.parentId));
			if (isTarget) {
				for (const m of a.marks) {
					const parent = m.parentNode;
					if (!parent) continue;
					while (m.firstChild) parent.insertBefore(m.firstChild, m);
					parent.removeChild(m);
					parent.normalize();
				}
				a.card?.remove();
				a.path?.remove();
			} else {
				keep.push(a);
			}
		}
		this.anchors = keep;
		this.renderCards();
		this.relayout();
	}

	/**
	 * 标记为已掌握:生词本里该词阶段改为「已掌握」(没有就新建),并从当前文章移除卡片与高亮。
	 * 与「删除」的区别:删除只影响本篇,已掌握对所有文章生效。
	 */
	async masterWord(word: string): Promise<void> {
		const w = word.trim().toLowerCase();
		if (!w) return;
		await this.plugin.addMasteredWord(w);
		this.mastered.add(w);
		// 从本篇侧车里也移除,避免下次打开又出现
		if (this.store) {
			this.store = removeWord(this.store, w);
			await this.plugin.saveArticleStore(this.store);
		}
		// 移除卡片与高亮
		const keep: Anchor[] = [];
		for (const a of this.anchors) {
			if (a.kind === "vocab" && a.text.toLowerCase() === w) {
				for (const m of a.marks) {
					const parent = m.parentNode;
					if (!parent) continue;
					while (m.firstChild) parent.insertBefore(m.firstChild, m);
					parent.removeChild(m);
					parent.normalize();
				}
				a.card?.remove();
				a.path?.remove();
			} else {
				keep.push(a);
			}
		}
		this.anchors = keep;
		this.renderCards();
		this.relayout();
		new Notice(`已标为已掌握:${w}`);
	}

	/**
	 * 渲染手动添加的词,并用本地词典补全音标/释义。
	 * 查到的词条会一并交给 applyManualVocab —— 否则**新建**的手动词卡片会只有
	 * 「手动添加」四个字、没有释义(踩过:补全只作用于已存在的锚点)。
	 */
	private async applyManualVocabEnriched(): Promise<void> {
		if (!this.store?.manualVocab?.length) return;
		const looked = new Map<string, DictEntry | null>();
		for (const mv of this.store.manualVocab) {
			const e = await this.plugin.lookupWord(mv.word);
			looked.set(mv.word.toLowerCase(), e);
			if (!e) continue;
			// 补进已存在的锚点
			const a = this.anchors.find(
				(x) => x.kind === "vocab" && x.text.toLowerCase() === mv.word.toLowerCase()
			);
			if (a?.vocab) {
				a.vocab.phonetic = a.vocab.phonetic ?? e.phonetic;
				a.vocab.meaning = a.vocab.meaning ?? e.translation;
				a.vocab.tag = a.vocab.tag ?? e.tag;
				a.vocab.level = a.vocab.level ?? e.level;
			}
		}
		this.applyManualVocab(looked);
		this.renderCards();
		this.relayout();
	}

	/** 渲染手动添加的词(打开文章/重新分析后调用)。 */
	/**
	 * 找到 plain 中某位置所在的 <mark> 高亮元素(没有则 null)。
	 * 用于「词已经处在某个高亮里、不能再包一层」时,借用它来定位与连线。
	 */
	private findContainingMark(index: TextIndex, pos: number): HTMLElement | null {
		const piece = index.pieces.find((p) => pos >= p.start && pos < p.end);
		if (!piece) return null;
		let el: HTMLElement | null = piece.node.parentElement;
		while (el && el !== this.leftEl) {
			if (el.tagName === "MARK") return el;
			el = el.parentElement;
		}
		return null;
	}

	/** 撤销一个刚创建的锚点(解包高亮、移除卡片与连线)。 */
	private undoAnchor(a: Anchor): void {
		for (const m of a.marks) {
			const parent = m.parentNode;
			if (!parent) continue;
			while (m.firstChild) parent.insertBefore(m.firstChild, m);
			parent.removeChild(m);
			parent.normalize();
		}
		a.card?.remove();
		a.path?.remove();
		const i = this.anchors.indexOf(a);
		if (i >= 0) this.anchors.splice(i, 1);
	}

	/**
	 * 依次尝试一个词的各个出现位置,**取第一个能测到位置**的。
	 * 第一次出现可能在不可见元素里(笔记顶部属性区、折叠块等),那时测不到位置,
	 * 卡片会被丢到末尾、连线变兜底虚线(实测踩过)。
	 */
	private createVocabAnchorPreferMeasurable(
		word: string,
		v: ArticleVocab,
		index: TextIndex,
		ranges: { start: number; end: number }[]
	): void {
		for (const r of ranges) {
			const before = this.anchors.length;
			this.createVocabAnchor(word, v, index, r);
			if (this.anchors.length === before) continue;
			const a = this.anchors[this.anchors.length - 1];

			let ok = false;
			if (a.parentId) {
				ok = true; // 句中词:由父卡片定位,不需要自己可测
			} else if (a.marks.length > 0) {
				const rect = a.marks[0].getBoundingClientRect();
				ok = rect.width > 0 || rect.height > 0;
			}
			if (ok) return;
			this.undoAnchor(a);
		}
		// 都不行:退化为「只有卡片」
		this.createVocabAnchor(word, v, index, ranges[0] ?? null);
	}

	/** 收集一个词在全文中的所有出现区间(按文中顺序)。 */
	private findOccurrences(
		index: TextIndex,
		word: string
	): { start: number; end: number }[] {
		const out: { start: number; end: number }[] = [];
		const re = new RegExp(`\\b${escapeRegExp(word)}(?:s|es|ed|ing|d)?\\b`, "gi");
		let m: RegExpExecArray | null;
		let guard = 0;
		while ((m = re.exec(index.plain)) !== null && guard++ < 200) {
			out.push(trimRange(index.plain, m.index, m.index + m[0].length));
		}
		return out;
	}

	/**
	 * 为一个词创建锚点与卡片,无论能否高亮都**必须**建卡(否则词会凭空消失,
	 * 而侧车里又已记录,再次添加会提示「已存在」—— 曾踩过)。
	 *
	 * 三种情况:
	 *   1) 落在难点句内 -> 作为该句的**子锚点**(不重复高亮,卡片排在该句下方)
	 *   2) 能独立高亮   -> 正常包裹 <mark>
	 *   3) 文中找不到 / 已被占用 -> 只有卡片,无高亮无连线(顺延排布)
	 */
	private createVocabAnchor(
		word: string,
		v: ArticleVocab,
		index: TextIndex,
		range: { start: number; end: number } | null
	): void {
		const id = `rl-a${++this.anchorSeq}`;

		// 1) 是否落在某条难点句里(取重叠最多的)
		if (range) {
			const sentences = this.anchors.filter((a) => a.kind === "difficult" && a.range);
			let best: Anchor | null = null;
			let bestLen = 0;
			for (const sa of sentences) {
				const r = sa.range!;
				const len = Math.min(r.end, range.end) - Math.max(r.start, range.start);
				if (len > bestLen) {
					bestLen = len;
					best = sa;
				}
			}
			if (best) {
				this.anchors.push({
					id,
					kind: "vocab",
					text: word,
					vocab: v,
					marks: [],
					card: null,
					path: null,
					geom: null,
					range,
					parentId: best.id,
				});
				return;
			}
		}

		// 2) 尝试独立高亮
		let marks: HTMLElement[] = [];
		if (range) {
			marks = this.applyWrap(
				planWrap(index, range.start, range.end),
				"read-lens-al-hl read-lens-al-hl--vocab",
				id
			);
			// 包裹失败(该位置已在别的高亮里) -> 借用所在高亮元素来定位与连线,
			// 否则卡片会变成「测不到位置」被丢到末尾、也没有连线
			if (marks.length === 0) {
				const host = this.findContainingMark(index, range.start);
				if (host) {
					marks = [host];
					// 借来的高亮属于别的锚点:只用来定位与连线,联动事件仍归原主人
					this.borrowedMarks.add(host);
				}
			}
		}

		// 3) 无论如何都建锚点(没有高亮就只是卡片)
		let domRange: Anchor["domRange"] = null;
		if (marks.length === 0 && range) {
			const piece = index.pieces.find((p) => range.start >= p.start && range.start < p.end);
			if (piece) {
				domRange = {
					node: piece.node,
					start: range.start - piece.start,
					end: Math.min(piece.text.length, range.end - piece.start),
				};
			}
		}
		this.anchors.push({
			id,
			kind: "vocab",
			text: word,
			vocab: v,
			marks,
			card: null,
			path: null,
			geom: null,
			range: range ?? undefined,
			domRange,
		});
	}

	/**
	 * 渲染手动添加的词(打开文章/重新分析后调用)。
	 * @param looked 词 -> 词典条目(查不到为 null);用于给新建的卡片补音标/释义
	 */
	private applyManualVocab(looked?: Map<string, DictEntry | null>): void {
		if (!this.store?.manualVocab?.length) return;
		const index = this.buildIndex();
		const existing = new Set(
			this.anchors.filter((a) => a.kind === "vocab").map((a) => a.text.toLowerCase())
		);
		for (const mv of this.store.manualVocab) {
			const w = mv.word.toLowerCase();
			if (existing.has(w)) continue;
			if (isMastered(this.mastered, w)) continue;
			const e = looked?.get(w) ?? null;
			const v: ArticleVocab = {
				word: w,
				reason: mv.reason ?? "手动添加",
				phonetic: e?.phonetic,
				meaning: e?.translation,
				tag: e?.tag,
				level: e?.level,
			};
			const ranges = this.findOccurrences(index, w);
			// 依次尝试每个出现位置,取第一个能测到的;都没有就退化为「只有卡片」
			this.createVocabAnchorPreferMeasurable(w, v, index, ranges);
		}
	}

	// ------------------------------------------------------------------ 卡片

	/** 构建一张词汇卡片(第一列的独立词 / 第二列的句中词共用)。 */
	private buildVocabCard(a: Anchor, host: HTMLElement, extraCls = ""): void {
		this.bindMarks(a);
		if (a.card) return;
		const v = a.vocab;
		const card = host.createDiv({ cls: `read-lens-al-card ${extraCls}`.trim() });
		card.dataset.anchorId = a.id;
		card.addClass("read-lens-al-card--vocab");

		const head = card.createDiv({ cls: "read-lens-al-card__head" });
		head.createSpan({ cls: "read-lens-word__text", text: v?.word ?? a.text });
		if (v?.phonetic) {
			head.createSpan({ cls: "read-lens-word__ipa", text: `/ ${v.phonetic} /` });
		}
		if (this.plugin.settings.pronunciation !== "off") {
			createSpeakButton(head, v?.word ?? a.text, (word) => this.plugin.speakWord(word));
		}
		for (const t of examLabels(v?.tag, this.plugin.settings.shownLabels)) {
			head.createSpan({ cls: "read-lens-exam", text: t });
		}
		if (v?.meaning) card.createDiv({ cls: "read-lens-al-card__body", text: v.meaning });
		if (v?.reason) card.createDiv({ cls: "read-lens-al-card__note", text: v.reason });

		const tools = card.createDiv({ cls: "read-lens-al-card__tools" });
		const wordKey = (v?.word ?? a.text).trim().toLowerCase();
		const already = this.canvasWords.has(wordKey);
		const addBtn = this.iconAction(tools, already ? "check" : "plus", "加入生词本", "read-lens-al-card__add");
		if (already) addBtn.addClass("is-added");
		addBtn.addEventListener("click", (ev) => {
			ev.stopPropagation();
			void this.addWordToCanvas(a, addBtn, wordKey);
		});
		const masterBtn = this.iconAction(
			tools,
			"graduation-cap",
			"标记为已掌握(以后不再出现)",
			"read-lens-al-card__master"
		);
		masterBtn.addEventListener("click", (ev) => {
			ev.stopPropagation();
			void this.masterWord(a.text);
		});
		const delBtn = this.iconAction(tools, "x", "删除这个单词(仅本篇)", "read-lens-al-card__del");
		delBtn.addEventListener("click", (ev) => {
			ev.stopPropagation();
			void this.deleteWord(a.text);
		});

		card.addEventListener("mouseenter", () => this.setActive(a.id, true));
		card.addEventListener("mouseleave", () => this.setActive(a.id, false));
		card.addEventListener("click", (ev) => {
			ev.stopPropagation();
			this.onCardClick(a, ev);
		});
		a.card = card;
	}

	/** 某句的词超过 3 个时,在第二列末尾放「展开其余 N 个 / 收起」。 */
	private renderChildToggles(): void {
		const parents = this.anchors.filter((a) => a.kind === "difficult");
		for (const p of parents) {
			const kids = this.anchors.filter((x) => x.parentId === p.id);
			if (kids.length <= MAX_CHILDREN_SHOWN) continue;
			if (this.rightEl.querySelector(`[data-toggle-for="${p.id}"]`)) continue;
			const expanded = p.expanded ?? false;
			const toggle = this.rightEl.createDiv({ cls: "read-lens-al-card__toggle" });
			toggle.dataset.toggleFor = p.id;
			p.toggleEl = toggle;
			toggle.setText(
				expanded ? "收起" : `展开其余 ${kids.length - MAX_CHILDREN_SHOWN} 个 ▾`
			);
			toggle.addEventListener("click", (ev) => {
				ev.stopPropagation();
				p.expanded = !expanded;
				this.rebuildChildCards(p.id);
			});
		}
	}

	/** 重新构建某句的子卡片(展开/收起后)。 */
	private rebuildChildCards(parentId: string): void {
		const parent = this.anchors.find((x) => x.id === parentId);
		if (!parent) return;
		for (const k of this.anchors.filter((x) => x.parentId === parentId)) {
			k.card?.remove();
			k.card = null;
			k.path?.remove();
			k.path = null;
		}
		this.rightEl
			.querySelectorAll(`[data-toggle-for="${parentId}"]`)
			.forEach((el) => el.remove());
		parent.toggleEl = null;
		this.renderCards();
		this.relayout();
	}

	// ------------------------------------------------------------------ 摘要卡片

	/**
	 * 右栏顶部的摘要卡片:一句话概括 + 要点 + 主题标签,底部是篇幅 / 阅读时间 / 难点与重点词数。
	 * 摘要存在侧车里(按全文哈希失效);没有摘要时显示「生成摘要」入口,不自动花 token ——
	 * 点「分析本文」时会顺带先生成。
	 */
	private renderSummary(): void {
		if (!this.rightEl) return;
		this.summaryEl?.remove();
		this.summaryEl = null;
		this.summaryMetaEl = null;
		if (!this.markdown) return;

		const summary = this.store?.summary;
		const fresh = isSummaryFresh(this.store, this.plugin.hashMarkdown(this.markdown));
		const loading = this.summarizingPath === this.sourcePath;

		const card = createDiv({ cls: "read-lens-al-card read-lens-summary" });
		this.rightEl.prepend(card);
		this.summaryEl = card;
		card.toggleClass("is-collapsed", this.summaryCollapsed && !!summary);

		const head = card.createDiv({ cls: "read-lens-summary__head" });
		setIcon(head.createSpan({ cls: "read-lens-summary__icon" }), "scroll-text");
		head.createSpan({ cls: "read-lens-al-card__badge read-lens-summary__badge", text: "摘要" });
		const tools = head.createDiv({ cls: "read-lens-summary__tools" });

		if (summary) {
			const copyBtn = this.iconAction(tools, "copy", "复制摘要");
			copyBtn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				void navigator.clipboard?.writeText(summaryText(summary));
				new Notice("已复制摘要");
			});
			const againBtn = this.iconAction(tools, "refresh-cw", "重新生成摘要");
			againBtn.disabled = loading;
			againBtn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				void this.generateSummary();
			});
			const foldBtn = this.iconAction(
				tools,
				this.summaryCollapsed ? "chevron-down" : "chevron-up",
				this.summaryCollapsed ? "展开摘要" : "收起摘要"
			);
			foldBtn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				this.summaryCollapsed = !this.summaryCollapsed;
				this.renderSummary();
				this.relayout();
			});
		}

		if (summary) {
			card.createDiv({ cls: "read-lens-summary__gist", text: summary.gist });
			if (!this.summaryCollapsed) {
				if (summary.points.length > 0) {
					const ul = card.createEl("ul", { cls: "read-lens-summary__points" });
					for (const pt of summary.points) ul.createEl("li", { text: pt });
				}
				if (summary.tags.length > 0) {
					const tags = card.createDiv({ cls: "read-lens-summary__tags" });
					for (const t of summary.tags) tags.createSpan({ cls: "read-lens-summary__tag", text: t });
				}
			}
			if (!fresh && !loading) {
				card.createDiv({
					cls: "read-lens-summary__stale",
					text: "原文已修改,摘要可能过时,点 ↻ 重新生成",
				});
			}
		} else if (loading) {
			card.createDiv({ cls: "read-lens-summary__placeholder", text: "正在生成摘要…" });
		} else {
			const empty = card.createDiv({ cls: "read-lens-summary__placeholder" });
			empty.createSpan({
				text: this.summaryError ? `生成失败:${this.summaryError}` : "还没有摘要。",
			});
			const btn = empty.createEl("button", { cls: "read-lens-btn read-lens-summary__gen" });
			setIcon(btn.createSpan({ cls: "read-lens-btn__icon" }), "sparkles");
			btn.createSpan({ cls: "read-lens-btn__text", text: this.summaryError ? "重试" : "生成摘要" });
			btn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				void this.generateSummary();
			});
		}
		if (loading && summary) card.addClass("is-loading");

		this.summaryMetaEl = card.createDiv({ cls: "read-lens-summary__meta" });
		this.updateSummaryMeta();
	}

	/** 摘要卡片底部:篇幅、阅读时间、难点与重点词数(随分析进度更新)。 */
	private updateSummaryMeta(): void {
		const el = this.summaryMetaEl;
		if (!el || !this.markdown) return;
		const words = this.plugin.countWords(this.markdown);
		const minutes = Math.max(1, Math.round(words / READING_WPM));
		const difficult = this.anchors.filter((a) => a.kind === "difficult").length;
		const vocab = this.anchors.filter((a) => a.kind === "vocab").length;
		const items: [string, string][] = [
			["file-text", `${words.toLocaleString("en-US")} 词`],
			["clock", `约 ${minutes} 分钟`],
		];
		if (difficult > 0) items.push(["quote", `${difficult} 处难点`]);
		if (vocab > 0) items.push(["book-a", `${vocab} 个重点词`]);
		const key = items.map((i) => i[1]).join("|");
		if (el.dataset.key === key) return; // 没变化就不重画(relayout 调得很频繁)
		el.dataset.key = key;
		el.empty();
		for (const [icon, text] of items) {
			const it = el.createSpan({ cls: "read-lens-summary__meta-item" });
			setIcon(it.createSpan({ cls: "read-lens-summary__meta-icon" }), icon);
			it.createSpan({ text });
		}
	}

	/** 生成(或重新生成)摘要,写入侧车并刷新卡片。 */
	private async generateSummary(): Promise<void> {
		if (!this.markdown || this.summarizingPath === this.sourcePath) return;
		const path = this.sourcePath;
		const markdown = this.markdown;
		const model = this.plugin.settings.llmModel;
		this.summarizingPath = path;
		this.summaryError = null;
		this.renderSummary();
		this.relayout();
		try {
			const content = await this.plugin.summarizeArticle(markdown);
			if (this.sourcePath !== path) return; // 已切到别的文章
			const summary: ArticleSummary = {
				...content,
				contentHash: this.plugin.hashMarkdown(markdown),
				model,
				at: new Date().toISOString(),
			};
			const base =
				this.store ?? emptyStore(path, this.plugin.hashMarkdown(markdown), model);
			this.store = setSummary(base, summary);
			await this.plugin.saveArticleStore(this.store);
		} catch (e) {
			if (this.sourcePath === path) this.summaryError = (e as Error).message || String(e);
		} finally {
			if (this.summarizingPath === path) this.summarizingPath = null;
			if (this.sourcePath === path) {
				this.renderSummary();
				this.relayout();
			}
		}
	}

	private renderCards(): void {
		// 句中词(有 parentId)渲染到第二列
		for (const a of this.anchors) {
			if (a.card) continue;
			if (!a.parentId) continue;
			const parent = this.anchors.find((x) => x.id === a.parentId);
			const siblings = this.anchors.filter((x) => x.parentId === a.parentId);
			const idx = siblings.indexOf(a);
			const expanded = parent?.expanded ?? false;
			// 超过 3 个且未展开 -> 只渲染前 3 个
			if (idx >= MAX_CHILDREN_SHOWN && !expanded) continue;
			this.buildVocabCard(a, this.rightEl, "read-lens-al-card--child");
		}
		// 折叠/展开按钮(某句的词超过 3 个时,在第二列末尾放一个)
		this.renderChildToggles();

		for (const a of this.anchors) {
			if (a.card) continue;
			if (a.parentId) continue; // 子卡片已在上面处理
			const card = this.rightEl.createDiv({ cls: "read-lens-al-card" });
			card.dataset.anchorId = a.id;
			card.addClass(
				a.kind === "difficult" ? "read-lens-al-card--difficult" : "read-lens-al-card--vocab"
			);

			if (a.kind === "difficult") {
				card.createDiv({
					cls: "read-lens-al-card__badge",
					text: a.manual ? "手动添加" : "难点",
				});
				if (a.manual) {
					card.addClass("read-lens-al-card--manual");
					card.createDiv({ cls: "read-lens-al-card__quote", text: a.text });
				}
				card.createDiv({ cls: "read-lens-al-card__body", text: a.explain ?? "" });
				if (a.translation) {
					card.createDiv({ cls: "read-lens-al-card__note", text: `译:${a.translation}` });
				}
				const tools = card.createDiv({ cls: "read-lens-al-card__tools" });
				if (a.manual) {
					const againBtn = this.iconAction(
						tools,
						"refresh-cw",
						"重新分析这句话",
						"read-lens-al-card__again"
					);
					againBtn.addEventListener("click", (ev) => {
						ev.stopPropagation();
						void this.reanalyzeManualSentence(a);
					});
				}
				const delBtn = this.iconAction(
					tools,
					"x",
					a.manual ? "删除这条手动分析(仅本篇)" : "删除这条难点(仅本篇)",
					"read-lens-al-card__del"
				);
				delBtn.addEventListener("click", (ev) => {
					ev.stopPropagation();
					void this.deleteQuote(a.text);
				});
			} else {
				// 独立词:复用统一的词汇卡片构建(与第二列的句中词同一套)
				card.remove();
				this.buildVocabCard(a, this.rightEl);
				continue;
			}

			// hover 联动 + 点击固定选中(并滚到对应的正文高亮)
			card.addEventListener("mouseenter", () => this.setActive(a.id, true));
			card.addEventListener("mouseleave", () => this.setActive(a.id, false));
			card.addEventListener("click", (ev) => {
				ev.stopPropagation();
				this.onCardClick(a, ev);
			});
			this.bindMarks(a);
			a.card = card;
		}
	}

	private setActive(id: string, on: boolean): void {
		const a = this.anchors.find((x) => x.id === id);
		if (!a) return;
		// 被点击固定的卡片:鼠标移开也保持高亮
		if (!on && this.pinnedId === id) return;
		a.card?.toggleClass("is-active", on);
		a.path?.toggleClass("is-active", on);
		for (const m of a.marks) m.toggleClass("is-active", on);

		// 句中词 <-> 父难点句 联动:点任一边,另一边(及其正文高亮)一起亮
		const related: Anchor[] = [];
		if (a.parentId) {
			const parent = this.anchors.find((x) => x.id === a.parentId);
			if (parent) related.push(parent);
		} else {
			related.push(...this.anchors.filter((x) => x.parentId === a.id));
		}
		for (const r of related) {
			r.card?.toggleClass("is-active", on);
			r.path?.toggleClass("is-active", on);
			for (const m of r.marks) m.toggleClass("is-active", on);
		}
	}

	// ------------------------------------------------------------------ 正文高亮 <-> 卡片

	/**
	 * 给锚点的正文高亮绑定联动:悬停点亮两侧,点击选中卡片并滚到卡片。
	 * 难点句和独立重点词共用(句中词没有自己的高亮,这里是空操作)。
	 */
	private bindMarks(a: Anchor): void {
		for (const m of a.marks) {
			if (this.boundMarks.has(m) || this.borrowedMarks.has(m)) continue;
			this.boundMarks.add(m);
			m.addEventListener("mouseenter", () => this.setActive(a.id, true));
			m.addEventListener("mouseleave", () => this.setActive(a.id, false));
			m.addEventListener("click", (ev) => this.onMarkClick(a, ev));
		}
	}

	/** 点击正文里的高亮(单词 / 难点句):选中卡片,卡片不在视野里就滚过去。 */
	private onMarkClick(a: Anchor, ev: MouseEvent): void {
		this.pick(a, ev, (x) => this.revealCard(x));
	}

	/** 点击卡片:选中卡片,对应的正文高亮不在视野里就滚过去。 */
	private onCardClick(a: Anchor, ev: MouseEvent): void {
		this.pick(a, ev, (x) => this.revealMark(x));
	}

	/**
	 * 点选一侧(正文高亮 / 卡片):固定选中,再把另一侧滚进视野;再点一次取消选中。
	 * 双击、拖选文本都不算点选 —— 那种情况下内容不该在鼠标底下动。
	 */
	private pick(a: Anchor, ev: MouseEvent, reveal: (a: Anchor) => void): void {
		// 双击的第二次点击:是在选词 —— 取消还没执行的滚动,并撤销第一次点击的选中
		if (ev.detail > 1) {
			const pending = this.revealId === a.id;
			this.cancelReveal();
			if (pending && this.pinnedId === a.id) this.togglePin(a.id);
			return;
		}
		const sel = this.leftEl.win.getSelection();
		if (sel && !sel.isCollapsed) return; // 拖选文本
		const wasPinned = this.pinnedId === a.id;
		this.togglePin(a.id);
		if (wasPinned) return;
		// 稍等一下再滚(给双击留出取消的时间);期间选区变成非空也会放弃
		this.cancelReveal();
		this.revealId = a.id;
		this.revealTimer = window.setTimeout(() => {
			this.revealTimer = null;
			this.revealId = null;
			const s = this.leftEl?.win.getSelection();
			if (s && !s.isCollapsed) return;
			const cur = this.anchors.find((x) => x.id === a.id);
			if (cur) reveal(cur);
		}, REVEAL_DELAY_MS);
	}

	private cancelReveal(): void {
		if (this.revealTimer === null) return;
		window.clearTimeout(this.revealTimer);
		this.revealTimer = null;
		this.revealId = null;
	}

	/** 锚点正文高亮在视口里的上下缘(跨多个 <mark> 取并集);没有可测的高亮返回 null。 */
	private markExtent(a: Anchor): { top: number; bottom: number } | null {
		let top: number | null = null;
		let bottom: number | null = null;
		for (const m of a.marks) {
			if (!m.isConnected) continue;
			const r = m.getBoundingClientRect();
			if (r.width === 0 && r.height === 0) continue;
			top = top === null ? r.top : Math.min(top, r.top);
			bottom = bottom === null ? r.bottom : Math.max(bottom, r.bottom);
		}
		return top === null || bottom === null ? null : { top, bottom };
	}

	/** 卡片在视口里的上下缘(卡片不存在 / 被隐藏返回 null)。 */
	private cardExtent(a: Anchor): { top: number; bottom: number } | null {
		const card = a.card;
		if (!card || a.hidden || !card.isConnected) return null;
		const c = card.getBoundingClientRect();
		return { top: c.top, bottom: c.bottom };
	}

	/**
	 * 把锚点的卡片滚进视野(已经完整可见就不动)。
	 * 原文高亮和卡片离得近时两者一起居中,离得远时优先保证卡片可见、且滚得尽量少。
	 */
	private revealCard(a: Anchor): void {
		const scroller = this.scrollEl;
		const card = this.cardExtent(a);
		if (!scroller || !card) return;
		const mark = this.markExtent(a);
		this.scrollToReveal(scroller, card, mark);
	}

	/**
	 * 把锚点的正文高亮滚进视野(点击卡片后的反向联动;已经完整可见就不动)。
	 * 句中词没有自己的高亮,滚到它所属的难点句。
	 */
	private revealMark(a: Anchor): void {
		const scroller = this.scrollEl;
		if (!scroller) return;
		const owner = a.parentId ? this.anchors.find((x) => x.id === a.parentId) : a;
		const mark = owner ? this.markExtent(owner) : null;
		if (!mark) return; // 定位不到原文(只有卡片的锚点):不滚
		this.scrollToReveal(scroller, mark, this.cardExtent(a));
	}

	/** 目标(target)必须露出来,另一头(other)尽量一起留着;不用滚就什么都不做。 */
	private scrollToReveal(
		scroller: HTMLElement,
		target: { top: number; bottom: number },
		other: { top: number; bottom: number } | null
	): void {
		const view = scroller.getBoundingClientRect();
		const top = revealScrollTop({
			viewTop: view.top,
			viewBottom: view.bottom,
			targetTop: target.top,
			targetBottom: target.bottom,
			otherTop: other?.top ?? null,
			otherBottom: other?.bottom ?? null,
			scrollTop: scroller.scrollTop,
			maxScrollTop: scroller.scrollHeight - scroller.clientHeight,
		});
		if (top === null) return;
		scroller.scrollTo({ top, behavior: "smooth" });
	}

	// ------------------------------------------------------------------ 排布与连线

	/** 重新测量锚点、摆放卡片、画连线。 */
	private relayout(): void {
		if (!this.innerEl) return;
		this.updateSummaryMeta();
		const summaryH = this.summaryEl?.offsetHeight ?? 0;
		const start = summaryH > 0 ? summaryH + SUMMARY_GAP : 0;
		if (this.anchors.length === 0) {
			this.rightEl.setCssProps({ "--read-lens-min-h": `${summaryH}px` });
			return;
		}
		const innerRect = this.innerEl.getBoundingClientRect();
		const rightRect = this.rightEl.getBoundingClientRect();
		const leftRect = this.leftEl.getBoundingClientRect();

		// 1) 锚点几何(句中词没有正文高亮,不需要测量)
		// 有锚点没有高亮元素时,需要一份最新索引来兜底定位
		const needIndex = this.anchors.some((a) => a.marks.length === 0 && a.range);
		const freshIndex = needIndex ? this.buildIndex() : null;

		const measured: Anchor[] = [];
		const unmeasured: Anchor[] = [];
		for (const a of this.anchors) {
			if (a.parentId) continue; // 子锚点:位置由父卡片决定
			if (!this.measureAnchor(a, innerRect, freshIndex) && this.tryReanchor(a)) {
				this.measureAnchor(a, innerRect, freshIndex);
			}
			if (a.geom) measured.push(a);
			else unmeasured.push(a);
		}

		measured.sort((x, y) => x.geom!.top - y.geom!.top);

		// 2) 分组排布:一组 = 父卡片(难点/独立词) + 它的句中词卡片
		const parents = [...measured, ...unmeasured];
		// 卡片对齐原文锚点,并比锚点略高一些,视觉上更贴近对应的句子
		const lift = CARD_ANCHOR_LIFT;
		const specs = parents.map((p) => {
			const kids = this.anchors.filter(
				(k) => k.parentId === p.id && k.card && !k.hidden
			);
			const hs = kids.map((k) => k.card?.offsetHeight ?? 0);
			if (p.toggleEl) hs.push(p.toggleEl.offsetHeight || 0);
			return {
				anchorTop: p.geom ? Math.max(0, p.geom.top - lift) : null,
				parentH: p.card?.offsetHeight ?? 0,
				childHs: hs,
			};
		});
		// 同一列:子卡片必须排在父卡片下方,否则会重叠
		const layouts = layoutGroups(specs, 12, { childrenBelow: true, start });

		let maxBottom = summaryH;
		parents.forEach((p, i) => {
			const lay = layouts[i];
			if (p.card) {
				p.card.setCssProps({ "--read-lens-top": `${lay.parentTop}px` });
				maxBottom = Math.max(maxBottom, lay.parentTop + (p.card.offsetHeight || 0));
			}
			// 句中词:同一列,紧跟父卡片下方(缩进由 CSS 处理)
			const kids = this.anchors.filter(
				(k) => k.parentId === p.id && k.card && !k.hidden
			);
			kids.forEach((k, ki) => {
				if (!k.card) return;
				k.card.setCssProps({ "--read-lens-top": `${lay.childTops[ki]}px` });
				maxBottom = Math.max(maxBottom, lay.childTops[ki] + (k.card.offsetHeight || 0));
			});
			// 「展开其余 / 收起」按钮排在子卡片之后
			if (p.toggleEl) {
				const ti = kids.length;
				p.toggleEl.setCssProps({ "--read-lens-top": `${lay.childTops[ti]}px` });
				maxBottom = Math.max(
					maxBottom,
					lay.childTops[ti] + (p.toggleEl.offsetHeight || 0)
				);
			}
		});
		this.rightEl.setCssProps({ "--read-lens-min-h": `${maxBottom}px` });
		// 3) 连线
		const w = this.innerEl.scrollWidth;
		const h = Math.max(this.innerEl.scrollHeight, maxBottom) + 40;
		this.svgEl.setAttribute("width", String(w));
		this.svgEl.setAttribute("height", String(h));
		this.svgEl.setAttribute("viewBox", `0 0 ${w} ${h}`);

		const cardLeft = rightRect.left - innerRect.left;
		const leftColRight = leftRect.right - innerRect.left;

		for (const p of parents) {
			if (!p.card) continue;
			// 用元素真实位置算(不能读 style.top:定位改由 CSS 变量驱动,style.top 是空的)
			const pRect = p.card.getBoundingClientRect();
			const cardTop = pRect.top - innerRect.top;
			const cardCenterY = cardTop + (p.card.offsetHeight || 0) / 2;
			// 父卡片 <- 文章高亮(测不到时从左栏右缘兜底)
			const d = p.geom
				? connectorPath(p.geom.right, p.geom.centerY, cardLeft, cardCenterY)
				: connectorPath(leftColRight, cardCenterY, cardLeft, cardCenterY);
			if (!p.path) {
				const path = createSvg("path");
				path.addClass("read-lens-article__line");
				if (p.kind === "vocab") path.addClass("read-lens-article__line--vocab");
				if (p.kind === "difficult") path.addClass("read-lens-article__line--difficult");
				if (p.manual) path.addClass("read-lens-article__line--manual");
				if (!p.geom) path.addClass("read-lens-article__line--fallback");
				this.svgEl.appendChild(path);
				p.path = path;
			}
			p.path.setAttribute("d", d);

			// 父卡片底部 -> 各子卡片顶部(纵向连线)
			const kids = this.anchors.filter(
				(k) => k.parentId === p.id && k.card && !k.hidden
			);
			if (kids.length > 0) {
				const parentBottom = cardTop + (p.card.offsetHeight || 0);
				for (const k of kids) {
					if (!k.card) continue;
					const kRect = k.card.getBoundingClientRect();
					const kTop = kRect.top - innerRect.top;
					const kLeft = kRect.left - innerRect.left;
					const kd = connectorPathVertical(cardLeft, parentBottom, kLeft, kTop);
					if (!k.path) {
						const kp = createSvg("path");
						kp.addClass("read-lens-article__line");
						kp.addClass("read-lens-article__line--child");
						this.svgEl.appendChild(kp);
						k.path = kp;
					}
					k.path.setAttribute("d", kd);
				}
			}
		}
	}

	/** 测量锚点几何;成功写入 a.geom 并返回 true。 */
	private measureAnchor(a: Anchor, innerRect: DOMRect, index?: TextIndex | null): boolean {
		const boxes: Box[] = [];
		for (const m of a.marks) {
			if (!m.isConnected) continue;
			const r = m.getBoundingClientRect();
			if (r.width === 0 && r.height === 0) continue;
			boxes.push({
				left: r.left,
				top: r.top,
				right: r.right,
				bottom: r.bottom,
				width: r.width,
				height: r.height,
			});
		}
		// 没有高亮元素时,用 DOM Range 兜底测量位置。
		// 优先用**最新索引**按 plain 区间重新解析 —— 之前缓存的节点偏移在文本节点被
		// 后续高亮拆分后会失效(实测踩过:重开后手动词跑到末尾、连线变兜底虚线)。
		if (boxes.length === 0) {
			const tryRange = (node: Text, start: number, end: number): boolean => {
				try {
					const len = node.nodeValue?.length ?? 0;
					const s0 = Math.max(0, Math.min(start, len));
					const e0 = Math.max(s0, Math.min(end, len));
					if (e0 <= s0) return false;
					const r = (node.ownerDocument ?? activeDocument).createRange();
					r.setStart(node, s0);
					r.setEnd(node, e0);
					const rect = r.getBoundingClientRect();
					if (rect.width === 0 && rect.height === 0) return false;
					boxes.push({
						left: rect.left,
						top: rect.top,
						right: rect.right,
						bottom: rect.bottom,
						width: rect.width,
						height: rect.height,
					});
					return true;
				} catch {
					return false;
				}
			};

			let done = false;
			if (index && a.range) {
				const piece = index.pieces.find(
					(p) => a.range!.start >= p.start && a.range!.start < p.end
				);
				if (piece) {
					done = tryRange(
						piece.node,
						a.range.start - piece.start,
						Math.min(piece.text.length, a.range.end - piece.start)
					);
				}
			}
			if (!done && a.domRange && a.domRange.node.isConnected) {
				tryRange(a.domRange.node, a.domRange.start, a.domRange.end);
			}
		}

		const u = unionBoxes(boxes);
		if (!u) {
			a.geom = null;
			return false;
		}
		a.geom = {
			right: u.right - innerRect.left,
			centerY: (u.top + u.bottom) / 2 - innerRect.top,
			top: u.top - innerRect.top,
		};
		return true;
	}

	/**
	 * 高亮失效时(被移除/不可测)尝试在当前 DOM 里重新定位并重新包裹。
	 * 每个锚点最多重试 2 次,避免死循环。
	 */
	private tryReanchor(a: Anchor): boolean {
		a.reanchorTries = (a.reanchorTries ?? 0) + 1;
		if (a.reanchorTries > 2) return false;

		const index = this.buildIndex();
		let start = -1;
		let end = -1;
		if (a.kind === "difficult") {
			const hit = locateQuote(index.plain, a.text, { minScore: 0.7 });
			if (hit) {
				const r = trimRange(index.plain, hit.start, hit.end);
				start = r.start;
				end = r.end;
			}
		} else {
			const re = new RegExp(`\\b${escapeRegExp(a.text)}(?:s|es|ed|ing|d)?\\b`, "i");
			const m = re.exec(index.plain);
			if (m) {
				const r = trimRange(index.plain, m.index, m.index + m[0].length);
				start = r.start;
				end = r.end;
			}
		}
		if (start < 0) return false;

		// 清掉失效的旧高亮(仍在 DOM 里则解包,保留原文)
		for (const m of a.marks) {
			const parent = m.parentNode;
			if (!parent) continue;
			while (m.firstChild) parent.insertBefore(m.firstChild, m);
			parent.removeChild(m);
			parent.normalize();
		}
		const marks = this.applyWrap(
			planWrap(index, start, end),
			a.kind === "difficult"
				? "read-lens-al-hl read-lens-al-hl--strong"
				: "read-lens-al-hl read-lens-al-hl--vocab",
			a.id
		);
		if (marks.length === 0) return false;
		a.marks = marks;
		this.bindMarks(a);
		return true;
	}
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 摘要的纯文本(复制用)。 */
function summaryText(s: { gist: string; points: string[]; tags: string[] }): string {
	const lines = [s.gist];
	for (const p of s.points) lines.push(`- ${p}`);
	if (s.tags.length > 0) lines.push(s.tags.map((t) => `#${t}`).join(" "));
	return lines.join("\n");
}

/** 时间值只取日期部分(2026-11-17T00:00:00 → 2026-11-17);认不出就原样返回。 */
function shortDate(v: string): string {
	const m = v.trim().match(/^(\d{4}-\d{2}-\d{2})/);
	return m ? m[1] : v.trim();
}

/** 链接的域名(x.com);解析失败返回原串。 */
function hostOf(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return url;
	}
}
