// 离线词典的安装逻辑(纯逻辑:不依赖 obsidian,可单测)。
//
// 词典 zip 从 GitHub Release 下载后,由这里解压并写入插件目录:
//   <pluginDir>/dict/_meta.json、_lemma.json、a.json … z.json、_other.json
//
// 真正的网络请求在 dict-download.ts(那里用 Obsidian 的 requestUrl,免 CORS)。

import { unzipSync, strFromU8 } from "fflate";

/** 词典版本(对应 GitHub Release 的 tag)。 */
export const DICT_VERSION = "dict-v1";
export const DICT_RELEASE_BASE =
	"https://github.com/zhaohongxuan/read-lens/releases/download";
export const DICT_URL = `${DICT_RELEASE_BASE}/${DICT_VERSION}/dict.zip`;

/** 解压后必须包含的文件。 */
export const REQUIRED_FILES = ["_meta.json", "_lemma.json"];

export interface DictHost {
	/** vault adapter(读写插件目录) */
	adapter: {
		exists(path: string): Promise<boolean>;
		read(path: string): Promise<string>;
		write(path: string, data: string): Promise<void>;
		mkdir(path: string): Promise<void>;
		rmdir?(path: string, recursive?: boolean): Promise<void>;
	};
	/** 插件目录(相对 vault 根,如 .obsidian/plugins/read-lens) */
	pluginDir: string;
}

export interface InstallResult {
	ok: boolean;
	/** 已安装(无需重复下载) */
	alreadyInstalled?: boolean;
	/** 写入的文件数 */
	files?: number;
	/** 分片数量(来自 _meta.json) */
	shards?: number;
	/** 词条数(来自 _meta.json) */
	words?: number;
	/** 失败原因 */
	error?: string;
}

/** 词典目录(相对 vault 根)。 */
export function dictDir(host: DictHost): string {
	return `${host.pluginDir}/dict`;
}

/** 词典是否已安装(以 _meta.json 为准)。 */
export async function isDictInstalled(host: DictHost): Promise<boolean> {
	try {
		return await host.adapter.exists(`${dictDir(host)}/_meta.json`);
	} catch {
		return false;
	}
}

/** 已安装词典的元信息(没有则 null)。 */
export async function installedDictMeta(
	host: DictHost
): Promise<{ count?: number; shards?: string[] } | null> {
	try {
		const path = `${dictDir(host)}/_meta.json`;
		if (!(await host.adapter.exists(path))) return null;
		return JSON.parse(await host.adapter.read(path));
	} catch {
		return null;
	}
}

/**
 * 把 zip 字节解压安装到插件目录。
 * 只取顶层的 .json 文件;缺少必需文件或索引无效则失败(不写任何文件)。
 */
export async function installDictFromZip(
	host: DictHost,
	bytes: Uint8Array
): Promise<InstallResult> {
	const dir = dictDir(host);
	try {
		const files = unzipSync(bytes);
		const names = Object.keys(files).filter(
			(n) => n.endsWith(".json") && !n.includes("/") && !n.startsWith("__MACOSX")
		);

		for (const req of REQUIRED_FILES) {
			if (!names.includes(req)) {
				return { ok: false, error: `压缩包缺少 ${req}` };
			}
		}

		// 先校验索引,再落盘(避免写了一半才发现包不对)
		const metaText = strFromU8(files["_meta.json"]);
		let meta: { count?: number; shards?: string[] };
		try {
			meta = JSON.parse(metaText);
		} catch {
			return { ok: false, error: "_meta.json 不是合法 JSON" };
		}
		if (!meta || !Array.isArray(meta.shards) || meta.shards.length === 0) {
			return { ok: false, error: "词典索引文件无效" };
		}

		if (!(await host.adapter.exists(dir))) {
			await host.adapter.mkdir(dir).catch(() => undefined);
		}

		let written = 0;
		for (const name of names) {
			await host.adapter.write(`${dir}/${name}`, strFromU8(files[name]));
			written++;
		}

		return {
			ok: true,
			files: written,
			shards: meta.shards.length,
			words: meta.count,
		};
	} catch (e) {
		return { ok: false, error: (e as Error)?.message || String(e) };
	}
}

/** 删除已安装的词典(用于「重新下载」)。 */
export async function removeDict(host: DictHost): Promise<void> {
	const dir = dictDir(host);
	try {
		if (host.adapter.rmdir && (await host.adapter.exists(dir))) {
			await host.adapter.rmdir(dir, true);
		}
	} catch {
		/* 删不掉就算了,安装时会覆盖 */
	}
}
