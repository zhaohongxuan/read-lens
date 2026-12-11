import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

// labels.ts 是纯函数模块(单词卡片上的考试标签 / 难度等级)。
const P = await loadModule("labels.ts");

test("tags outside the five (zk/gk/ky) are not shown", () => {
	assert.deepEqual(P.examLabels("zk gk ky"), []);
	assert.deepEqual(P.examLabels("ky cet4"), ["CET4"]);
	assert.deepEqual(P.examLabels(undefined), []);
});

test("ALL_EXAM_TAGS still recognises hidden tags so old cards can be cleaned", () => {
	for (const t of ["zk", "gk", "ky", "cet4", "gre"]) assert.ok(P.ALL_EXAM_TAGS.has(t));
});

test("examLabels only shows the labels enabled in settings", () => {
	// 不传第二个参数 = 全选(旧行为)
	assert.deepEqual(P.examLabels("cet4 cet6 toefl"), ["CET4", "CET6", "TOEFL"]);
	assert.deepEqual(P.examLabels("cet4 cet6 toefl", ["cet6", "toefl"]), ["CET6", "TOEFL"]);
	assert.deepEqual(P.examLabels("cet4 cet6", ["gre"]), []);
	assert.deepEqual(P.examLabels("cet4 cet6", []), [], "全不选 = 不显示考试标签");
	// 顺序固定,不跟设置里的勾选顺序走
	assert.deepEqual(P.examLabels("gre cet4 ielts", ["gre", "cet4", "ielts"]), ["CET4", "IELTS", "GRE"]);
});

test("LABEL_OPTIONS covers exactly the five exam labels", () => {
	assert.deepEqual(P.ALL_LABEL_IDS, ["cet4", "cet6", "ielts", "toefl", "gre"]);
	assert.deepEqual(
		P.LABEL_OPTIONS.map((o) => o.label),
		["CET4", "CET6", "IELTS", "TOEFL", "GRE"]
	);
	// short 是收起的下拉按钮上显示的短名
	assert.deepEqual(
		P.LABEL_OPTIONS.map((o) => o.short),
		["CET4", "CET6", "IELTS", "TOEFL", "GRE"]
	);
	// 「难度等级」选项已移除(从来没有生效过)
	assert.ok(!P.ALL_LABEL_IDS.includes("level"));
});
