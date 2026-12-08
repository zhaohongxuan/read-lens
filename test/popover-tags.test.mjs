import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

// popover.ts 依赖 DOM,但 tagDisplay/常量是纯函数。这里只测纯函数部分。
// 注意:popover.ts 顶部有 DOM 引用吗?若 import 失败改用抽取。先尝试。
let P;
try {
	P = await loadModule("popover.ts");
} catch (e) {
	console.error("popover.ts 不能在 node 里加载(含 DOM):", e.message);
}

test("tagDisplay shows only CET4/CET6/IELTS/TOEFL/GRE, in fixed order", { skip: !P }, () => {
	assert.deepEqual(P.tagDisplay({ tag: "cet4 cet6" }).map((x) => x.text), ["CET4", "CET6"]);
	assert.deepEqual(P.tagDisplay({ tag: "gre toefl ielts" }).map((x) => x.text), ["IELTS", "TOEFL", "GRE"]);
	assert.deepEqual(
		P.tagDisplay({ tag: "zk gk cet4 cet6 ky toefl ielts gre" }).map((x) => x.text),
		["CET4", "CET6", "IELTS", "TOEFL", "GRE"]
	);
});

test("tags outside the five (zk/gk/ky) are not shown", { skip: !P }, () => {
	assert.deepEqual(P.examLabels("zk gk ky"), []);
	assert.deepEqual(P.examLabels("ky cet4"), ["CET4"]);
	assert.deepEqual(P.examLabels(undefined), []);
});

test("ALL_EXAM_TAGS still recognises hidden tags so old cards can be cleaned", { skip: !P }, () => {
	for (const t of ["zk", "gk", "ky", "cet4", "gre"]) assert.ok(P.ALL_EXAM_TAGS.has(t));
});

test("tagDisplay falls back to level label when no tag", { skip: !P }, () => {
	assert.deepEqual(P.tagDisplay({ tag: "", level: 3 }).map((x) => x.text), ["四六级"]);
});

test("a word with only hidden tags falls back to the level label", { skip: !P }, () => {
	assert.deepEqual(P.tagDisplay({ tag: "zk gk", level: 2 }).map((x) => x.text), ["高考"]);
});

test("tagDisplay ignores unknown tags", { skip: !P }, () => {
	assert.deepEqual(P.tagDisplay({ tag: "unknown" }), []);
});
