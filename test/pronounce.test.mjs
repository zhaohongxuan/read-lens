// 发音纯逻辑:词形规整、缓存文件名、请求地址、系统语音挑选。

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const P = await loadModule("pronounce.ts");

test("normalizeWord: 去首尾空白与标点、转小写", () => {
	assert.equal(P.normalizeWord("  Unnerved "), "unnerved");
	assert.equal(P.normalizeWord("unnerved."), "unnerved");
	assert.equal(P.normalizeWord('"Rigorous"'), "rigorous");
	assert.equal(P.normalizeWord("well-known"), "well-known");
	assert.equal(P.normalizeWord("don't"), "don't");
	assert.equal(P.normalizeWord("take off"), "take off");
});

test("normalizeWord: 非英文词 / 过长 -> 空串(不发请求、不朗读)", () => {
	assert.equal(P.normalizeWord(""), "");
	assert.equal(P.normalizeWord("   "), "");
	assert.equal(P.normalizeWord("2024"), "");
	assert.equal(P.normalizeWord("café"), "", "带重音符号的词跳过,而不是被截成 caf");
	assert.equal(P.normalizeWord("naïve"), "");
	assert.equal(P.normalizeWord("a".repeat(41)), "");
});

test("audioCacheKey: 只留安全字符,大小写共用一个文件", () => {
	assert.equal(P.audioCacheKey("Unnerved", "us"), "unnerved.us.mp3");
	assert.equal(P.audioCacheKey("unnerved", "uk"), "unnerved.uk.mp3");
	assert.equal(P.audioCacheKey("take off", "us"), "take_off.us.mp3");
	assert.equal(P.audioCacheKey("don't", "us"), "don't.us.mp3");
	// 路径穿越类字符不会出现在文件名里
	assert.ok(!P.audioCacheKey("../../etc/passwd", "us").includes("/"));
});

test("dictvoiceUrl: type=1 英式 / type=2 美式,词要转义", () => {
	assert.equal(
		P.dictvoiceUrl("unnerved", "uk"),
		"https://dict.youdao.com/dictvoice?audio=unnerved&type=1"
	);
	assert.equal(
		P.dictvoiceUrl("unnerved", "us"),
		"https://dict.youdao.com/dictvoice?audio=unnerved&type=2"
	);
	assert.equal(
		P.dictvoiceUrl("take off", "us"),
		"https://dict.youdao.com/dictvoice?audio=take%20off&type=2"
	);
});

test("pickVoice: 语言标签下划线/连字符都能匹配,挑不到返回 null", () => {
	const voices = [{ lang: "zh-CN" }, { lang: "en_GB" }, { lang: "en-US" }];
	assert.equal(P.pickVoice(voices, "en-GB"), voices[1]);
	assert.equal(P.pickVoice(voices, "en-US"), voices[2]);
	assert.equal(P.pickVoice(voices, "en-AU"), null);
	assert.equal(P.pickVoice([], "en-US"), null);
});
