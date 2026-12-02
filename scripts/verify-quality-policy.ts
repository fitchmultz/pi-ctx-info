/**
 * Verifies repo-owned quality safeguards against the Strict Oxlint and Oxfmt
 * Engineering Standard (https://fitchhub.com/standards/oxlint-oxfmt.md):
 * - Baseline-floor lint and formatter integrity (not a strictness ceiling)
 * - Native compiler (tsc) and linter (oxlint --debug=files) coverage of maintained source
 * - Native directive-plugin configuration and exception manifest integrity
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, type ParseError, printParseErrorCode } from "jsonc-parser";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

type JsonRecord = Record<string, unknown>;
type Violation = string;

/** Rules the v5.8 baseline deliberately leaves off (additional rules may be enabled). */
const BASELINE_OFF_RULES = new Set([
	"no-await-in-loop",
	"no-control-regex",
	"no-underscore-dangle",
	"require-await",
	"typescript/consistent-return",
	"typescript/prefer-readonly-parameter-types",
	"typescript/require-await",
	"typescript/strict-void-return",
	"unicorn/consistent-function-scoping",
	"unicorn/no-array-reverse",
	"unicorn/no-array-sort",
]);

const BASE_PLUGINS: readonly string[] = [
	"eslint",
	"typescript",
	"unicorn",
	"oxc",
	"import",
	"promise",
];

const STRICT_BOOL_FALSE_FLAGS: readonly string[] = [
	"allowAny",
	"allowNullableBoolean",
	"allowNullableEnum",
	"allowNullableNumber",
	"allowNullableString",
	"allowNumber",
	"allowString",
];

const ALLOWED_NODE_TEST_ALIASES = new Set(["nodeTest", "nodeIt", "nodeDescribe", "nodeSuite"]);
const SOURCE_PATTERN = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const MAINTAINED_DIRECTORIES = [".", "scripts"];
const OXLINT_CONFIG_NAMES = [".oxlintrc.json", ".oxlintrc.jsonc"];
const DIRECTIVE_PLUGIN_PATH = "./scripts/oxlint-suppressions-plugin.mjs";
const DIRECTIVE_POLICY_RULE = "repo-policy/documented-disables";
const EXCEPTION_KEY_PATTERN = /^QX-[A-Z0-9-]+$/u;
const RECORDED_DIRECTIVE_LINE =
	/^\s*(?:\/\/|\/\*)\s*oxlint-disable-next-line\s+([a-z0-9-]+(?:\/[a-z0-9-]+)?)\s+--\s+(QX-[A-Z0-9-]+):\s+\S/u;

function isRecord(value: unknown): value is JsonRecord {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJsonRecord(relativePath: string): JsonRecord {
	const parsed: unknown = JSON.parse(readFileSync(join(root, relativePath), "utf8"));
	if (!isRecord(parsed)) {
		throw new TypeError(`${relativePath} must contain a JSON object`);
	}
	return parsed;
}

type OxlintConfigResult =
	| { kind: "config"; path: string; config: JsonRecord }
	| { kind: "invalid"; violations: Violation[] };

function readOxlintConfig(): OxlintConfigResult {
	const paths = OXLINT_CONFIG_NAMES.filter((name) => existsSync(join(root, name)));
	const [path] = paths;
	if (path === undefined || paths.length !== 1) {
		return {
			kind: "invalid",
			violations: ["expected exactly one of .oxlintrc.json and .oxlintrc.jsonc"],
		};
	}
	const errors: ParseError[] = [];
	const config: unknown = parse(readFileSync(join(root, path), "utf8"), errors, {
		allowTrailingComma: true,
	});
	if (errors.length > 0) {
		return {
			kind: "invalid",
			violations: errors.map(
				({ error, offset }) =>
					`${path}: invalid JSONC (${printParseErrorCode(error)} at offset ${offset})`,
			),
		};
	}
	if (!isRecord(config)) {
		return { kind: "invalid", violations: [`${path} must contain a JSON object`] };
	}
	return { kind: "config", path, config };
}

function isDeepEqual(actual: unknown, expected: unknown): boolean {
	try {
		assert.deepEqual(actual, expected);
		return true;
	} catch {
		return false;
	}
}

function checkEqual(label: string, actual: unknown, expected: unknown): Violation | null {
	return isDeepEqual(actual, expected) ? null : `${label} violates baseline floor`;
}

function compact(values: (Violation | null)[]): Violation[] {
	return values.filter((value): value is Violation => value !== null);
}

interface ParsedRule {
	severity: string;
	options: JsonRecord | undefined;
	raw: unknown;
}

function parseRule(rules: JsonRecord, name: string): ParsedRule | null {
	const entry = rules[name];
	if (typeof entry === "string") {
		return { severity: entry, options: undefined, raw: entry };
	}
	if (Array.isArray(entry) && typeof entry[0] === "string") {
		return { severity: entry[0], options: isRecord(entry[1]) ? entry[1] : undefined, raw: entry };
	}
	return null;
}

function checkMaxRule(rules: JsonRecord, name: string, maxAllowed: number): Violation | null {
	const rule = parseRule(rules, name);
	if (rule === null || rule.severity !== "error" || rule.options === undefined) {
		return `${name} must be enabled at error with max <= ${maxAllowed}`;
	}
	const max = rule.options.max;
	if (typeof max !== "number" || max > maxAllowed) {
		return `${name} max (${String(max)}) exceeds floor ${maxAllowed}`;
	}
	return null;
}

function globalOptionViolations(config: JsonRecord): Violation[] {
	const options = isRecord(config.options) ? config.options : {};
	return compact([
		checkEqual("options.typeAware", options.typeAware, true),
		checkEqual("options.denyWarnings", options.denyWarnings, true),
		checkEqual(
			"options.reportUnusedDisableDirectives",
			options.reportUnusedDisableDirectives,
			"error",
		),
		checkEqual(
			"options.respectEslintDisableDirectives",
			options.respectEslintDisableDirectives,
			false,
		),
	]);
}

function categoryAndPluginViolations(config: JsonRecord): Violation[] {
	const categories = isRecord(config.categories) ? config.categories : {};
	const plugins = Array.isArray(config.plugins) ? config.plugins : [];
	const jsPlugins = Array.isArray(config.jsPlugins) ? config.jsPlugins : [];
	const rules = isRecord(config.rules) ? config.rules : {};
	const violations = compact([
		checkEqual("categories.correctness", categories.correctness, "error"),
		checkEqual("categories.suspicious", categories.suspicious, "error"),
		checkEqual("categories.perf", categories.perf, "error"),
		jsPlugins.includes(DIRECTIVE_PLUGIN_PATH)
			? null
			: `jsPlugins must include ${DIRECTIVE_PLUGIN_PATH}`,
		parseRule(rules, DIRECTIVE_POLICY_RULE)?.severity === "error"
			? null
			: `${DIRECTIVE_POLICY_RULE} must be enabled at error`,
	]);
	for (const plugin of BASE_PLUGINS) {
		if (!plugins.includes(plugin)) {
			violations.push(`plugins must include ${plugin}`);
		}
	}
	return violations;
}

function structuralFloorViolations(rules: JsonRecord): Violation[] {
	const complexity = parseRule(rules, "complexity");
	const maxLines = parseRule(rules, "max-lines");
	const skipBlank = maxLines?.options?.skipBlankLines === true;
	const skipComments = maxLines?.options?.skipComments === true;
	return compact([
		checkMaxRule(rules, "complexity", 10),
		complexity?.options?.variant === "modified" ? null : "complexity must use variant: modified",
		checkMaxRule(rules, "max-depth", 3),
		checkMaxRule(rules, "max-params", 5),
		checkMaxRule(rules, "max-lines", 800),
		skipBlank && skipComments
			? null
			: "max-lines must set skipBlankLines: true and skipComments: true",
	]);
}

function checkFloatingPromisesFloor(
	rules: JsonRecord,
	label: string,
	allowNodeTestAliases: boolean,
): Violation[] {
	const rule = parseRule(rules, "typescript/no-floating-promises");
	if (rule === null || rule.severity !== "error" || rule.options === undefined) {
		return [`${label}: typescript/no-floating-promises must be enabled`];
	}
	const violations = compact([
		checkEqual(`${label}.checkThenables`, rule.options.checkThenables, true),
		checkEqual(`${label}.ignoreIIFE`, rule.options.ignoreIIFE, false),
		checkEqual(`${label}.ignoreVoid`, rule.options.ignoreVoid, false),
		checkEqual(`${label}.allowForKnownSafePromises`, rule.options.allowForKnownSafePromises, []),
	]);
	const safeCalls = Array.isArray(rule.options.allowForKnownSafeCalls)
		? rule.options.allowForKnownSafeCalls
		: [];
	if (!allowNodeTestAliases) {
		if (safeCalls.length > 0) {
			violations.push(`${label}: allowForKnownSafeCalls must be empty in production`);
		}
		return violations;
	}
	return [...violations, ...nodeTestSafeCallViolations(safeCalls, label)];
}

function nodeTestSafeCallViolations(safeCalls: unknown[], label: string): Violation[] {
	const violations: Violation[] = [];
	for (const entry of safeCalls) {
		if (
			!isRecord(entry) ||
			entry.from !== "package" ||
			entry.package !== "node:test" ||
			!Array.isArray(entry.name)
		) {
			violations.push(`${label}: unexpected allowForKnownSafeCalls entry`);
			continue;
		}
		for (const name of entry.name) {
			if (typeof name !== "string" || !ALLOWED_NODE_TEST_ALIASES.has(name)) {
				violations.push(`${label}: disallowed node:test safe-call name ${String(name)}`);
			}
		}
	}
	return violations;
}

function strictBoolViolations(rules: JsonRecord): Violation[] {
	const rule = parseRule(rules, "typescript/strict-boolean-expressions");
	if (rule === null || rule.severity !== "error" || rule.options === undefined) {
		return ["typescript/strict-boolean-expressions must be enabled"];
	}
	const { options } = rule;
	const invalid = STRICT_BOOL_FALSE_FLAGS.some((flag) => options[flag] !== false);
	return invalid ? ["typescript/strict-boolean-expressions violates baseline floor"] : [];
}

function checkRuleSeverity(rules: JsonRecord, name: string): Violation | null {
	return parseRule(rules, name)?.severity === "error" ? null : `${name} violates baseline floor`;
}

function misusedPromisesViolation(rules: JsonRecord): Violation | null {
	const misused = parseRule(rules, "typescript/no-misused-promises");
	const cond = misused?.options?.checksConditionals;
	if (misused?.severity === "error" && isRecord(cond) && cond.flagUnions === "strict") {
		return null;
	}
	return "typescript/no-misused-promises must set checksConditionals.flagUnions: strict";
}

function promiseAndCycleViolations(rules: JsonRecord): Violation[] {
	const noCycle = parseRule(rules, "import/no-cycle");
	const cycleOk = noCycle?.severity === "error" && noCycle.options?.ignoreTypes === false;
	return [
		...compact([
			misusedPromisesViolation(rules),
			checkRuleSeverity(rules, "typescript/await-thenable"),
			checkRuleSeverity(rules, "promise/catch-or-return"),
			cycleOk ? null : "import/no-cycle must keep ignoreTypes: false",
		]),
		...checkFloatingPromisesFloor(rules, "root", false),
	];
}

function safetyFloorViolations(rules: JsonRecord): Violation[] {
	const paramReassign = parseRule(rules, "no-param-reassign");
	const propsRestricted =
		paramReassign?.severity === "error" && paramReassign.options?.props === true;
	return [
		...compact([
			checkEqual(
				"array-callback-return",
				parseRule(rules, "array-callback-return")?.severity,
				"error",
			),
			checkEqual(
				"typescript/no-explicit-any",
				parseRule(rules, "typescript/no-explicit-any")?.raw,
				["error", { fixToUnknown: false, ignoreRestArgs: false }],
			),
			checkEqual(
				"typescript/no-unsafe-type-assertion",
				parseRule(rules, "typescript/no-unsafe-type-assertion")?.severity,
				"error",
			),
			checkEqual("eqeqeq", parseRule(rules, "eqeqeq")?.raw, ["error", "always"]),
			checkEqual(
				"no-implicit-coercion",
				parseRule(rules, "no-implicit-coercion")?.severity,
				"error",
			),
			propsRestricted ? null : "no-param-reassign must keep props: true",
		]),
		...strictBoolViolations(rules),
		...promiseAndCycleViolations(rules),
	];
}

function offRuleViolations(rules: JsonRecord): Violation[] {
	const violations: Violation[] = [];
	for (const name of Object.keys(rules)) {
		const parsed = parseRule(rules, name);
		if (parsed === null || (parsed.severity !== "error" && !BASELINE_OFF_RULES.has(name))) {
			violations.push(`non-baseline rule left non-error: ${name}`);
		}
	}
	return violations;
}

function repeatedPluginViolations(override: JsonRecord, rootPlugins: Set<string>): Violation[] {
	if (!Array.isArray(override.plugins)) {
		return [];
	}
	return compact(
		override.plugins.map((plugin) =>
			typeof plugin === "string" && rootPlugins.has(plugin)
				? `override plugins must not repeat root plugin ${plugin}`
				: null,
		),
	);
}

function findTestOverrideRules(overrides: JsonRecord[]): JsonRecord | null {
	for (const entry of overrides) {
		const files = Array.isArray(entry.files) ? entry.files : [];
		const isTestScope = files.some((glob) => typeof glob === "string" && glob.includes(".test."));
		if (isTestScope && isRecord(entry.rules)) {
			return entry.rules;
		}
	}
	return null;
}

function overrideViolations(config: JsonRecord): Violation[] {
	const rawOverrides = Array.isArray(config.overrides) ? config.overrides : [];
	const overrides = rawOverrides.filter((entry): entry is JsonRecord => isRecord(entry));
	const rootPlugins = new Set(
		(Array.isArray(config.plugins) ? config.plugins : []).filter(
			(item): item is string => typeof item === "string",
		),
	);
	const violations = overrides.flatMap((entry) => repeatedPluginViolations(entry, rootPlugins));
	const testRules = findTestOverrideRules(overrides);
	if (testRules === null) {
		return [...violations, "test override profile missing"];
	}
	const complexity = parseRule(testRules, "complexity");
	return [
		...violations,
		...compact([
			checkMaxRule(testRules, "complexity", 15),
			complexity?.options?.variant === "modified"
				? null
				: "test complexity must use variant: modified",
			checkMaxRule(testRules, "max-depth", 4),
			checkMaxRule(testRules, "max-params", 6),
			checkEqual("test max-lines", testRules["max-lines"], "off"),
		]),
		...checkFloatingPromisesFloor(testRules, "test override", true),
	];
}

function formatterViolations(oxfmtConfig: JsonRecord): Violation[] {
	const violations = compact([
		existsSync(join(root, ".oxfmtignore"))
			? ".oxfmtignore must not exist; use ignorePatterns in .oxfmtrc.json"
			: null,
		checkEqual("oxfmt useTabs", oxfmtConfig.useTabs, true),
		checkEqual("oxfmt endOfLine", oxfmtConfig.endOfLine, "lf"),
		checkEqual("oxfmt insertFinalNewline", oxfmtConfig.insertFinalNewline, true),
		oxfmtConfig.sortPackageJson === false ? "oxfmt sortPackageJson must not be disabled" : null,
	]);
	const ignored = Array.isArray(oxfmtConfig.ignorePatterns) ? oxfmtConfig.ignorePatterns : [];
	for (const pattern of ignored) {
		if (typeof pattern === "string" && pattern !== "package-lock.json") {
			violations.push(`unexpected oxfmt ignorePattern: ${pattern}`);
		}
	}
	return violations;
}

interface RecordedSite {
	id: string;
	rule: string;
	file: string;
}

function countRecordedDirectives(file: string): Map<string, number> {
	const counts = new Map<string, number>();
	const lines = readFileSync(join(root, file), "utf8").split(/\r\n|[\n\r\u2028\u2029]/u);
	for (const line of lines) {
		const match = RECORDED_DIRECTIVE_LINE.exec(line);
		const rule = match?.[1];
		const id = match?.[2];
		if (rule !== undefined && id !== undefined) {
			const key = `${id} ${rule}`;
			counts.set(key, (counts.get(key) ?? 0) + 1);
		}
	}
	return counts;
}

function isValidSiteDirectiveRecord(
	record: unknown,
): record is JsonRecord & { rule: string; record: string; summary: string; sites: unknown[] } {
	return (
		isRecord(record) &&
		record.kind === "site-directive" &&
		typeof record.rule === "string" &&
		record.rule.length > 0 &&
		typeof record.record === "string" &&
		record.record.length > 0 &&
		typeof record.summary === "string" &&
		record.summary.length > 0 &&
		Array.isArray(record.sites) &&
		record.sites.length > 0
	);
}

function validateManifestEntries(manifest: JsonRecord): {
	sites: RecordedSite[];
	expectedCounts: Map<string, number>;
	violations: Violation[];
} {
	const sites: RecordedSite[] = [];
	const expectedCounts = new Map<string, number>();
	const violations: Violation[] = [];
	for (const [id, record] of Object.entries(manifest)) {
		if (!EXCEPTION_KEY_PATTERN.test(id)) {
			violations.push(`invalid exception identifier: ${id}`);
		}
		if (!isValidSiteDirectiveRecord(record)) {
			violations.push(`malformed exception manifest entry: ${id}`);
			continue;
		}
		let validSites = 0;
		for (const entry of record.sites) {
			if (!isRecord(entry) || typeof entry.file !== "string" || entry.file.length === 0) {
				violations.push(`malformed site entry in ${id}`);
				continue;
			}
			validSites += 1;
			sites.push({ id, rule: record.rule, file: entry.file });
		}
		expectedCounts.set(`${id} ${record.rule}`, validSites);
	}
	return { sites, expectedCounts, violations };
}

function exceptionViolations(sourceFiles: string[], manifest: JsonRecord): Violation[] {
	const { sites, expectedCounts, violations } = validateManifestEntries(manifest);
	const sourceSet = new Set(sourceFiles);
	const siteCountsByFile = new Map<string, Map<string, number>>();
	for (const site of sites) {
		if (!sourceSet.has(site.file)) {
			violations.push(`recorded site ${site.id} (${site.rule}) references missing ${site.file}`);
			continue;
		}
		let fileCounts = siteCountsByFile.get(site.file);
		if (fileCounts === undefined) {
			fileCounts = countRecordedDirectives(site.file);
			siteCountsByFile.set(site.file, fileCounts);
		}
		const key = `${site.id} ${site.rule}`;
		if ((fileCounts.get(key) ?? 0) === 0) {
			violations.push(`recorded site ${site.id} (${site.rule}) missing in ${site.file}`);
		}
	}
	for (const [key, expected] of expectedCounts) {
		let actual = 0;
		for (const fileCounts of siteCountsByFile.values()) {
			actual += fileCounts.get(key) ?? 0;
		}
		if (actual !== expected) {
			violations.push(`${key} records ${expected} site(s) but source carries ${actual}`);
		}
	}
	return violations;
}

function maintainedSourceFiles(): string[] {
	const files: string[] = [];
	for (const directory of MAINTAINED_DIRECTORIES) {
		const absolute = directory === "." ? root : join(root, directory);
		for (const entry of readdirSync(absolute, { withFileTypes: true })) {
			if (entry.isFile() && SOURCE_PATTERN.test(entry.name)) {
				files.push(directory === "." ? entry.name : `${directory}/${entry.name}`);
			}
		}
	}
	return files.sort();
}

function tscCoveredFiles(): Set<string> {
	const tscBin = join(root, "node_modules", ".bin", "tsc");
	const output = execFileSync(tscBin, ["--showConfig"], { cwd: root, encoding: "utf8" });
	const parsed: unknown = JSON.parse(output);
	if (!isRecord(parsed) || !Array.isArray(parsed.files)) {
		return new Set();
	}
	return new Set(
		parsed.files
			.filter((entry): entry is string => typeof entry === "string")
			.map((entry) => relative(root, join(root, entry)).replaceAll("\\", "/")),
	);
}

function oxlintCoveredFiles(): Set<string> {
	const oxlintBin = join(root, "node_modules", ".bin", "oxlint");
	const output = execFileSync(oxlintBin, ["--debug=files", "."], { cwd: root, encoding: "utf8" });
	return new Set(
		output
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line.length > 0),
	);
}

function coverageViolations(
	sourceFiles: string[],
	oxlintConfig: JsonRecord,
	configPath: string,
): Violation[] {
	const violations: Violation[] = [];
	if (existsSync(join(root, "docs", "quality", "standard.md"))) {
		violations.push("stale vendored docs/quality/standard.md must remain retired");
	}
	if ("ignorePatterns" in oxlintConfig) {
		violations.push(`${configPath} must not ignore maintained source`);
	}
	const compiled = tscCoveredFiles();
	const linted = oxlintCoveredFiles();
	for (const file of sourceFiles) {
		if (!compiled.has(file)) {
			violations.push(`${file} is outside tsconfig.json coverage`);
		}
		if (!linted.has(file)) {
			violations.push(`${file} is outside oxlint coverage`);
		}
	}
	return violations;
}

function main(): number {
	const lintConfig = readOxlintConfig();
	if (lintConfig.kind === "invalid") {
		console.error(
			`lint policy fell below baseline floor:\n- ${lintConfig.violations.join("\n- ")}`,
		);
		return 1;
	}
	const { config: oxlintConfig, path } = lintConfig;
	const oxfmtConfig = readJsonRecord(".oxfmtrc.json");
	const exceptionsManifest = readJsonRecord("docs/quality/exceptions.json");
	const rules = isRecord(oxlintConfig.rules) ? oxlintConfig.rules : {};
	const manifest = isRecord(exceptionsManifest.exceptions) ? exceptionsManifest.exceptions : {};
	const sourceFiles = maintainedSourceFiles();

	const lintViolations = [
		...globalOptionViolations(oxlintConfig),
		...categoryAndPluginViolations(oxlintConfig),
		...structuralFloorViolations(rules),
		...safetyFloorViolations(rules),
		...offRuleViolations(rules),
		...overrideViolations(oxlintConfig),
	];

	assert.deepEqual(lintViolations, [], "lint policy fell below baseline floor");
	assert.deepEqual(formatterViolations(oxfmtConfig), [], "formatter policy drifted");
	assert.deepEqual(exceptionViolations(sourceFiles, manifest), [], "exception manifest drifted");
	assert.deepEqual(
		coverageViolations(sourceFiles, oxlintConfig, path),
		[],
		"maintained source coverage drifted",
	);

	console.log("quality policy verified: baseline floor, source coverage, exception manifest");
	return 0;
}

process.exitCode = main();
