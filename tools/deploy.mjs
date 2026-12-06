// 部署脚本:构建后把插件拷进 vault 的 .obsidian/plugins/read-lens/,
// 并自动把 read-lens 登记进 community-plugins.json(启用插件)。
//
// 用法:
//   node tools/deploy.mjs
//   node tools/deploy.mjs --vault "/path/to/vault"
//   或设环境变量 READ_LENS_VAULT="/path/to/vault"
//
// vault 解析优先级:命令行 --vault > 环境变量 READ_LENS_VAULT > 下面 DEFAULT_VAULT。

import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

// 默认 vault(本机主库)。换机器时用 --vault 或 READ_LENS_VAULT 覆盖即可。
const DEFAULT_VAULT = path.join(
	os.homedir(),
	"Library/Mobile Documents/iCloud~md~obsidian/Documents/xuan"
);

const PLUGIN_ID = "read-lens";
const FILES = ["main.js", "manifest.json", "styles.css"];

function parseVaultArg() {
	const idx = process.argv.indexOf("--vault");
	if (idx >= 0) return process.argv[idx + 1];
	return process.env.READ_LENS_VAULT || DEFAULT_VAULT;
}

function main() {
	const vault = parseVaultArg();
	if (!vault) {
		console.error("✗ 未找到 vault 路径,请用 --vault 指定。");
		process.exit(1);
	}
	if (!fs.existsSync(path.join(vault, ".obsidian"))) {
		console.error(`✗ 这不像一个 Obsidian vault(缺 .obsidian): ${vault}`);
		process.exit(1);
	}

	// 1) 构建
	console.log("→ 构建中 (npm run build)…");
	execSync("npm run build", { cwd: root, stdio: "inherit" });

	// 2) 拷贝产物
	const dest = path.join(vault, ".obsidian", "plugins", PLUGIN_ID);
	fs.mkdirSync(dest, { recursive: true });
	for (const f of FILES) {
		const src = path.join(root, f);
		if (!fs.existsSync(src)) {
			console.error(`✗ 缺少构建产物 ${f},构建可能失败。`);
			process.exit(1);
		}
		fs.copyFileSync(src, path.join(dest, f));
	}

	// 2.5) 拷贝离线词典 dict/(体积大,按需;缺失时提示运行 build:dict)
	const dictSrc = path.join(root, "dict");
	const dictDest = path.join(dest, "dict");
	if (fs.existsSync(dictSrc)) {
		if (fs.existsSync(dictDest)) fs.rmSync(dictDest, { recursive: true, force: true });
		fs.cpSync(dictSrc, dictDest, { recursive: true });
		console.log(`✓ 已同步离线词典 dict/ (${fs.readdirSync(dictSrc).length} 个文件)`);
	} else {
		console.warn("⚠ 未找到 dict/,请先运行 npm run build:dict(重点词汇将无音标/释义)");
	}
	console.log(`✓ 已拷贝到 ${dest}`);

	// 3) 登记到 community-plugins.json(未启用则追加)
	const cpPath = path.join(vault, ".obsidian", "community-plugins.json");
	let list = [];
	if (fs.existsSync(cpPath)) {
		try {
			list = JSON.parse(fs.readFileSync(cpPath, "utf8"));
			if (!Array.isArray(list)) list = [];
		} catch {
			console.warn("  community-plugins.json 解析失败,将重建");
			list = [];
		}
	}
	if (!list.includes(PLUGIN_ID)) {
		list.push(PLUGIN_ID);
		fs.writeFileSync(cpPath, JSON.stringify(list, null, 2) + "\n");
		console.log(`✓ 已在 community-plugins.json 启用 ${PLUGIN_ID}`);
	} else {
		console.log(`• ${PLUGIN_ID} 已在 community-plugins.json 中`);
	}

	console.log(`\n完成。在 Obsidian 里:设置 → 第三方插件 → 已安装插件 → 启用 ReadLens。`);
	console.log(`(若 Obsidian 已开,重新加载:命令面板 → Reload app without saving)`);
}

main();
