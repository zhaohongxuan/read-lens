// 「词汇水平」面板:选一个档位 = 「我认识最常用的 N 个词」。
//
// 布局:左栏档位列表(档位 / 覆盖率条 / 该档样例词 / 考试徽标),
// 右栏上半是「考试词汇覆盖」(四级、六级、雅思…各覆盖多少),下半是样例段落的三色预览。
// 纯逻辑在 vocab/level.ts,这里只做 DOM 与 Obsidian API。

import { Modal, Notice, setIcon } from "obsidian";
import type ReadLensPlugin from "../main";
import {
	BAND_NOTES,
	EXAMS,
	LEVEL_BANDS,
	bandSamples,
	buildRankMap,
	examBadges,
	examCoverage,
	nearestBand,
	previewSegments,
	statusShares,
	type ExamRanks,
	type RankedWord,
	type WordStatus,
} from "./level";
import { SAMPLE_PASSAGE } from "./sample-text";

const STATUS_LABEL: Record<WordStatus, string> = {
	known: "已掌握",
	// 不叫「学习中」:会和生词本的阶段「学习中」撞名(那是用户自己标的,与词频无关)
	learning: "稍难",
	rare: "生僻",
};

/** 考试覆盖条达到这个比例时用强调色。 */
const MILESTONE = 0.8;

export class VocabLevelModal extends Modal {
	private plugin: ReadLensPlugin;
	private onApplied?: () => void;

	private listEl!: HTMLElement;
	private examsEl!: HTMLElement;
	private previewEl!: HTMLElement;
	private legendEl!: HTMLElement;
	private applyBtn!: HTMLButtonElement;
	private summaryEl!: HTMLElement;

	private list: RankedWord[] = [];
	private examRanks: ExamRanks = new Map();
	/** 样例段落里出现的词 -> 名次(查不到为 undefined) */
	private sampleRanks = new Map<string, number | undefined>();
	private current = 0;
	private selected = 0;
	private rowEls = new Map<number, HTMLElement>();

	constructor(plugin: ReadLensPlugin, onApplied?: () => void) {
		super(plugin.app);
		this.plugin = plugin;
		this.onApplied = onApplied;
	}

	async onOpen(): Promise<void> {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("read-lens-vl");
		this.modalEl.addClass("read-lens-vl__modal");

		const head = contentEl.createDiv({ cls: "read-lens-vl__head" });
		setIcon(head.createSpan({ cls: "read-lens-vl__head-icon" }), "gauge");
		const titles = head.createDiv();
		titles.createDiv({ cls: "read-lens-vl__title", text: "词汇水平" });
		titles.createDiv({
			cls: "read-lens-vl__subtitle",
			text: "选一个最接近你的档位:「我认识最常用的 N 个英语单词」。超出的词会在文章里高亮。",
		});

		const body = contentEl.createDiv({ cls: "read-lens-vl__body" });
		this.listEl = body.createDiv({ cls: "read-lens-vl__list" });
		const right = body.createDiv({ cls: "read-lens-vl__right" });

		const examCard = right.createDiv({ cls: "read-lens-vl__card" });
		const et = this.cardTitle(examCard, "graduation-cap", "考试词汇覆盖");
		et.createSpan({ cls: "read-lens-vl__card-hint", text: "按词频估算,仅供参考" });
		this.examsEl = examCard.createDiv({ cls: "read-lens-vl__exams" });

		const previewCard = right.createDiv({ cls: "read-lens-vl__card read-lens-vl__card--grow" });
		const pt = this.cardTitle(previewCard, "book-open", "预览");
		this.legendEl = pt.createDiv({ cls: "read-lens-vl__legend" });
		this.previewEl = previewCard.createDiv({ cls: "read-lens-vl__preview" });

		const foot = contentEl.createDiv({ cls: "read-lens-vl__foot" });
		this.summaryEl = foot.createDiv({ cls: "read-lens-vl__summary" });
		const cancel = foot.createEl("button", { cls: "read-lens-btn", text: "取消" });
		cancel.addEventListener("click", () => this.close());
		this.applyBtn = foot.createEl("button", { cls: "read-lens-btn read-lens-btn--accent" });
		this.applyBtn.addEventListener("click", () => {
			void this.apply();
		});

		this.current = this.plugin.settings.vocabLevel ?? 4000;
		this.selected = nearestBand(this.current);
		this.previewEl.setText("正在读取词频表…");
		this.applyBtn.disabled = true;

		try {
			const [list, exams] = await Promise.all([
				this.plugin.loadFreqList(),
				this.plugin.loadExamRanks(),
				this.resolveSample(),
			]);
			this.list = list;
			this.examRanks = exams;
		} catch (e) {
			this.previewEl.setText(`读取词频表失败:${(e as Error).message || e}`);
			return;
		}
		this.applyBtn.disabled = false;
		this.renderList();
		this.renderSelection();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	// ------------------------------------------------------------------ 数据

	/**
	 * 样例段落里每个词的「名次」。
	 * **先走词典**(能还原变形词:is → be、knowing → know),再退回原始名次表。
	 * 反过来做会出事:ECDICT 给变形词自带的名次很离谱(is=24648、was=41040,
	 * 而原形 be=2),直接用会把 is / was 判成「生僻」(踩过)。
	 */
	private async resolveSample(): Promise<void> {
		const words = new Set<string>();
		for (const m of SAMPLE_PASSAGE.match(/[A-Za-z][A-Za-z'-]*/g) ?? []) {
			words.add(m.toLowerCase());
		}
		const rankMap = buildRankMap(await this.plugin.loadFreqList());
		await Promise.all(
			Array.from(words).map(async (w) => {
				const e = await this.plugin.lookupWord(w, true);
				const fromDict = e?.freq && e.freq > 0 ? e.freq : undefined;
				this.sampleRanks.set(w, fromDict ?? rankMap.get(w));
			})
		);
	}

	private rankOf = (word: string): number | undefined => this.sampleRanks.get(word);

	// ------------------------------------------------------------------ 渲染

	private cardTitle(card: HTMLElement, icon: string, text: string): HTMLElement {
		const t = card.createDiv({ cls: "read-lens-vl__card-title" });
		setIcon(t.createSpan({ cls: "read-lens-vl__card-icon" }), icon);
		t.createSpan({ text });
		return t;
	}

	private renderList(): void {
		this.listEl.empty();
		this.rowEls.clear();
		const badgesByBand = examBadges();

		for (let i = 0; i < LEVEL_BANDS.length; i++) {
			const level = LEVEL_BANDS[i];
			const lo = i === 0 ? 0 : LEVEL_BANDS[i - 1];
			const cov = statusShares(SAMPLE_PASSAGE, this.rankOf, level).known;

			const row = this.listEl.createDiv({ cls: "read-lens-vl__row" });
			row.dataset.level = String(level);
			row.setAttribute("role", "option");
			row.tabIndex = 0;

			const top = row.createDiv({ cls: "read-lens-vl__row-top" });
			top.createSpan({ cls: "read-lens-vl__level", text: level === 0 ? "0" : level.toLocaleString("en-US") });
			const badges = top.createSpan({ cls: "read-lens-vl__badges" });
			if (level === nearestBand(this.current)) badges.createSpan({ cls: "read-lens-vl__badge read-lens-vl__badge--current", text: "当前" });
			for (const e of badgesByBand.get(level) ?? []) {
				badges.createSpan({
					cls: "read-lens-vl__badge",
					text: e.label,
					attr: { title: `${e.label}大纲词汇量约 ${e.words.toLocaleString("en-US")} 词` },
				});
			}
			const bar = top.createSpan({ cls: "read-lens-vl__bar", attr: { title: `样例段落覆盖率 ${Math.round(cov * 100)}%` } });
			bar.createSpan({ cls: "read-lens-vl__bar-fill" }).setCssProps({ "--read-lens-pct": `${cov * 100}%` });
			top.createSpan({ cls: "read-lens-vl__pct", text: `${Math.round(cov * 100)}%` });

			row.createDiv({ cls: "read-lens-vl__note", text: BAND_NOTES[level] ?? "" });
			if (level > 0) {
				const words = bandSamples(this.list, lo, level, 6);
				if (words.length > 0) {
					row.createDiv({ cls: "read-lens-vl__samples", text: words.join(" · ") });
				}
			}

			const pick = () => {
				this.selected = level;
				this.renderSelection();
			};
			row.addEventListener("click", pick);
			row.addEventListener("keydown", (ev) => {
				if (ev.key === "Enter" || ev.key === " ") {
					ev.preventDefault();
					pick();
				} else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
					ev.preventDefault();
					const next = LEVEL_BANDS[i + (ev.key === "ArrowDown" ? 1 : -1)];
					if (next !== undefined) {
						this.selected = next;
						this.renderSelection();
						this.rowEls.get(next)?.focus();
					}
				}
			});
			this.rowEls.set(level, row);
		}
		this.rowEls.get(this.selected)?.scrollIntoView({ block: "center" });
	}

	private renderSelection(): void {
		for (const [level, row] of this.rowEls) {
			row.toggleClass("is-active", level === this.selected);
			row.setAttribute("aria-selected", String(level === this.selected));
		}
		const changed = this.selected !== this.current;
		this.summaryEl.empty();
		setIcon(this.summaryEl.createSpan({ cls: "read-lens-vl__summary-icon" }), "target");
		this.summaryEl.createSpan({
			text: changed
				? `${this.current.toLocaleString("en-US")} → ${this.selected.toLocaleString("en-US")}`
				: `当前 ${this.current.toLocaleString("en-US")}`,
		});
		this.applyBtn.empty();
		setIcon(this.applyBtn.createSpan({ cls: "read-lens-btn__icon" }), "check");
		this.applyBtn.createSpan({ text: `使用 ${this.selected.toLocaleString("en-US")}` });

		this.renderExams();
		this.renderPreview();
	}

	private renderExams(): void {
		this.examsEl.empty();
		for (const e of EXAMS) {
			const ranks = this.examRanks.get(e.tag) ?? [];
			if (ranks.length === 0) continue;
			const pct = examCoverage(ranks, this.selected);
			const row = this.examsEl.createDiv({ cls: "read-lens-vl__exam" });
			row.setAttribute(
				"title",
				`${e.label}:大纲约 ${e.words.toLocaleString("en-US")} 词;ECDICT 词表 ${ranks.length} 词,` +
					`按词频估算当前档位认识约 ${Math.round(pct * ranks.length)} 个`
			);
			row.createSpan({ cls: "read-lens-vl__exam-label", text: e.label });
			const bar = row.createSpan({ cls: "read-lens-vl__bar" });
			const fill = bar.createSpan({ cls: "read-lens-vl__bar-fill" });
			fill.setCssProps({ "--read-lens-pct": `${pct * 100}%` });
			if (pct >= MILESTONE) fill.addClass("is-done");
			row.createSpan({ cls: "read-lens-vl__pct", text: `${Math.round(pct * 100)}%` });
		}
	}

	private renderPreview(): void {
		this.previewEl.empty();
		for (const seg of previewSegments(SAMPLE_PASSAGE, this.rankOf, this.selected)) {
			if (seg.status === undefined) {
				this.previewEl.appendChild(this.previewEl.ownerDocument.createTextNode(seg.text));
			} else {
				this.previewEl.createSpan({
					cls: `read-lens-vl__w read-lens-vl__w--${seg.status}`,
					text: seg.text,
				});
			}
		}

		const shares = statusShares(SAMPLE_PASSAGE, this.rankOf, this.selected);
		this.legendEl.empty();
		for (const st of ["known", "learning", "rare"] as WordStatus[]) {
			const item = this.legendEl.createSpan({ cls: "read-lens-vl__legend-item" });
			item.createSpan({ cls: `read-lens-vl__dot read-lens-vl__dot--${st}` });
			item.createSpan({ text: `${STATUS_LABEL[st]} ${Math.round(shares[st] * 100)}%` });
		}
	}

	private async apply(): Promise<void> {
		this.plugin.settings.vocabLevel = this.selected;
		await this.plugin.saveSettings();
		new Notice(`词汇水平已设为 ${this.selected}`);
		this.close();
		await this.plugin.refreshArticleHighlights();
		this.onApplied?.();
	}
}
