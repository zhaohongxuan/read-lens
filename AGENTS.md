# AGENTS.md

This file provides guidance to AI coding agents working with code in this repository.

## Overview

**ReadLens** (`read-lens`) is an Obsidian plugin for reading English inside Obsidian.

Three surfaces:

1. **整篇文章精读** —— 左栏原文 + 高亮,右栏讲解卡片(难点句 + 关键词组),曲线连接。
   难点句与词组讲解来自 LLM,重点词释义来自本地 ECDICT 词典。
   **单个单词不出右栏卡片**:只在正文高亮,点击弹浮层(设置「右侧展示单词卡片」可改回出卡片)。
   译文的排法与两个展示开关在快速设置里:**单栏**(译文在每段下方)/ **双栏**(原文 | 译文并排)、
   「展示译文」(仅单栏)、「展示卡片」(右栏,默认关)。
2. **阅读库 Gallery** —— 手动加入想读的文章,卡片墙展示(封面/状态/统计),点卡片进精读。
3. **词汇管理** —— 生词本存成一个 **Obsidian Canvas**(默认 `Vocabulary.canvas`,设置里可重命名 / 关联);已掌握的词也在里面,用阶段区分。

MVP 时期的「选中一句 → 浮卡 / 侧边栏分析」已整体移除(2026-12),只剩上面三个界面。

设计意图(参考 `wordfolio-obsidian` 但定位不同):ReadLens 是**阅读助手**,不是词典+复习工具。
核心原则:**中文不侵入原文**,讲解全部放右侧卡片,用连线关联,最大限度不打扰阅读。

## Build & Development Commands

```bash
npm install         # 安装依赖
npm run dev         # esbuild watch → main.js
npm run build       # tsc 类型检查 + esbuild 打包 → main.js
npm test            # node --test 跑全部单测(520+)
npm run lint        # ESLint(对齐 Obsidian 社区插件审核规则),必须 0 error
npm run lint:fix    # 自动修复可修的部分
npm run check       # build + test + lint 一次跑完(提交 / 部署前用这个)
npm run build:dict  # 可选:从 vendor/ 构建离线词典分片 → dict/
npm run deploy      # 构建 + 拷贝到 vault + 登记 community-plugins.json
```

- **每次改完代码都要跑 lint(用户明确要求)**:用 `npm run check`(= build + test + lint),
  必须 **0 error、0 warning**;新增的 warning 当场修掉,修不了要在汇报里说明原因。
- **每次改完代码都要部署(用户明确要求)**:`npm run check` 通过后,
  立即执行 `npm run deploy` 部署到本地 vault,不必等用户再说「部署」。
  部署后用 `cmp main.js "<vault>/.obsidian/plugins/read-lens/main.js"`(styles.css 同理)确认是最新产物,
  并提醒用户在 Obsidian 里执行「Reload app without saving」生效。
- Node 要求 **≥ 20**(CI 用 20.x / 22.x 矩阵)。
- `deploy` 默认目标是主 iCloud vault;用 `--vault "/path"` 或 `READ_LENS_VAULT` 覆盖。
- `deploy` 会把本地 `dict/` 一起拷进插件目录;**没有 `dict/` 也没关系**——插件首次启动会自动下载(见下)。

### 在真实应用里验证(Obsidian CLI)

Obsidian 自带命令行 `/Applications/Obsidian.app/Contents/MacOS/obsidian-cli`(1.12+ 提供;
别名 `obsidian`)。应用开着就能查状态、跑 JS、截图,不必让用户手动点 —— 视图层的行为
(按钮在不在、图标渲染没渲染、点击有没有反应)都应该用它验证,不要只看单测。

```bash
CLI=/Applications/Obsidian.app/Contents/MacOS/obsidian-cli
$CLI vaults verbose                              # 确认 vault 名
$CLI plugins:enabled versions vault=xuan         # 确认插件已启用 + 版本
$CLI plugin:reload id=read-lens vault=xuan       # 部署后重载插件(等价于手动关开)
$CLI dev:errors vault=xuan                       # 插件有没有报错
$CLI eval vault=xuan "code=$(cat /tmp/x.js)"     # 在渲染进程里跑 JS,返回值打印出来
$CLI dev:dom vault=xuan selector=".read-lens-word__speak svg" attr=class
$CLI dev:screenshot vault=xuan path=/tmp/shot.png
```

要点:
- `eval` 里能拿到 `app.plugins.plugins["read-lens"]`,也能直接拿视图实例
  (`app.workspace.getLeavesOfType("read-lens-article")` 里的 `leaf.view`,注意过滤掉未加载的
  DeferredView:用 `v.scrollEl` 判断)调它的私有方法 / 读 DOM;**代码里要有 `await`**,
  否则顶层 `return` 会报 `Illegal return statement`。
- 验证完把界面恢复原样:取消固定(`p.pinnedId = null; p.setActive(id, false)`)、滚动位置还原。
- 截图是 Retina 2 倍像素,DOM 坐标要 ×2 再用 `sips -c <h> <w> --cropOffset <y> <x>` 裁剪;
  **只看裁剪后的局部**,别把用户整屏笔记贴进对话。
- `eval` / `dev:*` 只读检查;`reload` / `restart` 会打断用户,除非要让新构建生效,否则先问。

## 发布与版本约定(重要)

- **release tag 必须与 `manifest.json` 的 `version` 完全一致,不带 `v` 前缀**:
  正确 `0.2.0`,错误 `v0.2.0`。
  这是 **Obsidian 社区插件目录的硬性要求**——它按 manifest 版本去找同名 tag 的 release,
  带前缀会扫不到(踩过:首次提交时发了 `v0.1.0`,被拒)。
- release 资产必须包含:`main.js`、`manifest.json`、`styles.css`(可额外带 zip)。
- 发布说明由 `CHANGELOG.md` 中对应版本章节生成(workflow 自动提取;取不到才回退 git log)。
- **发版流程**(按顺序;用户说「发版 / release」时照此执行):

  1. **发版前检查**(在 PR 分支上):
     - `npm run check` 通过(0 error、0 warning),`git status` 干净,本地与远端分支一致;
     - `manifest.json`、`package.json`、`package-lock.json` 版本一致,`versions.json` 有该版本 → `minAppVersion`;
     - `CHANGELOG.md` 顶部有 `## [x.y.z] - YYYY-MM-DD` 章节,写清新增 / 变更 / 修复;
     - 远端还没有同名 tag:`git ls-remote --tags origin x.y.z` 为空;
     - PR 的 CI(Node 20 / 22)全绿,`gh pr view <n> --json mergeable,mergeStateStatus` 为 `MERGEABLE` / `CLEAN`。
  2. **合并 PR**:`gh pr merge <n> --merge`(保留提交历史,不 squash);合并后 `git fetch` 并确认
     `origin/main` 的 `manifest.json` 是目标版本。
  3. **打 tag 并推送**(tag 打在 `origin/main` 的合并提交上,**不带 v**):

     ```bash
     git tag x.y.z origin/main
     git push origin x.y.z
     ```

  4. **等 release workflow 跑完**:`gh run watch`(或 `gh run list --workflow release.yml`),
     确认 Release 已创建,资产齐全:`read-lens.zip`、`main.js`、`manifest.json`、`styles.css`。
  5. **改写 release note**:workflow 生成的说明 = 安装说明 + CHANGELOG 原文,偏开发者口吻。
     用 `gh release edit x.y.z --notes-file <file>` 改成面向用户的版本:
     - 开头一两句说这个版本的重点;
     - 按「新增 / 改进 / 修复」分组,每条说**用户能感知到的变化**,不写内部实现(文件名、函数名、类名);
     - 有**升级注意事项**(数据迁移、默认值变化、设置项删除)单独一节放在前面;
     - 保留安装说明(解压后放进 `<vault>/.obsidian/plugins/read-lens/`,词典首次启动自动下载)。
  6. **本地同步**:切回 `main` 并 `git pull`,部署一次(`npm run deploy`)确认发布版本可用。

- 不要在 tag 上打 `v` 前缀;不要手动上传资产(由 workflow 负责);需要重新发布同一版本时用
  workflow 的 `workflow_dispatch`(输入 tag),它会覆盖资产。

- `.github/workflows/release.yml` 同时匹配 `v*` 与纯版本号 tag(校验步骤会去掉 `v` 前缀),
  并校验 tag 与 manifest 一致,不一致直接失败。
- 仓库公开;`docs/social/` 是给小红书等平台用的分享图(HTML 源 + 渲染好的 PNG),**图内不放外链**。

## 离线词典与自动下载

- 词典数据 **不进插件包**:`dict/`(约 56MB,27 个分片 + `_lemma.json` + `_meta.json`)由
  `tools/build-dict.mjs` 从 `vendor/ecdict.csv` + `vendor/lemma.en.txt` 构建。
- **发布形态**:打成 zip 放在独立的 GitHub Release(tag `dict-v1`,约 17MB):
  `https://github.com/zhaohongxuan/read-lens/releases/download/dict-v1/dict.zip`
- **运行时**分两层:
  - `src/dict-install.ts`(**纯逻辑,可单测**):`fflate` 解压 → 校验 `_meta.json` 与必需文件
    → 写入 `<pluginDir>/dict/`。**先校验再落盘**,包不对就一个文件都不写。
  - `src/dict-download.ts`(依赖 obsidian):`requestUrl` 下载字节 → 交给 install;
    另有 `ensureDict` / `redownloadDict` 与 Notice 提示。
  - 触发:`main.ts` 在 `onload` 里按 `settings.autoDownloadDict` 自动下载;
    命令「下载/修复离线词典」与设置页按钮可手动触发。
  - 下载失败时插件**仍可用**(重点词没有音标/释义),可随时重试。
  - 实测:17MB 下载约 6s,解压安装约 0.5s,29 个文件 / 77 万词条。
- `src/dict.ts` 通过注入的 loader 读分片,所以它本身可单测;真实文件读取在 `main.ts` 的 `readJson`。
- 词典来源:[ECDICT](https://github.com/skywind3000/ECDICT)(MIT),仓库不分发,需自行下载构建。

## Architecture

```
src/
  main.ts            插件入口:命令、视图注册、各项能力接线、词典下载触发
  settings.ts        设置接口 + 设置页
  view-types.ts      视图类型常量(避免视图互相 import 造成循环依赖)
  labels.ts          (纯) 单词卡片的考试标签显示、设置页的标签选项
  llm.ts             OpenAI 兼容客户端(requestUrl、并发上限、可选 reasoning_effort)
  dict.ts            (纯 + 注入 loader) ECDICT 分片查询、lemma 回退、难度等级
  dict-install.ts    (纯) 词典 zip 解压 / 校验 / 落盘
  dict-download.ts   词典下载(requestUrl)、ensure/redownload、Notice 提示
  pronounce.ts       (纯) 口音映射、缓存文件名、请求地址、系统语音挑选
  audio.ts           发音服务:有道录音抓取(requestUrl)→ 插件目录 audio/ 缓存 → 播放 → 系统语音兜底
  speak-button.ts    (纯 DOM) 单词卡片上的喇叭按钮,精读 / 生词本共用
  canvas.ts          (纯) Canvas 生词本读写、卡片文本反向解析、删词/改文本、网格排布、去重
  tokenize.ts        (纯) 分词、停用词、弱高亮候选词
  lemma.ts           (纯) 词形还原候选
  article/           整篇精读(见下)
  library/           阅读库(见下)
  vocab/             生词本(book.ts 纯逻辑 + view.ts 列表 / 卡片视图,见下)
  anki/              Anki 同步(protocol / sync 纯逻辑 + connect 依赖 obsidian,见下)
test/                单测(纯逻辑 + jsdom 集成),helper.mjs 负责把 .ts 打成临时 mjs
tools/               build-dict.mjs / deploy.mjs
docs/                screenshots(README 用)、social(分享图)
```

### 整篇文章分析(`src/article/`)

| 文件 | 职责 | 单测 |
| --- | --- | --- |
| `chunk.ts` | markdown 归一化、段落切分、按词数分块、FNV 哈希 | `article-chunk.test.mjs` |
| `anchor.ts` | quote 定位:归一化精确 → **LCS 模糊**(阈值 0.7) | `article-anchor.test.mjs` |
| `prompt.ts` | 整篇分析 prompt + 稳健 JSON 抽取(括号配平) | `article-prompt.test.mjs` |
| `store.ts` | 侧车 JSON、按块哈希失效、手动词/删除词/删除难点句 | `article-store.test.mjs` |
| `vocab.ts` | 全文弱高亮候选(本地词典 + 难度过滤,不调 LLM) | `article-vocab.test.mjs` |
| `domtext.ts` | DOM 文本索引、包裹计划、卡片排布、连线、单词浮层定位、块文本、译文单元格计划 | `article-domtext.test.mjs` |
| `runner.ts` | 分块并发编排(失败隔离、取消、进度) | `article-runner.test.mjs` |
| `translate.ts` | (纯) 段落翻译:缓存 key、可翻译块判定、prompt、输出清洗、批量编排 | `translate.test.mjs` |
| `fonts.ts` | (纯) 文章字体预设的 id 与显示名(字体栈在 styles.css) | `article-fonts.test.mjs` |
| `view.ts` | 双栏 `ItemView`:渲染、高亮、卡片、连线、单词浮层、搜索、主题 | `article-dom-integration.test.mjs` |

要点:
- **归一化后再送 LLM**:去掉 markdown 语法(尤其 `[text](url)` → `text`),模型的 quote 才能与 DOM 文本对上。
- **锚定在渲染后的 DOM 文本上**,精确优先,LCS 模糊兜底(允许两边跳词;逐位窗口比对会在
  「开头被替换/多一个词」时完全失效——踩过)。
- **先算全部区间,再按起点降序统一包裹**(splitText 会让后续偏移失效——踩过越界报错)。
- **清除高亮必须解包 `<mark>`**,直接 `mark.remove()` 会把原文一起删掉。
- **单词不出右栏卡片**(默认):正文里高亮,点击在词旁弹浮层(音标 / 释义 / 标签 / 加生词本 / 已掌握 / 删除);
  弱高亮的词点击时现查本地词典再弹。设置 `articleWordCards` 打开后单词才有右栏卡片与连线。
  浮层坐标由 `domtext.placePopover` 算(默认词下方,放不下翻到上方,横向不出视图)。
- **词组**是 LLM 给的原文逐字片段(`phrases[].phrase`),定位与难点句同一套(`locateQuote`),
  正文用绿色高亮,卡片放右栏;删除词组复用 `removedQuotes`。
- **词组 / 重点词可以嵌套在难点句高亮里**(句子本身不嵌套):`applyWrap(..., { nested: true })`。
  点击时只让**最内层**的高亮响应 —— 比较 `ev.target.closest("mark")`,**不要** `stopPropagation`,
  否则会挡住左栏容器上委托的链接点击处理。
- **旧版缓存没有 `phrases` 字段**:`parseStore` 不会把它补成空数组,`missingPhrases()` 据此认出旧块,
  「分析本文」会把它们当作待分析重算(否则词组永远补不上);重算前 `applyCached(true)` 不画旧块,免得叠成两份。
- **在正文里定位一个词用 `lemma.inflectedForms`**:原形 → 各种屈折形式(dodging / diversified / plodding)。
  旧的 `word(?:s|es|ed|ing|d)?` 漏掉去 e、变 y、双写末字母这几种,那些词就完全没有高亮。
- **取第一个可测位置**:第一次出现可能在不可见元素里(笔记顶部属性区、折叠块),
  测不到就换下一个出现位置;都不行才退化为「只有卡片」。
- **主题规则必须带主题类名**:选中态规则若不带 `.read-lens-article--hl-*`,
  会被后面的主题默认规则覆盖(选中时不变深——踩过)。
- **分块完成的回调要等它结束再返回**:`analyzeChunks` 的 `onChunkDone` 可以是异步的,runner 会 `await` 它
  (`main.ts` 里先 `enrichVocab` 补词典再通知视图)。不等的话最后一块的回调晚于整体结束:视图的「完成」状态
  会被盖成「分析中 k/n · 已出 N 条讲解」,而且「完成」那一行里的难点 / 词组 / 重点词数量是 0(实测踩过)。
- 侧车放 vault 内 `.readlens/`(可随 iCloud 同步);按分块哈希失效,只重算变动块;
  每块完成立刻写盘(取消不丢);模型变更整体失效;失败块下次自动重试。

### 译文布局:单栏 / 双栏(`src/article/`)

工具条上的「译文对照」开关和「翻译全文」按钮去掉了(用户要求):**只有精读一个模式**,译文的排法与两个展示开关
都在快速设置里,按文章记在视图状态里(`layout` / `showTr` / `showCards`,默认单栏 + 都关)。

- **单栏**:译文紧跟在每段下方(`.read-lens-para-tr`,纯文本,没有卡片外框;再点一次行尾按钮收起)。
  「展示译文」展开全部段落,行尾的小地球只展开这一段(`override` 优先于总开关)。
  展开时给段落加 `is-para-tr-open` 收掉它自己的下边距,否则两者间距 = 段落下边距、译文不「紧挨」;
  译文与下一段的间距用 `--read-lens-para-tr-gap`(建块时读这一段的下边距)。
  `buildIndex` 与 `domtext.blockText` 必须跳过 `.read-lens-para-tr`(与行尾按钮、译文单元格同一个坑:
  译文挤进文本索引会让锚点偏移失效);双栏下整块 `display: none`。
- **双栏**:左栏容器变成两列 CSS grid,每个顶层块后面紧跟一个译文单元格(`.read-lens-bi__tr`),同一行、顶端对齐、
  行高取两者较大者 —— **不做「绝对定位 + 推挤」**:译文比原文高时会一路错位。译文**常驻**右栏这一列(没有开关)。
- 档位由 `domtext.readTier(layout, 宽度 em, 60)` 算:单栏永远 `--tier-stack`;双栏要容器 ≥ 60em 才 `--tier-cols`,
  否则回落单栏。某段现在要不要显示译文由 `domtext.showsTranslation(layout, showTr, override)` 算(纯函数,有单测)。
  CSS 只认 class。
- **右栏卡片由「展示卡片」控制**(默认关):关掉时右栏与连线隐藏,讲解一律点正文高亮弹浮层;打开时右栏
  (摘要 + 难点句 / 词组卡片 + 连线)照旧,双栏下就是 原文 | 译文 | 卡片 三栏(`--double.--cards` 把容器放宽到 110em)。
- **单元格始终在 DOM 里**(单栏 `display: none`),切布局不重画原文;`buildIndex` 必须跳过 `.read-lens-bi__tr`,
  否则译文会挤进文本索引(与行尾翻译按钮同一个坑)。
- **没有译文单元格的块要横跨两栏**(`--span`;纯图片 / 视频再加 `--media` 居中):`planCells()` 返回**所有**顶层块
  并标出 `translatable` / `media`,只把 `translatable` 的留在两列里。图片若留在左栏,右栏会空出一大片(踩过)。
  两栏时图片最大宽度是正文宽度的 80%(整页宽太大,用户要求缩小)、高度不超过 85vh;窄屏单列不限制宽度。
- **块的上下边距在双栏清零,间距交给块前面的整行间距元素**(`.read-lens-bi__gap`,高度 =
  `max(上一块的下边距, 这一块的上边距)`,建的时候用 `getComputedStyle` 取实际值):grid 里相邻块的外边距
  不折叠,不清零的话段间距会变成两倍;而块与译文又必须顶端对齐,不能靠给单元格加边上距来凑
  (踩过:只给标题单元格加上边距,结果标题的译文比原文低了一截)。
  两个配套细节(踩过):**文章信息区的下边距也要清零**(它不是 `.read-lens-bi__block`,间距元素已经把它算进去了,
  留着就是两遍);**`display: none` 的块要整块跳过**(阅读视图里 frontmatter 的 `<pre>` 就是),否则它前面、
  后面的间距元素都白留 —— 两处叠加让文章开头多出 42px。
- **正文顶部的大标题也是译文条目**:`.read-lens-article__meta-title`(正文里没有同名 H1 时才渲染)算一个
  `title: true` 的 CellItem —— 没有独立单元格,译文用括号紧跟标题、只在双栏显示;状态栏的段数也把它算进去。
  正文里本来就有 H1 标题的文章不重复加括号(译文已在标题那一行的单元格里)。
- **译文要显示却还没缓存的段落自动翻译**:`ensureTranslations()` 收集「要显示、无缓存、没在翻、没失败」的段落
  (单栏看展开着的,双栏看所有单元格),没有在跑就交给 `translateJobs()`(`translate.ts` 的 `runTranslations`:
  并发 = `llmConcurrency`、逐段失败隔离、可取消、写盘串成一条队列);全都收起来了就停掉正在跑的那批。
  译文按段落文本缓存(`paragraphTranslations`,key = `paragraphKey`),失败的那段给「重试」。
- **快速设置**(工具条最右的齿轮):浮层挂在 body 上、固定定位,坐标用 `domtext.placePopover` 算;
  「阅读」组是译文布局(单栏 | 双栏)+ 展示译文(仅单栏)+ 展示卡片,改布局后原地重画(`rebuildQuick`);
  其余是文章字体、高亮样式、精读弱高亮、右侧单词卡片、段落翻译按钮、悬停展开单词卡片(每行最左边一个单色图标,
  `setIcon` 的 Lucide 名),走插件的 `refreshArticle*`(与设置页同一套,对所有已打开的视图生效)。
  点外面 / Esc / 再点齿轮会收起;**容器尺寸变化(ResizeObserver)与正文滚动不能收起浮层,只能重新定位**:
  换字体 / 重排会让正文高度变化,一收起用户刚选完字体面板就没了(实测踩过)。齿轮在正文滚动区之外,滚动不会移动它。
- 连线图层高度用 `innerEl.clientHeight`:**不能用 `scrollHeight`** —— 它把绝对定位的 SVG 自己算进去,每排一次长 40px(踩过)。

### 阅读库(`src/library/`)

| 文件 | 职责 | 单测 |
| --- | --- | --- |
| `frontmatter.ts` | 极简 frontmatter 解析;`getField` **容忍非字符串值** | `library-frontmatter.test.mjs` |
| `cover.ts` | 封面优先级(手动 → frontmatter → 正文首张非噪音图)+ 降级渐变 | `library-cover.test.mjs` |
| `meta.ts` | 标题/作者/来源/词数;标题优先 H1 并跳过 References 等结构词 | `library-meta.test.mjs` |
| `index.ts` | 清单 `.readlens/library.json` 增删改、排序、失效检测 | `library-index.test.mjs` |
| `status.ts` | 由侧车判定 未分析/部分/已分析 + 统计;阅读状态筛选与分组 | `library-status.test.mjs` |
| `mastered.ts` | 已掌握判断(数据来自生词本里阶段为 mastered 的词) | `library-mastered.test.mjs` |
| `view.ts` | Gallery `ItemView`:卡片墙、封面、徽标、筛选排序 | `library-view-cover.test.mjs` |

要点:
- **分析结果不重复存**:清单只存成员关系 + 展示元信息,状态与统计直接读侧车。
- **卡片高度不能被压缩**:网格用 `grid-auto-rows: max-content`,封面与信息区都 `flex: 0 0 auto`
  (否则窄侧栏里标题/徽标会被 `overflow: hidden` 裁掉——踩过)。
- 封面 16:9 用 `aspect-ratio` + `min-height` 兜底;远程图 `onerror` 时移除 img 露出渐变。
- 「已添加 / 已掌握」状态以 **Canvas 生词本**(卡片阶段)为准,不能只存内存(重开会丢——踩过)。
- **已读 / 未读**是用户手动标记,存在清单里(`LibraryItem.readAt`,没有字段 = 未读,老数据不用迁移),
  **不读侧车**。Gallery 按「未读 / 已读」分组(`status.ts` 的 `groupByRead`),精读视图工具条也能切换。
  工具条**只按阅读状态筛选**(全部 / 未读 / 已读);分析状态只作为卡片徽标,不做筛选 ——
  两个维度叠加会出现四种组合,工具条也挤。
  标记与操作按钮挂在卡片上而不是封面上 —— 已读卡片的封面要变淡,按钮不该跟着变淡。

### 生词本(`src/vocab/`)

| 文件 | 职责 | 单测 |
| --- | --- | --- |
| `book.ts` | (纯) 卡片元信息编解码、条目读取、搜索/筛选/排序、按日分组、分页 | `vocab-book.test.mjs` |
| `view.ts` | 列表 / 卡片 `ItemView`:搜索、来源 / 阶段筛选、排序、批量操作、分页 | — |

要点:
- **存储仍然是 Canvas 生词本**,这个视图只是它的管理界面;不要另起一份数据。
- **元信息写在卡片文本末尾的一行隐藏注释里**:`%% rl:{"at":…,"stage":…,"tags":[…],"anki":{…}} %%`。
  Obsidian 渲染 Markdown 时会隐藏 `%%…%%`,不依赖 Canvas 的 JSON 字段(那些字段保存时可能丢)。
  旧卡片没有这一行也能读(阶段默认 `learning`、无时间)。
- 阶段只有 `learning` / `mastered`(旧版的 `ignored` 已移除,读到旧卡片时按 `mastered` 处理),
  **刻意不做间隔重复**(本插件是阅读助手,不是复习工具;复习交给 Anki,见下节)。
  「标记为已掌握」= 阶段改为 `mastered`,卡片留在生词本里;筛选默认「学习中」,「全部」包含已掌握。
- 旧版的「已掌握词汇.canvas」在启动时自动合并进生词本(阶段 mastered),合并写盘成功后才删旧文件
  (`main.ts` 的 `migrateMasteredCanvas`)。旧默认文件名 `生词本.canvas` 存在且用户没存过路径时继续沿用。
- 卡片文本必须能被 `parseCardMarkdown` 读回来(生词本视图靠它),改 `cardMarkdown` 时两边一起改。
- 新词入库时由 `main.ts` 的 `addWordsToCanvas` 盖上 `at`,否则列表里没有日期分组。

### Anki 同步(`src/anki/`)

| 文件 | 职责 | 单测 |
| --- | --- | --- |
| `protocol.ts` | (纯) AnkiConnect 旧版 v6 请求体构造、响应解析、`AnkiError` | `anki-protocol.test.mjs` |
| `sync.ts` | (纯) 笔记内容(HTML)、幂等 key、内容哈希、同步计划 | `anki-sync.test.mjs` |
| `connect.ts` | `AnkiClient`:`requestUrl` 调 AnkiConnect(建牌组 / 笔记类型、查 / 增 / 改笔记) | — |

要点:
- **单向推送**:Obsidian 是内容的权威来源,Anki 只管复习调度。只新增笔记、更新字段和标签;
  不碰 Anki 的调度数据,**不删 Anki 里的笔记**。
- 走 AnkiConnect 旧版 v6(`POST {action, version: 6, params}`),用 `requestUrl`(主进程,不受 CORS 限制)。
  需要 Anki 桌面端正在运行并安装 AnkiConnect;仅桌面端可用(`Platform.isDesktopApp`)。
- 笔记类型 `ReadLens`(首次同步自动创建):`Front` 单词 + 音标,`Back` 释义 / 原句 / 来源链接
  (`obsidian://read-lens?…` 回到精读视图并定位原句),`ReadLensID` 存幂等 key
  (只和词形有关,与 Canvas 节点 id 无关,整理 Canvas 后仍然有效)。
- 同步后把 Anki 笔记 id、key、内容哈希写回卡片元信息的 `anki` 字段;哈希没变就跳过更新。
- 默认范围是「学习中」(`settings.ankiScope`);编排(读生词本、查远端、执行计划、写回元信息)在
  `main.ts` 的 `syncVocabToAnki`。

### 通用约定

- **纯逻辑与 Obsidian 依赖分离**:`labels` / `tokenize` / `lemma` / `canvas` /
  `dict` / `pronounce` / `speak-button` / `article/*`(除 view) / `library/*`(除 view) / `vocab/book.ts` / `anki/protocol.ts` /
  `anki/sync.ts` 都不 import `obsidian`,
  便于单测。
- **LLM 一律走 `requestUrl`**(主进程,免 CORS),不要用浏览器 `fetch`。
- **LLM 请求并发**由 `settings.llmConcurrency` 控制(默认 3):`LLMClient` 用信号量限制同时在跑的请求数
  (1 = 串行排队,即旧行为;请求失败 / 抛异常时在 `finally` 里归还名额,否则后面的请求会一直排队)。
  翻译走 N 路;分析沿用 `articleConcurrency`(从此真正生效 —— 原先被串行队列压成 1)。
  实测本机网关 4 路并发不减速、翻译快 3 倍多;网关扛不住时把并发数调回 1。
- **图标按钮统一 `display: inline-flex` + `line-height: 1` + 图标框 1em**:
  否则图标与文字按基线排,SVG 会偏高(踩过)。
- 三个卡片按钮用**不同图标**区分:`+`→`check`(已加生词本)、`graduation-cap`(已掌握)、`x`(删除)。
- **发音只在点击时联网**:渲染卡片绝不预取音频(hover/渲染是高频动作,不能拿别人的免费接口做
  重复轰炸);抓到一次就缓存进 `<pluginDir>/audio/`,之后离线;**确认没有录音才记负缓存**
  (非 200),断网不记(下次还能重试);失败一律静默退回系统语音,UI 不出错误态。
- **喇叭按钮必须 `stopPropagation`**:精读卡片整体有点击行为(固定/取消固定),冒泡会被当成点了卡片。
  `speak` 要在点击的同步执行期间调用(音频播放要求用户手势),不能用 `Promise.resolve().then(...)` 推迟。
- **喇叭图标与文字对齐**:单词行是 `align-items: baseline`,按钮底边被压在文字基线上,图标中心会比
  字母的视觉中心高几个像素 —— 用 `transform: translateY(0.3em)` 整体下移(`transform` 不占布局,
  行高不变)。Obsidian 的 `button:not(.clickable-icon)` 特异性高于 `.read-lens-iconbtn`,它的
  1px 内阴影描边要用 `button.read-lens-word__speak.read-lens-iconbtn` 才压得住。
- **显示哪些词汇标签**由 `settings.shownLabels` 控制(存 `LABEL_OPTIONS` 的 id,默认全选);
  `examLabels(tag, enabled)` 第二个参数不传 = 全选,视图层都要传设置进去。
- **文章字体**由 `settings.articleFont` 控制,值是 `article/fonts.ts` 里 `ARTICLE_FONTS` 的 id
  (`theme` 跟随主题 + 12 个系统自带字体,下拉按字体名显示)。**id 与显示名只在 `fonts.ts`,字体栈只在 `styles.css`**
  (每个 id 一条 `.read-lens-article--font-<id>` 规则),`test/article-fonts.test.mjs` 核对两边一致;
  视图只切根容器 class,不写行内样式。**只用系统自带字体,不打包字体文件**。作用于文章正文(左栏原文、双栏的译文单元格、单栏段落下方的译文块);讲解卡片、摘要、工具条保持界面字体。`theme` 没有规则,沿用主题给的字体。
  选了具名字体时标题也要 `font-family: inherit` —— 主题常给标题单独设字体(`--h1-font` 等),
  不覆盖的话正文换了、标题还留着主题的字体(实测踩过:主题标题是 Instrument Serif)。
  选字体前先确认它在渲染进程里真的能解析:macOS 的 `New York` / `ui-serif` / `-apple-system` 在 Chrome 里**取不到**
  (会静默落到默认字体),`system-ui` 与 `BlinkMacSystemFont` 才是 San Francisco(实测)。

## Lint(提交社区插件前必须 0 error)

`eslint.config.mjs` 基于 `eslint-plugin-obsidianmd` 的 `recommended`(它已打包
typescript-eslint 类型检查规则、no-unsanitized、import、depend 等),
只关掉「社区扫描器自己也会关掉」的规则,让本地结果贴近审核反馈。

```bash
npm run lint        # 期望:0 errors
npm run lint:fix
```

实测踩过的规则(修法都已在代码里):

| 规则 | 坑 | 修法 |
| --- | --- | --- |
| `no-static-styles-assignment` | `el.style.x = "固定值"` **和** `setCssProps({x:"固定值"})` 都会被拦 | 固定值改用 CSS class(`read-lens-hidden` 等);`setCssProps` 只用于**计算值**(定位/尺寸) |
| `no-unsanitized/property` / `no-inner-html` | 图标用 `innerHTML` 赋值(`<template>.innerHTML` 也会报) | 用 `DOMParser` 解析本文件内的常量 SVG,再 `importNode` 进容器。**源码里必须带 `xmlns="http://www.w3.org/2000/svg"`**:XML 解析不会像 HTML 解析那样自动补命名空间,缺了它节点只是无命名空间的 `Element`,浏览器不渲染(按钮在、能点、图标空白——0.5.x 踩过,`test/svg-icons.test.mjs` 兜底) |
| `prefer-active-doc` | 用了全局 `document` / `document.body`,弹出窗口里不生效 | 元素用 `el.doc` / `el.win`;新建浮层挂到 `activeDocument.body`;全局监听在主窗口和每个 `window-open` 的窗口各注册一份 |
| `prefer-instanceof` ↔ `no-deprecated` | `instanceof Element` 与 `.instanceOf(Element)` 两条规则互相矛盾 | 按 `nodeType` 判断,与窗口无关,两条都不报(旧 `selection.ts` 的 `isElement` 是这么写的,现已随浮卡移除) |
| `prefer-setting-definitions` | 设置页只有 `display()`,1.13+ 的设置搜索搜不到 | 设置项写成一份行定义,`getSettingDefinitions()`(1.13+)和 `display()`(旧版)共用 |
| `regex-lookbehind` / `no-control-regex` | 分句用了 lookbehind 和 `\u0000` | 改成「先插分隔符再 split」,不用 lookbehind |
| `no-misused-promises` / `no-floating-promises` | 事件监听传 async、调用 async 不 await | 监听器改非 async,内部 `void this.xxx()`;`Plugin.onload()` 声明是 `void`,所以拆成 `onload(){ void this.init(); }` |
| `no-manual-html-headings` | 设置页用 `createEl("h2")` | 改用 `new Setting(el).setName(...).setHeading()` |
| `no-console` | 调试日志 | 提交前清空(需要时临时加) |
| `validate-manifest` | description 不能含 "Obsidian"、author 不能为空 | 已修正 |
| `depend/ban-dependencies` | `builtin-modules` | 改用 `node:module` 的 `builtinModules` |

规则(提交前必须满足):
- `npm run lint` **0 error**;error 不允许用 `eslint-disable` 绕过,除非像上表那样有具体理由并写在注释里。
- **warning 保持 0**:新增的 warning(未使用的变量 / import、全局 document 等)当场修掉。
- 用到 `minAppVersion`(当前 1.13.0)之后才有的 API 会报 `no-unsupported-api` error:
  用 `requireApiVersion("x.y.z")` 做版本判断并给旧版本兜底,不要随手抬 `minAppVersion`。

当前状态:**0 errors / 0 warnings**。保持清零:新代码不得引入任何 warning。

## Testing

- `npm test` = `node --test test/*.test.mjs`。
- 每个测试用 `test/helper.mjs` 把目标 `src/*.ts` 用 esbuild 打成临时 `.mjs` 再 import。
- 需要 DOM 的用 **jsdom**(`article-dom-integration.test.mjs`、`library-view-cover.test.mjs`)。
- 视图层无法在 CI 里点,所以**关键行为要有集成测试兜底**(包裹/解包、父子排布、区间换算、封面降级)。
- `dict-install.test.mjs` 用 `fflate` 在 node 里造 zip,验证解压/校验/落盘/失败不写半截。
- `audio-service.test.mjs` 用 esbuild 插件把 `obsidian` 换成桩,配合内存版 adapter 与假的
  `<audio>` / `speechSynthesis`,验证发音的缓存优先、负缓存、兜底与「连按只播后一个」。
- CI:`.github/workflows/ci.yml`,push/PR 到 main 跑测试 + 构建(Node 20/22)。

## Reference

UI/UX 参考 https://github.com/fire-university/wordfolio-obsidian
(紧凑 em 尺寸、主题 CSS 变量、图标 chip)。**不要**照搬它的「单词一个 md + FSRS 复习」——
本插件的词汇存成 Canvas。
