// 插件设置。只放用户真正需要调的项;实现细节固定成下面的常量。

import {
	App,
	ButtonComponent,
	Notice,
	PluginSettingTab,
	requestUrl,
	Setting,
	type SettingDefinitionGroup,
	type SettingDefinitionItem,
	type SettingDefinitionRender,
} from "obsidian";
import type ReadLensPlugin from "./main";
import { ALL_LABEL_IDS, LABEL_OPTIONS } from "./labels";
import { ARTICLE_FONTS, DEFAULT_ARTICLE_FONT, normalizeFontId } from "./article/fonts";

/** 整篇分析每块送多少词给 LLM(实测约 3~6 秒/块)。 */
export const ARTICLE_CHUNK_WORDS = 900;
/**
 * 词典里查不到词频名次的词(约 3%)的难度兜底:低于此难度不高亮、不列为重点词。
 * 3 = 四六级。
 */
export const FALLBACK_MIN_LEVEL = 3;

/** 已移除的设置项:加载时从 data.json 里清掉。 */
export const REMOVED_SETTING_KEYS = [
	"triggerMode",
	"hideLlmToolbar",
	"articleCardLayout",
	"articleCardAnchorOffset",
	"selectionSettleMs",
	"contextBefore",
	"contextAfter",
	"articleChunkWords",
	"articleWeakMinLevel",
	"minWordLevel",
	// MVP 时期的「选中一句 → 浮卡 / 侧边栏」已整体移除
	"selectionIcon",
	"useContext",
	"maxVocab",
	"sectionOrder",
	// 行内释义功能已移除
	"inlineMeaning",
];

export interface ReadLensSettings {
	// --- LLM(OpenAI 兼容)。默认端点留空,由用户自行填写。--- //
	llmBaseUrl: string;
	llmApiKey: string;
	llmModel: string;
	llmTemperature: number;
	/** 推理强度:空=不传;none=关闭思维链(快);high/xhigh=更强。 */
	llmReasoningEffort: string;
	/** 同时发几个 AI 请求(分析、翻译、摘要共用);1 = 一次一个。 */
	llmConcurrency: number;

	// --- Canvas 生词本 ---
	/** vault 根目录下的 canvas 文件名。 */
	canvasPath: string;
	/** 生词本视图的展示方式:list=列表(表格),cards=卡片。 */
	vocabViewMode: "list" | "cards";

	// --- Anki 同步(仅桌面端) ---
	/** AnkiConnect 地址 */
	ankiUrl: string;
	/** AnkiConnect 的 API Key(没配就留空) */
	ankiApiKey: string;
	/** 同步到哪个牌组(不存在会自动创建) */
	ankiDeck: string;
	/** 同步范围:learning=只推「学习中」(默认);all=包含已掌握 */
	ankiScope: "learning" | "all";

	// --- 整篇文章分析 ---
	/** 单篇文章词数上限,超过则拒绝分析(避免超长耗时/成本)。 */
	articleMaxWords: number;
	/** 整篇分析并发块数 */
	articleConcurrency: number;
	/** 是否开启本地词典弱高亮(淡色) */
	articleWeakHighlight: boolean;
	/**
	 * 右栏是否展示单词卡片。
	 * 关闭(默认):单词只在正文里高亮,点击才弹出释义卡 —— 右栏只放难点句和词组,更清爽。
	 * 开启:每个重点词在右栏出一张卡片并连线(单词多时右栏会比较挤)。
	 */
	articleWordCards: boolean;
	/**
	 * 悬停正文里高亮的单词时自动弹出释义卡片(短暂停留后展开)。
	 * 只对「单词不出右栏卡片」时生效;移开鼠标自动收起,点击可固定住。
	 */
	wordCardHover: boolean;
	/** 每段正文后面显示翻译按钮,点开可展开该段译文。 */
	paragraphTranslation: boolean;
	/**
	 * 词汇水平:「我认识最常用的 N 个词」。
	 * 弱高亮与精读重点词都按它过滤(名次 ≤ N 的词视为已知,不再高亮)。
	 */
	vocabLevel: number;
	/** 首次启动时自动下载离线词典 */
	autoDownloadDict: boolean;
	/** 高亮主题(难点句与重点词共用):fill=整段/整词高亮;underline=实线下划线;dashed=虚线下划线 */
	vocabHighlightStyle: "fill" | "underline" | "dashed";
	/**
	 * 文章正文字体(原文与译文,含标题):预设 id,见 `article/fonts.ts` 的 ARTICLE_FONTS;
	 * 默认 `theme`(跟随主题)。只作用于文章正文,讲解卡片 / 摘要 / 工具条保持界面字体。
	 */
	articleFont: string;

	// --- 发音 ---
	/** 单词卡片上的发音:off=不显示喇叭;online=真人录音(点击时联网,抓到后本地缓存);system=只用系统语音。 */
	pronunciation: "off" | "online" | "system";
	/** 发音口音。 */
	accent: "us" | "uk";

	/**
	 * 单词卡片上显示哪些词汇标签(可多选,存 LABEL_OPTIONS 里的 id):
	 * cet4 / cet6 / ielts / toefl / gre 五个考试标签。
	 */
	shownLabels: string[];
}

export const DEFAULT_SETTINGS: ReadLensSettings = {
	llmBaseUrl: "http://127.0.0.1:3425/v1",
	llmApiKey: "",
	llmModel: "auto/deepseek-v4.1-flash",
	llmTemperature: 0.3,
	llmReasoningEffort: "none",
	llmConcurrency: 3,

	canvasPath: "Vocabulary.canvas",
	vocabViewMode: "cards",
	ankiUrl: "http://127.0.0.1:8765",
	ankiApiKey: "",
	ankiDeck: "ReadLens",
	ankiScope: "learning",

	articleMaxWords: 20000,
	articleConcurrency: 2,
	articleWeakHighlight: true,
	articleWordCards: false,
	wordCardHover: false,
	paragraphTranslation: true,
	vocabLevel: 4000,
	autoDownloadDict: true,
	vocabHighlightStyle: "fill",
	articleFont: DEFAULT_ARTICLE_FONT,

	pronunciation: "online",
	accent: "us",

	shownLabels: ALL_LABEL_IDS.slice(),
};

/** 设置页的一行:分组标题,或一个设置项(build 往 Obsidian 建好的 Setting 里加控件)。 */
type SettingRow =
	| { heading: string }
	| { name: string; desc: string; build: (s: Setting) => void; cls?: string };

export class ReadLensSettingTab extends PluginSettingTab {
	plugin: ReadLensPlugin;

	/** 「显示的词汇标签」下拉浮层(同一时间只有一个)与它的监听清理函数。 */
	private labelsPop: HTMLElement | null = null;
	private labelsPopCleanup: (() => void) | null = null;
	private labelsBtn: ButtonComponent | null = null;

	constructor(app: App, plugin: ReadLensPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	/** 设置页关掉 / 切走时收起下拉浮层,别留在屏幕上。 */
	hide(): void {
		this.closeLabelsPop();
	}

	/**
	 * 设置页由一份「行定义」驱动,交给 getSettingDefinitions() 声明式渲染,设置项能被全局设置搜索搜到。
	 * 每行的 build 接收 Obsidian 建好的 Setting,只负责往里加控件。
	 */
	private rows(): SettingRow[] {
		const st = this.plugin.settings;
		const save = () => this.plugin.saveSettings();
		const rows: SettingRow[] = [];
		const heading = (name: string) => rows.push({ heading: name });
		const row = (name: string, desc: string, build: (s: Setting) => void, cls?: string) =>
			rows.push({ name, desc, build, cls });

		// ------------------------------------------------ 词汇与高亮
		heading("词汇与高亮");
		row(
			"词汇水平",
			`当前:英语 ${st.vocabLevel ?? 4000}。` +
				"「我认识最常用的 N 个词」:名次 ≤ N 的词视为已知,不再高亮、不列为重点词。",
			(s) =>
				s.addButton((b) =>
					b.setButtonText("调整").onClick(() => {
						this.plugin.openVocabLevelModal(() => this.rerender());
					})
				)
		);

		row("精读弱高亮", "整篇精读时,用本地词典把超出词汇水平的词标出来(不调 LLM、不建卡片)。", (s) =>
			s.addToggle((t) =>
				t.setValue(st.articleWeakHighlight).onChange(async (v) => {
					st.articleWeakHighlight = v;
					await save();
				})
			)
		);

		row(
			"右侧展示单词卡片",
			"关闭(默认):重点词只在正文里高亮,点击才弹出释义卡,右栏只放难点句和词组。开启:每个重点词在右栏出一张卡片并连线(单词多时右栏会比较挤)。",
			(s) =>
				s.addToggle((t) =>
					t.setValue(!!st.articleWordCards).onChange(async (v) => {
						st.articleWordCards = v;
						await save();
						await this.plugin.refreshArticleWordCards();
					})
				)
		);

		row(
			"悬停展开单词卡片",
			"开启后,鼠标停留在正文高亮的单词上会自动弹出释义卡(短暂停留);移开鼠标收起,点击可固定住。仅在「右侧展示单词卡片」关闭时生效。",
			(s) =>
				s.addToggle((t) =>
					t.setValue(!!st.wordCardHover).onChange(async (v) => {
						st.wordCardHover = v;
						await save();
					})
				)
		);

		row(
			"段落翻译按钮",
			"精读模式下,每段正文后面显示一个翻译按钮,点开展开该段中文译文(调用 LLM,结果缓存在侧车,不重复扣 token)。" +
				"阅读模式(原文 | 译文并排)不显示这个按钮,译文常驻在右栏。",
			(s) =>
				s.addToggle((t) =>
					t.setValue(st.paragraphTranslation !== false).onChange(async (v) => {
						st.paragraphTranslation = v;
						await save();
						await this.plugin.refreshArticleParagraphTranslation();
					})
				)
		);

		row("高亮样式", "难点句与重点词在正文里的高亮方式。", (s) =>
			s.addDropdown((d) => {
				d.addOption("fill", "背景高亮");
				d.addOption("underline", "下划线");
				d.addOption("dashed", "虚线");
				d.setValue(st.vocabHighlightStyle ?? "fill").onChange(async (v) => {
					st.vocabHighlightStyle = v === "underline" || v === "dashed" ? v : "fill";
					await save();
					// 之前只存设置、没通知已打开的视图(要重开文章才生效);现在与快速设置走同一条路
					await this.plugin.refreshArticleHighlightStyle();
				});
			})
		);

		row(
			"显示的词汇标签",
			"单词卡片上显示哪些标签(可多选);全部关闭则不显示标签。",
			(s) => this.buildLabelsMultiSelect(s)
		);

		// ------------------------------------------------ 阅读
		heading("阅读");
		row(
			"文章字体",
			"精读 / 阅读视图里文章正文(原文与译文,含标题)的字体;讲解卡片、摘要与工具条保持界面字体。" +
				"「跟随主题」用 Obsidian 主题设置的字体(默认);其余都是系统自带字体(不打包字体文件),没装的会自动回退到系统默认。",
			(s) =>
				s.addDropdown((d) => {
					for (const f of ARTICLE_FONTS) d.addOption(f.id, f.label);
					d.setValue(normalizeFontId(st.articleFont)).onChange(async (v) => {
						st.articleFont = normalizeFontId(v);
						await save();
						await this.plugin.refreshArticleFont();
					});
				})
		);

		// ------------------------------------------------ 发音
		heading("发音");
		row(
			"单词卡片发音",
			"在单词卡片上显示喇叭按钮。真人发音只在你点击时联网获取(有道公开接口),抓到后缓存在插件目录,之后离线可用;获取失败自动退回系统语音。",
			(s) =>
				s.addDropdown((d) => {
					d.addOption("online", "真人发音(点击时联网,自动缓存)");
					d.addOption("system", "仅系统语音(完全离线)");
					d.addOption("off", "关闭(不显示喇叭)");
					d.setValue(st.pronunciation).onChange(async (v) => {
						st.pronunciation = v === "system" || v === "off" ? v : "online";
						await save();
					});
				})
		);
		row("口音", "美式或英式发音。", (s) =>
			s.addDropdown((d) => {
				d.addOption("us", "美式 (US)");
				d.addOption("uk", "英式 (UK)");
				d.setValue(st.accent).onChange(async (v) => {
					st.accent = v === "uk" ? "uk" : "us";
					await save();
				});
			})
		);
		row("清除发音缓存", "删除已缓存的音频文件(之后点喇叭会重新获取)。", (s) =>
			s.addButton((b) =>
				b.setButtonText("清除").onClick(async () => {
					const ok = await this.plugin.clearPronunciationCache();
					new Notice(ok ? "发音缓存已清除" : "清除失败");
				})
			)
		);

		// ------------------------------------------------ 生词本
		heading("生词本");
		const path = this.plugin.vocabCanvasPath();
		const exists = !!this.plugin.app.vault.getAbstractFileByPath(path);
		row(
			"生词本",
			`当前:${path}${exists ? "" : "(还不存在,加入第一个词时自动创建)"}。` +
				"已掌握的词也存在这里,用状态区分。",
			(s) => this.buildVocabCanvasRow(s, path)
		);
		row("关联其他 Canvas", "改用 vault 里已有的另一个 Canvas 作为生词本(原文件不动)。", (s) =>
			this.buildLinkCanvasRow(s, path)
		);

		// ------------------------------------------------ Anki
		heading("Anki");
		row(
			"AnkiConnect 地址",
			"在 Anki 桌面端安装 AnkiConnect 插件并保持 Anki 运行,才能同步。仅桌面端可用。",
			(s) =>
				s.addText((t) => {
					t.setPlaceholder(DEFAULT_SETTINGS.ankiUrl)
						.setValue(st.ankiUrl)
						.onChange(async (v) => {
							st.ankiUrl = v.trim() || DEFAULT_SETTINGS.ankiUrl;
							await save();
						});
				})
		);
		row("API Key", "AnkiConnect 的配置里设了 apiKey 时填写,否则留空。", (s) =>
			s.addText((t) => {
				t.setPlaceholder("(可选)").setValue(st.ankiApiKey).onChange(async (v) => {
					st.ankiApiKey = v.trim();
					await save();
				});
			})
		);
		row("牌组", "同步到 Anki 的哪个牌组,不存在会自动创建。", (s) =>
			s.addText((t) => {
				t.setPlaceholder(DEFAULT_SETTINGS.ankiDeck).setValue(st.ankiDeck).onChange(async (v) => {
					st.ankiDeck = v.trim() || DEFAULT_SETTINGS.ankiDeck;
					await save();
				});
			})
		);
		row("同步范围", "默认只推送「学习中」的词;选「全部」则包含已掌握。", (s) =>
			s.addDropdown((d) => {
				d.addOption("learning", "仅学习中");
				d.addOption("all", "全部(含已掌握)");
				d.setValue(st.ankiScope).onChange(async (v) => {
					st.ankiScope = v === "all" ? "all" : "learning";
					await save();
				});
			})
		);
		row(
			"同步",
			"只推送内容(单词、释义、原句、来源链接),不改动 Anki 里的复习进度;在 Obsidian 里删词不会删 Anki 笔记。",
			(s) => {
				s.addButton((b) =>
					b.setButtonText("测试连接").onClick(() => {
						void this.plugin
							.testAnki()
							.then((v) => new Notice(`ReadLens:Anki 连接正常(AnkiConnect v${v})`))
							.catch((e: unknown) => new Notice(`ReadLens:${(e as Error).message || e}`));
					})
				);
				s.addButton((b) =>
					b
						.setButtonText("立即同步")
						.setCta()
						.onClick(() => {
							void this.plugin
								.syncVocabToAnki()
								.catch((e: unknown) => new Notice(`ReadLens:${(e as Error).message || e}`));
						})
				);
			}
		);

		// ------------------------------------------------ LLM
		heading("LLM(OpenAI 兼容)");
		row(
			"Base URL",
			"默认指向本机 DSH 网关(无需 key,需 DSH 在运行)。也可填 DeepSeek 官方 https://api.deepseek.com/v1 或本地 Ollama。留空则不启用 LLM。",
			(s) =>
				s.addText((t) => {
					t.setPlaceholder("http://127.0.0.1:3425/v1")
						.setValue(st.llmBaseUrl)
						.onChange(async (v) => {
							st.llmBaseUrl = v.trim();
							await save();
						});
					// 改完地址(失焦)再刷新模型列表,避免每敲一个字就请求一次
					t.inputEl.addEventListener("blur", () => this.refreshModels?.());
				})
		);

		row("API Key", "本机网关与本地 Ollama 可留空。", (s) =>
			s.addText((t) => {
				t.setValue(st.llmApiKey).onChange(async (v) => {
					st.llmApiKey = v.trim();
					await save();
				});
				t.inputEl.type = "password";
				t.inputEl.addEventListener("blur", () => {
					this.modelCache = null;
					this.refreshModels?.();
				});
			})
		);

		row("模型", "从当前 Base URL 获取可用模型。", (s) => this.buildModelRow(s));

		row(
			"推理强度",
			"reasoning_effort。none 关闭思维链,响应最快;越高越准也越慢。部分服务不支持时选「不传」。",
			(s) =>
				s.addDropdown((d) => {
					const opts: [string, string][] = [
						["", "不传"],
						["none", "none(最快)"],
						["low", "low"],
						["medium", "medium"],
						["high", "high"],
						["xhigh", "xhigh"],
					];
					const cur = st.llmReasoningEffort ?? "";
					// 旧版是手填文本,保留不在列表里的值
					if (!opts.some(([v]) => v === cur)) opts.push([cur, cur]);
					for (const [v, label] of opts) d.addOption(v, label);
					d.setValue(cur).onChange(async (v) => {
						st.llmReasoningEffort = v;
						await save();
					});
				})
		);

		row(
			"请求并发数",
			"同时发几个 AI 请求(分析、翻译、摘要共用)。1 = 一次一个(最稳);实测本机网关 3~4 路不减速,翻译快 2~3 倍。",
			(s) =>
				s.addDropdown((d) => {
					for (const n of [1, 2, 3, 4, 5, 6]) d.addOption(String(n), String(n));
					d.setValue(String(st.llmConcurrency ?? 3)).onChange(async (v) => {
						st.llmConcurrency = parseInt(v, 10) || 3;
						await save();
					});
				})
		);

		row("测试连接", "用当前配置发一个最小请求(8 秒超时)。", (s) =>
			s.addButton((btn) =>
				btn.setButtonText("测试").onClick(async () => {
					btn.setDisabled(true);
					btn.setButtonText("测试中…");
					const msg = await this.testConnection();
					s.setDesc(msg);
					btn.setDisabled(false);
					btn.setButtonText("测试");
				})
			)
		);

		// ------------------------------------------------ 离线词典
		heading("离线词典");
		row("首次启动自动下载", "词典约 17MB(解压后 56MB),下载后重点词才有音标与释义。", (s) =>
			s
				.addToggle((t) =>
					t.setValue(st.autoDownloadDict).onChange(async (v) => {
						st.autoDownloadDict = v;
						await save();
					})
				)
				.addButton((b) =>
					b.setButtonText("重新下载").onClick(async () => {
						b.setDisabled(true);
						b.setButtonText("下载中…");
						await this.plugin.downloadDictionary(true);
						b.setDisabled(false);
						b.setButtonText("重新下载");
					})
				)
		);

		// ------------------------------------------------ 高级
		heading("高级");
		row("整篇分析词数上限", "超过此词数的文章不分析,避免超长耗时与成本。", (s) =>
			s.addText((t) =>
				t
					.setPlaceholder("20000")
					.setValue(String(st.articleMaxWords ?? 20000))
					.onChange(async (v) => {
						const n = parseInt(v, 10);
						if (!isNaN(n) && n >= 100) {
							st.articleMaxWords = n;
							await save();
						}
					})
			)
		);

		row("整篇分析并发数", "同时分析几块(不会超过「请求并发数」)。网关是共享资源,建议 2~3。", (s) =>
			s.addDropdown((d) => {
				for (const n of [1, 2, 3, 4]) d.addOption(String(n), String(n));
				d.setValue(String(st.articleConcurrency ?? 2)).onChange(async (v) => {
					st.articleConcurrency = parseInt(v, 10) || 2;
					await save();
				});
			})
		);

		return rows;
	}

	/** Obsidian 1.13+:声明式设置(可被设置搜索搜到)。按标题分组,每行用 render 复用同一份 build。 */
	getSettingDefinitions(): SettingDefinitionItem[] {
		const out: SettingDefinitionItem[] = [];
		let group: SettingDefinitionGroup | null = null;
		for (const r of this.rows()) {
			if ("heading" in r) {
				group = { type: "group", heading: r.heading, items: [] };
				out.push(group);
				continue;
			}
			const item: SettingDefinitionRender = {
				name: r.name,
				desc: r.desc || undefined,
				render: (setting) => {
					if (r.cls) setting.setClass(r.cls);
					r.build(setting);
				},
			};
			if (group) group.items?.push(item);
			else out.push(item);
		}
		return out;
	}

	/** 数据变了(重命名生词本、调了词汇水平)后重画设置页。 */
	private rerender(): void {
		this.closeLabelsPop();
		this.update();
	}

	// ------------------------------------------------------------------ 下拉多选(显示的词汇标签)

	/** 收起的按钮上显示的摘要:全部 / 不显示 / 前三个 + 等 N 项。 */
	private labelsSummary(): string {
		const shown = this.plugin.settings.shownLabels;
		if (shown.length === ALL_LABEL_IDS.length) return "全部";
		if (shown.length === 0) return "不显示";
		const shorts = LABEL_OPTIONS.filter((o) => shown.includes(o.id)).map((o) => o.short);
		return shorts.length > 3 ? `${shorts.slice(0, 3).join("、")} 等 ${shorts.length} 项` : shorts.join("、");
	}

	/**
	 * 「显示的词汇标签」控件:一个按钮 + 点开后的复选框浮层(多选,点外面 / Esc / 滚动收起)。
	 * 六个开关各占一行太占地方,收成一行。
	 */
	private buildLabelsMultiSelect(setting: Setting): void {
		setting.addButton((b) => {
			b.setButtonText(this.labelsSummary()).setClass("read-lens-ms").setTooltip("选择要显示的标签");
			b.buttonEl.setAttribute("aria-haspopup", "true");
			b.buttonEl.setAttribute("aria-expanded", "false");
			b.onClick(() => this.toggleLabelsPop(b));
		});
	}

	private toggleLabelsPop(btn: ButtonComponent): void {
		if (this.labelsPop) {
			this.closeLabelsPop();
			return;
		}
		const st = this.plugin.settings;
		const el = btn.buttonEl;
		const doc = el.doc;
		const win = el.win;
		const pop = doc.body.createDiv({ cls: "read-lens-ms__pop" });
		this.labelsPop = pop;
		this.labelsBtn = btn;

		for (const opt of LABEL_OPTIONS) {
			const item = pop.createEl("label", { cls: "read-lens-ms__item" });
			const box = item.createEl("input", { attr: { type: "checkbox" } });
			box.checked = st.shownLabels.includes(opt.id);
			item.createSpan({ text: opt.label });
			box.addEventListener("change", () => {
				const set = new Set(st.shownLabels);
				if (box.checked) set.add(opt.id);
				else set.delete(opt.id);
				// 按固定顺序存,data.json 里 diff 稳定
				st.shownLabels = ALL_LABEL_IDS.filter((id) => set.has(id));
				btn.setButtonText(this.labelsSummary());
				void this.plugin.saveSettings();
			});
		}

		// 定位:按钮下方、右对齐,不出视口(setCssProps 只给计算值;固定样式都在 class 里)
		const r = el.getBoundingClientRect();
		const w = pop.offsetWidth;
		const h = pop.offsetHeight;
		const left = Math.max(8, Math.min(r.right - w, win.innerWidth - w - 8));
		const top = Math.min(r.bottom + 4, Math.max(8, win.innerHeight - h - 8));
		pop.setCssProps({ left: `${left}px`, top: `${top}px` });

		const onOutside = (ev: MouseEvent): void => {
			const t = ev.target as Node;
			// 点按钮自己交给 onClick(再点一次收起);点浮层里面不动
			if (pop.contains(t) || el.contains(t)) return;
			this.closeLabelsPop();
		};
		const onKey = (ev: KeyboardEvent): void => {
			if (ev.key === "Escape") this.closeLabelsPop();
		};
		const onScroll = (): void => this.closeLabelsPop();
		doc.addEventListener("mousedown", onOutside, true);
		doc.addEventListener("keydown", onKey, true);
		doc.addEventListener("scroll", onScroll, true);
		this.labelsPopCleanup = () => {
			doc.removeEventListener("mousedown", onOutside, true);
			doc.removeEventListener("keydown", onKey, true);
			doc.removeEventListener("scroll", onScroll, true);
		};
		el.setAttribute("aria-expanded", "true");
	}

	private closeLabelsPop(): void {
		this.labelsPopCleanup?.();
		this.labelsPopCleanup = null;
		this.labelsPop?.remove();
		this.labelsPop = null;
		this.labelsBtn?.buttonEl.setAttribute("aria-expanded", "false");
		this.labelsBtn = null;
	}

	/** 生词本这一行:重命名输入框 + 按钮 + 在 Canvas 里打开。 */
	private buildVocabCanvasRow(setting: Setting, path: string): void {
		const plugin = this.plugin;
		// 重命名:输入新名字,回车或点按钮生效
		let nameInput: HTMLInputElement | null = null;
		setting.addText((t) => {
			nameInput = t.inputEl;
			t.setPlaceholder("Vocabulary").setValue(path.replace(/^.*\//, "").replace(/\.canvas$/i, ""));
			t.inputEl.addEventListener("keydown", (ev) => {
				if (ev.key === "Enter") {
					ev.preventDefault();
					void doRename();
				}
			});
		});
		const doRename = async () => {
			const v = nameInput?.value.trim() ?? "";
			if (!v) return;
			try {
				const np = await plugin.renameVocabCanvas(v);
				new Notice(`生词本已重命名为 ${np}`);
			} catch (e) {
				new Notice(`ReadLens:重命名失败:${(e as Error).message || e}`);
			}
			this.rerender();
		};
		setting.addButton((b) => b.setButtonText("重命名").onClick(() => void doRename()));
		setting.addExtraButton((b) =>
			b
				.setIcon("external-link")
				.setTooltip("在 Canvas 里打开")
				.onClick(() => void plugin.openVocabCanvas())
		);
	}

	/** 关联到 vault 里另一个已有的 Canvas。 */
	private buildLinkCanvasRow(setting: Setting, path: string): void {
		const plugin = this.plugin;
		setting.addDropdown((d) => {
			d.selectEl.addClass("read-lens-canvas-select");
			d.addOption("", "选择 Canvas…");
			for (const f of plugin.listCanvasFiles()) if (f.path !== path) d.addOption(f.path, f.path);
			d.setValue("");
			d.onChange(async (v) => {
				if (!v) return;
				await plugin.linkVocabCanvas(v);
				new Notice(`已关联生词本:${v}`);
				this.rerender();
			});
		});
	}

	/** 模型列表缓存:key = Base URL(换了地址才重新拉)。 */
	private modelCache: { base: string; models: string[] } | null = null;
	/** 重新填充模型下拉(Base URL / API Key 改动后调用)。 */
	private refreshModels: (() => void) | null = null;

	/**
	 * 模型:只从当前 Base URL 的 `GET /models`(OpenAI 兼容)列表里选,不提供手填。
	 * 当前模型不在列表里(已下线)时显示「请选择模型」占位,不擅自改设置;
	 * 拉不到列表时下拉框置灰并在说明里给出原因,可点刷新重试。
	 */
	private buildModelRow(setting: Setting): void {
		const st = this.plugin.settings;
		const descEl = setting.descEl;
		let dropdownEl: HTMLSelectElement | null = null;

		setting.addDropdown((d) => {
			dropdownEl = d.selectEl;
			d.selectEl.addClass("read-lens-model-select");
			d.onChange(async (v) => {
				if (!v) return; // 占位项
				st.llmModel = v;
				await this.plugin.saveSettings();
				dropdownEl?.querySelector("option[data-placeholder]")?.remove();
				setDesc(`共 ${dropdownEl?.options.length ?? 0} 个可用模型。`, false);
			});
		});
		setting.addExtraButton((b) =>
			b
				.setIcon("refresh-cw")
				.setTooltip("重新获取模型列表")
				.onClick(() => {
					this.modelCache = null;
					void fill();
				})
		);

		const setDesc = (text: string, warn: boolean) => {
			descEl.setText(text);
			descEl.toggleClass("mod-warning", warn);
		};
		const placeholder = (sel: HTMLSelectElement, text: string) => {
			const o = sel.createEl("option", { text, attr: { value: "", "data-placeholder": "" } });
			o.disabled = true;
			return o;
		};

		const fill = async () => {
			const sel = dropdownEl;
			if (!sel) return;
			sel.empty();
			placeholder(sel, "正在获取模型列表…");
			sel.value = "";
			sel.disabled = true;
			setDesc("从当前 Base URL 获取可用模型。", false);

			const r = await this.fetchModels();
			sel.empty();
			const cur = st.llmModel;
			const models = r.models;
			if (models.length === 0) {
				placeholder(sel, "无法获取模型列表");
				sel.value = "";
				setDesc(`获取模型列表失败(${r.error ?? "无结果"}),请检查 Base URL / API Key 后点刷新。`, true);
				return;
			}
			sel.disabled = false;
			const missing = !models.includes(cur);
			if (missing) placeholder(sel, "请选择模型");
			for (const m of models) sel.createEl("option", { text: m, attr: { value: m } });
			sel.value = missing ? "" : cur;
			setDesc(
				missing
					? cur
						? `⚠ 当前模型 ${cur} 不在网关的 ${models.length} 个模型里,可能已下线,请重新选择。`
						: `请从 ${models.length} 个可用模型中选择一个。`
					: `共 ${models.length} 个可用模型。`,
				missing
			);
		};

		this.refreshModels = () => void fill();
		void fill();
	}

	/** 拉取 `GET {base}/models`,返回模型 id 列表(按服务端顺序)。 */
	private async fetchModels(): Promise<{ models: string[]; error?: string }> {
		const st = this.plugin.settings;
		const base = st.llmBaseUrl.replace(/\/+$/, "");
		if (!base) return { models: [], error: "未填写 Base URL" };
		if (this.modelCache?.base === base) return { models: this.modelCache.models };
		const headers: Record<string, string> = {};
		if (st.llmApiKey.trim()) headers["Authorization"] = `Bearer ${st.llmApiKey.trim()}`;
		try {
			const r = await Promise.race([
				requestUrl({ url: `${base}/models`, method: "GET", headers, throw: false }),
				new Promise<never>((_, rej) => window.setTimeout(() => rej(new Error("超时 8s")), 8000)),
			]);
			if (r.status < 200 || r.status >= 300) return { models: [], error: `HTTP ${r.status}` };
			const data = (r.json as { data?: { id?: unknown }[] } | null)?.data;
			const models = Array.isArray(data)
				? Array.from(new Set(data.map((m) => m?.id).filter((id): id is string => typeof id === "string" && !!id)))
				: [];
			if (models.length > 0) this.modelCache = { base, models };
			return { models };
		} catch (e) {
			return { models: [], error: (e as Error).message || String(e) };
		}
	}

	/** 测试 LLM 连接,返回一行结果文字。 */
	private async testConnection(): Promise<string> {
		const st = this.plugin.settings;
		const base = st.llmBaseUrl.replace(/\/+$/, "");
		if (!base) return "❌ 未填写 Base URL";
		const headers: Record<string, string> = { "Content-Type": "application/json" };
		if (st.llmApiKey.trim()) headers["Authorization"] = `Bearer ${st.llmApiKey.trim()}`;
		const t0 = Date.now();
		try {
			const r = await Promise.race([
				requestUrl({
					url: `${base}/chat/completions`,
					method: "POST",
					headers,
					body: JSON.stringify({
						model: st.llmModel,
						messages: [{ role: "user", content: "说OK" }],
						max_tokens: 5,
					}),
					throw: false,
				}),
				new Promise<never>((_, rej) => window.setTimeout(() => rej(new Error("超时 8s")), 8000)),
			]);
			const ms = Date.now() - t0;
			if (r.status >= 200 && r.status < 300) return `✅ 连接正常 · ${ms} ms`;
			const detail = (r.text || "").slice(0, 200);
			return `❌ HTTP ${r.status} · ${ms} ms${detail ? `:${detail}` : ""}`;
		} catch (e) {
			return `❌ ${(e as Error).message || String(e)}`;
		}
	}
}
