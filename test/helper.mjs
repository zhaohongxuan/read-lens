// 测试辅助:用 esbuild 把某个 src/*.ts 打成临时 ESM,再动态 import。
// 与 Journal-partner 项目的测试模式一致。
import { build } from "esbuild";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import path from "node:path";

export async function loadModule(relTsFile) {
	const outfile = path.join(
		tmpdir(),
		`readlens-test-${path.basename(relTsFile)}-${process.pid}-${Date.now()}.mjs`
	);
	await build({
		entryPoints: [new URL(`../src/${relTsFile}`, import.meta.url).pathname],
		bundle: true,
		platform: "node",
		format: "esm",
		outfile,
		logLevel: "silent",
	});
	return import(pathToFileURL(outfile).href);
}
