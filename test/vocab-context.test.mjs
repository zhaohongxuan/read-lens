import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

const X = await loadModule("vocab/context.ts");

const PARA =
	"The economic impact seems to be dramatically behind. A second sentence mentions models. " +
	"Dr. Smith said the rigorous approach works. Short one.";

test("wordPattern matches the word and common inflections, case-insensitively", () => {
	const re = X.wordPattern("model");
	assert.ok(re.test("Models are useful"));
	assert.ok(re.test("a model"));
	assert.ok(!re.test("modeling is different".replace("modeling", "remodeling")));
	assert.ok(!re.test("modelled".replace("modelled", "modest")));
});

test("wordPattern escapes regex metacharacters", () => {
	assert.ok(X.wordPattern("co-op").test("a co-op model"));
	assert.ok(!X.wordPattern("a.b").test("axb"));
});

test("findSentenceWithWord returns the sentence containing the word", () => {
	assert.equal(
		X.findSentenceWithWord(PARA, "dramatically"),
		"The economic impact seems to be dramatically behind."
	);
	assert.equal(X.findSentenceWithWord(PARA, "rigorous"), "Dr. Smith said the rigorous approach works.");
});

test("findSentenceWithWord tolerates inflections", () => {
	assert.equal(X.findSentenceWithWord(PARA, "model"), "A second sentence mentions models.");
});

test("findSentenceWithWord prefers a sentence of reasonable length", () => {
	const text = "Models. The models were trained on a very large corpus of text for weeks.";
	assert.equal(
		X.findSentenceWithWord(text, "models"),
		"The models were trained on a very large corpus of text for weeks."
	);
});

test("findSentenceWithWord returns null when absent or empty input", () => {
	assert.equal(X.findSentenceWithWord(PARA, "jaggedness"), null);
	assert.equal(X.findSentenceWithWord("", "model"), null);
	assert.equal(X.findSentenceWithWord(PARA, "  "), null);
});

test("sentencesFromMarkdown strips markdown syntax and splits sentences", () => {
	const md = [
		"---",
		"title: T",
		"---",
		"",
		"# Heading here",
		"",
		"The **economic** impact is [behind](https://x.com).",
		"",
		"- A list item with `code` inside.",
	].join("\n");
	const sentences = X.sentencesFromMarkdown(md);
	assert.ok(sentences.includes("The economic impact is behind."));
	assert.ok(sentences.includes("A list item with code inside."));
	assert.ok(!sentences.some((s) => s.includes("title: T")));
	assert.ok(!sentences.some((s) => s.includes("https://x.com")));
});

test("findSentenceInMarkdown finds the sentence in a note", () => {
	const md = "# Title\n\nThe economic impact seems to be dramatically behind.\n";
	assert.equal(
		X.findSentenceInMarkdown(md, "dramatically"),
		"The economic impact seems to be dramatically behind."
	);
	assert.equal(X.findSentenceInMarkdown(md, "nonexistentword"), null);
});

test("findSentenceInSentences works on a pre-split list", () => {
	const sentences = ["One thing.", "Another thing about models is here."];
	assert.equal(X.findSentenceInSentences(sentences, "models"), "Another thing about models is here.");
	assert.equal(X.findSentenceInSentences([], "models"), null);
});

test("sentenceAround returns the sentence containing the range", () => {
	const start = PARA.indexOf("dramatically");
	const s = X.sentenceAround(PARA, start, start + "dramatically".length);
	assert.equal(s, "The economic impact seems to be dramatically behind.");
});

test("sentenceAround stays inside the paragraph", () => {
	const text = "First paragraph ends here.\n\nSecond paragraph mentions models and more.";
	const start = text.indexOf("models");
	const s = X.sentenceAround(text, start, start + 6);
	assert.equal(s, "Second paragraph mentions models and more.");
});

test("sentenceAround falls back to a window when no sentence matches", () => {
	const text = "no punctuation at all just words around the target word here";
	const start = text.indexOf("target");
	const s = X.sentenceAround(text, start, start + 6);
	assert.ok(s.includes("target"));
	assert.ok(s.length > 6);
});

test("sentenceAround handles empty or out-of-range input", () => {
	assert.equal(X.sentenceAround("", 0, 0), "");
	assert.equal(X.sentenceAround("abc", 99, 120), "");
});

test("sentenceAround works across a paragraph without punctuation", () => {
	const text = "alpha beta gamma\n\ndelta epsilon zeta";
	const start = text.indexOf("epsilon");
	const s = X.sentenceAround(text, start, start + 7);
	assert.equal(s, "delta epsilon zeta");
});

test("pickSourceForWord picks the article with most hits and returns a sentence from it", async () => {
	const X = await loadModule("vocab/context.ts");
	const arts = [
		{ path: "A.md", sentences: ["Agents are everywhere in this long sentence about work.", "Short."] },
		{ path: "B.md", sentences: ["An agent can plan and act on its own in this long sentence.", "Another agent appears in a second long sentence here too."] },
	];
	const r = X.pickSourceForWord(arts, "agent");
	assert.equal(r.path, "B.md");
	assert.equal(r.count, 2);
	assert.ok(r.sentence.includes("agent"));
	assert.equal(X.pickSourceForWord(arts, "zebra"), null);
});

// ---------------------------------------------------------------- splitSentences

test("splitSentences splits on . ! ? followed by whitespace", () => {
	assert.deepEqual(X.splitSentences("One. Two! Three? Four"), ["One.", "Two!", "Three?", "Four"]);
	assert.deepEqual(X.splitSentences(""), []);
});

test("splitSentences keeps abbreviations intact", () => {
	assert.deepEqual(X.splitSentences("Dr. Smith said so. Then e.g. this."), [
		"Dr. Smith said so.",
		"Then e.g. this.",
	]);
});

test("splitSentences does not split decimals or mid-word dots", () => {
	assert.deepEqual(X.splitSentences("It costs 3.5 dollars today."), ["It costs 3.5 dollars today."]);
});
