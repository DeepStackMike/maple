import { describe, expect, it } from "@effect/vitest"
import { Schema } from "effect"
import {
	AI_NONE,
	aiBreakdownQuery,
	aiCallRowSchema,
	aiCallsQuery,
	aiSessionCallsQuery,
	aiSessionsQuery,
	aiSummaryQuery,
	harbrAiSampleQueries,
	type AiScope,
} from "./harbr-ai"

// Maple's query guard refuses table functions, and the UI proxy passes one read-only statement.
const GUARD =
	/\b(?:file|url|s3|remote|input|format|hdfs|mysql|postgresql|cluster|numbers)\s*\(|;|\bSETTINGS\b/i
const WRITE = /\b(?:INSERT|ALTER|DROP|CREATE|TRUNCATE|OPTIMIZE|DELETE\s+FROM|SYSTEM)\b/

const scope: AiScope = {
	startTime: "2026-12-01 10:17:23",
	endTime: "2026-12-07 15:42:10",
	environment: "production",
}

describe("harbr AI page", () => {
	it("lists every statement, each one read-only SELECT with no table function", () => {
		const queries = harbrAiSampleQueries()
		expect(queries.map((q) => q.name)).toEqual([
			"aiSummary",
			"aiSummary.filtered",
			"aiBreakdown.service",
			"aiBreakdown.agent",
			"aiBreakdown.model",
			"aiCalls.llm",
			"aiCalls.tool",
			"aiCalls.all.filtered.searchCursor",
			"aiSessions",
			"aiSessions.filtered.searchCursor",
			"aiSessionCalls",
			"aiSessionCalls.all",
		])
		expect(new Set(queries.map((q) => q.name)).size).toBe(queries.length)
		expect(queries.some((q) => q.sql.includes("ServiceName IN ("))).toBe(true)
		for (const { name, sql } of queries) {
			expect(sql.trimStart().startsWith("SELECT"), name).toBe(true)
			expect(GUARD.test(sql), name).toBe(false)
			expect(WRITE.test(sql), name).toBe(false)
			expect(sql, name).toContain("FROM ai_trace_index")
		}
	})

	it("bounds every statement by the window and the org", () => {
		for (const { name, sql } of harbrAiSampleQueries()) {
			expect(sql, name).toContain("OrgId = 'local'")
			expect(sql, name).toContain("Timestamp >= toDateTime('2026-12-01 10:17:23')")
			expect(sql, name).toContain("Timestamp <= toDateTime('2026-12-07 15:42:10')")
		}
	})

	it("quotes every input as a ClickHouse literal", () => {
		const { sql } = aiCallsQuery(
			{ ...scope, service: "x' OR 1=1 --", agent: "a\\b", model: "m'", services: ["p'q"] },
			{ search: "it's" },
		)
		expect(sql).toContain("ServiceName = 'x\\' OR 1=1 --'")
		expect(sql).toContain("AgentName = 'a\\\\b'")
		expect(sql).toContain("Model = 'm\\''")
		expect(sql).toContain("ServiceName IN ('p\\'q')")
		expect(sql).toContain("concat(AgentName, ' ', Model, ' ', ToolName), 'it\\'s') > 0")
		expect(aiSessionCallsQuery(scope, "s'1").sql).toContain("SessionId = 's\\'1'")
	})

	it("refuses a bound or cursor that is not a DateTime", () => {
		expect(() => aiSummaryQuery({ ...scope, startTime: "now() --" })).toThrow()
		expect(() => aiCallsQuery(scope, { cursor: { timestamp: "1 OR 1", spanId: "a" } })).toThrow()
	})

	it("reads (none) as the empty value and an empty project as nothing", () => {
		const { sql } = aiSummaryQuery({ ...scope, agent: AI_NONE, services: [] })
		expect(sql).toContain("AgentName = ''")
		expect(sql).toMatch(/AND 0\b/)
		expect(aiSummaryQuery({ ...scope, environment: undefined }).sql).not.toContain("DeploymentEnv")
		expect(aiSummaryQuery({ ...scope, environment: "unknown" }).sql).toContain(
			"coalesce(nullIf(DeploymentEnv, ''), 'unknown') = 'unknown'",
		)
	})

	it("drops a breakdown's own filter and keeps the others", () => {
		const filtered = { ...scope, service: "gap-api", agent: "Coral", model: "gpt" }
		const byService = aiBreakdownQuery(filtered, "service").sql
		expect(byService).not.toContain("ServiceName = 'gap-api'")
		expect(byService).toContain("AgentName = 'Coral'")
		expect(byService).toContain("Model = 'gpt'")
		const byModel = aiBreakdownQuery(filtered, "model").sql
		expect(byModel).toContain("ServiceName = 'gap-api'")
		expect(byModel).not.toContain("Model = 'gpt'")
		expect(byModel).toContain("IsLlmCall = 1")
		expect(aiBreakdownQuery(filtered, "agent").sql).toContain("(IsLlmCall = 1 OR IsToolCall = 1)")
	})

	it("picks calls by kind and pages on (Timestamp, SpanId)", () => {
		expect(aiCallsQuery(scope).sql).toContain("IsLlmCall = 1")
		expect(aiCallsQuery(scope, { kind: "tool" }).sql).toContain("IsToolCall = 1")
		const all = aiCallsQuery(scope, { kind: "all" }).sql
		expect(all).not.toContain("IsLlmCall = 1\n")
		expect(all).not.toMatch(/AND IsToolCall = 1/)
		const page = aiCallsQuery(scope, {
			cursor: { timestamp: "2026-12-07 15:00:00.123456789", spanId: "abc" },
			limit: 51,
		}).sql
		expect(page).toContain(
			"(Timestamp, SpanId) < (toDateTime64('2026-12-07 15:00:00.123456789', 9), 'abc')",
		)
		expect(page).toContain("ORDER BY Timestamp DESC, SpanId DESC")
		expect(page).toContain("LIMIT 51")
	})

	it("clamps limits and offsets", () => {
		expect(aiCallsQuery(scope, { limit: 99_999 }).sql).toContain("LIMIT 501")
		expect(aiSessionsQuery(scope, { limit: Number.NaN }).sql).toContain("LIMIT 51")
		expect(aiBreakdownQuery(scope, "agent", { limit: 0 }).sql).toContain("LIMIT 1")
	})

	it("makes any model filter, (none) included, an LLM-call filter", () => {
		expect(aiSummaryQuery({ ...scope, model: AI_NONE }).sql).toMatch(/Model = ''\n  AND IsLlmCall = 1/)
		expect(aiCallsQuery({ ...scope, model: "gpt" }, { kind: "all" }).sql).toContain("IsLlmCall = 1")
		expect(aiSummaryQuery(scope).sql).not.toMatch(/\n  AND IsLlmCall = 1/)
	})

	it("sums tokens over calls only", () => {
		const { sql } = aiSummaryQuery(scope)
		expect(sql).toContain("sumIf(Tokens, (IsLlmCall = 1 OR IsToolCall = 1)) AS tokens")
		expect(sql).toContain("sumIf(CacheReadTokens, (IsLlmCall = 1 OR IsToolCall = 1)) AS cacheReadTokens")
		expect(sql).not.toMatch(/\bsum\(/)
	})

	it("resolves sessions per trace under the header's scope only, keyset-paged", () => {
		const filtered = { ...scope, services: ["reef-agents"], service: "reef-agents", agent: "Coral" }
		const { sql } = aiSessionsQuery(filtered, {
			cursor: { lastTimestampMs: 1796661289487, sessionId: "s'1" },
		})
		const inner = sql.slice(sql.indexOf("INNER JOIN"), sql.indexOf(") AS t ON"))
		expect(inner).toContain("minIf(SessionId, SessionId != '') AS resolvedSessionId")
		expect(inner).toContain("ServiceName IN ('reef-agents')")
		expect(inner).not.toContain("AgentName = 'Coral'")
		expect(sql.slice(sql.indexOf(") AS t ON"))).toContain("AgentName = 'Coral'")
		expect(sql).toContain(
			"HAVING lastTimestampMs < 1796661289487 OR (lastTimestampMs = 1796661289487 AND sessionId > 's\\'1')",
		)
		expect(() =>
			aiSessionsQuery(scope, { cursor: { lastTimestampMs: Number.NaN, sessionId: "a" } }),
		).toThrow()
	})

	it("reads a session whole under the header's scope, calls or every span", () => {
		const filtered = {
			...scope,
			services: ["reef-agents"],
			service: "reef-agents",
			agent: "Coral",
			model: "m",
		}
		const calls = aiSessionCallsQuery(filtered, "s1").sql
		expect(calls).toContain("ServiceName IN ('reef-agents')")
		expect(calls).toContain("coalesce(nullIf(DeploymentEnv, ''), 'unknown') = 'production'")
		expect(calls).not.toContain("AgentName = 'Coral'")
		expect(calls).not.toContain("Model = 'm'")
		expect(calls).toContain("WHERE resolvedSessionId = 's1'")
		expect(calls).toContain("(IsLlmCall = 1 OR IsToolCall = 1)\nORDER BY")
		const all = aiSessionCallsQuery(filtered, "s1", { spans: "all", limit: 101 }).sql
		expect(all).not.toContain("(IsLlmCall = 1 OR IsToolCall = 1)\nORDER BY")
		expect(all).toContain("LIMIT 101")
	})

	it("decodes a call row as Maple returns it", () => {
		const row = Schema.decodeUnknownSync(aiCallRowSchema)({
			timestamp: "2026-12-07 16:34:49.487000000",
			timestampMs: "1796661289487",
			traceId: "t",
			spanId: "s",
			parentSpanId: "p",
			sessionId: "",
			serviceName: "reef-agents",
			deploymentEnv: "production",
			vendorId: "maple",
			agentName: "Coral",
			model: "gpt-6-luna",
			toolName: "",
			isLlmCall: 1,
			isToolCall: 0,
			isError: 0,
			durationMs: 1234.5,
			tokens: 10,
			inputTokens: 1,
			cacheReadTokens: 2,
			cacheWriteTokens: 3,
			outputTokens: 3,
			reasoningTokens: 1,
			cost: 0,
			errorType: "",
			statusMessage: "",
			toolDescription: "",
			failedToolCallResult: "",
		})
		expect(row.timestampMs).toBe(1796661289487)
	})
})
