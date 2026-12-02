import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const EXCEPTION_ID = /^(QX-[A-Z0-9-]+):\s+\S/u;
const POLICY_RULE = "repo-policy/documented-disables";
const repoRoot = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const manifestPath = join(repoRoot, "docs", "quality", "exceptions.json");

/**
 * @typedef {{ rule: string; files: Set<string> }} RecordedException
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} rawSites
 * @returns {Set<string>}
 */
function extractSiteFiles(rawSites) {
	/** @type {Set<string>} */
	const files = new Set();
	if (!Array.isArray(rawSites)) {
		return files;
	}
	for (const site of rawSites) {
		if (isRecord(site) && typeof site.file === "string") {
			files.add(site.file);
		}
	}
	return files;
}

/**
 * @returns {Map<string, RecordedException>}
 */
function loadRecordedExceptions() {
	if (!existsSync(manifestPath)) {
		throw new Error(`Missing exception manifest at ${manifestPath}`);
	}
	/** @type {unknown} */
	const parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
	const exceptions = isRecord(parsed) && isRecord(parsed.exceptions) ? parsed.exceptions : {};
	/** @type {Map<string, RecordedException>} */
	const records = new Map();
	for (const [id, entry] of Object.entries(exceptions)) {
		if (isRecord(entry) && entry.kind === "site-directive" && typeof entry.rule === "string") {
			records.set(id, { rule: entry.rule, files: extractSiteFiles(entry.sites) });
		}
	}
	return records;
}

/**
 * @param {string} filename
 * @returns {string}
 */
function relativeRepoPath(filename) {
	const resolved = existsSync(filename) ? realpathSync(filename) : resolve(filename);
	return relative(repoRoot, resolved).replaceAll("\\", "/");
}

/**
 * @param {string} type
 * @param {import("@oxlint/plugins").Comment} node
 * @param {string[]} rules
 * @returns {boolean}
 */
function isSingleNextLineDirective(type, node, rules) {
	return (
		type === "disable-next-line" &&
		/^\s*oxlint-disable-next-line\b/u.test(node.value) &&
		node.loc.start.line === node.loc.end.line &&
		rules.length === 1
	);
}

/**
 * @param {import("@oxlint/plugins").Context} context
 * @param {Map<string, RecordedException>} recorded
 * @param {string} relFile
 * @param {{ type: string; node: import("@oxlint/plugins").Comment; value: string; justification: string }} directive
 */
function validateDirective(context, recorded, relFile, directive) {
	const { type, node, value, justification } = directive;
	const rules = value
		.split(",")
		.map((rule) => rule.trim())
		.filter(Boolean);
	// These directives could suppress the diagnostic from this rule itself.
	if (rules.length === 0 || rules.includes(POLICY_RULE)) {
		throw new Error(`Blanket or self-targeted lint directive in ${context.filename}`);
	}
	const [rule] = rules;
	if (!isSingleNextLineDirective(type, node, rules) || rule === undefined) {
		context.report({
			node,
			message: "Use a single-line oxlint-disable-next-line directive for one rule.",
		});
		return;
	}
	const id = EXCEPTION_ID.exec(justification.trim())?.[1];
	if (id === undefined) {
		context.report({
			node,
			message: "Lint directives must cite a recorded exception (for example, -- QX-001: reason).",
		});
		return;
	}
	const entry = recorded.get(id);
	if (entry === undefined || entry.rule !== rule || !entry.files.has(relFile)) {
		context.report({
			node,
			message: `Unrecorded or mismatched lint directive ${rule} (${id}) in ${relFile}.`,
		});
	}
}

/** @type {import("@oxlint/plugins").Plugin} */
const plugin = {
	meta: { name: "repo-policy" },
	rules: {
		"documented-disables": {
			create(context) {
				const recorded = loadRecordedExceptions();
				return {
					Program() {
						const { directives, problems } = context.sourceCode.getDisableDirectives();
						for (const problem of problems) {
							throw new Error(`${problem.message} (${context.filename})`);
						}
						const relFile = relativeRepoPath(context.filename);
						for (const directive of directives) {
							validateDirective(context, recorded, relFile, directive);
						}
					},
				};
			},
		},
	},
};

export default plugin;
