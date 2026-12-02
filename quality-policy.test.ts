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
const jsonConfig = new URL(".oxlintrc.json", import.meta.url);
const lintConfig = readFileSync(
	existsSync(jsonConfig) ? jsonConfig : new URL(".oxlintrc.jsonc", import.meta.url),
	"utf8",
);

function runPolicy({
	config = lintConfig,
	configName = ".oxlintrc.json",
	source = "export const value = 1;\n",
}: { config?: string; configName?: string; source?: string } = {}) {
	using fixture = mkdtempDisposableSync(join(tmpdir(), "pi-ctx-info-policy-"));
	const { path } = fixture;
	mkdirSync(join(path, "scripts"));
	mkdirSync(join(path, "docs", "quality"), { recursive: true });
	for (const file of [policyScript, "tsconfig.json", ".oxfmtrc.json"]) {
		copyFileSync(new URL(file, import.meta.url), join(path, file));
	}
	symlinkSync(
		fileURLToPath(new URL("node_modules", import.meta.url)),
		join(path, "node_modules"),
		"junction",
	);
	writeFileSync(join(path, "docs", "quality", "exceptions.json"), '{"exceptions":{}}');
	writeFileSync(join(path, configName), config);
	writeFileSync(join(path, "source.ts"), source);
	return spawnSync(process.execPath, [policyScript], { cwd: path, encoding: "utf8" });
}

nodeTest("policy rejects a QX-tagged multiline block disable", () => {
	const { status, stderr } = runPolicy({
		source: [
			"/*",
			"oxlint-disable-next-line typescript/no-unsafe-type-assertion -- QX-999: unauthorized",
			"*/",
			"export const value = 1;",
		].join("\n"),
	});
	assert.equal(status, 1);
	assert.match(stderr, /non-single-line oxlint-disable directive at source\.ts:1/);
});

nodeTest(
	"policy ignores directive text inside strings, templates, and explanatory comments",
	() => {
		const { status, stderr } = runPolicy({
			source: [
				'export const note = "never add // eslint-disable to this file";',
				"export const template = `a ${note}",
				"// eslint-disable`;",
				"// Never add // eslint-disable to this file.",
			].join("\n"),
		});
		assert.equal(status, 0, stderr);
	},
);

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
