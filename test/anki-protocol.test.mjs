import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const P = await loadModule("anki/protocol.ts");

test("buildRequest uses version 6 and only includes a non-empty key", () => {
	assert.deepEqual(P.buildRequest("deckNames"), { action: "deckNames", version: 6, params: {} });
	assert.deepEqual(P.buildRequest("findNotes", { query: "x" }, "  "), {
		action: "findNotes",
		version: 6,
		params: { query: "x" },
	});
	assert.equal(P.buildRequest("version", {}, "secret").key, "secret");
});

test("parseResponse returns result and throws AnkiError on error / bad payloads", () => {
	assert.equal(P.parseResponse('{"result":6,"error":null}', "version"), 6);
	assert.deepEqual(P.parseResponse('{"result":[1,2],"error":null}', "findNotes"), [1, 2]);
	assert.throws(
		() => P.parseResponse('{"result":null,"error":"model was not found: X"}', "addNote"),
		/model was not found/
	);
	assert.throws(() => P.parseResponse("not json", "version"), /不是 JSON/);
	assert.throws(() => P.parseResponse('{"foo":1}', "version"), /格式不对/);
	assert.throws(
		() => P.parseResponse('{"result":null,"error":"boom"}', "x"),
		(e) => e.name === "AnkiError" && e.message === "boom"
	);
});

test("isDuplicateError recognises Anki's duplicate message", () => {
	assert.equal(P.isDuplicateError("cannot create note because it is a duplicate"), true);
	assert.equal(P.isDuplicateError("deck was not found: X"), false);
});
