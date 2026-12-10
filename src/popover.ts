// 浮卡:参考 wordfolio 的视觉语言,并加图标标签 chip 让界面更丰富。
// sticky 模式:点卡外 / Esc 关闭。
//
// 结构(自上而下):
//   header: ReadLens 品牌 + 关闭
//   原句卡: 「原句」角标 + 引文
//   各小节: 图标 + 标题 chip + 正文
//   重点词汇: 词条行(词 + 音标 + 词性chip + 释义 + [+])
//   翻译
//   底部动作条: 加入全部 / 复制译文 / 重新分析

import type { SelectionInfo } from "./selection";
import { createSpeakButton } from "./speak-button";

export interface VocabItem {
	word: string;
	phonetic?: string;
	pos?: string;
	meaning?: string;
	/** 难度等级 1~5 */
	level?: number;
	/** 原始考试标签(zk gk cet4 cet6 ky toefl ielts gre) */
	tag?: string;
	added?: boolean;
}

export interface PopoverContent {
	sentence: string;
	context?: string;
	structure?: string;
	grammar?: string;
	translation?: string;
	vocab?: VocabItem[];
	llmAvailable: boolean;
}

export interface PopoverCallbacks {
	onAddWord?: (item: VocabItem) => Promise<void> | void;
	onAddAll?: (items: VocabItem[]) => Promise<void> | void;
	onReanalyze?: () => void;
	/** 朗读一个词;不传则不显示喇叭按钮(设置里关闭了发音)。 */
	onSpeak?: (word: string) => Promise<void> | void;
}

/** 小节元信息:标签 + 内联 SVG 图标。 */
const SECTIONS: Record<string, { label: string; icon: string }> = {
	context: { label: "语境解读", icon: SVG_LIGHT() },
	structure: { label: "难点讲解", icon: SVG_TREE() },
	grammar: { label: "语法点", icon: SVG_GRAMMAR() },
	vocab: { label: "重点词汇", icon: SVG_BOOK() },
	translation: { label: "翻译", icon: SVG_TRANSLATE() },
};

/** 难度等级 -> 中文标签(无考试标签时兜底用)。 */
export const LEVEL_LABELS: Record<number, string> = {
	1: "入门",
	2: "高考",
	3: "四六级",
	4: "进阶",
	5: "高阶",
};

/**
 * ECDICT 考试标签 -> 显示用的大写英文。只标这五个,其余(中考 / 高考 / 考研…)一律不标。
 * 对象里的顺序就是显示顺序:四级、六级、雅思、托福、GRE。
 */
export const TAG_LABELS: Record<string, string> = {
	cet4: "CET4",
	cet6: "CET6",
	ielts: "IELTS",
	toefl: "TOEFL",
	gre: "GRE",
};

/** ECDICT 的全部考试标签(含不再显示的)。旧卡片里它们会混进词性 / 释义,要认得出才能剥掉。 */
export const ALL_EXAM_TAGS: ReadonlySet<string> = new Set([
	"zk", "gk", "cet4", "cet6", "ky", "toefl", "ielts", "gre",
]);

/** 把原始 tag 串(如 "zk gk cet4 ky")转成要显示的考试标签,固定顺序、去重。 */
export function examLabels(tag: string | undefined, enabled?: readonly string[]): string[] {
	const have = new Set((tag || "").toLowerCase().split(/\s+/).filter(Boolean));
	return Object.keys(TAG_LABELS)
		.filter((k) => have.has(k) && (!enabled || enabled.includes(k)))
		.map((k) => TAG_LABELS[k]);
}

/**
 * 设置页里可选的标签:五个考试标签 + 难度等级兜底。
 * id 存进 `settings.shownLabels`(可多选);不传 enabled 时视为全选。
 * `short` 是收起的下拉按钮上显示的短名(完整说明放在浮层里)。
 */
export const LABEL_OPTIONS: { id: string; label: string; short: string }[] = [
	...Object.entries(TAG_LABELS).map(([id, label]) => ({ id, label, short: label })),
	{ id: "level", label: "难度等级(没有考试标签时)", short: "难度等级" },
];

/** 全部可选标签的 id(默认全选)。 */
export const ALL_LABEL_IDS: string[] = LABEL_OPTIONS.map((o) => o.id);

/**
 * 把词的原始 tag 转成显示用的标签数组;没有考试标签时用难度等级兜底。
 * `enabled` 是设置里勾选的标签 id;关掉「难度等级」后兜底标签也不显示。
 */
export function tagDisplay(
	w: { tag?: string; level?: number },
	enabled?: readonly string[]
): { text: string; level?: number }[] {
	const out: { text: string; level?: number }[] = examLabels(w.tag, enabled).map((text) => ({ text }));
	const levelOn = !enabled || enabled.includes("level");
	if (out.length === 0 && w.level && levelOn) {
		out.push({ text: LEVEL_LABELS[w.level] ?? `L${w.level}`, level: w.level });
	}
	return out;
}

function svg(inner: string): string {
	// xmlns 不能省:DOMParser 按 XML 解析,缺了它 `<svg>` 不在 SVG 命名空间,图标不会渲染
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
}
function SVG_LIGHT() {
	return svg('<path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.1V18h6v-1.2c0-.8.4-1.6 1-2.1A7 7 0 0 0 12 2z"/>');
}
function SVG_TREE() {
	return svg('<circle cx="12" cy="4" r="2"/><circle cx="6" cy="20" r="2"/><circle cx="18" cy="20" r="2"/><path d="M12 6v4M6 18v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"/>');
}
function SVG_GRAMMAR() {
	return svg('<path d="M4 7h16"/><path d="M4 12h10"/><path d="M4 17h13"/>');
}
function SVG_BOOK() {
	return svg('<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>');
}
function SVG_TRANSLATE() {
	return svg('<path d="M4 5h10"/><path d="M9 3v2c0 4.4-3.6 8-8 8"/><path d="M5 9c0 2.8 2.2 5 5 5"/><path d="M14 21l4-10 4 10"/><path d="M15.5 17h5"/>');
}
function SVG_CHECK() {
	return svg('<path d="M20 6 9 17l-5-5"/>');
}
function SVG_PLUS() {
	return svg('<path d="M12 5v14M5 12h14"/>');
}

export class Popover {
	private el: HTMLElement | null = null;
	private current: PopoverContent | null = null;
	private currentInfo: SelectionInfo | null = null;
	/** 词汇是否已展开(用户点了「展开」)。 */
	private vocabExpanded = false;

	constructor(
		private opts: {
			sectionOrder: () => string[];
			callbacks: () => PopoverCallbacks;
			/** 重点词默认展示数量。 */
			maxVocab?: () => number;
			/** 设置里勾选要显示的词汇标签 id(不传 = 全显示)。 */
			shownLabels?: () => string[];
			onClose?: () => void;
		}
	) {}

	get isOpen(): boolean {
		return !!this.el;
	}

	open(info: SelectionInfo, content: PopoverContent): void {
		this.close();
		this.vocabExpanded = false;
		const el = createDiv();
		el.className = "read-lens-popover";
		this.el = el;
		this.current = content;
		this.currentInfo = info;

		this.render();
		// 挂到当前活动窗口(弹出窗口里选词也能显示)
		const doc = activeDocument;
		doc.body.appendChild(el);
		this.position(el, info.rect);
		this.makeDraggable(el);
		this.makeResizable(el);
		this.bindClose(el);
	}

	update(info: SelectionInfo, content: PopoverContent): void {
		if (!this.el) return;
		this.currentInfo = info;
		this.current = content;
		this.render();
		// 内容更新后若用户未手动移动过,才重新定位;否则保留其拖到的位置
		if (!this.el.dataset.userMoved) this.position(this.el, info.rect);
	}

	close(): void {
		if (!this.el) return;
		this.el.remove();
		this.el = null;
		this.current = null;
		this.currentInfo = null;
		this.opts.onClose?.();
	}

	// ---------------------------------------------------------------- 渲染

	private render(): void {
		const el = this.el!;
		const c = this.current!;
		const info = this.currentInfo!;
		el.empty();

		// 头部
		const head = el.createDiv({ cls: "read-lens-popover__head" });
		const brand = head.createDiv({ cls: "read-lens-popover__brand" });
		brand.createSpan({ cls: "read-lens-popover__dot" });
		brand.createSpan({ text: "ReadLens" });
		const closeBtn = head.createEl("button", {
			cls: "read-lens-iconbtn read-lens-popover__close",
			attr: { "aria-label": "关闭" },
		});
		closeBtn.setText("×");
		closeBtn.addEventListener("click", () => this.close());

		// 原句卡(带「原句」角标)
		const quote = el.createDiv({ cls: "read-lens-quote" });
		quote.createSpan({ cls: "read-lens-quote__badge", text: "原句" });
		quote.createSpan({ cls: "read-lens-quote__text", text: info.sentence });

		// 各小节
		for (const id of this.opts.sectionOrder()) {
			if (id === "vocab") this.renderVocab(el, c);
			else this.renderTextSection(el, id, c);
		}

		if (!c.llmAvailable) {
			this.renderHint(el);
			return;
		}
		this.renderActions(el, c);
	}

	/** 小节标题:图标 chip + 标签 */
	private sectionHeader(sec: HTMLElement, id: string): void {
		const meta = SECTIONS[id];
		if (!meta) return;
		const title = sec.createDiv({ cls: "read-lens-section__title" });
		const chip = title.createSpan({ cls: "read-lens-chip" });
		const ic = chip.createSpan({ cls: "read-lens-chip__icon" });
		appendSvg(ic, meta.icon);
		chip.createSpan({ cls: "read-lens-chip__label", text: meta.label });
	}

	private renderTextSection(el: HTMLElement, id: string, c: PopoverContent): void {
		if (!SECTIONS[id]) return;
		const value = (c as unknown as Record<string, string | undefined>)[id];
		const sec = el.createDiv({ cls: "read-lens-section" });
		this.sectionHeader(sec, id);
		const body = sec.createDiv({ cls: "read-lens-section__body" });
		if (value) body.setText(value);
		else {
			body.addClass("read-lens-section__body--pending");
			body.setText(c.llmAvailable ? "分析中…" : "—");
		}
	}

	private renderVocab(el: HTMLElement, c: PopoverContent): void {
		const sec = el.createDiv({ cls: "read-lens-section" });
		this.sectionHeader(sec, "vocab");
		const list = sec.createDiv({ cls: "read-lens-vocab" });
		if (!c.vocab || c.vocab.length === 0) {
			const empty = list.createDiv({ cls: "read-lens-section__body--pending" });
			empty.setText(c.llmAvailable ? "分析中…" : "—");
			return;
		}
		const cb = this.opts.callbacks();
		const max = Math.max(1, this.opts.maxVocab?.() ?? 5);
		const all = c.vocab;
		const shown = this.vocabExpanded ? all : all.slice(0, max);

		for (const w of shown) {
			this.renderWordRow(list, w, cb);
		}

		// 折叠/展开按钮
		if (all.length > max) {
			const toggle = list.createDiv({ cls: "read-lens-vocab-toggle" });
			toggle.setText(
				this.vocabExpanded ? "收起" : `展开其余 ${all.length - max} 个 ▾`
			);
			toggle.addEventListener("click", (ev) => {
				ev.preventDefault();
				ev.stopPropagation();
				this.vocabExpanded = !this.vocabExpanded;
				this.render();
			});
		}
	}

	private renderWordRow(
		list: HTMLElement,
		w: VocabItem,
		cb: PopoverCallbacks
	): void {
		const row = list.createDiv({ cls: "read-lens-word" });

		// 顶行:词 + 音标 + 喇叭 + 词性 + 难度 + 加号
		const top = row.createDiv({ cls: "read-lens-word__top" });
		top.createSpan({ cls: "read-lens-word__text", text: w.word });
		if (w.phonetic) {
			top.createSpan({ cls: "read-lens-word__ipa", text: `/ ${w.phonetic} /` });
		}
		if (cb.onSpeak) createSpeakButton(top, w.word, cb.onSpeak);
		if (w.pos) {
			top.createSpan({ cls: "read-lens-tag", text: w.pos });
		}
		// 考试标签(高考/四级/雅思…),没有则用难度等级兜底
		for (const t of tagDisplay(w, this.opts.shownLabels?.())) {
			const cls = t.level ? `read-lens-level read-lens-level--${t.level}` : "read-lens-exam";
			top.createSpan({ cls, text: t.text });
		}
		const addBtn = top.createEl("button", {
			cls: "read-lens-iconbtn read-lens-word__add",
			attr: { "aria-label": "加入生词本" },
		});
		setIconContent(addBtn, w.added ? SVG_CHECK() : SVG_PLUS());
		if (w.added) addBtn.addClass("is-added");
		addBtn.addEventListener("click", (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			if (w.added) return;
			void Promise.resolve(cb.onAddWord?.(w)).then(() => {
				w.added = true;
				setIconContent(addBtn, SVG_CHECK());
				addBtn.addClass("is-added");
			});
		});

		// 释义行(完整)
		if (w.meaning) {
			row.createDiv({ cls: "read-lens-word__def", text: w.meaning });
		}
	}

	private renderHint(el: HTMLElement): void {
		const hint = el.createDiv({ cls: "read-lens-hint" });
		hint.setText(
			"未配置 LLM:请在 设置 → ReadLens 填写 Base URL 与模型,即可获得语境解读与难句分析。"
		);
	}

	private renderActions(el: HTMLElement, c: PopoverContent): void {
		const cb = this.opts.callbacks();
		const bar = el.createDiv({ cls: "read-lens-actions" });

		const hasVocab = (c.vocab?.length ?? 0) > 0;
		if (hasVocab) {
			const addAll = bar.createEl("button", {
				cls: "read-lens-btn read-lens-btn--accent",
			});
			setIconLabel(addAll, SVG_BOOK(), "加入全部生词");
			addAll.addEventListener("click", () => {
				void this.addAllWords(c);
			});
		}

		if (c.translation) {
			const copy = bar.createEl("button", { cls: "read-lens-btn" });
			setIconLabel(copy, SVG_TRANSLATE(), "复制译文");
			copy.addEventListener("click", () => {
				void this.copyTranslation(c.translation ?? "", copy);
			});
		}

		const re = bar.createEl("button", { cls: "read-lens-btn" });
		setIconLabel(re, SVG_TREE(), "重新分析");
		re.addEventListener("click", () => cb.onReanalyze?.());
	}

	/** 加入全部生词。 */
	private async addAllWords(c: PopoverContent): Promise<void> {
		const cb = this.opts.callbacks();
		const items = (c.vocab ?? []).filter((w) => !w.added);
		if (items.length === 0) return;
		await cb.onAddAll?.(items);
		for (const w of c.vocab ?? []) w.added = true;
		this.render();
	}

	/** 复制译文,按钮短暂显示「已复制」。 */
	private async copyTranslation(text: string, btn: HTMLElement): Promise<void> {
		await navigator.clipboard.writeText(text);
		setIconLabel(btn, SVG_CHECK(), "已复制");
		window.setTimeout(() => setIconLabel(btn, SVG_TRANSLATE(), "复制译文"), 1200);
	}

	// ---------------------------------------------------------------- 定位 / 关闭

	private position(el: HTMLElement, rect: DOMRect): void {
		el.addClass("read-lens-popover--measuring");
		const w = el.offsetWidth;
		const h = el.offsetHeight;
		const margin = 8;

		let left = rect.left;
		left = Math.max(margin, Math.min(left, window.innerWidth - w - margin));

		let top = rect.bottom + margin;
		if (top + h > window.innerHeight - margin) {
			top = Math.max(margin, rect.top - h - margin);
		}
		el.removeClass("read-lens-popover--measuring");
		el.setCssProps({ left: `${left}px`, top: `${top}px` });
	}

	/** 拖动:按住头部空白区可移动整张卡。 */
	private makeDraggable(el: HTMLElement): void {
		const head = el.querySelector<HTMLElement>(".read-lens-popover__head");
		if (!head) return;
		head.classList.add("read-lens-drag-handle");
		head.addEventListener("mousedown", (ev) => {
			// 点关闭按钮不拖
			if ((ev.target as HTMLElement).closest("button")) return;
			ev.preventDefault();
			const startX = ev.clientX;
			const startY = ev.clientY;
			const startLeft = el.offsetLeft;
			const startTop = el.offsetTop;

			const onMove = (e: MouseEvent) => {
				const left = Math.max(0, Math.min(startLeft + (e.clientX - startX), window.innerWidth - el.offsetWidth));
				const top = Math.max(0, Math.min(startTop + (e.clientY - startY), window.innerHeight - 40));
				el.setCssProps({
					"--read-lens-left": `${left}px`,
					"--read-lens-top": `${top}px`,
				});
				el.dataset.userMoved = "1";
			};
			const onUp = () => {
				window.removeEventListener("mousemove", onMove);
				window.removeEventListener("mouseup", onUp);
			};
			window.addEventListener("mousemove", onMove);
			window.addEventListener("mouseup", onUp);
		});
	}

	/** 缩放:右下角拖拽手柄调整宽高。 */
	private makeResizable(el: HTMLElement): void {
		const handle = createDiv();
		handle.className = "read-lens-resize-handle";
		el.appendChild(handle);
		handle.addEventListener("mousedown", (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			const startX = ev.clientX;
			const startY = ev.clientY;
			const startW = el.offsetWidth;
			const startH = el.offsetHeight;

			const onMove = (e: MouseEvent) => {
				const w = Math.max(280, startW + (e.clientX - startX));
				const h = Math.max(160, startH + (e.clientY - startY));
				el.addClass("read-lens-popover--resized");
				el.setCssProps({ width: `${w}px`, height: `${h}px` });
				el.dataset.userMoved = "1";
			};
			const onUp = () => {
				window.removeEventListener("mousemove", onMove);
				window.removeEventListener("mouseup", onUp);
			};
			window.addEventListener("mousemove", onMove);
			window.addEventListener("mouseup", onUp);
		});
	}

	private bindClose(el: HTMLElement): void {
		const onDocDown = (ev: MouseEvent) => {
			if (el.contains(ev.target as Node)) return;
			this.close();
		};
		const onKey = (ev: KeyboardEvent) => {
			if (ev.key === "Escape") this.close();
		};
		// 监听浮卡所在窗口的 document(弹出窗口里打开时不是主窗口)
		const doc = el.doc;
		const win = el.win;
		const timer = win.setTimeout(() => {
			doc.addEventListener("mousedown", onDocDown, true);
			doc.addEventListener("keydown", onKey, true);
		}, 0);

		const observer = new MutationObserver(() => {
			if (!el.isConnected) {
				win.clearTimeout(timer);
				doc.removeEventListener("mousedown", onDocDown, true);
				doc.removeEventListener("keydown", onKey, true);
				observer.disconnect();
			}
		});
		observer.observe(doc.body, { childList: true });
	}
}

/**
 * 把一段 SVG 源码安全地变成节点并追加到容器(不使用 innerHTML)。
 * 源码来自本文件内的常量,不含外部输入。
 */
function appendSvg(container: HTMLElement, svgSource: string): void {
	// 用 DOMParser 解析本文件内的常量 SVG(不接触用户数据),不走 innerHTML
	const parsed = new DOMParser().parseFromString(svgSource, "image/svg+xml").documentElement;
	if (parsed.nodeName.toLowerCase() !== "svg") return;
	container.appendChild(container.doc.importNode(parsed, true));
}

/** 容器里只放一个图标。 */
function setIconContent(container: HTMLElement, svgSource: string): void {
	container.empty();
	appendSvg(container, svgSource);
}

/** 容器里放「图标 + 文字」。 */
function setIconLabel(container: HTMLElement, svgSource: string, label: string): void {
	container.empty();
	appendSvg(container, svgSource);
	container.createSpan({ text: label });
}
