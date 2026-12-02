import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const EXCEPTION_ID = /^(QX-[A-Z0-9-]+):\s+\S/u;
const POLICY_RULE = "repo-policy/documented-disables";
const SELF_TARGETS = new Set([POLICY_RULE, "repo-policy", "repo-policy/*", "*"]);
const RUST_DIRECTIVE_COMMENT =
	/^[\p{White_Space}\uFEFF]*(?:oxlint|eslint)-(?:disable(?:(?:-next)?-line)?|enable)(?:[\p{White_Space}\uFEFF]|$)/u;
const MISMATCH_WHITESPACE = /[\u0085\uFEFF]/u;
const JS_FILE = /\.[cm]?jsx?$/iu;
const TS_SUPPRESSION_COMMENT =
	/(?:^|\r?\n|[\u2028\u2029])[\s/*]*@ts-(?:ignore|nocheck|expect-error)/u;
const repoRoot = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const manifestPath = join(repoRoot, "docs", "quality", "exceptions.json");

/**
 * @typedef {{ rule: string; fileCounts: Map<string, number> }} RecordedException
 * @typedef {{ id: string; rule: string; expectedCount: number }} FileExpectedSite
 * @typedef {{ byId: Map<string, RecordedException>; byFile: Map<string, FileExpectedSite[]> }} RecordedManifest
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
 * @returns {Map<string, number>}
 */
function extractSiteFileCounts(rawSites) {
	/** @type {Map<string, number>} */
	const fileCounts = new Map();
	if (!Array.isArray(rawSites)) {
		return fileCounts;
	}
	for (const site of rawSites) {
		if (isRecord(site) && typeof site.file === "string" && site.file.length > 0) {
			fileCounts.set(site.file, (fileCounts.get(site.file) ?? 0) + 1);
		}
	}
	return fileCounts;
}

/**
 * @param {Map<string, RecordedException>} byId
 * @returns {Map<string, FileExpectedSite[]>}
 */
function buildSitesByFile(byId) {
	/** @type {Map<string, FileExpectedSite[]>} */
	const byFile = new Map();
	for (const [id, entry] of byId) {
		for (const [file, expectedCount] of entry.fileCounts) {
			const list = byFile.get(file) ?? [];
			list.push({ id, rule: entry.rule, expectedCount });
			byFile.set(file, list);
		}
	}
	return byFile;
}

/**
 * @returns {RecordedManifest}
 */
function loadRecordedExceptions() {
	if (!existsSync(manifestPath)) {
		throw new Error(`Missing exception manifest at ${manifestPath}`);
	}
	/** @type {unknown} */
	const parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
	const exceptions = isRecord(parsed) && isRecord(parsed.exceptions) ? parsed.exceptions : {};
	/** @type {Map<string, RecordedException>} */
	const byId = new Map();
	for (const [id, entry] of Object.entries(exceptions)) {
		if (isRecord(entry) && entry.kind === "site-directive" && typeof entry.rule === "string") {
			byId.set(id, { rule: entry.rule, fileCounts: extractSiteFileCounts(entry.sites) });
		}
	}
	return { byId, byFile: buildSitesByFile(byId) };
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
 * @param {{ type: string; node: import("@oxlint/plugins").Comment; value: string }} directive
 * @returns {string | null}
 */
function extractDirectiveRule(context, directive) {
	const { type, node, value } = directive;
	const rules = value
		.split(/[\s,]+/u)
		.map((rule) => rule.trim())
		.filter(Boolean);
	// These directives could suppress the diagnostic from this rule itself.
	if (rules.length === 0 || rules.some((rule) => SELF_TARGETS.has(rule))) {
		throw new Error(`Blanket or self-targeted lint directive in ${context.filename}`);
	}
	const [rule] = rules;
	if (!isSingleNextLineDirective(type, node, rules) || rule === undefined) {
		context.report({
			node,
			message: "Use a single-line oxlint-disable-next-line directive for one rule.",
		});
		return null;
	}
	return rule;
}

/**
 * @param {import("@oxlint/plugins").Context} context
 * @param {Map<string, RecordedException>} recorded
 * @param {string} relFile
 * @param {{ type: string; node: import("@oxlint/plugins").Comment; value: string; justification: string }} directive
 * @returns {FileExpectedSite | null}
 */
function validateDirective(context, recorded, relFile, directive) {
	const rule = extractDirectiveRule(context, directive);
	if (rule === null) {
		return null;
	}
	const { node, justification } = directive;
	const id = EXCEPTION_ID.exec(justification.trim())?.[1];
	if (id === undefined) {
		context.report({
			node,
			message: "Lint directives must cite a recorded exception (for example, -- QX-001: reason).",
		});
		return null;
	}
	const entry = recorded.get(id);
	const expectedCount = entry?.fileCounts.get(relFile);
	if (entry === undefined || entry.rule !== rule || expectedCount === undefined) {
		context.report({
			node,
			message: `Unrecorded or mismatched lint directive ${rule} (${id}) in ${relFile}.`,
		});
		return null;
	}
	return { id, rule, expectedCount };
}

/**
 * @param {import("@oxlint/plugins").Context} context
 * @param {ReadonlySet<import("@oxlint/plugins").Comment>} directiveNodes
 */
function checkHiddenDirectiveComments(context, directiveNodes) {
	for (const comment of context.sourceCode.getAllComments()) {
		if (
			RUST_DIRECTIVE_COMMENT.test(comment.value) &&
			(MISMATCH_WHITESPACE.test(comment.value) || !directiveNodes.has(comment))
		) {
			throw new Error(`Unsupported or hidden directive whitespace in ${context.filename}`);
		}
	}
}

/**
 * @param {import("@oxlint/plugins").Context} context
 */
function checkJsTsComments(context) {
	if (!JS_FILE.test(context.filename)) {
		return;
	}
	for (const comment of context.sourceCode.getAllComments()) {
		if (TS_SUPPRESSION_COMMENT.test(comment.value)) {
			context.report({
				node: comment,
				message:
					"TypeScript suppression comments (@ts-ignore, @ts-nocheck, @ts-expect-error) are forbidden in checked JS files.",
			});
		}
	}
}

/**
 * @param {import("@oxlint/plugins").Context} context
 * @param {RecordedManifest} recorded
 * @param {import("@oxlint/plugins").ESTree.Program} programNode
 */
function verifyFileDirectives(context, recorded, programNode) {
	checkJsTsComments(context);
	const { directives, problems } = context.sourceCode.getDisableDirectives();
	for (const problem of problems) {
		throw new Error(`${problem.message} (${context.filename})`);
	}
	checkHiddenDirectiveComments(context, new Set(directives.map((directive) => directive.node)));
	const relFile = relativeRepoPath(context.filename);
	/** @type {Map<string, number>} */
	const seenCounts = new Map();
	for (const directive of directives) {
		const site = validateDirective(context, recorded.byId, relFile, directive);
		if (site === null) {
			continue;
		}
		const key = `${site.id}\0${site.rule}`;
		const count = (seenCounts.get(key) ?? 0) + 1;
		seenCounts.set(key, count);
		if (count > site.expectedCount) {
			context.report({
				node: directive.node,
				message: `Extra lint directive beyond recorded sites in docs/quality/exceptions.json (${site.rule} ${site.id} in ${relFile}).`,
			});
		}
	}
	for (const expected of recorded.byFile.get(relFile) ?? []) {
		const seen = seenCounts.get(`${expected.id}\0${expected.rule}`) ?? 0;
		if (seen < expected.expectedCount) {
			context.report({
				node: programNode,
				message: `Recorded exception site missing or stale in this file (${expected.id} ${expected.rule}: expected ${expected.expectedCount}, found ${seen}).`,
			});
		}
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
					Program(programNode) {
						verifyFileDirectives(context, recorded, programNode);
					},
				};
			},
		},
	},
};

export default plugin;
