// 离线词典的自动下载与解压。
//
// 词典(ECDICT,约 56MB / 27 个分片)不放进插件包,改为首次启动时从 GitHub Release 下载:
//   https://github.com/zhaohongxuan/read-lens/releases/download/dict-v1/dict.zip
//
// 流程:检查是否已安装 -> requestUrl 下载(主进程请求,不受 CORS 限制)
//      -> fflate 解压 -> 写入插件目录的 dict/ -> 校验 _meta.json
//
// 失败时插件仍可用(只是重点词没有音标与释义),可随时重新下载。

import { unzipSync, strFromU8 } from "fflate";
import { requestUrl, Notice } from "obsidian";

/** 词典版本(对应 GitHub Release 的 tag)。 */
export const DICT_VERSION = "dict-v1";
export const DICT_RELEASE_BASE =
	"https://github.com/zhaohongxuan/read-lens/releases/download";
export const DICT_URL = `${DICT_RELEASE_BASE}/${DICT_VERSION}/dict.zip`;

/** 预期内容:解压后必须包含这些文件。 */
const REQUIRED_FILES = ["_meta.json", "_lemma.json"];

export interface DictHost {
	/** vault adapter(读写插件目录) */
	adapter: {
		exists(path: string): Promise<boolean>;
		read(path: string): Promise<string>;
		write(path: string, data: string): Promise<void>;
		mkdir(path: string): Promise<void>;
	};
	/** 插件目录(相对 vault 根,如 .obsidian/plugins/read-lens) */
	pluginDir: string;
}

export interface DownloadResult {
	ok: boolean;
	/** 已安装(无需下载) */
	alreadyInstalled?: boolean;
	/** 写入的文件数 */
	files?: number;
	/** 失败原因 */
	error?: string;
}

/** 词典是否已安装(以 _meta.json 为准)。 */
export async function isDictInstalled(host: DictHost): Promise<boolean> {
	try {
		return await host.adapter.exists(`${host.pluginDir}/dict/_meta.json`);
	} catch {
		return false;
	}
}

/** 读取已安装词典的版本标记(没有则 null)。 */
export async function installedDictVersion(host: DictHost): Promise<string | null> {
	try {
		const path = `${host.pluginDir}/dict/_meta.json`;
		if (!(await host.adapter.exists(path))) return null;
		const meta = JSON.parse(await host.adapter.read(path)) as { version?: string };
		return meta.version ?? DICT_VERSION;
	} catch {
		return null;
	}
}

/**
 * 下载并安装离线词典。
 * @param onProgress 状态文案回调(用于 Notice)
 */
export async function downloadDict(
	host: DictHost,
	onProgress?: (msg: string) => void
): Promise<DownloadResult> {
	const dir = `${host.pluginDir}/dict`;

	try {
		onProgress?.("正在下载离线词典(约 17MB)…");
		const resp = await requestUrl({ url: DICT_URL, method: "GET" });
		if (resp.status < 200 || resp.status >= 300) {
			return { ok: false, error: `HTTP ${resp.status}` };
		}
		const buf = resp.arrayBuffer;
		if (!buf) return { ok: false, error: "响应为空" };

		onProgress?.("正在解压…");
		const files = unzipSync(new Uint8Array(buf));

		// 只取需要的 json 文件,跳过目录项
		const names = Object.keys(files).filter(
			(n) => n.endsWith(".json") && !n.includes("/")
		);
		for (const req of REQUIRED_FILES) {
			if (!names.includes(req)) {
				return { ok: false, error: `压缩包缺少 ${req}` };
			}
		}

		if (!(await host.adapter.exists(dir))) {
			await host.adapter.mkdir(dir).catch(() => undefined);
		}

		let written = 0;
		for (const name of names) {
			const text = strFromU8(files[name]);
			await host.adapter.write(`${dir}/${name}`, text);
			written++;
		}

		// 校验:能解析 _meta.json 才算成功
		const meta = JSON.parse(await host.adapter.read(`${dir}/_meta.json`)) as {
			count?: number;
			shards?: string[];
		};
		if (!meta || !Array.isArray(meta.shards) || meta.shards.length === 0) {
			return { ok: false, error: "词典索引文件无效" };
		}

		return { ok: true, files: written };
	} catch (e) {
		return { ok: false, error: (e as Error)?.message || String(e) };
	}
}

/** 便捷入口:确保词典可用(已装则直接返回)。 */
export async function ensureDict(
	host: DictHost,
	onProgress?: (msg: string) => void
): Promise<DownloadResult> {
	if (await isDictInstalled(host)) return { ok: true, alreadyInstalled: true };
	return downloadDict(host, onProgress);
}

/** 删除已安装的词典(用于「重新下载」)。 */
export async function removeDict(host: DictHost): Promise<void> {
	const dir = `${host.pluginDir}/dict`;
	try {
		if (await host.adapter.exists(dir)) {
			await (host.adapter as unknown as { rmdir(p: string, r?: boolean): Promise<void> }).rmdir(
				dir,
				true
			);
		}
	} catch {
		/* 删不掉就算了,下载时会覆盖 */
	}
}

/** 统一的 Notice 提示(避免各处重复 new Notice)。 */
export function notify(msg: string, timeout = 4000): void {
	new Notice(msg, timeout);
}
