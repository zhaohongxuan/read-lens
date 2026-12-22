import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const R = await loadModule("article/runner.ts");
const C = await loadModule("article/chunk.ts");

/** 造假分块。 */
const chunk = (i, text = `chunk ${i} text here`) => ({
	index: i,
	paragraphs: [text],
	text,
	words: 4,
	hash: C.hashText(text),
	paraStart: i,
	paraEnd: i + 1,
});

const goodJson = JSON.stringify({
	vocab: [{ word: "alpha", reason: "r" }],
	difficult: [{ quote: "chunk text here", explain: "e" }],
	phrases: [{ phrase: "chunk text", usage: "u" }],
});

test("analyzeChunk parses a good response", async () => {
	const r = await R.analyzeChunk(chunk(0), {
		chat: async () => goodJson,
		model: "m",
	});
	assert.equal(r.error, undefined);
	assert.equal(r.vocab.length, 1);
	assert.equal(r.difficult.length, 1);
	assert.deepEqual(r.phrases, [{ phrase: "chunk text", usage: "u" }]);
	assert.equal(r.model, "m");
	assert.ok(r.at);
});

test("analyzeChunk in vocab-only mode returns no difficult sentences or phrases", async () => {
	const r = await R.analyzeChunk(chunk(0), {
		chat: async () => goodJson,
		model: "m",
		vocabOnly: true,
	});
	assert.equal(r.vocab.length, 1);
	assert.deepEqual(r.difficult, []);
	assert.deepEqual(r.phrases, []);
});

test("analyzeChunk captures errors instead of throwing", async () => {
	const r = await R.analyzeChunk(chunk(0), {
		chat: async () => {
			throw new Error("network down");
		},
		model: "m",
	});
	assert.equal(r.error, "network down");
	assert.deepEqual(r.vocab, []);
	assert.deepEqual(r.difficult, []);
	assert.deepEqual(r.phrases, []);
});

test("analyzeChunk tolerates garbage output", async () => {
	const r = await R.analyzeChunk(chunk(0), {
		chat: async () => "完全不是 JSON",
		model: "m",
	});
	assert.equal(r.error, undefined, "parse failure is not an error");
	assert.deepEqual(r.vocab, []);
	assert.deepEqual(r.difficult, []);
	assert.deepEqual(r.phrases, []);
});

test("analyzeChunks returns results in chunk order", async () => {
	const chunks = [chunk(0), chunk(1), chunk(2)];
	const res = await R.analyzeChunks(
		chunks,
		{ chat: async () => goodJson, model: "m", concurrency: 3 },
		{}
	);
	assert.equal(res.length, 3);
	assert.deepEqual(res.map((r) => r.hash), chunks.map((c) => c.hash));
});

test("analyzeChunks respects concurrency limit", async () => {
	let active = 0;
	let maxActive = 0;
	const chunks = [chunk(0), chunk(1), chunk(2), chunk(3), chunk(4)];
	await R.analyzeChunks(
		chunks,
		{
			chat: async () => {
				active++;
				maxActive = Math.max(maxActive, active);
				await new Promise((r) => setTimeout(r, 10));
				active--;
				return goodJson;
			},
			model: "m",
			concurrency: 2,
		},
		{}
	);
	assert.equal(maxActive, 2, `max concurrency should be 2, got ${maxActive}`);
});

test("analyzeChunks isolates per-chunk failures", async () => {
	const errors = [];
	const chunks = [chunk(0), chunk(1), chunk(2)];
	const res = await R.analyzeChunks(
		chunks,
		{
			chat: async (sys, user) => {
				if (user.includes("chunk 1")) throw new Error("boom");
				return goodJson;
			},
			model: "m",
			concurrency: 1,
		},
		{ onChunkError: (i, msg) => errors.push([i, msg]) }
	);
	assert.equal(res[0].error, undefined);
	assert.equal(res[1].error, "boom");
	assert.equal(res[2].error, undefined);
	assert.deepEqual(errors, [[1, "boom"]]);
});

test("analyzeChunks fires progress callbacks", async () => {
	const started = [];
	const done = [];
	const chunks = [chunk(0), chunk(1)];
	await R.analyzeChunks(
		chunks,
		{ chat: async () => goodJson, model: "m", concurrency: 1 },
		{
			onChunkStart: (i, total) => started.push([i, total]),
			onChunkDone: (i) => done.push(i),
		}
	);
	assert.deepEqual(started, [[0, 2], [1, 2]]);
	assert.deepEqual(done, [0, 1]);
});

test("analyzeChunks waits for an async onChunkDone before resolving", async () => {
	const events = [];
	await R.analyzeChunks(
		[chunk(0), chunk(1)],
		{ chat: async () => goodJson, model: "m", concurrency: 2 },
		{
			onChunkDone: async (i) => {
				events.push(`start ${i}`);
				await new Promise((r) => setTimeout(r, 15));
				events.push(`end ${i}`);
			},
		}
	);
	events.push("resolved");
	assert.equal(events.at(-1), "resolved", "callbacks must finish before analyzeChunks resolves");
	assert.deepEqual(events.filter((e) => e.startsWith("end")).sort(), ["end 0", "end 1"]);
});

test("analyzeChunks rejects when onChunkDone rejects", async () => {
	await assert.rejects(
		() =>
			R.analyzeChunks(
				[chunk(0)],
				{ chat: async () => goodJson, model: "m" },
				{
					onChunkDone: async () => {
						throw new Error("cb boom");
					},
				}
			),
		/cb boom/
	);
});

test("analyzeChunks honours abort signal", async () => {
	const ac = new AbortController();
	ac.abort();
	const res = await R.analyzeChunks(
		[chunk(0), chunk(1)],
		{ chat: async () => goodJson, model: "m" },
		{},
		ac.signal
	);
	assert.equal(res.length, 2);
	for (const r of res) assert.equal(r.error, "已取消");
});

test("analyzeChunks aborts mid-flight for remaining chunks", async () => {
	const ac = new AbortController();
	let calls = 0;
	const chunks = [chunk(0), chunk(1), chunk(2), chunk(3)];
	const res = await R.analyzeChunks(
		chunks,
		{
			chat: async () => {
				calls++;
				if (calls === 1) ac.abort();
				await new Promise((r) => setTimeout(r, 5));
				return goodJson;
			},
			model: "m",
			concurrency: 1,
		},
		{},
		ac.signal
	);
	assert.equal(res.length, 4);
	assert.ok(res.some((r) => r.error === "已取消"), "some chunks should be cancelled");
});

test("analyzeChunks handles empty chunk list", async () => {
	const res = await R.analyzeChunks([], { chat: async () => goodJson, model: "m" }, {});
	assert.deepEqual(res, []);
});

test("analyzeChunks passes prompt with chunk text", async () => {
	let seenUser = "";
	let seenSystem = "";
	await R.analyzeChunks(
		[chunk(0, "unique marker text")],
		{
			chat: async (sys, user) => {
				seenSystem = sys;
				seenUser = user;
				return goodJson;
			},
			model: "m",
		},
		{}
	);
	assert.equal(seenUser, "unique marker text");
	assert.ok(seenSystem.includes('"vocab"'));
	assert.ok(seenSystem.includes('"phrases"'));
});

test("analyzeChunk injects vocabulary level and candidate words", async () => {
	let seenUser = "";
	let seenSystem = "";
	const r = await R.analyzeChunk(chunk(0, "body text"), {
		chat: async (sys, user) => {
			seenSystem = sys;
			seenUser = user;
			return goodJson;
		},
		model: "m",
		vocabLevel: 4000,
		candidatesFor: () => ["jaggedness", "deferral"],
	});
	assert.ok(seenSystem.includes("最常用的 4000 个词"));
	assert.ok(seenUser.startsWith("body text"));
	assert.ok(seenUser.includes("【候选生词】jaggedness, deferral"));
	assert.equal(r.vocab.length, 1);
});

test("analyzeChunk supports async candidatesFor", async () => {
	let seenUser = "";
	await R.analyzeChunk(chunk(0, "body"), {
		chat: async (_s, user) => {
			seenUser = user;
			return goodJson;
		},
		model: "m",
		candidatesFor: async () => ["alpha"],
	});
	assert.ok(seenUser.includes("【候选生词】alpha"));
});

test("vocabOnly asks only for vocab and returns no difficult sentences", async () => {
	let seenSystem = "";
	const r = await R.analyzeChunk(chunk(0), {
		chat: async (sys) => {
			seenSystem = sys;
			return JSON.stringify({
				vocab: [{ word: "alpha", reason: "r" }],
				difficult: [{ quote: "q", explain: "e" }],
			});
		},
		model: "m",
		vocabOnly: true,
		vocabLevel: 3000,
	});
	assert.ok(!seenSystem.includes('"difficult"'));
	assert.ok(seenSystem.includes("最常用的 3000 个词"));
	assert.equal(r.vocab.length, 1);
	assert.deepEqual(r.difficult, [], "vocab-only must not touch difficult sentences");
});
