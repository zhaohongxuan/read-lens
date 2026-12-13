// 单词卡片上的词性 / 难度 / 柯林斯星级 / 词频标签的格式化(纯函数)。
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const W = await loadModule("article/word-card.ts");

test("levelName:只认 1~5", () => {
	assert.equal(W.levelName(1), "入门");
	assert.equal(W.levelName(3), "中阶");
	assert.equal(W.levelName(5), "高阶");
	assert.equal(W.levelName(0), null);
	assert.equal(W.levelName(6), null);
	assert.equal(W.levelName(undefined), null);
});

test("collinsStars:星级与空心星", () => {
	assert.equal(W.collinsStars(1), "★☆☆☆☆");
	assert.equal(W.collinsStars(3), "★★★☆☆");
	assert.equal(W.collinsStars(5), "★★★★★");
	assert.equal(W.collinsStars(0), null);
	assert.equal(W.collinsStars(6), null);
	assert.equal(W.collinsStars(undefined), null);
});

test("freqRankLabel:有效名次加 #", () => {
	assert.equal(W.freqRankLabel(1), "#1");
	assert.equal(W.freqRankLabel(5120), "#5120");
	assert.equal(W.freqRankLabel(0), null);
	assert.equal(W.freqRankLabel(undefined), null);
});

test("displayPos:剥掉混进词性的考试标签", () => {
	assert.equal(W.displayPos("cet4 cet6 n."), "n");
	assert.equal(W.displayPos("ky toefl v. 使…"), "v 使…");
	assert.equal(W.displayPos("adj."), "adj");
	assert.equal(W.displayPos(""), null);
	assert.equal(W.displayPos(undefined), null);
});

test("metaChips:按 难度 / 星级 / 词频 顺序,缺项跳过", () => {
	assert.deepEqual(W.metaChips({ level: 4, collins: 3, freq: 5120 }), [
		{ text: "进阶", title: "难度等级 4/5" },
		{ text: "★★★☆☆", title: "柯林斯星级 3/5" },
		{ text: "#5120", title: "词频排名 5120(越小越常用)" },
	]);
	assert.deepEqual(W.metaChips({ tag: "cet4" }), []);
	assert.deepEqual(W.metaChips({ level: 2 }), [{ text: "初阶", title: "难度等级 2/5" }]);
});

test("shortenContext:压空白、超长截断", () => {
	assert.equal(W.shortenContext("  a   b\n c "), "a b c");
	assert.equal(W.shortenContext(""), null);
	assert.equal(W.shortenContext(undefined), null);
	const long = "x".repeat(300);
	const short = W.shortenContext(long, 20);
	assert.equal(short, `${"x".repeat(19)}…`);
	assert.equal(short.length, 20);
	assert.equal(W.shortenContext("x".repeat(10), 20), "x".repeat(10));
});
