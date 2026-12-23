<h1 align="center">ReadLens</h1>

<p align="center">
  <b>Read English inside Obsidian.</b><br>
  A two-column reading view, a card-based reading library (Gallery),<br>
  and a Canvas vocabulary notebook.
</p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> &nbsp;·&nbsp; <a href="#why-readlens">Why ReadLens</a> &nbsp;·&nbsp;
  <a href="#screenshots">Screenshots</a> &nbsp;·&nbsp;
  <a href="#installation">Installation</a> &nbsp;·&nbsp;
  <a href="#configuration">Configuration</a>
</p>

<p align="center">
  <a href="https://github.com/zhaohongxuan/read-lens/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/zhaohongxuan/read-lens/ci.yml?style=flat-square&label=CI&labelColor=27272A&color=7C3AED" alt="CI"></a>
  <a href="https://github.com/zhaohongxuan/read-lens/releases"><img src="https://img.shields.io/github/v/release/zhaohongxuan/read-lens?style=flat-square&label=release&labelColor=27272A&color=7C3AED" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/zhaohongxuan/read-lens?style=flat-square&label=license&labelColor=27272A&color=7C3AED" alt="License: MIT"></a>
</p>

<p align="center">
  <img src="docs/screenshots/overview.webp" alt="ReadLens two-column reading view: original text on the left, explanation and vocabulary cards on the right" width="100%">
</p>

<p align="center">
  ReadLens helps English learners read deeply. Analyse a whole article and get an LLM explanation of each hard sentence,
  while key words are looked up in an offline ECDICT dictionary. Chinese never intrudes on the original text — explanations
  live in cards on the right, connected by curves, and vocabulary becomes an Obsidian Canvas, one card per word.
</p>

> License: [MIT](LICENSE). Free to use, modify and distribute, including commercial use.

---

## Why ReadLens

ReadLens is a reading assistant for English learners — **not** a dictionary or a flashcard app.

The core idea: **Chinese never intrudes on the original text.** Explanations live in cards on the
right and are connected to the text by curves. You look at the left column while reading; the right
column is there only when you want it. Built after a session with MarginNote.

## Screenshots

### Two-column reading view

Original text and highlights on the left, explanations and vocabulary cards on the right, connected
by curves; a summary card sits at the top. This is the hero image at the top of this page.

### Reading library (Gallery)

A card wall: 16:9 cover, title / author / word count / added date, plus analysis status and stats.

![Reading library](docs/screenshots/gallery.webp)

### Vocabulary notebook

Card view of the notebook: word, phonetic, frequency rank, exam tags, definition, the original
sentence, and a source icon that jumps back to the article.

![Vocabulary notebook](docs/screenshots/vocab.webp)

### Synced to Anki

The notebook pushed to Anki as notes (front: word and phonetic; back: definition, sentence, source
link), shown here in an Anki client's card library.

![Synced to Anki](docs/screenshots/anki.png)

---

## Features

### 📖 Whole-article reading (MarginNote-style two columns)

- **Original text + highlights** on the left, **explanation cards** on the right, joined by Bézier
  curves; hover and click stay in sync
- **Hard sentences** are explained by an LLM — in context, focusing on what makes them hard and how
  to read them
- **Key phrases** (collocations, phrasal verbs, idioms) are explained by the LLM too: highlighted in
  the text, with their card in the right column
- **Key words** are looked up in a local ECDICT dictionary (phonetic, part of speech, Chinese
  definition, exam tags) — instant and offline
- Words **stay out of the right column**: they are only highlighted, and **clicking one pops up its
  definition card** right next to it (weakly highlighted words look up the dictionary on click too).
  Turn on "Show word cards in the right column" in settings to put them back
- Three highlight styles: **fill**, **underline**, **dashed**; selecting a card deepens the matching
  highlight in the text
- **Search** words / phrases and jump between hits; click a card to pin it
- Select a word → right-click → **mark as key word / add to notebook**
- Results are cached per chunk under `.readlens/` inside the vault; only changed chunks are re-analysed

### 📑 Reading mode (original | translation side by side)

- Flip the "译文对照" switch in the toolbar (on = original | translation side by side, off = original + explanation cards on the right). In reading mode the **original text sits on the left and its translation on the right**, aligned paragraph by paragraph (headings, paragraphs, quotes and lists are translated; code blocks, tables and images are not)
- "翻译全文" fills in everything that is missing (several requests in parallel, per-paragraph failure isolation, cancellable); or translate a single paragraph from its cell. Translations are cached per paragraph and shared with the paragraph translation in study mode
- Reading mode has no right column: hard sentences, phrases and words are only highlighted, and **clicking one pops up its explanation / definition card** right next to it; on **narrow windows** (< 60em) the translation drops below each paragraph
- The big title at the top of the article shows its Chinese translation in parentheses ("翻译全文" translates the title too; nothing is shown until it has been translated)
- The mode is remembered per article
- **Quick settings**: the gear button at the far right of the toolbar opens a small panel for the article font, highlight style, weak highlights, word cards in the right column, the paragraph-translation button and hover-to-open word cards; changes apply immediately
- **Article font**: Settings → 阅读 → "文章字体" picks "跟随主题" (follow the theme, default) or one of 12 fonts that ship with the system, listed by name (SF Pro / Helvetica Neue / Avenir Next / Georgia / Charter / Palatino / Times New Roman / PingFang SC / Songti SC / Kaiti SC / Heiti SC / Yuanti SC). Applies to the article text (original and translation, headings included); explanation cards keep the interface font

### 🗂 Reading library (Gallery)

- Card wall: 16:9 cover (auto-extracted, with a gradient fallback), title, author, word count, added
  date, analysis status
- Filter by reading status (all / unread / read), sort (added date / word count / title), clean up stale
  entries; analysis status (unanalyzed / partially analyzed / analyzed) is shown on each card
- **Read / unread**: toggle on a card; the gallery groups articles into "unread" and "read" sections
  and can show only the unread ones. You can also mark an article from the reading view
- Click a card to open it in the **same tab**; a breadcrumb takes you back

### 📝 Vocabulary

- **Notebook** is stored as an Obsidian **Canvas**: one card per word, laid out on a grid, de-duplicated
- **Known words** are a status inside the same notebook Canvas; words marked as known never show up again. Mark from a card with one click
- Three actions per word card: `+` add to notebook, `🎓` mark as known, `×` remove from this article only

### Other

- Speaker button on every word card: click to hear it (recorded audio is fetched once and cached
  locally; falls back to the system voice when unavailable)
- Offline dictionary (ECDICT, 770k entries), loaded as letter shards on demand
- LLM via any OpenAI-compatible endpoint (DeepSeek, Ollama, …)

---

## Installation

### Option 1: Download from Releases (recommended)

1. Open [Releases](https://github.com/zhaohongxuan/read-lens/releases) and download the latest `read-lens.zip`
2. Unzip it to get `main.js`, `manifest.json`, `styles.css`
3. Put them in `<your vault>/.obsidian/plugins/read-lens/`
4. Obsidian → Settings → Community plugins → enable **ReadLens**

> The offline dictionary (about 17 MB) is **downloaded automatically on first launch** — no manual
> steps.

### Option 2: Build from source

```bash
git clone https://github.com/zhaohongxuan/read-lens.git
cd read-lens
npm install
npm run deploy            # build + deploy to your vault
# or point at another vault:
node tools/deploy.mjs --vault "/path/to/vault"
```

### Building the offline dictionary (optional)

```bash
# Download the ECDICT sources into vendor/
curl -L https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv -o vendor/ecdict.csv
curl -L https://raw.githubusercontent.com/skywind3000/ECDICT/master/lemma.en.txt -o vendor/lemma.en.txt

npm run build:dict        # → dict/ (about 48 MB, 27 shards)
npm run deploy            # deploy copies dict/ automatically
```

---

## Configuration

After enabling: **Settings → ReadLens**

| Setting | Description |
| --- | --- |
| LLM Base URL / API Key / Model | OpenAI-compatible endpoint; leave empty for offline dictionary only |
| Reasoning effort | `none` disables chain-of-thought (fastest); empty leaves it unset |
| Max words per article | Default 20000 |
| Request concurrency | How many AI requests to send at once (analysis, translation, summary share it). Default 3; 1 = one at a time |
| Concurrency | How many chunks to analyse at once. Default 2 (capped by the request concurrency) |
| Highlight style | fill / underline / dashed |
| Weak highlight | Local-dictionary marks for hard words across the article; clicking one pops up its dictionary entry |
| Show word cards in the right column | Off (default): words are only highlighted and pop up on click; on: every key word gets a card and a connector in the right column |
| Vocabulary notebook | Canvas, default `Vocabulary.canvas`; rename or link another Canvas in settings. Known words live in the same Canvas with the "mastered" status |
| Word pronunciation | Recorded audio (fetched on click, cached locally) / system voice only (offline) / off |
| Accent | US / UK |
| Vocabulary labels | Which labels to show on word cards (multi-select): CET4 / CET6 / IELTS / TOEFL / GRE; turn all off to hide labels |

---

## Development

```bash
npm install       # install dependencies
npm run dev       # watch and rebuild
npm run build     # tsc type-check + esbuild bundle → main.js
npm test          # node --test, all unit tests (520+)
npm run lint      # ESLint (aligned with the community-plugin scanner); must be 0 errors
npm run deploy    # build and deploy to your local vault
```

**Requires** Node.js ≥ 20.

### Project layout

```
src/
  main.ts              plugin entry: commands, views, wiring
  labels.ts            exam tags shown on word cards (pure)
  llm.ts               OpenAI-compatible client (requestUrl, CORS-free)
  dict.ts              ECDICT shard lookup + lemmatisation
  dict-install.ts      (pure) unzip / validate / install the dictionary
  dict-download.ts     first-launch dictionary download
  pronounce.ts         (pure) accent mapping, cache file names, system voice picking
  audio.ts             pronunciation: fetch / cache / play recorded audio, system voice fallback
  speak-button.ts      speaker button shared by the word-card renderers
  canvas.ts            Canvas notebook IO (pure)
  article/             whole-article reading: chunking, anchoring, layout, view
  library/             reading library: index, cover, meta, status, view
test/                  unit tests (pure logic + jsdom integration)
tools/                 dictionary build and deploy scripts
```

Architecture notes and gotchas: [AGENTS.md](AGENTS.md).
Design docs: [DESIGN.md](DESIGN.md), [DESIGN-article.md](DESIGN-article.md), [DESIGN-library.md](DESIGN-library.md).

### CI / release

- **CI**: push / PR to `main` runs lint + tests + build (Node 20 / 22)
- **Release**: pushing a `v*` or plain-version tag builds and publishes a GitHub Release

```bash
# release flow
# 1. bump manifest.json and package.json version (e.g. 0.3.0)
# 2. add a ## [0.3.0] section at the top of CHANGELOG.md
git commit -am "chore: release 0.3.0"
git tag 0.3.0                     # no "v" prefix
git push origin main --tags
```

> ⚠️ The tag **must match** the `manifest.json` version exactly (`0.3.0`, not `v0.3.0`) — this is
> required by the Obsidian community plugin directory.

---

## License

[MIT](LICENSE) — free to use, copy, modify and distribute, including commercial use.

### Third-party data

- [ECDICT](https://github.com/skywind3000/ECDICT) — MIT (dictionary data; not distributed in this
  repo, download and build it yourself)
- Pronunciation audio is not bundled. It is fetched from Youdao's public `dictvoice` endpoint when
  you press the speaker button and cached in the plugin folder; when unavailable, the operating
  system's built-in speech synthesis is used. The audio remains the property of its rights holders.
