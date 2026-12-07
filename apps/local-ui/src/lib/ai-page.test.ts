import { describe, expect, it } from "vitest"
import {
	AI_NONE,
	cacheHitShare,
	callFailure,
	callKind,
	callSubject,
	dimensionLabel,
	filterValue,
	isPicked,
	parseAiFilters,
	parseAiKind,
	parseAiView,
	promptTokens,
	splitPage,
	toggleFilter,
	tokenBreakdownText,
	traceHref,
	uniqueRows,
	type AiCall,
} from "./ai-page"
import { parseClickHouseDateTime } from "./time"

const tokens = {
	tokens: 51_105,
	inputTokens: 15,
	cacheReadTokens: 17_430,
	cacheWriteTokens: 30_111,
	outputTokens: 772,
	reasoningTokens: 2_777,
}

const call = (over: Partial<AiCall>): AiCall => ({
	isLlmCall: 0,
	isToolCall: 0,
	isError: 0,
	model: "",
	toolName: "",
	agentName: "",
	errorType: "",
	statusMessage: "",
	failedToolCallResult: "",
	...over,
})

describe("AI page URL state", () => {
	it("defaults to the calls view and LLM calls", () => {
		expect(parseAiView(null)).toBe("calls")
		expect(parseAiView("sessions")).toBe("sessions")
		expect(parseAiView("nope")).toBe("calls")
		expect(parseAiKind(null)).toBe("llm")
		expect(parseAiKind("tool")).toBe("tool")
		expect(parseAiKind("all")).toBe("all")
		expect(parseAiKind("x")).toBe("llm")
	})

	it("reads the filters, blank as unset", () => {
		expect(parseAiFilters(new URLSearchParams("service=gap-api&agent=&model=gpt"))).toEqual({
			service: "gap-api",
			agent: undefined,
			model: "gpt",
		})
	})

	it("picks a breakdown row, and clears it on a second click", () => {
		expect(toggleFilter(undefined, "Coral")).toBe("Coral")
		expect(toggleFilter("Coral", "Coral")).toBeNull()
		expect(toggleFilter("Coral", "judge")).toBe("judge")
		expect(filterValue("")).toBe(AI_NONE)
		expect(toggleFilter(undefined, "")).toBe(AI_NONE)
		expect(toggleFilter(AI_NONE, "")).toBeNull()
	})

	it("matches the picked row by its filter value, (none) as the empty row", () => {
		expect(isPicked(undefined, "")).toBe(false)
		expect(isPicked(AI_NONE, "")).toBe(true)
		expect(isPicked("Coral", "Coral")).toBe(true)
		// A real agent named like the label of the empty row is not the empty row.
		expect(isPicked(AI_NONE, "(no agent)")).toBe(false)
	})

	it("labels the empty value by what is missing", () => {
		expect(dimensionLabel("agent", "")).toBe("(no agent)")
		expect(dimensionLabel("model", AI_NONE)).toBe("(no model)")
		expect(dimensionLabel("service", "reef-agents")).toBe("reef-agents")
	})
})

describe("AI page tokens", () => {
	it("counts the prompt as uncached input plus cache read and write", () => {
		expect(promptTokens(tokens)).toBe(47_556)
		expect(cacheHitShare(tokens)).toBeCloseTo(17_430 / 47_556)
		expect(
			cacheHitShare({ ...tokens, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }),
		).toBeNull()
	})

	it("lists only the parts that are not zero", () => {
		expect(tokenBreakdownText({ ...tokens, reasoningTokens: 0 }, String)).toBe(
			"input 15 · cache read 17430 · cache write 30111 · output 772",
		)
		expect(
			tokenBreakdownText(
				{
					tokens: 0,
					inputTokens: 0,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
					outputTokens: 0,
					reasoningTokens: 0,
				},
				String,
			),
		).toBe("No tokens recorded")
	})
})

describe("AI page calls", () => {
	it("names the kind and subject of a call", () => {
		expect(callKind(call({ isLlmCall: 1 }))).toBe("LLM")
		expect(callKind(call({ isToolCall: 1 }))).toBe("Tool")
		expect(callKind(call({}))).toBe("Span")
		expect(callSubject(call({ isLlmCall: 1, model: "gpt-6-luna", agentName: "Coral" }))).toBe(
			"gpt-6-luna",
		)
		expect(callSubject(call({ isToolCall: 1, toolName: "get_solar", model: "m" }))).toBe("get_solar")
		expect(callSubject(call({ agentName: "Coral" }))).toBe("Coral")
	})

	it("carries a tool's failed result, and nothing for a call that did not fail", () => {
		expect(callFailure(call({ isLlmCall: 1, statusMessage: "boom" }))).toBeNull()
		expect(
			callFailure(
				call({
					isLlmCall: 1,
					isError: 1,
					errorType: "TimeoutError",
					statusMessage: "slow",
					failedToolCallResult: "x",
				}),
			),
		).toEqual({ type: "TimeoutError", message: "slow", toolResult: "" })
		expect(
			callFailure(call({ isToolCall: 1, isError: 1, failedToolCallResult: "404" }))?.toolResult,
		).toBe("404")
	})

	it("links to the trace with the span selected", () => {
		expect(traceHref("abc/1", "s1")).toBe("#/traces/abc%2F1?spanId=s1")
		expect(traceHref("abc")).toBe("#/traces/abc")
	})

	it("splits a page fetched one row long", () => {
		expect(splitPage([1, 2, 3], 2)).toEqual({ rows: [1, 2], hasMore: true })
		expect(splitPage([1, 2], 2)).toEqual({ rows: [1, 2], hasMore: false })
	})

	it("flattens pages with each key once", () => {
		const pages = [{ rows: [{ id: "a" }, { id: "b" }] }, { rows: [{ id: "b" }, { id: "c" }] }]
		expect(uniqueRows(pages, (row) => row.id).map((row) => row.id)).toEqual(["a", "b", "c"])
	})

	it("reads Maple's nanosecond timestamps as UTC", () => {
		expect(parseClickHouseDateTime("2026-12-07 16:34:49.487000000")).toBe(
			Date.UTC(2026, 11, 7, 16, 34, 49, 487),
		)
	})
})
