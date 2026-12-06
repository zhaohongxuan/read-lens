// OpenAI 兼容 Chat Completions 客户端。
//
// 用 Obsidian 的 requestUrl 而不是浏览器 fetch:云端/本机网关的 CORS 不保证放行
// Obsidian 的 app:// 来源,requestUrl 走主进程,天然不受 CORS 限制。
// 代价是没有真正的流式;对「一次分析一句话」的场景,非流式足够,实现也更稳。
//
// 一次只跑一个请求(本地/网关资源有限,排队比并发稳)。
//
// 为了可测试:网络请求通过 Requester 注入。默认 requester 用 Obsidian requestUrl,
// 测试时注入假的,于是本文件在不启动 Obsidian 的情况下也能跑(node --test)。

export interface LLMConfig {
	baseUrl: string;
	apiKey: string;
	model: string;
	temperature: number;
	/** 推理强度(传给 OpenAI 兼容端点的 reasoning_effort)。"none" 关闭思维链,显著提速。 */
	reasoningEffort?: string;
}

export interface LLMResult {
	/** 模型原始输出文本(已按小节切分前的全文) */
	text: string;
}

/** 一个最小的 HTTP POST 响应结构,兼容 Obsidian requestUrl 的子集。 */
export interface HttpResult {
	status: number;
	text?: string;
	json?: unknown;
}

export interface HttpRequest {
	url: string;
	method: string;
	headers: Record<string, string>;
	body: string;
}

/** 可注入的请求器。真实环境用 Obsidian requestUrl;测试注入假实现。 */
export type Requester = (req: HttpRequest) => Promise<HttpResult>;

export class LLMError extends Error {}

export class LLMClient {
	private queue: Promise<unknown> = Promise.resolve();

	constructor(
		private cfg: () => LLMConfig,
		private requester: Requester
	) {}

	get available(): boolean {
		const c = this.cfg();
		return c.baseUrl.trim().length > 0 && c.model.trim().length > 0;
	}

	/** 串行排队执行。 */
	private enqueue<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.queue.then(fn, fn);
		this.queue = run.catch(() => undefined);
		return run;
	}

	/**
	 * 发起一次对话,返回完整文本。
	 * 用注入的 requester(主进程请求,不受 CORS 影响)。
	 */
	async chat(
		system: string,
		user: string,
		opts: { maxTokens?: number; signal?: AbortSignal } = {}
	): Promise<string> {
		const c = this.cfg();
		if (!this.available) throw new LLMError("未配置 LLM");

		return this.enqueue(async () => {
			const url = joinUrl(c.baseUrl, "/chat/completions");

			const headers: Record<string, string> = {
				"Content-Type": "application/json",
			};
			if (c.apiKey.trim()) headers["Authorization"] = `Bearer ${c.apiKey.trim()}`;

			let resp: HttpResult;
			try {
				const payload: Record<string, unknown> = {
					model: c.model,
					temperature: c.temperature,
					max_tokens: opts.maxTokens ?? 1200,
					messages: [
						{ role: "system", content: system },
						{ role: "user", content: user },
					],
				};
				if (c.reasoningEffort) payload.reasoning_effort = c.reasoningEffort;
				resp = await this.requester({
					url,
					method: "POST",
					headers,
					body: JSON.stringify(payload),
				});
			} catch (e) {
				throw new LLMError(`请求失败:${(e as Error).message || e}`);
			}

			if (resp.status < 200 || resp.status >= 300) {
				const body = (resp.text || "").slice(0, 300);
				throw new LLMError(`HTTP ${resp.status} ${body}`);
			}

			/** OpenAI 兼容响应里我们只关心这一段 */
			interface ChatCompletion {
				choices?: { message?: { content?: unknown } }[];
			}
			let json: ChatCompletion | undefined = resp.json as ChatCompletion | undefined;
			if (json === undefined) {
				try {
					json = JSON.parse(resp.text || "") as ChatCompletion;
				} catch {
					throw new LLMError("响应不是合法 JSON");
				}
			}
			const content = json?.choices?.[0]?.message?.content;
			if (typeof content !== "string") {
				throw new LLMError("响应缺少 choices[0].message.content");
			}
			return content;
		});
	}
}

/** 拼接 base 与 path,避免双斜杠。base 若已含 /v1 也能正确处理。 */
export function joinUrl(base: string, path: string): string {
	const b = base.replace(/\/+$/, "");
	const p = path.replace(/^\/+/, "");
	return `${b}/${p}`;
}
