# Changelog

## 0.3.2 - 2026-12-05

<!-- npm-release:unreleased:start -->
<!-- npm-release:unreleased:end -->

- docs: add archive notice pointing to active home (#58) ([aa51723](https://github.com/fitchmultz/pi-ctx-info/commit/aa51723418c2b60022a8e3c4571cec276fb4e326))

### What's Changed

- docs: add archive notice by @fitchmultz in https://github.com/fitchmultz/pi-ctx-info/pull/58

**Full Changelog**: https://github.com/fitchmultz/pi-ctx-info/compare/v0.3.1...v0.3.2

## 0.3.1 - 2026-12-04

- Publish as the public scoped npm package `@fitchmultz/pi-ctx-info`.
- Raise the tested Pi floor to 1.8.0 and qualify its exact native SDK/CLI cohort.
- Scroll the context overlay with the mouse wheel in fullscreen mode.
- Exclude hidden tools and non-invocable skills/context from the `/ctx` breakdown, and prefer host `buildSystemPromptSections` and `getCurrentSystemMessage` for system section sizing.

## 0.3.0 - 2026-10-01

- Require Pi 1.0.0 and qualify its exact native SDK/CLI cohort.
- Capture the canonical prepared system sections and tool declarations without rebuilding session context on every request.
- Keep full current-entry accounting and fresh model limits at explicit overlay refresh. Validate appends for retain-none boundary drafts before reusing a prepared prompt.
- Preserve approximate/unknown labels, keyboard controls, options, and narrow/fullscreen/regular rendering. Retire dropped fork-only usage-source and checkpoint assumptions.

## 0.2.0 - 2026-09-26

- Require Node.js 24.15 or later and official Pi 0.87.0 or later.
- Use Pi's own per-message token estimate, so message totals and the largest-entries list match Pi's accounting (including images).
- Develop with TypeScript 7 and npm 12.

## 0.1.1 - 2026-09-18

- Respect narrow TUI allocations, including resize, expanded view, and refresh.
- Include native context-window framing and handoffs without counting discarded history or duplicating the prompt/tool checkpoint.
- Retain observed per-run guidance in the system estimate after a request settles.
- Identify the prompt basis and distinguish native usage from estimated composition and free space.
