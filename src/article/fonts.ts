// 文章正文字体的预设(纯数据,不依赖 DOM / obsidian)。
//
// 字体栈写在 styles.css:每个 id 对应一条 `.read-lens-article--font-<id>` 规则,
// 这里只管 id 与显示名 —— 视图层只切根容器的 class,不写行内样式。
// test/article-fonts.test.mjs 会核对「这里的 id」与「styles.css 里的规则」一致,两边不会悄悄走样。
//
// 全部是系统自带字体(不打包字体文件);没装的字体由字体栈里后面的名字自动顶上。

export interface ArticleFont {
	/** CSS 安全的 id(小写字母 / 数字 / 连字符),也是设置里存的值 */
	id: string;
	/** 下拉里显示的名称 */
	label: string;
}

/** 默认:跟随 Obsidian 主题设置的字体(不写 font-family)。 */
export const DEFAULT_ARTICLE_FONT = "theme";

export const ARTICLE_FONTS: readonly ArticleFont[] = [
	{ id: "theme", label: "跟随主题" },
	// 拉丁无衬线
	{ id: "sf", label: "SF Pro(系统默认)" },
	{ id: "helvetica", label: "Helvetica Neue" },
	{ id: "avenir", label: "Avenir Next" },
	// 拉丁衬线
	{ id: "georgia", label: "Georgia" },
	{ id: "charter", label: "Charter" },
	{ id: "palatino", label: "Palatino" },
	{ id: "times", label: "Times New Roman" },
	// 中文
	{ id: "pingfang", label: "PingFang SC(苹方)" },
	{ id: "songti", label: "Songti SC(宋体)" },
	{ id: "kaiti", label: "Kaiti SC(楷体)" },
	{ id: "heiti", label: "Heiti SC(黑体)" },
	{ id: "yuanti", label: "Yuanti SC(圆体)" },
];

/** 根容器上的 class 名(跟随主题没有 class)。 */
export function fontClass(id: string): string {
	return `read-lens-article--font-${id}`;
}

/**
 * 旧版(只在 PR 里存在过、没发布)的「无衬线 / 衬线」两个选项:并入对应的具名预设,
 * 免得已经选过的人升级后悄悄变回默认。无衬线 = 系统默认;衬线当时实际渲染成 Georgia + 宋体。
 */
const LEGACY_IDS: Record<string, string> = { sans: "sf", serif: "georgia" };

/** 把设置里的值规整成认识的 id;不认识的(旧数据 / 手改 data.json)一律回落到默认。 */
export function normalizeFontId(v: unknown): string {
	if (typeof v !== "string" || !v) return DEFAULT_ARTICLE_FONT;
	if (ARTICLE_FONTS.some((f) => f.id === v)) return v;
	return LEGACY_IDS[v] ?? DEFAULT_ARTICLE_FONT;
}
