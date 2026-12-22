import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const L = await loadModule("llm.ts");

const cfg = () => ({ baseUrl: "http://127.0.0.1:9/v1", apiKey: "sk-test", model: "m", temperature: 0.2 });

function clientWith(handler) {
	return new L.LLMClient(cfg, handler);
}

test("available() reflects config", () => {
	const yes = new L.LLMClient(cfg, async () => ({ status: 200 }));
	assert.equal(yes.available, true);
	const no = new L.LLMClient(() => ({ baseUrl: "", apiKey: "", model: "", temperature: 0 }), async () => ({ status: 200 }));
	assert.equal(no.available, false);
});

test("chat returns message content and sends auth header + body", async () => {
	let captured = null;
	const client = clientWith(async (req) => {
		captured = req;
		return { status: 200, json: { choices: [{ message: { content: "hello" } }] } };
	});
	const out = await client.chat("sys", "user");
	assert.equal(out, "hello");
	assert.equal(captured.url, "http://127.0.0.1:9/v1/chat/completions");
	assert.equal(captured.headers["Authorization"], "Bearer sk-test");
	const body = JSON.parse(captured.body);
	assert.equal(body.messages[0].role, "system");
	assert.equal(body.messages[1].content, "user");
	assert.equal(body.model, "m");
});

test("chat skips auth header when apiKey empty", async () => {
	let captured = null;
	const client = new L.LLMClient(
		() => ({ baseUrl: "http://x/v1", apiKey: "", model: "m", temperature: 0 }),
		async (req) => { captured = req; return { status: 200, json: { choices: [{ message: { content: "ok" } }] } }; }
	);
	await client.chat("s", "u");
	assert.equal(captured.headers["Authorization"], undefined);
});

test("chat throws LLMError on non-2xx", async () => {
	const client = clientWith(async () => ({ status: 500, text: "boom" }));
	await assert.rejects(() => client.chat("s", "u"), (e) => {
		assert.ok(e instanceof L.LLMError);
		assert.match(e.message, /HTTP 500/);
		return true;
	});
});

test("chat parses text body when json missing", async () => {
	const client = clientWith(async () => ({
		status: 200,
		text: JSON.stringify({ choices: [{ message: { content: "fromText" } }] }),
	}));
	assert.equal(await client.chat("s", "u"), "fromText");
});

test("chat throws when content missing", async () => {
	const client = clientWith(async () => ({ status: 200, json: { choices: [] } }));
	await assert.rejects(() => client.chat("s", "u"), /content/);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (content = "x") => ({ status: 200, json: { choices: [{ message: { content } }] } });

/** 记录同时在跑的请求数上限。 */
function tracker(delay = 10) {
	const t = { active: 0, max: 0 };
	t.handler = async () => {
		t.active++;
		t.max = Math.max(t.max, t.active);
		await sleep(delay);
		t.active--;
		return ok();
	};
	return t;
}

test("chat runs up to N requests at once when concurrency is configured", async () => {
	const t = tracker();
	const client = new L.LLMClient(() => ({ ...cfg(), concurrency: 3 }), t.handler);
	const out = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => client.chat("s", String(i))));
	assert.equal(t.max, 3);
	assert.equal(out.length, 6);
});

test("chat falls back to one at a time for invalid concurrency", async () => {
	for (const concurrency of [undefined, 0, -2, NaN, Infinity, 2.7]) {
		const t = tracker();
		const client = new L.LLMClient(() => ({ ...cfg(), concurrency }), t.handler);
		await Promise.all([1, 2, 3].map((i) => client.chat("s", String(i))));
		const want = concurrency === 2.7 ? 2 : 1; // 小数向下取整
		assert.equal(t.max, want, `concurrency=${String(concurrency)}`);
	}
});

test("chat releases its slot when a request fails or the requester throws", async () => {
	let n = 0;
	const client = new L.LLMClient(() => ({ ...cfg(), concurrency: 1 }), async () => {
		n++;
		if (n === 1) return { status: 500, text: "boom" };
		if (n === 2) throw new Error("network down");
		return ok("ok");
	});
	const a = client.chat("s", "1");
	const b = client.chat("s", "2");
	const c = client.chat("s", "3");
	await assert.rejects(() => a, /HTTP 500/);
	await assert.rejects(() => b, /请求失败/);
	assert.equal(await c, "ok"); // 前两个都归还了名额,第三个没有被卡住
});

test("raising concurrency takes effect for queued requests", async () => {
	let limit = 1;
	const t = tracker(20);
	const client = new L.LLMClient(() => ({ ...cfg(), concurrency: limit }), t.handler);
	const first = client.chat("s", "1");
	const queued = [client.chat("s", "2"), client.chat("s", "3"), client.chat("s", "4")];
	limit = 3; // 排队期间调大
	await Promise.all([first, ...queued]);
	assert.equal(t.max, 3);
});

test("chat serializes concurrent calls (queue)", async () => {
	let active = 0, maxActive = 0;
	const client = clientWith(async () => {
		active++; maxActive = Math.max(maxActive, active);
		await new Promise((r) => setTimeout(r, 10));
		active--;
		return { status: 200, json: { choices: [{ message: { content: "x" } }] } };
	});
	await Promise.all([client.chat("s", "1"), client.chat("s", "2"), client.chat("s", "3")]);
	assert.equal(maxActive, 1, "requests should run one at a time");
});

test("chat sends reasoning_effort when configured", async () => {
	let captured = null;
	const client = new L.LLMClient(
		() => ({ baseUrl: "http://x/v1", apiKey: "", model: "m", temperature: 0, reasoningEffort: "none" }),
		async (req) => { captured = req; return { status: 200, json: { choices: [{ message: { content: "ok" } }] } }; }
	);
	await client.chat("s", "u");
	assert.equal(JSON.parse(captured.body).reasoning_effort, "none");
});

test("chat omits reasoning_effort when empty", async () => {
	let captured = null;
	const client = new L.LLMClient(
		() => ({ baseUrl: "http://x/v1", apiKey: "", model: "m", temperature: 0 }),
		async (req) => { captured = req; return { status: 200, json: { choices: [{ message: { content: "ok" } }] } }; }
	);
	await client.chat("s", "u");
	assert.equal("reasoning_effort" in JSON.parse(captured.body), false);
});

test("joinUrl avoids double slashes", () => {
	assert.equal(L.joinUrl("http://h/v1/", "/chat/completions"), "http://h/v1/chat/completions");
	assert.equal(L.joinUrl("http://h/v1", "chat/completions"), "http://h/v1/chat/completions");
});
