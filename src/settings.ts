// 插件设置。只放用户真正需要调的项;实现细节固定成下面的常量。

import { App, Notice, PluginSettingTab, requestUrl, Setting } from "obsidian";
import type ReadLensPlugin from "./main";

/** 选区去抖:拖选停顿多久后才响应(ms)。 */
export const SELECTION_SETTLE_MS = 350;
/** 送给 LLM 做语境解读的上文 / 下文句子数(仅「结合上下文分析」开启时使用)。 */
export const CONTEXT_SENTENCES_BEFORE = 2;
export const CONTEXT_SENTENCES_AFTER = 1;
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
];

export interface ReadLensSettings {
	/** 选中文字后是否浮出小「分析」按钮。 */
	selectionIcon: boolean;

	// --- LLM(OpenAI 兼容)。默认端点留空,由用户自行填写。--- //
	llmBaseUrl: string;
	llmApiKey: string;
	llmModel: string;
	llmTemperature: number;
	/** 推理强度:空=不传;none=关闭思维链(快);high/xhigh=更强。 */
	llmReasoningEffort: string;

	// --- Canvas 生词本 ---
	/** vault 根目录下的 canvas 文件名。 */
	canvasPath: string;

	// --- 整篇文章分析 ---
	/** 单篇文章词数上限,超过则拒绝分析(避免超长耗时/成本)。 */
	articleMaxWords: number;
	/** 整篇分析并发块数 */
	articleConcurrency: number;
	/** 是否开启本地词典弱高亮(淡色) */
	articleWeakHighlight: boolean;
	/**
	 * 词汇水平:「我认识最常用的 N 个词」。
	 * 弱高亮与浮卡重点词都按它过滤(名次 ≤ N 的词视为已知,不再高亮)。
	 */
	vocabLevel: number;
	/** 首次启动时自动下载离线词典 */
	autoDownloadDict: boolean;
	/** 高亮主题(难点句与重点词共用):fill=整段/整词高亮;underline=实线下划线;dashed=虚线下划线 */
	vocabHighlightStyle: "fill" | "underline" | "dashed";

	/** 是否让 LLM 结合上下文分析(慢);默认 false 只做翻译+结构,更快。 */
	useContext: boolean;
	/** 重点词汇默认展示数量,超出可展开。 */
	maxVocab: number;

	// --- 浮卡小节顺序 / 显隐 ---
	sectionOrder: string[];
}

export const DEFAULT_SETTINGS: ReadLensSettings = {
	selectionIcon: true,

	llmBaseUrl: "http://127.0.0.1:3425/v1",
	llmApiKey: "",
	llmModel: "auto/deepseek-v4.1-flash",
	llmTemperature: 0.3,
	llmReasoningEffort: "none",

	canvasPath: "Vocabulary.canvas",

	articleMaxWords: 20000,
	articleConcurrency: 2,
	articleWeakHighlight: true,
	vocabLevel: 4000,
	autoDownloadDict: true,
	vocabHighlightStyle: "fill",

	useContext: false,
	maxVocab: 5,

	sectionOrder: ["translation", "structure", "vocab"],
};

export class ReadLensSettingTab extends PluginSettingTab {
	plugin: ReadLensPlugin;

	constructor(app: App, plugin: ReadLensPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		const st = this.plugin.settings;
		const save = () => this.plugin.saveSettings();

		// ------------------------------------------------ 选句分析(浮卡)
		new Setting(containerEl).setName("选句分析").setHeading();

		new Setting(containerEl)
			.setName("选中后显示分析按钮")
			.setDesc("选中英文后,在选区旁浮出一个小按钮,点击才弹出分析卡片。")
			.addToggle((t) =>
				t.setValue(st.selectionIcon).onChange(async (v) => {
					st.selectionIcon = v;
					await save();
				})
			);

		const SECTIONS = [
			{ id: "translation", label: "翻译" },
			{ id: "structure", label: "难点讲解" },
			{ id: "grammar", label: "语法点" },
			{ id: "vocab", label: "重点词汇" },
		];
		// 「语境解读」小节由「结合上下文分析」控制,不单独列开关
		const ORDER = ["translation", "context", "structure", "grammar", "vocab"];
		const setSection = async (id: string, on: boolean) => {
			const set = new Set(st.sectionOrder);
			if (on) set.add(id);
			else set.delete(id);
			st.sectionOrder = ORDER.filter((x) => set.has(x));
			await save();
		};

		new Setting(containerEl)
			.setName("显示的小节")
			.setDesc("浮卡与侧边栏里显示哪些内容。");
		for (const s of SECTIONS) {
			new Setting(containerEl)
				.setName(s.label)
				.setClass("read-lens-setting--sub")
				.addToggle((t) =>
					t.setValue(st.sectionOrder.includes(s.id)).onChange((v) => setSection(s.id, v))
				);
		}

		new Setting(containerEl)
			.setName("结合上下文分析")
			.setDesc(
				`开启后把前 ${CONTEXT_SENTENCES_BEFORE} 句、后 ${CONTEXT_SENTENCES_AFTER} 句一起送给 LLM,` +
					"多出一节「语境解读」,更准但更慢。"
			)
			.addToggle((t) =>
				t.setValue(st.useContext).onChange(async (v) => {
					st.useContext = v;
					await setSection("context", v);
				})
			);

		new Setting(containerEl)
			.setName("重点词汇显示数量")
			.setDesc("默认展示几个词,超出部分点「展开」查看。")
			.addText((t) =>
				t
					.setPlaceholder("5")
					.setValue(String(st.maxVocab ?? 5))
					.onChange(async (v) => {
						const n = parseInt(v, 10);
						if (!isNaN(n) && n >= 1) {
							st.maxVocab = n;
							await save();
						}
					})
			);

		// ------------------------------------------------ 词汇与高亮
		new Setting(containerEl).setName("词汇与高亮").setHeading();

		new Setting(containerEl)
			.setName("词汇水平")
			.setDesc(
				`当前:英语 ${st.vocabLevel ?? 4000}。` +
					"「我认识最常用的 N 个词」:名次 ≤ N 的词视为已知,不再高亮、不列为重点词。"
			)
			.addButton((b) =>
				b.setButtonText("调整").onClick(() => {
					this.plugin.openVocabLevelModal(() => this.display());
				})
			);

		new Setting(containerEl)
			.setName("精读弱高亮")
			.setDesc("整篇精读时,用本地词典把超出词汇水平的词标出来(不调 LLM、不建卡片)。")
			.addToggle((t) =>
				t.setValue(st.articleWeakHighlight).onChange(async (v) => {
					st.articleWeakHighlight = v;
					await save();
				})
			);

		new Setting(containerEl)
			.setName("高亮样式")
			.setDesc("难点句与重点词在正文里的高亮方式。")
			.addDropdown((d) => {
				d.addOption("fill", "背景高亮");
				d.addOption("underline", "下划线");
				d.addOption("dashed", "虚线");
				d.setValue(st.vocabHighlightStyle ?? "fill").onChange(async (v) => {
					st.vocabHighlightStyle = v === "underline" || v === "dashed" ? v : "fill";
					await save();
				});
			});

		// ------------------------------------------------ 生词本
		new Setting(containerEl).setName("生词本").setHeading();

		this.renderVocabCanvasSetting(containerEl);

		// ------------------------------------------------ LLM
		new Setting(containerEl).setName("LLM(OpenAI 兼容)").setHeading();

		new Setting(containerEl)
			.setName("Base URL")
			.setDesc(
				"默认指向本机 DSH 网关(无需 key,需 DSH 在运行)。也可填 DeepSeek 官方 https://api.deepseek.com/v1 或本地 Ollama。留空则不启用 LLM。"
			)
			.addText((t) => {
				t.setPlaceholder("http://127.0.0.1:3425/v1")
					.setValue(st.llmBaseUrl)
					.onChange(async (v) => {
						st.llmBaseUrl = v.trim();
						await save();
					});
				// 改完地址(失焦)再刷新模型列表,避免每敲一个字就请求一次
				t.inputEl.addEventListener("blur", () => this.refreshModels?.());
			});

		new Setting(containerEl)
			.setName("API Key")
			.setDesc("本机网关与本地 Ollama 可留空。")
			.addText((t) => {
				t.setValue(st.llmApiKey).onChange(async (v) => {
					st.llmApiKey = v.trim();
					await save();
				});
				t.inputEl.type = "password";
				t.inputEl.addEventListener("blur", () => {
					this.modelCache = null;
					this.refreshModels?.();
				});
			});

		this.renderModelSetting(containerEl);

		new Setting(containerEl)
			.setName("推理强度")
			.setDesc("reasoning_effort。none 关闭思维链,响应最快;越高越准也越慢。部分服务不支持时选「不传」。")
			.addDropdown((d) => {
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
			});

		const testSetting = new Setting(containerEl)
			.setName("测试连接")
			.setDesc("用当前配置发一个最小请求(8 秒超时)。");
		testSetting.addButton((btn) =>
			btn.setButtonText("测试").onClick(async () => {
				btn.setDisabled(true);
				btn.setButtonText("测试中…");
				const msg = await this.testConnection();
				testSetting.setDesc(msg);
				btn.setDisabled(false);
				btn.setButtonText("测试");
			})
		);

		// ------------------------------------------------ 离线词典
		new Setting(containerEl).setName("离线词典").setHeading();

		new Setting(containerEl)
			.setName("首次启动自动下载")
			.setDesc("词典约 17MB(解压后 56MB),下载后重点词才有音标与释义。")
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
			);

		// ------------------------------------------------ 高级
		new Setting(containerEl).setName("高级").setHeading();

		new Setting(containerEl)
			.setName("整篇分析词数上限")
			.setDesc("超过此词数的文章不分析,避免超长耗时与成本。")
			.addText((t) =>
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
			);

		new Setting(containerEl)
			.setName("整篇分析并发数")
			.setDesc("同时分析几块。网关是共享资源,建议 2~3。")
			.addDropdown((d) => {
				for (const n of [1, 2, 3, 4]) d.addOption(String(n), String(n));
				d.setValue(String(st.articleConcurrency ?? 2)).onChange(async (v) => {
					st.articleConcurrency = parseInt(v, 10) || 2;
					await save();
				});
			});
	}

	/**
	 * 生词本:显示当前文件,可重命名(链接跟着更新)或关联到 vault 里另一个 Canvas。
	 * 已掌握的词也存在这里(阶段 = 已掌握),不再有单独的「已掌握词汇」Canvas。
	 */
	private renderVocabCanvasSetting(containerEl: HTMLElement): void {
		const plugin = this.plugin;
		const path = plugin.vocabCanvasPath();
		const exists = !!plugin.app.vault.getAbstractFileByPath(path);
		const setting = new Setting(containerEl)
			.setName("生词本")
			.setDesc(
				`当前:${path}${exists ? "" : "(还不存在,加入第一个词时自动创建)"}。` +
					"已掌握的词也存在这里,用状态区分。"
			);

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
			this.display();
		};
		setting.addButton((b) => b.setButtonText("重命名").onClick(() => void doRename()));

		setting.addExtraButton((b) =>
			b
				.setIcon("external-link")
				.setTooltip("在 Canvas 里打开")
				.onClick(() => void plugin.openVocabCanvas())
		);

		// 关联到另一个已有的 Canvas(单独一行,避免和重命名挤在一起)
		new Setting(containerEl)
			.setName("关联其他 Canvas")
			.setDesc("改用 vault 里已有的另一个 Canvas 作为生词本(原文件不动)。")
			.addDropdown((d) => {
			d.selectEl.addClass("read-lens-canvas-select");
			const files = plugin.listCanvasFiles();
			d.addOption("", "选择 Canvas…");
			for (const f of files) if (f.path !== path) d.addOption(f.path, f.path);
			d.setValue("");
			d.onChange(async (v) => {
				if (!v) return;
				await plugin.linkVocabCanvas(v);
				new Notice(`已关联生词本:${v}`);
				this.display();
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
	private renderModelSetting(containerEl: HTMLElement): void {
		const st = this.plugin.settings;
		const setting = new Setting(containerEl).setName("模型");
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
