import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const T = await loadModule("article/tree.ts");

test("overlapLength measures intersection", () => {
	assert.equal(T.overlapLength({ start: 0, end: 10 }, { start: 5, end: 15 }), 5);
	assert.equal(T.overlapLength({ start: 0, end: 10 }, { start: 10, end: 20 }), 0);
	assert.equal(T.overlapLength({ start: 0, end: 10 }, { start: 2, end: 4 }), 2);
	assert.equal(T.overlapLength({ start: 5, end: 5 }, { start: 0, end: 10 }), 0);
});

test("assignParent picks the sentence with most overlap", () => {
	const parents = [
		{ start: 0, end: 10 },
		{ start: 8, end: 30 },
	];
	// 词在 9..12:与第二句重叠 4,与第一句重叠 1 -> 归第二句
	assert.equal(T.assignParent({ start: 9, end: 12 }, parents), 1);
});

test("assignParent prefers earlier parent on tie", () => {
	const parents = [
		{ start: 0, end: 10 },
		{ start: 5, end: 15 },
	];
	// 词在 5..10:两句重叠都是 5 -> 取靠前的
	assert.equal(T.assignParent({ start: 5, end: 10 }, parents), 0);
});

test("assignParent returns -1 when no overlap", () => {
	assert.equal(T.assignParent({ start: 100, end: 110 }, [{ start: 0, end: 10 }]), -1);
	assert.equal(T.assignParent({ start: 0, end: 1 }, []), -1);
});

test("groupByParent splits standalone and children", () => {
	const parents = [{ start: 0, end: 20 }];
	const children = [
		{ start: 2, end: 6, id: "in" },
		{ start: 50, end: 55, id: "out" },
		{ start: 10, end: 14, id: "in2" },
	];
	const g = T.groupByParent(children, parents);
	assert.deepEqual(g.standalone.map((c) => c.id), ["out"]);
	assert.deepEqual(g.byParent.get(0).map((c) => c.id), ["in", "in2"]);
});

test("groupByParent with no parents puts all standalone", () => {
	const g = T.groupByParent([{ start: 0, end: 1 }], []);
	assert.equal(g.standalone.length, 1);
	assert.equal(g.byParent.size, 0);
});

test("layoutGroups aligns group to anchor and stacks children from parent top", () => {
	const out = T.layoutGroups([{ anchorTop: 100, parentH: 60, childHs: [40, 40] }], 10);
	assert.equal(out[0].parentTop, 100);
	assert.deepEqual(out[0].childTops, [100, 150]);
	// bottom = max(父底 160, 最后一个子底 190)
	assert.equal(out[0].bottom, 190);
});

test("layoutGroups pushes next group below previous group bottom", () => {
	const out = T.layoutGroups(
		[
			{ anchorTop: 100, parentH: 60, childHs: [40, 40] },
			{ anchorTop: 120, parentH: 50, childHs: [] },
		],
		10
	);
	// 第二组锚点 120 < 上一组底部 190 + 10 -> 顺延到 200
	assert.equal(out[1].parentTop, 200);
	assert.equal(out[1].bottom, 250);
});

test("layoutGroups handles anchorless group by stacking", () => {
	const out = T.layoutGroups(
		[
			{ anchorTop: 0, parentH: 50, childHs: [] },
			{ anchorTop: null, parentH: 30, childHs: [] },
		],
		10
	);
	assert.equal(out[1].parentTop, 60);
});

test("layoutGroups first group without anchor starts at 0", () => {
	const out = T.layoutGroups([{ anchorTop: null, parentH: 40, childHs: [] }], 10);
	assert.equal(out[0].parentTop, 0);
	assert.equal(out[0].bottom, 40);
});

test("layoutGroups empty input", () => {
	assert.deepEqual(T.layoutGroups([], 10), []);
});

test("MAX_CHILDREN_SHOWN is 3", () => {
	assert.equal(T.MAX_CHILDREN_SHOWN, 3);
});

test("layoutGroups childrenBelow puts children under the parent", () => {
	const out = T.layoutGroups(
		[{ anchorTop: 100, parentH: 60, childHs: [40, 40] }],
		10,
		{ childrenBelow: true }
	);
	assert.equal(out[0].parentTop, 100);
	// 第一个子卡片在父卡片底部(160)之下 10
	assert.deepEqual(out[0].childTops, [170, 220]);
	assert.equal(out[0].bottom, 260);
});

test("layoutGroups childrenBelow pushes next group below children", () => {
	const out = T.layoutGroups(
		[
			{ anchorTop: 100, parentH: 60, childHs: [40] },
			{ anchorTop: 120, parentH: 50, childHs: [] },
		],
		10,
		{ childrenBelow: true }
	);
	// 第一组底部 = 170+40 = 210 -> 第二组从 220 开始
	assert.equal(out[1].parentTop, 220);
});

test("layoutGroups childrenBelow with no children", () => {
	const out = T.layoutGroups([{ anchorTop: 0, parentH: 50, childHs: [] }], 10, {
		childrenBelow: true,
	});
	assert.equal(out[0].parentTop, 0);
	assert.equal(out[0].bottom, 50);
	assert.deepEqual(out[0].childTops, []);
});

test("layoutGroups start pushes the first group below a header card", () => {
	const out = T.layoutGroups(
		[
			{ anchorTop: 0, parentH: 50, childHs: [] },
			{ anchorTop: 300, parentH: 50, childHs: [] },
		],
		10,
		{ start: 120 }
	);
	assert.equal(out[0].parentTop, 120);
	assert.equal(out[1].parentTop, 300);
});
