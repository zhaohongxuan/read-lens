import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import { loadModule } from "./helper.mjs";

const D = await loadModule("dict-install.ts");

/** 假的 vault adapter(内存文件系统)。 */
function makeHost(pluginDir = ".obsidian/plugins/read-lens") {
	const files = new Map();
	const dirs = new Set();
	return {
		files,
		dirs,
		host: {
			pluginDir,
			adapter: {
				async exists(p) {
					return files.has(p) || dirs.has(p);
				},
				async read(p) {
					if (!files.has(p)) throw new Error("not found: " + p);
					return files.get(p);
				},
				async write(p, data) {
					files.set(p, data);
				},
				async mkdir(p) {
					dirs.add(p);
				},
				async rmdir(p) {
					dirs.delete(p);
					for (const k of [...files.keys()]) {
						if (k.startsWith(p + "/")) files.delete(k);
					}
				},
			},
		},
	};
}

const meta = JSON.stringify({ count: 770237, shards: ["a", "b", "_other"] });
const lemma = JSON.stringify({ ran: "run" });
const shardA = JSON.stringify({ alpha: ["", "阿尔法", "", "", "", ""] });

function goodZip() {
	return zipSync({
		"_meta.json": strToU8(meta),
		"_lemma.json": strToU8(lemma),
		"a.json": strToU8(shardA),
	});
}

test("constants point at the dict release", () => {
	assert.equal(D.DICT_VERSION, "dict-v1");
	assert.ok(D.DICT_URL.endsWith("/dict-v1/dict.zip"));
	assert.ok(D.DICT_URL.startsWith("https://github.com/"));
});

test("isDictInstalled is false on empty vault", async () => {
	const { host } = makeHost();
	assert.equal(await D.isDictInstalled(host), false);
});

test("installDictFromZip writes all json files", async () => {
	const { host, files } = makeHost();
	const r = await D.installDictFromZip(host, goodZip());
	assert.equal(r.ok, true);
	assert.equal(r.files, 3);
	assert.equal(r.shards, 3);
	assert.equal(r.words, 770237);
	assert.equal(files.get(".obsidian/plugins/read-lens/dict/a.json"), shardA);
	assert.equal(files.get(".obsidian/plugins/read-lens/dict/_lemma.json"), lemma);
});

test("isDictInstalled becomes true after install", async () => {
	const { host } = makeHost();
	await D.installDictFromZip(host, goodZip());
	assert.equal(await D.isDictInstalled(host), true);
});

test("installedDictMeta reads meta", async () => {
	const { host } = makeHost();
	await D.installDictFromZip(host, goodZip());
	const m = await D.installedDictMeta(host);
	assert.equal(m.count, 770237);
	assert.deepEqual(m.shards, ["a", "b", "_other"]);
});

test("installedDictMeta is null when not installed", async () => {
	const { host } = makeHost();
	assert.equal(await D.installedDictMeta(host), null);
});

test("install fails when required file missing, and writes nothing", async () => {
	const { host, files } = makeHost();
	const bad = zipSync({ "a.json": strToU8(shardA) });
	const r = await D.installDictFromZip(host, bad);
	assert.equal(r.ok, false);
	assert.match(r.error, /_meta\.json/);
	assert.equal(files.size, 0, "should not write partial files");
});

test("install fails on invalid meta json", async () => {
	const { host, files } = makeHost();
	const bad = zipSync({
		"_meta.json": strToU8("not json"),
		"_lemma.json": strToU8(lemma),
	});
	const r = await D.installDictFromZip(host, bad);
	assert.equal(r.ok, false);
	assert.match(r.error, /合法 JSON/);
	assert.equal(files.size, 0);
});

test("install fails when meta has no shards", async () => {
	const { host } = makeHost();
	const bad = zipSync({
		"_meta.json": strToU8(JSON.stringify({ count: 1 })),
		"_lemma.json": strToU8(lemma),
	});
	const r = await D.installDictFromZip(host, bad);
	assert.equal(r.ok, false);
	assert.match(r.error, /索引文件无效/);
});

test("install skips nested and __MACOSX entries", async () => {
	const { host, files } = makeHost();
	const z = zipSync({
		"_meta.json": strToU8(meta),
		"_lemma.json": strToU8(lemma),
		"__MACOSX/._a.json": strToU8("junk"),
		"sub/dir.json": strToU8("{}"),
	});
	const r = await D.installDictFromZip(host, z);
	assert.equal(r.ok, true);
	assert.equal(r.files, 2);
	assert.ok(!files.has(".obsidian/plugins/read-lens/dict/sub/dir.json"));
});

test("install handles corrupt zip bytes", async () => {
	const { host } = makeHost();
	const r = await D.installDictFromZip(host, new Uint8Array([1, 2, 3, 4]));
	assert.equal(r.ok, false);
	assert.ok(r.error);
});

test("removeDict deletes installed files", async () => {
	const { host, files } = makeHost();
	await D.installDictFromZip(host, goodZip());
	assert.ok(files.size > 0);
	await D.removeDict(host);
	assert.equal(files.size, 0);
	assert.equal(await D.isDictInstalled(host), false);
});

test("dictDir joins plugin dir", () => {
	const { host } = makeHost("x/y");
	assert.equal(D.dictDir(host), "x/y/dict");
});
