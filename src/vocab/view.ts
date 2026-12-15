// 生词本视图:把 Canvas 生词本里的词以列表或卡片形式列出来,支持搜索、筛选、排序与批量操作。
//
// 存储仍然是 Canvas(见 src/canvas.ts):这里只是它的「管理界面」。
// 纯逻辑(解析、元信息、搜索/筛选/排序/分组/分页)都在 vocab/book.ts,可单测;
// 本文件只做 DOM 与 Obsidian API。

import { ItemView, Notice, setIcon, WorkspaceLeaf } from "obsidian";
import type ReadLensPlugin from "../main";
import {
	queryEntries,
	countByStage,
	countByKind,
	entryKind,
	listSources,
	groupByDay,
	paginate,
	type VocabEntry,
	type VocabSort,
	type VocabStage,
	type VocabKind,
} from "./book";
import { VIEW_TYPE_LIBRARY, VIEW_TYPE_VOCAB } from "../view-types";
import { ALL_EXAM_TAGS, TAG_LABELS, examLabels } from "../labels";
import { createSpeakButton } from "../speak-button";
export { VIEW_TYPE_VOCAB };

const PAGE_SIZE = 100;

/** 已掌握过滤:默认只显示还在学习的词 */
type StageFilter = "all" | "learning" | "mastered";

const STAGE_FILTERS: { id: StageFilter; label: string; icon: string }[] = [
	{ id: "all", label: "全部", icon: "layers" },
	{ id: "learning", label: "学习中", icon: "book-open" },
	{ id: "mastered", label: "已掌握", icon: "graduation-cap" },
];

const SORTS: { id: VocabSort; label: string }[] = [
	{ id: "added", label: "日期" },
	{ id: "rank", label: "词频" },
	{ id: "word", label: "字母" },
];

export class VocabView extends ItemView {
	private plugin: ReadLensPlugin;

	private titleCountEl!: HTMLElement;
	private searchInputEl!: HTMLInputElement;
	private sourceSelectEl!: HTMLSelectElement;
	private kindSelectEl!: HTMLSelectElement;
	private chipsEl!: HTMLElement;
	private sortBtnEl!: HTMLButtonElement;
	private bulkEl!: HTMLElement;
	private tableEl!: HTMLElement;
	private footerEl!: HTMLElement;

	private entries: VocabEntry[] = [];
	/** 词频名次缓存(查不到为 undefined) */
	private ranks = new Map<string, number | undefined>();
	/** 词典里的考试标签原文(如 "cet4 cet6 ky");卡片文本里没存时用它补全 */
	private dictTags = new Map<string, string>();
	private canvasMissing = false;

	private q = "";
	private source = "all";
	private kindFilter: "any" | VocabKind = "any";
	private stageFilter: StageFilter = "learning";
	private sortBy: VocabSort = "added";
	private page = 1;
	private selected = new Set<string>();
	/** 选择模式:开着才显示勾选框 */
	private selectMode = false;
	private searchTimer: number | null = null;
	private renderSeq = 0;

	constructor(leaf: WorkspaceLeaf, plugin: ReadLensPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TYPE_VOCAB;
	}
	getDisplayText(): string {
		return "ReadLens 生词本";
	}
	getIcon(): string {
		return "bookmark";
	}

	async onOpen(): Promise<void> {
		const root = this.contentEl;
		root.empty();
		root.addClass("read-lens-vb");

		const header = root.createDiv({ cls: "read-lens-vb__header" });
		// 返回阅读库(同一个标签页内切换,和精读视图一致)
		const backBtn = this.iconBtn(header, "library", "", "", "返回阅读库");
		backBtn.addEventListener("click", () => {
			void this.leaf.setViewState({ type: VIEW_TYPE_LIBRARY, active: true });
		});
		header.createSpan({ cls: "read-lens-vb__title", text: "生词本" });
		this.titleCountEl = header.createSpan({ cls: "read-lens-vb__count" });

		const actions = header.createDiv({ cls: "read-lens-vb__actions" });
		const fillBtn = this.iconBtn(
			actions,
			"quote",
			"补全上下文",
			"",
			"给没有上下文的词,从来源文章里找出它所在的原句"
		);
		fillBtn.addEventListener("click", () => {
			void this.fillContexts(fillBtn);
		});
		const orgBtn = this.iconBtn(
			actions,
			"network",
			"整理 Canvas",
			"",
			"把 Canvas 里的词按来源文章分组,连到文章节点,并按阶段上色"
		);
		orgBtn.addEventListener("click", () => {
			void this.plugin.organizeVocabCanvas().then(() => this.refresh());
		});
		const canvasBtn = this.iconBtn(actions, "layout-dashboard", "打开 Canvas", "", "在 Canvas 里打开生词本");
		canvasBtn.addEventListener("click", () => {
			void this.plugin.openVocabCanvas();
		});
		const ankiBtn = this.iconBtn(
			actions,
			"send",
			"同步到 Anki",
			"",
			"把生词本里的词推送到 Anki(只推内容,不动复习进度)"
		);
		ankiBtn.addEventListener("click", () => {
			void this.syncAnki(ankiBtn);
		});

		// 筛选行:左边阶段筛选(全部 / 学习中 / 已掌握),右边搜索、来源、排序、「选择」
		const filterRow = root.createDiv({ cls: "read-lens-vb__filterrow" });
		this.chipsEl = filterRow.createDiv({ cls: "read-lens-vb__chips" });
		const tools = filterRow.createDiv({ cls: "read-lens-vb__viewtools" });

		const searchWrap = tools.createDiv({ cls: "read-lens-vb__search" });
		setIcon(searchWrap.createSpan({ cls: "read-lens-btn__icon" }), "search");
		this.searchInputEl = searchWrap.createEl("input", {
			cls: "read-lens-vb__input",
			attr: { type: "text", placeholder: "搜索单词 / 释义 / 原句 / 来源…" },
		});
		const clearBtn = searchWrap.createEl("button", {
			cls: "read-lens-vb__search-clear read-lens-hidden",
			attr: { "aria-label": "清除搜索", title: "清除搜索" },
		});
		setIcon(clearBtn, "x");
		clearBtn.addEventListener("click", () => {
			this.searchInputEl.value = "";
			clearBtn.addClass("read-lens-hidden");
			this.q = "";
			this.page = 1;
			this.render();
			this.searchInputEl.focus();
		});
		this.searchInputEl.addEventListener("input", () => {
			clearBtn.toggleClass("read-lens-hidden", !this.searchInputEl.value);
			if (this.searchTimer) window.clearTimeout(this.searchTimer);
			this.searchTimer = window.setTimeout(() => {
				this.q = this.searchInputEl.value;
				this.page = 1;
				this.render();
			}, 200);
		});

		this.sourceSelectEl = tools.createEl("select", { cls: "read-lens-vb__select" });
		this.sourceSelectEl.addEventListener("change", () => {
			this.source = this.sourceSelectEl.value;
			this.page = 1;
			this.render();
		});

		// 类型筛选:全部 / 单词 / 词组
		this.kindSelectEl = tools.createEl("select", { cls: "read-lens-vb__select" });
		this.kindSelectEl.addEventListener("change", () => {
			this.kindFilter = this.kindSelectEl.value as "any" | VocabKind;
			this.page = 1;
			this.render();
		});
		// 图例:卡片 / 行的颜色代表类型(词组是蓝色调)
		const legend = tools.createSpan({ cls: "read-lens-vb__legend" });
		const legendItem = (cls: string, text: string): void => {
			const it = legend.createSpan({ cls: "read-lens-vb__legend-item" });
			it.createSpan({ cls: `read-lens-vb__legend-dot ${cls}`.trim() });
			it.createSpan({ text });
		};
		legendItem("", "单词");
		legendItem("read-lens-vb__legend-dot--phrase", "词组");

		this.sortBtnEl = this.iconBtn(tools, "arrow-up-down", "日期", "", "排序(点击切换)");
		this.sortBtnEl.addEventListener("click", () => {
			const i = SORTS.findIndex((x) => x.id === this.sortBy);
			this.sortBy = SORTS[(i + 1) % SORTS.length].id;
			this.page = 1;
			this.render();
		});

		const selectBtn = this.iconBtn(tools, "check-square", "选择", "", "选择多个词做批量操作");
		selectBtn.addEventListener("click", () => {
			this.selectMode = !this.selectMode;
			if (!this.selectMode) this.selected.clear();
			selectBtn.toggleClass("is-active", this.selectMode);
			this.render();
		});

		const modeGroup = tools.createDiv({ cls: "read-lens-vb__mode" });
		const listBtn = this.iconBtn(modeGroup, "list", "", "", "列表视图");
		const cardsBtn = this.iconBtn(modeGroup, "layout-grid", "", "", "卡片视图");
		const syncMode = (): void => {
			const cards = this.plugin.settings.vocabViewMode === "cards";
			listBtn.toggleClass("is-active", !cards);
			cardsBtn.toggleClass("is-active", cards);
		};
		const setMode = (mode: "list" | "cards"): void => {
			if (this.plugin.settings.vocabViewMode === mode) return;
			this.plugin.settings.vocabViewMode = mode;
			void this.plugin.saveSettings();
			syncMode();
			this.render();
		};
		listBtn.addEventListener("click", () => setMode("list"));
		cardsBtn.addEventListener("click", () => setMode("cards"));
		syncMode();

		this.bulkEl = root.createDiv({ cls: "read-lens-vb__bulk" });
		this.tableEl = root.createDiv({ cls: "read-lens-vb__table" });
		this.footerEl = root.createDiv({ cls: "read-lens-vb__footer" });

		await this.refresh();
	}

	async onClose(): Promise<void> {
		if (this.searchTimer) window.clearTimeout(this.searchTimer);
		this.tableEl?.empty();
	}

	/** 视图重新可见时刷新(在别处加了词,切回来要能看到)。 */
	onResize(): void {
		void this.refresh();
	}

	// ------------------------------------------------------------------ 数据

	async refresh(): Promise<void> {
		const r = await this.plugin.loadVocabEntries();
		this.entries = r.entries;
		this.canvasMissing = r.missing;
		// 丢掉已不存在的选中项
		const alive = new Set(this.entries.map((e) => e.word));
		for (const w of Array.from(this.selected)) if (!alive.has(w)) this.selected.delete(w);
		this.render();
	}

	/** 当前查询下的全部条目(未分页)。 */
	private visible(): VocabEntry[] {
		return queryEntries(this.entries, {
			q: this.q,
			stage: this.stageFilter === "all" ? "any" : this.stageFilter,
			source: this.source,
			kind: this.kindFilter,
			sort: this.sortBy,
			rankOf: (w) => this.ranks.get(w.toLowerCase()),
		});
	}

	/** 排名徽标:图标 + 数字,悬停有说明。列表与卡片共用。 */
	private renderRankBadge(parent: HTMLElement, rank: number): void {
		const el = parent.createSpan({
			cls: "read-lens-vb__card-rank",
			attr: {
				"aria-label": `词频排名第 ${rank}:数字越小越常用`,
				"data-tooltip-position": "top",
			},
		});
		setRankIcon(el.createSpan({ cls: "read-lens-vb__card-rank-icon" }));
		el.createSpan({ text: String(rank) });
	}

	/** 考试标签 = 词典里的(为准) + 卡片文本里残留的,去重后按固定顺序;只留设置里勾选的。 */
	private mergedExams(e: VocabEntry, fromCard: string[]): string[] {
		const set = new Set<string>([...examLabels(this.dictTags.get(e.word.toLowerCase())), ...fromCard]);
		const order = Object.values(TAG_LABELS);
		const shown = this.plugin.settings.shownLabels;
		const allowed = new Set(
			Object.keys(TAG_LABELS)
				.filter((k) => shown.includes(k))
				.map((k) => TAG_LABELS[k])
		);
		return Array.from(set)
			.filter((l) => allowed.has(l))
			.sort((a, b) => order.indexOf(a) - order.indexOf(b));
	}

	/** 给当前页的词补词频名次(查不到留空)。 */
	private async fillRanks(items: VocabEntry[]): Promise<void> {
		const todo = items.filter((e) => !this.ranks.has(e.word.toLowerCase()));
		if (todo.length === 0) return;
		await Promise.all(
			todo.map(async (e) => {
				const entry = await this.plugin.lookupWord(e.word, true);
				const key = e.word.toLowerCase();
				this.ranks.set(key, entry?.freq && entry.freq > 0 ? entry.freq : undefined);
				if (entry?.tag) this.dictTags.set(key, entry.tag);
			})
		);
	}

	// ------------------------------------------------------------------ 渲染

	private render(): void {
		// 异步补词频后重绘:用序号丢弃过期的重绘,避免快速切换筛选时旧卡片盖住新卡片
		const seq = ++this.renderSeq;
		this.titleCountEl.setText(`${this.entries.length}`);

		this.renderChips();
		this.renderSourceOptions();
		this.renderKindOptions();

		const sortLabel = SORTS.find((x) => x.id === this.sortBy)?.label ?? "";
		this.setBtnText(this.sortBtnEl, sortLabel);

		if (this.canvasMissing) {
			this.bulkEl.empty();
			this.tableEl.empty();
			this.tableEl
				.createDiv({ cls: "read-lens-vb__empty" })
				.setText("生词本还不存在:先在文章里给某个词点 [+]。");
			this.footerEl.empty();
			return;
		}
		if (this.entries.length === 0) {
			this.bulkEl.empty();
			this.tableEl.empty();
			this.tableEl.createDiv({ cls: "read-lens-vb__empty" }).setText("生词本还是空的。");
			this.footerEl.empty();
			return;
		}

		const all = this.visible();
		const page = paginate(all, this.page, PAGE_SIZE);
		this.page = page.page;
		void this.fillRanks(page.items).then(() => {
			if (seq === this.renderSeq) this.renderRows(page.items);
		});

		this.renderBulk();
		this.renderFooter(page.page, page.pages, page.total);
	}

	private renderChips(): void {
		const counts = countByStage(this.entries);
		this.chipsEl.empty();
		for (const s of STAGE_FILTERS) {
			const btn = this.chipsEl.createEl("button", { cls: "read-lens-vb__chip" });
			setIcon(btn.createSpan({ cls: "read-lens-btn__icon" }), s.icon);
			btn.createSpan({ cls: "read-lens-btn__text", text: `${s.label} ${counts[s.id]}` });
			if (s.id === this.stageFilter) btn.addClass("is-active");
			btn.addEventListener("click", () => {
				this.stageFilter = s.id;
				this.page = 1;
				this.render();
			});
		}
	}

	private renderSourceOptions(): void {
		const sources = listSources(this.entries);
		const prev = this.source;
		this.sourceSelectEl.empty();
		this.sourceSelectEl.createEl("option", { attr: { value: "all" }, text: "来源:全部" });
		for (const s of sources) {
			this.sourceSelectEl.createEl("option", {
				attr: { value: s.source },
				text: `${s.source || "(无来源)"} ${s.count}`,
			});
		}
		// 选中的来源若已不存在,回退到全部
		const exists = prev === "all" || sources.some((s) => s.source === prev);
		this.source = exists ? prev : "all";
		this.sourceSelectEl.value = this.source;
	}

	private renderKindOptions(): void {
		const counts = countByKind(this.entries);
		this.kindSelectEl.empty();
		this.kindSelectEl.createEl("option", {
			attr: { value: "any" },
			text: `类型:全部 ${counts.all}`,
		});
		this.kindSelectEl.createEl("option", {
			attr: { value: "word" },
			text: `单词 ${counts.word}`,
		});
		this.kindSelectEl.createEl("option", {
			attr: { value: "phrase" },
			text: `词组 ${counts.phrase}`,
		});
		this.kindSelectEl.value = this.kindFilter;
	}

	private renderBulk(): void {
		this.bulkEl.empty();
		if (this.selected.size === 0) {
			this.bulkEl.addClass("read-lens-hidden");
			return;
		}
		this.bulkEl.removeClass("read-lens-hidden");
		this.bulkEl.createSpan({ cls: "read-lens-vb__bulk-count", text: `已选 ${this.selected.size} 个` });
		const words = Array.from(this.selected);

		const masterBtn = this.iconBtn(this.bulkEl, "graduation-cap", "标记为已掌握", "", "标为已掌握(精读里不再出卡片和高亮)");
		masterBtn.addEventListener("click", () => {
			void this.runBulk(async () => {
				const n = await this.plugin.masterVocabWords(words);
				this.selected.clear();
				new Notice(`已标记 ${n} 个词为已掌握`);
			});
		});

		const delBtn = this.iconBtn(this.bulkEl, "trash-2", "删除", "", "从生词本删除");
		delBtn.addEventListener("click", () => {
			void this.runBulk(async () => {
				const n = await this.plugin.removeVocabWords(words);
				this.selected.clear();
				new Notice(`已删除 ${n} 个词`);
			});
		});

		// 打标签:输入框 + 按钮,作用于选中的词
		const tagInput = this.bulkEl.createEl("input", {
			cls: "read-lens-vb__input read-lens-vb__input--tag",
			attr: { type: "text", placeholder: "标签(可多个,逗号分隔)" },
		});
		const tagBtn = this.iconBtn(this.bulkEl, "tag", "打标签", "", "给选中的词加标签");
		tagBtn.addEventListener("click", () => {
			const tags = tagInput.value.split(/[,，]/).map((t) => t.trim()).filter(Boolean);
			if (tags.length === 0) {
				new Notice("先输入标签名");
				return;
			}
			void this.runBulk(async () => {
				const n = await this.plugin.addVocabTags(words, tags);
				tagInput.value = "";
				new Notice(`已给 ${n} 个词打标签`);
			});
		});
	}

	/** 批量操作统一入口:出错提示 + 刷新。 */
	private async runBulk(fn: () => Promise<void>): Promise<void> {
		try {
			await fn();
		} catch (e) {
			new Notice(`ReadLens:操作失败:${(e as Error).message || e}`);
		}
		await this.refresh();
	}

	/**
	 * 来源链接:点开精读并定位原句。
	 * iconOnly=true 时只显示图标(卡片用,省空间);否则图标 + 笔记名(列表用)。
	 */
	private renderSourceLink(parent: HTMLElement, e: VocabEntry, iconOnly: boolean): void {
		if (!e.source) {
			if (!iconOnly) {
				parent.addClass("read-lens-vb__muted");
				parent.setText("—");
			}
			return;
		}
		const tip = `打开精读并定位原句:${e.source}`;
		// 不用 <button>:Obsidian 给按钮固定了高度和边框,两行省略会被截成半行(踩过)
		const link = parent.createEl("a", {
			cls: iconOnly ? "read-lens-vb__link read-lens-vb__link--icon" : "read-lens-vb__link",
			attr: iconOnly
				? { href: "#", "aria-label": tip, "data-tooltip-position": "top" }
				: { href: "#", title: tip },
		});
		setIcon(link.createSpan({ cls: "read-lens-vb__link-icon" }), "file-text");
		if (!iconOnly) link.createSpan({ cls: "read-lens-vb__link-text", text: e.source });
		link.addEventListener("click", (ev) => {
			ev.preventDefault();
			void this.plugin.openArticleAt(e.sourcePath ?? e.source ?? "", e.sentence);
		});
	}

	private renderTools(parent: HTMLElement, e: VocabEntry, stage: VocabStage): void {
		const mastered = stage === "mastered";
		const masterBtn = this.iconAction(
			parent,
			"graduation-cap",
			mastered ? "已掌握(点击改回学习中)" : "标记为已掌握(精读里不再出现)"
		);
		if (mastered) masterBtn.addClass("is-on");
		masterBtn.addEventListener("click", () => {
			void this.runBulk(async () => {
				await this.plugin.setVocabStage([e.word], mastered ? "learning" : "mastered");
				this.selected.delete(e.word);
				new Notice(mastered ? `已改回学习中:${e.word}` : `已标记为已掌握:${e.word}`);
			});
		});
		const delBtn = this.iconAction(parent, "x", "从生词本删除");
		delBtn.addEventListener("click", () => {
			void this.runBulk(async () => {
				await this.plugin.removeVocabWords([e.word]);
				this.selected.delete(e.word);
				new Notice(`已删除:${e.word}`);
			});
		});
	}

	// ------------------------------------------------------------------ 列表

	private renderRows(items: VocabEntry[]): void {
		if (this.plugin.settings.vocabViewMode === "cards") {
			this.renderCards(items);
			return;
		}
		this.tableEl.empty();
		if (items.length === 0) {
			this.tableEl.createDiv({ cls: "read-lens-vb__empty" }).setText("没有匹配的词。");
			return;
		}

		this.tableEl.toggleClass("is-select-mode", this.selectMode);
		const head = this.tableEl.createDiv({ cls: "read-lens-vb__row read-lens-vb__row--head" });
		if (this.selectMode) {
			const allBox = head.createEl("input", { attr: { type: "checkbox", "aria-label": "全选本页" } });
			allBox.checked = items.length > 0 && items.every((e) => this.selected.has(e.word));
			allBox.addEventListener("change", () => {
				for (const e of items) {
					if (allBox.checked) this.selected.add(e.word);
					else this.selected.delete(e.word);
				}
				this.renderBulk();
				this.renderRows(items);
			});
		}
		const heads: [string, string][] = [
			["单词", ""],
			["释义", ""],
			["排名", "read-lens-vb__rank"],
			["上下文", ""],
			["来源", ""],
			["", ""],
		];
		for (const [h, cls] of heads) {
			const cell = head.createDiv({ cls: `read-lens-vb__cell ${cls}`.trim() });
			if (h === "排名") {
				setRankIcon(cell.createSpan({ cls: "read-lens-vb__card-rank-icon" }));
				cell.setAttribute("aria-label", "词频排名:数字越小越常用");
				cell.setAttribute("data-tooltip-position", "top");
			} else {
				cell.setText(h);
			}
		}

		for (const group of groupByDay(items)) {
			const g = this.tableEl.createDiv({ cls: "read-lens-vb__group" });
			g.createSpan({ cls: "read-lens-vb__group-day", text: formatDay(group.day) });
			g.createSpan({ cls: "read-lens-vb__group-count", text: `${group.items.length}` });
			for (const e of group.items) this.renderRow(e);
		}
	}

	private renderRow(e: VocabEntry): void {
		const stage: VocabStage = e.meta.stage ?? "learning";
		const row = this.tableEl.createDiv({ cls: "read-lens-vb__row" });
		row.dataset.word = e.word;
		if (this.selected.has(e.word)) row.addClass("is-selected");

		if (this.selectMode) {
			const box = row.createEl("input", { attr: { type: "checkbox", "aria-label": `选择 ${e.word}` } });
			box.checked = this.selected.has(e.word);
			box.addEventListener("change", () => {
				if (box.checked) this.selected.add(e.word);
				else this.selected.delete(e.word);
				row.toggleClass("is-selected", box.checked);
				this.renderBulk();
			});
		}

		// 单词 + 喇叭 + 音标 + 标签(词组不发音;类型靠行底色区分,不再放文字标签)
		const kind = entryKind(e);
		row.addClass(`read-lens-vb__row--${kind}`);
		const wordCell = row.createDiv({ cls: "read-lens-vb__cell read-lens-vb__word" });
		wordCell.createSpan({ cls: "read-lens-vb__word-text", text: e.word });
		if (e.phonetic) {
			wordCell.createSpan({ cls: "read-lens-vb__ipa", text: `/${e.phonetic}/` });
		}
		if (kind === "word" && this.plugin.settings.pronunciation !== "off") {
			createSpeakButton(wordCell, e.word, (word) => this.plugin.speakWord(word));
		}
		for (const t of e.meta.tags ?? []) {
			wordCell.createSpan({ cls: "read-lens-vb__tag", text: `#${t}` });
		}

		// 释义:考试标签显示成小徽标,词性与释义正文分开
		const meaningCell = row.createDiv({ cls: "read-lens-vb__cell read-lens-vb__meaning" });
		const { exams: cardExams, pos, meaning } = splitMeaning(e.pos, e.meaning);
		const exams = this.mergedExams(e, cardExams);
		if (exams.length > 0) {
			const examsEl = meaningCell.createDiv({ cls: "read-lens-vb__exams" });
			for (const t of exams) examsEl.createSpan({ cls: "read-lens-exam", text: t });
		}
		const body = meaningCell.createDiv({ cls: "read-lens-vb__meaning-text" });
		if (pos) body.createSpan({ cls: "read-lens-vb__pos", text: `${pos}.` });
		body.appendText(meaning || (pos ? "" : "—"));
		if (meaning) body.setAttribute("title", meaning);

		// 词频名次
		const rank = this.ranks.get(e.word.toLowerCase());
		const rankCell = row.createDiv({ cls: "read-lens-vb__cell read-lens-vb__rank" });
		if (rank) this.renderRankBadge(rankCell, rank);
		else rankCell.setText("—");

		// 上下文(原句里把该词标出来)
		const ctx = row.createDiv({ cls: "read-lens-vb__cell read-lens-vb__ctx" });
		if (e.sentence) highlightWord(ctx, e.sentence, e.word);
		else ctx.setText("—");

		// 来源:能打开就点开精读
		const srcCell = row.createDiv({ cls: "read-lens-vb__cell read-lens-vb__source" });
		this.renderSourceLink(srcCell, e, false);

		// 行操作:已掌握 <-> 学习中、删除
		const tools = row.createDiv({ cls: "read-lens-vb__cell read-lens-vb__tools" });
		this.renderTools(tools, e, stage);
	}

	// ------------------------------------------------------------------ 卡片

	private renderCards(items: VocabEntry[]): void {
		this.tableEl.empty();
		if (items.length === 0) {
			this.tableEl.createDiv({ cls: "read-lens-vb__empty" }).setText("没有匹配的词。");
			return;
		}

		this.tableEl.toggleClass("is-select-mode", this.selectMode);
		if (this.selectMode) {
			const bar = this.tableEl.createDiv({ cls: "read-lens-vb__cards-bar" });
			const allBox = bar.createEl("input", { attr: { type: "checkbox", "aria-label": "全选本页" } });
			allBox.checked = items.every((e) => this.selected.has(e.word));
			allBox.addEventListener("change", () => {
				for (const e of items) {
					if (allBox.checked) this.selected.add(e.word);
					else this.selected.delete(e.word);
				}
				this.renderBulk();
				this.renderCards(items);
			});
			bar.createSpan({ text: "全选本页" });
		}

		for (const group of groupByDay(items)) {
			const g = this.tableEl.createDiv({ cls: "read-lens-vb__group" });
			g.createSpan({ cls: "read-lens-vb__group-day", text: formatDay(group.day) });
			g.createSpan({ cls: "read-lens-vb__group-count", text: `${group.items.length}` });
			const grid = this.tableEl.createDiv({ cls: "read-lens-vb__cards" });
			for (const e of group.items) this.renderCard(grid, e);
		}
	}

	private renderCard(grid: HTMLElement, e: VocabEntry): void {
		const stage: VocabStage = e.meta.stage ?? "learning";
		const kind = entryKind(e);
		const card = grid.createDiv({ cls: "read-lens-vb__card" });
		// 类型靠卡片颜色区分(词组是蓝色调),不再放文字标签
		card.addClass(`read-lens-vb__card--${kind}`);
		card.dataset.word = e.word;
		if (this.selected.has(e.word)) card.addClass("is-selected");
		if (stage === "mastered") card.addClass("is-mastered");

		// 头部:
		//   第一行:勾选 + 词形,右侧是操作图标(默认显示)
		//   第二行:音标 + 喇叭(左) …… 词频排名 + 考试等级(右);两侧都空时不渲染这一行
		const head = card.createDiv({ cls: "read-lens-vb__card-head" });

		const titleRow = head.createDiv({ cls: "read-lens-vb__card-titlerow" });
		if (this.selectMode) {
			const box = titleRow.createEl("input", {
				attr: { type: "checkbox", "aria-label": `选择 ${e.word}` },
			});
			box.checked = this.selected.has(e.word);
			box.addEventListener("change", () => {
				if (box.checked) this.selected.add(e.word);
				else this.selected.delete(e.word);
				card.toggleClass("is-selected", box.checked);
				this.renderBulk();
			});
		}
		titleRow.createSpan({ cls: "read-lens-vb__word-text", text: e.word });
		const tools = titleRow.createDiv({ cls: "read-lens-vb__tools read-lens-vb__card-tools" });
		// 来源:只留一个图标(放在操作按钮之前),省掉底部一整行
		this.renderSourceLink(tools, e, true);
		this.renderTools(tools, e, stage);

		const { exams: cardExams, pos, meaning } = splitMeaning(e.pos, e.meaning);
		const exams = this.mergedExams(e, cardExams);
		const rank = this.ranks.get(e.word.toLowerCase());
		const tags = e.meta.tags ?? [];

		// 词组不发音:喇叭只对单词有意义
		const speak = kind === "word" && this.plugin.settings.pronunciation !== "off";
		if (e.phonetic || speak || rank || exams.length > 0) {
			const metaRow = head.createDiv({ cls: "read-lens-vb__card-metarow" });
			const phonetics = metaRow.createDiv({ cls: "read-lens-vb__card-phonetics" });
			if (e.phonetic) phonetics.createSpan({ cls: "read-lens-vb__ipa", text: `/${e.phonetic}/` });
			if (speak) createSpeakButton(phonetics, e.word, (word) => this.plugin.speakWord(word));
			if (rank || exams.length > 0) {
				const levels = metaRow.createDiv({ cls: "read-lens-vb__card-badges" });
				if (rank) this.renderRankBadge(levels, rank);
				for (const t of exams) levels.createSpan({ cls: "read-lens-exam", text: t });
			}
		}

		// 自定义标签(排名与考试等级已经在第二行右侧)
		if (tags.length > 0) {
			const badges = card.createDiv({ cls: "read-lens-vb__card-badges" });
			for (const t of tags) badges.createSpan({ cls: "read-lens-vb__tag", text: `#${t}` });
		}

		// 释义
		const body = card.createDiv({ cls: "read-lens-vb__card-meaning" });
		if (pos) body.createSpan({ cls: "read-lens-vb__pos", text: `${pos}.` });
		body.appendText(meaning || (pos ? "" : "—"));

		// 原句
		if (e.sentence) {
			const ctx = card.createDiv({ cls: "read-lens-vb__card-ctx" });
			highlightWord(ctx, e.sentence, e.word);
		}
	}

	private renderFooter(page: number, pages: number, total: number): void {
		this.footerEl.empty();
		this.footerEl.createSpan({ cls: "read-lens-vb__total", text: `共 ${total} 个词` });
		if (pages <= 1) return;
		const nav = this.footerEl.createDiv({ cls: "read-lens-vb__pager" });
		const prev = this.iconAction(nav, "chevron-left", "上一页");
		prev.disabled = page <= 1;
		prev.addEventListener("click", () => {
			this.page = Math.max(1, page - 1);
			this.render();
		});
		nav.createSpan({ cls: "read-lens-vb__page", text: `${page} / ${pages}` });
		const next = this.iconAction(nav, "chevron-right", "下一页");
		next.disabled = page >= pages;
		next.addEventListener("click", () => {
			this.page = Math.min(pages, page + 1);
			this.render();
		});
	}

	// ------------------------------------------------------------------ 小工具

	/** 同步到 Anki:结果由插件用 Notice 提示,这里只负责禁用按钮与刷新。 */
	private async syncAnki(btn: HTMLButtonElement): Promise<void> {
		btn.disabled = true;
		try {
			await this.plugin.syncVocabToAnki();
		} catch (e) {
			new Notice(`ReadLens:同步到 Anki 失败:${(e as Error).message || e}`);
		} finally {
			btn.disabled = false;
		}
		await this.refresh();
	}

	/** 补全上下文:从来源文章里找每个词所在的原句。 */
	private async fillContexts(btn: HTMLButtonElement): Promise<void> {
		btn.disabled = true;
		try {
			const r = await this.plugin.fillVocabContexts();
			if (r.filled === 0 && r.skipped === 0) {
				new Notice("所有词都已有上下文");
			} else {
				new Notice(
					`已补全 ${r.filled} 个词的上下文` +
						(r.skipped > 0 ? `(${r.skipped} 个跳过:无来源 / 找不到笔记 / 笔记里没有这个词)` : "")
				);
			}
		} catch (e) {
			new Notice(`ReadLens:补全失败:${(e as Error).message || e}`);
		} finally {
			btn.disabled = false;
		}
		await this.refresh();
	}

	private iconAction(parent: HTMLElement, icon: string, tooltip: string): HTMLButtonElement {
		const btn = parent.createEl("button", {
			cls: "read-lens-iconbtn",
			attr: { "aria-label": tooltip, title: tooltip },
		});
		setIcon(btn.createSpan({ cls: "read-lens-btn__icon" }), icon);
		return btn;
	}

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
		setIcon(btn.createSpan({ cls: "read-lens-btn__icon" }), icon);
		if (!iconOnly) btn.createSpan({ cls: "read-lens-btn__text", text });
		const tip = tooltip ?? text;
		if (tip) {
			btn.setAttribute("title", tip);
			btn.setAttribute("aria-label", tip);
		}
		return btn;
	}

	private setBtnText(btn: HTMLButtonElement, text: string): void {
		const t = btn.querySelector(".read-lens-btn__text");
		if (t) t.textContent = text;
		else btn.setText(text);
	}
}

/**
 * 拆出释义里的考试标签。
 * 旧版从文章加词时把词典的考试标签(cet4 cet6 ky…)写进了词性位置,
 * 卡片文本就成了「*cet4 cet6 ky* n. 小部分…」;这里把它们识别成徽标,不当词性显示。
 */
function splitMeaning(
	rawPos: string | undefined,
	rawMeaning: string | undefined
): { exams: string[]; pos?: string; meaning: string } {
	const exams: string[] = [];
	// 认全部 8 个标签(都要从词性 / 释义里剥掉),但只有 5 个会显示成徽标
	const addExam = (t: string): boolean => {
		const key = t.toLowerCase();
		if (!ALL_EXAM_TAGS.has(key)) return false;
		const label = TAG_LABELS[key];
		if (label && !exams.includes(label)) exams.push(label);
		return true;
	};
	let pos: string | undefined;
	if (rawPos) {
		const rest = rawPos.split(/\s+/).filter((t) => t && !addExam(t.replace(/\.$/, "")));
		pos = rest.join(" ").replace(/\.$/, "") || undefined;
	}
	let meaning = (rawMeaning ?? "").trim();
	// 释义开头也可能残留考试标签(「ielts gre. n. 细微差别」)
	const m = meaning.match(/^((?:[a-z0-9]+\s+)*[a-z0-9]+)\.\s+/i);
	if (m && m[1].split(/\s+/).every((t) => ALL_EXAM_TAGS.has(t.toLowerCase()))) {
		m[1].split(/\s+/).forEach(addExam);
		meaning = meaning.slice(m[0].length);
	}
	const order = Object.values(TAG_LABELS);
	exams.sort((a, b) => order.indexOf(a) - order.indexOf(b));
	return { exams, pos, meaning };
}

/**
 * 排名图标。lucide 在新版里把 bar-chart-2 改名为 chart-no-axes-column,
 * Obsidian 各版本捆绑的图标名不一样:挨个试,谁能出 SVG 用谁,最后兜底用 hash。
 */
function setRankIcon(el: HTMLElement): void {
	for (const name of ["chart-no-axes-column", "bar-chart-2", "bar-chart", "hash"]) {
		setIcon(el, name);
		if (el.querySelector("svg")) return;
	}
}

/** 日期键 -> 「2026年12月7日」;空键表示没有时间记录。 */
function formatDay(day: string): string {
	if (!day) return "更早(无时间记录)";
	const d = new Date(`${day}T00:00:00`);
	if (Number.isNaN(d.getTime())) return day;
	return d.toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" });
}

/** 在容器里渲染原句,并把目标词(及其常见变形)标出来。 */
function highlightWord(host: HTMLElement, sentence: string, word: string): void {
	const doc = host.ownerDocument;
	const re = new RegExp(`\\b(${escapeRegExp(word)}(?:s|es|ed|ing|d)?)\\b`, "gi");
	let last = 0;
	let m: RegExpExecArray | null;
	while ((m = re.exec(sentence)) !== null) {
		if (m.index > last) host.appendChild(doc.createTextNode(sentence.slice(last, m.index)));
		host.createEl("mark", { cls: "read-lens-vb__ctx-word", text: m[1] });
		last = m.index + m[0].length;
		if (re.lastIndex === m.index) re.lastIndex++; // 防死循环
	}
	if (last < sentence.length) host.appendChild(doc.createTextNode(sentence.slice(last)));
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
