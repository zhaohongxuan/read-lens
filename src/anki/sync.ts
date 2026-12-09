// 生词本 → Anki 的纯逻辑:笔记内容、幂等 key、内容哈希、同步计划。
// 不依赖 obsidian / 网络,可单测;发请求在 connect.ts,编排(读生词本、写回元信息)在 main.ts。
//
// 方向是单向推送:Obsidian 是内容的权威来源,Anki 只负责复习调度。
// 同步只新增笔记、更新字段和标签,不碰 Anki 的调度数据,也不删除 Anki 里的笔记。

import type { VocabEntry } from "../vocab/book";
import { locateUri } from "../canvas";

/** 我们在 Anki 里用的笔记类型名(首次同步时自动创建):正面单词,背面释义 / 原句 / 来源。 */
export const ANKI_MODEL = "ReadLens";
/** 存幂等 key 的字段名:同步时按它找回已经存在的笔记,避免重复添加。 */
export const ANKI_ID_FIELD = "ReadLensID";

export interface AnkiNote {
	/** 幂等 key(写进 ReadLensID 字段) */
	key: string;
	fields: Record<string, string>;
	tags: string[];
	/** 内容哈希:和上次同步时记下的一样就不需要更新 */
	hash: string;
}

/** FNV-1a(32 位),只用来做内容指纹与 key,不是安全哈希。 */
function fnv1a(s: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h.toString(16).padStart(8, "0");
}

/**
 * 词的稳定 key。只和词形有关(与 Canvas 节点 id 无关),所以整理 Canvas、重建节点后仍然有效;
 * 纯字母数字,Anki 搜索不会把它拆开。
 */
export function ankiKey(word: string): string {
	return "rl" + fnv1a(word.trim().toLowerCase());
}

function escapeHtml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 在句子里把目标词(及其常见变形)加粗。 */
export function highlightHtml(sentence: string, word: string): string {
	const w = word.trim();
	if (!w) return escapeHtml(sentence);
	const re = new RegExp(`\\b(${escapeRegExp(w)}(?:s|es|ed|ing|d)?)\\b`, "gi");
	let out = "";
	let last = 0;
	let m: RegExpExecArray | null;
	while ((m = re.exec(sentence)) !== null) {
		out += escapeHtml(sentence.slice(last, m.index)) + `<b>${escapeHtml(m[1])}</b>`;
		last = m.index + m[0].length;
	}
	return out + escapeHtml(sentence.slice(last));
}

/** Anki 标签不能含空白(空白是标签分隔符)。 */
export function ankiTag(tag: string): string {
	return tag.trim().replace(/\s+/g, "_");
}

// 旧卡片把考试标签写进了词性位置(cet4 cet6 ky…),这里剔掉,不当词性显示。
const LEGACY_EXAM = /^(zk|gk|cet4|cet6|ky|toefl|ielts|gre)$/i;

function cleanPos(pos: string | undefined): string {
	return (pos ?? "")
		.split(/\s+/)
		.filter((t) => t && !LEGACY_EXAM.test(t.replace(/\.$/, "")))
		.join(" ")
		.replace(/\.$/, "");
}

/** 把一个生词条目变成 Anki 笔记(字段是 HTML,Anki 不渲染 Markdown)。 */
export function noteFor(e: VocabEntry, vault: string): AnkiNote {
	const key = ankiKey(e.word);

	let front = `<div class="rl-word">${escapeHtml(e.word)}</div>`;
	if (e.phonetic) front += `<div class="rl-ipa">/${escapeHtml(e.phonetic)}/</div>`;

	const back: string[] = [];
	const pos = cleanPos(e.pos);
	const meaning = `${pos ? `<i>${escapeHtml(pos)}.</i> ` : ""}${escapeHtml(e.meaning ?? "")}`.trim();
	if (meaning) back.push(`<div class="rl-meaning">${meaning}</div>`);
	if (e.sentence) {
		back.push(`<blockquote class="rl-sentence">${highlightHtml(e.sentence, e.word)}</blockquote>`);
	}
	const src = e.source?.trim();
	if (src) {
		const label = `来源:${escapeHtml(src)}`;
		if (e.sourcePath) {
			// 有原句就链到精读视图并定位到那一句,没有就打开笔记本身
			const href = e.sentence
				? locateUri(e.sourcePath, e.sentence, vault)
				: `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(e.sourcePath)}`;
			back.push(`<div class="rl-source"><a href="${escapeHtml(href)}">${label}</a></div>`);
		} else {
			back.push(`<div class="rl-source">${label}</div>`);
		}
	}

	const fields: Record<string, string> = { Front: front, Back: back.join(""), [ANKI_ID_FIELD]: key };
	const tags = Array.from(new Set(["readlens", ...(e.meta.tags ?? []).map(ankiTag).filter(Boolean)]));
	return { key, fields, tags, hash: fnv1a(JSON.stringify({ fields, tags })) };
}

export interface SyncOp {
	kind: "add" | "update";
	entry: VocabEntry;
	note: AnkiNote;
	/** update 时要改的 Anki 笔记 id */
	id?: string;
}

export interface SyncPlan {
	ops: SyncOp[];
	/** 内容和上次同步时一样、不需要动的数量 */
	unchanged: number;
}

/**
 * 生成同步计划。
 * @param resolve 返回这个词在 Anki 里已有的笔记:null = 没有(要新增);
 *   { id, hash } 里的 hash 是上次同步时记下的内容哈希,和现在的内容一样就跳过,
 *   不一样(或没有,比如按 key 找回来的)就更新一次。
 */
export function planSync(
	entries: VocabEntry[],
	vault: string,
	resolve: (e: VocabEntry) => { id: string; hash?: string } | null
): SyncPlan {
	const ops: SyncOp[] = [];
	let unchanged = 0;
	for (const e of entries) {
		const note = noteFor(e, vault);
		const hit = resolve(e);
		if (!hit) ops.push({ kind: "add", entry: e, note });
		else if (hit.hash === note.hash) unchanged++;
		else ops.push({ kind: "update", entry: e, note, id: hit.id });
	}
	return { ops, unchanged };
}
