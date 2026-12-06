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

test("connectorPathVertical starts at parent and ends at child", () => {
	const d = D.connectorPathVertical(100, 200, 120, 260);
	assert.ok(d.startsWith("M 100 200"));
	assert.ok(d.includes("C "));
	assert.ok(d.endsWith("120 260"));
});

test("connectorPathVertical control points move vertically", () => {
	const d = D.connectorPathVertical(100, 200, 120, 260);
	// 控制点应保持 x 不变、y 向下偏移
	assert.ok(d.includes("100 2"), `unexpected path: ${d}`);
	assert.ok(d.includes("120 2"), `unexpected path: ${d}`);
});

test("connectorPathVertical handles zero distance", () => {
	const d = D.connectorPathVertical(50, 50, 50, 50);
	assert.ok(d.startsWith("M 50 50"));
	assert.ok(d.endsWith("50 50"));
});
