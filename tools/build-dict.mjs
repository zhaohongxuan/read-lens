// 构建离线词典:ECDICT csv -> 按首字母分片的紧凑 JSON。
//
// 目标:插件按需加载分片(如 a.json / b.json),避免一次读 66MB。
// 只保留查词/浮卡需要的字段: word, phonetic, translation(中文释义), pos。
//
// 产出:
//   dict/<首字母>.json   形如 { "word": ["phonetic","translation","pos"], ... }
//   dict/_lemma.json     { "变体": "原形" }  (来自 lemma.en.txt,便于查变体)
//   dict/_meta.json      { count, shards: [...] }
//
// 用法: node tools/build-dict.mjs

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const SRC = path.join(root, "vendor", "ecdict.csv");
const LEMMA_SRC = path.join(root, "vendor", "lemma.en.txt");
const OUT = path.join(root, "dict");

if (!fs.existsSync(SRC)) {
	console.error(`✗ 找不到 ${SRC},请先下载 ECDICT(见 README)。`);
	process.exit(1);
}
fs.mkdirSync(OUT, { recursive: true });

/** 极简 CSV 行解析:支持双引号包裹与 "" 转义。 */
function parseCsvLine(line) {
	const out = [];
	let cur = "";
	let inQ = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (inQ) {
			if (ch === '"') {
				if (line[i + 1] === '"') { cur += '"'; i++; }
				else inQ = false;
			} else cur += ch;
		} else {
			if (ch === '"') inQ = true;
			else if (ch === ",") { out.push(cur); cur = ""; }
			else cur += ch;
		}
	}
	out.push(cur);
	return out;
}

/** 首字母分片 key:字母按 a-z,其他归 _other。 */
function shardKey(word) {
	const c = word[0]?.toLowerCase();
	return /[a-z]/.test(c) ? c : "_other";
}

async function main() {
	const shards = new Map(); // key -> {}
	let total = 0;

	const rl = readline.createInterface({
		input: fs.createReadStream(SRC, "utf8"),
		crlfDelay: Infinity,
	});

	let header = true;
	for await (const line of rl) {
		if (header) { header = false; continue; }
		if (!line) continue;
		const cols = parseCsvLine(line);
		// word,phonetic,definition,translation,pos,...
		const word = (cols[0] || "").trim();
		if (!word) continue;
		const phonetic = (cols[1] || "").trim();
		const translation = (cols[3] || "").trim();
		const pos = (cols[4] || "").trim();
		const collins = (cols[5] || "").trim();
		const tag = (cols[7] || "").trim();
		const bnc = (cols[8] || "").trim();
		const frq = (cols[9] || "").trim();
		if (!translation) continue; // 没中文释义的跳过(本插件以中文释义为主)

		const key = shardKey(word);
		if (!shards.has(key)) shards.set(key, {});
		const shard = shards.get(key);
		const lower = word.toLowerCase();
		// 同一个词只留第一条(常见词条在前)
		if (!shard[lower]) {
			// 释义压成一行:真换行和字面 \n 都替换成分号,保留前 220 字
			const flat = translation
				.replace(/\\n/g, "；")
				.replace(/\r?\n/g, "；")
				.replace(/\s+/g, " ")
				.replace(/；+/g, "；")
				.slice(0, 220);
			// [phonetic, translation, pos, tag, collins, freq]，freq=bnc 优先否则 frq
			shard[lower] = [phonetic, flat, pos, tag, collins, bnc || frq || ""];
			total++;
		}
	}

	const keys = [...shards.keys()].sort();
	for (const k of keys) {
		fs.writeFileSync(path.join(OUT, `${k}.json`), JSON.stringify(shards.get(k)));
	}
	console.log(`✓ ECDICT: ${total} 词条 -> ${keys.length} 个分片`);

	// lemma 索引
	if (fs.existsSync(LEMMA_SRC)) {
		const lemma = {};
		const rl2 = readline.createInterface({
			input: fs.createReadStream(LEMMA_SRC, "utf8"),
			crlfDelay: Infinity,
		});
		for await (const line of rl2) {
			const s = line.trim();
			if (!s || s.startsWith(";")) continue;
			// 格式: be/4109826 -> is,was,are,were  (原形/BNC 词次 -> 变形词)
			const arrow = s.indexOf("->");
			if (arrow < 0) continue;
			// 去掉 `/词次` 后缀:留着的话运行时查不到原形(dict.ts 也有兜底,这里是治本)
			const base = s.slice(0, arrow).trim().toLowerCase().split("/")[0].trim();
			if (!base) continue;
			const forms = s.slice(arrow + 2).split(",");
			for (const f of forms) {
				const form = f.trim().toLowerCase();
				if (form && !lemma[form]) lemma[form] = base;
			}
		}
		fs.writeFileSync(path.join(OUT, "_lemma.json"), JSON.stringify(lemma));
		console.log(`✓ Lemma: ${Object.keys(lemma).length} 个变体 -> 原形`);
	}

	fs.writeFileSync(
		path.join(OUT, "_meta.json"),
		JSON.stringify({ count: total, shards: keys })
	);
	console.log("✓ 完成,写入 dict/");
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
