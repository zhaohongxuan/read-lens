// 选区上下文判断:跳过代码块等,但不能被 <body> 上的主题类名误伤。
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { loadModule } from "./helper.mjs";

let S;
let doc;
before(async () => {
	const dom = new JSDOM(`<!DOCTYPE html><body class="code-default metadata-default theme-light">
		<div class="workspace">
			<div class="markdown-preview-view markdown-rendered">
				<p id="para">The quick brown fox jumps over the lazy dog.</p>
				<pre><code id="code">const x = 1;</code></pre>
				<div class="read-lens-popover"><p id="own">Plugin popover text.</p></div>
			</div>
			<div class="nav-files"><span id="ui">Sidebar item</span></div>
		</div>
	</body>`);
	doc = dom.window.document;
	S = await loadModule("selection.ts");
});

const text = (id) => doc.getElementById(id).firstChild;

test("body theme classes like code-default do not mark note text as skipped", () => {
	assert.equal(S.inNoteContent(text("para")), true);
	assert.equal(S.inSkippedContext(text("para")), false);
});

test("code blocks and the plugin's own UI are still skipped", () => {
	assert.equal(S.inSkippedContext(text("code")), true);
	assert.equal(S.inSkippedContext(text("own")), true);
});

test("text outside note content is not note content", () => {
	assert.equal(S.inNoteContent(text("ui")), false);
});
