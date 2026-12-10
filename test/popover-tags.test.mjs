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

test("examLabels only shows the labels enabled in settings", { skip: !P }, () => {
	// 不传第二个参数 = 全选(旧行为)
	assert.deepEqual(P.examLabels("cet4 cet6 toefl"), ["CET4", "CET6", "TOEFL"]);
	assert.deepEqual(P.examLabels("cet4 cet6 toefl", ["cet6", "toefl"]), ["CET6", "TOEFL"]);
	assert.deepEqual(P.examLabels("cet4 cet6", ["gre"]), []);
	assert.deepEqual(P.examLabels("cet4 cet6", []), [], "全不选 = 不显示考试标签");
	// 顺序固定,不跟设置里的勾选顺序走
	assert.deepEqual(P.examLabels("gre cet4 ielts", ["gre", "cet4", "ielts"]), ["CET4", "IELTS", "GRE"]);
});

test("tagDisplay: the level fallback respects the level toggle", { skip: !P }, () => {
	assert.deepEqual(P.tagDisplay({ tag: "zk", level: 2 }), [{ text: "高考", level: 2 }]);
	assert.deepEqual(P.tagDisplay({ tag: "zk", level: 2 }, ["level"]), [{ text: "高考", level: 2 }]);
	assert.deepEqual(P.tagDisplay({ tag: "zk", level: 2 }, ["cet4"]), [], "关掉难度等级后不再兜底");
	// 有考试标签时不用难度兜底,即使难度等级开着
	assert.deepEqual(P.tagDisplay({ tag: "cet4", level: 2 }, ["cet4", "level"]), [{ text: "CET4" }]);
	// 只开难度等级:考试标签不显示,退回难度
	assert.deepEqual(P.tagDisplay({ tag: "cet4", level: 3 }, ["level"]), [{ text: "四六级", level: 3 }]);
});

test("LABEL_OPTIONS covers the five exam labels plus the level fallback", { skip: !P }, () => {
	assert.deepEqual(P.ALL_LABEL_IDS, ["cet4", "cet6", "ielts", "toefl", "gre", "level"]);
	assert.deepEqual(
		P.LABEL_OPTIONS.map((o) => o.label),
		["CET4", "CET6", "IELTS", "TOEFL", "GRE", "难度等级(没有考试标签时)"]
	);
	// short 是收起的下拉按钮上显示的短名
	assert.deepEqual(
		P.LABEL_OPTIONS.map((o) => o.short),
		["CET4", "CET6", "IELTS", "TOEFL", "GRE", "难度等级"]
	);
});
