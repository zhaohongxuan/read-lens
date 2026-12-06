import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const P = await loadModule("prompt.ts");

test("buildUserPrompt includes title, context, and target markers", () => {
	const s = P.buildUserPrompt({
		sentence: "The quick fox.",
		contextBefore: "Before here.",
		contextAfter: "After here.",
		title: "My Article",
	});
	assert.ok(s.includes("【文章标题】My Article"));
	assert.ok(s.includes("【上文】Before here."));
	assert.ok(s.includes(">>> The quick fox. <<<"));
	assert.ok(s.includes("【下文】After here."));
});

test("buildUserPrompt omits empty optional parts", () => {
	const s = P.buildUserPrompt({ sentence: "Only.", contextBefore: "", contextAfter: "" });
	assert.ok(!s.includes("【文章标题】"));
	assert.ok(!s.includes("【上文】"));
	assert.ok(s.includes(">>> Only. <<<"));
});

test("parseAnalysis splits sections by ###", () => {
	const raw = `### 语境解读
作者在此处强调因果。

### 结构
主干是主谓宾。

### 语法点
这里有倒装。

### 翻译
这是翻译。

### 重点词
["rigorous","unnerve"]`;
	const r = P.parseAnalysis(raw);
	assert.equal(r.context, "作者在此处强调因果。");
	assert.equal(r.structure, "主干是主谓宾。");
	assert.equal(r.grammar, "这里有倒装。");
	assert.equal(r.translation, "这是翻译。");
	assert.deepEqual(r.keyTerms, ["rigorous", "unnerve"]);
});

test("parseAnalysis handles missing sections gracefully", () => {
	const r = P.parseAnalysis("### 翻译\n你好。");
	assert.equal(r.translation, "你好。");
	assert.equal(r.context, undefined);
});

test("parseAnalysis falls back to whole text as context when no headers", () => {
	const r = P.parseAnalysis("没有小节的纯文本回答。");
	assert.equal(r.context, "没有小节的纯文本回答。");
});

test("parseAnalysis parses non-JSON term list", () => {
	const r = P.parseAnalysis("### 重点词\nrigorous, unnerve; machine");
	assert.deepEqual(r.keyTerms, ["rigorous", "unnerve", "machine"]);
});

test("parseAnalysis parses term objects ({word,pos,meaning})", () => {
	const r = P.parseAnalysis(
		`### 重点词\n[{"word":"until","pos":"prep","meaning":"直到"},{"word":"widely","pos":"adv","meaning":"广泛地"}]`
	);
	assert.deepEqual(r.keyTerms, ["until", "widely"]);
});

test("parseAnalysis recognizes 难点讲解 section", () => {
	const raw = `### 难点讲解
这里 all but 表示"几乎",容易误读。
### 翻译
他几乎放弃。`;
	const r = P.parseAnalysis(raw);
	assert.equal(r.structure, `这里 all but 表示"几乎",容易误读。`);
	assert.equal(r.translation, "他几乎放弃。");
});

test("parseAnalysis keeps 难点讲解 empty when model leaves it blank", () => {
	const raw = `### 难点讲解

### 翻译
简单句。`;
	const r = P.parseAnalysis(raw);
	assert.equal(r.structure, undefined);
	assert.equal(r.translation, "简单句。");
});
