// 生词本视图:把 Canvas 生词本里的词以表格形式列出来,支持搜索、筛选、排序与批量操作。
//
// 存储仍然是 Canvas(见 src/canvas.ts):这里只是它的「管理界面」。
// 纯逻辑(解析、元信息、搜索/筛选/排序/分组/分页)都在 vocab/book.ts,可单测;
// 本文件只做 DOM 与 Obsidian API。

import { ItemView, Notice, setIcon, TFile, WorkspaceLeaf } from "obsidian";
import type ReadLensPlugin from "../main";
import {
	queryEntries,
	countByStage,
	listSources,
	listTags,
	groupByDay,
	paginate,
	type VocabEntry,
	type VocabSort,
	type VocabStage,
} from "./book";
import { VIEW_TYPE_VOCAB } from "../view-types";
import { TAG_LABELS } from "../popover";
export { VIEW_TYPE_VOCAB };

const PAGE_SIZE = 100;

const SORTS: { id: VocabSort; label: string }[] = [
	{ id: "added", label: "日期" },
	{ id: "rank", label: "词频" },
	{ id: "word", label: "字母" },
];

const STAGES: { id: "all" | VocabStage; label: string; icon: string }[] = [
	{ id: "all", label: "全部", icon: "layers" },
	{ id: "learning", label: "学习中", icon: "book-open" },
	{ id: "ignored", label: "不学习", icon: "ban" },
	{ id: "mastered", label: "已掌握", icon: "graduation-cap" },
];

export class VocabView extends ItemView {
	private plugin: ReadLensPlugin;

	private titleCountEl!: HTMLElement;
	private searchInputEl!: HTMLInputElement;
	private sourceSelectEl!: HTMLSelectElement;
	private sortBtnEl!: HTMLButtonElement;
	private chipsEl!: HTMLElement;
	private tagChipsEl!: HTMLElement;
	private bulkEl!: HTMLElement;
	private tableEl!: HTMLElement;
	private footerEl!: HTMLElement;

	private entries: VocabEntry[] = [];
	/** 词频名次缓存(查不到为 undefined) */
	private ranks = new Map<string, number | undefined>();
	private canvasMissing = false;

	private q = "";
	private stage: "all" | VocabStage = "all";
	private source = "all";
	private tag = "";
	private sortBy: VocabSort = "added";
	private page = 1;
	private selected = new Set<string>();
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
		const refreshBtn = this.iconBtn(actions, "refresh-cw", "", "刷新");
		refreshBtn.addEventListener("click", () => {
			void this.refresh();
		});
		const canvasBtn = this.iconBtn(actions, "layout-dashboard", "打开 Canvas", "", "在 Canvas 里打开生词本");
		canvasBtn.addEventListener("click", () => {
			void this.plugin.openVocabCanvas();
		});

		const toolbar = root.createDiv({ cls: "read-lens-vb__toolbar" });
		const searchWrap = toolbar.createDiv({ cls: "read-lens-vb__search" });
		setIcon(searchWrap.createSpan({ cls: "read-lens-btn__icon" }), "search");
		this.searchInputEl = searchWrap.createEl("input", {
			cls: "read-lens-vb__input",
			attr: { type: "text", placeholder: "搜索单词 / 释义 / 原句 / 来源…" },
		});
		this.searchInputEl.addEventListener("input", () => {
			if (this.searchTimer) window.clearTimeout(this.searchTimer);
			this.searchTimer = window.setTimeout(() => {
				this.q = this.searchInputEl.value;
				this.page = 1;
				this.render();
			}, 200);
		});

		this.sourceSelectEl = toolbar.createEl("select", { cls: "read-lens-vb__select" });
		this.sourceSelectEl.addEventListener("change", () => {
			this.source = this.sourceSelectEl.value;
			this.page = 1;
			this.render();
		});

		this.sortBtnEl = this.iconBtn(toolbar, "arrow-up-down", "日期", "", "排序(点击切换)");
		this.sortBtnEl.addEventListener("click", () => {
			const i = SORTS.findIndex((x) => x.id === this.sortBy);
			this.sortBy = SORTS[(i + 1) % SORTS.length].id;
			this.page = 1;
			this.render();
		});

		this.chipsEl = root.createDiv({ cls: "read-lens-vb__chips" });
		this.tagChipsEl = root.createDiv({ cls: "read-lens-vb__chips read-lens-vb__chips--tags" });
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
			stage: this.stage,
			source: this.source,
			tag: this.tag,
			sort: this.sortBy,
			rankOf: (w) => this.ranks.get(w.toLowerCase()),
		});
	}

	/** 给当前页的词补词频名次(查不到留空)。 */
	private async fillRanks(items: VocabEntry[]): Promise<void> {
		const todo = items.filter((e) => !this.ranks.has(e.word.toLowerCase()));
		if (todo.length === 0) return;
		await Promise.all(
			todo.map(async (e) => {
				const entry = await this.plugin.lookupWord(e.word, true);
				this.ranks.set(e.word.toLowerCase(), entry?.freq && entry.freq > 0 ? entry.freq : undefined);
			})
		);
	}

	// ------------------------------------------------------------------ 渲染

	private render(): void {
		// 异步补词频后重绘行:用序号丢弃过期的重绘,避免快速切换筛选时旧行盖住新行
		const seq = ++this.renderSeq;
		const counts = countByStage(this.entries);
		this.titleCountEl.setText(`${this.entries.length}`);

		this.renderChips(counts);
		this.renderTagChips();
		this.renderSourceOptions();

		const sortLabel = SORTS.find((x) => x.id === this.sortBy)?.label ?? "";
		this.setBtnText(this.sortBtnEl, sortLabel);

		if (this.canvasMissing) {
			this.bulkEl.empty();
			this.tableEl.empty();
			this.tableEl
				.createDiv({ cls: "read-lens-vb__empty" })
				.setText("生词本还不存在:先在文章里给某个词点 [+],或在浮卡里加入生词本。");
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

	private renderChips(counts: Record<"all" | VocabStage, number>): void {
		this.chipsEl.empty();
		for (const s of STAGES) {
			const btn = this.chipsEl.createEl("button", { cls: "read-lens-vb__chip" });
			setIcon(btn.createSpan({ cls: "read-lens-btn__icon" }), s.icon);
			btn.createSpan({ cls: "read-lens-btn__text", text: `${s.label} ${counts[s.id]}` });
			if (s.id === this.stage) btn.addClass("is-active");
			btn.addEventListener("click", () => {
				this.stage = s.id;
				this.page = 1;
				this.render();
			});
		}
	}

	private renderTagChips(): void {
		this.tagChipsEl.empty();
		const tags = listTags(this.entries);
		if (tags.length === 0) return;
		for (const t of tags) {
			const btn = this.tagChipsEl.createEl("button", {
				cls: "read-lens-vb__chip read-lens-vb__chip--tag",
				text: `#${t.tag} ${t.count}`,
			});
			if (this.tag === t.tag) btn.addClass("is-active");
			btn.addEventListener("click", () => {
				this.tag = this.tag === t.tag ? "" : t.tag;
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

		const ignoreBtn = this.iconBtn(this.bulkEl, "ban", "不学习", "", "设为「不学习」(默认筛选下隐藏)");
		ignoreBtn.addEventListener("click", () => {
			void this.runBulk(async () => {
				const n = await this.plugin.setVocabStage(words, "ignored");
				new Notice(`已把 ${n} 个词设为「不学习」`);
			});
		});

		const learnBtn = this.iconBtn(this.bulkEl, "book-open", "恢复学习", "", "改回「学习中」");
		learnBtn.addEventListener("click", () => {
			void this.runBulk(async () => {
				const n = await this.plugin.setVocabStage(words, "learning");
				new Notice(`已把 ${n} 个词改回「学习中」`);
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

	private renderRows(items: VocabEntry[]): void {
		this.tableEl.empty();
		if (items.length === 0) {
			this.tableEl.createDiv({ cls: "read-lens-vb__empty" }).setText("这个筛选下没有词。");
			return;
		}

		const head = this.tableEl.createDiv({ cls: "read-lens-vb__row read-lens-vb__row--head" });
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
		const heads: [string, string][] = [
			["单词", ""],
			["释义", ""],
			["排名", "read-lens-vb__rank"],
			["上下文", ""],
			["阶段", "read-lens-vb__stage"],
			["来源", ""],
			["", ""],
		];
		for (const [h, cls] of heads) {
			head.createDiv({ cls: `read-lens-vb__cell ${cls}`.trim(), text: h });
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
		if (stage === "ignored") row.addClass("is-ignored");
		if (stage === "mastered") row.addClass("is-mastered");

		const box = row.createEl("input", { attr: { type: "checkbox", "aria-label": `选择 ${e.word}` } });
		box.checked = this.selected.has(e.word);
		box.addEventListener("change", () => {
			if (box.checked) this.selected.add(e.word);
			else this.selected.delete(e.word);
			row.toggleClass("is-selected", box.checked);
			this.renderBulk();
		});

		// 单词 + 音标
		const wordCell = row.createDiv({ cls: "read-lens-vb__cell read-lens-vb__word" });
		wordCell.createSpan({ cls: "read-lens-vb__word-text", text: e.word });
		if (e.phonetic) {
			wordCell.createSpan({ cls: "read-lens-vb__ipa", text: `/${e.phonetic}/` });
		}
		for (const t of e.meta.tags ?? []) {
			wordCell.createSpan({ cls: "read-lens-vb__tag", text: `#${t}` });
		}

		// 释义:考试标签显示成小徽标,词性与释义正文分开
		const meaningCell = row.createDiv({ cls: "read-lens-vb__cell read-lens-vb__meaning" });
		const { exams, pos, meaning } = splitMeaning(e.pos, e.meaning);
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
		row.createDiv({
			cls: "read-lens-vb__cell read-lens-vb__rank",
			text: rank ? String(rank) : "—",
		});

		// 上下文(原句里把该词标出来)
		const ctx = row.createDiv({ cls: "read-lens-vb__cell read-lens-vb__ctx" });
		if (e.sentence) highlightWord(ctx, e.sentence, e.word);
		else ctx.setText("—");

		// 阶段:点击在「学习中 / 不学习」之间切换
		const stageCell = row.createDiv({ cls: "read-lens-vb__cell read-lens-vb__stage" });
		const STAGE_BTN: Record<VocabStage, { icon: string; tip: string; next: VocabStage }> = {
			learning: { icon: "book-open", tip: "学习中(点击设为不学习)", next: "ignored" },
			ignored: { icon: "ban", tip: "不学习(点击改回学习中)", next: "learning" },
			mastered: { icon: "graduation-cap", tip: "已掌握(点击改回学习中)", next: "learning" },
		};
		const sb = STAGE_BTN[stage];
		const stageBtn = this.iconAction(stageCell, sb.icon, sb.tip);
		stageBtn.addEventListener("click", () => {
			const next: VocabStage = sb.next;
			void this.runBulk(async () => {
				await this.plugin.setVocabStage([e.word], next);
			});
		});

		// 来源:能打开就点开精读
		const srcCell = row.createDiv({ cls: "read-lens-vb__cell read-lens-vb__source" });
		if (e.source) {
			// 不用 <button>:Obsidian 给按钮固定了高度和边框,两行省略会被截成半行(踩过)
			const link = srcCell.createEl("a", {
				cls: "read-lens-vb__link",
				attr: { href: "#", title: `打开精读:${e.source}` },
			});
			setIcon(link.createSpan({ cls: "read-lens-vb__link-icon" }), "file-text");
			link.createSpan({ cls: "read-lens-vb__link-text", text: e.source });
			link.addEventListener("click", (ev) => {
				ev.preventDefault();
				void this.openSource(e.source ?? "");
			});
		} else {
			srcCell.addClass("read-lens-vb__muted");
			srcCell.setText("—");
		}

		// 行操作
		const tools = row.createDiv({ cls: "read-lens-vb__cell read-lens-vb__tools" });
		if (stage !== "mastered") {
			const masterBtn = this.iconAction(tools, "graduation-cap", "标记为已掌握(精读里不再出现)");
			masterBtn.addEventListener("click", () => {
				void this.runBulk(async () => {
					await this.plugin.masterVocabWords([e.word]);
					this.selected.delete(e.word);
					new Notice(`已标记为已掌握:${e.word}`);
				});
			});
		}
		const delBtn = this.iconAction(tools, "x", "从生词本删除");
		delBtn.addEventListener("click", () => {
			void this.runBulk(async () => {
				await this.plugin.removeVocabWords([e.word]);
				this.selected.delete(e.word);
				new Notice(`已删除:${e.word}`);
			});
		});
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

	/** 打开来源文章(生词本里的来源是笔记名/路径,可能已不存在)。 */
	private async openSource(source: string): Promise<void> {
		const vault = this.plugin.app.vault;
		let file = vault.getAbstractFileByPath(source);
		if (!(file instanceof TFile)) {
			file = vault.getMarkdownFiles().find((f) => f.basename === source) ?? null;
		}
		if (!(file instanceof TFile)) {
			new Notice(`ReadLens:找不到笔记「${source}」`);
			return;
		}
		const view = await this.plugin.activateArticleView();
		await view?.openArticle(file);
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
	const addExam = (t: string): boolean => {
		const label = TAG_LABELS[t.toLowerCase()];
		if (!label) return false;
		if (!exams.includes(label)) exams.push(label);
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
	if (m && m[1].split(/\s+/).every((t) => TAG_LABELS[t.toLowerCase()])) {
		m[1].split(/\s+/).forEach(addExam);
		meaning = meaning.slice(m[0].length);
	}
	return { exams, pos, meaning };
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
