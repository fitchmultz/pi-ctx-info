import * as codingAgent from "@earendil-works/pi-coding-agent";
import {
	getCurrentSystemMessage,
	getSystemMessageText,
	type SystemMessage,
} from "@earendil-works/pi-ai";
import { type BreakdownInput, buildBreakdown, sanitizeLabel } from "./breakdown.ts";
import {
	CtxOverlay,
	type OverlayCustomFactory,
	type OverlayKeybindings,
	type OverlayTheme,
	type OverlayTui,
	type Snapshot,
} from "./overlay.ts";

export type { OverlayCustomFactory, OverlayKeybindings, OverlayTheme, OverlayTui };

type ExtensionAPI = codingAgent.ExtensionAPI;
type ExtensionCommandContext = codingAgent.ExtensionCommandContext;
type ExtensionContext = codingAgent.ExtensionContext;
type ExtensionUIContext = codingAgent.ExtensionUIContext;
type Skill = codingAgent.Skill;
type OverlayShowOptions = Parameters<ExtensionUIContext["custom"]>[1];
type SystemPromptOptions = ReturnType<CtxCommandContext["getSystemPromptOptions"]>;
type SystemPromptSectionsBuilder = (input: SystemPromptOptions) => Record<string, string>;

const { estimateTokens, formatSkillsForPrompt } = codingAgent;

/** Model fields the overlay reads; Pi passes its full Model, which is assignable to this. */
export type CtxModel = Pick<
	NonNullable<ExtensionCommandContext["model"]>,
	"id" | "provider" | "contextWindow"
>;

/**
 * The command context the /ctx overlay actually consumes. Pi passes its full
 * ExtensionCommandContext, which is assignable to this narrower contract.
 */
export type CtxCommandContext = Omit<
	Pick<
		ExtensionCommandContext,
		| "mode"
		| "hasUI"
		| "model"
		| "sessionManager"
		| "getSystemPrompt"
		| "getSystemPromptOptions"
		| "getContextUsage"
	>,
	"model"
> & {
	model: CtxModel | undefined;
	ui: Pick<ExtensionUIContext, "notify"> & {
		/** The overlay is always shown with a null result: closing calls done(null). */
		custom: (factory: OverlayCustomFactory, options?: OverlayShowOptions) => Promise<null>;
	};
};

/** Session surfaces the prompt fingerprint and boundary checks read. */
type CtxSessionContext = Omit<
	Pick<ExtensionContext, "sessionManager" | "model" | "getSystemPrompt">,
	"model"
> & {
	model: CtxModel | undefined;
};

interface PreparedPrompt {
	key: string;
	text: string;
	sections: SystemMessage["sections"];
	tools: ReturnType<typeof activeTools>;
	leaf: string | null;
	settledPrompt?: string;
}

type SystemSectionsInput = Pick<
	BreakdownInput,
	"contextFiles" | "skills" | "projectContextSection" | "skillsSection"
>;

const DEFAULT_SELECTED_TOOLS = ["read", "bash", "edit", "write"] as const;
const SKILL_READERS = ["read", "bash"] as const;

function isSectionsRecord(value: unknown): value is Record<string, string> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return false;
	}
	return Object.values(value).every((entry) => typeof entry === "string");
}

function resolveHostSectionsBuilder(module: unknown): SystemPromptSectionsBuilder | undefined {
	if (
		typeof module !== "object" ||
		module === null ||
		!("buildSystemPromptSections" in module) ||
		typeof module.buildSystemPromptSections !== "function"
	) {
		return undefined;
	}
	const fn = module.buildSystemPromptSections;
	return (input) => {
		const built: unknown = Reflect.apply(fn, module, [input]);
		return isSectionsRecord(built) ? built : {};
	};
}

const hostBuildSystemPromptSections = resolveHostSectionsBuilder(codingAgent);

function excludedToolNames(pi: ExtensionAPI, hiddenTools: readonly string[]): Set<string> {
	const excluded = new Set(hiddenTools);
	for (const tool of pi.getAllTools()) {
		if (tool.exposure === "hidden") {
			excluded.add(tool.name);
		}
	}
	return excluded;
}

function activeTools(pi: ExtensionAPI, hiddenTools: readonly string[] = []) {
	const excluded = excludedToolNames(pi, hiddenTools);
	const active = new Set(pi.getActiveTools());
	return pi
		.getAllTools()
		.filter((tool) => active.has(tool.name) && !excluded.has(tool.name))
		.map((tool) => ({
			name: tool.name,
			description: tool.description,
			parameters: tool.parameters,
		}));
}

function promptKey(ctx: CtxSessionContext, tools: ReturnType<typeof activeTools>): string {
	return JSON.stringify([
		ctx.sessionManager.getSessionId(),
		ctx.model?.provider,
		ctx.model?.id,
		tools,
	]);
}

function sameContextBoundary(
	ctx: Pick<ExtensionContext, "sessionManager">,
	prepared: PreparedPrompt,
): boolean {
	for (let id = ctx.sessionManager.getLeafId(); id !== prepared.leaf;) {
		if (id === null) {
			return false;
		}
		const entry = ctx.sessionManager.getEntry(id);
		if (!entry || entry.type === "compaction") {
			return false;
		}
		id = entry.parentId;
	}
	return true;
}

/** Whether the last prepared request still describes the current session context. */
function matchesPreparedPrompt(
	ctx: CtxSessionContext,
	prepared: PreparedPrompt,
	tools: ReturnType<typeof activeTools>,
): boolean {
	if (prepared.key !== promptKey(ctx, tools)) {
		return false;
	}
	if (prepared.settledPrompt !== undefined && prepared.settledPrompt !== ctx.getSystemPrompt()) {
		return false;
	}
	return sameContextBoundary(ctx, prepared);
}

function invocableSkills(skills: readonly Skill[]): BreakdownInput["skills"] {
	return skills
		.filter((skill) => formatSkillsForPrompt([skill]).length > 0)
		.map((skill) => ({
			name: skill.name,
			description: skill.description,
		}));
}

function preparedSectionsInput(
	options: SystemPromptOptions,
	sections: NonNullable<SystemMessage["sections"]>,
): SystemSectionsInput {
	const projectContextSection = sections.project_context ?? "";
	const skillsSection = sections.skills ?? "";
	return {
		contextFiles: projectContextSection.length > 0 ? (options.contextFiles ?? []) : [],
		skills: skillsSection.length > 0 ? invocableSkills(options.skills ?? []) : [],
		projectContextSection,
		skillsSection,
	};
}

function resolveSkillFileReadTool(
	options: SystemPromptOptions,
): "read" | "bash" | "indirect" | undefined {
	const selectedTools = new Set(options.selectedTools ?? DEFAULT_SELECTED_TOOLS);
	const hiddenTools = new Set(options.hiddenTools ?? []);
	return (
		SKILL_READERS.find((tool) => selectedTools.has(tool) && !hiddenTools.has(tool)) ??
		(SKILL_READERS.some((tool) => selectedTools.has(tool)) ? "indirect" : undefined)
	);
}

function renderProjectContextBody(
	contextFiles: NonNullable<SystemPromptOptions["contextFiles"]>,
): string {
	if (contextFiles.length === 0) {
		return "";
	}
	return [
		"Project-specific instructions and guidelines:",
		...contextFiles.map(
			({ path, content }) =>
				`<project_instructions path="${path}">\n${content}\n</project_instructions>`,
		),
	].join("\n\n");
}

function wrapSection(tag: string, body: string): string {
	return body.length > 0 ? `<${tag}>\n${body}\n</${tag}>` : "";
}

function fallbackSectionsOnLegacyHost(options: SystemPromptOptions): SystemSectionsInput {
	const skills = options.skills ?? [];
	const skillFileReadTool = resolveSkillFileReadTool(options);
	const builtSkills =
		skillFileReadTool !== undefined && skills.length > 0
			? formatSkillsForPrompt(skills, skillFileReadTool).trim()
			: "";
	const customSections = options.sections ?? {};
	const projectContextBody =
		customSections.project_context !== undefined && customSections.project_context.length > 0
			? customSections.project_context
			: renderProjectContextBody(options.contextFiles ?? []);
	const skillsBody =
		customSections.skills !== undefined && customSections.skills.length > 0
			? customSections.skills
			: builtSkills;
	return preparedSectionsInput(options, {
		project_context: wrapSection("project_context", projectContextBody),
		skills: wrapSection("skills", skillsBody),
	});
}

function fallbackSectionsInput(options: SystemPromptOptions): SystemSectionsInput {
	if (options.forceSystemPrompt !== undefined) {
		return { contextFiles: [], skills: [], projectContextSection: "", skillsSection: "" };
	}
	if (hostBuildSystemPromptSections !== undefined) {
		return preparedSectionsInput(options, hostBuildSystemPromptSections(options));
	}
	return fallbackSectionsOnLegacyHost(options);
}

function breakdownInput(
	ctx: CtxCommandContext,
	pi: ExtensionAPI,
	prepared: PreparedPrompt | undefined,
): { input: BreakdownInput; usePrepared: boolean } {
	const options = ctx.getSystemPromptOptions();
	const hiddenTools = options.hiddenTools ?? [];
	const excluded = excludedToolNames(pi, hiddenTools);
	const tools = activeTools(pi, hiddenTools);
	const usePrepared =
		prepared !== undefined && matchesPreparedPrompt(ctx, prepared, activeTools(pi));
	const systemSections =
		usePrepared && prepared.sections !== undefined
			? preparedSectionsInput(options, prepared.sections)
			: fallbackSectionsInput(options);
	const input: BreakdownInput = {
		systemPrompt: usePrepared ? prepared.text : ctx.getSystemPrompt(),
		...systemSections,
		tools: usePrepared ? prepared.tools.filter((tool) => !excluded.has(tool.name)) : tools,
		// Use Pi's model context after edits, summaries, and handoffs.
		// System checkpoints remain separate from the single prompt/tool accounting above.
		messages: ctx.sessionManager
			.buildSessionProjection()
			.messages.map((message) => Object.assign({}, message, { tokens: estimateTokens(message) })),
	};
	return { input, usePrepared };
}

function takeSnapshot(
	ctx: CtxCommandContext,
	pi: ExtensionAPI,
	prepared?: PreparedPrompt,
): Snapshot {
	const { input, usePrepared } = breakdownInput(ctx, pi, prepared);
	const breakdown = buildBreakdown(input);

	const usage = ctx.getContextUsage();
	return {
		breakdown,
		usage,
		modelId: sanitizeLabel(ctx.model?.id ?? "unknown model"),
		contextWindow: usage?.contextWindow ?? ctx.model?.contextWindow,
		promptSource: usePrepared ? "prepared" : "current",
	};
}

export default function register(pi: ExtensionAPI): void {
	let prepared: PreparedPrompt | undefined;
	// Run-only prompt additions disappear from getSystemPrompt() after settlement.
	// Keep only the observed prompt in memory; never write sensitive guidance to the session.
	pi.on("context_with_system", (event, ctx) => {
		const systemMessage = getCurrentSystemMessage(event.messages);
		prepared = {
			key: promptKey(ctx, activeTools(pi)),
			text: systemMessage !== undefined ? getSystemMessageText(systemMessage) : "",
			sections: systemMessage?.sections,
			tools: systemMessage?.toolsAdded ?? [],
			leaf: ctx.sessionManager.getLeafId(),
		};
	});
	pi.on("agent_settled", (_event, ctx) => {
		if (prepared && prepared.settledPrompt === undefined) {
			prepared.settledPrompt = ctx.getSystemPrompt();
		}
	});
	const clearPrompt = () => {
		prepared = undefined;
	};
	pi.on("session_start", clearPrompt);
	pi.on("session_tree", clearPrompt);
	pi.on("session_compact", clearPrompt);
	pi.on("model_select", clearPrompt);

	pi.registerCommand("ctx", {
		description: "Visual breakdown of what occupies the session context",
		handler: async (_args: string, ctx: CtxCommandContext): Promise<void> => {
			if (!ctx.hasUI) {
				if (ctx.mode === "print") {
					console.error("/ctx requires interactive mode");
				}
				return;
			}
			if (ctx.mode !== "tui") {
				ctx.ui.notify("/ctx requires interactive mode", "warning");
				return;
			}
			await ctx.ui.custom(
				(tui: OverlayTui, theme: OverlayTheme, keybindings: OverlayKeybindings, done) =>
					new CtxOverlay({
						snapshot: takeSnapshot(ctx, pi, prepared),
						tui,
						theme,
						keybindings,
						onClose: () => done(null),
						onRefresh: () => takeSnapshot(ctx, pi, prepared),
					}),
				{ overlay: true, overlayOptions: { width: "85%", maxHeight: "85%", anchor: "center" } },
			);
		},
	});
}
