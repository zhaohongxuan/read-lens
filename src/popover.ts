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

/** ECDICT 考试标签 -> 中文。 */
export const TAG_LABELS: Record<string, string> = {
	zk: "中考",
	gk: "高考",
	cet4: "四级",
	cet6: "六级",
	ky: "考研",
	toefl: "托福",
	ielts: "雅思",
	gre: "GRE",
};

/** 把词的原始 tag 转成显示用的中文标签数组。 */
export function tagDisplay(w: { tag?: string; level?: number }): { text: string; level?: number }[] {
	const tags = (w.tag || "").toLowerCase().split(/\s+/).filter(Boolean);
	const out: { text: string; level?: number }[] = [];
	const seen = new Set<string>();
	for (const t of tags) {
		const label = TAG_LABELS[t];
		if (label && !seen.has(label)) {
			seen.add(label);
			out.push({ text: label });
		}
	}
	if (out.length === 0 && w.level) {
		out.push({ text: LEVEL_LABELS[w.level] ?? `L${w.level}`, level: w.level });
	}
	return out;
}

function svg(inner: string): string {
	return `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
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
			onClose?: () => void;
		}
	) {}

	get isOpen(): boolean {
		return !!this.el;
	}

	open(info: SelectionInfo, content: PopoverContent): void {
		this.close();
		this.vocabExpanded = false;
		const el = document.createElement("div");
		el.className = "read-lens-popover";
		this.el = el;
		this.current = content;
		this.currentInfo = info;

		this.render();
		document.body.appendChild(el);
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
		brand.innerHTML = `<span class="read-lens-popover__dot"></span>ReadLens`;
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
		ic.innerHTML = meta.icon;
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

		// 顶行:词 + 音标 + 词性 + 难度 + 加号
		const top = row.createDiv({ cls: "read-lens-word__top" });
		top.createSpan({ cls: "read-lens-word__text", text: w.word });
		if (w.phonetic) {
			top.createSpan({ cls: "read-lens-word__ipa", text: `/ ${w.phonetic} /` });
		}
		if (w.pos) {
			top.createSpan({ cls: "read-lens-tag", text: w.pos });
		}
		// 考试标签(高考/四级/雅思…),没有则用难度等级兜底
		for (const t of tagDisplay(w)) {
			const cls = t.level ? `read-lens-level read-lens-level--${t.level}` : "read-lens-exam";
			top.createSpan({ cls, text: t.text });
		}
		const addBtn = top.createEl("button", {
			cls: "read-lens-iconbtn read-lens-word__add",
			attr: { "aria-label": "加入生词本" },
		});
		addBtn.innerHTML = w.added ? SVG_CHECK() : SVG_PLUS();
		if (w.added) addBtn.addClass("is-added");
		addBtn.addEventListener("click", async (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			if (w.added) return;
			await cb.onAddWord?.(w);
			w.added = true;
			addBtn.innerHTML = SVG_CHECK();
			addBtn.addClass("is-added");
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
			addAll.innerHTML = `${SVG_BOOK()}<span>加入全部生词</span>`;
			addAll.addEventListener("click", async () => {
				const items = (c.vocab ?? []).filter((w) => !w.added);
				if (items.length === 0) return;
				await cb.onAddAll?.(items);
				for (const w of c.vocab ?? []) w.added = true;
				this.render();
			});
		}

		if (c.translation) {
			const copy = bar.createEl("button", { cls: "read-lens-btn" });
			copy.innerHTML = `${SVG_TRANSLATE()}<span>复制译文</span>`;
			copy.addEventListener("click", async () => {
				await navigator.clipboard.writeText(c.translation ?? "");
				copy.innerHTML = `${SVG_CHECK()}<span>已复制</span>`;
				window.setTimeout(() => {
					copy.innerHTML = `${SVG_TRANSLATE()}<span>复制译文</span>`;
				}, 1200);
			});
		}

		const re = bar.createEl("button", { cls: "read-lens-btn" });
		re.innerHTML = `${SVG_TREE()}<span>重新分析</span>`;
		re.addEventListener("click", () => cb.onReanalyze?.());
	}

	// ---------------------------------------------------------------- 定位 / 关闭

	private position(el: HTMLElement, rect: DOMRect): void {
		el.style.visibility = "hidden";
		const w = el.offsetWidth;
		const h = el.offsetHeight;
		const margin = 8;

		let left = rect.left;
		left = Math.max(margin, Math.min(left, window.innerWidth - w - margin));

		let top = rect.bottom + margin;
		if (top + h > window.innerHeight - margin) {
			top = Math.max(margin, rect.top - h - margin);
		}
		el.style.left = `${left}px`;
		el.style.top = `${top}px`;
		el.style.visibility = "visible";
	}

	/** 拖动:按住头部空白区可移动整张卡。 */
	private makeDraggable(el: HTMLElement): void {
		const head = el.querySelector(".read-lens-popover__head") as HTMLElement | null;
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
				el.style.left = `${left}px`;
				el.style.top = `${top}px`;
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
		const handle = document.createElement("div");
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
				el.style.width = `${w}px`;
				el.style.height = `${h}px`;
				el.style.maxHeight = "none";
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
		const timer = window.setTimeout(() => {
			document.addEventListener("mousedown", onDocDown, true);
			document.addEventListener("keydown", onKey, true);
		}, 0);

		const observer = new MutationObserver(() => {
			if (!el.isConnected) {
				window.clearTimeout(timer);
				document.removeEventListener("mousedown", onDocDown, true);
				document.removeEventListener("keydown", onKey, true);
				observer.disconnect();
			}
		});
		observer.observe(document.body, { childList: true });
	}
}
