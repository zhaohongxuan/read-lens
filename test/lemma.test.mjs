import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const L = await loadModule("lemma.ts");

test("lemmaCandidates returns the word itself first", () => {
	assert.equal(L.lemmaCandidates("rigorous")[0], "rigorous");
});

test("lemmaCandidates maps irregular verbs", () => {
	assert.ok(L.lemmaCandidates("went").includes("go"));
	assert.ok(L.lemmaCandidates("ran").includes("run"));
	assert.ok(L.lemmaCandidates("would").length >= 1);
});

test("lemmaCandidates strips -ing and adds -e form", () => {
	const running = L.lemmaCandidates("running");
	assert.ok(running.includes("run"), "running -> run");
	const making = L.lemmaCandidates("making");
	assert.ok(making.includes("make"), "making -> make");
});

test("lemmaCandidates strips -ed variants", () => {
	const stopped = L.lemmaCandidates("stopped");
	assert.ok(stopped.includes("stop"));
	const walked = L.lemmaCandidates("walked");
	assert.ok(walked.includes("walk"));
});

test("lemmaCandidates handles plural -ies", () => {
	assert.ok(L.lemmaCandidates("factories").includes("factory"));
});

test("lemmaCandidates is de-duped and ordered", () => {
	const c = L.lemmaCandidates("unnerved");
	const set = new Set(c);
	assert.equal(set.size, c.length, "no duplicates");
	assert.equal(c[0], "unnerved");
});

// ---------------------------------------------------------------- inflectedForms(反向:原形 -> 文中形式)

test("inflectedForms lists regular plural and verb forms", () => {
	const f = L.inflectedForms("walk");
	assert.ok(f.includes("walk"));
	assert.ok(f.includes("walks"));
	assert.ok(f.includes("walked"));
	assert.ok(f.includes("walking"));
});

test("inflectedForms handles e-dropping (dodge -> dodging)", () => {
	const f = L.inflectedForms("dodge");
	assert.ok(f.includes("dodging"), f.join(","));
	assert.ok(f.includes("dodged"), f.join(","));
	assert.ok(f.includes("dodges"), f.join(","));
});

test("inflectedForms handles consonant + y (diversify -> diversified)", () => {
	const f = L.inflectedForms("diversify");
	assert.ok(f.includes("diversified"), f.join(","));
	assert.ok(f.includes("diversifies"), f.join(","));
});

test("inflectedForms handles doubled final consonant (plod -> plodding)", () => {
	const f = L.inflectedForms("plod");
	assert.ok(f.includes("plodding"), f.join(","));
	assert.ok(f.includes("plodded"), f.join(","));
	// 以 w / x / y 结尾的不双写
	assert.ok(!L.inflectedForms("show").includes("showwing"));
	assert.ok(!L.inflectedForms("fix").includes("fixxed"));
});

test("inflectedForms is de-duplicated, lower-cased and starts with the word itself", () => {
	const f = L.inflectedForms("Dodge");
	assert.equal(f[0], "dodge");
	assert.equal(new Set(f).size, f.length);
	assert.deepEqual(L.inflectedForms("  "), []);
});
