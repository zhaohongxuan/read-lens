// 阅读库:极简 frontmatter 解析。纯函数。
//
// 运行时视图层可以传入 Obsidian 的 metadataCache 结果(更准);
// 这里提供一个不依赖 Obsidian 的简易实现,用于测试与兜底。
//
// 只支持顶层标量与简单列表 —— 足够提取 title/author/source/cover 等字段。

export interface Frontmatter {
	[key: string]: string;
}

/** 去掉 frontmatter,返回正文。 */
export function stripFrontmatter(md: string): string {
	const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
	return m ? md.slice(m[0].length) : md;
}

/** frontmatter 原文(不含分隔线);没有则返回 null。 */
export function frontmatterBlock(md: string): string | null {
	const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
	return m ? m[1] : null;
}

/** 去掉值的引号与首尾空白。 */
function unquote(v: string): string {
	let s = v.trim();
	if (
		(s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
		(s.startsWith("'") && s.endsWith("'") && s.length >= 2)
	) {
		s = s.slice(1, -1);
	}
	return s.trim();
}

/**
 * 解析 frontmatter 为「键 -> 字符串」。
 * - 标量:`key: value`
 * - 列表:`key:` 后跟 `- item` 行,合并为逗号分隔
 * - 多行/嵌套结构会被跳过(取不到就取不到,不报错)
 */
export function parseFrontmatter(md: string): Frontmatter {
	const block = frontmatterBlock(md);
	if (!block) return {};
	const out: Frontmatter = {};
	const lines = block.split(/\r?\n/);
	let currentKey: string | null = null;
	let listBuf: string[] = [];

	const flushList = () => {
		if (currentKey && listBuf.length > 0) {
			out[currentKey] = listBuf.join(", ");
		}
		listBuf = [];
	};

	for (const line of lines) {
		// 列表项
		const li = line.match(/^\s*-\s+(.*)$/);
		if (li && currentKey) {
			listBuf.push(unquote(li[1]));
			continue;
		}
		// 顶层键值
		const kv = line.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
		if (kv) {
			flushList();
			const key = kv[1];
			const raw = kv[2].trim();
			if (raw === "") {
				currentKey = key; // 可能是列表,等后续行
			} else {
				out[key] = unquote(raw);
				currentKey = null;
			}
			continue;
		}
		// 其它(缩进续行、注释等)忽略
		if (line.trim() === "") continue;
	}

	flushList();
	return out;
}

/**
 * 取字段(大小写不敏感,支持多个候选键名)。
 *
 * 运行时可能传入 Obsidian metadataCache 的 frontmatter,其值不一定是字符串
 * (tags 是数组、published 可能是数字/日期对象),必须做类型防护,
 * 否则 v.trim() 会抛异常。
 */
export function getField(fm: Frontmatter, ...names: string[]): string | undefined {
	if (!fm || typeof fm !== "object") return undefined;
	const lower = new Map<string, unknown>();
	for (const [k, v] of Object.entries(fm)) lower.set(k.toLowerCase(), v);

	for (const n of names) {
		const raw = lower.get(n.toLowerCase());
		if (raw === undefined || raw === null) continue;
		let v: string;
		if (typeof raw === "string") v = raw;
		else if (typeof raw === "number" || typeof raw === "boolean") v = String(raw);
		else if (Array.isArray(raw)) v = raw.filter((x) => x != null).map(String).join(", ");
		else continue; // 对象/日期等不取
		if (v.trim()) return v.trim();
	}
	return undefined;
}
