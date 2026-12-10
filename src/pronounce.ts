// 发音的纯逻辑:口音映射、请求地址、缓存文件名、系统语音挑选。
// 不 import obsidian / DOM,便于用 node --test 直接测。
//
// 设计参考 wordfolio-obsidian 的 audio.ts:释义永远离线,只有音频可能需要联网;
// 抓到过的音频存进插件目录,之后完全离线;抓不到就退回系统语音。

export type Accent = "us" | "uk";

/**
 * 发音方式:
 *   off    不显示喇叭
 *   online 真人录音(点击时才联网,抓到后本地缓存)
 *   system 只用系统语音(完全离线)
 */
export type PronunciationMode = "off" | "online" | "system";

/** 有道 dictvoice:type=1 英式,type=2 美式。 */
export const ACCENT_TYPE: Record<Accent, number> = { uk: 1, us: 2 };

/** 系统语音的语言标签。 */
export const VOICE_LANG: Record<Accent, string> = { uk: "en-GB", us: "en-US" };

/** 有道发音端点(公开、免 key;只有用户点了喇叭才会请求)。 */
export const DICTVOICE_ENDPOINT = "https://dict.youdao.com/dictvoice";

/**
 * 规整要朗读的词:去首尾空白与标点、转小写。
 * 只朗读纯英文词(字母、撇号、连字符、空格);带重音符号、数字或其它字符的词
 * —— 以及过长的词 —— 返回空串:这种词不发请求、不朗读。
 */
export function normalizeWord(word: string): string {
	const clean = word
		.trim()
		.toLowerCase()
		.replace(/^[\s.,;:!?"'()[\]]+/, "")
		.replace(/[\s.,;:!?"'()[\]]+$/, "");
	if (!clean || clean.length > 40) return "";
	return /^[a-z][a-z' -]*$/.test(clean) ? clean : "";
}

/** 缓存文件名。只留安全字符;大小写不同的同一个词共用一个文件。 */
export function audioCacheKey(word: string, accent: Accent): string {
	const safe = word.toLowerCase().replace(/[^a-z0-9'-]/g, "_");
	return `${safe}.${accent}.mp3`;
}

/** 有道发音请求地址。 */
export function dictvoiceUrl(word: string, accent: Accent): string {
	return `${DICTVOICE_ENDPOINT}?audio=${encodeURIComponent(word)}&type=${ACCENT_TYPE[accent]}`;
}

/**
 * 从系统语音列表里挑一个语言相符的(挑不到返回 null,交给系统默认语音)。
 * 有的平台把语言标签写成 en_GB,有的写成 en-GB,所以先归一。
 */
export function pickVoice<T extends { lang: string }>(voices: T[], lang: string): T | null {
	const norm = (l: string): string => l.replace("_", "-").toLowerCase();
	return voices.find((v) => norm(v.lang) === norm(lang)) ?? null;
}
