// 阅读库:清单(成员关系 + 展示元信息)的读写与增删改查。纯函数。
//
// 清单文件:.readlens/library.json
//   - 只存「哪些文章在库里」+ 展示用的元信息
//   - 分析结果不重复存,统一从侧车 .readlens/<笔记>.json 读(见 status.ts)

export const LIBRARY_VERSION = 1;
export const LIBRARY_PATH = ".readlens/library.json";

export interface LibraryItem {
	/** vault 内相对路径 */
	path: string;
	/** 加入时间(ISO) */
	addedAt: string;
	title?: string;
	author?: string;
	source?: string;
	/** 归一化后的英文词数(加入时算一次,避免渲染时重算) */
	words?: number;
	/** 手动指定的封面(URL 或 vault 内图片路径) */
	cover?: string;
	/** 标为已读的时间(ISO);没有这个字段 = 未读。老数据不用迁移。 */
	readAt?: string;
}

export interface LibraryIndex {
	version: number;
	items: LibraryItem[];
}

export function emptyLibrary(): LibraryIndex {
	return { version: LIBRARY_VERSION, items: [] };
}

/** 解析清单;空/损坏/版本不符返回空清单(不抛错)。 */
export function parseLibrary(raw: string | null | undefined): LibraryIndex {
	if (!raw) return emptyLibrary();
	try {
		const j = JSON.parse(raw) as LibraryIndex;
		if (!j || typeof j !== "object") return emptyLibrary();
		if (j.version !== LIBRARY_VERSION) return emptyLibrary();
		if (!Array.isArray(j.items)) return emptyLibrary();
		const items = j.items.filter(
			(it): it is LibraryItem =>
				!!it && typeof it.path === "string" && it.path.trim().length > 0
		);
		// 去重(同路径只留第一条)
		const seen = new Set<string>();
		const deduped: LibraryItem[] = [];
		for (const it of items) {
			if (seen.has(it.path)) continue;
			seen.add(it.path);
			deduped.push(it);
		}
		return { version: LIBRARY_VERSION, items: deduped };
	} catch {
		return emptyLibrary();
	}
}

export function serializeLibrary(lib: LibraryIndex): string {
	return JSON.stringify(lib, null, 2) + "\n";
}

export function hasItem(lib: LibraryIndex, path: string): boolean {
	return lib.items.some((it) => it.path === path);
}

export function findItem(lib: LibraryIndex, path: string): LibraryItem | undefined {
	return lib.items.find((it) => it.path === path);
}

/**
 * 加入一篇。已存在则不重复加(返回 added=false),原条目保持不变。
 * @param addedAt 缺省用当前时间
 */
export function addItem(
	lib: LibraryIndex,
	item: Omit<LibraryItem, "addedAt"> & { addedAt?: string },
	now: string = new Date().toISOString()
): { lib: LibraryIndex; added: boolean } {
	if (!item.path || !item.path.trim()) return { lib, added: false };
	if (hasItem(lib, item.path)) return { lib, added: false };
	const next: LibraryItem = { ...item, addedAt: item.addedAt ?? now };
	return { lib: { ...lib, items: [...lib.items, next] }, added: true };
}

/** 移出库(只改清单,不碰笔记与侧车)。 */
export function removeItem(lib: LibraryIndex, path: string): LibraryIndex {
	return { ...lib, items: lib.items.filter((it) => it.path !== path) };
}

/** 更新某条目的字段(不存在则原样返回)。 */
export function updateItem(
	lib: LibraryIndex,
	path: string,
	patch: Partial<Omit<LibraryItem, "path">>
): LibraryIndex {
	return {
		...lib,
		items: lib.items.map((it) => (it.path === path ? { ...it, ...patch } : it)),
	};
}

/**
 * 笔记按创建时间倒序(新→旧);时间相同按路径。
 * 「添加文章」选择器用:最近创建的笔记排在最前。
 */
export function sortByCreated<T extends { path: string; stat: { ctime: number } }>(files: T[]): T[] {
	return files
		.slice()
		.sort((a, b) => b.stat.ctime - a.stat.ctime || a.path.localeCompare(b.path));
}

export type SortBy = "added" | "words" | "title";

/**
 * 排序。默认:加入时间新→旧。
 * - added:按 addedAt 倒序
 * - words:词数多→少
 * - title:标题 A→Z
 */
export function sortItems(items: LibraryItem[], by: SortBy = "added"): LibraryItem[] {
	const out = items.slice();
	if (by === "words") {
		out.sort((a, b) => (b.words ?? 0) - (a.words ?? 0) || a.path.localeCompare(b.path));
	} else if (by === "title") {
		out.sort((a, b) =>
			(a.title ?? titleOf(a)).localeCompare(b.title ?? titleOf(b), "zh-Hans-CN")
		);
	} else {
		out.sort((a, b) => (b.addedAt || "").localeCompare(a.addedAt || "") || a.path.localeCompare(b.path));
	}
	return out;
}

function titleOf(it: LibraryItem): string {
	return it.title ?? (it.path.split("/").pop() ?? it.path).replace(/\.md$/i, "");
}

// ---------------------------------------------------------------- 已读 / 未读

/** 是否已读(有合法的 readAt 即已读)。 */
export function isRead(it: Pick<LibraryItem, "readAt">): boolean {
	if (!it.readAt) return false;
	return !Number.isNaN(new Date(it.readAt).getTime());
}

/**
 * 标记已读 / 未读。
 * - read=true:没有 readAt 就盖上 now,已有则**保持原时间不变**(重复标记不刷新)
 * - read=false:清掉 readAt(序列化时字段直接消失)
 * - 条目不在清单里:原样返回同一个对象(调用方可据此判断要不要写盘)
 */
export function setRead(
	lib: LibraryIndex,
	path: string,
	read: boolean,
	now: string = new Date().toISOString()
): LibraryIndex {
	const i = lib.items.findIndex((it) => it.path === path);
	if (i < 0) return lib;
	const cur = lib.items[i];
	const next: LibraryItem = read
		? { ...cur, readAt: cur.readAt ?? now }
		: { ...cur, readAt: undefined };
	const items = lib.items.slice();
	items[i] = next;
	return { ...lib, items };
}

/** 找出失效项(笔记已不存在)。exists 由调用方提供(通常是 vault 查文件)。 */
export function staleItems(
	lib: LibraryIndex,
	exists: (path: string) => boolean
): LibraryItem[] {
	return lib.items.filter((it) => !exists(it.path));
}

/** 清理失效项。 */
export function pruneStale(
	lib: LibraryIndex,
	exists: (path: string) => boolean
): LibraryIndex {
	return { ...lib, items: lib.items.filter((it) => exists(it.path)) };
}

/**
 * 上下篇导航:在「已排序」的条目里找到当前路径的前后项。
 * @param items 已按当前排序规则排好的条目
 * @returns prev/next(不存在则为 undefined)
 */
export function neighbors(
	items: LibraryItem[],
	path: string
): { prev?: LibraryItem; next?: LibraryItem; index: number } {
	const index = items.findIndex((it) => it.path === path);
	if (index < 0) return { index: -1 };
	return {
		prev: index > 0 ? items[index - 1] : undefined,
		next: index < items.length - 1 ? items[index + 1] : undefined,
		index,
	};
}

/**
 * 把 ISO 时间格式化为本地日期 `YYYY-MM-DD`。
 * 无效/缺失返回空字符串(调用方据此决定是否展示)。
 */
export function formatAddedAt(iso: string | undefined | null): string {
	if (!iso) return "";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, "0");
	const day = String(d.getDate()).padStart(2, "0");
	return `${y}-${m}-${day}`;
}
