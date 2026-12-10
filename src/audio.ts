// 单词发音服务(依赖 obsidian:requestUrl 走主进程,不受 CORS 限制)。
//
// 纯逻辑(口音映射 / 缓存文件名 / 系统语音挑选)在 pronounce.ts,这里只负责:
//   1) 读/写插件目录下的音频缓存
//   2) 缓存没有时抓一次有道真人录音
//   3) 播放;抓不到就退回系统语音
//
// 隐私:只有用户点了喇叭才会发请求,渲染卡片时绝不预取。

import { requestUrl } from "obsidian";
import {
	audioCacheKey,
	dictvoiceUrl,
	normalizeWord,
	pickVoice,
	VOICE_LANG,
	type Accent,
	type PronunciationMode,
} from "./pronounce";

/** 读写音频缓存所需的最小能力(与 dict-install.ts 的 DictHost 同一思路)。 */
export interface AudioHost {
	adapter: {
		exists(path: string): Promise<boolean>;
		readBinary(path: string): Promise<ArrayBuffer>;
		writeBinary(path: string, data: ArrayBuffer): Promise<void>;
		mkdir(path: string): Promise<void>;
		rmdir?(path: string, recursive?: boolean): Promise<void>;
	};
	/** 缓存目录(相对 vault 根,如 .obsidian/plugins/read-lens/audio) */
	cacheDir: string;
}

export class Pronouncer {
	/** 确认没有录音的词(负缓存):避免同一个词被反复请求。 */
	private missing = new Set<string>();
	/** 正在播放的音频与它的 object URL(停止时要释放)。 */
	private current: HTMLAudioElement | null = null;
	private objectUrl: string | null = null;
	/** 第几次 speak;晚到的旧结果直接丢弃(连按两个词时只播后一个)。 */
	private gen = 0;

	constructor(
		private host: AudioHost,
		private opts: {
			mode: () => PronunciationMode;
			accent: () => Accent;
		}
	) {}

	/**
	 * 朗读一个词。
	 * 抓不到真人录音时退回系统语音;mode 为 off 或不是英文词时什么都不做。
	 */
	async speak(word: string): Promise<void> {
		const clean = normalizeWord(word);
		if (!clean) return;
		const mode = this.opts.mode();
		if (mode === "off") return;

		this.stop();
		const myGen = ++this.gen;
		const accent = this.opts.accent();

		if (mode === "online") {
			const buf = await this.load(clean, accent);
			if (myGen !== this.gen) return; // 已被下一次点击取代
			if (buf && (await this.play(buf))) return;
		}
		if (myGen !== this.gen) return;
		this.systemVoice(clean, accent);
	}

	/** 停掉正在播放的音频与系统语音(关闭浮卡 / 换词 / 卸载插件时调用)。 */
	stop(): void {
		try {
			this.current?.pause();
		} catch {
			// 已经停了,不是问题
		}
		this.release();
		const synth = window.speechSynthesis as SpeechSynthesis | undefined;
		try {
			synth?.cancel();
		} catch {
			// 某些环境没有系统语音
		}
	}

	/** 清空本地音频缓存(设置页按钮)。返回是否成功。 */
	async clearCache(): Promise<boolean> {
		try {
			if (await this.host.adapter.exists(this.host.cacheDir)) {
				await this.host.adapter.rmdir?.(this.host.cacheDir, true);
			}
			this.missing.clear();
			return true;
		} catch {
			return false;
		}
	}

	dispose(): void {
		this.stop();
		this.missing.clear();
	}

	// ---------------------------------------------------------------- 真人录音

	/** 缓存里有就读,没有才抓一次。返回 null = 这次拿不到录音。 */
	private async load(word: string, accent: Accent): Promise<ArrayBuffer | null> {
		const key = audioCacheKey(word, accent);
		if (this.missing.has(key)) return null;
		const path = `${this.host.cacheDir}/${key}`;

		try {
			if (await this.host.adapter.exists(path)) {
				const cached = await this.host.adapter.readBinary(path);
				if (cached.byteLength > 0) return cached;
			}
		} catch {
			// 缓存文件坏了就当没有,往下走去重抓
		}

		try {
			const res = await requestUrl({
				url: dictvoiceUrl(word, accent),
				method: "GET",
				throw: false,
			});
			if (res.status !== 200 || !res.arrayBuffer?.byteLength) {
				// 对方明确没有这个录音(冷僻词/短语),别再问了
				this.missing.add(key);
				return null;
			}
			const buf = res.arrayBuffer;
			await this.save(path, buf);
			return buf;
		} catch {
			// 断网/被挡:不记负缓存,下次还能重试
			return null;
		}
	}

	/** 写缓存。失败不影响本次播放。 */
	private async save(path: string, buf: ArrayBuffer): Promise<void> {
		try {
			if (!(await this.host.adapter.exists(this.host.cacheDir))) {
				await this.host.adapter.mkdir(this.host.cacheDir);
			}
			await this.host.adapter.writeBinary(path, buf);
		} catch {
			// 写不进去就算了
		}
	}

	/**
	 * 用 <audio> 播放一段音频。
	 * 开始播放返回 true;被浏览器拒绝(自动播放策略)返回 false,交给系统语音兜底。
	 */
	private async play(buf: ArrayBuffer): Promise<boolean> {
		const url = URL.createObjectURL(new Blob([buf], { type: "audio/mpeg" }));
		const el = createEl("audio");
		el.src = url;
		const done = (): void => {
			if (this.current === el) this.release();
		};
		el.addEventListener("ended", done);
		el.addEventListener("error", done);
		this.current = el;
		this.objectUrl = url;
		try {
			await el.play();
			return this.current === el;
		} catch {
			// 被自动播放策略拒绝或音频解不开:释放掉,交给系统语音兜底
			if (this.current === el) this.release();
			return false;
		}
	}

	private release(): void {
		if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
		this.objectUrl = null;
		this.current = null;
	}

	// ---------------------------------------------------------------- 系统语音

	private systemVoice(word: string, accent: Accent): void {
		const synth = window.speechSynthesis as SpeechSynthesis | undefined;
		if (!synth) return;
		synth.cancel();

		const u = new SpeechSynthesisUtterance(word);
		u.lang = VOICE_LANG[accent];
		// macOS 通常同时装了英美语音;挑一个语系相符的,挑不到就用系统默认。
		const match = pickVoice(synth.getVoices(), u.lang);
		if (match) u.voice = match;
		u.rate = 0.9;
		synth.speak(u);
	}
}
