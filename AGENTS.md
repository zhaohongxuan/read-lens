# AGENTS.md

This file provides guidance to AI coding agents working with code in this repository.

## Overview

**ReadLens** (`read-lens`) is an Obsidian plugin for reading English inside Obsidian.
Select an English sentence in a note → a floating card appears with:

- **语境解读 / 结构 / 语法点** — LLM (OpenAI-compatible) analysis that explains the
  sentence **in its surrounding context**, not a mechanical translation.
- **重点词汇** — key vocabulary extracted offline and looked up locally in an
  ECDICT dictionary (phonetic, POS, Chinese definition).
- **翻译** — fluent Chinese translation.
- Each word can be added to a **Canvas vocabulary notebook** (`.canvas`), one
  card node per word, de-duplicated, laid out on a grid.

Design intent (mirrors the referenced `wordfolio-obsidian` but is a *reading
assistant*, not a dictionary/reviewer): selection is a deliberate action, so the
card is **sticky** (only closes on outside click / Esc); a small lens button
appears first so reading is not interrupted. Hover lookup is intentionally NOT
implemented in this version.

## Build & Development Commands

```bash
npm install            # install deps
npm run dev            # esbuild watch -> main.js
npm run build          # tsc typecheck + esbuild production bundle -> main.js
npm run build:dict     # build offline dictionary shards from vendor/ -> dict/
npm run deploy         # build + copy into vault + register in community-plugins.json
npm test               # node --test over test/*.test.mjs
```

- Deploy target vault defaults to the main iCloud vault. Override with
  `node tools/deploy.mjs --vault "/path/to/vault"` or `READ_LENS_VAULT`.
- The offline dictionary (`dict/`, ~48 MB, 27 letter shards) is produced by
  `tools/build-dict.mjs` from `vendor/ecdict.csv` + `vendor/lemma.en.txt`
  (downloaded from https://github.com/skywind3000/ECDICT). `deploy` copies it
  into the plugin folder; without it, vocabulary shows bare words only.

## Architecture

```
src/
  main.ts          Plugin entry. Wires selection → lens icon → popover → LLM/dict.
  settings.ts      Settings interface, DEFAULT_SETTINGS, settings tab.
  selection.ts     (pure, DOM-only) Capture selection, note-content whitelist,
                   sentence-boundary split, context-before/after extraction.
  trigger-icon.ts  Small lens button beside the selection.
  popover.ts       Sticky floating card; renders sections in sectionOrder.
  prompt.ts        (pure) SYSTEM prompt + user prompt builder + output parser.
  llm.ts           OpenAI-compatible client via Obsidian requestUrl (CORS-free),
                   serialized queue.
  dict.ts          (pure w/ injected loaders) ECDICT shard lookup + lemma fallback.
  tokenize.ts      (pure) tokenize, stopwords, pickKeyWords scoring, mergeTerms.
  lemma.ts         (pure) irregular table + suffix rules → lemma candidates.
  canvas.ts        (pure) canvas node text, grid layout, de-dup, addCardsToDoc.
```

### Key design points

- **Pure modules for testability.** `selection`, `prompt`, `tokenize`, `lemma`,
  `canvas`, and the lookup logic of `dict` do not import `obsidian`; they are
  unit-tested by bundling each `.ts` with esbuild into a temp `.mjs` and running
  `node --test`. `dict.ts` takes shard/lemma loaders as injected functions; the
  real file reader lives in `main.ts` (`readJson`).
- **CORS-free LLM.** Always use Obsidian `requestUrl` (main-process request),
  never browser `fetch`. Non-streaming is fine for one-sentence analysis.
- **Context-aware analysis.** `selection.ts` grabs N sentences before/after
  (`contextBefore`/`contextAfter` settings). `prompt.ts` feeds them to the LLM
  and asks for a `### 语境解读` section first — the primary requirement.
- **Vocabulary is local-first.** `pickKeyWords` proposes candidates without
  spending tokens; `dict.lookupMany` enriches with phonetic/POS/meaning. LLM
  `keyTerms` (if any) are merged ahead of local candidates via `mergeTerms`.
- **Canvas is pure.** All layout/de-dup is in `canvas.ts`; `main.ts` only does
  file I/O (`vault.process` atomic read-modify-write) and maps `VocabItem`→`VocabCard`.
- **Ordering & caching.** Sections render in `settings.sectionOrder` (default
  `context, structure, grammar, vocab, translation`). Analysis results cached by
  `sentence + context + model`; a generation counter drops stale async results.

### Testing

Tests live in `test/*.test.mjs`, run with `npm test` (`node --test`). Each test
bundles a specific `src/*.ts` via esbuild to a temp ESM file and imports it —
mirroring the Journal-partner project's pattern. When adding pure logic, put it
in a DOM/obsidian-free module and add a matching `test/<name>.test.mjs`.

## Reference

UI/UX patterns are inspired by https://github.com/fire-university/wordfolio-obsidian
(compact em-based sizing, theme CSS variables, `background-secondary` card,
icon chips). Do NOT copy its vocabulary-as-markdown / FSRS review model — this
plugin stores vocabulary in a Canvas instead.

## 整篇文章分析(`src/article/`)

设计见 `DESIGN-article.md`。当前进度:**A1~A4 全部完成**(纯逻辑 / 双栏视图 / 侧车持久化与失效重算 / 本地词典弱高亮 + 设置项)。

| 文件 | 职责 | 单测 |
| --- | --- | --- |
| `article/chunk.ts` | markdown 归一化、段落切分、按词数分块、FNV 哈希 | `test/article-chunk.test.mjs` |
| `article/anchor.ts` | quote 定位:归一化精确 → token 窗口模糊(阈值 0.7) | `test/article-anchor.test.mjs` |
| `article/prompt.ts` | 整篇分析 prompt + 稳健 JSON 抽取(括号配平) | `test/article-prompt.test.mjs` |
| `article/store.ts` | 侧车 JSON(`.readlens/<笔记>.json`)、按块哈希失效 | `test/article-store.test.mjs` |
| `article/vocab.ts` | 全文弱高亮候选(本地词典 + 难度过滤,不调 LLM) | `test/article-vocab.test.mjs` |
| `article/domtext.ts` | DOM 文本索引、高亮包裹计划、卡片排布、连线路径 | `test/article-domtext.test.mjs` |
| `article/runner.ts` | 分块并发分析编排(失败隔离、取消、进度回调) | `test/article-runner.test.mjs` |
| `article/view.ts` | 双栏 `ItemView`:渲染、高亮、卡片、SVG 连线 | `test/article-dom-integration.test.mjs`(jsdom) |

要点:
- **归一化后再送 LLM**:去掉 markdown 语法(尤其 `[text](url)` → `text`),
  这样模型返回的 quote 与渲染后的 DOM 文本一致。实测在原始 markdown 上定位只有 4/6,
  归一化后 **6/6 精确命中**。
- **分块**按段落边界,每块约 900 词(实测 ~3-6 s/块);超长段落先按句子拆。
- **锚定在「送给 LLM 的同一份文本」上**做精确匹配,模糊仅作兜底。
- **模糊匹配用 LCS 对齐**(允许两边跳词),不是逐位窗口比对 —— 逐位比对在
  「开头被替换 / 多一个词」时会完全失效(实测踩过)。用最稀有 token 作锚定位候选窗口,
  1.3 万词全文上平均 2.7ms/条。
- **清除高亮必须解包 `<mark>`**(把子节点提出来再删 mark),直接 `mark.remove()`
  会连原文一起删掉。
- **先规划分块再分析**,进度条从一开始就有正确总数。
- 侧车放 vault 内 `.readlens/`(可随 iCloud 同步);按分块哈希判断失效,只重算变动块。
- 单篇上限 20,000 词;弱高亮默认开(淡色);暂不做 Canvas 导出。
- **A3 缓存语义**:按分块哈希判断失效,只重算变动块;每块完成立刻合并写盘(取消不丢);
  模型变更则全部重算;失败的块不算缓存,下次自动重试。
- **A4 弱高亮**纯本地(词典 + 难度过滤),不调 LLM、不建卡片、不连线;实测 1.3 万词
  全文 minLevel=3 时约 393 个词(每千词 29 个),耗时 ~4ms。

## 阅读库 Gallery(`src/library/`)

设计见 `DESIGN-library.md`。当前进度:**L1~L4 全部完成**。

| 文件 | 职责 | 单测 |
| --- | --- | --- |
| `library/frontmatter.ts` | 极简 frontmatter 解析(标量/列表),`getField` 容忍非字符串值 | `test/library-frontmatter.test.mjs` |
| `library/cover.ts` | 封面优先级(手动 → frontmatter → 正文首张非噪音图)+ 降级渐变 | `test/library-cover.test.mjs` |
| `library/meta.ts` | 标题/作者/来源/词数提取 | `test/library-meta.test.mjs` |
| `library/index.ts` | 清单 `.readlens/library.json` 增删改、排序、失效检测 | `test/library-index.test.mjs` |
| `library/status.ts` | 由侧车判定 未分析/部分/已分析 + 统计 + 筛选 | `test/library-status.test.mjs` |
| `library/view.ts` | Gallery `ItemView`:卡片墙、16:9 封面、徽标、筛选排序 | `test/library-view-cover.test.mjs`(jsdom) |

要点:
- **分析结果不重复存**:清单只存成员关系 + 展示元信息,状态与统计直接读侧车。
- **封面**按 `手动 → frontmatter → 正文首张非噪音图 → 降级渐变` 取;远程图加载失败(`onerror`)
  自动移除 img 露出渐变,不留白。噪音图靠 URL 特征过滤(icon/avatar/emoji/timeline_card_small/logo…)。
- **标题提取**优先 H1,并跳过 References/Metadata 等结构性小标题(实测踩过)。
- **`getField` 必须容忍非字符串**:运行时传入 Obsidian metadataCache 的 frontmatter,
  值可能是数组/数字/对象,直接 `.trim()` 会抛异常。
- 侧栏入口:ribbon 图标 + 命令「打开阅读库(侧边栏)」;Gallery 是 `ItemView`,可放主区域或右侧边栏。
