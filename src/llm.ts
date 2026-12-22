// OpenAI 兼容 Chat Completions 客户端。
//
// 用 Obsidian 的 requestUrl 而不是浏览器 fetch:云端/本机网关的 CORS 不保证放行
// Obsidian 的 app:// 来源,requestUrl 走主进程,天然不受 CORS 限制。
// 代价是没有真正的流式;对「一次分析一句话」的场景,非流式足够,实现也更稳。
//
// 同时最多跑 N 个请求(N 来自配置,默认 1 = 串行排队)。实测本机网关 4 路并发不减速,
// 翻译 / 分析能快 2~3 倍;网关扛不住时把并发数调回 1。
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
	/** 同时在跑的请求数上限;不传 = 1(串行排队)。 */
	concurrency?: number;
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
	/** 正在跑的请求数 */
	private running = 0;
	/** 等名额的请求(先到先得) */
	private waiting: (() => void)[] = [];

	constructor(
		private cfg: () => LLMConfig,
		private requester: Requester
	) {}

	get available(): boolean {
		const c = this.cfg();
		return c.baseUrl.trim().length > 0 && c.model.trim().length > 0;
	}

	/** 同时在跑的请求数上限(至少 1)。每次读配置,设置改了立刻生效。 */
	private get limit(): number {
		const n = Math.floor(Number(this.cfg().concurrency));
		return Number.isFinite(n) && n >= 1 ? n : 1;
	}

	/** 领一个名额;满了就排队。返回释放函数(只调一次)。 */
	private acquire(): Promise<() => void> {
		if (this.running < this.limit) {
			this.running++;
			return Promise.resolve(() => this.release());
		}
		return new Promise((resolve) => {
			this.waiting.push(() => {
				this.running++;
				resolve(() => this.release());
			});
		});
	}

	/** 归还名额,并把空出来的名额交给排队中的请求(上限调大后也在这里补发)。 */
	private release(): void {
		this.running--;
		while (this.running < this.limit && this.waiting.length > 0) {
			this.waiting.shift()?.();
		}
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

		const release = await this.acquire();
		try {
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
		} finally {
			// 成功、失败、请求器抛异常都要归还名额,否则后面的请求会一直排队
			release();
		}
	}
}

/** 拼接 base 与 path,避免双斜杠。base 若已含 /v1 也能正确处理。 */
export function joinUrl(base: string, path: string): string {
	const b = base.replace(/\/+$/, "");
	const p = path.replace(/^\/+/, "");
	return `${b}/${p}`;
}
