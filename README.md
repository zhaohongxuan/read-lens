# ReadLens

在 Obsidian 里读英文的插件：**整篇精读（双栏）+ 阅读库（Gallery）+ 生词本（Canvas）**。

> 许可:[CC BY-NC 4.0](LICENSE) —— 可自由使用、修改、分享，**禁止商业用途**。

## 功能

**整篇文章精读（MarginNote 式双栏）**
- 左栏原文 + 高亮，右栏讲解卡片，曲线连接
- **难点句**讲解（LLM，结合上下文）+ **重点词**释义（本地 ECDICT 词典，零延迟）
- 句中词自动挂在所属难点句下（缩进 + 连线），每句最多显示 3 个，可展开
- 三档高亮主题：整段/整词高亮、下划线、虚线；选中卡片时原文高亮同步加深
- 右侧卡片列表内搜索、卡片点击固定选中
- 选中单词 → 右键 → 加入重点词汇 / 加入生词本

**阅读库（Gallery）**
- 卡片墙：16:9 封面（自动提取，失败降级为渐变）+ 标题 + 作者/词数 + 加入时间 + 分析状态
- 筛选（全部 / 未分析 / 已分析）、排序、失效项清理
- 点卡片直接进入精读（同标签页内切换，带面包屑返回）

**生词本与词汇管理**
- 生词本存成 **Obsidian Canvas**（一个词一张卡片，网格排布、去重）
- **已掌握词汇表**（Canvas）：表里的词不再出现，可从卡片一键标记
- 单词卡片:`+` 加生词本 / `🎓` 标记已掌握 / `×` 仅本篇删除

**其它**
- 侧边栏分析面板（选中一句 → 语境解读/翻译/词汇）
- 本地离线词典（ECDICT，77 万词条）+ 可选 LLM（OpenAI 兼容接口）

## 安装

```bash
npm install
npm run build          # 类型检查 + 打包 main.js
npm run build:dict     # 可选:从 vendor/ 构建离线词典分片(需先下载 ECDICT)
npm run deploy         # 构建并部署到 vault(可用 --vault 指定路径)
```

部署后:Obsidian → 设置 → 第三方插件 → 启用 ReadLens。

词典数据来自 [ECDICT](https://github.com/skywind3000/ECDICT)(MIT),需自行下载到 `vendor/`。

## 开发

```bash
npm run dev     # 监听并重新打包
npm test        # node --test 跑全部单测
```

架构与约定见 [AGENTS.md](AGENTS.md),设计方案见 [DESIGN.md](DESIGN.md)、[DESIGN-article.md](DESIGN-article.md)、[DESIGN-library.md](DESIGN-library.md)。

## 许可

[CC BY-NC 4.0](LICENSE) —— 可以使用、修改、分享(需署名),**不可用于任何商业用途**。

第三方数据:
- ECDICT(MIT)
- 词典构建脚本与插件代码为本项目自有
