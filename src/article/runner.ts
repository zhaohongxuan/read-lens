// 整篇文章分析:分块并发分析编排。
//
// 纯逻辑:LLM 调用通过注入的 chat 函数提供,因此可用假实现单测
// (并发、失败隔离、取消、进度回调都不需要真实网络)。
//
// 设计要点:
//   - 小并发(默认 2):网关是共享资源,不宜过高
//   - 单块失败不影响其它块(记 error 字段)
//   - 支持取消(AbortSignal)
//   - 每块完成立刻回调,视图层可以流式出卡片

import type { Chunk } from "./chunk";
import {
	buildArticleSystemPrompt,
	buildArticleUserPrompt,
	buildVocabOnlySystemPrompt,
	parseArticleAnalysis,
	parseVocabOnly,
} from "./prompt";
import type { ChunkResult } from "./store";

export interface RunnerDeps {
	/** 发一次对话,返回模型输出文本 */
	chat: (system: string, user: string, opts?: { maxTokens?: number }) => Promise<string>;
	/** 模型名(写入结果,便于失效判断) */
	model: string;
	maxVocab?: number;
	maxDifficult?: number;
	maxPhrases?: number;
	/**
	 * 用户词汇水平:「已掌握最常用的 N 个词」。
	 * 给了就写进 system prompt,让模型别挑这些常见词。
	 */
	vocabLevel?: number;
	/**
	 * 候选生词:本块里超出用户水平的词(本地词典算出来,不花 token)。
	 * 给了就拼进 user prompt,让模型优先从里面挑。
	 */
	candidatesFor?: (chunk: Chunk) => Promise<string[]> | string[];
	/** 只重选重点词(不动难点句);结果里 difficult 为空数组 */
	vocabOnly?: boolean;
	/** 并发数,默认 2 */
	concurrency?: number;
	/** 每块最大输出 token,默认 2500 */
	maxTokens?: number;
}

export interface RunnerCallbacks {
	onChunkStart?: (index: number, total: number) => void;
	/**
	 * 每块完成立刻回调。**可以是异步的** —— analyzeChunks 会等它结束才返回,
	 * 所以回调里的收尾(补词典、渲染、写盘)不会晚于整体结束。
	 * 回调抛错 / reject 会让 analyzeChunks 整体 reject。
	 */
	onChunkDone?: (index: number, result: ChunkResult) => void | Promise<void>;
	onChunkError?: (index: number, message: string) => void;
}

/** 分析单个分块。失败时返回带 error 的结果(不抛)。 */
export async function analyzeChunk(
	chunk: Chunk,
	deps: RunnerDeps
): Promise<ChunkResult> {
	try {
		const candidates = deps.candidatesFor ? await deps.candidatesFor(chunk) : undefined;
		const system = deps.vocabOnly
			? buildVocabOnlySystemPrompt({ maxVocab: deps.maxVocab, vocabLevel: deps.vocabLevel })
			: buildArticleSystemPrompt({
					maxVocab: deps.maxVocab,
					maxDifficult: deps.maxDifficult,
					maxPhrases: deps.maxPhrases,
					vocabLevel: deps.vocabLevel,
				});
		const raw = await deps.chat(system, buildArticleUserPrompt(chunk.text, candidates), {
			maxTokens: deps.maxTokens ?? 2500,
		});
		// 只重选重点词时不动难点句与词组(mergeVocab 也不会覆盖它们)
		const parsed = deps.vocabOnly
			? { vocab: parseVocabOnly(raw), difficult: [], phrases: [] }
			: parseArticleAnalysis(raw);
		return {
			hash: chunk.hash,
			words: chunk.words,
			vocab: parsed.vocab,
			difficult: parsed.difficult,
			phrases: parsed.phrases,
			model: deps.model,
			at: new Date().toISOString(),
		};
	} catch (e) {
		return {
			hash: chunk.hash,
			words: chunk.words,
			vocab: [],
			difficult: [],
			phrases: [],
			model: deps.model,
			at: new Date().toISOString(),
			error: (e as Error)?.message || String(e),
		};
	}
}

/**
 * 分析一组分块(小并发)。
 * @param signal 取消信号;已取消时未开始的块直接跳过
 * @returns 与 chunks 等长、顺序一致的结果数组
 */
export async function analyzeChunks(
	chunks: Chunk[],
	deps: RunnerDeps,
	cb: RunnerCallbacks = {},
	signal?: AbortSignal
): Promise<ChunkResult[]> {
	const results: (ChunkResult | undefined)[] = new Array(chunks.length);
	const concurrency = Math.max(1, Math.min(deps.concurrency ?? 2, chunks.length || 1));
	let next = 0;

	const worker = async () => {
		for (;;) {
			const i = next++;
			if (i >= chunks.length) return;
			if (signal?.aborted) {
				results[i] = {
					hash: chunks[i].hash,
					words: chunks[i].words,
					vocab: [],
					difficult: [],
					phrases: [],
					model: deps.model,
					error: "已取消",
				};
				continue;
			}
			cb.onChunkStart?.(i, chunks.length);
			const r = await analyzeChunk(chunks[i], deps);
			results[i] = r;
			if (r.error) cb.onChunkError?.(i, r.error);
			// 等回调结束再取下一块:回调里可能还有异步收尾(例如查词典补音标)。
			// 不等的话 analyzeChunks 返回后这些回调才到,视图的「完成」状态会被它们盖掉(踩过)。
			else await cb.onChunkDone?.(i, r);
		}
	};

	await Promise.all(Array.from({ length: concurrency }, () => worker()));

	// 兜底:理论上不会缺,补齐以保证等长
	return results.map(
		(r, i) =>
			r ?? {
				hash: chunks[i].hash,
				words: chunks[i].words,
				vocab: [],
				difficult: [],
				phrases: [],
				model: deps.model,
				error: "未执行",
			}
	);
}
