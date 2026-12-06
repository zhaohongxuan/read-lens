import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const M = await loadModule("library/mastered.ts");
const C = await loadModule("canvas.ts");

const emptyDoc = () => ({ nodes: [], edges: [] });
const serialize = (doc) => JSON.stringify(doc);

test("masteredWordsFromCanvas reads words from card titles", () => {
	const doc = C.addCardsToDoc(emptyDoc(), [{ word: "rigorous" }, { word: "Ephemeral" }]).doc;
	const set = M.masteredWordsFromCanvas(serialize(doc));
	assert.deepEqual([...set].sort(), ["ephemeral", "rigorous"]);
});

test("masteredWordsFromCanvas handles empty / broken input", () => {
	assert.equal(M.masteredWordsFromCanvas(null).size, 0);
	assert.equal(M.masteredWordsFromCanvas("").size, 0);
	assert.equal(M.masteredWordsFromCanvas("{bad json").size, 0);
	assert.equal(M.masteredWordsFromCanvas(JSON.stringify({ nodes: [] })).size, 0);
});

test("addMasteredToDoc adds a card", () => {
	const r = M.addMasteredToDoc(emptyDoc(), { word: "rigorous" });
	assert.equal(r.added, true);
	assert.equal(M.masteredWordsFromCanvas(serialize(r.doc)).has("rigorous"), true);
});

test("addMasteredToDoc refuses duplicates (case-insensitive)", () => {
	const first = M.addMasteredToDoc(emptyDoc(), { word: "rigorous" });
	const second = M.addMasteredToDoc(first.doc, { word: "RIGOROUS" });
	assert.equal(second.added, false);
	assert.equal(second.doc.nodes.length, 1);
});

test("addMasteredToDoc refuses empty word", () => {
	const r = M.addMasteredToDoc(emptyDoc(), { word: "  " });
	assert.equal(r.added, false);
	assert.equal(r.doc.nodes.length, 0);
});

test("addMasteredToDoc keeps card details", () => {
	const r = M.addMasteredToDoc(emptyDoc(), {
		word: "rigorous",
		phonetic: "ˈrɪɡərəs",
		meaning: "严谨的",
	});
	const text = r.doc.nodes[0].text;
	assert.ok(text.includes("**rigorous**"));
	assert.ok(text.includes("ˈrɪɡərəs"));
	assert.ok(text.includes("严谨的"));
});

test("removeMasteredFromDoc removes that card only", () => {
	let doc = M.addMasteredToDoc(emptyDoc(), { word: "alpha" }).doc;
	doc = M.addMasteredToDoc(doc, { word: "beta" }).doc;
	const out = M.removeMasteredFromDoc(doc, "alpha");
	assert.deepEqual([...M.masteredWordsFromCanvas(serialize(out))], ["beta"]);
});

test("removeMasteredFromDoc is case-insensitive", () => {
	const doc = M.addMasteredToDoc(emptyDoc(), { word: "Alpha" }).doc;
	const out = M.removeMasteredFromDoc(doc, "alpha");
	assert.equal(out.nodes.length, 0);
});

test("removeMasteredFromDoc on missing word is a no-op", () => {
	const doc = M.addMasteredToDoc(emptyDoc(), { word: "alpha" }).doc;
	assert.equal(M.removeMasteredFromDoc(doc, "zzz").nodes.length, 1);
});

test("removeMasteredFromDoc drops edges pointing at removed nodes", () => {
	const doc = M.addMasteredToDoc(emptyDoc(), { word: "alpha" }).doc;
	const nodeId = doc.nodes[0].id;
	const withEdge = {
		nodes: doc.nodes,
		edges: [{ id: "e1", fromNode: nodeId, toNode: "other" }],
	};
	const out = M.removeMasteredFromDoc(withEdge, "alpha");
	assert.equal(out.nodes.length, 0);
	assert.equal(out.edges.length, 0);
});

test("isMastered is case-insensitive", () => {
	const set = new Set(["rigorous"]);
	assert.equal(M.isMastered(set, "rigorous"), true);
	assert.equal(M.isMastered(set, " RIGOROUS "), true);
	assert.equal(M.isMastered(set, "other"), false);
});

test("round trip: add then remove leaves empty canvas", () => {
	let doc = M.addMasteredToDoc(emptyDoc(), { word: "alpha" }).doc;
	doc = M.removeMasteredFromDoc(doc, "alpha");
	assert.equal(doc.nodes.length, 0);
});
