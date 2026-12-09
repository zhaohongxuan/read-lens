// 发音服务的集成测试:用内存版 vault adapter + 假的 requestUrl / <audio> / speechSynthesis
// 验证「缓存优先、点一次抓一次、抓不到退回系统语音、负缓存、连按只播后一个」这些
// 在 Obsidian 里点不了、只能靠测试兜底的行为。
//
// audio.ts 依赖 obsidian(只有类型、没有运行时),所以用 esbuild 插件把它替换成
// 读取 globalThis.__RL_REQUEST_URL 的桩。

import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import path from "node:path";

const outfile = path.join(tmpdir(), `readlens-audio-${process.pid}-${Date.now()}.mjs`);
await build({
	entryPoints: [new URL("../src/audio.ts", import.meta.url).pathname],
	bundle: true,
	platform: "node",
	format: "esm",
	outfile,
	logLevel: "silent",
	plugins: [
		{
			name: "obsidian-stub",
			setup(b) {
				b.onResolve({ filter: /^obsidian$/ }, () => ({
					path: "obsidian",
					namespace: "obsidian-stub",
				}));
				b.onLoad({ filter: /.*/, namespace: "obsidian-stub" }, () => ({
					contents: "export const requestUrl = (p) => globalThis.__RL_REQUEST_URL(p);",
					loader: "js",
				}));
			},
		},
	],
});
const { Pronouncer } = await import(pathToFileURL(outfile).href);

const CACHE_DIR = ".obsidian/plugins/read-lens/audio";

/** 内存版 adapter(只实现 Pronouncer 用到的那几个方法)。 */
function makeAdapter() {
	const files = new Map();
	const dirs = new Set();
	return {
		files,
		dirs,
		exists: async (p) => files.has(p) || dirs.has(p),
		readBinary: async (p) => files.get(p),
		writeBinary: async (p, buf) => void files.set(p, buf),
		mkdir: async (p) => void dirs.add(p),
		rmdir: async (p) => {
			dirs.delete(p);
			for (const k of [...files.keys()]) if (k.startsWith(`${p}/`)) files.delete(k);
		},
	};
}

/** 装上假的浏览器环境,返回本次断言要看的记录。 */
function installGlobals(requestUrl, { playFails = false } = {}) {
	const requests = [];
	const played = [];
	const spoken = [];
	const state = { cancelled: 0, paused: 0, lastAudio: null, revoked: 0 };
	const realRevoke = URL.revokeObjectURL.bind(URL);
	URL.revokeObjectURL = (url) => {
		state.revoked++;
		realRevoke(url);
	};

	globalThis.__RL_REQUEST_URL = async (param) => {
		requests.push(param.url);
		return requestUrl(param);
	};
	globalThis.createEl = (tag) => {
		assert.equal(tag, "audio");
		const el = {
			src: "",
			listeners: {},
			addEventListener(type, fn) {
				this.listeners[type] = fn;
			},
			async play() {
				if (playFails) throw new Error("NotAllowedError");
				played.push(this.src);
			},
			pause() {
				state.paused++;
			},
		};
		state.lastAudio = el;
		return el;
	};
	globalThis.SpeechSynthesisUtterance = class {
		constructor(text) {
			this.text = text;
		}
	};
	globalThis.window = {
		speechSynthesis: {
			cancel() {
				state.cancelled++;
			},
			getVoices: () => [{ lang: "en_GB" }, { lang: "en-US" }],
			speak(u) {
				spoken.push(u);
			},
		},
	};
	return { requests, played, spoken, state };
}

const ok = async () => ({ status: 200, arrayBuffer: new ArrayBuffer(8) });

function makePronouncer(adapter, mode = "online", accent = "us") {
	return new Pronouncer(
		{ adapter, cacheDir: CACHE_DIR },
		{ mode: () => mode, accent: () => accent }
	);
}

test("首次点击:抓取 → 写缓存 → 播放;第二次直接读缓存", async () => {
	const adapter = makeAdapter();
	const { requests, played, spoken } = installGlobals(ok);
	const p = makePronouncer(adapter);

	await p.speak("Unnerved");
	assert.deepEqual(requests, [
		"https://dict.youdao.com/dictvoice?audio=unnerved&type=2",
	]);
	assert.ok(adapter.files.has(`${CACHE_DIR}/unnerved.us.mp3`), "应写入缓存");
	assert.equal(played.length, 1);
	assert.equal(spoken.length, 0, "有真人录音就不该用系统语音");

	await p.speak("unnerved");
	assert.equal(requests.length, 1, "第二次不该再发请求");
	assert.equal(played.length, 2);
});

test("缓存文件已存在:不发请求,直接播", async () => {
	const adapter = makeAdapter();
	adapter.files.set(`${CACHE_DIR}/rigorous.uk.mp3`, new ArrayBuffer(4));
	const { requests, played } = installGlobals(ok);
	const p = makePronouncer(adapter, "online", "uk");

	await p.speak("rigorous");
	assert.equal(requests.length, 0);
	assert.equal(played.length, 1);
});

test("对方没有录音(非 200):退回系统语音,并记负缓存不再重问", async () => {
	const adapter = makeAdapter();
	const { requests, played, spoken } = installGlobals(async () => ({
		status: 500,
		arrayBuffer: new ArrayBuffer(0),
	}));
	const p = makePronouncer(adapter);

	await p.speak("zzzqqxwv");
	await p.speak("zzzqqxwv");
	assert.equal(requests.length, 1, "同一个没有录音的词不该反复请求");
	assert.equal(played.length, 0);
	assert.equal(spoken.length, 2);
	assert.equal(spoken[0].text, "zzzqqxwv");
	assert.equal(spoken[0].lang, "en-US");
	assert.equal(spoken[0].voice.lang, "en-US", "应挑语系相符的系统语音");
});

test("断网:退回系统语音,但不记负缓存(下次还能重试)", async () => {
	const adapter = makeAdapter();
	const { requests, spoken } = installGlobals(async () => {
		throw new Error("net::ERR_INTERNET_DISCONNECTED");
	});
	const p = makePronouncer(adapter);

	await p.speak("unnerved");
	await p.speak("unnerved");
	assert.equal(requests.length, 2, "断网不是「没有录音」,下次还要重试");
	assert.equal(spoken.length, 2);
});

test("system 模式:不发请求;off 模式:什么都不做", async () => {
	const adapter = makeAdapter();
	const { requests, played, spoken } = installGlobals(ok);

	await makePronouncer(adapter, "system").speak("unnerved");
	assert.equal(requests.length, 0);
	assert.equal(spoken.length, 1);

	await makePronouncer(adapter, "off").speak("unnerved");
	assert.equal(requests.length, 0);
	assert.equal(played.length, 0);
	assert.equal(spoken.length, 1, "off 时不朗读");
});

test("不是英文词:不发请求、不朗读", async () => {
	const adapter = makeAdapter();
	const { requests, played, spoken } = installGlobals(ok);
	await makePronouncer(adapter).speak("2024");
	assert.equal(requests.length, 0);
	assert.equal(played.length, 0);
	assert.equal(spoken.length, 0);
});

test("连按两个词:只播后一个(慢的那次回来后丢弃)", async () => {
	const adapter = makeAdapter();
	let releaseSlow;
	const slow = new Promise((r) => (releaseSlow = r));
	const { played } = installGlobals(async (param) => {
		if (param.url.includes("slow")) await slow;
		return { status: 200, arrayBuffer: new ArrayBuffer(8) };
	});
	const p = makePronouncer(adapter);

	const first = p.speak("slow");
	await p.speak("fast");
	assert.equal(played.length, 1, "快的那个先播");
	releaseSlow();
	await first;
	assert.equal(played.length, 1, "慢的那个回来后不该再出声");
});

test("播放被拒绝(自动播放策略):释放 object URL 并退回系统语音", async () => {
	const adapter = makeAdapter();
	const { played, spoken, state } = installGlobals(ok, { playFails: true });

	await makePronouncer(adapter).speak("unnerved");
	assert.equal(played.length, 0);
	assert.equal(spoken.length, 1, "应退回系统语音");
	assert.equal(state.revoked, 1, "object URL 必须释放,不能泄漏");
});

test("stop():暂停音频并取消系统语音", async () => {
	const adapter = makeAdapter();
	const { state } = installGlobals(ok);
	const p = makePronouncer(adapter);

	await p.speak("unnerved");
	p.stop();
	assert.equal(state.paused, 1);
	assert.ok(state.cancelled > 0);
});

test("clearCache():删掉缓存目录里的音频,之后重新抓", async () => {
	const adapter = makeAdapter();
	const { requests } = installGlobals(ok);
	const p = makePronouncer(adapter);

	await p.speak("unnerved");
	assert.equal(adapter.files.size, 1);
	assert.equal(await p.clearCache(), true);
	assert.equal(adapter.files.size, 0);

	await p.speak("unnerved");
	assert.equal(requests.length, 2);
});
