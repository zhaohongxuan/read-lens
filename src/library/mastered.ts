// 已掌握词汇表(黑名单)。纯函数。
//
// 存成 vault 里的一个 Canvas(默认「已掌握词汇.canvas」),和生词本一样是可视化卡片:
//   - 一个词一张卡片节点
//   - 用户可以在 Canvas 里直接拖拽/删除
//   - 读取时从卡片标题里解析出词
//
// 作用:表里的词不会出现在文章精读的单词卡片里,也不会做弱高亮。

import {
	addCardsToDoc,
	existingWords,
	parseCanvas,
	wordFromNodeText,
	type CanvasDoc,
	type VocabCard,
} from "../canvas";

/** 从 Canvas 内容解析出已掌握的词集合。 */
export function masteredWordsFromCanvas(raw: string | null | undefined): Set<string> {
	if (!raw) return new Set();
	return existingWords(parseCanvas(raw));
}

/** 在 Canvas 文档里加入一个已掌握词(已存在则不加)。 */
export function addMasteredToDoc(
	doc: CanvasDoc,
	card: VocabCard
): { doc: CanvasDoc; added: boolean } {
	const key = card.word.trim().toLowerCase();
	if (!key) return { doc, added: false };
	if (existingWords(doc).has(key)) return { doc, added: false };
	const r = addCardsToDoc(doc, [card]);
	return { doc: r.doc, added: r.added.length > 0 };
}

/** 从 Canvas 文档里移除一个已掌握词(只删该词的卡片节点,不动连线以外的其它内容)。 */
export function removeMasteredFromDoc(doc: CanvasDoc, word: string): CanvasDoc {
	const key = word.trim().toLowerCase();
	if (!key) return doc;
	const removedIds = new Set(
		doc.nodes
			.filter((n) => n.type === "text" && wordFromNodeText(n.text) === key)
			.map((n) => n.id)
	);
	if (removedIds.size === 0) return doc;
	return {
		nodes: doc.nodes.filter((n) => !removedIds.has(n.id)),
		// 顺带清掉指向被删节点的连线,避免悬空边
		edges: doc.edges.filter((e) => !removedIds.has(e.fromNode) && !removedIds.has(e.toNode)),
	};
}

/** 该词是否已掌握。 */
export function isMastered(set: Set<string>, word: string): boolean {
	return set.has(word.trim().toLowerCase());
}
