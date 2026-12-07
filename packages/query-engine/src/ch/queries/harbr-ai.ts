// The AI page: LLM calls, tool calls and agent sessions.
//
// Harbr's fork. Ideas from upstream MapleTechLabs/maple v0.6.4's hosted AI
// pages (`apps/web/src/native/pages/agent-sessions/`,
// `packages/query-engine-integrations/src/ai/{ai-sessions,ai-tools}.ts`), read
// against the one table Maple Local v0.6.3 stamps AI spans into
// (`packages/local-server/src/schema/local-schema.sql` at v0.6.3):
//
//   ai_trace_index   one row per span carrying `maple_ai.vendor.id`, ordered
//                    by (OrgId, Timestamp, TraceId), partitioned by day
//
// Every statement reads that table alone and bounds `Timestamp` by the window,
// so it prunes to the window's days and stays a short scan on single-threaded
// chDB. The table has no namespace, so the header's project arrives as its
// list of services.
//
// Plain SQL strings, as `harbr-service-tabs.ts`: the fork's datasource
// catalogue predates this table. Every input reaches the SQL through `lit()`
// or as a validated number, and every statement is one read-only SELECT with
// no table function and no SETTINGS.
//
// `harbrAiSampleQueries()` returns every statement here for a sample scope, so
// an upgrade test can run each one against a new Maple version.

import { Schema } from "effect"
import { CHNumber, CHNumberOrZero } from "../schema"
import { lit } from "./harbr-service-tabs"

export { lit }

// ---------------------------------------------------------------------------
// Scope
// ---------------------------------------------------------------------------

/** An empty dimension (no agent, no model) in a filter; never a real name. */
export const AI_NONE = "(none)"

export interface AiScope {
	/** `'YYYY-MM-DD HH:MM:SS'`, UTC, as the SPA's `TimeBounds` carry them. */
	readonly startTime: string
	readonly endTime: string
	/** The header's environment; `undefined` is every environment. `unknown` matches untagged rows. */
	readonly environment?: string | undefined
	/** The header project's services; `undefined` is no project, `[]` matches nothing. */
	readonly services?: ReadonlyArray<string> | undefined
	/** The page's own filters. {@link AI_NONE} matches the empty value. */
	readonly service?: string | undefined
	readonly agent?: string | undefined
	readonly model?: string | undefined
}

/** One statement and the schema of the rows it returns. */
export interface AiQuery<A> {
	readonly name: string
	readonly sql: string
	readonly rowSchema: Schema.Codec<A, any>
}

const ORG = "'local'"
const UNKNOWN_ENVIRONMENT = "unknown"
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/
/** A `Timestamp` as `toString()` writes it: up to nine fractional digits. */
const DATETIME64_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,9})?$/

function dateTimeLit(value: string): string {
	const match = DATETIME_RE.exec(value)
	if (!match) throw new Error(`Not a ClickHouse DateTime: ${value}`)
	return `toDateTime(${lit(match[0].replace("T", " "))})`
}

function dateTime64Lit(value: string): string {
	if (!DATETIME64_RE.test(value)) throw new Error(`Not a ClickHouse DateTime64: ${value}`)
	return `toDateTime64(${lit(value)}, 9)`
}

const clampInt = (value: number | undefined, fallback: number, min: number, max: number) => {
	const n = Math.round(value ?? fallback)
	return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

const and = (conditions: ReadonlyArray<string | undefined>) =>
	conditions.filter((c): c is string => c !== undefined && c !== "").join("\n  AND ")

const eq = (column: string, value: string | undefined): string | undefined =>
	value === undefined ? undefined : `${column} = ${lit(value === AI_NONE ? "" : value)}`

export type AiDimension = "service" | "agent" | "model"

/**
 * The window, org, environment, project and the page's filters, less `drop`
 * (a breakdown leaves out its own dimension, so the other values stay listed).
 */
function scopeConditions(scope: AiScope, drop?: AiDimension): ReadonlyArray<string | undefined> {
	return [
		`OrgId = ${ORG}`,
		`Timestamp >= ${dateTimeLit(scope.startTime)}`,
		`Timestamp <= ${dateTimeLit(scope.endTime)}`,
		scope.environment === undefined
			? undefined
			: `coalesce(nullIf(DeploymentEnv, ''), ${lit(UNKNOWN_ENVIRONMENT)}) = ${lit(scope.environment)}`,
		scope.services === undefined
			? undefined
			: scope.services.length === 0
				? "0"
				: `ServiceName IN (${scope.services.map(lit).join(", ")})`,
		drop === "service" ? undefined : eq("ServiceName", scope.service),
		drop === "agent" ? undefined : eq("AgentName", scope.agent),
		drop === "model" ? undefined : eq("Model", scope.model),
		// Only LLM calls name a model: `(none)` must not pull in tool and agent spans.
		drop === "model" || scope.model === undefined ? undefined : "IsLlmCall = 1",
	]
}

/** The header's scope only (window, org, environment, project): what a session reads whole under. */
const headerScope = (scope: AiScope): AiScope => ({
	startTime: scope.startTime,
	endTime: scope.endTime,
	environment: scope.environment,
	services: scope.services,
})

/** Every word must appear in the agent, model or tool name, case-insensitively. */
function searchCondition(search: string | undefined): string | undefined {
	const words = (search ?? "").split(/\s+/).filter(Boolean).slice(0, 8)
	if (words.length === 0) return undefined
	return words
		.map(
			(word) =>
				`positionCaseInsensitiveUTF8(concat(AgentName, ' ', Model, ' ', ToolName), ${lit(word)}) > 0`,
		)
		.join(" AND ")
}

export type AiCallKind = "llm" | "tool" | "all"

const kindCondition = (kind: AiCallKind): string | undefined =>
	kind === "llm" ? "IsLlmCall = 1" : kind === "tool" ? "IsToolCall = 1" : undefined

/** A call is an LLM call or a tool call; an agent or workflow span is neither. */
const IS_CALL = "(IsLlmCall = 1 OR IsToolCall = 1)"

/**
 * Prompt tokens are input (uncached) + cache read + cache write; `Tokens` adds
 * output and reasoning. Summed over LLM and tool calls only, so a rollup a
 * framework stamps on a parent agent span never counts twice against the
 * breakdowns, which read calls alone.
 */
const TOKEN_MEASURES = [
	"Tokens",
	"InputTokens",
	"CacheReadTokens",
	"CacheWriteTokens",
	"OutputTokens",
	"ReasoningTokens",
	"Cost",
]
	.map((column) => `sumIf(${column}, ${IS_CALL}) AS ${column.charAt(0).toLowerCase()}${column.slice(1)}`)
	.join(",\n  ")

const tokenFields = {
	tokens: CHNumber,
	inputTokens: CHNumber,
	cacheReadTokens: CHNumber,
	cacheWriteTokens: CHNumber,
	outputTokens: CHNumber,
	reasoningTokens: CHNumber,
	cost: CHNumber,
}

// ---------------------------------------------------------------------------
// KPI strip
// ---------------------------------------------------------------------------

export const aiSummaryRowSchema = Schema.Struct({
	spans: CHNumber,
	llmCalls: CHNumber,
	toolCalls: CHNumber,
	/** Errors on LLM and tool calls; `errorRate` divides them by the calls. */
	callErrors: CHNumber,
	llmErrors: CHNumber,
	toolErrors: CHNumber,
	errorRate: CHNumber,
	...tokenFields,
	p50LlmMs: CHNumberOrZero,
	p95LlmMs: CHNumberOrZero,
})
export type AiSummaryRow = typeof aiSummaryRowSchema.Type

export function aiSummaryQuery(scope: AiScope): AiQuery<AiSummaryRow> {
	return {
		name: "aiSummary",
		rowSchema: aiSummaryRowSchema,
		sql: `SELECT count() AS spans,
  countIf(IsLlmCall = 1) AS llmCalls,
  countIf(IsToolCall = 1) AS toolCalls,
  countIf(IsError = 1 AND ${IS_CALL}) AS callErrors,
  countIf(IsError = 1 AND IsLlmCall = 1) AS llmErrors,
  countIf(IsError = 1 AND IsToolCall = 1) AS toolErrors,
  if(countIf(${IS_CALL}) > 0, countIf(IsError = 1 AND ${IS_CALL}) / countIf(${IS_CALL}), 0) AS errorRate,
  ${TOKEN_MEASURES},
  if(countIf(IsLlmCall = 1) > 0, arrayElement(quantilesIf(0.5, 0.95)(Duration, IsLlmCall = 1), 1) / 1000000, 0) AS p50LlmMs,
  if(countIf(IsLlmCall = 1) > 0, arrayElement(quantilesIf(0.5, 0.95)(Duration, IsLlmCall = 1), 2) / 1000000, 0) AS p95LlmMs
FROM ai_trace_index
WHERE ${and(scopeConditions(scope))}`,
	}
}

// ---------------------------------------------------------------------------
// Breakdowns: by service, agent or model
// ---------------------------------------------------------------------------

export const aiBreakdownRowSchema = Schema.Struct({
	/** The service, agent or model; `''` when the span carries none. */
	name: Schema.String,
	llmCalls: CHNumber,
	toolCalls: CHNumber,
	callErrors: CHNumber,
	...tokenFields,
	p95LlmMs: CHNumberOrZero,
})
export type AiBreakdownRow = typeof aiBreakdownRowSchema.Type

const DIMENSION_COLUMN = {
	service: "ServiceName",
	agent: "AgentName",
	model: "Model",
} as const satisfies Record<AiDimension, string>

/**
 * Calls, tokens, errors and LLM p95 per value of one dimension, under every
 * filter but that dimension's own. Agent and model rows count calls only (an
 * agent's own run span is not a call); the model breakdown is LLM calls, the
 * only calls that name one. Spans that are neither call are left out, so a
 * service with only agent spans in the window has no row.
 */
export function aiBreakdownQuery(
	scope: AiScope,
	dimension: AiDimension,
	opts: { readonly limit?: number } = {},
): AiQuery<AiBreakdownRow> {
	const column = DIMENSION_COLUMN[dimension]
	return {
		name: `aiBreakdown.${dimension}`,
		rowSchema: aiBreakdownRowSchema,
		sql: `SELECT ${column} AS name,
  countIf(IsLlmCall = 1) AS llmCalls,
  countIf(IsToolCall = 1) AS toolCalls,
  countIf(IsError = 1) AS callErrors,
  ${TOKEN_MEASURES},
  if(countIf(IsLlmCall = 1) > 0, quantileIf(0.95)(Duration, IsLlmCall = 1) / 1000000, 0) AS p95LlmMs
FROM ai_trace_index
WHERE ${and([...scopeConditions(scope, dimension), dimension === "model" ? "IsLlmCall = 1" : IS_CALL])}
GROUP BY name
ORDER BY llmCalls + toolCalls DESC, name ASC
LIMIT ${clampInt(opts.limit, 50, 1, 500)}`,
	}
}

// ---------------------------------------------------------------------------
// Calls: one row per span, newest first, keyset-paged on (Timestamp, SpanId)
// ---------------------------------------------------------------------------

export const aiCallRowSchema = Schema.Struct({
	/** `Timestamp` verbatim, nanoseconds: the keyset cursor. */
	timestamp: Schema.String,
	timestampMs: CHNumber,
	traceId: Schema.String,
	spanId: Schema.String,
	parentSpanId: Schema.String,
	sessionId: Schema.String,
	serviceName: Schema.String,
	deploymentEnv: Schema.String,
	vendorId: Schema.String,
	agentName: Schema.String,
	model: Schema.String,
	toolName: Schema.String,
	isLlmCall: CHNumber,
	isToolCall: CHNumber,
	isError: CHNumber,
	durationMs: CHNumber,
	...tokenFields,
	errorType: Schema.String,
	statusMessage: Schema.String,
	toolDescription: Schema.String,
	failedToolCallResult: Schema.String,
})
export type AiCallRow = typeof aiCallRowSchema.Type

export interface AiCallCursor {
	readonly timestamp: string
	readonly spanId: string
}

const CALL_COLUMNS = `toString(Timestamp) AS timestamp,
  toUnixTimestamp64Milli(Timestamp) AS timestampMs,
  TraceId AS traceId,
  SpanId AS spanId,
  ParentSpanId AS parentSpanId,
  SessionId AS sessionId,
  ServiceName AS serviceName,
  DeploymentEnv AS deploymentEnv,
  VendorId AS vendorId,
  AgentName AS agentName,
  Model AS model,
  ToolName AS toolName,
  IsLlmCall AS isLlmCall,
  IsToolCall AS isToolCall,
  IsError AS isError,
  Duration / 1000000 AS durationMs,
  Tokens AS tokens,
  InputTokens AS inputTokens,
  CacheReadTokens AS cacheReadTokens,
  CacheWriteTokens AS cacheWriteTokens,
  OutputTokens AS outputTokens,
  ReasoningTokens AS reasoningTokens,
  Cost AS cost,
  ErrorType AS errorType,
  StatusMessage AS statusMessage,
  leftUTF8(ToolDescription, 400) AS toolDescription,
  leftUTF8(FailedToolCallResult, 2000) AS failedToolCallResult`

/**
 * Calls newest first. `kind` picks LLM calls, tool calls or every AI span
 * (agent and workflow spans included). Pass the last row of a page as
 * `cursor` for the next; ask for one row more than a page to know there is one.
 */
export function aiCallsQuery(
	scope: AiScope,
	opts: {
		readonly kind?: AiCallKind
		readonly search?: string
		readonly cursor?: AiCallCursor
		readonly limit?: number
	} = {},
): AiQuery<AiCallRow> {
	const cursor = opts.cursor
		? `(Timestamp, SpanId) < (${dateTime64Lit(opts.cursor.timestamp)}, ${lit(opts.cursor.spanId)})`
		: undefined
	return {
		name: "aiCalls",
		rowSchema: aiCallRowSchema,
		sql: `SELECT ${CALL_COLUMNS}
FROM ai_trace_index
WHERE ${and([...scopeConditions(scope), kindCondition(opts.kind ?? "llm"), searchCondition(opts.search), cursor])}
ORDER BY Timestamp DESC, SpanId DESC
LIMIT ${clampInt(opts.limit, 51, 1, 501)}`,
	}
}

// ---------------------------------------------------------------------------
// Sessions: resolved per trace, as upstream v0.6.4's `ai-sessions.ts` does
//
// A framework stamps `maple_ai.session.id` on the spans that own a turn, not
// on every span it fans out to, and a caller's root span (a mobile app's, say)
// often carries none. So a trace belongs to the session any of its AI spans
// names, and then every AI span of that trace is part of the session. Traces
// that name no session are not sessions here (upstream lists them as
// `trace:<id>`; the calls table already shows them). Each read resolves the
// traces inside the window and under the header's scope, so it stays bounded.
// ---------------------------------------------------------------------------

/** The traces in scope that name a session, each with the session it names (the least, if several). */
function traceSessionsSql(scope: AiScope): string {
	return `SELECT TraceId AS traceId, minIf(SessionId, SessionId != '') AS resolvedSessionId
  FROM ai_trace_index
  WHERE ${and(scopeConditions(headerScope(scope)))}
  GROUP BY traceId
  HAVING resolvedSessionId != ''`
}

export const aiSessionRowSchema = Schema.Struct({
	sessionId: Schema.String,
	traceCount: CHNumber,
	firstTimestampMs: CHNumber,
	lastTimestampMs: CHNumber,
	services: Schema.Array(Schema.String),
	agents: Schema.Array(Schema.String),
	models: Schema.Array(Schema.String),
	spans: CHNumber,
	llmCalls: CHNumber,
	toolCalls: CHNumber,
	callErrors: CHNumber,
	...tokenFields,
})
export type AiSessionRow = typeof aiSessionRowSchema.Type

/** The last row of a sessions page: the keyset the next page continues after. */
export interface AiSessionCursor {
	readonly lastTimestampMs: number
	readonly sessionId: string
}

/**
 * Sessions with a span in the window, most recently active first; first and
 * last are the session's spans within the window. A session counts when any
 * of its spans matches the filters and search, and is then summed over those
 * spans. Keyset-paged on (last activity, session id); ask for one row more
 * than a page to know there is one.
 */
export function aiSessionsQuery(
	scope: AiScope,
	opts: { readonly search?: string; readonly cursor?: AiSessionCursor; readonly limit?: number } = {},
): AiQuery<AiSessionRow> {
	const cursor = opts.cursor
	if (cursor && !Number.isFinite(cursor.lastTimestampMs)) throw new Error("Not a timestamp")
	const last = cursor ? Math.round(cursor.lastTimestampMs) : 0
	return {
		name: "aiSessions",
		rowSchema: aiSessionRowSchema,
		sql: `SELECT t.resolvedSessionId AS sessionId,
  uniqExact(s.TraceId) AS traceCount,
  toUnixTimestamp64Milli(min(s.Timestamp)) AS firstTimestampMs,
  toUnixTimestamp64Milli(max(s.Timestamp)) AS lastTimestampMs,
  arraySort(groupUniqArrayIf(10)(ServiceName, ServiceName != '')) AS services,
  arraySort(groupUniqArrayIf(10)(AgentName, AgentName != '')) AS agents,
  arraySort(groupUniqArrayIf(10)(Model, Model != '')) AS models,
  count() AS spans,
  countIf(IsLlmCall = 1) AS llmCalls,
  countIf(IsToolCall = 1) AS toolCalls,
  countIf(IsError = 1 AND ${IS_CALL}) AS callErrors,
  ${TOKEN_MEASURES}
FROM ai_trace_index AS s
INNER JOIN (
  ${traceSessionsSql(scope)}
) AS t ON t.traceId = s.TraceId
WHERE ${and([...scopeConditions(scope), searchCondition(opts.search)])}
GROUP BY sessionId${
			cursor
				? `
HAVING lastTimestampMs < ${last} OR (lastTimestampMs = ${last} AND sessionId > ${lit(cursor.sessionId)})`
				: ""
		}
ORDER BY lastTimestampMs DESC, sessionId ASC
LIMIT ${clampInt(opts.limit, 51, 1, 501)}`,
	}
}

export type AiSessionSpans = "calls" | "all"

/**
 * One session's spans in order, every trace that resolves to it: its LLM and
 * tool calls, or with `spans: "all"` its agent and workflow spans too (a
 * session from a framework that marks no calls has only those). Under the
 * header's window, environment and project, but not the page's service, agent
 * and model filters, so the session reads whole. Ask for one row more than
 * `limit` shows to know it was cut.
 */
export function aiSessionCallsQuery(
	scope: AiScope,
	sessionId: string,
	opts: { readonly spans?: AiSessionSpans; readonly limit?: number } = {},
): AiQuery<AiCallRow> {
	const spans = opts.spans ?? "calls"
	return {
		name: spans === "all" ? "aiSessionCalls.all" : "aiSessionCalls",
		rowSchema: aiCallRowSchema,
		sql: `SELECT ${CALL_COLUMNS}
FROM ai_trace_index
WHERE ${and([
			...scopeConditions(headerScope(scope)),
			`TraceId IN (
  SELECT traceId FROM (
    ${traceSessionsSql(scope).replaceAll("\n", "\n  ")}
  )
  WHERE resolvedSessionId = ${lit(sessionId)}
)`,
			spans === "calls" ? IS_CALL : undefined,
		])}
ORDER BY Timestamp ASC, SpanId ASC
LIMIT ${clampInt(opts.limit, 501, 1, 2001)}`,
	}
}

// ---------------------------------------------------------------------------
// For the upgrade test
// ---------------------------------------------------------------------------

/** One statement of the sample set, with the schema its rows decode with. */
export interface AiSampleQuery {
	readonly name: string
	readonly sql: string
	readonly rowSchema: Schema.Codec<unknown, any>
}

export interface AiSample extends Partial<AiScope> {
	/** The session the session-calls statement reads. */
	readonly sessionId?: string
}

/**
 * Every statement this module sends, for a sample scope. The harbr-apps-maple
 * upgrade test runs each against a new Maple version before it is deployed and
 * decodes the rows with `rowSchema`: a dropped column, a function the new
 * engine lacks, or a column that changed type fails there rather than on the
 * page.
 */
export function harbrAiSampleQueries(sample: AiSample = {}): ReadonlyArray<AiSampleQuery> {
	const { sessionId = "sample-session", ...overrides } = sample
	const scope: AiScope = {
		startTime: "2026-12-01 10:17:23",
		endTime: "2026-12-07 15:42:10",
		environment: "production",
		...overrides,
	}
	// The page's filters at once, under a project's services: every condition the builders write.
	const filtered: AiScope = {
		...scope,
		services: scope.services ?? ["reef-agents", "reef-mobile"],
		service: "reef-agents",
		agent: "Coral",
		model: "gpt-6-luna",
	}
	const named = (suffix: string, query: AiQuery<any>): AiQuery<any> => ({
		...query,
		name: `${query.name}.${suffix}`,
	})
	const queries: ReadonlyArray<AiQuery<any>> = [
		aiSummaryQuery(scope),
		named("filtered", aiSummaryQuery(filtered)),
		aiBreakdownQuery(scope, "service"),
		aiBreakdownQuery(scope, "agent"),
		aiBreakdownQuery(scope, "model"),
		named("llm", aiCallsQuery(scope, { kind: "llm" })),
		named("tool", aiCallsQuery(scope, { kind: "tool" })),
		named(
			"all.filtered.searchCursor",
			aiCallsQuery(filtered, {
				kind: "all",
				search: "gpt",
				cursor: { timestamp: "2026-12-07 15:00:00.123456789", spanId: "ffffffffffffffff" },
			}),
		),
		aiSessionsQuery(scope),
		named(
			"filtered.searchCursor",
			aiSessionsQuery(filtered, {
				search: "luna",
				cursor: { lastTimestampMs: 1796661289487, sessionId: "00000000" },
			}),
		),
		aiSessionCallsQuery(scope, sessionId),
		aiSessionCallsQuery(filtered, sessionId, { spans: "all" }),
	]
	return queries.map(({ name, sql, rowSchema }) => ({ name, sql, rowSchema }))
}
