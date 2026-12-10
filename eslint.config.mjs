// ESLint flat config —— 对齐 Obsidian 社区插件审核的扫描规则。
//
// `obsidianmd.configs.recommended` 本身就打包了 typescript-eslint 的类型检查规则、
// @microsoft/eslint-plugin-sdl、no-unsanitized、import 与 depend。
// 这里只关掉「社区扫描器自己也会关掉」的规则,其余保持原严重级别,
// 这样本地 `npm run lint` 的结果就尽量贴近提交后的审核反馈。
//
// 参考:https://github.com/gapmiss/obsidian-plugin-skill — reference/community-scanner.md
import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";
import tseslint from "typescript-eslint";

export default defineConfig([
	globalIgnores([
		"node_modules",
		"main.js",
		"dict",
		"vendor",
		"test",
		"tools",
		"docs",
		".v",
		"*.log",
		// 本机 agent 工作区(里面是独立的 git worktree,自带一套 eslint / tsconfig 配置)
		".agents",
	]),
	...obsidianmd.configs.recommended,
	{
		languageOptions: {
			parserOptions: {
				projectService: {
					allowDefaultProject: ["eslint.config.mjs", "esbuild.config.mjs"],
				},
			},
		},
		rules: {
			// 社区扫描器自己关掉的规则(与 weread 一致)
			"@typescript-eslint/no-unsafe-member-access": "off",
			"@typescript-eslint/no-unsafe-assignment": "off",
			"@typescript-eslint/no-unsafe-argument": "off",
			"@typescript-eslint/no-unsafe-call": "off",
			"@typescript-eslint/no-unsafe-return": "off",
			"@typescript-eslint/restrict-template-expressions": "off",
			"@typescript-eslint/no-base-to-string": "off",
			// 命令 id 规则:本项目命令 id 不含插件 id,保持开启以便自查
		},
	},
	{
		files: ["**/*.ts"],
		languageOptions: {
			parser: tseslint.parser,
			parserOptions: {
				projectService: {
					allowDefaultProject: ["eslint.config.mjs", "esbuild.config.mjs"],
				},
			},
		},
		plugins: { "@typescript-eslint": tseslint.plugin },
		rules: {
			"@typescript-eslint/restrict-plus-operands": "error",
			"@typescript-eslint/no-unnecessary-type-assertion": "error",
			"@typescript-eslint/only-throw-error": "error",
			"@typescript-eslint/no-require-imports": "error",
			"@typescript-eslint/no-misused-promises": "off",
			"obsidianmd/no-unsupported-api": "error",
			"obsidianmd/prefer-create-el": "error",
			"obsidianmd/no-static-styles-assignment": "error",
			"obsidianmd/prefer-file-manager-trash-file": "error",
			"obsidianmd/no-misused-promises": "error",
			// 社区扫描器额外启用的几条(本地也开,避免提交后被打回)
			"obsidianmd/settings-tab/no-problematic-settings-headings": "error",
			"no-alert": "error",
		},
	},
]);
