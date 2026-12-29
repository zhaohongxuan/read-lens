// 集成测试:在真实 DOM(jsdom)上验证「抽索引 → 定位 → 包裹高亮」全流程。
// 单测覆盖了纯函数,这里验证它们组合起来在真实 DOM 上确实能工作,
// 尤其是不破坏原文、跨节点包裹、解包还原这几件容易出错的事。

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { loadModule } from "./helper.mjs";

const D = await loadModule("article/domtext.ts");
const A = await loadModule("article/anchor.ts");
const T = await loadModule("article/translate.ts");

let dom;
before(() => {
	dom = new JSDOM(`<!DOCTYPE html><body>
		<div id="left">
			<p>Another thing that's crazy is how normal the slow takeoff feels.</p>
			<p>The economic impact seems to be <strong>dramatically</strong> behind.</p>
			<p>Reinforcement learning makes the models single-minded.</p>
		</div>
	</body>`);
	globalThis.window = dom.window;
	globalThis.document = dom.window.document;
	globalThis.Node = dom.window.Node;
	globalThis.NodeFilter = dom.window.NodeFilter;
});
after(() => {
	dom?.window.close();
});

const BLOCK_TAGS = new Set(["P", "LI", "H1", "H2", "H3", "BLOCKQUOTE", "TD", "DIV"]);

/** 与视图层 buildIndex 相同的实现。 */
function buildIndexFromDom(leftEl) {
	const raw = [];
	const blockStarts = new Set();
	const walker = document.createTreeWalker(leftEl, NodeFilter.SHOW_TEXT);
	let lastBlock = null;
	let n;
	while ((n = walker.nextNode())) {
		const t = n;
		// 单栏里紧挨在段落下方的译文块不是原文(与视图层 buildIndex 一致)
		if (t.parentElement?.closest(".read-lens-para-tr")) continue;
		// 阅读模式的译文单元格不是原文(与视图层 buildIndex 一致)
		if (t.parentElement?.closest(".read-lens-bi__tr")) continue;
		let block = t.parentElement;
		while (block && block !== leftEl && !BLOCK_TAGS.has(block.tagName)) block = block.parentElement;
		if (block !== lastBlock) {
			blockStarts.add(raw.length);
			lastBlock = block;
		}
		raw.push({ node: t, text: t.nodeValue ?? "" });
	}
	return D.buildTextIndex(raw, blockStarts);
}

/** 与视图层 applyWrap 相同的实现(nested=true 时允许包在已有的 <mark> 里面)。 */
function applyWrap(plan, cls, id, opts = {}) {
	const marks = [];
	for (const p of plan) {
		let node = p.node;
		const parent = node.parentElement;
		if (!parent || (parent.tagName === "MARK" && !opts.nested)) continue;
		const len = node.nodeValue?.length ?? 0;
		if (p.to < len) node.splitText(p.to);
		if (p.from > 0) node = node.splitText(p.from);
		const mark = document.createElement("mark");
		mark.className = cls;
		mark.dataset.anchorId = id;
		node.parentNode?.insertBefore(mark, node);
		mark.appendChild(node);
		marks.push(mark);
	}
	return marks;
}

/** 与视图层 clearResults 相同的解包实现。 */
function unwrap(marks) {
	for (const m of marks) {
		const parent = m.parentNode;
		if (!parent) continue;
		while (m.firstChild) parent.insertBefore(m.firstChild, m);
		parent.removeChild(m);
		parent.normalize();
	}
}


/** 复刻视图层 selectionToRange 的实现(需要 host 才能判断包含关系,这里用 leftEl 变量)。 */
let currentHost = null;
function selectionToRange(index) {
	const sel = window.getSelection();
	if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
	const range = sel.getRangeAt(0);
	if (!currentHost || !currentHost.contains(range.commonAncestorContainer)) return null;

	const startOf = (node, offset, isStart) => {
		if (node.nodeType === 3) {
			const piece = index.pieces.find((p) => p.node === node);
			if (!piece) return null;
			return piece.start + Math.min(offset, piece.text.length);
		}
		const inside = index.pieces.filter((p) => node.contains(p.node));
		if (inside.length === 0) return null;
		return isStart ? inside[0].start : inside[inside.length - 1].end;
	};
	const start = startOf(range.startContainer, range.startOffset, true);
	const end = startOf(range.endContainer, range.endOffset, false);
	if (start === null || end === null || end <= start) return null;
	return { start, end };
}

function leftEl() {
	return document.getElementById("left");
}
function plainText() {
	return leftEl().textContent.replace(/\s+/g, " ").trim();
}

test("buildIndexFromDom collects all text with block separators", () => {
	const idx = buildIndexFromDom(leftEl());
	assert.ok(idx.plain.includes("slow takeoff feels"));
	assert.ok(idx.plain.includes("dramatically behind"));
	// 段落之间应有分隔
	assert.ok(idx.plain.includes("\n\n"), "paragraph separator missing");
});

test("index offsets map back to correct text", () => {
	const idx = buildIndexFromDom(leftEl());
	for (const p of idx.pieces) {
		assert.equal(idx.plain.slice(p.start, p.end), p.text, "piece offset mismatch");
	}
});

test("locate + wrap highlights a quote inside one text node", () => {
	const idx = buildIndexFromDom(leftEl());
	const quote = "how normal the slow takeoff feels";
	const hit = A.locateQuote(idx.plain, quote);
	assert.ok(hit, "quote should be located");
	const r = D.trimRange(idx.plain, hit.start, hit.end);
	const marks = applyWrap(D.planWrap(idx, r.start, r.end), "hl", "a1");
	assert.equal(marks.length, 1);
	assert.equal(marks[0].textContent, quote);
	// 原文完整保留
	assert.ok(plainText().includes(quote));
	unwrap(marks);
});

test("wrap spans multiple text nodes (across <strong>)", () => {
	const idx = buildIndexFromDom(leftEl());
	const quote = "seems to be dramatically behind";
	const hit = A.locateQuote(idx.plain, quote);
	assert.ok(hit, "quote should be located");
	const r = D.trimRange(idx.plain, hit.start, hit.end);
	const marks = applyWrap(D.planWrap(idx, r.start, r.end), "hl", "a2");
	assert.ok(marks.length >= 2, `expected multiple marks, got ${marks.length}`);
	// 拼起来应等于原 quote
	assert.equal(marks.map((m) => m.textContent).join(""), quote);
	unwrap(marks);
});

test("wrapping does not corrupt surrounding text", () => {
	const before = plainText();
	const idx = buildIndexFromDom(leftEl());
	const hit = A.locateQuote(idx.plain, "single-minded");
	const r = D.trimRange(idx.plain, hit.start, hit.end);
	const marks = applyWrap(D.planWrap(idx, r.start, r.end), "hl", "a3");
	assert.equal(plainText(), before, "text changed after wrapping");
	unwrap(marks);
	assert.equal(plainText(), before, "text changed after unwrapping");
});

test("unwrap restores original DOM text exactly", () => {
	const original = leftEl().innerHTML;
	const idx = buildIndexFromDom(leftEl());
	for (const [i, q] of ["slow takeoff", "dramatically behind", "models single-minded"].entries()) {
		const hit = A.locateQuote(idx.plain, q);
		const r = D.trimRange(idx.plain, hit.start, hit.end);
		const marks = applyWrap(D.planWrap(idx, r.start, r.end), "hl", "x" + i);
		unwrap(marks);
	}
	// 文本内容必须完全一致(DOM 结构可能因 normalize 略有差异)
	assert.equal(plainText(), "Another thing that's crazy is how normal the slow takeoff feels. The economic impact seems to be dramatically behind. Reinforcement learning makes the models single-minded.");
	assert.ok(original.length > 0);
});

test("rebuilding index after wrapping still finds later quotes", () => {
	const idx1 = buildIndexFromDom(leftEl());
	const hit1 = A.locateQuote(idx1.plain, "slow takeoff");
	const marks = applyWrap(
		D.planWrap(idx1, D.trimRange(idx1.plain, hit1.start, hit1.end).start, D.trimRange(idx1.plain, hit1.start, hit1.end).end),
		"hl",
		"b1"
	);
	// 包裹后重建索引,后面的 quote 仍应能定位
	const idx2 = buildIndexFromDom(leftEl());
	const hit2 = A.locateQuote(idx2.plain, "dramatically behind");
	assert.ok(hit2, "second quote should still be locatable after first wrap");
	unwrap(marks);
});

test("fuzzy locate works when quote differs slightly from DOM text", () => {
	const idx = buildIndexFromDom(leftEl());
	// 少了 "the" 的变体
	const hit = A.locateQuote(idx.plain, "how normal slow takeoff feels");
	assert.ok(hit, "fuzzy should locate");
	assert.ok(hit.score >= 0.7);
});

test("unlocatable quote returns null and nothing is wrapped", () => {
	const idx = buildIndexFromDom(leftEl());
	const hit = A.locateQuote(idx.plain, "this text is definitely not in the article at all");
	assert.equal(hit, null);
});

test("multiple ranges in the SAME text node: plan all first, apply descending", () => {
	// 回归:曾因「边算边包」导致 splitText 偏移越界报错
	const host = document.createElement("div");
	host.id = "multi";
	host.innerHTML = "<p>alpha beta gamma delta epsilon zeta eta theta iota kappa</p>";
	document.body.appendChild(host);

	const idx = buildIndexFromDom(host);
	const words = ["alpha", "gamma", "epsilon", "theta", "kappa"];
	// 先在未修改的索引上算出全部区间
	const ranges = words
		.map((w) => {
			const hit = A.locateQuote(idx.plain, w);
			assert.ok(hit, `should locate ${w}`);
			return D.trimRange(idx.plain, hit.start, hit.end);
		})
		.sort((a, b) => b.start - a.start);

	// 降序应用:不应抛错
	const allMarks = [];
	for (const r of ranges) {
		const marks = applyWrap(D.planWrap(idx, r.start, r.end), "hl", "m" + r.start);
		allMarks.push(...marks);
	}

	assert.equal(allMarks.length, words.length, "each word should be wrapped once");
	assert.deepEqual(allMarks.map((m) => m.textContent), words.slice().reverse());
	// 原文完整
	assert.equal(
		host.textContent,
		"alpha beta gamma delta epsilon zeta eta theta iota kappa",
		"text must be unchanged"
	);

	unwrap(allMarks);
	assert.equal(host.textContent, "alpha beta gamma delta epsilon zeta eta theta iota kappa");
	host.remove();
});

test("applying a stale plan does not throw (clamped)", () => {
	const host = document.createElement("div");
	host.id = "stale";
	host.innerHTML = "<p>short text here</p>";
	document.body.appendChild(host);

	const idx = buildIndexFromDom(host);
	const plan = D.planWrap(idx, 0, 5);
	// 模拟计划过期:先把节点拆短
	plan[0].node.splitText(3);
	// 再用原计划包裹 -> 偏移量已越界,必须被钳制而不是抛错
	assert.doesNotThrow(() => applyWrap(plan, "hl", "stale"));
	host.remove();
});

test("selection maps to correct plain-text range (single text node)", () => {
	const host = document.createElement("div");
	host.id = "selhost";
	host.innerHTML = "<p>alpha beta gamma delta</p>";
	document.body.appendChild(host);
	const idx = buildIndexFromDom(host);
	currentHost = host;

	// 模拟选中 "gamma"
	const textNode = host.querySelector("p").firstChild;
	const range = document.createRange();
	range.setStart(textNode, 11); // "alpha beta " = 11
	range.setEnd(textNode, 16); // gamma
	const sel = dom.window.getSelection();
	sel.removeAllRanges();
	sel.addRange(range);

	const r = selectionToRange(idx);
	assert.ok(r, "should map selection");
	assert.equal(idx.plain.slice(r.start, r.end), "gamma");
	host.remove();
});

test("selection across <strong> maps correctly", () => {
	const host = document.createElement("div");
	host.id = "selhost2";
	host.innerHTML = "<p>the economic impact is <strong>dramatically</strong> behind</p>";
	document.body.appendChild(host);
	const idx = buildIndexFromDom(host);
	currentHost = host;

	// 选中 "is dramatically"
	const p = host.querySelector("p");
	const first = p.firstChild; // "the economic impact is "
	const strongText = p.querySelector("strong").firstChild;
	const range = document.createRange();
	range.setStart(first, first.nodeValue.length - 3); // "is " 起点
	range.setEnd(strongText, strongText.nodeValue.length); // 整个 "dramatically"
	const sel = dom.window.getSelection();
	sel.removeAllRanges();
	sel.addRange(range);

	const r = selectionToRange(idx);
	assert.ok(r, "should map cross-node selection");
	assert.equal(idx.plain.slice(r.start, r.end).trim(), "is dramatically");
	host.remove();
});

test("collapsed selection returns null", () => {
	const host = document.createElement("div");
	host.innerHTML = "<p>hello world</p>";
	document.body.appendChild(host);
	const idx = buildIndexFromDom(host);
	currentHost = host;
	const tn = host.querySelector("p").firstChild;
	const range = document.createRange();
	range.setStart(tn, 3);
	range.setEnd(tn, 3);
	const sel = dom.window.getSelection();
	sel.removeAllRanges();
	sel.addRange(range);
	assert.equal(selectionToRange(idx), null);
	host.remove();
});

test("selection outside host returns null", () => {
	const host = document.createElement("div");
	host.innerHTML = "<p>inside</p>";
	document.body.appendChild(host);
	const other = document.createElement("div");
	other.innerHTML = "<p>outside text</p>";
	document.body.appendChild(other);
	const idx = buildIndexFromDom(host);
	currentHost = host;
	const tn = other.querySelector("p").firstChild;
	const range = document.createRange();
	range.setStart(tn, 0);
	range.setEnd(tn, 7);
	const sel = dom.window.getSelection();
	sel.removeAllRanges();
	sel.addRange(range);
	assert.equal(selectionToRange(idx), null);
	host.remove();
	other.remove();
});

// ------------------------------------------------ 手动添加句子:与已有高亮重叠

test("manual sentence overlapping an existing mark wraps only the unmarked parts", () => {
	const host = document.createElement("div");
	host.id = "manualhost";
	host.innerHTML = "<p>the economic impact seems to be dramatically behind</p>";
	document.body.appendChild(host);

	// 先有一个重点词高亮(模拟 LLM/手动词已经包过)
	const idx0 = buildIndexFromDom(host);
	const w = A.locateQuote(idx0.plain, "dramatically");
	const wordMarks = applyWrap(
		D.planWrap(idx0, D.trimRange(idx0.plain, w.start, w.end).start, D.trimRange(idx0.plain, w.start, w.end).end),
		"hl-vocab",
		"w1"
	);
	assert.equal(wordMarks.length, 1);

	// 再按选区包一整句(手动添加的句子)
	const idx = buildIndexFromDom(host);
	const s = A.locateQuote(idx.plain, "impact seems to be dramatically behind");
	const r = D.trimRange(idx.plain, s.start, s.end);
	const marks = applyWrap(D.planWrap(idx, r.start, r.end), "hl-strong", "m1");

	// 落在已有 <mark> 里的片段被跳过,不会嵌套、也不会破坏原文
	assert.ok(marks.length >= 1, "should wrap the unmarked parts");
	assert.ok(marks.every((m) => m.querySelector("mark") === null), "no nested marks");
	assert.equal(
		host.textContent,
		"the economic impact seems to be dramatically behind",
		"text must be unchanged"
	);
	// 重点词高亮仍在
	assert.equal(wordMarks[0].isConnected, true);

	unwrap(marks);
	unwrap(wordMarks);
	assert.equal(host.textContent, "the economic impact seems to be dramatically behind");
	host.remove();
});

test("manual sentence fully inside an existing mark yields no marks (range fallback)", () => {
	const host = document.createElement("div");
	host.id = "manualhost2";
	host.innerHTML = "<p>reinforcement learning makes the models single-minded</p>";
	document.body.appendChild(host);

	const idx0 = buildIndexFromDom(host);
	const big = A.locateQuote(idx0.plain, "reinforcement learning makes the models");
	const b = D.trimRange(idx0.plain, big.start, big.end);
	const outer = applyWrap(D.planWrap(idx0, b.start, b.end), "hl-strong", "o1");
	assert.equal(outer.length, 1);

	// 选区完全落在已有高亮里 -> 一个 mark 都包不出来,只能靠 range 兜底定位
	const idx = buildIndexFromDom(host);
	const inner = A.locateQuote(idx.plain, "makes the models");
	const r = D.trimRange(idx.plain, inner.start, inner.end);
	const marks = applyWrap(D.planWrap(idx, r.start, r.end), "hl-strong", "m2");
	assert.equal(marks.length, 0);
	assert.equal(
		host.textContent,
		"reinforcement learning makes the models single-minded",
		"text must be unchanged"
	);

	unwrap(outer);
	assert.equal(host.textContent, "reinforcement learning makes the models single-minded");
	host.remove();
});

// ------------------------------------------------ 嵌套高亮(词组 / 重点词落在难点句里)

test("word inside a sentence highlight is wrapped nested and stays clickable", () => {
	const host = document.createElement("div");
	host.innerHTML = "<p>the economic impact seems to be dramatically behind</p>";
	document.body.appendChild(host);

	// 先包难点句
	const idx0 = buildIndexFromDom(host);
	const s0 = A.locateQuote(idx0.plain, "impact seems to be dramatically behind");
	const sr = D.trimRange(idx0.plain, s0.start, s0.end);
	const outer = applyWrap(D.planWrap(idx0, sr.start, sr.end), "hl-strong", "s1");
	assert.equal(outer.length, 1);

	// 句中的重点词:默认跳过(已被包过),nested 时包在句子高亮里面
	const idx = buildIndexFromDom(host);
	const w = A.locateQuote(idx.plain, "dramatically");
	const wr = D.trimRange(idx.plain, w.start, w.end);
	assert.equal(applyWrap(D.planWrap(idx, wr.start, wr.end), "hl-vocab", "w1").length, 0);
	const inner = applyWrap(D.planWrap(idx, wr.start, wr.end), "hl-vocab", "w1", { nested: true });
	assert.equal(inner.length, 1);
	assert.equal(inner[0].parentElement, outer[0], "word mark should be nested in the sentence mark");
	assert.equal(inner[0].textContent, "dramatically");

	// 点击落在内层高亮上时,最近的 <mark> 是词而不是句子(视图层据此只让最内层响应)
	const target = inner[0];
	assert.equal(target.closest("mark"), inner[0]);
	assert.notEqual(outer[0].closest("mark"), inner[0]);

	// 原文完整;先解包外层、再解包内层,都不丢字
	assert.equal(host.textContent, "the economic impact seems to be dramatically behind");
	unwrap(outer);
	unwrap(inner);
	assert.equal(host.textContent, "the economic impact seems to be dramatically behind");
	host.remove();
});

// ---------------------------------------------------------------- 阅读模式:译文单元格

function cellHost() {
	const host = document.createElement("div");
	host.innerHTML = `
		<div class="read-lens-article__meta"><div class="read-lens-article__meta-title">Title</div></div>
		<h2>True Learning Requires a Calm Mind</h2>
		<p>You may notice that people who make consistent progress often share one particular quality.</p>
		<p>Short.</p>
		<blockquote><p>Understanding arrives on its own schedule.</p><p>The most you can do is show up.</p></blockquote>
		<ul><li>Read a little every day.</li><li>Ask what the <strong>sentence</strong> means.</li></ul>
		<p><img src="chart.png" alt="Chart of how many characters it takes to express the universe of programs"></p>
		<p>Text with <img src="inline.png" alt="inline"> an inline image and enough words to be translated.</p>
		<pre><code>const x = 1;</code></pre>
		<table><tr><td>cell</td></tr></table>
		<hr>`;
	document.body.appendChild(host);
	return host;
}

test("planCells: 标题 / 段落 / 引用 / 列表配译文,其余与文章信息区不配", () => {
	const host = cellHost();
	const all = D.planCells(host);
	const plans = all.filter((p) => p.translatable);
	assert.deepEqual(plans.map((p) => p.tag), ["h2", "p", "blockquote", "ul", "p"]);
	assert.deepEqual(plans.map((p) => p.kind), ["heading", "para", "quote", "list", "para"]);
	// 引用 / 列表里的子块各占一行(不能被 textContent 粘在一起)
	assert.equal(
		plans[2].text,
		"Understanding arrives on its own schedule.\nThe most you can do is show up."
	);
	assert.equal(plans[3].text, "Read a little every day.\nAsk what the sentence means.");
	// 不配译文的块也在结果里(阅读模式要靠它们横跨两栏):短段落、纯图片、代码块、表格、分割线
	assert.deepEqual(
		all.filter((p) => !p.translatable).map((p) => `${p.tag}:${p.media}`),
		["p:false", "p:true", "pre:false", "table:false", "hr:false"]
	);
	// 文章信息区不参与
	assert.equal(all.some((p) => p.block.classList.contains("read-lens-article__meta")), false);
	// 图片的 alt 不算正文:纯图片段落不翻译
	const img = all.find((p) => p.media);
	assert.equal(img?.text, "");
	host.remove();
});

test("planCells: 每个块后面插一个译文单元格,不改变原文的文本索引", () => {
	const host = cellHost();
	const before = buildIndexFromDom(host).plain;
	const plans = D.planCells(host).filter((p) => p.translatable);
	for (const plan of plans) {
		const cell = document.createElement("div");
		cell.className = "read-lens-bi__tr";
		cell.textContent = "这是一段译文。";
		plan.block.parentNode.insertBefore(cell, plan.block.nextSibling);
	}
	// 块与单元格成对:每个块的后一个兄弟就是它的译文
	for (const plan of plans) {
		assert.equal(plan.block.nextElementSibling.classList.contains("read-lens-bi__tr"), true);
	}
	assert.equal(buildIndexFromDom(host).plain, before);
	// 段落的 key 与精读模式(按 textContent 算)一致 → 两边共用同一份译文缓存
	const para = plans.find((p) => p.tag === "p" && !p.block.querySelector("img"));
	assert.equal(T.paragraphKey(para.text), T.paragraphKey(para.block.textContent));
	host.remove();
});

test("blockText: 行尾的翻译按钮不算原文", () => {
	const host = cellHost();
	const p = host.querySelector("p");
	const btn = document.createElement("button");
	btn.className = "read-lens-para-tr__btn";
	btn.textContent = "";
	p.appendChild(btn);
	assert.equal(
		D.blockText(p),
		"You may notice that people who make consistent progress often share one particular quality."
	);
	host.remove();
});

test("单栏:段落下方的译文块不算原文(文本索引与 blockText 都跳过)", () => {
	const host = cellHost();
	const before = buildIndexFromDom(host).plain;
	const p = host.querySelector("p");
	const tr = document.createElement("div");
	tr.className = "read-lens-para-tr";
	tr.textContent = "你可能会注意到,那些持续进步的人往往共有的一个特质。";
	// 紧挨着段落插在它下面
	p.after(tr);
	assert.equal(p.nextElementSibling, tr);
	// 译文不挤进文本索引:锚点偏移不会失效
	assert.equal(buildIndexFromDom(host).plain, before);
	// 引用里的段落同理:blockText 不把译文算进这一块的原文
	const quote = host.querySelector("blockquote");
	const inner = quote.querySelector("p");
	const quoteTr = document.createElement("div");
	quoteTr.className = "read-lens-para-tr";
	quoteTr.textContent = "理解有它自己的节奏。";
	inner.after(quoteTr);
	assert.equal(
		D.blockText(quote),
		"Understanding arrives on its own schedule.\nThe most you can do is show up."
	);
	host.remove();
});
