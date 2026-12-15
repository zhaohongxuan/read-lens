// 段落翻译的纯逻辑单测。
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const T = await loadModule("article/translate.ts");

test("paragraphKey:同一段文字(空白不同)得到同一个 key", () => {
	const a = T.paragraphKey("  The   quick brown fox  jumps. ");
	const b = T.paragraphKey("The quick brown fox jumps.");
	assert.equal(a, b);
	assert.match(a, /^[0-9a-f]{8}$/);
	assert.notEqual(a, T.paragraphKey("A different paragraph."));
});

test("isTranslatableParagraph:过短 / 无英文的段落跳过", () => {
	assert.equal(T.isTranslatableParagraph("This is a reasonably long English paragraph with several words."), true);
	assert.equal(T.isTranslatableParagraph("Short."), false);
	assert.equal(T.isTranslatableParagraph("   "), false);
	assert.equal(T.isTranslatableParagraph("中文段落".repeat(20)), false);
});

test("prompts:只要求输出译文", () => {
	const sys = T.buildTranslateSystemPrompt();
	assert.match(sys, /只输出译文/);
	assert.equal(T.buildTranslateUserPrompt("  Hello world.  "), "Hello world.");
});

test("parseParagraphTranslation:去围栏与引号,保留正文", () => {
	assert.equal(T.parseParagraphTranslation("  这是一段译文。  "), "这是一段译文。");
	assert.equal(T.parseParagraphTranslation("```markdown\n这是一段译文。\n```"), "这是一段译文。");
	assert.equal(T.parseParagraphTranslation("“这是一段译文。”"), "这是一段译文。");
	assert.equal(T.parseParagraphTranslation("  "), null);
});
