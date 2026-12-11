import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const D = await loadModule("article/domtext.ts");

/** 造一个假的文本节点(只需要 nodeValue 语义)。 */
const fakeNode = (text) => ({ nodeValue: text, __fake: true });

test("buildTextIndex concatenates pieces with offsets", () => {
	const raw = [
		{ node: fakeNode("Hello "), text: "Hello " },
		{ node: fakeNode("world"), text: "world" },
	];
	const idx = D.buildTextIndex(raw);
	assert.equal(idx.plain, "Hello world");
	assert.equal(idx.pieces.length, 2);
	assert.equal(idx.pieces[0].start, 0);
	assert.equal(idx.pieces[0].end, 6);
	assert.equal(idx.pieces[1].start, 6);
	assert.equal(idx.pieces[1].end, 11);
});

test("buildTextIndex inserts paragraph separators at block starts", () => {
	const raw = [
		{ node: fakeNode("First para."), text: "First para." },
		{ node: fakeNode("Second para."), text: "Second para." },
	];
	const idx = D.buildTextIndex(raw, new Set([1]));
	assert.equal(idx.plain, "First para.\n\nSecond para.");
	// 第二段的起始偏移应包含分隔符
	assert.equal(idx.pieces[1].start, 13);
});

test("buildTextIndex keeps pending separator across empty pieces", () => {
	// 块首是空文本节点时,分隔符不能丢
	const raw = [
		{ node: fakeNode("First."), text: "First." },
		{ node: fakeNode(""), text: "" },
		{ node: fakeNode("Second."), text: "Second." },
	];
	const idx = D.buildTextIndex(raw, new Set([1]));
	assert.equal(idx.plain, "First.\n\nSecond.");
});

test("buildTextIndex skips empty pieces", () => {
	const raw = [
		{ node: fakeNode(""), text: "" },
		{ node: fakeNode("abc"), text: "abc" },
	];
	const idx = D.buildTextIndex(raw);
	assert.equal(idx.pieces.length, 1);
	assert.equal(idx.plain, "abc");
});

test("planWrap covers only the requested range", () => {
	const n1 = fakeNode("Hello ");
	const n2 = fakeNode("world");
	const idx = D.buildTextIndex([
		{ node: n1, text: "Hello " },
		{ node: n2, text: "world" },
	]);
	// 只包 "world"
	const plan = D.planWrap(idx, 6, 11);
	assert.equal(plan.length, 1);
	assert.equal(plan[0].node, n2);
	assert.equal(plan[0].from, 0);
	assert.equal(plan[0].to, 5);
});

test("planWrap spans multiple nodes", () => {
	const n1 = fakeNode("Hello ");
	const n2 = fakeNode("world");
	const idx = D.buildTextIndex([
		{ node: n1, text: "Hello " },
		{ node: n2, text: "world" },
	]);
	const plan = D.planWrap(idx, 3, 9);
	assert.equal(plan.length, 2);
	assert.equal(plan[0].from, 3);
	assert.equal(plan[0].to, 6);
	assert.equal(plan[1].from, 0);
	assert.equal(plan[1].to, 3);
});

test("planWrap clips to node bounds", () => {
	const n1 = fakeNode("abcdef");
	const idx = D.buildTextIndex([{ node: n1, text: "abcdef" }]);
	const plan = D.planWrap(idx, 2, 4);
	assert.equal(plan.length, 1);
	assert.equal(plan[0].from, 2);
	assert.equal(plan[0].to, 4);
});

test("planWrap returns empty for invalid range", () => {
	const idx = D.buildTextIndex([{ node: fakeNode("abc"), text: "abc" }]);
	assert.deepEqual(D.planWrap(idx, 2, 2), []);
	assert.deepEqual(D.planWrap(idx, 3, 1), []);
});

test("planToRange round-trips", () => {
	const n1 = fakeNode("Hello ");
	const n2 = fakeNode("world");
	const idx = D.buildTextIndex([
		{ node: n1, text: "Hello " },
		{ node: n2, text: "world" },
	]);
	const plan = D.planWrap(idx, 3, 9);
	const r = D.planToRange(idx, plan);
	assert.deepEqual(r, { start: 3, end: 9 });
});

test("trimRange strips surrounding whitespace", () => {
	const plain = "  hello world  ";
	assert.deepEqual(D.trimRange(plain, 0, plain.length), { start: 2, end: 13 });
});

test("trimRange keeps inner whitespace", () => {
	const plain = "a b c";
	assert.deepEqual(D.trimRange(plain, 0, 5), { start: 0, end: 5 });
});

test("trimRange handles all-whitespace range", () => {
	assert.deepEqual(D.trimRange("    ", 0, 4), { start: 4, end: 4 });
});

test("unionBoxes merges boxes", () => {
	const u = D.unionBoxes([
		{ left: 0, top: 10, right: 50, bottom: 20, width: 50, height: 10 },
		{ left: 30, top: 5, right: 80, bottom: 15, width: 50, height: 10 },
	]);
	assert.deepEqual(u, { left: 0, top: 5, right: 80, bottom: 20, width: 80, height: 15 });
});

test("unionBoxes returns null for empty", () => {
	assert.equal(D.unionBoxes([]), null);
});

test("layoutCards aligns to anchors without overlap", () => {
	const tops = D.layoutCards([100, 110, 500], [50, 60, 40], 10);
	assert.equal(tops[0], 100);
	// 第二张:锚点 110 < 上一张底部 150 + 10 -> 推到 160
	assert.equal(tops[1], 160);
	// 第三张:锚点 500 足够远 -> 对齐锚点
	assert.equal(tops[2], 500);
});

test("layoutCards handles empty input", () => {
	assert.deepEqual(D.layoutCards([], []), []);
});

test("connectorPath produces a cubic bezier between points", () => {
	const d = D.connectorPath(100, 50, 400, 200);
	assert.ok(d.startsWith("M 100 50"));
	assert.ok(d.includes("C "));
	assert.ok(d.endsWith("400 200"));
});

test("layoutCardsMixed aligns to anchors", () => {
	const tops = D.layoutCardsMixed([100, 500], [50, 40], 10);
	assert.deepEqual(tops, [100, 500]);
});

test("layoutCardsMixed pushes overlapping cards down", () => {
	const tops = D.layoutCardsMixed([100, 110], [50, 60], 10);
	assert.deepEqual(tops, [100, 160]);
});

test("layoutCardsMixed stacks anchorless cards after previous", () => {
	const tops = D.layoutCardsMixed([100, null], [50, 40], 10);
	// 第二张无锚点 -> 顺延到第一张底部 + 间距
	assert.deepEqual(tops, [100, 160]);
});

test("layoutCardsMixed starts anchorless first card at 0", () => {
	const tops = D.layoutCardsMixed([null, null], [30, 30], 10);
	assert.deepEqual(tops, [0, 40]);
});

test("layoutCardsMixed start pushes the first card below a header", () => {
	assert.deepEqual(D.layoutCardsMixed([10, 500], [40, 40], 10, 100), [100, 500]);
	assert.deepEqual(D.layoutCardsMixed([null, null], [40, 40], 10, 100), [100, 150]);
	// start 为负时按 0 处理
	assert.deepEqual(D.layoutCardsMixed([null], [40], 10, -50), [0]);
});

test("layoutCardsMixed never produces huge values", () => {
	const tops = D.layoutCardsMixed([100, null, null], [50, 50, 50], 10);
	for (const t of tops) assert.ok(t < 100000, `top too large: ${t}`);
	assert.deepEqual(tops, [100, 160, 220]);
});

test("layoutCardsMixed handles empty input", () => {
	assert.deepEqual(D.layoutCardsMixed([], []), []);
});

test("stackCards starts at 0 and stacks with gap", () => {
	assert.deepEqual(D.stackCards([50, 60, 40], 10), [0, 60, 130]);
});

test("stackCards handles empty", () => {
	assert.deepEqual(D.stackCards([]), []);
});

test("stackCards never produces huge values", () => {
	const tops = D.stackCards([50, 50, 50, 50], 12);
	assert.deepEqual(tops, [0, 62, 124, 186]);
	for (const t of tops) assert.ok(t < 10000);
});

test("rangesOverlap detects real overlap", () => {
	assert.equal(D.rangesOverlap({ start: 0, end: 10 }, { start: 5, end: 15 }), true);
	assert.equal(D.rangesOverlap({ start: 0, end: 10 }, { start: 10, end: 20 }), false); // 相接不算
	assert.equal(D.rangesOverlap({ start: 0, end: 10 }, { start: 2, end: 5 }), true); // 包含
});

test("dropOverlapping removes candidates inside priority ranges", () => {
	const priority = [{ start: 0, end: 100 }];
	const cands = [
		{ start: 10, end: 20, id: "in" },
		{ start: 200, end: 210, id: "out" },
		{ start: 95, end: 105, id: "edge" },
	];
	const out = D.dropOverlapping(cands, priority);
	assert.deepEqual(out.map((c) => c.id), ["out"]);
});

test("dropOverlapping with empty priority keeps all", () => {
	const cands = [{ start: 0, end: 1 }, { start: 2, end: 3 }];
	assert.equal(D.dropOverlapping(cands, []).length, 2);
});

// ---------------------------------------------------------------- revealScrollTop

/**
 * 视口 0..600、scrollTop=0 的默认输入,按需覆盖字段。
 * 默认是「点正文高亮」的方向:目标 = 卡片,另一头 = 高亮。
 */
const reveal = (over = {}) => ({
	viewTop: 0,
	viewBottom: 600,
	targetTop: 100,
	targetBottom: 200,
	otherTop: 100,
	otherBottom: 130,
	scrollTop: 0,
	maxScrollTop: 5000,
	...over,
});

test("revealScrollTop leaves things alone when the target is fully visible", () => {
	assert.equal(D.revealScrollTop(reveal()), null);
	// 完整可见就一律不动,哪怕贴着视口边缘(留白只决定「滚到哪」)
	assert.equal(D.revealScrollTop(reveal({ targetTop: 10, targetBottom: 110 })), null);
	// 被视口切掉一点 -> 要滚
	assert.notEqual(
		D.revealScrollTop(reveal({ targetTop: 100, targetBottom: 700, scrollTop: 100 })),
		null
	);
});

test("revealScrollTop centers the union when target and other both fit", () => {
	// 高亮在 520..560,卡片在 700..800:并集 520..800 中心 660,视口中心 300 -> 滚 360
	const top = D.revealScrollTop(
		reveal({ otherTop: 520, otherBottom: 560, targetTop: 700, targetBottom: 800 })
	);
	assert.equal(top, 360);
});

test("revealScrollTop scrolls minimally when there is no other side", () => {
	// 目标 900..1000:底边收进留白内,滚 1000 - 576 = 424
	const top = D.revealScrollTop(
		reveal({ otherTop: null, otherBottom: null, targetTop: 900, targetBottom: 1000 })
	);
	assert.equal(top, 424);
});

test("revealScrollTop scrolls minimally when target and other are too far apart", () => {
	// 高亮在 20..60,卡片在 1500..1600:并集比视口高,只把卡片底边收进留白内
	const top = D.revealScrollTop(
		reveal({ otherTop: 20, otherBottom: 60, targetTop: 1500, targetBottom: 1600 })
	);
	assert.equal(top, 1600 - (600 - 24));
	// 卡片在上方同理:顶边收进留白内
	const up = D.revealScrollTop(
		reveal({ otherTop: 900, otherBottom: 930, targetTop: -300, targetBottom: -200, scrollTop: 1200 })
	);
	assert.equal(up, 1200 + -300 - 24);
});

test("revealScrollTop shows the beginning of a target taller than the viewport", () => {
	const top = D.revealScrollTop(
		reveal({ otherTop: 10, otherBottom: 40, targetTop: 900, targetBottom: 1700 })
	);
	assert.equal(top, 900 - 24);
});

test("revealScrollTop clamps to the scrollable range", () => {
	// 已经到底了,目标在下面也滚不动
	assert.equal(
		D.revealScrollTop(reveal({ otherTop: null, otherBottom: null, targetTop: 900, targetBottom: 1000, scrollTop: 400, maxScrollTop: 400 })),
		null
	);
	// 目标在上方但已在顶部:不滚到负数
	assert.equal(
		D.revealScrollTop(reveal({ otherTop: null, otherBottom: null, targetTop: -200, targetBottom: -100, scrollTop: 0, maxScrollTop: 400 })),
		null
	);
	// 需要滚 1024 但最多只能滚 500
	assert.equal(
		D.revealScrollTop(reveal({ otherTop: null, otherBottom: null, targetTop: 1500, targetBottom: 1600, maxScrollTop: 500 })),
		500
	);
});

// ---- 反向:点卡片,目标是正文高亮,另一头是卡片 ----

test("revealScrollTop reverse: leaves things alone when the mark is fully visible", () => {
	assert.equal(D.revealScrollTop(reveal({ targetTop: 300, targetBottom: 340 })), null);
});

test("revealScrollTop reverse: centers the union when mark and card both fit", () => {
	// 卡片在 250..350,高亮在 700..740:并集 250..740 中心 495,视口中心 300 -> 滚 195
	const top = D.revealScrollTop(
		reveal({ otherTop: 250, otherBottom: 350, targetTop: 700, targetBottom: 740 })
	);
	assert.equal(top, 195);
});

test("revealScrollTop reverse: scrolls minimally to the mark when they are far apart", () => {
	// 卡片在 1500..1600,高亮在 -200..-160(视口上方):高亮顶边收进留白内
	const up = D.revealScrollTop(
		reveal({ otherTop: 1500, otherBottom: 1600, targetTop: -200, targetBottom: -160, scrollTop: 2000 })
	);
	assert.equal(up, 2000 + -200 - 24);
	// 高亮在卡片下方:高亮底边收进留白内
	const down = D.revealScrollTop(
		reveal({ otherTop: 20, otherBottom: 60, targetTop: 1500, targetBottom: 1560 })
	);
	assert.equal(down, 1560 - (600 - 24));
});

// ---------------------------------------------------------------- placePopover(单词浮层定位)

const host = { left: 0, top: 0, right: 800, bottom: 600 };

test("placePopover sits below the word, left-aligned", () => {
	const pos = D.placePopover({
		anchor: { left: 100, top: 200, bottom: 220 },
		width: 200,
		height: 80,
		host,
	});
	assert.deepEqual(pos, { left: 100, top: 226 });
});

test("placePopover flips above when there is no room below", () => {
	const pos = D.placePopover({
		anchor: { left: 100, top: 560, bottom: 580 },
		width: 200,
		height: 80,
		host,
	});
	// 上方:560 - 6 - 80 = 474
	assert.deepEqual(pos, { left: 100, top: 474 });
});

test("placePopover clamps horizontally inside the host", () => {
	const right = D.placePopover({
		anchor: { left: 750, top: 100, bottom: 120 },
		width: 200,
		height: 80,
		host,
	});
	assert.equal(right.left, 800 - 8 - 200);
	const left = D.placePopover({
		anchor: { left: -50, top: 100, bottom: 120 },
		width: 200,
		height: 80,
		host,
	});
	assert.equal(left.left, 8);
});

test("placePopover stays inside the host when it fits neither above nor below", () => {
	const pos = D.placePopover({
		anchor: { left: 100, top: 300, bottom: 320 },
		width: 200,
		height: 700, // 比可视区还高
		host,
	});
	assert.equal(pos.top, 8);
});

test("placePopover honours custom gap and margin", () => {
	const pos = D.placePopover({
		anchor: { left: 100, top: 200, bottom: 220 },
		width: 200,
		height: 80,
		host,
		gap: 20,
		margin: 0,
	});
	assert.deepEqual(pos, { left: 100, top: 240 });
});
