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
