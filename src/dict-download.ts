// 离线词典的自动下载(依赖 obsidian:requestUrl 走主进程,不受 CORS 限制)。
//
// 纯逻辑(解压/校验/落盘)在 dict-install.ts,这里只负责:
//   1) 判断是否需要下载
//   2) 发请求拿字节
//   3) 交给 dict-install 安装
//   4) 用 Notice 反馈进度
//
// 失败时插件仍可用(只是重点词没有音标与释义),可随时重新下载。

import { requestUrl, Notice } from "obsidian";
import {
	DICT_URL,
	DICT_VERSION,
	installDictFromZip,
	isDictInstalled,
	removeDict,
	type DictHost,
	type InstallResult,
} from "./dict-install";

export { DICT_URL, DICT_VERSION, isDictInstalled, removeDict };
export type { DictHost, InstallResult };

/** 下载并安装离线词典。 */
export async function downloadDict(
	host: DictHost,
	onProgress?: (msg: string) => void
): Promise<InstallResult> {
	try {
		onProgress?.("正在下载离线词典(约 17MB)…");
		const resp = await requestUrl({ url: DICT_URL, method: "GET" });
		if (resp.status < 200 || resp.status >= 300) {
			return { ok: false, error: `HTTP ${resp.status}` };
		}
		const buf = resp.arrayBuffer;
		if (!buf) return { ok: false, error: "响应为空" };

		onProgress?.("正在解压…");
		return await installDictFromZip(host, new Uint8Array(buf));
	} catch (e) {
		return { ok: false, error: (e as Error)?.message || String(e) };
	}
}

/** 确保词典可用:已装则直接返回,未装才下载。 */
export async function ensureDict(
	host: DictHost,
	onProgress?: (msg: string) => void
): Promise<InstallResult> {
	if (await isDictInstalled(host)) return { ok: true, alreadyInstalled: true };
	return downloadDict(host, onProgress);
}

/** 强制重新下载(先删旧文件)。 */
export async function redownloadDict(
	host: DictHost,
	onProgress?: (msg: string) => void
): Promise<InstallResult> {
	await removeDict(host);
	return downloadDict(host, onProgress);
}

/** 统一的 Notice 提示。 */
export function notify(msg: string, timeout = 4000): void {
	new Notice(msg, timeout);
}
