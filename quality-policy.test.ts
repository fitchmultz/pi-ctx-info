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
import { join } from "node:path";
import { test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";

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
	source = "export const value = 1;\n",
}: {
	config?: string;
	configName?: string;
	exceptions?: string;
	source?: string;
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
	writeFileSync(join(path, "source.ts"), source);
	return fixture;
}

function runPolicy(options: Parameters<typeof createPolicyFixture>[0] = {}) {
	using fixture = createPolicyFixture(options);
	return spawnSync(process.execPath, [policyScript], { cwd: fixture.path, encoding: "utf8" });
}

function runPluginLint({
	source,
	exceptions = recordedFixtureException,
}: {
	source: string;
	exceptions?: string;
}) {
	using fixture = createPolicyFixture({ source, exceptions });
	const oxlintBin = join(fixture.path, "node_modules", ".bin", "oxlint");
	return spawnSync(oxlintBin, ["--deny-warnings", "source.ts"], {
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

nodeTest("policy rejects stale exception records missing from maintained source", () => {
	const { status, stderr } = runPolicy({
		exceptions: recordedFixtureException,
		source: "export const value = 1;\n",
	});
	assert.equal(status, 1);
	assert.match(stderr, /recorded site QX-001 \(eslint\/no-debugger\) missing in source\.ts/);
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
