// AnkiConnect 客户端:用 Obsidian 的 requestUrl 发请求(走主进程,不受 CORS 限制)。
// 只做「发请求 + 解析」,不含业务判断;业务逻辑在 sync.ts 与 main.ts。

import { requestUrl } from "obsidian";
import { AnkiError, buildRequest, parseResponse } from "./protocol";
import { ANKI_ID_FIELD, ANKI_MODEL, type AnkiNote } from "./sync";

export type AnkiTransport = (url: string, body: string) => Promise<string>;

/** 用 Obsidian 的 requestUrl 发请求,返回响应文本。 */
export const requestUrlTransport: AnkiTransport = async (url, body) => {
	const res = await requestUrl({
		url,
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body,
	});
	return res.text;
};

const MODEL_CSS = `.rl-word{font-size:1.7em;font-weight:700}
.rl-ipa{color:#888;margin-top:.2em}
.rl-meaning{margin:.4em 0}
.rl-sentence{border-left:3px solid #ccc;margin:.6em 0;padding-left:.7em}
.rl-source{font-size:.85em;color:#888;margin-top:.4em}`;

const CARD_TEMPLATES = [
	{ Name: "ReadLens", Front: "{{Front}}", Back: '{{FrontSide}}<hr id="answer">{{Back}}' },
];

function errorText(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const t = window.setTimeout(() => reject(new AnkiError(`${what}超时`)), ms);
		p.then(
			(v) => {
				window.clearTimeout(t);
				resolve(v);
			},
			(e: unknown) => {
				window.clearTimeout(t);
				// lint 要求 reject 的理由是 Error:原样是 Error 就直接传,否则包一层
				const err: Error = e instanceof Error ? e : new Error(String(e));
				reject(err);
			}
		);
	});
}

export class AnkiClient {
	constructor(
		private url: string,
		private apiKey: string,
		private transport: AnkiTransport = requestUrlTransport,
		private timeoutMs = 30000
	) {}

	/** 调一个 AnkiConnect 动作;连接不上或返回 error 时抛 AnkiError。 */
	async invoke<T>(action: string, params: Record<string, unknown> = {}): Promise<T> {
		const body = JSON.stringify(buildRequest(action, params, this.apiKey));
		let raw: string;
		try {
			raw = await withTimeout(this.transport(this.url, body), this.timeoutMs, `AnkiConnect ${action} `);
		} catch (e) {
			if (e instanceof AnkiError) throw e;
			throw new AnkiError(
				`连接不上 Anki(${errorText(e)})。请确认 Anki 正在运行,并已安装 AnkiConnect 插件`
			);
		}
		return parseResponse<T>(raw, action);
	}

	/** AnkiConnect 的协议版本(正常是 6)。 */
	version(): Promise<number> {
		return this.invoke<number>("version");
	}

	/** 牌组不存在就创建。 */
	async ensureDeck(name: string): Promise<void> {
		const decks = await this.invoke<string[]>("deckNames");
		if (!decks.includes(name)) await this.invoke<number>("createDeck", { deck: name });
	}

	/** 笔记类型不存在就创建;已存在但缺 ReadLensID 字段就补上。 */
	async ensureModel(): Promise<void> {
		const models = await this.invoke<string[]>("modelNames");
		if (models.includes(ANKI_MODEL)) {
			const fields = await this.invoke<string[]>("modelFieldNames", { modelName: ANKI_MODEL });
			if (!fields.includes(ANKI_ID_FIELD)) {
				await this.invoke("modelFieldAdd", { modelName: ANKI_MODEL, fieldName: ANKI_ID_FIELD });
			}
			return;
		}
		await this.invoke("createModel", {
			modelName: ANKI_MODEL,
			inOrderFields: ["Front", "Back", ANKI_ID_FIELD],
			css: MODEL_CSS,
			cardTemplates: CARD_TEMPLATES,
		});
	}

	/** 这些笔记 id 里哪些在 Anki 中仍然存在(被删掉的不会返回)。 */
	async existingIds(ids: string[]): Promise<Set<string>> {
		const clean = ids.filter((id) => /^\d+$/.test(id));
		if (clean.length === 0) return new Set();
		const infos = await this.invoke<Record<string, unknown>[]>("notesInfo", { notes: clean.map(Number) });
		const out = new Set<string>();
		for (const info of infos ?? []) {
			const id = info?.noteId;
			if (typeof id === "number") out.add(String(id));
		}
		return out;
	}

	/** 按幂等 key 找已有的笔记,返回笔记 id(没有则 null)。 */
	async findByKey(key: string): Promise<string | null> {
		const ids = await this.invoke<number[]>("findNotes", { query: `${ANKI_ID_FIELD}:${key}` });
		const id = ids?.[0];
		return typeof id === "number" ? String(id) : null;
	}

	/** 新增笔记,返回 Anki 笔记 id。Anki 认为重复时抛 AnkiError(消息里带 duplicate)。 */
	async addNote(note: AnkiNote, deck: string): Promise<string> {
		const id = await this.invoke<number>("addNote", {
			note: {
				deckName: deck,
				modelName: ANKI_MODEL,
				fields: note.fields,
				tags: note.tags,
				options: { allowDuplicate: false },
			},
		});
		if (typeof id !== "number") throw new AnkiError("Anki 没有返回笔记 id");
		return String(id);
	}

	/** 更新已有笔记的字段,并补上标签(不删用户在 Anki 里自己加的标签)。 */
	async updateNote(id: string, note: AnkiNote): Promise<void> {
		const n = Number(id);
		await this.invoke("updateNoteFields", { note: { id: n, fields: note.fields } });
		if (note.tags.length > 0) await this.invoke("addTags", { notes: [n], tags: note.tags.join(" ") });
	}
}
