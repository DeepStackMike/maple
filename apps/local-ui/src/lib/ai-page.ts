// The AI page: the pure halves.
//
// Harbr's fork. The rows come from `@maple/query-engine/ch/harbr-ai`; this
// file reads and writes the state the URL carries (`service`, `agent`,
// `model`, `kind`, `q`, `view`, `sid`) and shapes rows for display.

import { AI_NONE, type AiCallKind, type AiDimension } from "@maple/query-engine/ch/harbr-ai"
import { hrefFor } from "./router"

export { AI_NONE }
export type { AiCallKind, AiDimension }

// ---------------------------------------------------------------------------
// URL state
// ---------------------------------------------------------------------------

export const AI_VIEWS = [
	{ key: "calls", label: "Calls" },
	{ key: "sessions", label: "Sessions" },
] as const

export type AiView = (typeof AI_VIEWS)[number]["key"]

/** `view=sessions`; anything else is the calls table, which carries no param. */
export function parseAiView(param: string | null): AiView {
	return param === "sessions" ? "sessions" : "calls"
}

export const AI_KINDS = [
	{ key: "llm", label: "LLM" },
	{ key: "tool", label: "Tools" },
	{ key: "all", label: "All" },
] as const satisfies ReadonlyArray<{ key: AiCallKind; label: string }>

/** `kind=tool` or `kind=all`; anything else is LLM calls, which carry no param. */
export function parseAiKind(param: string | null): AiCallKind {
	return param === "tool" || param === "all" ? param : "llm"
}

export interface AiFilters {
	readonly service: string | undefined
	readonly agent: string | undefined
	readonly model: string | undefined
}

/** The breakdown filters: `service` (the section links' shared one), `agent`, `model`. */
export function parseAiFilters(query: URLSearchParams): AiFilters {
	const read = (key: string) => query.get(key) || undefined
	return { service: read("service"), agent: read("agent"), model: read("model") }
}

/** The URL value a breakdown row filters on: the empty value is {@link AI_NONE}. */
export const filterValue = (name: string): string => (name === "" ? AI_NONE : name)

/** True when a breakdown row is the one the filter picked (`(none)` is the empty row). */
export const isPicked = (current: string | undefined, name: string): boolean =>
	current !== undefined && current === filterValue(name)

/** A click on a breakdown row: picks it, or clears the filter when it is already picked. */
export function toggleFilter(current: string | undefined, name: string): string | null {
	const value = filterValue(name)
	return current === value ? null : value
}

const NONE_LABEL = {
	service: "(no service)",
	agent: "(no agent)",
	model: "(no model)",
} as const satisfies Record<AiDimension, string>

/** A dimension value as shown; the empty one says what is missing. */
export function dimensionLabel(dimension: AiDimension, name: string): string {
	return name === "" || name === AI_NONE ? NONE_LABEL[dimension] : name
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

export interface TokenCounts {
	readonly tokens: number
	readonly inputTokens: number
	readonly cacheReadTokens: number
	readonly cacheWriteTokens: number
	readonly outputTokens: number
	readonly reasoningTokens: number
}

/** The prompt as sent: uncached input plus cache read plus cache write. */
export const promptTokens = (t: TokenCounts): number => t.inputTokens + t.cacheReadTokens + t.cacheWriteTokens

/** Share of the prompt served from cache; null with no prompt tokens. */
export function cacheHitShare(t: TokenCounts): number | null {
	const prompt = promptTokens(t)
	return prompt > 0 ? t.cacheReadTokens / prompt : null
}

/** One line for a tooltip: each part that is not zero. */
export function tokenBreakdownText(t: TokenCounts, format: (n: number) => string): string {
	const parts: Array<[string, number]> = [
		["input", t.inputTokens],
		["cache read", t.cacheReadTokens],
		["cache write", t.cacheWriteTokens],
		["output", t.outputTokens],
		["reasoning", t.reasoningTokens],
	]
	const shown = parts.filter(([, n]) => n > 0)
	return shown.length === 0
		? "No tokens recorded"
		: shown.map(([label, n]) => `${label} ${format(n)}`).join(" · ")
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

export interface AiCall {
	readonly isLlmCall: number
	readonly isToolCall: number
	readonly isError: number
	readonly model: string
	readonly toolName: string
	readonly agentName: string
	readonly errorType: string
	readonly statusMessage: string
	readonly failedToolCallResult: string
}

export type CallKindLabel = "LLM" | "Tool" | "Span"

export const callKind = (call: AiCall): CallKindLabel =>
	call.isLlmCall === 1 ? "LLM" : call.isToolCall === 1 ? "Tool" : "Span"

/** What the call was: the model for an LLM call, the tool for a tool call. */
export function callSubject(call: AiCall): string {
	if (call.isToolCall === 1) return call.toolName
	if (call.isLlmCall === 1) return call.model
	return call.model || call.toolName || call.agentName
}

export interface CallFailure {
	readonly type: string
	readonly message: string
	/** What the tool answered, for a failed tool call. */
	readonly toolResult: string
}

/** A failed call's error, or null when it did not fail. */
export function callFailure(call: AiCall): CallFailure | null {
	if (call.isError !== 1) return null
	return {
		type: call.errorType,
		message: call.statusMessage,
		toolResult: call.isToolCall === 1 ? call.failedToolCallResult : "",
	}
}

/** The trace view with this call's span selected. */
export function traceHref(traceId: string, spanId?: string): string {
	return hrefFor(
		`/traces/${encodeURIComponent(traceId)}`,
		spanId ? new URLSearchParams({ spanId }) : undefined,
	)
}

/** Rows per page of the calls and sessions tables. */
export const AI_PAGE_SIZE = 50

/** A page fetched one row long: the rows to show and whether there is more. */
export function splitPage<T>(rows: ReadonlyArray<T>, pageSize = AI_PAGE_SIZE) {
	return { rows: rows.slice(0, pageSize), hasMore: rows.length > pageSize }
}

/**
 * Pages of a list flattened, each key once. Keyset pages can still meet a row
 * twice when its sort key moves between fetches (a session active again).
 */
export function uniqueRows<T>(
	pages: ReadonlyArray<{ readonly rows: ReadonlyArray<T> }>,
	key: (row: T) => string,
): ReadonlyArray<T> {
	const seen = new Set<string>()
	const out: T[] = []
	for (const page of pages)
		for (const row of page.rows) {
			const k = key(row)
			if (seen.has(k)) continue
			seen.add(k)
			out.push(row)
		}
	return out
}
