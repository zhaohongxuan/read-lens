// AnkiConnect 旧版(v6)协议的纯逻辑:请求体构造、响应解析、错误类型。
// 不依赖 obsidian / 网络,可单测;真正发请求的客户端在 connect.ts。
//
// 为什么用旧版接口:动作名与参数多年未变,老版本 AnkiConnect 也能用;
// 新版 /api/v1 是 JSON-RPC 2.0,以后要迁只换 connect.ts。

/** AnkiConnect 协议版本。 */
export const ANKI_API_VERSION = 6;

export interface AnkiRequest {
	action: string;
	version: number;
	params: Record<string, unknown>;
	/** AnkiConnect 配置了 apiKey 时带上 */
	key?: string;
}

/** AnkiConnect 调用失败(连接不上 / 返回 error / 响应格式不对)。 */
export class AnkiError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "AnkiError";
	}
}

export function buildRequest(
	action: string,
	params: Record<string, unknown> = {},
	key?: string
): AnkiRequest {
	const req: AnkiRequest = { action, version: ANKI_API_VERSION, params };
	const k = (key ?? "").trim();
	if (k) req.key = k;
	return req;
}

/** 解析 AnkiConnect 的响应 `{result, error}`;失败抛 AnkiError。 */
export function parseResponse<T>(raw: string, action: string): T {
	let j: unknown;
	try {
		j = JSON.parse(raw);
	} catch {
		throw new AnkiError(`AnkiConnect 返回的不是 JSON(${action})`);
	}
	if (!j || typeof j !== "object" || !("error" in j) || !("result" in j)) {
		throw new AnkiError(`AnkiConnect 响应格式不对(${action})`);
	}
	const env = j as { result: T; error: string | null };
	if (env.error !== null && env.error !== undefined) {
		throw new AnkiError(env.error || `AnkiConnect 调用失败(${action})`);
	}
	return env.result;
}

/** Anki 拒绝新增时,重复卡片的报错里带 duplicate 字样。 */
export function isDuplicateError(message: string): boolean {
	return /duplicate/i.test(message);
}
