// 阅读库:分析状态与统计。纯函数。
//
// 状态**不单独存**,而是直接看侧车 .readlens/<笔记>.json:
//   未分析  —— 侧车不存在(或没有任何分块)
//   部分分析 —— 侧车里存在失败/缺失的分块
//   已分析  —— 侧车存在且所有分块都成功
//
// 注意:这里**不**校验「笔记是否被改过」—— 那需要读全文重算分块哈希,
// 对 170 篇的库来说太贵。笔记被改后,打开精读视图时 A3 的失效逻辑会只重算变动块。

import { summarize, type ArticleStore } from "../article/store";
import type { LibraryItem } from "./index";

export type LibStatus = "unanalyzed" | "partial" | "analyzed";

export interface ItemStatus {
	status: LibStatus;
	chunks: number;
	vocab: number;
	difficult: number;
	failed: number;
}

/** 由侧车内容判定状态与统计。 */
export function statusFromStore(store: ArticleStore | null | undefined): ItemStatus {
	if (!store || !Array.isArray(store.chunks) || store.chunks.length === 0) {
		return { status: "unanalyzed", chunks: 0, vocab: 0, difficult: 0, failed: 0 };
	}
	const s = summarize(store.chunks);
	const hasError = s.failed > 0;
	return {
		status: hasError ? "partial" : "analyzed",
		chunks: s.chunks,
		vocab: s.vocab,
		difficult: s.difficult,
		failed: s.failed,
	};
}

/** 状态的中文标签。 */
export function statusLabel(status: LibStatus): string {
	switch (status) {
		case "analyzed":
			return "已分析";
		case "partial":
			return "部分分析";
		default:
			return "未分析";
	}
}

export type StatusFilter = "all" | "unanalyzed" | "partial" | "analyzed";

/** 按状态筛选(传入 path -> status 的映射)。 */
export function filterByStatus(
	items: LibraryItem[],
	statuses: Map<string, LibStatus>,
	filter: StatusFilter
): LibraryItem[] {
	if (filter === "all") return items.slice();
	return items.filter((it) => (statuses.get(it.path) ?? "unanalyzed") === filter);
}

/** 各状态的计数(用于筛选按钮上的数字)。 */
export function countByStatus(
	items: LibraryItem[],
	statuses: Map<string, LibStatus>
): Record<StatusFilter, number> {
	const out: Record<StatusFilter, number> = {
		all: items.length,
		unanalyzed: 0,
		partial: 0,
		analyzed: 0,
	};
	for (const it of items) {
		const s = statuses.get(it.path) ?? "unanalyzed";
		out[s]++;
	}
	return out;
}
