// 阅读库 Gallery 视图:卡片墙。
//
// 每张卡片:16:9 封面(加载失败自动降级为渐变)+ 标题 + 作者/来源 + 词数 + 状态徽标 + 统计。
// 点卡片 -> 直接进入双栏精读视图。
//
// 纯逻辑(清单增删/排序/筛选/封面选择/状态判定)都在 library/*.ts 里,可单测;
// 本文件只做 DOM 与 Obsidian API。

import { ItemView, Notice, setIcon, TFile, WorkspaceLeaf } from "obsidian";
import type ReadLensPlugin from "../main";
import {
	sortItems,
	staleItems,
	formatAddedAt,
	isRead,
	type LibraryItem,
	type SortBy,
} from "./index";
import { fallbackCover } from "./cover";
import {
	statusFromStore,
	statusLabel,
	filterByRead,
	countByRead,
	groupByRead,
	type LibStatus,
	type ReadFilter,
} from "./status";

import { VIEW_TYPE_LIBRARY, VIEW_TYPE_ARTICLE } from "../view-types";
export { VIEW_TYPE_LIBRARY };

/** 精读视图上我们要用到的两个方法(不 import ArticleView,避免视图互相依赖)。 */
interface ArticleHandle {
	openArticle?: (f: TFile) => Promise<void>;
	runAnalysis?: (force?: boolean) => Promise<void>;
}

/** 分析状态筛选(不含「全部」:「全部」只有一个,放在最前面,点了清掉所有筛选)。 */
/**
 * 工具条唯一的筛选:阅读状态。
 * 分析状态(未分析 / 部分分析 / 已分析)只作为卡片上的徽标展示,不再做筛选 ——
 * 两个维度叠加会出现四种组合,界面也挤。
 */
const READ_FILTERS: { id: ReadFilter; label: string }[] = [
	{ id: "all", label: "全部" },
	{ id: "unread", label: "未读" },
	{ id: "read", label: "已读" },
];

const READ_FILTER_ICONS: Record<ReadFilter, string> = {
	all: "layers",
	unread: "circle-dot",
	read: "check",
};

const SORTS: { id: SortBy; label: string }[] = [
	{ id: "added", label: "加入时间" },
	{ id: "words", label: "词数" },
	{ id: "title", label: "标题" },
];

export class LibraryView extends ItemView {
	private plugin: ReadLensPlugin;

	private toolbarEl!: HTMLElement;
	private filterEl!: HTMLElement;
	private gridEl!: HTMLElement;
	private footerEl!: HTMLElement;

	private items: LibraryItem[] = [];
	private statuses = new Map<string, LibStatus>();
	private stats = new Map<string, { vocab: number; difficult: number }>();
	/** 阅读状态筛选:全部(分组显示未读 / 已读)/ 未读 / 已读 */
	private readFilter: ReadFilter = "all";
	private sortBy: SortBy = "added";
	private stalePaths = new Set<string>();

	constructor(leaf: WorkspaceLeaf, plugin: ReadLensPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TYPE_LIBRARY;
	}
	getDisplayText(): string {
		return "ReadLens 阅读库";
	}
	getIcon(): string {
		return "library";
	}

	async onOpen(): Promise<void> {
		const root = this.contentEl;
		root.empty();
		root.addClass("read-lens-library");

		this.toolbarEl = root.createDiv({ cls: "read-lens-library__toolbar" });

		this.filterEl = this.toolbarEl.createDiv({ cls: "read-lens-library__filters" });

		const right = this.toolbarEl.createDiv({ cls: "read-lens-library__actions" });

		// 生词本:纯图标
		const vocabBtn = right.createEl("button", {
			cls: "read-lens-btn read-lens-library__iconbtn",
			attr: { "aria-label": "生词本", title: "打开生词本" },
		});
		setIcon(vocabBtn.createSpan({ cls: "read-lens-btn__icon" }), "bookmark");
		vocabBtn.addEventListener("click", () => {
			void this.plugin.activateVocabView();
		});
		// 排序:纯图标按钮,点击在「加入时间 / 词数 / 标题」之间循环
		const sortBtn = right.createEl("button", {
			cls: "read-lens-btn read-lens-library__iconbtn",
			attr: { "aria-label": "排序" },
		});
		setIcon(sortBtn.createSpan({ cls: "read-lens-btn__icon" }), "arrow-up-down");
		const refreshSortTip = () => {
			const label = SORTS.find((x) => x.id === this.sortBy)?.label ?? "";
			sortBtn.setAttribute("title", `排序:${label}(点击切换)`);
			sortBtn.setAttribute("aria-label", `排序:${label}`);
		};
		refreshSortTip();
		sortBtn.addEventListener("click", () => {
			const i = SORTS.findIndex((x) => x.id === this.sortBy);
			this.sortBy = SORTS[(i + 1) % SORTS.length].id;
			refreshSortTip();
			this.render();
		});

		// 添加文章:纯图标
		const addBtn = right.createEl("button", {
			cls: "read-lens-btn read-lens-btn--accent read-lens-library__iconbtn",
			attr: { "aria-label": "添加文章", title: "添加文章" },
		});
		setIcon(addBtn.createSpan({ cls: "read-lens-btn__icon" }), "plus");
		addBtn.addEventListener("click", () => {
			void this.plugin.pickNotesToLibrary();
		});

		this.gridEl = root.createDiv({ cls: "read-lens-library__grid" });
		this.footerEl = root.createDiv({ cls: "read-lens-library__footer" });

		await this.refresh();
	}

	async onClose(): Promise<void> {
		this.gridEl?.empty();
	}

	/**
	 * 视图重新可见时刷新(分析完切回来,状态应立刻更新)。
	 * Obsidian 会在标签页/侧边栏重新激活时调用 onResize。
	 */
	onResize(): void {
		void this.refresh();
	}

	// ------------------------------------------------------------------ 数据

	/** 重新读清单 + 各条目的侧车状态,然后重绘。 */
	async refresh(): Promise<void> {
		const lib = await this.plugin.loadLibrary();
		this.items = lib.items;

		// 侧车状态(每条读一次小 JSON)
		this.statuses.clear();
		this.stats.clear();
		await Promise.all(
			this.items.map(async (it) => {
				const store = await this.plugin.loadArticleStore(it.path);
				const st = statusFromStore(store);
				this.statuses.set(it.path, st.status);
				this.stats.set(it.path, { vocab: st.vocab, difficult: st.difficult });
			})
		);

		// 失效项(笔记已不存在)
		const vault = this.plugin.app.vault;
		this.stalePaths = new Set(
			staleItems(lib, (p) => !!vault.getAbstractFileByPath(p)).map((i) => i.path)
		);

		this.render();
	}

	// ------------------------------------------------------------------ 渲染

	private render(): void {
		this.renderFilters();

		const sorted = sortItems(filterByRead(this.items, this.readFilter), this.sortBy);

		this.gridEl.empty();

		if (this.items.length === 0) {
			this.renderEmpty();
			this.footerEl.empty();
			return;
		}
		if (sorted.length === 0) {
			const none = this.gridEl.createDiv({ cls: "read-lens-library__empty" });
			none.setText("这个筛选下没有文章");
			this.footerEl.empty();
			return;
		}

		// 「全部」视图里按阅读状态分两段(未读在上);选定具体一项时只有一段,不出段头
		const grouped = this.readFilter === "all";
		const groups = groupByRead(sorted);
		if (groups.unread.length > 0) {
			if (grouped) this.renderGroupHeader("未读", groups.unread.length);
			for (const it of groups.unread) this.renderCard(it);
		}
		if (groups.read.length > 0) {
			if (grouped) this.renderGroupHeader("已读", groups.read.length);
			for (const it of groups.read) this.renderCard(it);
		}
		this.renderFooter();
	}

	/** 网格里的分组标题(占满整行)。 */
	private renderGroupHeader(label: string, count: number): void {
		this.gridEl.createDiv({
			cls: "read-lens-library__group",
			text: `${label} · ${count}`,
		});
	}

	/** 工具条筛选:只有阅读状态一组(全部 / 未读 / 已读)。 */
	private renderFilters(): void {
		this.filterEl.empty();
		const counts = countByRead(this.items);
		for (const f of READ_FILTERS) {
			const btn = this.filterEl.createEl("button", { cls: "read-lens-library__filter" });
			setIcon(btn.createSpan({ cls: "read-lens-btn__icon" }), READ_FILTER_ICONS[f.id]);
			btn.createSpan({ cls: "read-lens-btn__text", text: `${f.label} ${counts[f.id]}` });
			btn.setAttribute(
				"title",
				f.id === "all" ? "显示全部文章(未读 / 已读分组)" : `只显示${f.label}`
			);
			if (f.id === this.readFilter) btn.addClass("is-active");
			btn.addEventListener("click", () => {
				this.readFilter = f.id;
				this.render();
			});
		}
	}

	private renderEmpty(): void {
		const empty = this.gridEl.createDiv({ cls: "read-lens-library__empty" });
		empty.createDiv({ text: "阅读库还是空的" });
		empty.createDiv({ text: "点右上角「+ 添加文章」,从 vault 里选择想读的文章" });
	}

	private renderFooter(): void {
		this.footerEl.empty();
		if (this.stalePaths.size === 0) return;
		const warn = this.footerEl.createDiv({ cls: "read-lens-library__stale" });
		warn.setText(`有 ${this.stalePaths.size} 篇笔记已不存在(卡片标灰)`);
		const clean = this.footerEl.createEl("button", { cls: "read-lens-btn" });
		setIcon(clean.createSpan({ cls: "read-lens-btn__icon" }), "trash-2");
		clean.createSpan({ cls: "read-lens-btn__text", text: "清理失效项" });
		clean.addEventListener("click", () => {
			void this.cleanStale();
		});
	}

	/** 手动清理失效项(用户确认过的显式操作)。 */
	private async cleanStale(): Promise<void> {
		const n = this.stalePaths.size;
		if (n === 0) return;
		const lib = await this.plugin.loadLibrary();
		const next = {
			...lib,
			items: lib.items.filter((it) => !this.stalePaths.has(it.path)),
		};
		await this.plugin.saveLibrary(next);
		new Notice(`已清理 ${n} 个失效项`);
		await this.refresh();
	}

	private renderCard(it: LibraryItem): void {
		const status = this.statuses.get(it.path) ?? "unanalyzed";
		const stat = this.stats.get(it.path) ?? { vocab: 0, difficult: 0 };
		const isStale = this.stalePaths.has(it.path);
		const title = it.title ?? it.path.split("/").pop() ?? it.path;

		const read = isRead(it);

		const card = this.gridEl.createDiv({ cls: "read-lens-lib-card" });
		card.dataset.path = it.path;
		if (isStale) card.addClass("is-stale");
		if (read) card.addClass("is-read");

		// 左上角常驻的阅读状态标记(未读 / 已读),不随 hover 出现
		const readTip = read ? `已读于 ${formatAddedAt(it.readAt) || "—"}` : "未读";
		const readChip = card.createDiv({
			cls: `read-lens-lib-card__read ${read ? "is-read" : "is-unread"}`,
			attr: { title: readTip, "aria-label": readTip },
		});
		if (read) setIcon(readChip.createSpan({ cls: "read-lens-btn__icon" }), "check");
		readChip.createSpan({ text: read ? "已读" : "未读" });

		// 封面(16:9)
		const cover = card.createDiv({ cls: "read-lens-lib-card__cover" });
		const fb = fallbackCover(title);
		cover.setCssProps({
			"--read-lens-cover-from": fb.from,
			"--read-lens-cover-to": fb.to,
		});
		cover.createDiv({ cls: "read-lens-lib-card__initial", text: fb.initial });

		if (it.cover) {
			const img = cover.createEl("img", {
				cls: "read-lens-lib-card__img",
				attr: { loading: "lazy", alt: "" },
			});
			img.src = resolveImageSrc(it.cover, this.plugin);
			// 加载失败 -> 隐藏图片,露出渐变降级封面
			img.addEventListener("error", () => img.remove());
		}

		// 右上角操作(hover 可见):已读切换 + 分析 + 移出
		// 操作区挂在卡片上(而不是封面上):已读卡片的封面要变淡,按钮不该跟着变淡
		const actions = card.createDiv({ cls: "read-lens-lib-card__actions" });
		if (!isStale) {
			const readTipBtn = read ? "标为未读" : "标为已读";
			const readBtn = actions.createEl("button", {
				cls: "read-lens-lib-card__action read-lens-lib-card__action--read",
				attr: { "aria-label": readTipBtn, title: readTipBtn },
			});
			setIcon(readBtn.createSpan({ cls: "read-lens-btn__icon" }), read ? "undo-2" : "check");
			readBtn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				void this.toggleRead(it);
			});

			const done = status === "analyzed";
			const tip = done ? "重新分析本文(全部重算)" : "分析本文(只算还没分析的段落)";
			const analyze = actions.createEl("button", {
				cls: "read-lens-lib-card__action",
				attr: { "aria-label": tip, title: tip },
			});
			setIcon(analyze.createSpan({ cls: "read-lens-btn__icon" }), done ? "refresh-cw" : "sparkles");
			analyze.addEventListener("click", (ev) => {
				ev.stopPropagation();
				void this.analyzeArticle(it, done);
			});
		}
		const remove = actions.createEl("button", {
			cls: "read-lens-lib-card__action read-lens-lib-card__action--remove",
			attr: { "aria-label": "移出阅读库", title: "移出阅读库" },
		});
		setIcon(remove.createSpan({ cls: "read-lens-btn__icon" }), "trash-2");
		remove.addEventListener("click", (ev) => {
			ev.stopPropagation();
			void this.removeFromLibrary(it.path);
		});

		// 信息区
		const body = card.createDiv({ cls: "read-lens-lib-card__body" });
		body.createDiv({ cls: "read-lens-lib-card__title", text: title });

		const meta = body.createDiv({ cls: "read-lens-lib-card__meta" });
		const parts: string[] = [];
		if (it.author) parts.push(it.author);
		if (typeof it.words === "number") parts.push(`${it.words.toLocaleString()} 词`);
		meta.setText(parts.join(" · ") || "—");

		const added = formatAddedAt(it.addedAt);
		if (added) {
			body.createDiv({ cls: "read-lens-lib-card__added", text: `加入于 ${added}` });
		}

		const foot = body.createDiv({ cls: "read-lens-lib-card__foot" });
		const badge = foot.createSpan({
			cls: `read-lens-lib-badge read-lens-lib-badge--${status}`,
			text: statusLabel(status),
		});
		void badge;
		if (status !== "unanalyzed") {
			foot.createSpan({
				cls: "read-lens-lib-card__stat",
				text: `难点 ${stat.difficult} · 词 ${stat.vocab}`,
			});
		}

		// 点卡片 -> 直接进双栏精读
		card.addEventListener("click", () => {
			void this.openArticle(it);
		});
	}

	/** 切换已读 / 未读(只改清单;不重读侧车,状态与统计沿用已加载的)。 */
	private async toggleRead(it: LibraryItem): Promise<void> {
		const next = !isRead(it);
		await this.plugin.setArticleRead(it.path, next);
		this.items = (await this.plugin.loadLibrary()).items;
		this.render();
	}

	/** 从阅读库移出一篇(只改清单,不删笔记与侧车)。 */
	private async removeFromLibrary(path: string): Promise<void> {
		await this.plugin.removeNoteFromLibrary(path);
		new Notice("已移出阅读库");
		await this.refresh();
	}

	/** 打开该文章的双栏精读视图,返回视图(打不开返回 null)。 */
	private async openArticle(it: LibraryItem): Promise<ArticleHandle | null> {
		if (this.stalePaths.has(it.path)) {
			new Notice("ReadLens:这篇笔记已不存在");
			return null;
		}
		const file = this.plugin.app.vault.getAbstractFileByPath(it.path);
		if (!(file instanceof TFile)) {
			new Notice("ReadLens:找不到这篇笔记");
			return null;
		}
		// 在**同一个 leaf 内切换**到阅读视图(而不是新开标签页),这样 Gallery 与阅读
		// 是同一个视图里的两个页面,阅读页的面包屑可以返回这里。
		// 例外:若当前 Gallery 在侧边栏(宽度不够放双栏),则改为主区域标签页。
		const inSidebar = this.leaf.getRoot() !== this.plugin.app.workspace.rootSplit;
		if (inSidebar) {
			const view = await this.plugin.activateArticleView();
			await view?.openArticle(file);
			return view;
		}
		await this.leaf.setViewState({ type: VIEW_TYPE_ARTICLE, active: true });
		const view = this.leaf.view as ArticleHandle | null;
		await view?.openArticle?.(file);
		return view;
	}

	/** 打开文章并立刻开始分析。force=true 时全部重算(已分析过的文章)。 */
	private async analyzeArticle(it: LibraryItem, force: boolean): Promise<void> {
		const view = await this.openArticle(it);
		await view?.runAnalysis?.(force);
	}
}

/**
 * 把清单里的封面地址转成可用的 src。
 * - http(s) 直接用
 * - vault 内相对路径 -> 用 Obsidian 的资源路径
 */
function resolveImageSrc(cover: string, plugin: ReadLensPlugin): string {
	const c = cover.trim();
	if (/^https?:\/\//i.test(c) || c.startsWith("data:")) return c;
	const file = plugin.app.vault.getAbstractFileByPath(c);
	if (file instanceof TFile) return plugin.app.vault.getResourcePath(file);
	return c;
}
