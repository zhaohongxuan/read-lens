// 「词汇水平」面板:选一个档位 = 「我认识最常用的 N 个词」。
// 布局参考 Language Reactor:左栏档位列表(档位 / 该档样例词 / 覆盖率),右栏预览(三色着色 + 图例),
// 底部「使用 N」。纯逻辑在 vocab/level.ts,这里只做 DOM 与 Obsidian API。

import { Modal, Notice } from "obsidian";
import type ReadLensPlugin from "../main";
import {
	LEVEL_BANDS,
	bandSamples,
	buildRankMap,
	nearestBand,
	previewSegments,
	statusShares,
	type RankedWord,
	type WordStatus,
} from "./level";
import { SAMPLE_PASSAGE } from "./sample-text";

const STATUS_LABEL: Record<WordStatus, string> = {
	known: "已掌握",
	learning: "学习中",
	rare: "罕见",
};

export class VocabLevelModal extends Modal {
	private plugin: ReadLensPlugin;
	private onApplied?: () => void;

	private listEl!: HTMLElement;
	private previewEl!: HTMLElement;
	private legendEl!: HTMLElement;
	private applyBtn!: HTMLButtonElement;
	private currentEl!: HTMLElement;

	private list: RankedWord[] = [];
	private rankMap = new Map<string, number>();
	/** 样例段落里出现的词 -> 名次(查不到为 undefined) */
	private sampleRanks = new Map<string, number | undefined>();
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
		head.createSpan({ cls: "read-lens-vl__title", text: "词汇水平" });
		head.createSpan({ cls: "read-lens-vl__lang", text: "英语" });

		const body = contentEl.createDiv({ cls: "read-lens-vl__body" });
		this.listEl = body.createDiv({ cls: "read-lens-vl__list" });
		const right = body.createDiv({ cls: "read-lens-vl__right" });
		right.createDiv({ cls: "read-lens-vl__preview-title", text: "预览" });
		this.previewEl = right.createDiv({ cls: "read-lens-vl__preview" });
		this.legendEl = right.createDiv({ cls: "read-lens-vl__legend" });

		const foot = contentEl.createDiv({ cls: "read-lens-vl__foot" });
		this.currentEl = foot.createSpan({ cls: "read-lens-vl__current" });
		foot.createDiv({ cls: "read-lens-vl__spacer" });
		this.applyBtn = foot.createEl("button", {
			cls: "read-lens-btn read-lens-btn--accent",
			text: "使用",
		});
		this.applyBtn.addEventListener("click", () => {
			void this.apply();
		});

		this.selected = nearestBand(this.plugin.settings.vocabLevel ?? 4000);
		this.previewEl.setText("正在读取词频表…");
		this.applyBtn.disabled = true;

		try {
			this.list = await this.plugin.loadFreqList();
			this.rankMap = buildRankMap(this.list);
			await this.resolveSample();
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
	 * 而原形 be=2),直接用会把 is / was 判成「罕见」(踩过)。
	 */
	private async resolveSample(): Promise<void> {
		const words = new Set<string>();
		for (const m of SAMPLE_PASSAGE.match(/[A-Za-z][A-Za-z'-]*/g) ?? []) {
			words.add(m.toLowerCase());
		}
		await Promise.all(
			Array.from(words).map(async (w) => {
				const e = await this.plugin.lookupWord(w);
				const fromDict = e?.freq && e.freq > 0 ? e.freq : undefined;
				this.sampleRanks.set(w, fromDict ?? this.rankMap.get(w));
			})
		);
	}

	private rankOf = (word: string): number | undefined => this.sampleRanks.get(word);

	// ------------------------------------------------------------------ 渲染

	private renderList(): void {
		this.listEl.empty();
		this.rowEls.clear();

		const head = this.listEl.createDiv({ cls: "read-lens-vl__row read-lens-vl__row--head" });
		head.createSpan({ cls: "read-lens-vl__col-level", text: "词语" });
		head.createSpan({ cls: "read-lens-vl__col-words", text: "此等级的词汇" });
		head.createSpan({ cls: "read-lens-vl__col-cov", text: "覆盖率" });

		for (let i = 0; i < LEVEL_BANDS.length; i++) {
			const level = LEVEL_BANDS[i];
			const lo = i === 0 ? 0 : LEVEL_BANDS[i - 1];
			const row = this.listEl.createDiv({ cls: "read-lens-vl__row" });
			row.dataset.level = String(level);
			row.createSpan({ cls: "read-lens-vl__col-level", text: String(level) });
			const words = level === 0 ? ["还没有"] : bandSamples(this.list, lo, level, 6);
			row.createSpan({
				cls: "read-lens-vl__col-words",
				text: words.join("  ") || "—",
			});
			row.createSpan({
				cls: "read-lens-vl__col-cov",
				text: `${Math.round(statusShares(SAMPLE_PASSAGE, this.rankOf, level).known * 100)}%`,
			});
			row.addEventListener("click", () => {
				this.selected = level;
				this.renderSelection();
			});
			this.rowEls.set(level, row);
		}
	}

	private renderSelection(): void {
		for (const [level, row] of this.rowEls) {
			row.toggleClass("is-active", level === this.selected);
		}
		this.currentEl.setText(`你会的语言:英语 ${this.selected}`);
		this.applyBtn.setText(`使用 ${this.selected}`);

		// 预览:三色着色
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

		// 图例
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
