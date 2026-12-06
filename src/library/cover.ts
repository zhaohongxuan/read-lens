// 阅读库:封面提取与降级配色。纯函数。
//
// 封面优先级:
//   1) 手动指定(清单里的 cover 字段)
//   2) frontmatter 的 cover / banner / image / thumbnail
//   3) 正文第一张「像样」的图(过滤掉图标/表情/追踪像素等噪音)
//   4) 都没有 -> 降级渐变封面(按标题哈希取色)
//
// 实测依据(vault 169 篇 Clippings):84 篇含图片,但很多是微博小图标之类的噪音
// (如 timeline_card_small_weibo_default.png),且没有任何 cover frontmatter。

import { parseFrontmatter, getField, stripFrontmatter } from "./frontmatter";

export type CoverSource = "manual" | "frontmatter" | "body" | "none";

export interface CoverResult {
	/** 图片地址;没有则为 undefined(用降级封面) */
	url?: string;
	source: CoverSource;
}

/** 明显是噪音的图:图标、头像、表情、追踪像素等。 */
const NOISE_PATTERNS = [
	/icon/i,
	/avatar/i,
	/emoji/i,
	/timeline_card_small/i,
	/logo/i,
	/sprite/i,
	/favicon/i,
	/\/pixel/i,
	/1x1/i,
	/spacer/i,
	/blank\.(gif|png)/i,
	/^data:/i,
	/\.svg(\?|$)/i,
];

/** 判断一张图是否是噪音(不该当封面)。 */
export function isNoiseImage(url: string): boolean {
	if (!url || !url.trim()) return true;
	const u = url.trim();
	return NOISE_PATTERNS.some((re) => re.test(u));
}

/** 从正文提取所有图片地址(markdown 与 html 两种写法)。 */
export function extractImages(md: string): string[] {
	const body = stripFrontmatter(md);
	const out: string[] = [];
	// ![alt](url "title")
	const re1 = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g;
	let m: RegExpExecArray | null;
	while ((m = re1.exec(body)) !== null) out.push(m[1]);
	// <img src="url">
	const re2 = /<img[^>]+src\s*=\s*["']([^"']+)["']/gi;
	while ((m = re2.exec(body)) !== null) out.push(m[1]);
	// 去重保序
	return Array.from(new Set(out.map((u) => u.trim()).filter(Boolean)));
}

/**
 * 选封面。
 * @param md 笔记原文
 * @param opts.manual 手动指定的封面(最高优先级)
 * @param opts.frontmatter 已解析的 frontmatter(可选;不传则内部解析)
 */
export function pickCover(
	md: string,
	opts: { manual?: string; frontmatter?: Record<string, string> } = {}
): CoverResult {
	if (opts.manual && opts.manual.trim()) {
		return { url: opts.manual.trim(), source: "manual" };
	}
	const fm = opts.frontmatter ?? parseFrontmatter(md);
	const fromFm = getField(fm, "cover", "banner", "image", "thumbnail", "img");
	if (fromFm && !isNoiseImage(fromFm)) {
		return { url: fromFm, source: "frontmatter" };
	}
	for (const url of extractImages(md)) {
		if (!isNoiseImage(url)) return { url, source: "body" };
	}
	return { source: "none" };
}

// ---------------------------------------------------------------- 降级封面

/** 一组耐看的渐变色(深浅都有,文字用白色)。 */
export const FALLBACK_GRADIENTS: [string, string][] = [
	["#667eea", "#764ba2"],
	["#f093fb", "#f5576c"],
	["#4facfe", "#00f2fe"],
	["#43e97b", "#38f9d7"],
	["#fa709a", "#fee140"],
	["#30cfd0", "#330867"],
	["#a8edea", "#fed6e3"],
	["#ff9a9e", "#fecfef"],
	["#5ee7df", "#b490ca"],
	["#c471f5", "#fa71cd"],
];

export interface FallbackCover {
	from: string;
	to: string;
	/** 卡片上显示的大字(标题首字或前两个字符) */
	initial: string;
}

/** 标题的稳定哈希(与 article/chunk 的 FNV 一致,便于跨模块复用同样的算法)。 */
function hash(s: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

/** 生成降级封面:按标题哈希取渐变色 + 首字。 */
export function fallbackCover(title: string): FallbackCover {
	const t = (title || "?").trim();
	const [from, to] = FALLBACK_GRADIENTS[hash(t) % FALLBACK_GRADIENTS.length];
	// 中文取第一个字,英文取首字母(大写)
	const first = t.replace(/^[\s#*\-—_"'`[(（【]+/, "").charAt(0) || "?";
	const initial = /[a-z]/i.test(first) ? first.toUpperCase() : first;
	return { from, to, initial };
}
