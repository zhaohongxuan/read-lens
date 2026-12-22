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

test("blockKind / isTranslatableBlock: 标题不看长度,代码块等不译", () => {
	assert.equal(T.blockKind("H2"), "heading");
	assert.equal(T.blockKind("p"), "para");
	assert.equal(T.blockKind("BLOCKQUOTE"), "quote");
	assert.equal(T.blockKind("UL"), "list");
	assert.equal(T.blockKind("PRE"), "skip");
	assert.equal(T.blockKind("TABLE"), "skip");

	assert.equal(T.isTranslatableBlock("heading", "True Learning Requires a Calm Mind"), true);
	assert.equal(T.isTranslatableBlock("heading", "Notes"), false); // 只有一个词
	assert.equal(T.isTranslatableBlock("heading", "真正的学习"), false);
	assert.equal(T.isTranslatableBlock("para", "Short."), false);
	assert.equal(
		T.isTranslatableBlock("para", "This is a reasonably long English paragraph with several words."),
		true
	);
	assert.equal(
		T.isTranslatableBlock("skip", "This is a reasonably long English paragraph with several words."),
		false
	);
});

test("buildTranslateUserPrompt: 列表块要求每条一行,段落不变", () => {
	const p = T.buildTranslateUserPrompt("Read a little.\nAsk what it means.", { list: true });
	assert.match(p, /每条各译成一行/);
	assert.ok(p.endsWith("Read a little.\nAsk what it means."));
	assert.equal(T.buildTranslateUserPrompt("Hello world."), "Hello world.");
});

test("planBatches: 按块数与词数凑批,超长的块独占一批", () => {
	const jobs = (n, words = 10) =>
		Array.from({ length: n }, (_, i) => ({ key: `k${i}`, text: Array(words).fill("word").join(" ") }));
	assert.deepEqual(
		T.planBatches(jobs(5), 2).map((b) => b.map((j) => j.key)),
		[["k0", "k1"], ["k2", "k3"], ["k4"]]
	);
	// 词数上限:3 个 10 词正好一批,第 4 个会把批次撑到 40 > 35
	assert.deepEqual(T.planBatches(jobs(4, 10), 6, 35).map((b) => b.length), [3, 1]);
	// 单个超长的块独占一批
	assert.deepEqual(
		T.planBatches(
			[
				{ key: "big", text: Array(100).fill("w").join(" ") },
				{ key: "s", text: "one two" },
			],
			6,
			50
		).map((b) => b.map((j) => j.key)),
		[["big"], ["s"]]
	);
	assert.deepEqual(T.planBatches([]), []);
});

test("buildBatchUserPrompt / parseBatchTranslation: 按 <<<序号>>> 一一对应", () => {
	assert.equal(
		T.buildBatchUserPrompt(["First block.", "Second block."]),
		"<<<1>>>\nFirst block.\n\n<<<2>>>\nSecond block."
	);
	assert.match(T.buildBatchSystemPrompt(), /<<<序号>>>/);

	assert.deepEqual(T.parseBatchTranslation("<<<1>>>\n第一段。\n\n<<<2>>>\n第二段。", 2), [
		"第一段。",
		"第二段。",
	]);
	// 列表块可以多行
	assert.deepEqual(T.parseBatchTranslation("<<<1>>>\n一\n二\n\n<<<2>>>\n译文", 2), ["一\n二", "译文"]);
	// 漏掉的段为 null;序号越界 / 重复忽略;空内容为 null
	assert.deepEqual(T.parseBatchTranslation("<<<1>>>\n只有第一段", 2), ["只有第一段", null]);
	assert.deepEqual(T.parseBatchTranslation("<<<1>>>\n甲\n<<<1>>>\n乙\n<<<3>>>\n丙", 2), ["甲", null]);
	assert.deepEqual(T.parseBatchTranslation("<<<1>>>\n\n<<<2>>>\n乙", 2), [null, "乙"]);
	assert.deepEqual(T.parseBatchTranslation("", 2), [null, null]);
	// 代码块围栏被剥掉
	assert.deepEqual(T.parseBatchTranslation("```\n<<<1>>>\n甲\n```", 1), ["甲"]);
});

test("runTranslations: 凑批 + 小并发,批次失败与漏译只影响该批", async () => {
	const jobs = [1, 2, 3, 4, 5].map((i) => ({ key: `k${i}`, text: `t${i}` }));
	let running = 0;
	let maxRunning = 0;
	const calls = [];
	const started = [];
	const done = [];
	const failed = [];
	await T.runTranslations(
		jobs,
		{
			concurrency: 2,
			batchSize: 2,
			translate: async (batch) => {
				running++;
				maxRunning = Math.max(maxRunning, running);
				calls.push(batch.map((j) => j.key).join("+"));
				await new Promise((r) => setTimeout(r, batch[0].key === "k1" ? 5 : 1));
				running--;
				if (batch[0].key === "k3") throw new Error("boom"); // 第三批(k3、k4)整体失败
				return batch.map((j) => (j.key === "k2" ? null : `译:${j.text}`)); // 第二批里 k2 漏译
			},
		},
		{
			onStart: (k) => started.push(k),
			onDone: (k, t) => done.push([k, t]),
			onError: (k, m) => failed.push([k, m]),
		}
	);
	assert.equal(maxRunning, 2);
	assert.deepEqual(calls, ["k1+k2", "k3+k4", "k5"]);
	assert.deepEqual(started, ["k1", "k2", "k3", "k4", "k5"]);
	assert.deepEqual(
		done.sort((a, b) => a[0].localeCompare(b[0])),
		[
			["k1", "译:t1"],
			["k5", "译:t5"],
		]
	);
	assert.deepEqual(
		failed.sort((a, b) => a[0].localeCompare(b[0])),
		[
			["k2", "模型没有返回这一段的译文"],
			["k3", "boom"],
			["k4", "boom"],
		]
	);
});

test("runTranslations: 取消后不再开始新的批次", async () => {
	const ac = new AbortController();
	const seen = [];
	await T.runTranslations(
		[1, 2, 3, 4].map((i) => ({ key: `k${i}`, text: "" })),
		{
			concurrency: 1,
			batchSize: 1,
			translate: async (batch) => {
				seen.push(batch[0].key);
				ac.abort();
				return ["x"];
			},
		},
		{},
		ac.signal
	);
	assert.deepEqual(seen, ["k1"]);
});
