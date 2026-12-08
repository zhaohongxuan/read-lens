// 已掌握词汇的判断。纯函数。
//
// 已掌握 = 生词本里阶段为 mastered 的词(见 vocab/book.ts 的 masteredWords)。
// 以前存在单独的「已掌握词汇」Canvas,现在已合并进生词本,首次加载时自动迁移(main.ts)。
//
// 作用:已掌握的词不会出现在文章精读的单词卡片里,也不会做弱高亮。

/** 该词是否已掌握。 */
export function isMastered(set: Set<string>, word: string): boolean {
	return set.has(word.trim().toLowerCase());
}
