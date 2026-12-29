// 整篇文章分析:双栏精读视图(MarginNote 式)。
//
// 布局:左右两栏放在**同一个滚动容器**里 —— 因此不需要做滚动同步。
//   左栏:渲染后的原文,重点词/词组/难点句用 <mark> 高亮
//   右栏:讲解卡片(难点句 + 关键词组),绝对定位到锚点的 y 坐标
//   SVG 覆盖层:从高亮右缘到卡片左缘的贝塞尔连线
//
// **单个单词不出右栏卡片**(右栏会被单词卡挤满):正文里的重点词只高亮,
// 点击才在词旁边弹出释义浮层。右栏只放难点句和关键词组的讲解。
//
// 纯逻辑(偏移量计算、卡片排布、连线路径、浮层定位)都在 article/domtext.ts 里,可单测;
// 本文件只做 DOM 操作与 Obsidian API 交互。

import {
	ButtonComponent,
	DropdownComponent,
	ItemView,
	MarkdownRenderer,
	Menu,
	Modal,
	Notice,
	setIcon,
	TFile,
	ToggleComponent,
	WorkspaceLeaf,
	type ViewStateResult,
} from "obsidian";
import type ReadLensPlugin from "../main";
import type { Chunk } from "./chunk";
import type { ArticlePhrase, ArticleVocab } from "./prompt";
import type { DictEntry } from "../dict";
import { isMastered } from "../library/mastered";
import { createSpeakButton } from "../speak-button";
import { formatAddedAt, isRead } from "../library/index";
import { bodyHasHeading, extractMeta } from "../library/meta";
import {
	emptyStore,
	findChunk,
	mergeChunks,
	pendingHashes,
	missingPhrases,
	addManualWord,
	removeWord,
	isRemoved,
	removeQuote,
	isQuoteRemoved,
	addManualQuote,
	updateManualQuote,
	removeManualQuote,
	mergeVocab,
	getParagraphTranslation,
	withParagraphTranslation,
	quoteKey,
	setSummary,
	isSummaryFresh,
	type ArticleStore,
	type ArticleSummary,
	type ChunkResult,
} from "./store";
import { locateQuote } from "./anchor";
import { inflectedForms } from "../lemma";
import { sentenceAround, wordPattern } from "../vocab/context";
import { examLabels } from "../labels";
import { displayPos, metaChips, shortenContext } from "./word-card";
import {
	isTranslatableBlock,
	isTranslatableParagraph,
	paragraphKey,
	runTranslations,
} from "./translate";
import { ARTICLE_FONTS, DEFAULT_ARTICLE_FONT, fontClass, normalizeFontId } from "./fonts";
import type { BlockKind } from "./translate";
import {
	BLOCK_TAGS,
	buildTextIndex,
	planWrap,
	trimRange,
	dropOverlapping,
	unionBoxes,
	connectorPath,
	layoutCardsMixed,
	placePopover,
	planCells,
	readTier,
	revealScrollTop,
	showsTranslation,
	type TextIndex,
	type Box,
	type ReadLayout,
} from "./domtext";

import { VIEW_TYPE_ARTICLE, VIEW_TYPE_LIBRARY } from "../view-types";
export { VIEW_TYPE_ARTICLE };

/** 悬停多久后展开单词卡片 / 鼠标移开多久后收起(毫秒)。留一点延迟避免划过文字时乱弹。 */
const POPOVER_HOVER_OPEN_MS = 220;
const POPOVER_HOVER_CLOSE_MS = 280;

/**
 * 一个锚点 = 左栏高亮 + (右栏卡片 + 连线)。
 * 单词(vocab)只有高亮,点击弹浮层;难点句与词组才有右栏卡片。
 */
interface Anchor {
	id: string;
	kind: "difficult" | "vocab" | "phrase";
	/** 难点:原文片段;词汇:词形;词组:原文片段 */
	text: string;
	/** 讲解(难点) */
	explain?: string;
	/** 翻译(手动添加的句子才有) */
	translation?: string;
	/** 用户手动添加(选中句子后手动分析)—— 卡片上标「手动添加」 */
	manual?: boolean;
	/** 词汇条目 */
	vocab?: ArticleVocab;
	/** 词组条目 */
	phrase?: ArticlePhrase;
	/** 左栏高亮元素(可能多个) */
	marks: HTMLElement[];
	/** 右栏卡片(单词没有) */
	card: HTMLElement | null;
	/** 连线 */
	path: SVGPathElement | null;
	/** 锚点在容器内的几何(每次重排更新) */
	geom: { right: number; centerY: number; top: number } | null;
	/** 锚点在 plain 里的区间(用于避免与后加入的高亮重叠) */
	range?: { start: number; end: number };
	/** 重新定位已尝试次数(防止死循环) */
	reanchorTries?: number;
}

/**
 * 段落翻译条目:正文段落 + 行尾的翻译按钮 + 紧挨在段落下方的译文块(单栏用)。
 * 单独成列表(不进 anchors):段落不是高亮,不能被解包 / 重定位 / 搜索。
 */
interface ParaItem {
	key: string;
	/** 段落原文(装饰前取好,不含按钮) */
	text: string;
	/** 段落元素 */
	para: HTMLElement;
	/** 行尾的翻译按钮 */
	btn: HTMLElement;
	open: boolean;
	/** 正在请求译文 */
	loading: boolean;
	/** 翻译失败的原因(给「重试」,不再自动重试) */
	error?: string;
	/** 单栏:单独点开 / 收起的这一段(没有记录 = 跟随「展示译文」) */
	override?: boolean;
	/** 紧挨在段落下方的译文块(收起时移除) */
	card: HTMLElement | null;
}

/**
 * 阅读模式的译文单元格:原文块 + 紧跟其后的译文单元格。
 * 单元格是左栏网格的第二列(窄屏落到下一行),不进 anchors、不参与卡片排布。
 */
interface CellItem {
	/** 缓存 key(与精读模式的段落译文共用同一份) */
	key: string;
	/** 送去翻译的原文 */
	text: string;
	kind: BlockKind;
	block: HTMLElement;
	cell: HTMLElement;
	loading: boolean;
	error?: string;
	/** 正文顶部的大标题(文章信息区里):没有独立单元格,译文用括号跟在标题后面 */
	title?: boolean;
}

/** 阅读模式:容器宽度 < 这个值(em)时译文落到段后(中英上下对照);否则原文 | 译文两栏。 */
const READ_COLS_EM = 60;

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

	private crumbTitleEl!: HTMLElement;
	private cancelBtn!: HTMLButtonElement;
	/** 主操作按钮:随文章状态在「分析本文 / 重新分析」之间切换,分析进行中隐藏 */
	private analyzeBtn!: HTMLButtonElement;
	/** 主操作旁边的下拉(其余分析操作) */
	private analyzeMenuBtn!: HTMLButtonElement;
	private statusEl!: HTMLElement;
	private addedEl!: HTMLElement;
	/** 「标为已读 / 已读」按钮(只有已加入阅读库的文章才显示) */
	private readBtn!: HTMLButtonElement;
	/** 当前文章是否在阅读库里 / 是否已读 */
	private inLibrary = false;
	private isRead = false;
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
	/** 段落翻译条目(每个可翻译段落一个;点开才出右栏卡片) */
	private paraItems: ParaItem[] = [];
	/** 译文的排法:单栏(译文在段落后,默认)| 双栏(原文 | 译文并排);记在视图状态里 */
	private layout: ReadLayout = "single";
	/** 单栏:每段下方展示译文 */
	private showTr = false;
	/** 右栏展示讲解卡片(摘要 + 难点句 / 词组卡片与连线) */
	private showCards = false;
	/** 容器宽度档位(双栏用):cols = 两栏;stack = 窄窗口回落单栏 */
	private tier: "cols" | "stack" = "cols";
	/** 双栏的译文单元格(每个可翻译的顶层块一个) */
	private cells: CellItem[] = [];
	/** 批量翻译进行中 */
	private translating = false;
	private trAbort: AbortController | null = null;
	/** 翻译轮次:换文章 / 取消 / 关闭视图都会 +1,旧回调不再动界面 */
	private trRun = 0;
	/** 译文写盘串成一条队列:并发完成时也保证后写的不会被先写的盖掉 */
	private saveQueue: Promise<void> = Promise.resolve();
	/** 状态栏文案(不含译文进度) */
	private statusBase = "";
	// 工具条:快速设置(齿轮)
	private quickBtn!: HTMLButtonElement;
	/** 快速设置浮层(挂在 body 上,固定定位;没开时为 null) */
	private quickEl: HTMLElement | null = null;

	// ---- 单词浮层(点击正文里高亮的词才弹出;右栏不出单词卡) ----
	private popEl: HTMLElement | null = null;
	/** 浮层对应的锚点 id(弱高亮的词没有锚点,为 null) */
	private popAnchorId: string | null = null;
	/** 浮层对应的正文高亮元素 */
	private popMark: HTMLElement | null = null;
	/** 悬停展开 / 移开收起浮层的定时器 */
	private popHoverTimer: number | null = null;
	private popCloseTimer: number | null = null;
	/** 点击固定的浮层:鼠标移开也不收起;再次点击或点外面才关 */
	private popPinned = false;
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

		// 已读标记:读完顺手点一下。还没打开文章 / 文章不在阅读库里时隐藏。
		this.readBtn = this.iconBtn(actions, "check", "标为已读");
		this.readBtn.addClass("read-lens-hidden");
		this.readBtn.addEventListener("click", () => {
			void this.toggleRead();
		});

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
			menu.addItem((item) =>
				item
					.setTitle("右侧展示单词卡片")
					.setIcon(this.wordCardsOn() ? "check" : "square")
					.onClick(() => {
						void this.toggleWordCards();
					})
			);
			menu.showAtMouseEvent(ev);
		});

		// 取消只在分析进行中出现,平时完全隐藏
		this.cancelBtn = this.iconBtn(actions, "x", "取消", "read-lens-btn--llm");
		this.cancelBtn.addClass("read-lens-hidden");
		this.cancelBtn.addEventListener("click", () => this.cancel());

		// 生词本入口(纯图标)
		const vocabBtn = this.iconBtn(actions, "bookmark", "", "", "打开生词本");
		vocabBtn.addEventListener("click", () => {
			void this.plugin.activateVocabView();
		});

		// 快速设置(纯图标,工具条最右):阅读时最常改的几项,点开即改
		this.quickBtn = this.iconBtn(actions, "settings", "", "", "快速设置");
		this.quickBtn.addEventListener("click", () => this.toggleQuick());

		// 搜索栏(默认隐藏)
		this.searchBarEl = root.createDiv({ cls: "read-lens-al-search" });
		this.searchBarEl.addClass("read-lens-hidden");
		const sIcon = this.searchBarEl.createSpan({ cls: "read-lens-btn__icon" });
		setIcon(sIcon, "search");
		this.searchInputEl = this.searchBarEl.createEl("input", {
			cls: "read-lens-al-search__input",
			attr: { type: "text", placeholder: "搜索单词 / 词组…" },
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

		// 单词浮层:点浮层外面 / 按 Esc 关闭;正文滚动时跟着词走(滚出视野就关)
		const doc = this.contentEl.doc;
		this.registerDomEvent(doc, "mousedown", (ev) => this.onDocMouseDown(ev));
		this.registerDomEvent(doc, "keydown", (ev) => {
			if (ev.key !== "Escape") return;
			this.closePopover();
			this.closeQuick();
		});
		// 齿轮在正文滚动区之外,滚动正文不会移动它,快速设置保持打开
		this.registerDomEvent(this.scrollEl, "scroll", () => this.followPopover());

		// 选中单词 -> 右键 -> 标为重点词 / 加入生词本
		this.registerDomEvent(this.leftEl, "contextmenu", (ev) => {
			void this.onArticleContextMenu(ev);
		});

		this.applyHighlightTheme();
		this.applyArticleFont();

		this.resizeObs = new ResizeObserver(() => {
			this.applyTier();
			this.relayout();
			// 浮层按齿轮按钮定位:容器尺寸变了就重新摆,**不能收起** ——
			// 换字体 / 重排会让正文高度变化,一收起用户刚选完字体面板就没了(实测踩过)
			this.positionQuick();
		});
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
		return {
			...super.getState(),
			sourcePath: this.sourcePath,
			layout: this.layout,
			showTr: this.showTr,
			showCards: this.showCards,
		};
	}

	/** 布局恢复:按保存的路径重新打开文章。 */
	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		await super.setState(state, result);
		const s = state as {
			sourcePath?: unknown;
			layout?: unknown;
			showTr?: unknown;
			showCards?: unknown;
		} | null;
		// 译文的排法与两个展示开关跟着视图状态走(重载后恢复成关掉之前的样子;旧状态没有这些字段 = 默认值)
		if (s?.layout === "single" || s?.layout === "double") this.layout = s.layout;
		if (typeof s?.showTr === "boolean") this.showTr = s.showTr;
		if (typeof s?.showCards === "boolean") this.showCards = s.showCards;
		if (this.leftEl) this.applyLayout();
		const path = s?.sourcePath;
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
		this.invalidateTranslation();
		this.cancelReveal();
		this.closePopover();
		this.closeQuick();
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

	// ------------------------------------------------------------------ 搜索(重点词 / 词组)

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

	/** 清除搜索结果(不改动任何高亮 / 卡片)。 */
	clearSearch(): void {
		this.searchHits = [];
		this.searchPos = -1;
		this.searchCountEl?.setText("");
		this.searchDefEl?.setText("");
	}

	/**
	 * 在重点词与词组里搜索(词形 / 释义 / 讲解命中即可)。搜索只负责**定位**,不再隐藏卡片:
	 * 单词滚到正文高亮并弹出释义,词组滚到右栏卡片。
	 */
	async runSearch(query: string): Promise<void> {
		const q = query.trim().toLowerCase();
		if (!q) {
			this.clearSearch();
			return;
		}

		const hits: Anchor[] = [];
		let total = 0;
		for (const a of this.anchors) {
			if (a.kind === "difficult") continue;
			total++;
			const fields =
				a.kind === "vocab"
					? [a.vocab?.word ?? a.text, a.vocab?.meaning, a.vocab?.reason]
					: [a.phrase?.phrase ?? a.text, a.phrase?.usage];
			if (fields.some((s) => s?.toLowerCase().includes(q))) hits.push(a);
		}
		// 按正文顺序排,上一个 / 下一个才符合阅读顺序
		hits.sort((x, y) => (x.range?.start ?? 0) - (y.range?.start ?? 0));

		this.searchHits = hits;
		this.searchPos = -1;
		this.searchCountEl.setText(hits.length > 0 ? `${hits.length} / ${total}` : `0 / ${total}`);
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

	/** 在匹配项之间跳转:有右栏卡片的滚到卡片并固定选中;单词滚到正文高亮并弹出释义。 */
	gotoMatch(delta: number): void {
		const n = this.searchHits.length;
		if (n === 0) return;
		if (this.searchPos < 0) this.searchPos = 0;
		else this.searchPos = (this.searchPos + delta + n) % n;
		const a = this.searchHits[this.searchPos];
		this.searchCountEl.setText(`${this.searchPos + 1} / ${n}`);

		if (a.card && this.cardsVisible()) {
			a.card.scrollIntoView({ block: "center", behavior: "smooth" });
			this.pin(a.id);
			return;
		}
		const mark = a.marks.find((m) => m.isConnected);
		if (!mark) return;
		// 单词不在视野里就先**立即**滚过去(不用平滑滚动:浮层要马上贴着词出现)
		const view = this.scrollEl.getBoundingClientRect();
		const r = mark.getBoundingClientRect();
		if (r.top < view.top || r.bottom > view.bottom) {
			mark.scrollIntoView({ block: "center" });
		}
		this.openWordPopover(a, mark, true);
	}

	/** 固定选中某张卡片(已固定则不动)。 */
	private pin(id: string): void {
		if (this.pinnedId === id) return;
		if (this.pinnedId) this.setActive(this.pinnedId, false);
		this.pinnedId = id;
		this.setActive(id, true);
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

	/** 设置:右栏是否出单词卡片(关闭时单词只在正文高亮,点击弹浮层)。 */
	private wordCardsOn(): boolean {
		return !!this.plugin.settings.articleWordCards;
	}

	/** 工具条菜单里切换「右侧展示单词卡片」(写设置并重画,不重新分析)。 */
	private async toggleWordCards(): Promise<void> {
		this.plugin.settings.articleWordCards = !this.wordCardsOn();
		await this.plugin.saveSettings();
		await this.rerender();
		new Notice(
			this.wordCardsOn() ? "ReadLens:右栏已展示单词卡片" : "ReadLens:单词改为点击弹出释义卡"
		);
	}

	/**
	 * 设置「右侧展示单词卡片」变更后:按新设置把已有的分析结果重画一遍(不调 LLM)。
	 * 视图层对外的方法,插件在保存设置后对每个打开的精读视图调用。
	 */
	async refreshWordCards(): Promise<void> {
		await this.rerender();
	}

	/** 按当前侧车内容重画全部高亮与卡片(不重新分析)。 */
	private async rerender(): Promise<void> {
		if (!this.markdown) return;
		this.clearResults();
		this.renderSummary();
		this.applyManualQuotes();
		this.applyCached();
		await this.applyManualVocabEnriched();
		await this.applyWeakHighlight();
	}

	/** 把词加入 Canvas 生词本(带上原句作为上下文),并把按钮置为已添加。 */
	private async addWordToCanvas(
		v: { word: string; phonetic?: string; meaning?: string; tag?: string; reason?: string },
		btn: HTMLElement,
		wordKey: string,
		sentence: string | undefined
	): Promise<void> {
		if (this.canvasWords.has(wordKey)) {
			new Notice(`${wordKey} 已在生词本里`);
			return;
		}
		await this.plugin.addArticleWordToCanvas(v, this.sourcePath, sentence);
		this.canvasWords.add(wordKey);
		const iconSpan = btn.querySelector(".read-lens-btn__icon");
		if (iconSpan) setIcon(iconSpan as HTMLElement, "check");
		btn.addClass("is-added");
	}

	/** 取某个锚点(词 / 词组)所在的原句,作为生词本的上下文。 */
	private sentenceForAnchor(a: Anchor): string | undefined {
		const index = this.buildIndex();
		if (a.range) {
			const s = sentenceAround(index.plain, a.range.start, a.range.end);
			if (s) return s;
		}
		if (a.kind === "vocab") return this.sentenceForWord(index.plain, a.text);
		// 词组 / 难点句是原文逐字片段:按 quote 定位(没有区间时)
		const hit = locateQuote(index.plain, a.text, { minScore: 0.7 });
		if (!hit) return undefined;
		return sentenceAround(index.plain, hit.start, hit.end) || undefined;
	}

	/** 把词组加入 Canvas 生词本(保留讲解与原句),并把按钮置为已添加。 */
	private async addPhraseToCanvas(
		a: Anchor,
		btn: HTMLElement,
		key: string
	): Promise<void> {
		if (this.canvasWords.has(key)) {
			new Notice(`${key} 已在生词本里`);
			return;
		}
		const phrase = (a.phrase?.phrase ?? a.text).replace(/\s+/g, " ").trim();
		if (!phrase) return;
		await this.plugin.addArticlePhraseToCanvas(
			phrase,
			a.phrase?.usage ?? "",
			this.sourcePath,
			this.sentenceForAnchor(a)
		);
		this.canvasWords.add(key);
		const iconSpan = btn.querySelector(".read-lens-btn__icon");
		if (iconSpan) setIcon(iconSpan as HTMLElement, "check");
		btn.addClass("is-added");
	}

	/** 在全文里找某个词所在的原句(没有区间时用)。 */
	private sentenceForWord(plain: string, word: string): string | undefined {
		const re = this.wordRegex(word, "i");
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
		this.applyParagraphTranslation();
		this.applyLayout();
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
		this.invalidateTranslation();
		this.sourcePath = file.path;
		// 让 Obsidian 把新路径存进布局(否则重载后恢复的还是旧文章)
		void this.app.workspace.requestSaveLayout();
		this.updateBreadcrumb(file.basename);
		this.applyHighlightTheme();
		this.applyArticleFont();
		void this.updateLibraryInfo();
		// 「已添加」状态以生词本为准,重开文章后不会丢
		this.canvasWords = await this.plugin.getCanvasWords();
		this.mastered = await this.plugin.loadMastered();
		this.markdown = await this.plugin.readNote(file);
		this.clearResults();
		await this.renderArticle(file);

		this.chunks = this.plugin.planChunks(this.markdown);
		this.store = await this.plugin.loadArticleStore(this.sourcePath);
		this.refreshTranslations();
		this.summaryError = null;
		this.renderSummary();
		const model = this.plugin.settings.llmModel;
		const hashes = this.chunks.map((c) => c.hash);
		const pending = pendingHashes(this.store, hashes, model);
		// 旧版缓存里没有词组:这些块也得重新分析一遍才能补上
		const stale = missingPhrases(this.store, hashes);
		const todo = new Set([...pending, ...stale]);
		const cached = this.chunks.length - todo.size;
		this.refreshAnalyzeButton();

		// 先把命中缓存的块渲染出来(零成本)
		this.applyManualQuotes();
		this.applyCached();
		await this.applyManualVocabEnriched();

		if (this.chunks.length === 0) {
			this.setStatus("没有可分析的英文内容");
		} else if (todo.size === 0) {
			this.setStatus(
				`已从缓存加载:${this.chunks.length} 块,${this.countCards()} 条讲解`
			);
		} else if (stale.length > 0 && pending.length === 0) {
			this.setStatus(
				`已加载旧版结果(${stale.length} 块不含词组)—— 点「分析本文」重新分析以补充词组`
			);
		} else if (cached > 0) {
			this.setStatus(
				`缓存命中 ${cached}/${this.chunks.length} 块,还有 ${todo.size} 块待分析 —— 点「分析本文」`
			);
		} else {
			this.setStatus(
				`共 ${this.plugin.countWords(this.markdown)} 词 / ${this.chunks.length} 块 —— 点「分析本文」开始`
			);
		}
	}

	/**
	 * 把侧车里命中当前分块哈希的结果渲染出来。
	 * @param onlyCurrent 只渲染当前版本的结果(带 phrases 字段)。
	 *   「分析本文」马上要重算旧版块时用 —— 否则旧内容先画一遍,新结果回来会叠成两份。
	 */
	private applyCached(onlyCurrent = false): void {
		if (!this.store) return;
		for (const c of this.chunks) {
			const r = findChunk(this.store, c.hash);
			if (!r) continue;
			if (onlyCurrent && !Array.isArray(r.phrases)) continue;
			this.applyChunkResult(r);
		}
	}

	/** 这个锚点会不会在右栏出卡片(难点句 / 词组一定出;单词看设置)。 */
	private hasRightCard(a: Anchor): boolean {
		return a.kind !== "vocab" || this.wordCardsOn();
	}

	/** 右栏讲解卡片的数量(难点句 + 词组;开启单词卡片时含单词)。 */
	private countCards(): number {
		return this.anchors.filter((a) => this.hasRightCard(a)).length;
	}

	/** 显示该文章加入阅读库的时间与已读状态(不在库里则都隐藏)。 */
	private async updateLibraryInfo(): Promise<void> {
		if (!this.addedEl) return;
		const lib = await this.plugin.loadLibrary();
		const item = lib.items.find((it) => it.path === this.sourcePath);
		const added = formatAddedAt(item?.addedAt);
		this.addedEl.setText(added ? `加入于 ${added}` : "");
		this.inLibrary = !!item;
		this.isRead = !!item && isRead(item);
		this.renderReadBtn();
	}

	/** 刷新「标为已读 / 已读」按钮(不在阅读库里就隐藏)。 */
	private renderReadBtn(): void {
		if (!this.readBtn) return;
		this.readBtn.toggleClass("read-lens-hidden", !this.inLibrary);
		this.readBtn.toggleClass("is-on", this.isRead);
		const text = this.isRead ? "已读" : "标为已读";
		const tip = this.isRead ? "已读(点击标为未读)" : "标为已读";
		this.setBtnText(this.readBtn, text);
		this.readBtn.setAttribute("title", tip);
		this.readBtn.setAttribute("aria-label", tip);
		const iconSpan = this.readBtn.querySelector(".read-lens-btn__icon");
		if (iconSpan) setIcon(iconSpan as HTMLElement, this.isRead ? "check-check" : "check");
	}

	/** 切换当前文章的已读 / 未读(写阅读库清单)。 */
	private async toggleRead(): Promise<void> {
		if (!this.sourcePath || !this.inLibrary) return;
		const next = !this.isRead;
		await this.plugin.setArticleRead(this.sourcePath, next);
		this.isRead = next;
		this.renderReadBtn();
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
		this.decorateParagraphs();
	}

	/**
	 * 在每个可翻译段落的行尾放一个翻译按钮(行内元素,不撑出额外空行)。
	 * 单栏下点开后在段落正下方展开译文;按钮本身没有文本节点,buildIndex 也会跳过它。
	 */
	private decorateParagraphs(): void {
		this.paraItems = [];
		for (const p of Array.from(this.leftEl.querySelectorAll("p"))) {
			if (p.closest(".read-lens-article__meta")) continue;
			const text = p.textContent ?? "";
			if (!isTranslatableParagraph(text)) continue;
			const key = paragraphKey(text);

			const btn = p.createEl("button", {
				cls: "read-lens-para-tr__btn read-lens-iconbtn",
				attr: { "aria-label": "翻译这一段", title: "翻译这一段" },
			});
			setIcon(btn.createSpan({ cls: "read-lens-btn__icon" }), "globe");
			const item: ParaItem = {
				key,
				text,
				para: p,
				btn,
				open: false,
				loading: false,
				card: null,
			};
			btn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				this.togglePara(item);
			});
			btn.addEventListener("mouseenter", () => this.setParaActive(item, true));
			btn.addEventListener("mouseleave", () => this.setParaActive(item, false));
			this.paraItems.push(item);
		}
		this.buildCells();
	}

	/** 行尾的翻译按钮:单栏下单独展开 / 收起这一段的译文(缺的段落随即翻译)。 */
	private togglePara(item: ParaItem): void {
		item.override = !showsTranslation(this.layout, this.showTr, item.override);
		this.refreshTranslations();
	}

	/** 按当前布局与开关把一个段落的译文块摆好:单栏 = 段落下方的纯文本;双栏 = 不显示(译文在单元格)。 */
	private syncParaItem(item: ParaItem): void {
		const show =
			this.layout === "single" &&
			showsTranslation(this.layout, this.showTr, item.override);
		if (!show) {
			if (item.open) this.closeParaCard(item);
			return;
		}
		this.openParaCard(item);
		if (item.error) this.showParaError(item, item.error);
		else this.setParaCardText(item, getParagraphTranslation(this.store, item.key) ?? "翻译中…");
	}

	/** 在段落正下方插入译文块(纯文本,没有卡片外框;再点一次行尾按钮收起)。 */
	private openParaCard(item: ParaItem): void {
		if (item.card?.isConnected) {
			item.open = true;
			return;
		}
		const card = item.para.doc.createElement("div");
		card.className = "read-lens-para-tr";
		card.setText("翻译中…");
		// 悬停译文时让行尾的翻译按钮亮起来
		card.addEventListener("mouseenter", () => this.setParaActive(item, true));
		card.addEventListener("mouseleave", () => this.setParaActive(item, false));
		// 与下一段的间距沿用这一段自己的下边距(展开时它被收掉了,否则译文会贴得比正常段间距更近)
		const gap = item.para.win.getComputedStyle(item.para).marginBottom;
		if (gap) card.setCssProps({ "--read-lens-para-tr-gap": gap });
		// 紧挨着这一段插在它下面
		item.para.after(card);
		item.card = card;
		item.open = true;
		item.btn.addClass("is-on");
		item.para.addClass("is-para-tr-open");
	}

	/** 收起译文:移除段落下方的译文块。 */
	private closeParaCard(item: ParaItem): void {
		item.open = false;
		item.loading = false;
		item.btn.removeClass("is-on");
		item.para.removeClass("is-para-tr-open");
		item.card?.remove();
		item.card = null;
	}

	private setParaCardText(item: ParaItem, text: string): void {
		item.card?.setText(text);
	}

	private setParaActive(item: ParaItem, on: boolean): void {
		item.btn.toggleClass("is-active", on);
		item.card?.toggleClass("is-active", on);
	}

	/** 在译文位置显示失败原因和「重试」按钮。 */
	private showParaError(item: ParaItem, msg: string): void {
		const card = item.card;
		if (!card) return;
		card.empty();
		card.createSpan({ text: `翻译失败:${msg} ` });
		const retry = card.createEl("button", { cls: "read-lens-para-tr__retry", text: "重试" });
		retry.addEventListener("click", (ev) => {
			ev.stopPropagation();
			item.error = undefined;
			this.refreshTranslations();
		});
	}

	/** 按设置显示/隐藏段落翻译按钮(设置页改动时调用)。 */
	applyParagraphTranslation(): void {
		this.contentEl.toggleClass(
			"read-lens-article--no-para-trans",
			this.plugin.settings.paragraphTranslation === false
		);
	}

	/** 按设置应用文章正文字体:只切根容器 class,字体栈在 styles.css。 */
	applyArticleFont(): void {
		const cur = normalizeFontId(this.plugin.settings.articleFont);
		for (const f of ARTICLE_FONTS) {
			if (f.id === DEFAULT_ARTICLE_FONT) continue; // 跟随主题:没有 class
			this.contentEl.toggleClass(fontClass(f.id), f.id === cur);
		}
	}

	// ------------------------------------------------------------------ 快速设置(工具条齿轮)

	/** 点齿轮:开 / 关快速设置浮层。 */
	private toggleQuick(): void {
		if (this.quickEl) this.closeQuick();
		else this.openQuick();
	}

	/** 打开快速设置浮层(挂在 body 上、固定定位,坐标由 placePopover 算)。 */
	private openQuick(): void {
		this.closePopover();
		this.closeQuick();
		const panel = this.contentEl.doc.body.createDiv({ cls: "read-lens-quick" });
		this.quickEl = panel;
		this.quickBtn.addClass("is-on");
		this.buildQuick(panel);
		this.positionQuick();
	}

	private closeQuick(): void {
		this.quickEl?.remove();
		this.quickEl = null;
		this.quickBtn?.removeClass("is-on");
	}

	/** 浮层贴着齿轮按钮下方、右对齐到视图边缘(放不下就翻到上方)。 */
	private positionQuick(): void {
		const panel = this.quickEl;
		if (!panel) return;
		const r = this.quickBtn.getBoundingClientRect();
		const host = this.contentEl.getBoundingClientRect();
		const pos = placePopover({
			anchor: { left: r.left, top: r.top, bottom: r.bottom },
			width: panel.offsetWidth,
			height: panel.offsetHeight,
			host: { left: host.left, top: host.top, right: host.right, bottom: host.bottom },
		});
		panel.setCssProps({
			"--read-lens-quick-left": `${pos.left}px`,
			"--read-lens-quick-top": `${pos.top}px`,
		});
	}

	/**
	 * 快速设置的内容:文章字体、高亮样式、弱高亮、右侧单词卡片、段落翻译按钮、悬停展开单词卡片。
	 * 每项改完立刻写设置并应用到所有打开的精读视图(走插件的 refresh*,与设置页同一套)。
	 */
	private buildQuick(panel: HTMLElement): void {
		const st = this.plugin.settings;
		// 先应用到界面再写盘:效果不等磁盘(实测写盘偶尔要几百毫秒,等它会让开关看起来没反应)
		const apply = async (effect?: () => Promise<void> | void): Promise<void> => {
			if (effect) await effect();
			await this.plugin.saveSettings();
		};

		panel.createDiv({ cls: "read-lens-quick__title", text: "快速设置" });

		// 下拉:图标 + 名称 + 说明在上,下拉整行在下(字体名较长,横排放不下)
		const selectRow = (
			icon: string,
			name: string,
			desc: string,
			build: (ctl: HTMLElement) => void
		): void => {
			const row = panel.createDiv({ cls: "read-lens-quick__row read-lens-quick__row--stack" });
			setIcon(row.createSpan({ cls: "read-lens-quick__icon" }), icon);
			const body = row.createDiv({ cls: "read-lens-quick__body" });
			body.createDiv({ cls: "read-lens-quick__name", text: name });
			body.createDiv({ cls: "read-lens-quick__desc", text: desc });
			build(body.createDiv({ cls: "read-lens-quick__ctl" }));
		};
		// 开关:图标 + 名称 + 说明在左,开关在右
		const toggleRow = (
			icon: string,
			name: string,
			desc: string,
			value: boolean,
			onChange: (v: boolean) => void
		): void => {
			const row = panel.createDiv({ cls: "read-lens-quick__row" });
			setIcon(row.createSpan({ cls: "read-lens-quick__icon" }), icon);
			const info = row.createDiv({ cls: "read-lens-quick__info" });
			info.createDiv({ cls: "read-lens-quick__name", text: name });
			info.createDiv({ cls: "read-lens-quick__desc", text: desc });
			const ctl = row.createDiv({ cls: "read-lens-quick__ctl" });
			new ToggleComponent(ctl).setValue(value).onChange((v) => onChange(v));
		};

		// 分段切换(单栏 | 双栏):两个按钮,选中的一项高亮
		const segRow = (
			icon: string,
			name: string,
			desc: string,
			options: { value: string; label: string; tip: string }[],
			value: string,
			onChange: (v: string) => void
		): void => {
			const row = panel.createDiv({ cls: "read-lens-quick__row" });
			setIcon(row.createSpan({ cls: "read-lens-quick__icon" }), icon);
			const info = row.createDiv({ cls: "read-lens-quick__info" });
			info.createDiv({ cls: "read-lens-quick__name", text: name });
			info.createDiv({ cls: "read-lens-quick__desc", text: desc });
			const seg = row.createDiv({ cls: "read-lens-quick__ctl" }).createDiv({
				cls: "read-lens-quick__seg",
			});
			for (const o of options) {
				const on = o.value === value;
				const btn = seg.createEl("button", {
					cls: on ? "is-on" : "",
					attr: { title: o.tip, "aria-pressed": String(on) },
				});
				btn.setText(o.label);
				btn.addEventListener("click", () => onChange(o.value));
			}
		};

		// ---- 阅读:译文布局(单栏 | 双栏)+ 展示译文(仅单栏)+ 右栏卡片 ----
		segRow(
			"columns-2",
			"译文布局",
			"单栏:译文在每段下方;双栏:原文 | 译文并排",
			[
				{ value: "single", label: "单栏", tip: "单栏:译文紧跟在每段下方" },
				{
					value: "double",
					label: "双栏",
					tip: "双栏:原文 | 译文并排(窗口太窄时自动回落单栏)",
				},
			],
			this.layout,
			(v) => {
				this.setLayout(v === "double" ? "double" : "single");
				this.rebuildQuick(); // 「阅读」组的行跟着布局变
			}
		);

		if (this.layout === "single") {
			toggleRow(
				"languages",
				"展示译文",
				"译文紧跟在每段下方;还没翻过的段落自动翻译",
				this.showTr,
				(v) => {
					this.setShowTr(v);
				}
			);
		}

		toggleRow(
			"panel-right",
			"展示卡片",
			"右栏的摘要与讲解卡片(难点句 / 词组),曲线连接",
			this.showCards,
			(v) => {
				this.setShowCards(v);
			}
		);

		selectRow("type", "文章字体", "原文与译文(含标题);讲解卡片保持界面字体", (ctl) => {
			const dd = new DropdownComponent(ctl);
			for (const f of ARTICLE_FONTS) dd.addOption(f.id, f.label);
			dd.setValue(normalizeFontId(st.articleFont)).onChange((v) => {
				st.articleFont = normalizeFontId(v);
				void apply(() => this.plugin.refreshArticleFont());
			});
		});

		selectRow("highlighter", "高亮样式", "难点句与重点词在正文里的标记方式", (ctl) => {
			const dd = new DropdownComponent(ctl);
			dd.addOption("fill", "背景高亮")
				.addOption("underline", "下划线")
				.addOption("dashed", "虚线");
			dd.setValue(st.vocabHighlightStyle ?? "fill").onChange((v) => {
				st.vocabHighlightStyle = v === "underline" || v === "dashed" ? v : "fill";
				void apply(() => this.plugin.refreshArticleHighlightStyle());
			});
		});

		toggleRow("spell-check", "精读弱高亮", "用本地词典标出较难的词(不耗 AI)", !!st.articleWeakHighlight, (v) => {
			st.articleWeakHighlight = v;
			void apply(() => this.plugin.refreshArticleHighlights());
		});

		toggleRow(
			"panel-right",
			"右侧展示单词卡片",
			"关闭时单词只在正文高亮,点击才弹释义",
			!!st.articleWordCards,
			(v) => {
				st.articleWordCards = v;
				void apply(() => this.plugin.refreshArticleWordCards());
			}
		);

		toggleRow(
			"globe",
			"段落翻译按钮",
			"单栏下每段行尾的小地球:只翻译这一段",
			st.paragraphTranslation !== false,
			(v) => {
				st.paragraphTranslation = v;
				void apply(() => this.plugin.refreshArticleParagraphTranslation());
			}
		);

		toggleRow("mouse-pointer-click", "悬停展开单词卡片", "鼠标停在高亮的单词上稍等即弹出释义", !!st.wordCardHover, (v) => {
			st.wordCardHover = v;
			void apply();
		});

		const foot = panel.createDiv({ cls: "read-lens-quick__foot" });
		const all = foot.createEl("button", {
			cls: "read-lens-quick__all",
			attr: { title: "打开 ReadLens 的全部设置" },
		});
		setIcon(all.createSpan({ cls: "read-lens-quick__all-icon" }), "settings");
		all.createSpan({ text: "全部设置…" });
		all.addEventListener("click", () => {
			this.closeQuick();
			this.plugin.openSettings();
		});
	}

	/** 布局变了:快速设置里「阅读」组的行跟着换(单栏才有「展示译文」),原地重画一遍。 */
	private rebuildQuick(): void {
		const panel = this.quickEl;
		if (!panel) return;
		panel.empty();
		this.buildQuick(panel);
	}

	// ------------------------------------------------------------------ 译文的排法(单栏 / 双栏)与右栏卡片

	/** 右栏讲解卡片当前是否可见(「展示卡片」)。关掉时点正文高亮弹浮层。 */
	private cardsVisible(): boolean {
		return this.showCards;
	}

	/** 切换译文的排法(单栏 / 双栏)。记在视图状态里,重载后恢复。 */
	private setLayout(layout: ReadLayout): void {
		if (this.layout === layout) return;
		this.layout = layout;
		this.closePopover();
		this.applyLayout();
		void this.app.workspace.requestSaveLayout();
	}

	/** 单栏:展示 / 收起全部译文(每段下方)。 */
	private setShowTr(on: boolean): void {
		if (this.showTr === on) return;
		this.showTr = on;
		this.refreshTranslations();
		void this.app.workspace.requestSaveLayout();
	}

	/** 展示 / 收起右栏讲解卡片。 */
	private setShowCards(on: boolean): void {
		if (this.showCards === on) return;
		this.showCards = on;
		this.closePopover();
		// 固定选中的卡片在右栏隐藏时也不显示
		if (!on && this.pinnedId) {
			this.setActive(this.pinnedId, false);
			this.pinnedId = null;
		}
		this.applyLayout();
		void this.app.workspace.requestSaveLayout();
	}

	/** 把布局 / 档位 / 右栏落到根容器的 class 上,并重画译文与卡片。 */
	private applyLayout(): void {
		const root = this.contentEl;
		root.toggleClass("read-lens-article--double", this.layout === "double");
		root.toggleClass("read-lens-article--cards", this.showCards);
		this.applyTier();
		this.refreshTranslations();
	}

	/** 按布局与容器宽度定档位:双栏要够宽才排得下,否则回落单栏。 */
	private applyTier(): void {
		if (!this.scrollEl) return;
		const em = parseFloat(this.scrollEl.win.getComputedStyle(this.scrollEl).fontSize) || 16;
		const tier = readTier(this.layout, this.scrollEl.clientWidth / em, READ_COLS_EM);
		this.tier = tier;
		this.contentEl.toggleClass("read-lens-article--tier-cols", tier === "cols");
		this.contentEl.toggleClass("read-lens-article--tier-stack", tier === "stack");
	}

	/**
	 * 双栏:给左栏每个顶层块前面加一个整行间距元素,可翻译的块后面再跟一个译文单元格。
	 *
	 * grid 里相邻块的外边距不折叠,而双栏又要求块与译文顶端对齐 —— 所以双栏下块的上下边距清零,
	 * 间距统一交给间距元素:高度 = max(上一块的下边距, 这一块的上边距),与普通排版折叠后的结果一致。
	 * 这些元素始终在 DOM 里(单栏 `display: none`),切布局不用重画原文。
	 */
	private buildCells(): void {
		this.cells = [];
		const doc = this.leftEl.doc;
		const win = this.leftEl.win;
		const meta = this.leftEl.querySelector(":scope > .read-lens-article__meta");
		// planCells 要在插入任何元素之前调用(它按 leftEl.children 的原始顺序找顶层块)
		const plans = new Map(planCells(this.leftEl).map((p) => [p.block, p]));
		// 正文顶部的大标题(正文里没有同名 H1 时才渲染)也算一个译文条目:没有独立单元格,
		// 译文用括号跟在标题后面(只在双栏显示)
		const titleEl = meta?.querySelector(".read-lens-article__meta-title") as HTMLElement | null;
		const titleText = titleEl?.textContent ?? "";
		if (titleEl && isTranslatableBlock("heading", titleText)) {
			const zh = doc.createElement("span");
			zh.className = "read-lens-article__meta-title-zh";
			titleEl.appendChild(zh);
			const item: CellItem = {
				key: paragraphKey(titleText),
				text: titleText,
				kind: "heading",
				block: titleEl,
				cell: zh,
				loading: false,
				title: true,
			};
			this.cells.push(item);
			this.renderCell(item);
		}
		let prevBottom = meta ? parseFloat(win.getComputedStyle(meta).marginBottom) || 0 : 0;
		for (const el of Array.from(this.leftEl.children)) {
			const block = el as HTMLElement;
			if (block === meta) continue;
			const cs = win.getComputedStyle(block);
			// 隐藏的块(阅读视图里 frontmatter 的 <pre> 是 display:none)不占位置,也不能留下间距 ——
			// 否则文章开头会凭空多出两段空隙(实测踩过:信息区到第一张图之间有 70px,正常应是 28px)
			if (cs.display === "none") continue;
			const gap = Math.max(prevBottom, parseFloat(cs.marginTop) || 0);
			prevBottom = parseFloat(cs.marginBottom) || 0;
			const spacer = doc.createElement("div");
			spacer.className = "read-lens-bi__gap";
			spacer.setCssProps({ "--read-lens-bi-gap": `${gap}px` });
			block.parentNode?.insertBefore(spacer, block);
			block.classList.add("read-lens-bi__block");

			const plan = plans.get(block);
			if (!plan || !plan.translatable) {
				// 没有译文单元格的块(图片 / 代码块 / 表格 / 太短的段落):双栏里横跨两栏,
				// 否则它右边那栏会空出一大片(图片尤其明显)
				block.classList.add("read-lens-bi__block--span");
				if (plan?.media) block.classList.add("read-lens-bi__block--media");
				continue;
			}
			const cell = doc.createElement("div");
			cell.className = `read-lens-bi__tr read-lens-bi__tr--${plan.kind} read-lens-bi__tr--${plan.tag}`;
			// 标题的译文跟随原文的行高,首行基线才一致
			if (plan.kind === "heading") cell.setCssProps({ "--read-lens-bi-lh": cs.lineHeight });
			block.parentNode?.insertBefore(cell, block.nextSibling);
			const item: CellItem = {
				key: paragraphKey(plan.text),
				text: plan.text,
				kind: plan.kind,
				block: plan.block,
				cell,
				loading: false,
			};
			this.cells.push(item);
			// 悬停配对:原文块与译文一起亮底,方便找对应关系
			const setHover = (on: boolean) => () => {
				item.block.toggleClass("is-hover", on);
				item.cell.toggleClass("is-hover", on);
			};
			for (const node of [item.block, item.cell]) {
				node.addEventListener("mouseenter", setHover(true));
				node.addEventListener("mouseleave", setHover(false));
			}
			this.renderCell(item);
		}
	}

	/** 按 已有译文 / 翻译中 / 失败 / 未翻译 四种状态重画一个单元格。 */
	private renderCell(item: CellItem): void {
		const cached = getParagraphTranslation(this.store, item.key);
		const cell = item.cell;
		cell.empty();
		cell.toggleClass("is-empty", !cached && !item.loading);
		if (item.title) {
			// 大标题:没有「翻译这一段」按钮,译文用中文括号紧跟标题;没译过就什么都不显示
			if (item.loading) cell.setText("（翻译中…）");
			else if (cached) cell.setText(`（${cached}）`);
			else if (item.error) cell.setText("（翻译失败）");
			return;
		}
		if (item.loading || (this.translating && !cached && !item.error)) {
			// 正在翻,或批量翻译排着队
			cell.createSpan({ cls: "read-lens-bi__hint", text: "翻译中…" });
			return;
		}
		if (cached) {
			cell.setText(cached);
			return;
		}
		if (item.error) {
			cell.createSpan({ cls: "read-lens-bi__hint", text: `翻译失败:${item.error} ` });
		}
		const btn = cell.createEl("button", {
			cls: "read-lens-bi__btn",
			attr: {
				"aria-label": item.error ? "重试翻译这一段" : "翻译这一段",
				title: item.error ? "重试翻译这一段" : "翻译这一段",
			},
		});
		setIcon(btn.createSpan({ cls: "read-lens-btn__icon" }), "globe");
		btn.createSpan({ text: item.error ? "重试" : "翻译这一段" });
		btn.addEventListener("click", (ev) => {
			ev.stopPropagation();
			void this.translateCell(item);
		});
	}

	/**
	 * 按当前布局与开关重画译文:单栏 = 段落下方的译文块;双栏 = 右侧并排的单元格。
	 * 最后补齐要显示却还没有缓存的段落。
	 */
	private refreshTranslations(): void {
		for (const item of this.paraItems) this.syncParaItem(item);
		for (const c of this.cells) this.renderCell(c);
		this.relayout(); // 译文块把下面的正文顶下去了:右栏卡片与连线要跟着重排
		this.renderStatus();
		this.ensureTranslations();
	}

	/** 把一段译文写进侧车缓存(单栏的段落译文与双栏的单元格共用同一份)。写盘串行,后写的不会被先写的盖掉。 */
	private async cacheTranslation(key: string, text: string): Promise<void> {
		if (!this.store) {
			// 还没分析过、侧车不存在:只为了存译文建一个空侧车
			this.store = emptyStore(
				this.sourcePath,
				this.plugin.hashMarkdown(this.markdown),
				this.plugin.settings.llmModel
			);
		}
		this.store = withParagraphTranslation(this.store, key, text);
		const store = this.store;
		this.saveQueue = this.saveQueue
			.then(() => this.plugin.saveArticleStore(store))
			.catch(() => undefined);
		await this.saveQueue;
	}

	/** 过期的那一轮里已经翻完的段落:不动界面,只写回它所属文章的侧车。 */
	private async saveLateTranslation(path: string, key: string, text: string): Promise<void> {
		try {
			const store = await this.plugin.loadArticleStore(path);
			if (store) await this.plugin.saveArticleStore(withParagraphTranslation(store, key, text));
		} catch {
			/* 写盘失败不影响其它流程 */
		}
	}

	/** 翻译一个单元格(点单元格里的「翻译这一段」/「重试」)。 */
	private async translateCell(item: CellItem): Promise<void> {
		if (item.loading) return;
		const path = this.sourcePath;
		item.loading = true;
		item.error = undefined;
		this.renderCell(item);
		try {
			const text = await this.plugin.translateParagraph(item.text, undefined, {
				list: item.kind === "list",
			});
			if (path !== this.sourcePath) {
				await this.saveLateTranslation(path, item.key, text);
				return;
			}
			await this.cacheTranslation(item.key, text);
		} catch (e) {
			item.error = (e as Error).message || String(e);
		} finally {
			item.loading = false;
			if (item.cell.isConnected) this.refreshTranslations();
		}
	}

	/**
	 * 译文要显示、却还没有缓存的段落:没有在跑就整批翻译;全都收起来了就停掉正在跑的。
	 * 单栏看展开着的段落,双栏看所有单元格 —— 不再需要单独的「翻译全文」按钮。
	 */
	private ensureTranslations(): void {
		if (!this.markdown) return;
		const jobs = new Map<string, { key: string; text: string; list?: boolean }>();
		if (this.layout === "double") {
			for (const c of this.cells) {
				if (c.loading || c.error || jobs.has(c.key)) continue;
				if (getParagraphTranslation(this.store, c.key)) continue;
				jobs.set(c.key, { key: c.key, text: c.text, list: c.kind === "list" });
			}
		} else {
			for (const p of this.paraItems) {
				if (!p.open || p.loading || p.error || jobs.has(p.key)) continue;
				if (getParagraphTranslation(this.store, p.key)) continue;
				jobs.set(p.key, { key: p.key, text: p.text });
			}
		}
		if (jobs.size === 0) {
			// 没有任何可见的段落在等翻译:正在跑的那批没人看得见,停掉(已完成的保留)
			const visibleLoading =
				this.layout === "double"
					? this.cells.some((c) => c.loading)
					: this.paraItems.some((p) => p.open && p.loading);
			if (this.translating && !visibleLoading) this.cancelTranslation();
			return;
		}
		if (this.translating) return; // 这一批跑完会再检查一遍
		void this.translateJobs([...jobs.values()]);
	}

	/** 批量翻译一组段落(小并发、逐段失败隔离、可取消、每段完成即写盘)。 */
	private async translateJobs(
		jobs: { key: string; text: string; list?: boolean }[]
	): Promise<void> {
		const runId = ++this.trRun;
		const path = this.sourcePath;
		const abort = new AbortController();
		this.trAbort = abort;
		this.translating = true;
		this.renderStatus();
		const live = (): boolean => runId === this.trRun && path === this.sourcePath;
		try {
			await runTranslations(
				jobs,
				{
					translate: (batch, signal) =>
						this.plugin.translateBlocks(
							batch.map((job) => ({ text: job.text, list: job.list })),
							signal
						),
					concurrency: this.plugin.settings.llmConcurrency ?? 3,
				},
				{
					onStart: (key) => {
						if (!live()) return;
						for (const p of this.paraItems) {
							if (p.key !== key) continue;
							p.loading = true;
							if (p.open) this.setParaCardText(p, "翻译中…");
						}
						for (const c of this.cells) {
							if (c.key !== key) continue;
							c.loading = true;
							c.error = undefined;
							this.renderCell(c);
						}
					},
					onDone: (key, text) => {
						if (!live()) {
							void this.saveLateTranslation(path, key, text);
							return;
						}
						// 先写缓存(同步更新 store),再把译文填到界面
						void this.cacheTranslation(key, text);
						for (const p of this.paraItems) {
							if (p.key !== key) continue;
							p.loading = false;
							if (p.open) this.setParaCardText(p, text);
						}
						for (const c of this.cells) {
							if (c.key !== key) continue;
							c.loading = false;
							this.renderCell(c);
						}
						this.relayout();
						this.renderStatus();
					},
					onError: (key, msg) => {
						if (!live()) return;
						for (const p of this.paraItems) {
							if (p.key !== key) continue;
							p.loading = false;
							p.error = msg;
							if (p.open) this.showParaError(p, msg);
						}
						for (const c of this.cells) {
							if (c.key !== key) continue;
							c.loading = false;
							c.error = msg;
							this.renderCell(c);
						}
						this.relayout();
						this.renderStatus();
					},
				},
				abort.signal
			);
		} finally {
			if (runId === this.trRun) {
				this.translating = false;
				this.trAbort = null;
				this.refreshTranslations(); // 跑的过程中新显示出来的段落,接着补
			}
		}
	}

	/** 停掉正在跑的批量翻译:已完成的保留,没开始的和正在跑的停下。 */
	private cancelTranslation(): void {
		if (!this.translating) return;
		this.invalidateTranslation();
		for (const p of this.paraItems) if (p.open) this.syncParaItem(p);
		for (const c of this.cells) this.renderCell(c);
		this.renderStatus();
	}

	/** 让正在跑的翻译失效(换文章 / 取消 / 关闭视图时调用)。 */
	private invalidateTranslation(): void {
		this.trRun++;
		this.trAbort?.abort();
		this.trAbort = null;
		this.translating = false;
		for (const p of this.paraItems) p.loading = false;
		for (const c of this.cells) c.loading = false;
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
		this.inLibrary = false;
		this.isRead = false;
		this.renderReadBtn();
		this.leftEl.empty();
		this.paraItems = [];
		this.cells = [];
		this.leftEl.createDiv({ cls: "read-lens-article__empty" }).setText(
			"用命令「ReadLens:分析整篇文章」打开一篇笔记开始精读。" +
				"高亮的单词点一下就弹出释义;选中句子右键,可单独分析这一句。"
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
				// 译文按段落文本缓存,重新分析不会让它们失效,不该被清掉。
				// 取此刻内存里的值:等读盘的工夫里可能刚翻完几段
				paragraphTranslations:
					this.store?.paragraphTranslations ?? prev?.paragraphTranslations,
			};
		} else if (!this.store || this.store.model !== model) {
			this.store =
				(await this.plugin.loadArticleStore(this.sourcePath)) ??
				emptyStore(this.sourcePath, this.plugin.hashMarkdown(this.markdown), model);
		}
		// 侧车换了:译文按新缓存重画
		this.refreshTranslations();

		// 摘要:先画已有的;没有或已过期就先生成(LLM 串行排队,摘要排在第一个,先出全文概览)
		this.renderSummary();
		if (force || !isSummaryFresh(this.store, this.plugin.hashMarkdown(this.markdown), model)) {
			void this.generateSummary();
		}

		// 旧版缓存(没有 phrases 字段)也当作待分析:否则词组永远补不上
		const pending = new Set([
			...pendingHashes(this.store, allHashes, model),
			...missingPhrases(this.store, allHashes),
		]);
		const todo = this.chunks.filter((c) => pending.has(c.hash));

		// 先渲染已缓存的块(旧版块马上要重算,先不画,免得新结果回来叠成两份)
		this.applyManualQuotes();
		this.applyCached(true);
		await this.applyManualVocabEnriched();

		if (todo.length === 0) {
			await this.applyWeakHighlight();
			this.setStatus(`全部命中缓存:${this.chunks.length} 块,${this.countCards()} 条讲解`);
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
								` · 已出 ${this.countCards()} 条讲解`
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
					`${this.anchors.filter((a) => a.kind === "phrase").length} 个词组,` +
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

	/** 是否所有分块都已分析(没有待分析 / 失败的块,也没有缺词组的旧版结果)。 */
	private isFullyAnalyzed(): boolean {
		if (!this.store || this.chunks.length === 0) return false;
		const model = this.plugin.settings.llmModel;
		const hashes = this.chunks.map((c) => c.hash);
		return (
			pendingHashes(this.store, hashes, model).length === 0 &&
			missingPhrases(this.store, hashes).length === 0
		);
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
			// 侧车换了:译文按新缓存重画
			this.refreshTranslations();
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
		this.statusBase = s;
		this.renderStatus();
	}

	/** 状态栏:基础文案 + 译文进度(有译文在显示或正在翻译时)。 */
	private renderStatus(): void {
		if (!this.statusEl) return;
		let s = this.statusBase;
		const double = this.layout === "double";
		const items = double ? this.cells : this.paraItems;
		const shown = double || this.paraItems.some((p) => p.open);
		if (items.length > 0 && (this.translating || shown)) {
			const total = items.length;
			const done = items.filter((c) => !!getParagraphTranslation(this.store, c.key)).length;
			const tr = this.translating ? `翻译中 ${done}/${total}` : `译文 ${done}/${total} 段`;
			s = s ? `${s} · ${tr}` : tr;
		}
		this.statusEl.setText(s);
	}

	private clearResults(): void {
		this.cancelReveal();
		this.closePopover();
		for (const a of this.anchors) this.removeAnchorDom(a);
		// 弱高亮(无锚点 / 无卡片)
		this.unwrapMarks(this.weakMarks);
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

	/**
	 * 解包高亮:不能直接 remove <mark>,那会把它包着的文本节点一起删掉。
	 * 必须「解包」:把 mark 换成它自己的子节点,保留原文。
	 */
	private unwrapMarks(marks: HTMLElement[]): void {
		for (const m of marks) {
			const parent = m.parentNode;
			if (!parent) continue;
			while (m.firstChild) parent.insertBefore(m.firstChild, m);
			parent.removeChild(m);
			parent.normalize(); // 合并被拆开的相邻文本节点
		}
	}

	/** 移除一个锚点的全部 DOM 痕迹(解包高亮、删卡片与连线)。 */
	private removeAnchorDom(a: Anchor): void {
		this.unwrapMarks(a.marks);
		a.card?.remove();
		a.path?.remove();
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
			// 段落翻译按钮不是原文:跳过,否则它会挤进文本索引、让锚点偏移失效
			if (t.parentElement?.closest(".read-lens-para-tr__btn")) continue;
			// 单栏里紧挨在段落下方的译文块同理不是原文
			if (t.parentElement?.closest(".read-lens-para-tr")) continue;
			// 双栏的译文单元格同理不是原文
			if (t.parentElement?.closest(".read-lens-bi__tr")) continue;
			// YAML frontmatter / 属性区会被渲染成一个 <pre class="frontmatter">:它不是正文。
			// 不跳过的话,「原句」会带上 `title: "…"` 这样的前缀,弱高亮也会标到属性区里。
			if (t.parentElement?.closest("pre.frontmatter, .frontmatter-container, .metadata-container")) {
				continue;
			}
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

		// ---- 2) 关键词组:正文高亮 + 右栏卡片 ----
		this.applyPhraseList(result.phrases ?? []);

		// ---- 3) 重点词(「只重选重点词」时先跳过,避免旧词混进来) ----
		if (!this.skipVocab) this.applyVocabList(result.vocab);

		this.renderCards();
		this.relayout();
	}

	/**
	 * 把一批关键词组落到高亮与卡片上。
	 * 词组是原文的逐字片段,定位方式与难点句相同;落在难点句高亮里的部分直接嵌套进去,
	 * 这样它仍然可以单独点击。定位不到就不高亮、不出卡(避免与原文错配)。
	 */
	private applyPhraseList(phrases: ArticlePhrase[]): void {
		for (const p of phrases) {
			if (isQuoteRemoved(this.store, p.phrase)) continue;
			// 与已有的难点句 / 词组重复 -> 不重复出卡
			if (this.anchors.some((a) => a.kind !== "vocab" && quoteKey(a.text) === quoteKey(p.phrase))) {
				continue;
			}
			const index = this.buildIndex();
			const hit = locateQuote(index.plain, p.phrase, { minScore: 0.7 });
			if (!hit) continue;
			const r = trimRange(index.plain, hit.start, hit.end);
			const id = `rl-a${++this.anchorSeq}`;
			const marks = this.applyWrap(
				planWrap(index, r.start, r.end),
				"read-lens-al-hl read-lens-al-hl--phrase",
				id,
				{ nested: true }
			);
			if (marks.length === 0) continue;
			this.anchors.push({
				id,
				kind: "phrase",
				text: p.phrase,
				phrase: p,
				marks,
				card: null,
				path: null,
				geom: null,
				range: r,
			});
		}
	}

	/**
	 * 把一批重点词落到正文高亮上(整篇分析 / 只重选重点词共用)。
	 * 单词默认不出右栏卡片(点击弹浮层),所以这里只负责高亮;
	 * 每个词都重新建索引,依次尝试各出现位置,取第一个能测到的
	 * (第一次出现可能在不可见元素里 —— 笔记顶部属性区、折叠块等,那时测不到位置)。
	 */
	private applyVocabList(vocab: ArticleVocab[]): void {
		for (const v of vocab) {
			if (isRemoved(this.store, v.word)) continue;
			if (isMastered(this.mastered, v.word)) continue; // 已掌握:不高亮
			const w = v.word.toLowerCase();
			if (this.anchors.some((a) => a.kind === "vocab" && a.text.toLowerCase() === w)) {
				continue; // 已有同一个词
			}
			const idx = this.buildIndex();
			const ranges = this.findOccurrences(idx, w);
			this.createVocabAnchorPreferMeasurable(w, v, idx, ranges);
		}
	}

	/**
	 * 按计划把文本节点包进 <mark>。
	 * @param opts.nested 允许包在已有的 <mark> 里面(词组 / 重点词落在难点句高亮里时用,
	 *   这样它仍然可以单独点击);默认跳过已被包过的节点。
	 */
	private applyWrap(
		plan: { node: Text; from: number; to: number }[],
		cls: string,
		id: string,
		opts?: { nested?: boolean }
	): HTMLElement[] {
		const marks: HTMLElement[] = [];
		for (const p of plan) {
			let node = p.node;
			const parent = node.parentElement;
			if (!parent || (parent.tagName === "MARK" && !opts?.nested)) continue; // 已被包过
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
	 * 跳过已被强高亮/重点词/词组覆盖的文本。点击弱高亮的词会弹出本地词典释义。
	 */
	async applyWeakHighlight(): Promise<void> {
		// 先清掉旧的弱高亮
		this.unwrapMarks(this.weakMarks);
		this.weakMarks = [];
		this.closePopover();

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
			const re = this.wordRegex(it.word, "gi");
			let m: RegExpExecArray | null;
			let guard = 0;
			while ((m = re.exec(index.plain)) !== null && guard++ < 200) {
				ranges.push({ start: m.index, end: m.index + m[0].length });
			}
		}
		// 弱高亮不能压到已有的句子/词组/重点词高亮上(会拆分节点、割裂高亮)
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
			for (const m of marks) this.bindWeakMark(m);
			this.weakMarks.push(...marks);
		}

		// 弱高亮会拆分文本节点,可能让已失效的锚点恢复可测 —— 重新排布一次
		this.relayout();
	}

	// ------------------------------------------------------------------ 手动词 / 手动句 / 删除

	/**
	 * 左栏右键:
	 *   - 选中单个单词 -> 「标为重点词 / 加入生词本」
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
					.setTitle(`标为重点词:${word}`)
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
	 * 手动添加一个单词:正文里高亮(默认点击弹浮层;开启「右侧展示单词卡片」时同时出卡片)。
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
			new Notice(`ReadLens:${word} 已经加过了`);
			return;
		}
		const index = this.buildIndex();
		if (!range && this.findOccurrences(index, w0).length === 0) {
			new Notice(`ReadLens:在原文里没找到 ${w0}`);
			return;
		}
		const r = addManualWord(this.store, word);
		if (!r.added) {
			new Notice(`ReadLens:${word} 已经加过了`);
			return;
		}
		this.store = r.store;
		await this.plugin.saveArticleStore(this.store);

		// 查词典补全
		const entry = await this.plugin.lookupWord(word);
		const v = {
			word: w0,
			reason: "手动添加",
			phonetic: entry?.phonetic,
			meaning: entry?.translation,
			tag: entry?.tag,
			level: entry?.level,
		};

		// 锚定:有选区区间就用它;否则依次尝试各个出现位置,取第一个能测到的
		const a = range
			? this.createVocabAnchor(v.word, v, index, trimRange(index.plain, range.start, range.end))
			: this.createVocabAnchorPreferMeasurable(v.word, v, index, this.findOccurrences(index, v.word));
		if (!a) {
			new Notice(`ReadLens:在原文里没找到 ${v.word}`);
			return;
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
		this.leftEl.win.getSelection()?.removeAllRanges();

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
			// 注意:句子**不嵌套**到别的高亮里(与词组 / 重点词不同)—— 嵌套后删除/清空
			// 会把别人的高亮一起解包。包裹不到就留空,靠 range 兜底测量位置。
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

	// ------------------------------------------------------------------ 删除 / 已掌握

	/** 移除满足条件的锚点(连同它们的高亮 / 卡片 / 连线;浮层开着也一并关掉),返回剩下的。 */
	private dropAnchors(match: (a: Anchor) => boolean): Anchor[] {
		const keep: Anchor[] = [];
		for (const a of this.anchors) {
			if (!match(a)) {
				keep.push(a);
				continue;
			}
			if (this.popAnchorId === a.id) this.closePopover();
			this.removeAnchorDom(a);
		}
		return keep;
	}

	/** 删除一个单词:移除高亮/卡片/连线,并记入侧车(重新分析也不会再出现)。 */
	async deleteWord(word: string): Promise<void> {
		if (!this.store) return;
		this.store = removeWord(this.store, word);
		await this.plugin.saveArticleStore(this.store);

		const target = word.trim().toLowerCase();
		this.anchors = this.dropAnchors(
			(a) => a.kind === "vocab" && a.text.toLowerCase() === target
		);
		this.renderCards();
		this.relayout();
	}

	/** 删除一条难点(仅本篇;记入侧车,重新分析也不会再出现)。手动添加的句子会同时从手动列表里移除。 */
	async deleteQuote(quote: string): Promise<void> {
		if (!this.store) return;
		this.store = removeQuote(this.store, quote);
		this.store = removeManualQuote(this.store, quote);
		await this.plugin.saveArticleStore(this.store);

		const key = quoteKey(quote);
		this.anchors = this.dropAnchors(
			(a) => a.kind === "difficult" && quoteKey(a.text) === key
		);
		this.renderCards();
		this.relayout();
	}

	/** 删除一个词组(仅本篇;记入侧车,重新分析也不会再出现)。 */
	async deletePhrase(phrase: string): Promise<void> {
		if (!this.store) return;
		this.store = removeQuote(this.store, phrase);
		await this.plugin.saveArticleStore(this.store);

		const key = quoteKey(phrase);
		this.anchors = this.dropAnchors((a) => a.kind === "phrase" && quoteKey(a.text) === key);
		this.renderCards();
		this.relayout();
	}

	/**
	 * 标记为已掌握:生词本里该词阶段改为「已掌握」(没有就新建),并从当前文章移除高亮与卡片。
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
		this.anchors = this.dropAnchors((a) => a.kind === "vocab" && a.text.toLowerCase() === w);
		this.renderCards();
		this.relayout();
		new Notice(`已标为已掌握:${w}`);
	}

	/**
	 * 渲染手动添加的词,并用本地词典补全音标/释义。
	 * 查到的词条会一并交给 applyManualVocab —— 否则**新建**的手动词会只有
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
				a.vocab.pos = a.vocab.pos ?? e.pos;
				a.vocab.collins = a.vocab.collins ?? e.collins;
				a.vocab.freq = a.vocab.freq ?? e.freq;
			}
		}
		this.applyManualVocab(looked);
		this.renderCards();
		this.relayout();
	}

	/** 撤销一个刚创建的锚点(解包高亮、移除卡片与连线)。 */
	private undoAnchor(a: Anchor): void {
		this.removeAnchorDom(a);
		const i = this.anchors.indexOf(a);
		if (i >= 0) this.anchors.splice(i, 1);
	}

	/**
	 * 依次尝试一个词的各个出现位置,**取第一个能测到位置**的。
	 * 第一次出现可能在不可见元素里(笔记顶部属性区、折叠块等),那时测不到位置,
	 * 卡片会被丢到末尾、连线变兜底虚线(实测踩过)。
	 * @returns 建好的锚点;文中根本没有这个词、且右栏不出单词卡片时返回 null
	 */
	private createVocabAnchorPreferMeasurable(
		word: string,
		v: ArticleVocab,
		index: TextIndex,
		ranges: { start: number; end: number }[]
	): Anchor | null {
		let first: Anchor | null = null;
		for (const r of ranges) {
			const a = this.createVocabAnchor(word, v, index, r);
			if (!a) continue;
			const rect = a.marks[0].getBoundingClientRect();
			if (rect.width > 0 || rect.height > 0) {
				if (first) this.undoAnchor(first);
				return a;
			}
			// 测不到:先留作备选(都测不到就用第一处),继续试后面的出现位置
			if (first) this.undoAnchor(a);
			else first = a;
		}
		if (first) return first;
		// 文中找不到这个词:开启右栏单词卡片时退化为「只有卡片」(无高亮,连线走兜底);
		// 默认(点击弹浮层)模式下没有高亮就无从点击,直接不建。
		if (!this.wordCardsOn()) return null;
		const a: Anchor = {
			id: `rl-a${++this.anchorSeq}`,
			kind: "vocab",
			text: word,
			vocab: v,
			marks: [],
			card: null,
			path: null,
			geom: null,
			range: ranges[0],
		};
		this.anchors.push(a);
		return a;
	}

	/**
	 * 匹配一个词(原形)在正文里的各种屈折形式:dodging / diversified / plodding 都能命中。
	 * 重点词只靠正文高亮来点击,漏掉变形就等于这个词消失了,所以比旧版多覆盖几种变化。
	 */
	private wordRegex(word: string, flags: string): RegExp {
		const alts = inflectedForms(word).map(escapeRegExp).join("|");
		return new RegExp(`\\b(?:${alts})\\b`, flags);
	}

	/** 收集一个词在全文中的所有出现区间(按文中顺序)。 */
	private findOccurrences(
		index: TextIndex,
		word: string
	): { start: number; end: number }[] {
		const out: { start: number; end: number }[] = [];
		const re = this.wordRegex(word, "gi");
		let m: RegExpExecArray | null;
		let guard = 0;
		while ((m = re.exec(index.plain)) !== null && guard++ < 200) {
			out.push(trimRange(index.plain, m.index, m.index + m[0].length));
		}
		return out;
	}

	/**
	 * 为一个词创建锚点:在正文里包一层高亮。
	 * 落在难点句 / 词组高亮里的词直接**嵌套**进去(不重复包一层句子),这样它仍然可以单独点击。
	 * @returns 包裹不到(区间无效)时返回 null —— 默认模式下单词没有右栏卡片,没高亮就等于不存在
	 */
	private createVocabAnchor(
		word: string,
		v: ArticleVocab,
		index: TextIndex,
		range: { start: number; end: number } | null
	): Anchor | null {
		if (!range) return null;
		const id = `rl-a${++this.anchorSeq}`;
		const marks = this.applyWrap(
			planWrap(index, range.start, range.end),
			"read-lens-al-hl read-lens-al-hl--vocab",
			id,
			{ nested: true }
		);
		if (marks.length === 0) return null;
		const a: Anchor = {
			id,
			kind: "vocab",
			text: word,
			vocab: v,
			marks,
			card: null,
			path: null,
			geom: null,
			range,
		};
		this.anchors.push(a);
		this.bindMarks(a);
		return a;
	}

	/**
	 * 渲染手动添加的词(打开文章/重新分析后调用)。
	 * @param looked 词 -> 词典条目(查不到为 null);用于给新建的高亮补音标/释义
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
				pos: e?.pos,
				collins: e?.collins,
				freq: e?.freq,
			};
			const ranges = this.findOccurrences(index, w);
			// 依次尝试每个出现位置,取第一个能测到的
			this.createVocabAnchorPreferMeasurable(w, v, index, ranges);
		}
	}

	// ------------------------------------------------------------------ 卡片内容 / 单词浮层

	/** 单词行:词形 + 音标 + 喇叭 + 考试标签(右栏单词卡片与点击浮层共用)。 */
	private fillWordHead(
		head: HTMLElement,
		word: string,
		v?: { phonetic?: string; tag?: string }
	): void {
		head.createSpan({ cls: "read-lens-word__text", text: word });
		if (v?.phonetic) {
			head.createSpan({ cls: "read-lens-word__ipa", text: `/ ${v.phonetic} /` });
		}
		if (this.plugin.settings.pronunciation !== "off") {
			createSpeakButton(head, word, (w) => this.plugin.speakWord(w));
		}
		for (const t of examLabels(v?.tag, this.plugin.settings.shownLabels)) {
			head.createSpan({ cls: "read-lens-exam", text: t });
		}
	}

	/**
	 * 单词卡片的共同信息区(右栏单词卡片与点击/悬停浮层共用):
	 * 词形+音标+喇叭+标签 → 词性+释义 → 原句(高亮该词) → 难度/柯林斯星级/词频 → 选取原因。
	 */
	private fillWordInfo(
		parent: HTMLElement,
		word: string,
		info: {
			phonetic?: string;
			pos?: string;
			meaning?: string;
			tag?: string;
			level?: number;
			collins?: number;
			freq?: number;
		},
		context?: string,
		reason?: string
	): void {
		this.fillWordHead(parent.createDiv({ cls: "read-lens-al-card__head" }), word, info);

		const pos = displayPos(info.pos);
		const meaning = info.meaning?.trim();
		if (pos || meaning) {
			const body = parent.createDiv({ cls: "read-lens-al-card__body" });
			if (pos) body.createSpan({ cls: "read-lens-al-card__pos", text: `${pos}.` });
			if (meaning) body.appendText(meaning);
		}

		const ctx = shortenContext(context);
		if (ctx) {
			const ctxEl = parent.createDiv({ cls: "read-lens-al-card__context" });
			ctxEl.createSpan({ cls: "read-lens-al-card__context-hint", text: "原句" });
			this.appendHighlighted(ctxEl, ctx, word);
		}

		const chips = metaChips(info);
		if (chips.length > 0) {
			const meta = parent.createDiv({ cls: "read-lens-al-card__meta" });
			for (const chip of chips) {
				meta.createSpan({ cls: "read-lens-al-card__meta-chip", text: chip.text, title: chip.title });
			}
		}

		if (reason) parent.createDiv({ cls: "read-lens-al-card__note", text: reason });
	}

	/** 在原句里把该词(含屈折形式)标出来,复用生词本视图的匹配规则。 */
	private appendHighlighted(parent: HTMLElement, sentence: string, word: string): void {
		const base = wordPattern(word);
		const re = new RegExp(base.source, base.flags.includes("g") ? base.flags : `${base.flags}g`);
		let last = 0;
		let m: RegExpExecArray | null;
		let guard = 0;
		while ((m = re.exec(sentence)) !== null && guard++ < 40) {
			if (m.index > last) parent.appendText(sentence.slice(last, m.index));
			parent.createSpan({ cls: "read-lens-al-card__context-word", text: m[0] });
			last = m.index + m[0].length;
		}
		if (last < sentence.length) parent.appendText(sentence.slice(last));
	}

	/** 单词卡的内容(右栏单词卡片与浮层共用):词形/释义/原句/元信息 + 加入生词本 / 已掌握 / 删除。 */
	private fillVocabCard(card: HTMLElement, a: Anchor): void {
		const v = a.vocab;
		const word = v?.word ?? a.text;
		this.fillWordInfo(card, word, v ?? {}, this.sentenceForAnchor(a), v?.reason);

		const tools = card.createDiv({ cls: "read-lens-al-card__tools" });
		const wordKey = word.trim().toLowerCase();
		const already = this.canvasWords.has(wordKey);
		const addBtn = this.iconAction(
			tools,
			already ? "check" : "plus",
			"加入生词本",
			"read-lens-al-card__add"
		);
		if (already) addBtn.addClass("is-added");
		addBtn.addEventListener("click", (ev) => {
			ev.stopPropagation();
			if (!v) return;
			void this.addWordToCanvas(v, addBtn, wordKey, this.sentenceForAnchor(a));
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
	}

	/**
	 * 打开浮层(先关掉旧的):在正文高亮旁边放一个卡片容器,返回它。
	 * 浮层挂在 body 上、固定定位,坐标由 placePopover 算;内容填好后调用方要再定位一次。
	 */
	private openPopover(
		mark: HTMLElement,
		anchorId: string | null,
		pinned = false,
		wide = false
	): HTMLElement | null {
		this.closePopover();
		this.closeQuick();
		if (!mark.isConnected) return null;
		const pop = this.contentEl.doc.body.createDiv({
			cls: wide ? "read-lens-word-pop read-lens-word-pop--card" : "read-lens-word-pop",
		});
		this.popEl = pop;
		this.popMark = mark;
		this.popAnchorId = anchorId;
		this.popPinned = pinned;
		mark.addClass("is-active");
		// 悬停展开时鼠标可能从词移到卡片上:进卡片取消收起,离开卡片再安排收起
		pop.addEventListener("mouseenter", () => this.cancelPopoverClose());
		pop.addEventListener("mouseleave", () => this.schedulePopoverClose());
		return pop.createDiv({ cls: "read-lens-al-card" });
	}

	/**
	 * 确保锚点的浮层开着(pinned=点击固定,不会因鼠标移开而收起)。
	 * 单词弹释义卡;阅读模式里难点句 / 词组也走这里,弹讲解卡。
	 */
	private openWordPopover(a: Anchor, mark: HTMLElement, pinned = false): void {
		if (this.popAnchorId === a.id && this.popEl) {
			this.cancelPopoverClose();
			if (pinned) this.popPinned = true;
			return;
		}
		const card = this.openPopover(mark, a.id, pinned, a.kind !== "vocab");
		if (!card) return;
		this.fillAnchorCard(card, a);
		this.positionPopover();
	}

	/** 弱高亮的词没有锚点:点击 / 悬停时现查本地词典,再弹浮层(可加入生词本)。 */
	private bindWeakMark(mark: HTMLElement): void {
		mark.addEventListener("click", (ev) => this.onWeakWordClick(mark, ev));
		mark.addEventListener("mouseenter", () =>
			this.onWordHover(mark, () => void this.openWeakPopover(mark))
		);
		mark.addEventListener("mouseleave", () => this.onWordUnhover());
	}

	private onWeakWordClick(mark: HTMLElement, ev: MouseEvent): void {
		if (ev.detail > 1) return; // 双击是在选词
		const sel = this.leftEl.win.getSelection();
		if (sel && !sel.isCollapsed) return;
		this.onWordClickCommon(mark, (pinned) => void this.openWeakPopover(mark, pinned));
	}

	private async openWeakPopover(mark: HTMLElement, pinned = false): Promise<void> {
		const word = (mark.textContent ?? "").trim().toLowerCase();
		if (!word) return;
		const card = this.openPopover(mark, null, pinned);
		if (!card) return;
		card.addClass("read-lens-al-card--vocab");
		const info = card.createDiv({ cls: "read-lens-al-card__info" });
		info.createDiv({ cls: "read-lens-al-card__body", text: "正在查词典…" });
		this.positionPopover();

		const entry = await this.plugin.lookupWord(word);
		if (this.popMark !== mark || !this.popEl) return; // 浮层已关 / 已换成别的词
		info.empty();
		this.fillWordInfo(
			info,
			word,
			{
				phonetic: entry?.phonetic,
				pos: entry?.pos,
				meaning: entry
					? entry.translation ?? "本地词典里没有释义"
					: "本地词典里没有这个词",
				tag: entry?.tag,
				level: entry?.level,
				collins: entry?.collins,
				freq: entry?.freq,
			},
			this.sentenceForWord(this.buildIndex().plain, word)
		);

		const tools = card.createDiv({ cls: "read-lens-al-card__tools" });
		const already = this.canvasWords.has(word);
		const addBtn = this.iconAction(
			tools,
			already ? "check" : "plus",
			"加入生词本",
			"read-lens-al-card__add"
		);
		if (already) addBtn.addClass("is-added");
		addBtn.addEventListener("click", (ev) => {
			ev.stopPropagation();
			void this.addWordToCanvas(
				{ word, phonetic: entry?.phonetic, meaning: entry?.translation, tag: entry?.tag },
				addBtn,
				word,
				this.sentenceForWord(this.buildIndex().plain, word)
			);
		});
		this.positionPopover();
	}

	/** 按触发词的位置摆放浮层(内容变化、窗口变化后都要重新摆)。 */
	private positionPopover(): void {
		const pop = this.popEl;
		const mark = this.popMark;
		if (!pop || !mark) return;
		if (!mark.isConnected) {
			this.closePopover();
			return;
		}
		const r = mark.getBoundingClientRect();
		const host = this.contentEl.getBoundingClientRect();
		const pos = placePopover({
			anchor: { left: r.left, top: r.top, bottom: r.bottom },
			width: pop.offsetWidth,
			height: pop.offsetHeight,
			host: { left: host.left, top: host.top, right: host.right, bottom: host.bottom },
		});
		pop.setCssProps({
			"--read-lens-pop-left": `${pos.left}px`,
			"--read-lens-pop-top": `${pos.top}px`,
		});
	}

	/** 正文滚动 / 重排时:浮层跟着词走;词滚出可视区就关掉。 */
	private followPopover(): void {
		if (!this.popEl || !this.popMark) return;
		const mark = this.popMark;
		if (!mark.isConnected) {
			this.closePopover();
			return;
		}
		const view = this.scrollEl.getBoundingClientRect();
		const r = mark.getBoundingClientRect();
		if (r.bottom < view.top || r.top > view.bottom) {
			this.closePopover();
			return;
		}
		this.positionPopover();
	}

	// ---- 悬停展开:短暂停留才开,移开后延迟收起(允许鼠标移到卡片上点按钮) ----

	/** 悬停正文里的单词:停留一小会儿再展开,避免鼠标划过时乱弹。 */
	private onWordHover(mark: HTMLElement, open: () => void): void {
		if (!this.plugin.settings.wordCardHover) return;
		this.cancelPopoverClose();
		if (this.popMark === mark && this.popEl) return;
		this.clearPopoverHover();
		this.popHoverTimer = window.setTimeout(() => {
			this.popHoverTimer = null;
			if (!this.plugin.settings.wordCardHover || !mark.isConnected) return;
			if (this.popMark === mark && this.popEl) return;
			open();
		}, POPOVER_HOVER_OPEN_MS);
	}

	private onWordUnhover(): void {
		this.clearPopoverHover();
		this.schedulePopoverClose();
	}

	/**
	 * 点击单词:悬停模式下把已展开的浮层固定住(再点一次关掉);
	 * 非悬停模式下维持原来的「点开 / 再点关」。
	 */
	private onWordClickCommon(mark: HTMLElement, open: (pinned: boolean) => void): void {
		const hover = this.plugin.settings.wordCardHover;
		if (this.popMark === mark && this.popEl) {
			if (!hover || this.popPinned) this.closePopover();
			else {
				this.popPinned = true;
				this.cancelPopoverClose();
			}
			return;
		}
		open(hover);
	}

	private clearPopoverHover(): void {
		if (this.popHoverTimer !== null) {
			window.clearTimeout(this.popHoverTimer);
			this.popHoverTimer = null;
		}
	}

	private cancelPopoverClose(): void {
		if (this.popCloseTimer !== null) {
			window.clearTimeout(this.popCloseTimer);
			this.popCloseTimer = null;
		}
	}

	private schedulePopoverClose(): void {
		if (!this.popEl || this.popPinned) return;
		this.cancelPopoverClose();
		this.popCloseTimer = window.setTimeout(() => {
			this.popCloseTimer = null;
			this.closePopover();
		}, POPOVER_HOVER_CLOSE_MS);
	}

	private closePopover(): void {
		this.clearPopoverHover();
		this.cancelPopoverClose();
		this.popPinned = false;
		this.popMark?.removeClass("is-active");
		this.popEl?.remove();
		this.popEl = null;
		this.popMark = null;
		this.popAnchorId = null;
	}

	/** 点浮层外面就关掉它(点浮层本身、点当前这个词都不关 —— 后者由点击处理切换)。 */
	private onDocMouseDown(ev: MouseEvent): void {
		const t = ev.target as Node | null;
		if (this.popEl && t && !this.popEl.contains(t) && !this.popMark?.contains(t)) {
			this.closePopover();
		}
		// 点齿轮本身不算「外面」:由 click 切换,否则刚点开就被 mousedown 关掉
		if (this.quickEl && t && !this.quickEl.contains(t) && !this.quickBtn.contains(t)) {
			this.closeQuick();
		}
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

	/** 摘要卡片底部:篇幅、阅读时间、难点 / 词组 / 重点词数(随分析进度更新)。 */
	private updateSummaryMeta(): void {
		const el = this.summaryMetaEl;
		if (!el || !this.markdown) return;
		const words = this.plugin.countWords(this.markdown);
		const minutes = Math.max(1, Math.round(words / READING_WPM));
		const difficult = this.anchors.filter((a) => a.kind === "difficult").length;
		const phrases = this.anchors.filter((a) => a.kind === "phrase").length;
		const vocab = this.anchors.filter((a) => a.kind === "vocab").length;
		const items: [string, string][] = [
			["file-text", `${words.toLocaleString("en-US")} 词`],
			["clock", `约 ${minutes} 分钟`],
		];
		if (difficult > 0) items.push(["quote", `${difficult} 处难点`]);
		if (phrases > 0) items.push(["text-quote", `${phrases} 个词组`]);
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
		for (const a of this.anchors) {
			if (a.card) continue;
			if (!this.hasRightCard(a)) continue; // 单词默认只在正文高亮,点击弹浮层
			const card = this.rightEl.createDiv({ cls: "read-lens-al-card" });
			card.dataset.anchorId = a.id;
			this.fillAnchorCard(card, a);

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

	/** 往卡片容器里填内容(右栏卡片与点击浮层共用)。 */
	private fillAnchorCard(card: HTMLElement, a: Anchor): void {
		if (a.kind === "vocab") {
			card.addClass("read-lens-al-card--vocab");
			this.fillVocabCard(card, a);
		} else if (a.kind === "phrase") {
			card.addClass("read-lens-al-card--phrase");
			card.createDiv({ cls: "read-lens-al-card__badge", text: "词组" });
			card.createDiv({
				cls: "read-lens-al-card__phrase",
				text: a.phrase?.phrase ?? a.text,
			});
			card.createDiv({ cls: "read-lens-al-card__body", text: a.phrase?.usage ?? "" });
			const tools = card.createDiv({ cls: "read-lens-al-card__tools" });
			// 加入生词本:保留中文讲解与词组所在的原句
			const phraseKey = (a.phrase?.phrase ?? a.text)
				.replace(/\s+/g, " ")
				.trim()
				.toLowerCase();
			const already = this.canvasWords.has(phraseKey);
			const addBtn = this.iconAction(
				tools,
				already ? "check" : "plus",
				"加入生词本(保留讲解与原句)",
				"read-lens-al-card__add"
			);
			if (already) addBtn.addClass("is-added");
			addBtn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				void this.addPhraseToCanvas(a, addBtn, phraseKey);
			});
			const delBtn = this.iconAction(
				tools,
				"x",
				"删除这个词组(仅本篇)",
				"read-lens-al-card__del"
			);
			delBtn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				void this.deletePhrase(a.text);
			});
		} else {
			card.addClass("read-lens-al-card--difficult");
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
		}
	}

	private setActive(id: string, on: boolean): void {
		const a = this.anchors.find((x) => x.id === id);
		if (!a) return;
		// 被点击固定的卡片、浮层开着的词:鼠标移开也保持高亮
		if (!on && (this.pinnedId === id || this.popAnchorId === id)) return;
		a.card?.toggleClass("is-active", on);
		a.path?.toggleClass("is-active", on);
		for (const m of a.marks) m.toggleClass("is-active", on);
	}

	// ------------------------------------------------------------------ 正文高亮 <-> 卡片

	/**
	 * 给锚点的正文高亮绑定联动:悬停点亮两侧,点击选中卡片并滚到卡片。
	 * 难点句、词组、重点词共用(重点词默认点击弹浮层,见 onMarkClick)。
	 */
	private bindMarks(a: Anchor): void {
		for (const m of a.marks) {
			if (this.boundMarks.has(m)) continue;
			this.boundMarks.add(m);
			m.addEventListener("mouseenter", () => {
				this.setActive(a.id, true);
				if (a.kind === "vocab" && !a.card) {
					this.onWordHover(m, () => this.openWordPopover(a, m));
				}
			});
			m.addEventListener("mouseleave", () => {
				this.setActive(a.id, false);
				if (a.kind === "vocab" && !a.card) this.onWordUnhover();
			});
			m.addEventListener("click", (ev) => this.onMarkClick(a, m, ev));
		}
	}

	/**
	 * 点击正文里的高亮:
	 *   - 重点词(默认) -> 弹出释义浮层
	 *   - 难点句 / 词组 / 开启右栏卡片时的重点词 -> 固定选中卡片,卡片不在视野里就滚过去
	 */
	private onMarkClick(a: Anchor, mark: HTMLElement, ev: MouseEvent): void {
		// 嵌套高亮(词组 / 重点词落在难点句里):只让**最内层**的高亮响应。
		// 这里不用 stopPropagation —— 否则会挡住左栏容器上委托的链接点击处理。
		const t = ev.target as Node | null;
		if (t && t.nodeType === 1) {
			const nearest = (t as Element).closest("mark");
			if (nearest && nearest !== mark) return;
		}
		if (a.kind === "vocab" && !a.card) {
			this.onWordClick(a, mark, ev);
			return;
		}
		// 阅读模式:难点句 / 词组在正文旁边弹浮层
		if (!this.cardsVisible()) {
			this.onAnchorPopoverClick(a, mark, ev);
			return;
		}
		this.pick(a, ev, (x) => this.revealCard(x));
	}

	/** 点击高亮的重点词:弹出/固定浮层。双击是在选词,拖选文本也不算点选 —— 都不弹。 */
	private onWordClick(a: Anchor, mark: HTMLElement, ev: MouseEvent): void {
		if (ev.detail > 1) return;
		const sel = this.leftEl.win.getSelection();
		if (sel && !sel.isCollapsed) return;
		this.onWordClickCommon(mark, (pinned) => this.openWordPopover(a, mark, pinned));
	}

	/** 阅读模式里点击难点句 / 词组:旁边弹出讲解卡片(再点一次或点外面收起)。 */
	private onAnchorPopoverClick(a: Anchor, mark: HTMLElement, ev: MouseEvent): void {
		if (ev.detail > 1) return;
		const sel = this.leftEl.win.getSelection();
		if (sel && !sel.isCollapsed) return;
		if (this.popMark === mark && this.popEl) {
			this.closePopover();
			return;
		}
		this.openWordPopover(a, mark, true);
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

	/** 卡片在视口里的上下缘(卡片不存在返回 null)。 */
	private cardExtent(a: Anchor): { top: number; bottom: number } | null {
		const card = a.card;
		if (!card || !card.isConnected) return null;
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

	/** 把锚点的正文高亮滚进视野(点击卡片后的反向联动;已经完整可见就不动)。 */
	private revealMark(a: Anchor): void {
		const scroller = this.scrollEl;
		if (!scroller) return;
		const mark = this.markExtent(a);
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

	/** 重新测量锚点、摆放卡片、画连线(右栏有卡片的锚点;重点词默认不参与)。 */
	private relayout(): void {
		if (!this.innerEl) return;
		// 没开「展示卡片」:右栏与连线都隐藏,没有卡片要排
		if (!this.cardsVisible()) return;
		this.updateSummaryMeta();
		this.followPopover();
		const summaryH = this.summaryEl?.offsetHeight ?? 0;
		const start = summaryH > 0 ? summaryH + SUMMARY_GAP : 0;
		const parents = this.anchors.filter((a) => this.hasRightCard(a));
		if (parents.length === 0) {
			this.rightEl.setCssProps({ "--read-lens-min-h": `${summaryH}px` });
			return;
		}
		const innerRect = this.innerEl.getBoundingClientRect();
		const rightRect = this.rightEl.getBoundingClientRect();
		const leftRect = this.leftEl.getBoundingClientRect();

		// 1) 锚点几何
		// 有锚点没有高亮元素时,需要一份最新索引来兜底定位
		const needIndex = parents.some((a) => a.marks.length === 0 && a.range);
		const freshIndex = needIndex ? this.buildIndex() : null;

		const measured: Anchor[] = [];
		const unmeasured: Anchor[] = [];
		for (const a of parents) {
			if (!this.measureAnchor(a, innerRect, freshIndex) && this.tryReanchor(a)) {
				this.measureAnchor(a, innerRect, freshIndex);
			}
			if (a.geom) measured.push(a);
			else unmeasured.push(a);
		}

		measured.sort((x, y) => x.geom!.top - y.geom!.top);

		// 2) 排布:卡片对齐原文锚点(比锚点略高一些,视觉上更贴近对应的句子),不与上一张重叠
		const ordered = [...measured, ...unmeasured];
		const tops = layoutCardsMixed(
			ordered.map((p) => (p.geom ? Math.max(0, p.geom.top - CARD_ANCHOR_LIFT) : null)),
			ordered.map((p) => p.card?.offsetHeight ?? 0),
			12,
			start
		);

		let maxBottom = summaryH;
		ordered.forEach((p, i) => {
			if (!p.card) return;
			p.card.setCssProps({ "--read-lens-top": `${tops[i]}px` });
			maxBottom = Math.max(maxBottom, tops[i] + (p.card.offsetHeight || 0));
		});
		this.rightEl.setCssProps({ "--read-lens-min-h": `${maxBottom}px` });

		// 3) 连线
		const w = this.innerEl.scrollWidth;
		// 高度用 clientHeight:scrollHeight 会把绝对定位的 SVG 自己算进去,每排一次就长 40px(踩过)
		const h = this.innerEl.clientHeight + 40;
		this.svgEl.setAttribute("width", String(w));
		this.svgEl.setAttribute("height", String(h));
		this.svgEl.setAttribute("viewBox", `0 0 ${w} ${h}`);

		const cardLeft = rightRect.left - innerRect.left;
		const leftColRight = leftRect.right - innerRect.left;

		for (const p of ordered) {
			if (!p.card) continue;
			// 用元素真实位置算(不能读 style.top:定位改由 CSS 变量驱动,style.top 是空的)
			const pRect = p.card.getBoundingClientRect();
			const cardTop = pRect.top - innerRect.top;
			const cardCenterY = cardTop + (p.card.offsetHeight || 0) / 2;
			// 卡片 <- 文章高亮(测不到时从左栏右缘兜底)
			const d = p.geom
				? connectorPath(p.geom.right, p.geom.centerY, cardLeft, cardCenterY)
				: connectorPath(leftColRight, cardCenterY, cardLeft, cardCenterY);
			if (!p.path) {
				const path = createSvg("path");
				path.addClass("read-lens-article__line");
				if (p.kind === "vocab") path.addClass("read-lens-article__line--vocab");
				if (p.kind === "difficult") path.addClass("read-lens-article__line--difficult");
				if (p.kind === "phrase") path.addClass("read-lens-article__line--phrase");
				if (p.manual) path.addClass("read-lens-article__line--manual");
				if (!p.geom) path.addClass("read-lens-article__line--fallback");
				this.svgEl.appendChild(path);
				p.path = path;
			}
			p.path.setAttribute("d", d);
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
		// 用**最新索引**按 plain 区间重新解析 —— 之前缓存的节点偏移在文本节点被
		// 后续高亮拆分后会失效(实测踩过:重开后手动词跑到末尾、连线变兜底虚线)。
		if (boxes.length === 0 && index && a.range) {
			const piece = index.pieces.find(
				(p) => a.range!.start >= p.start && a.range!.start < p.end
			);
			if (piece) {
				try {
					const len = piece.node.nodeValue?.length ?? 0;
					const s0 = Math.max(0, Math.min(a.range.start - piece.start, len));
					const e0 = Math.max(s0, Math.min(a.range.end - piece.start, len));
					if (e0 > s0) {
						const r = piece.node.ownerDocument.createRange();
						r.setStart(piece.node, s0);
						r.setEnd(piece.node, e0);
						const rect = r.getBoundingClientRect();
						if (rect.width !== 0 || rect.height !== 0) {
							boxes.push({
								left: rect.left,
								top: rect.top,
								right: rect.right,
								bottom: rect.bottom,
								width: rect.width,
								height: rect.height,
							});
						}
					}
				} catch {
					/* 节点已失效:当作测不到 */
				}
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
		if (a.kind === "vocab") {
			const re = this.wordRegex(a.text, "i");
			const m = re.exec(index.plain);
			if (m) {
				const r = trimRange(index.plain, m.index, m.index + m[0].length);
				start = r.start;
				end = r.end;
			}
		} else {
			// 难点句与词组都是原文逐字片段:按 quote 定位(精确优先,LCS 模糊兜底)
			const hit = locateQuote(index.plain, a.text, { minScore: 0.7 });
			if (hit) {
				const r = trimRange(index.plain, hit.start, hit.end);
				start = r.start;
				end = r.end;
			}
		}
		if (start < 0) return false;

		// 清掉失效的旧高亮(仍在 DOM 里则解包,保留原文)
		this.unwrapMarks(a.marks);
		const cls =
			a.kind === "difficult"
				? "read-lens-al-hl read-lens-al-hl--strong"
				: a.kind === "phrase"
					? "read-lens-al-hl read-lens-al-hl--phrase"
					: "read-lens-al-hl read-lens-al-hl--vocab";
		const marks = this.applyWrap(planWrap(index, start, end), cls, a.id, {
			nested: a.kind !== "difficult",
		});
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
