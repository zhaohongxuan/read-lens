import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const M = await loadModule("library/mastered.ts");

test("isMastered is case-insensitive and trims", () => {
	const set = new Set(["rigorous"]);
	assert.equal(M.isMastered(set, " Rigorous "), true);
	assert.equal(M.isMastered(set, "other"), false);
});
