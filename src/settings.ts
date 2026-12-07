// 插件设置。M0 阶段只放骨架需要的字段;后续 milestone 再逐步补齐
// (LLM、词典、Canvas 路径等)。

import { App, Notice, PluginSettingTab, requestUrl, Setting } from "obsidian";
import type ReadLensPlugin from "./main";

export interface ReadLensSettings {
	/** 选中文字后是否浮出小「分析」按钮。 */
	selectionIcon: boolean;
	/** 选区去抖:最后一次变动后等多久才动作(ms)。 */
	selectionSettleMs: number;
	/** 是否显示「分析」小图标(与 selectionIcon 同义,保留给后续命令/工具栏用)。 */
	triggerMode: "select" | "command";

	// --- LLM(OpenAI 兼容)。默认端点留空,由用户自行填写。--- //
	llmBaseUrl: string;
	llmApiKey: string;
	llmModel: string;
	llmTemperature: number;
	/** 推理强度:空=不传;none=关闭思维链(快);high/xhigh=更强。 */
	llmReasoningEffort: string;
	/** 送多少上文句子给 LLM 做语境解读。 */
	contextBefore: number;
	/** 送多少下文句子。 */
	contextAfter: number;

	// --- Canvas 生词本 ---
	/** vault 根目录下的 canvas 文件名。 */
	canvasPath: string;

	// --- 整篇文章分析 ---
	/** 单篇文章词数上限,超过则拒绝分析(避免超长耗时/成本)。 */
	articleMaxWords: number;
	/** 分块目标词数 */
	articleChunkWords: number;
	/** 整篇分析并发块数 */
	articleConcurrency: number;
	/** 是否开启本地词典弱高亮(淡色) */
	articleWeakHighlight: boolean;
	/** 弱高亮最低难度(仅作「查不到词频名次」的词的兜底) */
	articleWeakMinLevel: number;
	/**
	 * 词汇水平:「我认识最常用的 N 个词」。
	 * 弱高亮与浮卡重点词都按它过滤(名次 ≤ N 的词视为已知,不再高亮)。
	 */
	vocabLevel: number;
	/** 右侧卡片排布:top=从顶部顺次堆叠(默认);anchor=对齐原文锚点 */
	articleCardLayout: "top" | "anchor";
	/** 「对齐原文」模式下卡片向上偏移的像素数(让卡片比锚点略高) */
	articleCardAnchorOffset: number;
	/** 隐藏 LLM 工具条(分析/重新分析/取消/复制译文等按钮) */
	hideLlmToolbar: boolean;
	/** 已掌握词汇表(黑名单)笔记路径 */
	masteredPath: string;
	/** 首次启动时自动下载离线词典 */
	autoDownloadDict: boolean;
	/** 高亮主题(难点句与重点词共用):fill=整段/整词高亮;underline=实线下划线;dashed=虚线下划线 */
	vocabHighlightStyle: "fill" | "underline" | "dashed";

	/** 是否让 LLM 结合上下文分析(慢);默认 false 只做翻译+结构,更快。 */
	useContext: boolean;
	/** 重点词最低难度 1~5:低于此等级的词不列入(1=入门 5=高阶)。 */
	minWordLevel: number;
	/** 重点词汇默认展示数量,超出可展开。 */
	maxVocab: number;

	// --- 浮卡小节顺序 / 显隐 ---
	sectionOrder: string[];
}

export const DEFAULT_SETTINGS: ReadLensSettings = {
	selectionIcon: true,
	selectionSettleMs: 350,
	triggerMode: "select",

	llmBaseUrl: "http://127.0.0.1:3425/v1",
	llmApiKey: "",
	llmModel: "auto/deepseek-v4.1-flash",
	llmTemperature: 0.3,
	llmReasoningEffort: "none",
	contextBefore: 2,
	contextAfter: 1,

	canvasPath: "生词本.canvas",

	articleMaxWords: 20000,
	articleChunkWords: 900,
	articleConcurrency: 2,
	articleWeakHighlight: true,
	articleWeakMinLevel: 3,
	vocabLevel: 4000,
	articleCardLayout: "top",
	articleCardAnchorOffset: 40,
	hideLlmToolbar: false,
	masteredPath: "已掌握词汇.canvas",
	autoDownloadDict: true,
	vocabHighlightStyle: "fill",

	useContext: false,
	minWordLevel: 3,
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

		new Setting(containerEl).setName("阅读").setHeading();

		new Setting(containerEl)
			.setName("选中后显示分析按钮")
			.setDesc("选中英文后,在选区旁浮出一个小按钮,点击才弹出分析卡片。")
			.addToggle((t) =>
				t.setValue(this.plugin.settings.selectionIcon).onChange(async (v) => {
					this.plugin.settings.selectionIcon = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("选区去抖 (ms)")
			.setDesc("拖选停顿多久后才响应,避免拖曳中途频繁触发。")
			.addText((t) =>
				t
					.setPlaceholder("350")
					.setValue(String(this.plugin.settings.selectionSettleMs))
					.onChange(async (v) => {
						const n = parseInt(v, 10);
						if (!isNaN(n) && n >= 0) {
							this.plugin.settings.selectionSettleMs = n;
							await this.plugin.saveSettings();
						}
					})
			);

		new Setting(containerEl).setName("LLM(OpenAI 兼容)").setHeading();

		new Setting(containerEl)
			.setName("Base URL")
			.setDesc("默认指向本机 DSH 网关 http://127.0.0.1:3425/v1(无需 key,需 DSH 在运行)。也可改为 DeepSeek 官方 https://api.deepseek.com/v1 并填 API Key,或本地 Ollama。留空则不启用 LLM 句子分析。")
			.addText((t) =>
				t
					.setPlaceholder("http://127.0.0.1:3425/v1")
					.setValue(this.plugin.settings.llmBaseUrl)
					.onChange(async (v) => {
						this.plugin.settings.llmBaseUrl = v.trim();
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("API Key")
			.setDesc("本地 Ollama 可留空。")
			.addText((t) => {
				t.setValue(this.plugin.settings.llmApiKey).onChange(async (v) => {
					this.plugin.settings.llmApiKey = v.trim();
					await this.plugin.saveSettings();
				});
				t.inputEl.type = "password";
			});

		new Setting(containerEl)
			.setName("模型")
			.setDesc("本机网关推荐 auto/deepseek-v4.1-flash(快);官方云用 deepseek-chat;Ollama 用 qwen2.5:7b 等。")
			.addText((t) =>
				t
					.setPlaceholder("auto/deepseek-v4.1-flash")
					.setValue(this.plugin.settings.llmModel)
					.onChange(async (v) => {
						this.plugin.settings.llmModel = v.trim();
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("推理强度 (reasoning_effort)")
			.setDesc("none=关闭思维链,响应最快(推荐本机网关);留空=不传;high/xhigh=更强但更慢。")
			.addText((t) =>
				t
					.setPlaceholder("none")
					.setValue(this.plugin.settings.llmReasoningEffort)
					.onChange(async (v) => {
						this.plugin.settings.llmReasoningEffort = v.trim();
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("上下文字数")
			.setDesc("送多少上文/下文的句子给 LLM 做语境解读。")
			.addText((t) =>
				t.setValue(String(this.plugin.settings.contextBefore)).onChange(async (v) => {
					const n = parseInt(v, 10);
					if (!isNaN(n) && n >= 0) {
						this.plugin.settings.contextBefore = n;
						await this.plugin.saveSettings();
					}
				})
			)
			.addText((t) =>
				t.setValue(String(this.plugin.settings.contextAfter)).onChange(async (v) => {
					const n = parseInt(v, 10);
					if (!isNaN(n) && n >= 0) {
						this.plugin.settings.contextAfter = n;
						await this.plugin.saveSettings();
					}
				})
			);

		// 测试连接
		const testSetting = new Setting(containerEl)
			.setName("测试连接")
			.setDesc("分别用 requestUrl 与 fetch 试连一次,结果显示在下方(8 秒超时)。");
		const resultEl = containerEl.createEl("pre", { cls: "read-lens-test-result" });
		resultEl.addClass("read-lens-hidden");
		testSetting.addButton((btn) =>
			btn.setButtonText("测试").onClick(async () => {
				btn.setDisabled(true);
				btn.setButtonText("测试中…");
				resultEl.removeClass("read-lens-hidden");
				resultEl.setText("测试中…");
				const lines: string[] = [];
				const base = this.plugin.settings.llmBaseUrl.replace(/\/+$/, "");
				if (!base) {
					lines.push("❌ 未填写 Base URL");
				} else {
					const url = `${base}/chat/completions`;
					const body = JSON.stringify({
						model: this.plugin.settings.llmModel,
						messages: [{ role: "user", content: "说OK" }],
						max_tokens: 5,
					});
					const headers: Record<string, string> = { "Content-Type": "application/json" };
					if (this.plugin.settings.llmApiKey.trim())
						headers["Authorization"] = `Bearer ${this.plugin.settings.llmApiKey.trim()}`;

					const race = <T>(p: Promise<T>, ms: number) =>
						Promise.race([
							p,
							new Promise<T>((_, rej) => window.setTimeout(() => rej(new Error(`超时${ms / 1000}s`)), ms)),
						]);

					const t1 = Date.now();
					try {
						const r = await race(requestUrl({ url, method: "POST", headers, body }), 8000);
						lines.push(`✅ requestUrl: ${Date.now() - t1}ms status=${r.status}`);
					} catch (e) {
						lines.push(`❌ requestUrl: ${(e as Error).message}`);
					}

					const t2 = Date.now();
					try {
						const r = await race(window.fetch(url, { method: "POST", headers, body }), 8000);
						lines.push(`✅ fetch: ${Date.now() - t2}ms status=${r.status}`);
					} catch (e) {
						lines.push(`❌ fetch: ${(e as Error).message}`);
					}
				}
				const msg = lines.join("\n");
				resultEl.setText(msg);
				new Notice("ReadLens 测试:\n" + msg, 12000);
				btn.setDisabled(false);
				btn.setButtonText("测试");
			})
		);

		new Setting(containerEl).setName("生词本").setHeading();

		new Setting(containerEl)
			.setName("Canvas 生词本路径")
			.setDesc("相对 vault 的路径,默认在根目录。")
			.addText((t) =>
				t
					.setPlaceholder("生词本.canvas")
					.setValue(this.plugin.settings.canvasPath)
					.onChange(async (v) => {
						this.plugin.settings.canvasPath = v.trim() || "生词本.canvas";
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl).setName("词汇与语境").setHeading();

		const levelSetting = new Setting(containerEl)
			.setName("词汇水平")
			.setDesc("「我认识最常用的 N 个词」。名次 ≤ N 的词视为已知,不再高亮;N~2N 是「学习中」,更高是「罕见」。")
			.addButton((b) =>
				b.setButtonText("调整").onClick(() => {
					this.plugin.openVocabLevelModal(() => {
						void this.display();
					});
				})
			);
		levelSetting.setDesc(
			`当前:英语 ${this.plugin.settings.vocabLevel ?? 4000}。` +
				"「我认识最常用的 N 个词」:名次 ≤ N 的词视为已知,不再高亮;N~2N 是「学习中」,更高是「罕见」。"
		);

		new Setting(containerEl)
			.setName("单词难度下限")
			.setDesc("仅用于词典里查不到词频名次的词(约 3%):低于此难度的词不列出。")
			.addDropdown((d) => {
				const levels = [
					{ v: "1", t: "1 · 入门(中考)" },
					{ v: "2", t: "2 · 初阶(高考)" },
					{ v: "3", t: "3 · 中阶(四六级)" },
					{ v: "4", t: "4 · 进阶(考研/托福/雅思)" },
					{ v: "5", t: "5 · 高阶(GRE/冷僻)" },
				];
				for (const l of levels) d.addOption(l.v, l.t);
				d.setValue(String(this.plugin.settings.minWordLevel ?? 2)).onChange(async (v) => {
					this.plugin.settings.minWordLevel = parseInt(v, 10) || 1;
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName("重点词汇显示数量")
			.setDesc("浮卡默认展示几个词,超出部分点「展开」查看。")
			.addText((t) =>
				t
					.setPlaceholder("5")
					.setValue(String(this.plugin.settings.maxVocab ?? 5))
					.onChange(async (v) => {
						const n = parseInt(v, 10);
						if (!isNaN(n) && n >= 1) {
							this.plugin.settings.maxVocab = n;
							await this.plugin.saveSettings();
						}
					})
			);

		new Setting(containerEl)
			.setName("结合上下文分析")
			.setDesc("开启后 LLM 会读前后句给出「语境解读」,更准但更慢;默认关闭,只出翻译与结构。")
			.addToggle((t) =>
				t.setValue(this.plugin.settings.useContext).onChange(async (v) => {
					this.plugin.settings.useContext = v;
					// 同步 语境解读 小节的显隐
					const order = this.plugin.settings.sectionOrder;
					if (v && !order.includes("context")) order.unshift("context");
					if (!v) this.plugin.settings.sectionOrder = order.filter((x) => x !== "context");
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl).setName("离线词典").setHeading();

		new Setting(containerEl)
			.setName("首次启动自动下载")
			.setDesc("词典约 17MB(解压后 56MB),下载后重点词才有音标与释义。关闭后可手动下载。")
			.addToggle((t) =>
				t.setValue(this.plugin.settings.autoDownloadDict).onChange(async (v) => {
					this.plugin.settings.autoDownloadDict = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("下载 / 修复")
			.setDesc("重新下载并覆盖本地词典(网络异常或词典损坏时使用)。")
			.addButton((b) =>
				b
					.setButtonText("重新下载")
					.onClick(async () => {
						b.setDisabled(true);
						b.setButtonText("下载中…");
						await this.plugin.downloadDictionary(true);
						b.setDisabled(false);
						b.setButtonText("重新下载");
					})
			);

		new Setting(containerEl).setName("整篇文章分析").setHeading();

		new Setting(containerEl)
			.setName("单篇词数上限")
			.setDesc("超过此词数的文章不会分析(避免超长耗时与成本)。")
			.addText((t) =>
				t
					.setPlaceholder("20000")
					.setValue(String(this.plugin.settings.articleMaxWords ?? 20000))
					.onChange(async (v) => {
						const n = parseInt(v, 10);
						if (!isNaN(n) && n >= 100) {
							this.plugin.settings.articleMaxWords = n;
							await this.plugin.saveSettings();
						}
					})
			);

		new Setting(containerEl)
			.setName("分块词数")
			.setDesc("每块送多少词给 LLM。越大越省请求、越慢;默认 900(实测约 3~6 秒/块)。")
			.addText((t) =>
				t
					.setPlaceholder("900")
					.setValue(String(this.plugin.settings.articleChunkWords ?? 900))
					.onChange(async (v) => {
						const n = parseInt(v, 10);
						if (!isNaN(n) && n >= 200 && n <= 4000) {
							this.plugin.settings.articleChunkWords = n;
							await this.plugin.saveSettings();
						}
					})
			);

		new Setting(containerEl)
			.setName("并发块数")
			.setDesc("同时分析几块。网关是共享资源,建议 2~3。")
			.addDropdown((d) => {
				for (const n of [1, 2, 3, 4]) d.addOption(String(n), String(n));
				d.setValue(String(this.plugin.settings.articleConcurrency ?? 2)).onChange(async (v) => {
					this.plugin.settings.articleConcurrency = parseInt(v, 10) || 2;
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName("弱高亮(本地词典)")
			.setDesc("用本地词典标注全文里够难的词(淡色虚线),不调 LLM、不建卡片。")
			.addToggle((t) =>
				t.setValue(this.plugin.settings.articleWeakHighlight).onChange(async (v) => {
					this.plugin.settings.articleWeakHighlight = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("已掌握词汇表")
			.setDesc("表里的词不会出现在单词卡片与弱高亮里。存成 Canvas(一个词一张卡片),可在 Canvas 里直接增删。")
			.addText((t) =>
				t
					.setPlaceholder("已掌握词汇.canvas")
					.setValue(this.plugin.settings.masteredPath)
					.onChange(async (v) => {
						this.plugin.settings.masteredPath = v.trim() || "已掌握词汇.canvas";
						await this.plugin.saveSettings();
					})
			)
			.addButton((b) =>
				b.setButtonText("打开").onClick(() => this.plugin.openMasteredNote())
			);

		new Setting(containerEl)
			.setName("高亮主题")
			.setDesc("难点句与重点词在正文里的高亮方式。")
			.addDropdown((d) => {
				d.addOption("fill", "整段/整词高亮");
				d.addOption("underline", "下划线");
				d.addOption("dashed", "虚线");
				d.setValue(this.plugin.settings.vocabHighlightStyle ?? "fill").onChange(async (v) => {
					this.plugin.settings.vocabHighlightStyle =
						v === "underline" || v === "dashed" ? v : "fill";
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName("隐藏 LLM 工具条")
			.setDesc("隐藏「分析本文 / 重新分析 / 取消」以及侧边栏底部的「复制译文 / 加入全部生词」等按钮,只保留阅读与词汇操作。")
			.addToggle((t) =>
				t.setValue(this.plugin.settings.hideLlmToolbar).onChange(async (v) => {
					this.plugin.settings.hideLlmToolbar = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("右侧卡片排布")
			.setDesc("从顶部顺次堆叠(默认,右栏顶部不留空);或对齐原文锚点位置。")
			.addDropdown((d) => {
				d.addOption("top", "从顶部堆叠");
				d.addOption("anchor", "对齐原文");
				d.setValue(this.plugin.settings.articleCardLayout ?? "top").onChange(async (v) => {
					this.plugin.settings.articleCardLayout = v === "anchor" ? "anchor" : "top";
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName("对齐原文时的上移量")
			.setDesc("「对齐原文」模式下,卡片比锚点位置向上偏移多少像素(默认 40)。")
			.addText((t) =>
				t
					.setPlaceholder("40")
					.setValue(String(this.plugin.settings.articleCardAnchorOffset ?? 40))
					.onChange(async (v) => {
						const n = parseInt(v, 10);
						if (!isNaN(n) && n >= 0 && n <= 400) {
							this.plugin.settings.articleCardAnchorOffset = n;
							await this.plugin.saveSettings();
						}
					})
			);

		new Setting(containerEl)
			.setName("弱高亮最低难度")
			.setDesc("仅用于词典里查不到词频名次的词:只标注达到此难度的词。")
			.addDropdown((d) => {
				const levels = [
					{ v: "2", t: "2 · 高考起" },
					{ v: "3", t: "3 · 四六级起" },
					{ v: "4", t: "4 · 考研/托福/雅思起" },
					{ v: "5", t: "5 · GRE/冷僻起" },
				];
				for (const l of levels) d.addOption(l.v, l.t);
				d.setValue(String(this.plugin.settings.articleWeakMinLevel ?? 3)).onChange(async (v) => {
					this.plugin.settings.articleWeakMinLevel = parseInt(v, 10) || 3;
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl).setName("浮卡显示").setHeading();

		const ALL = [
			{ id: "translation", label: "翻译" },
			{ id: "context", label: "语境解读" },
			{ id: "structure", label: "难点讲解" },
			{ id: "grammar", label: "语法点" },
			{ id: "vocab", label: "重点词汇" },
		];
		for (const s of ALL) {
			new Setting(containerEl).setName(s.label).addToggle((t) =>
				t.setValue(this.plugin.settings.sectionOrder.includes(s.id)).onChange(async (v) => {
					const cur = this.plugin.settings.sectionOrder.filter((x) => ALL.some((a) => a.id === x));
					// 保持固定顺序(翻译在前),按 ALL 顺序重建
					const set = new Set(cur);
					if (v) set.add(s.id);
					else set.delete(s.id);
					this.plugin.settings.sectionOrder = ALL.map((a) => a.id).filter((id) => set.has(id));
					await this.plugin.saveSettings();
				})
			);
		}
	}
}
