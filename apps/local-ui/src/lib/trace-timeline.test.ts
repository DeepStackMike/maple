import { describe, expect, it } from "vitest"
import { SpanId, TraceId } from "@maple/domain"
import type { SpanNode } from "@maple/ui/lib/types"
import { timelineLogs, timelineSpans } from "./trace-timeline"

const node = (
	spanId: string,
	startTime: string,
	durationMs: number,
	children: SpanNode[] = [],
	depth = 0,
): SpanNode => ({
	traceId: TraceId.make("0123456789abcdef0123456789abcdef"),
	spanId: SpanId.make(spanId),
	parentSpanId: "",
	spanName: spanId,
	serviceName: "svc",
	spanKind: "Server",
	durationMs,
	startTime,
	statusCode: spanId === "err" ? "Error" : "Ok",
	statusMessage: "",
	spanAttributes: {},
	resourceAttributes: {},
	children,
	depth,
})

describe("timelineSpans", () => {
	it("places spans on the trace clock in tree order, capped", () => {
		const root = node("root", "2026-12-07T12:00:00.000Z", 1000, [
			node("child", "2026-12-07T12:00:00.500Z", 250, [], 1),
			node("err", "2026-12-07T12:00:00.900Z", 0.001, [], 1),
		])
		const { spans, hidden } = timelineSpans([root], "2026-12-07T12:00:00.000Z", 1000)
		expect(spans.map((s) => [s.spanId, s.leftPct, s.widthPct])).toEqual([
			["root", 0, 100],
			["child", 50, 25],
			["err", 90, 0.75],
		])
		expect(spans[2]?.isError).toBe(true)
		expect(hidden).toBe(0)
		expect(timelineSpans([root], "2026-12-07T12:00:00.000Z", 1000, 2).hidden).toBe(1)
	})
})

describe("timelineSpans clock skew", () => {
	it("shifts a span by its clockSkewMs", () => {
		const child = { ...node("child", "2026-12-07T12:00:00.100Z", 100, [], 1), clockSkewMs: 400 }
		const root = node("root", "2026-12-07T12:00:00.000Z", 1000, [child])
		const { spans } = timelineSpans([root], "2026-12-07T12:00:00.000Z", 1000)
		expect(spans[1]?.offsetMs).toBe(500)
	})
})

describe("timelineLogs", () => {
	it("offsets logs from the trace start and marks span changes", () => {
		const logs = [
			{ timestamp: "2026-12-07 12:00:00.100000000", spanId: "a" },
			{ timestamp: "2026-12-07 12:00:00.200000000", spanId: "a" },
			{ timestamp: "2026-12-07 12:00:00.300000000", spanId: "b" },
		]
		expect(timelineLogs(logs, "2026-12-07T12:00:00.000Z")).toEqual([
			{ offsetMs: 100, spanBoundary: null },
			{ offsetMs: 200, spanBoundary: null },
			{ offsetMs: 300, spanBoundary: "b" },
		])
	})

	it("falls back to the first log when the trace start is unknown, keeping skew negative", () => {
		const logs = [
			{ timestamp: "2026-12-07 12:00:01.000000000", spanId: "" },
			{ timestamp: "2026-12-07 12:00:00.500000000", spanId: "" },
		]
		expect(timelineLogs(logs, undefined).map((l) => l.offsetMs)).toEqual([0, -500])
	})
})
