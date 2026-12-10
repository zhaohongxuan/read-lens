// 侧边栏视图:把分析结果常驻显示在右侧边栏(不遮挡正文,可对照阅读)。
//
// 复用 plugin 提供的能力:
//   - analyzeToContent(info):跑 LLM + 词典,返回 PopoverContent
//   - addWordToCanvas / 卡片渲染由本视图自绘
//
// 交互:选中英文后可「发送到侧边栏」或在侧边栏里点「分析当前选中」。

import { ItemView, WorkspaceLeaf, Notice } from "obsidian";
import type { SelectionInfo } from "./selection";
import type { PopoverContent, VocabItem } from "./popover";
import { tagDisplay } from "./popover";
import { createSpeakButton } from "./speak-button";
import type ReadLensPlugin from "./main";

import { VIEW_TYPE_READLENS } from "./view-types";
export { VIEW_TYPE_READLENS };

const SECTION_LABELS: Record<string, string> = {
	context: "语境解读",
	structure: "难点讲解",
	grammar: "语法点",
	vocab: "重点词汇",
	translation: "翻译",
};

export class ReadLensView extends ItemView {
	private plugin: ReadLensPlugin;
	private bodyEl: HTMLElement | null = null;
	private currentInfo: SelectionInfo | null = null;
	private content: PopoverContent | null = null;
	private vocabExpanded = false;
	private gen = 0;
	private loading = false;
	/** 生词本里已有的词(小写),用于显示「已添加」 */
	private canvasWords = new Set<string>();

	constructor(leaf: WorkspaceLeaf, plugin: ReadLensPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TYPE_READLENS;
	}
	getDisplayText(): string {
		return "ReadLens";
	}
	getIcon(): string {
		return "book-open";
	}

	async onOpen(): Promise<void> {
		const container = this.containerEl.children[1] as HTMLElement;
		container.empty();
		container.addClass("read-lens-sidebar");

		const head = container.createDiv({ cls: "read-lens-sidebar__head" });
		const title = head.createDiv({ cls: "read-lens-sidebar__title" });
		title.createSpan({ cls: "read-lens-popover__dot" });
		title.createSpan({ text: "ReadLens" });
		const analyzeBtn = head.createEl("button", {
			cls: "read-lens-btn read-lens-btn--accent",
			text: "分析当前选中",
		});
		analyzeBtn.addEventListener("click", () => {
			void this.plugin.analyzeSelectionIntoView();
		});

		this.bodyEl = container.createDiv({ cls: "read-lens-sidebar__body" });
		this.renderEmpty();
	}

	async onClose(): Promise<void> {
		this.bodyEl = null;
	}

	/** 外部(plugin)推送一个新的选区去分析。 */
	async show(info: SelectionInfo): Promise<void> {
		this.canvasWords = await this.plugin.getCanvasWords();
		this.currentInfo = info;
		this.vocabExpanded = false;
		this.content = null;
		this.loading = true;
		this.render();

		const myGen = ++this.gen;
		try {
			const content = await this.plugin.analyzeToContent(info);
			if (myGen !== this.gen) return;
			this.content = content;
		} catch (e) {
			if (myGen !== this.gen) return;
			this.content = {
				sentence: info.sentence,
				llmAvailable: true,
				translation: `分析失败:${(e as Error).message || e}`,
			};
		}
		this.loading = false;
		this.render();
	}

	/** 无选区时显示占位。 */
	showEmptyState(): void {
		void this.plugin.getActiveSelection().then((info) => {
			if (info) void this.show(info);
			else new Notice("ReadLens:先在笔记里选中一段英文");
		});
	}

	private renderEmpty(): void {
		if (!this.bodyEl) return;
		this.bodyEl.empty();
		const empty = this.bodyEl.createDiv({ cls: "read-lens-sidebar__empty" });
		empty.createDiv({ text: "选中笔记里的英文句子," });
		empty.createDiv({ text: "再点上方「分析当前选中」," });
		empty.createDiv({ text: "或右键 → ReadLens:发送到侧边栏。" });
	}

	/** 渲染原句,把重点词高亮(<mark>)。词根匹配,兼容常见变形。 */
	private renderHighlightedSentence(
		parent: HTMLElement,
		sentence: string,
		keyWords: string[]
	): void {
		if (keyWords.length === 0) {
			parent.setText(sentence);
			return;
		}
		// 构造匹配正则:每个词匹配本身 + 常见词尾变化(es|s|ed|ing|d)
		const stems = Array.from(new Set(keyWords.map((w) => w.toLowerCase()))).filter(
			(w) => /^[a-z][a-z'-]*$/.test(w)
		);
		if (stems.length === 0) {
			parent.setText(sentence);
			return;
		}
		const pattern = new RegExp(
			`\\b(${stems.map(escapeRegExp).join("|")})(?:s|es|ed|ing|d)?\\b`,
			"gi"
		);
		let last = 0;
		let m: RegExpExecArray | null;
		while ((m = pattern.exec(sentence)) !== null) {
			if (m.index > last) parent.appendText(sentence.slice(last, m.index));
			const mark = parent.createEl("mark", { cls: "read-lens-quote__hl", text: m[0] });
			void mark;
			last = m.index + m[0].length;
		}
		if (last < sentence.length) parent.appendText(sentence.slice(last));
	}

	private render(): void {
		if (!this.bodyEl) return;
		const info = this.currentInfo;
		const c = this.content;
		if (!info) {
			this.renderEmpty();
			return;
		}
		this.bodyEl.empty();

		// 原句(重点词高亮)
		const quote = this.bodyEl.createDiv({ cls: "read-lens-quote" });
		quote.createSpan({ cls: "read-lens-quote__badge", text: "原句" });
		const quoteText = quote.createSpan({ cls: "read-lens-quote__text" });
		const keyWords = (c?.vocab ?? []).map((w) => w.word).filter(Boolean);
		this.renderHighlightedSentence(quoteText, info.sentence, keyWords);

		if (this.loading || !c) {
			const loading = this.bodyEl.createDiv({ cls: "read-lens-section__body--pending" });
			loading.setText("分析中…");
			return;
		}

		for (const id of this.plugin.settings.sectionOrder) {
			if (id === "vocab") this.renderVocab(c);
			else this.renderTextSection(id, c);
		}

		if (!c.llmAvailable) {
			const hint = this.bodyEl.createDiv({ cls: "read-lens-hint" });
			hint.setText("未配置 LLM:请在 设置 → ReadLens 填写 Base URL 与模型。");
			return;
		}
		this.renderActions(c);
	}

	private sectionTitle(parent: HTMLElement, label: string): void {
		const t = parent.createDiv({ cls: "read-lens-section__title" });
		const chip = t.createSpan({ cls: "read-lens-chip" });
		chip.createSpan({ cls: "read-lens-chip__label", text: label });
	}

	private renderTextSection(id: string, c: PopoverContent): void {
		const label = SECTION_LABELS[id];
		if (!label || !this.bodyEl) return;
		const value = (c as unknown as Record<string, string | undefined>)[id];
		const sec = this.bodyEl.createDiv({ cls: "read-lens-section" });
		this.sectionTitle(sec, label);
		const body = sec.createDiv({ cls: "read-lens-section__body" });
		if (value) body.setText(value);
		else body.setText("—");
	}

	private renderVocab(c: PopoverContent): void {
		if (!this.bodyEl) return;
		const sec = this.bodyEl.createDiv({ cls: "read-lens-section" });
		this.sectionTitle(sec, "重点词汇");
		const list = sec.createDiv({ cls: "read-lens-vocab" });
		const all = c.vocab ?? [];
		if (all.length === 0) {
			list.createDiv({ cls: "read-lens-section__body--pending", text: "—" });
			return;
		}
		const max = Math.max(1, this.plugin.settings.maxVocab ?? 5);
		const shown = this.vocabExpanded ? all : all.slice(0, max);
		for (const w of shown) this.renderWordRow(list, w);
		if (all.length > max) {
			const toggle = list.createDiv({ cls: "read-lens-vocab-toggle" });
			toggle.setText(this.vocabExpanded ? "收起" : `展开其余 ${all.length - max} 个 ▾`);
			toggle.addEventListener("click", () => {
				this.vocabExpanded = !this.vocabExpanded;
				this.render();
			});
		}
	}

	private renderWordRow(list: HTMLElement, w: VocabItem): void {
		const row = list.createDiv({ cls: "read-lens-word" });
		const top = row.createDiv({ cls: "read-lens-word__top" });
		top.createSpan({ cls: "read-lens-word__text", text: w.word });
		if (w.phonetic) top.createSpan({ cls: "read-lens-word__ipa", text: `/ ${w.phonetic} /` });
		if (this.plugin.settings.pronunciation !== "off") {
			createSpeakButton(top, w.word, (word) => this.plugin.speakWord(word));
		}
		if (w.pos) top.createSpan({ cls: "read-lens-tag", text: w.pos });
		for (const t of tagDisplay(w, this.plugin.settings.shownLabels)) {
			const cls = t.level ? `read-lens-level read-lens-level--${t.level}` : "read-lens-exam";
			top.createSpan({ cls, text: t.text });
		}
		const wordKey = w.word.trim().toLowerCase();
		const already = w.added || this.canvasWords.has(wordKey);
		const addBtn = top.createEl("button", {
			cls: "read-lens-iconbtn read-lens-word__add",
			text: already ? "✓" : "+",
			attr: { "aria-label": "加入生词本" },
		});
		if (already) addBtn.addClass("is-added");
		addBtn.addEventListener("click", () => {
			void this.addWordToCanvas(w, addBtn, wordKey);
		});
		if (w.meaning) row.createDiv({ cls: "read-lens-word__def", text: w.meaning });
	}

	/** 把一个词加入 Canvas 生词本,并把按钮置为已添加。 */
	private async addWordToCanvas(
		w: VocabItem,
		btn: HTMLElement,
		wordKey: string
	): Promise<void> {
		if (w.added || this.canvasWords.has(wordKey)) {
			new Notice(`${wordKey} 已在生词本里`);
			return;
		}
		await this.plugin.addVocabItem(w);
		w.added = true;
		this.canvasWords.add(wordKey);
		btn.setText("✓");
		btn.addClass("is-added");
	}

	/** 复制译文到剪贴板,按钮短暂显示「已复制」。 */
	private async copyTranslation(text: string, btn: HTMLElement): Promise<void> {
		await navigator.clipboard.writeText(text);
		btn.setText("已复制");
		window.setTimeout(() => btn.setText("复制译文"), 1200);
	}

	/** 把所有未添加的词加入 Canvas 生词本。 */
	private async addAllToCanvas(c: PopoverContent): Promise<void> {
		const items = (c.vocab ?? []).filter((w) => !w.added);
		await this.plugin.addVocabItems(items);
		for (const w of c.vocab ?? []) w.added = true;
		this.render();
	}

	private renderActions(c: PopoverContent): void {
		if (!this.bodyEl) return;
		const bar = this.bodyEl.createDiv({ cls: "read-lens-actions" });
		if (c.translation) {
			const copy = bar.createEl("button", { cls: "read-lens-btn", text: "复制译文" });
			copy.addEventListener("click", () => {
				void this.copyTranslation(c.translation ?? "", copy);
			});
		}
		if ((c.vocab?.length ?? 0) > 0) {
			const addAll = bar.createEl("button", {
				cls: "read-lens-btn read-lens-btn--accent",
				text: "加入全部生词",
			});
			addAll.addEventListener("click", () => {
				void this.addAllToCanvas(c);
			});
		}
	}
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
