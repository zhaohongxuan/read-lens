// A3 集成测试:验证「读缓存 → 只分析缺失块 → 合并 → 保存 → 再次打开全命中」整条链路。
// 用假的 LLM 与假的侧车存储,不依赖 Obsidian / 网络。

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const C = await loadModule("article/chunk.ts");
const S = await loadModule("article/store.ts");
const R = await loadModule("article/runner.ts");

/** 假的侧车磁盘。 */
function makeDisk() {
	const files = new Map();
	return {
		files,
		async read(path) {
			return files.has(path) ? files.get(path) : null;
		},
		async write(path, content) {
			files.set(path, content);
		},
		async remove(path) {
			files.delete(path);
		},
	};
}

const goodJson = (n) =>
	JSON.stringify({
		vocab: [{ word: `word${n}`, reason: "r" }],
		difficult: [{ quote: `para ${n} text`, explain: "e" }],
	});

/**
 * 模拟视图层的 A3 流程。
 * @returns 每轮实际调用 LLM 的次数
 */
async function runFlow({ markdown, disk, model = "m", force = false, source = "A.md" }) {
	const chunks = C.chunkMarkdown(markdown, 50);
	const hashes = chunks.map((c) => c.hash);
	const path = S.storePath(source);

	let store = force ? null : S.parseStore(await disk.read(path));
	if (!store || store.model !== model) {
		store = S.emptyStore(source, C.hashText(markdown), model);
	}
	const pending = new Set(S.pendingHashes(store, hashes, model));
	const todo = chunks.filter((c) => pending.has(c.hash));

	let calls = 0;
	const results = await R.analyzeChunks(
		todo,
		{
			chat: async (sys, user) => {
				calls++;
				const n = (user.match(/para (\d+)/) || [])[1] ?? "0";
				return goodJson(n);
			},
			model,
			concurrency: 2,
		},
		{
			onChunkDone: async (_i, r) => {
				store = S.mergeChunks(store, [r], hashes);
				await disk.write(path, S.serializeStore(store));
			},
		}
	);

	return { calls, store, chunks, hashes, results, path, cachedCount: chunks.length - todo.length };
}

const md = ["para 0 text", "para 1 text", "para 2 text", "para 3 text"]
	.map((p) => `${p} ${"word ".repeat(10)}`)
	.join("\n\n");

test("first run analyzes all chunks and persists sidecar", async () => {
	const disk = makeDisk();
	const r = await runFlow({ markdown: md, disk });
	assert.ok(r.calls > 0, "should call LLM");
	assert.equal(r.cachedCount, 0);
	assert.equal(r.store.chunks.length, r.chunks.length);
	// 侧车已落盘
	assert.ok(disk.files.has(r.path), "sidecar should be written");
	const parsed = S.parseStore(await disk.read(r.path));
	assert.equal(parsed.chunks.length, r.chunks.length);
	assert.equal(parsed.model, "m");
});

test("second run hits cache and calls no LLM", async () => {
	const disk = makeDisk();
	await runFlow({ markdown: md, disk });
	const r2 = await runFlow({ markdown: md, disk });
	assert.equal(r2.calls, 0, "should not call LLM when fully cached");
	assert.equal(r2.cachedCount, r2.chunks.length);
});

test("editing one paragraph only re-analyzes affected chunks", async () => {
	const disk = makeDisk();
	const first = await runFlow({ markdown: md, disk });
	const edited = md.replace("para 2 text", "para 2 CHANGED text");
	const second = await runFlow({ markdown: edited, disk });

	assert.ok(second.calls > 0, "changed content should trigger analysis");
	assert.ok(
		second.calls < first.calls,
		`should analyze fewer chunks (${second.calls} vs ${first.calls})`
	);
	// 未变动的块仍在缓存里
	assert.equal(second.store.chunks.length, second.chunks.length);
});

test("force re-analyzes everything", async () => {
	const disk = makeDisk();
	const first = await runFlow({ markdown: md, disk });
	const forced = await runFlow({ markdown: md, disk, force: true });
	assert.equal(forced.calls, first.calls, "force should re-analyze all");
});

test("changing model invalidates all chunks", async () => {
	const disk = makeDisk();
	await runFlow({ markdown: md, disk, model: "m1" });
	const r2 = await runFlow({ markdown: md, disk, model: "m2" });
	assert.ok(r2.calls > 0, "model change should invalidate cache");
	assert.equal(r2.store.model, "m2");
});

test("partial cache survives cancellation (per-chunk save)", async () => {
	const disk = makeDisk();
	// 需要足够多的分块,才能验证「取消时只完成一部分」
	const bigMd = Array.from({ length: 12 }, (_, i) => `para ${i} text ${"word ".repeat(25)}`).join("\n\n");
	const chunks = C.chunkMarkdown(bigMd, 50);
	assert.ok(chunks.length >= 4, `need >=4 chunks, got ${chunks.length}`);
	const hashes = chunks.map((c) => c.hash);
	const path = S.storePath("A.md");
	let store = S.emptyStore("A.md", C.hashText(bigMd), "m");

	const ac = new AbortController();
	let n = 0;
	await R.analyzeChunks(
		chunks,
		{
			chat: async (sys, user) => {
				n++;
				if (n === 2) ac.abort(); // 第 2 块后取消
				return goodJson((user.match(/para (\d+)/) || [])[1] ?? "0");
			},
			model: "m",
			concurrency: 1,
		},
		{
			onChunkDone: async (_i, r) => {
				store = S.mergeChunks(store, [r], hashes);
				await disk.write(path, S.serializeStore(store));
			},
		},
		ac.signal
	);

	// 已完成的块必须已落盘
	const saved = S.parseStore(await disk.read(path));
	assert.ok(saved, "sidecar should exist after cancel");
	assert.ok(saved.chunks.length >= 1, "completed chunks should be persisted");
	assert.ok(saved.chunks.length < chunks.length, "not all chunks should be done");

	// 再次运行:只补缺失的块
	const pending = S.pendingHashes(saved, hashes, "m");
	assert.ok(pending.length > 0);
	assert.ok(pending.length < hashes.length, "cached chunks should be reused");
});

test("errored chunk is not treated as cached and gets retried", async () => {
	const disk = makeDisk();
	const chunks = C.chunkMarkdown(md, 50);
	const hashes = chunks.map((c) => c.hash);
	const path = S.storePath("A.md");
	let store = S.emptyStore("A.md", C.hashText(md), "m");

	let n = 0;
	await R.analyzeChunks(
		chunks,
		{
			chat: async () => {
				n++;
				if (n === 1) throw new Error("boom");
				return goodJson("1");
			},
			model: "m",
			concurrency: 1,
		},
		{
			onChunkDone: async (_i, r) => {
				store = S.mergeChunks(store, [r], hashes);
				await disk.write(path, S.serializeStore(store));
			},
			onChunkError: () => {},
		}
	);

	const saved = S.parseStore(await disk.read(path));
	const pending = S.pendingHashes(saved, hashes, "m");
	assert.equal(pending.length, 1, "the failed chunk should be pending again");
	assert.equal(S.findChunk(saved, pending[0]), undefined);
});

test("sidecar path uses .readlens dir", async () => {
	const disk = makeDisk();
	const r = await runFlow({ markdown: md, disk });
	assert.ok(r.path.startsWith(".readlens/"), `path was ${r.path}`);
});
