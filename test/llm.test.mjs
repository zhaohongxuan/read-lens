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
