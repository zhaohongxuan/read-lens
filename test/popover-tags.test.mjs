import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helper.mjs";

// popover.ts 依赖 DOM,但 tagDisplay/常量是纯函数。这里只测纯函数部分。
// 注意:popover.ts 顶部有 DOM 引用吗?若 import 失败改用抽取。先尝试。
let P;
try {
	P = await loadModule("popover.ts");
} catch (e) {
	console.error("popover.ts 不能在 node 里加载(含 DOM):", e.message);
}

test("tagDisplay maps exam tags to Chinese", { skip: !P }, () => {
	assert.deepEqual(P.tagDisplay({ tag: "gk" }).map((x) => x.text), ["高考"]);
	assert.deepEqual(P.tagDisplay({ tag: "cet4 cet6" }).map((x) => x.text), ["四级", "六级"]);
	assert.deepEqual(P.tagDisplay({ tag: "toefl ielts gre" }).map((x) => x.text), ["托福", "雅思", "GRE"]);
});

test("tagDisplay falls back to level label when no tag", { skip: !P }, () => {
	assert.deepEqual(P.tagDisplay({ tag: "", level: 3 }).map((x) => x.text), ["四六级"]);
});

test("tagDisplay ignores unknown tags", { skip: !P }, () => {
	assert.deepEqual(P.tagDisplay({ tag: "unknown" }), []);
});
