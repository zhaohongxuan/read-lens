// 整篇文章分析:句中词的归属判定与分组排布。纯函数。
//
// 方案 B:右栏两列 —— 第一列放难点卡片(以及不在句中的词),
// 第二列放「句中词」卡片,用短连线从父卡片连过去。
//
// 归属规则:词与哪条难点句重叠最多就归给哪句;重叠相同归给更靠前的那句。

export interface Range {
	start: number;
	end: number;
}

/** 两个区间的重叠长度(不相交为 0)。 */
export function overlapLength(a: Range, b: Range): number {
	const s = Math.max(a.start, b.start);
	const e = Math.min(a.end, b.end);
	return e > s ? e - s : 0;
}

/**
 * 找到与 child 重叠最多的 parent 下标;都不重叠返回 -1。
 * 重叠长度相同取下标更小(更靠前)的那个。
 */
export function assignParent(child: Range, parents: Range[]): number {
	let best = -1;
	let bestLen = 0;
	for (let i = 0; i < parents.length; i++) {
		const len = overlapLength(child, parents[i]);
		if (len > bestLen) {
			bestLen = len;
			best = i;
		}
	}
	return best;
}

export interface Grouped<T> {
	/** 不属于任何父区间的项 */
	standalone: T[];
	/** 父区间下标 -> 归属它的项 */
	byParent: Map<number, T[]>;
}

/** 把一组子区间按归属分到各父区间下。 */
export function groupByParent<T extends Range>(
	children: T[],
	parents: Range[]
): Grouped<T> {
	const standalone: T[] = [];
	const byParent = new Map<number, T[]>();
	for (const c of children) {
		const p = assignParent(c, parents);
		if (p < 0) {
			standalone.push(c);
			continue;
		}
		const list = byParent.get(p);
		if (list) list.push(c);
		else byParent.set(p, [c]);
	}
	return { standalone, byParent };
}

// ---------------------------------------------------------------- 分组排布

export interface GroupSpec {
	/** 父卡片的锚点 y(用于对齐文章);null 表示无锚点,顺延排布 */
	anchorTop: number | null;
	/** 父卡片高度 */
	parentH: number;
	/** 各子卡片高度(按显示顺序;折叠未显示的不传) */
	childHs: number[];
}

export interface GroupLayout {
	/** 父卡片 top */
	parentTop: number;
	/** 各子卡片 top(与父卡片顶部对齐后向下堆叠) */
	childTops: number[];
	/** 这一组占用的底部位置 */
	bottom: number;
}

/**
 * 按组自上而下排布:每组顶部对齐父锚点(但不与上一组重叠)。
 *
 * @param opts.start 第一组的最小 top(默认 0)
 * @param opts.childrenBelow
 *   false(默认):子卡片与父卡片**顶部对齐**后向下堆叠 —— 适合「子卡片在另一列」的布局
 *   true:子卡片排在父卡片**下方** —— 适合「同一列」的布局(否则会和父卡片重叠)
 */
export function layoutGroups(
	groups: GroupSpec[],
	gap = 12,
	opts: { childrenBelow?: boolean; start?: number } = {}
): GroupLayout[] {
	const out: GroupLayout[] = [];
	let prevBottom = -Infinity;
	// start:第一组最早从哪里开始(右栏顶部有摘要卡片时,卡片要排在它下面)
	const start = Math.max(0, opts.start ?? 0);
	for (const g of groups) {
		const base = prevBottom === -Infinity ? start : prevBottom + gap;
		const parentTop = g.anchorTop === null ? base : Math.max(g.anchorTop, base);

		const childTops: number[] = [];
		let y = opts.childrenBelow ? parentTop + g.parentH + gap : parentTop;
		for (const h of g.childHs) {
			childTops.push(y);
			y += h + gap;
		}

		const parentBottom = parentTop + g.parentH;
		const lastChildBottom =
			g.childHs.length > 0
				? childTops[childTops.length - 1] + g.childHs[g.childHs.length - 1]
				: -Infinity;
		const bottom = Math.max(parentBottom, lastChildBottom);

		out.push({ parentTop, childTops, bottom });
		prevBottom = bottom;
	}
	return out;
}

/** 每组最多显示几个子卡片(其余折叠)。 */
export const MAX_CHILDREN_SHOWN = 3;
