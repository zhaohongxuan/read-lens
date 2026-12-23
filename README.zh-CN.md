<h1 align="center">ReadLens</h1>

<p align="center">
  <b>在 Obsidian 里读英文的插件</b><br>
  整篇精读（双栏） · 阅读库（Gallery） · 生词本（Canvas）
</p>

<p align="center">
  <a href="README.md">English</a> &nbsp;·&nbsp; <a href="#为什么选择-readlens">为什么选择 ReadLens</a> &nbsp;·&nbsp;
  <a href="#截图">截图</a> &nbsp;·&nbsp;
  <a href="#安装">安装</a> &nbsp;·&nbsp;
  <a href="#配置">配置</a>
</p>

<p align="center">
  <a href="https://github.com/zhaohongxuan/read-lens/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/zhaohongxuan/read-lens/ci.yml?style=flat-square&label=CI&labelColor=27272A&color=7C3AED" alt="CI"></a>
  <a href="https://github.com/zhaohongxuan/read-lens/releases"><img src="https://img.shields.io/github/v/release/zhaohongxuan/read-lens?style=flat-square&label=release&labelColor=27272A&color=7C3AED" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/zhaohongxuan/read-lens?style=flat-square&label=license&labelColor=27272A&color=7C3AED" alt="License: MIT"></a>
</p>

<p align="center">
  <img src="docs/screenshots/overview.webp" alt="ReadLens 整篇精读双栏视图：左侧原文与高亮，右侧难点讲解与单词卡片" width="100%">
</p>

<p align="center">
  ReadLens helps English learners read deeply. Analyse a whole article and get an LLM explanation of each hard sentence,
  while key words are looked up in an offline ECDICT dictionary. Chinese never intrudes on the original text — explanations
  live in cards on the right, connected by curves, and vocabulary becomes an Obsidian Canvas, one card per word.
</p>

> 许可:[MIT](LICENSE)。

---

## 截图

### 整篇精读（双栏）

左侧原文与高亮、右侧难点讲解与单词卡片，曲线连接；最上方是全文摘要。就是本页开头的首图。

### 阅读库（Gallery）

卡片墙：16:9 封面 + 标题 / 作者 / 词数 / 加入时间 + 分析状态与统计。

![阅读库](docs/screenshots/gallery.webp)

### 生词本

卡片视图：单词、音标、词频排名、考试标签、释义、原句，右上角的来源图标可跳回原文。

![生词本](docs/screenshots/vocab.webp)

### 同步到 Anki

生词本推送成 Anki 笔记后的卡片库（图中为 Anki Studio）：正面单词和音标，反面释义、原句、来源链接。

![同步到 Anki](docs/screenshots/anki.png)

---

## 功能

### 📖 整篇文章精读（MarginNote 式双栏）

- **左栏原文 + 高亮**，**右栏讲解卡片**，贝塞尔曲线连接，hover / 点击联动
- **难点句**讲解由 LLM 生成（结合上下文，说明难在哪、怎么理解）
- **关键词组**（固定搭配 / 动词短语 / 习语）同样由 LLM 讲解，在正文里高亮，卡片放右栏
- **重点词**释义来自本地 ECDICT 词典（音标 / 词性 / 中文释义 / 考试标签），零延迟、不联网
- 单词**不占右栏**：只在正文里高亮，**点一下就在词旁边弹出释义卡**（弱高亮的词点击也会查本地词典）；
  想把单词卡片放回右栏，可在设置里打开「右侧展示单词卡片」
- 三档高亮主题：**整段/整词高亮**、**下划线**、**虚线**；选中卡片时原文高亮同步加深
- **搜索**单词 / 词组并逐个跳转、点击卡片**固定选中**
- 选中单词 → 右键 → **标为重点词 / 加入生词本**
- 分析结果按分块缓存到 vault 内 `.readlens/`，改了什么只重算什么

### 📑 阅读模式（原文 | 译文并排）

- 工具条「译文对照」开关一键切换（开 = 原文 | 译文并排，关 = 原文 + 右侧讲解卡片）；阅读模式下**左栏原文、右栏译文**逐段并排、顶端对齐（标题、段落、引用、列表都译，代码块 / 表格 / 图片不译）
- 「翻译全文」一键补齐（多路并发、逐段失败隔离、可取消），也可以点单元格里的「翻译这一段」单独翻；译文按段落缓存，与精读模式的段落译文共用
- 阅读模式没有右栏：难点句、词组、单词都只在正文里高亮，**点一下在旁边弹出讲解 / 释义卡片**；**窄屏**（< 60em）译文落到段后
- 正文顶部的大标题后面用括号显示中文译文（「翻译全文」会连标题一起翻译；没译过就不显示）
- 模式按文章记住
- **快速设置**：工具条最右的齿轮按钮，点开即可改文章字体、高亮样式、弱高亮、右侧单词卡片、段落翻译按钮、悬停展开单词卡片；改完立即生效
- **文章字体**：设置 → 阅读 →「文章字体」可选「跟随主题」（默认）或 12 个系统自带字体（按字体名显示：SF Pro / Helvetica Neue / Avenir Next / Georgia / Charter / Palatino / Times New Roman / PingFang SC / Songti SC / Kaiti SC / Heiti SC / Yuanti SC），作用于文章正文（原文与译文，含标题）；讲解卡片保持界面字体

### 🗂 阅读库（Gallery）

- 卡片墙：16:9 封面（自动提取，失败降级为渐变）+ 标题 + 作者/词数 + 加入时间 + 分析状态
- 按阅读状态筛选（全部 / 未读 / 已读）、排序（加入时间 / 词数 / 标题）、失效项清理；分析状态（未分析 / 部分分析 / 已分析）显示在卡片上
- **已读 / 未读**：卡片上一键切换，Gallery 按「未读 / 已读」分组展示，可只看未读；精读视图里也能标记
- 点卡片在**同一标签页**进入精读，顶部面包屑可返回

### 📝 词汇管理

- **生词本**：存成 Obsidian Canvas，一个词一张卡片，网格排布、自动去重
- **已掌握**：生词本里的一个状态，标为已掌握的词在精读里不再出现；卡片上一键标记
- 单词卡片三个操作：`+` 加生词本 / `🎓` 标记已掌握 / `×` 仅本篇删除

### 其它

- 单词卡片上的喇叭：点击朗读（真人录音抓一次后本地缓存；失败自动退回系统语音）
- 本地离线词典（ECDICT，77 万词条，按首字母分片按需加载）
- LLM 走 OpenAI 兼容接口（DeepSeek / Ollama / 任意兼容端点）

---

## 安装

### 方式一：下载 Release（推荐）

1. 打开 [Releases](https://github.com/zhaohongxuan/read-lens/releases)，下载最新 `read-lens.zip`
2. 解压得到 `main.js`、`manifest.json`、`styles.css`
3. 放到 `<你的 vault>/.obsidian/plugins/read-lens/`
4. Obsidian → 设置 → 第三方插件 → 启用 **ReadLens**

> ⚠️ Release 不含离线词典（48MB）。不装也能用，只是重点词没有音标和释义。
> 需要的话执行下面的「构建词典」步骤，把 `dict/` 一起放进插件目录。

### 方式二：从源码部署

```bash
git clone https://github.com/zhaohongxuan/read-lens.git
cd read-lens
npm install
npm run deploy            # 构建 + 部署到 vault
# 指定别的 vault:
node tools/deploy.mjs --vault "/path/to/vault"
```

### 构建离线词典（可选）

```bash
# 下载 ECDICT 源数据到 vendor/
curl -L https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv -o vendor/ecdict.csv
curl -L https://raw.githubusercontent.com/skywind3000/ECDICT/master/lemma.en.txt -o vendor/lemma.en.txt

npm run build:dict        # → dict/（约 48MB，27 个分片）
npm run deploy            # 部署时会自动带上 dict/
```

---

## 配置

启用后：**设置 → ReadLens**

| 项 | 说明 |
| --- | --- |
| LLM Base URL / API Key / 模型 | OpenAI 兼容端点；不填则只有本地词典，无 LLM 讲解 |
| 推理强度 | `none` 关闭思维链（最快）；留空不传 |
| 单篇词数上限 | 默认 20000 |
| 请求并发数 | 同时发几个 AI 请求（分析、翻译、摘要共用），默认 3；1 = 一次一个 |
| 并发块数 | 整篇分析同时分析几块，默认 2（不超过请求并发数） |
| 高亮主题 | 整段高亮 / 下划线 / 虚线 |
| 弱高亮 | 本地词典标注全文够难的词（不调 LLM）；点击这样的词会弹出词典释义 |
| 右侧展示单词卡片 | 关闭（默认）：单词只在正文高亮，点击弹出释义卡；开启：每个重点词在右栏出一张卡片并连线 |
| 生词本 | Canvas，默认 `Vocabulary.canvas`，可在设置里重命名或关联其他 Canvas；已掌握的词也在里面，用状态区分 |
| 单词卡片发音 | 真人发音（点击时联网、自动缓存）/ 仅系统语音（离线）/ 关闭 |
| 口音 | 美式 / 英式 |
| 显示的词汇标签 | 单词卡片上显示哪些标签（可多选）：CET4 / CET6 / IELTS / TOEFL / GRE；全部关闭则不显示 |

---

## 开发

```bash
npm install       # 安装依赖
npm run dev       # 监听并重新打包
npm run build     # tsc 类型检查 + esbuild 打包 → main.js
npm test          # node --test 跑全部单测（520+）
npm run deploy    # 构建并部署到本地 vault
```

**要求**：Node.js ≥ 20

### 目录结构

```
src/
  main.ts              插件入口：命令、视图注册、各项能力接线
  labels.ts            单词卡片上的考试标签（纯函数）
  llm.ts               OpenAI 兼容客户端（requestUrl，免 CORS）
  dict.ts              ECDICT 分片查询 + 词形还原
  pronounce.ts         发音纯逻辑：口音映射、缓存文件名、系统语音挑选
  audio.ts             发音服务：有道录音抓取 / 本地缓存 / 播放 / 系统语音兜底
  speak-button.ts      单词卡片上的喇叭按钮（各卡片共用）
  canvas.ts            Canvas 生词本读写（纯函数）
  article/             整篇精读：分块、锚点定位、排布、视图
  library/             阅读库：清单、封面、元信息、状态、视图
test/                  单测（纯逻辑 + jsdom 集成）
tools/                 构建词典、部署脚本
```

架构约定与踩坑记录见 [AGENTS.md](AGENTS.md)；
设计方案见 [DESIGN.md](DESIGN.md)、[DESIGN-article.md](DESIGN-article.md)、[DESIGN-library.md](DESIGN-library.md)。

### CI / 发布

- **CI**：push / PR 到 `main` 自动跑测试 + 构建（Node 20 / 22）
- **发布**：推送 `v*` tag 自动构建并创建 GitHub Release

```bash
# 发版流程
# 1. 改 manifest.json 与 package.json 的 version(如 0.3.0)
# 2. 在 CHANGELOG.md 顶部加 ## [0.3.0] 章节
git commit -am "chore: release 0.3.0"
git tag 0.3.0                     # 注意:tag 不要带 v 前缀
git push origin main --tags       # 触发 Release workflow
```

> ⚠️ **tag 必须与 `manifest.json` 的 version 完全一致**（`0.3.0`，不是 `v0.3.0`）——
> 这是 Obsidian 社区插件目录的要求，否则插件无法被扫描和分发。

Release workflow 会校验 tag 与 `manifest.json` 一致，不一致直接失败；
发布说明自动取 `CHANGELOG.md` 中对应版本的章节。

---

## 许可

[MIT](LICENSE) —— 可自由使用、复制、修改、分发，包括商业用途。

### 第三方数据

- [ECDICT](https://github.com/skywind3000/ECDICT) —— MIT 许可（词典数据，本仓库不分发，需自行下载构建）
- 发音音频：不随插件分发。点击喇叭时从有道公开的 `dictvoice` 接口获取并缓存在本机插件目录；
  获取不到时使用操作系统自带的语音合成。音频版权归其权利人所有。
