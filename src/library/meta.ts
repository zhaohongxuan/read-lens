// 阅读库:从笔记提取展示元信息(标题/作者/来源/词数)。纯函数。
//
// 实测 vault 的 Clippings frontmatter 常见字段:
//   tags(85) source(82) author(82) title(44) description(44) created(44) published(41)
// 另有一种「## Metadata」块写法:  - Author: [xxx]()  /  - Reference: https://…

import { parseFrontmatter, getField, stripFrontmatter } from "./frontmatter";
import { countArticleWords } from "../article/chunk";

export interface NoteMeta {
	title: string;
	author?: string;
	source?: string;
	/** 发布时间(frontmatter 的 published / pubdate / date,原样字符串) */
	published?: string;
	/** 创建时间(frontmatter 的 created,原样字符串) */
	created?: string;
	/** 归一化后的英文词数 */
	words: number;
}

/** 去掉 markdown 标记,得到适合当标题的纯文本。 */
function cleanTitle(s: string): string {
	return s
		.replace(/!\[[^\]]*\]\([^)]*\)/g, "")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
		.replace(/\[\[([^\]]+)\]\]/g, "$1")
		.replace(/[*_`~]/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

/** 从路径取文件名(去扩展名)。 */
export function titleFromPath(path: string): string {
	const base = path.split("/").pop() ?? path;
	return base.replace(/\.md$/i, "");
}

/** 结构性小标题,不是文章标题,提取时要跳过。 */
const STRUCTURAL_HEADINGS = new Set([
	"references", "reference", "metadata", "meta", "summary", "abstract",
	"highlights", "notes", "comments", "related", "links", "source",
	"来源", "参考", "摘要", "元数据", "笔记", "评论", "相关",
]);

/**
 * 正文里的文章标题。
 * 优先 H1;没有 H1 才退回 H2,且跳过 References/Metadata 这类结构性小标题
 * (实测 Clippings 里常见,会把标题取成 "References")。
 */
function firstHeading(body: string): string | undefined {
	const headings: { level: number; text: string }[] = [];
	const re = /^\s{0,3}(#{1,2})\s+(.+?)\s*$/gm;
	let m: RegExpExecArray | null;
	while ((m = re.exec(body)) !== null) {
		headings.push({ level: m[1].length, text: cleanTitle(m[2]) });
	}
	const usable = headings.filter(
		(h) => h.text && !STRUCTURAL_HEADINGS.has(h.text.toLowerCase())
	);
	const h1 = usable.find((h) => h.level === 1);
	if (h1) return h1.text;
	const h2 = usable.find((h) => h.level === 2);
	return h2?.text;
}

/** 正文里的「- Author: xxx」「- Reference: url」这类元信息行。 */
function metadataLine(body: string, label: string): string | undefined {
	const re = new RegExp(`^\\s*[-*]\\s*${label}\\s*:\\s*(.+)$`, "im");
	const m = body.match(re);
	if (!m) return undefined;
	return cleanTitle(m[1]);
}

/** 第一个 http(s) 链接。 */
function firstUrl(body: string): string | undefined {
	const m = body.match(/https?:\/\/[^\s)\]"'<>]+/);
	return m ? m[0] : undefined;
}

/**
 * 提取展示元信息。
 * @param md 笔记原文
 * @param opts.path 笔记路径(标题兜底用)
 * @param opts.frontmatter 已解析的 frontmatter(运行时可传 Obsidian 的缓存结果)
 */
export function extractMeta(
	md: string,
	opts: { path?: string; frontmatter?: Record<string, string> } = {}
): NoteMeta {
	const fm = opts.frontmatter ?? parseFrontmatter(md);
	const body = stripFrontmatter(md);
	// 运行时传入的 frontmatter 可能因类型问题取不到某个字段(日期对象等),再用原文解析兜底
	const raw = parseFrontmatter(md);
	const field = (...names: string[]): string | undefined =>
		getField(fm, ...names) ?? getField(raw, ...names);

	const title =
		field("title") ??
		firstHeading(body) ??
		(opts.path ? titleFromPath(opts.path) : "未命名");

	// 作者:frontmatter 优先,其次正文元信息行
	let author = field("author", "authors", "by");
	if (author) {
		// 形如 `- "[[某人]]"` 或 `"某人"` 时清理一下
		author = cleanTitle(author.replace(/^-\s*/, ""));
	}
	if (!author) author = metadataLine(body, "Author");

	// 来源:frontmatter 的 source/url,其次正文 Reference 行,再其次正文首个链接
	const source =
		field("source", "url", "link", "reference") ??
		metadataLine(body, "Reference") ??
		firstUrl(body);

	const published = field("published", "pubdate", "date");
	const created = field("created");

	return {
		title: title || "未命名",
		author: author || undefined,
		source: source || undefined,
		published: published || undefined,
		created: created || undefined,
		words: countArticleWords(md),
	};
}

/**
 * 正文开头是否已经有和标题相同的一级 / 二级标题。
 * 有的话界面不再重复渲染标题(只补作者、时间等信息)。
 * 只看开头:第一行标题之前不能有正文段落(图片、注释、分割线不算);
 * 正文后面出现的同名小标题不算,否则会误判(实测有文章把小标题重复成标题)。
 */
export function bodyHasHeading(md: string, title: string): boolean {
	const want = title.trim().toLowerCase();
	if (!want) return false;
	for (const line of stripFrontmatter(md).split(/\r?\n/)) {
		const t = line.trim();
		if (!t) continue;
		const h = t.match(/^#{1,2}\s+(.+?)\s*$/);
		if (h) return cleanTitle(h[1]).toLowerCase() === want;
		if (/^(!\[|<|---|\*\*\*)/.test(t)) continue;
		return false;
	}
	return false;
}
