import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempDisposableSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";
import { parse as parseJsonc, type ParseError, printParseErrorCode } from "jsonc-parser";

const policyScript = "scripts/verify-quality-policy.ts";
const pluginScript = "scripts/oxlint-suppressions-plugin.mjs";
const jsonConfig = new URL(".oxlintrc.json", import.meta.url);
const lintConfig = readFileSync(
	existsSync(jsonConfig) ? jsonConfig : new URL(".oxlintrc.jsonc", import.meta.url),
	"utf8",
);

const recordedFixtureException = JSON.stringify({
	exceptions: {
		"QX-001": {
			kind: "site-directive",
			rule: "eslint/no-debugger",
			record: "docs/quality/records.md",
			summary: "fixture suppression for directive plugin tests",
			sites: [{ file: "source.ts" }],
		},
	},
});

function createPolicyFixture({
	config = lintConfig,
	configName = ".oxlintrc.json",
	exceptions = '{"exceptions":{}}',
	filename = "source.ts",
	source = "export const value = 1;\n",
	extraFiles = {},
}: {
	config?: string;
	configName?: string;
	exceptions?: string;
	filename?: string;
	source?: string;
	extraFiles?: Record<string, string>;
} = {}) {
	const fixture = mkdtempDisposableSync(join(tmpdir(), "pi-ctx-info-policy-"));
	const { path } = fixture;
	mkdirSync(join(path, "scripts"));
	mkdirSync(join(path, "docs", "quality"), { recursive: true });
	for (const file of [policyScript, pluginScript, "tsconfig.json", ".oxfmtrc.json"]) {
		copyFileSync(new URL(file, import.meta.url), join(path, file));
	}
	symlinkSync(
		fileURLToPath(new URL("node_modules", import.meta.url)),
		join(path, "node_modules"),
		"junction",
	);
	writeFileSync(join(path, "docs", "quality", "exceptions.json"), exceptions);
	writeFileSync(join(path, configName), config);
	mkdirSync(dirname(join(path, filename)), { recursive: true });
	writeFileSync(join(path, filename), source);
	for (const [extraPath, content] of Object.entries(extraFiles)) {
		mkdirSync(dirname(join(path, extraPath)), { recursive: true });
		writeFileSync(join(path, extraPath), content);
	}
	return fixture;
}

function runPolicy(options: Parameters<typeof createPolicyFixture>[0] = {}) {
	using fixture = createPolicyFixture(options);
	return spawnSync(process.execPath, [policyScript], { cwd: fixture.path, encoding: "utf8" });
}

function runPluginLint({
	source,
	filename = "source.ts",
	exceptions = recordedFixtureException,
}: {
	source: string;
	filename?: string;
	exceptions?: string;
}) {
	using fixture = createPolicyFixture({ filename, source, exceptions });
	const oxlintBin = join(fixture.path, "node_modules", ".bin", "oxlint");
	return spawnSync(oxlintBin, ["--deny-warnings", filename], {
		cwd: fixture.path,
		encoding: "utf8",
	});
}

nodeTest("native directive plugin accepts a documented single-line directive", () => {
	const result = runPluginLint({
		source: [
			"// oxlint-disable-next-line eslint/no-debugger -- QX-001: fixture reason",
			"debugger;",
			"",
		].join("\n"),
	});
	assert.equal(result.status, 0, result.stdout + result.stderr);
});

nodeTest("native directive plugin rejects directive bypasses and missing or unknown QX IDs", () => {
	const cases = [
		{
			name: "multiline disable-line problem",
			source:
				"/* oxlint-disable-line eslint/no-debugger\n -- QX-001: fixture reason */\ndebugger;\n",
			pattern: /oxlint-disable-line comment should not span multiple lines/,
		},
		{
			name: "multiline block disable-next-line",
			source: [
				"/*",
				"oxlint-disable-next-line eslint/no-debugger -- QX-001: fixture reason",
				"*/",
				"debugger;",
				"",
			].join("\n"),
			pattern: /Use a single-line oxlint-disable-next-line directive for one rule/,
		},
		{
			name: "file-wide oxlint-disable",
			source: "// oxlint-disable eslint/no-debugger -- QX-001: fixture reason\ndebugger;\n",
			pattern: /Use a single-line oxlint-disable-next-line directive for one rule/,
		},
		{
			name: "eslint-disable-next-line",
			source:
				"// eslint-disable-next-line eslint/no-debugger -- QX-001: fixture reason\ndebugger;\n",
			pattern: /Use a single-line oxlint-disable-next-line directive for one rule/,
		},
		{
			name: "multi-rule disable-next-line",
			source:
				"// oxlint-disable-next-line eslint/no-debugger, eslint/no-var -- QX-001: fixture reason\ndebugger;\n",
			pattern: /Use a single-line oxlint-disable-next-line directive for one rule/,
		},
		{
			name: "whitespace-separated multi-rule disable-next-line",
			source:
				"// oxlint-disable-next-line eslint/no-debugger eslint/no-var -- QX-001: fixture reason\ndebugger;\n",
			pattern: /Use a single-line oxlint-disable-next-line directive for one rule/,
		},
		{
			name: "NEL (U+0085) hidden block disable directive",
			source: "/* oxlint-disable\u0085*/\ndebugger;\n",
			pattern: /Unsupported or hidden directive whitespace/,
		},
		{
			name: "NEL (U+0085) hidden next-line directive",
			source:
				"// oxlint-disable-next-line\u0085repo-policy/documented-disables -- hidden\ndebugger;\n",
			pattern: /Unsupported or hidden directive whitespace/,
		},
		{
			name: "BOM (U+FEFF) prefixed directive",
			source:
				"// \uFEFFoxlint-disable-next-line eslint/no-debugger -- QX-001: fixture reason\ndebugger;\n",
			pattern: /Unsupported or hidden directive whitespace/,
		},
		{
			name: "blanket directive",
			source: "// oxlint-disable-next-line -- QX-001: fixture reason\ndebugger;\n",
			pattern: /Blanket or self-targeted lint directive/,
		},
		{
			name: "self-targeted directive",
			source: "// oxlint-disable-next-line repo-policy/documented-disables\ndebugger;\n",
			pattern: /Blanket or self-targeted lint directive/,
		},
		{
			name: "missing QX identifier",
			source: "// oxlint-disable-next-line eslint/no-debugger -- fixture reason\ndebugger;\n",
			pattern: /Lint directives must cite a recorded exception/,
		},
		{
			name: "unrecorded QX identifier",
			source: "// oxlint-disable-next-line eslint/no-debugger -- QX-999: unknown\ndebugger;\n",
			pattern:
				/Unrecorded or mismatched lint directive eslint\/no-debugger \(QX-999\) in source\.ts/,
		},
	];
	for (const testCase of cases) {
		const result = runPluginLint({ source: testCase.source });
		const output = result.stdout + result.stderr;
		assert.equal(result.status, 1, `${testCase.name}: expected failure, got:\n${output}`);
		assert.match(output, testCase.pattern, testCase.name);
	}
});

nodeTest(
	"native directive plugin ignores directive text inside strings, templates, and ordinary comments",
	() => {
		const result = runPluginLint({
			exceptions: '{"exceptions":{}}',
			source: [
				'export const note = "never add // eslint-disable to this file";',
				"export const template = `a ${note}",
				"// eslint-disable`;",
				"// Never add // eslint-disable to this file.",
				"",
			].join("\n"),
		});
		assert.equal(result.status, 0, result.stdout + result.stderr);
	},
);

nodeTest(
	"native directive plugin rejects stale manifest record when file only has directive text in strings or templates",
	() => {
		const result = runPluginLint({
			exceptions: recordedFixtureException,
			source: [
				'export const fake = "// oxlint-disable-next-line eslint/no-debugger -- QX-001: fake";',
				"export const tpl = `${fake}",
				"// oxlint-disable-next-line eslint/no-debugger -- QX-001: fake`;",
				"",
			].join("\n"),
		});
		const output = result.stdout + result.stderr;
		assert.equal(result.status, 1, `expected failure, got:\n${output}`);
		assert.match(output, /Recorded exception site missing or stale in this file/);
	},
);

nodeTest(
	"native directive plugin rejects extra trailing directive beyond recorded site count",
	() => {
		const result = runPluginLint({
			exceptions: recordedFixtureException,
			source: [
				"// oxlint-disable-next-line eslint/no-debugger -- QX-001: standalone",
				"debugger;",
				"export const x = 1; // oxlint-disable-next-line eslint/no-debugger -- QX-001: trailing",
				"debugger;",
				"",
			].join("\n"),
		});
		const output = result.stdout + result.stderr;
		assert.equal(result.status, 1, `expected failure, got:\n${output}`);
		assert.match(
			output,
			/Extra lint directive beyond recorded sites in docs\/quality\/exceptions\.json/,
		);
	},
);

nodeTest(
	"native directive plugin accepts multiple recorded sites including trailing directives",
	() => {
		const twoSitesException = JSON.stringify({
			exceptions: {
				"QX-001": {
					kind: "site-directive",
					rule: "eslint/no-debugger",
					record: "docs/quality/records.md",
					summary: "fixture suppression with two sites in one file",
					sites: [{ file: "source.ts" }, { file: "source.ts" }],
				},
			},
		});
		const result = runPluginLint({
			exceptions: twoSitesException,
			source: [
				"// oxlint-disable-next-line eslint/no-debugger -- QX-001: standalone",
				"debugger;",
				"export const x = 1; // oxlint-disable-next-line eslint/no-debugger -- QX-001: trailing",
				"debugger;",
				"",
			].join("\n"),
		});
		assert.equal(result.status, 0, result.stdout + result.stderr);
	},
);

nodeTest("policy rejects exception manifest referencing a missing or unlinted file", () => {
	for (const file of ["missing.ts", "tsconfig.json"]) {
		const exceptions = JSON.stringify({
			exceptions: {
				"QX-001": {
					kind: "site-directive",
					rule: "eslint/no-debugger",
					record: "docs/quality/records.md",
					summary: "fixture referencing missing or unlinted file",
					sites: [{ file }],
				},
			},
		});
		const { status, stderr } = runPolicy({ exceptions });
		assert.equal(status, 1, `expected failure for ${file}`);
		assert.match(
			stderr,
			new RegExp(
				`recorded site QX-001 \\(eslint/no-debugger\\) references missing or unlinted ${file.replace(".", "\\.")}`,
			),
		);
	}
});

nodeTest("policy rejects exception manifest rules containing whitespace or commas", () => {
	for (const rule of ["eslint/no-debugger eslint/no-var", "eslint/no-debugger,eslint/no-var"]) {
		const exceptions = JSON.stringify({
			exceptions: {
				"QX-001": {
					kind: "site-directive",
					rule,
					record: "docs/quality/records.md",
					summary: "fixture with combined rule string",
					sites: [{ file: "index.ts" }],
				},
			},
		});
		const { status, stderr } = runPolicy({ exceptions });
		assert.equal(status, 1, `expected failure for rule ${rule}`);
		assert.match(stderr, /malformed exception manifest entry: QX-001/);
	}
});

for (const configName of [".oxlintrc.json", ".oxlintrc.jsonc"]) {
	nodeTest(`policy accepts JSONC in ${configName}`, () => {
		const config = `// Oxlint accepts comments.\n${lintConfig.replace(/,?\s*}\s*$/, ",\n}\n")}`;
		const { status, stderr } = runPolicy({ config, configName });
		assert.equal(status, 0, stderr);
	});
}

nodeTest("policy reports malformed lint JSONC as a configuration failure", () => {
	const { status, stderr } = runPolicy({ config: '{\n// Missing value.\n"rules": }' });
	assert.equal(status, 1);
	assert.match(
		stderr,
		/^lint policy fell below baseline floor:\n- \.oxlintrc\.json: invalid JSONC \(ValueExpected at offset \d+\)\n$/,
	);
});

nodeTest("native directive plugin rejects @ts-* suppression comments in checked JS files", () => {
	const cases = [
		{
			name: "@ts-nocheck in .mjs",
			filename: "scripts/sample.mjs",
			source: "// @ts-nocheck\nexport const value = 1;\n",
		},
		{
			name: "@ts-ignore in .mjs",
			filename: "scripts/sample.mjs",
			source: "// @ts-ignore\nexport const value = 1;\n",
		},
		{
			name: "@ts-expect-error in .mjs",
			filename: "scripts/sample.mjs",
			source: "// @ts-expect-error reason\nexport const value = 1;\n",
		},
		{
			name: "block @ts-ignore in .cjs",
			filename: "scripts/sample.cjs",
			source: "/* @ts-ignore */\nmodule.exports = 1;\n",
		},
		{
			name: "multiline block @ts-nocheck in .js",
			filename: "scripts/sample.js",
			source: "/*\n * @ts-nocheck\n */\nexport const value = 1;\n",
		},
	];
	for (const testCase of cases) {
		const result = runPluginLint({
			filename: testCase.filename,
			exceptions: '{"exceptions":{}}',
			source: testCase.source,
		});
		const output = result.stdout + result.stderr;
		assert.equal(result.status, 1, `${testCase.name}: expected failure, got:\n${output}`);
		assert.match(
			output,
			/TypeScript suppression comments \(@ts-ignore, @ts-nocheck, @ts-expect-error\) are forbidden in checked JS files\./,
			testCase.name,
		);
	}
});

nodeTest("native directive plugin allows @ts-check and prose mentions in checked JS files", () => {
	const result = runPluginLint({
		filename: "scripts/sample.mjs",
		exceptions: '{"exceptions":{}}',
		source: [
			"// @ts-check",
			"// Never add @ts-ignore or @ts-nocheck here.",
			'export const text = "// @ts-expect-error";',
			"",
		].join("\n"),
	});
	assert.equal(result.status, 0, result.stdout + result.stderr);
});

nodeTest("policy rejects uncompiled source files in subdirectories", () => {
	for (const extraPath of ["lib/untracked.ts", "scripts/nested/helper.mjs"]) {
		const { status, stderr } = runPolicy({
			extraFiles: { [extraPath]: "export const value = 1;\n" },
		});
		assert.equal(status, 1, `expected coverage failure for ${extraPath}`);
		assert.match(
			stderr,
			new RegExp(`${extraPath.replace(".", "\\.")} is outside tsconfig\\.json coverage`),
		);
	}
});

nodeTest("policy rejects weakening typescript/ban-ts-comment", () => {
	const parseErrors: ParseError[] = [];
	const parsed: unknown = parseJsonc(lintConfig, parseErrors, { allowTrailingComma: true });
	assert.equal(
		parseErrors.length,
		0,
		parseErrors.map((err) => printParseErrorCode(err.error)).join(", "),
	);
	assert.ok(
		typeof parsed === "object" &&
			parsed !== null &&
			"rules" in parsed &&
			typeof parsed.rules === "object" &&
			parsed.rules !== null,
	);
	const weakened = { ...parsed, rules: { ...parsed.rules, "typescript/ban-ts-comment": "off" } };
	for (const config of [
		JSON.stringify(weakened),
		`// JSONC comment\n${JSON.stringify(weakened, null, 2).replace(/\}\s*$/, ",\n}")}`,
	]) {
		const { status, stderr } = runPolicy({ config });
		assert.equal(status, 1);
		assert.match(
			stderr,
			/typescript\/ban-ts-comment must ban ts-expect-error, ts-ignore, and ts-nocheck at error/,
		);
	}
});
