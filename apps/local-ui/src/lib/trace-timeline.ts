// Harbr: the log sheet's trace timeline, as data. The spans of the log's trace
// as bars on the trace's clock, and the trace's logs at their offsets with the
// span they were written in, after upstream v0.6.3 `LogSheetView.ts`
// (`TimelineRows`).

import type { SpanNode } from "@maple/ui/lib/types"
import { parseClickHouseDateTime } from "./time"

/** Spans drawn before "N more": a sheet is not the trace page. */
export const TIMELINE_SPAN_LIMIT = 40

export interface TimelineSpan {
	readonly spanId: string
	readonly spanName: string
	readonly serviceName: string
	readonly depth: number
	readonly isError: boolean
	/** Percent of the trace from its start, and of its length. */
	readonly leftPct: number
	readonly widthPct: number
	readonly offsetMs: number
	readonly durationMs: number
}

export interface TimelineLog {
	readonly offsetMs: number
	/** Set on the first log of a run in a different span than the one before it. */
	readonly spanBoundary: string | null
}

const spanStartMs = (span: Pick<SpanNode, "startTime">) => {
	const ms = new Date(span.startTime).getTime()
	return Number.isFinite(ms) ? ms : (parseClickHouseDateTime(span.startTime) ?? Number.NaN)
}

/** The spans in tree order (parents before children), capped, as bars on the trace's clock. */
export function timelineSpans(
	roots: ReadonlyArray<SpanNode>,
	traceStartTime: string,
	totalDurationMs: number,
	limit = TIMELINE_SPAN_LIMIT,
): { spans: TimelineSpan[]; hidden: number } {
	const start = spanStartMs({ startTime: traceStartTime })
	const total = Math.max(totalDurationMs, 0.001)
	const flat: SpanNode[] = []
	const walk = (nodes: ReadonlyArray<SpanNode>) => {
		for (const node of nodes) {
			if (!node.isMissing) flat.push(node)
			walk(node.children)
		}
	}
	walk(roots)
	const spans = flat.slice(0, limit).map((span): TimelineSpan => {
		// The skew `adjustClockSkew` shifted the span by, as `span-tree.ts` reads positions.
		const offsetMs = Number.isFinite(start) ? spanStartMs(span) + (span.clockSkewMs ?? 0) - start : 0
		const leftPct = Math.min(Math.max((offsetMs / total) * 100, 0), 100)
		return {
			spanId: span.spanId,
			spanName: span.spanName,
			serviceName: span.serviceName,
			depth: span.depth,
			isError: span.statusCode === "Error",
			leftPct,
			widthPct: Math.min(Math.max((span.durationMs / total) * 100, 0.75), 100 - leftPct),
			offsetMs: Number.isFinite(offsetMs) ? offsetMs : 0,
			durationMs: span.durationMs,
		}
	})
	return { spans, hidden: Math.max(0, flat.length - spans.length) }
}

/**
 * Each log's offset from the trace start (else from the first log), and a
 * span boundary where the log's span differs from the previous log's.
 * Negative offsets are clock skew and stay negative, for the view to flag.
 */
export function timelineLogs(
	logs: ReadonlyArray<{ readonly timestamp: string; readonly spanId: string }>,
	traceStartTime: string | undefined,
): TimelineLog[] {
	const traceStart = traceStartTime ? spanStartMs({ startTime: traceStartTime }) : Number.NaN
	const first = logs[0] ? parseClickHouseDateTime(logs[0].timestamp) : null
	const origin = Number.isFinite(traceStart) ? traceStart : (first ?? 0)
	return logs.map((log, index) => {
		const at = parseClickHouseDateTime(log.timestamp)
		const previous = index > 0 ? logs[index - 1] : undefined
		return {
			offsetMs: at === null ? 0 : at - origin,
			spanBoundary:
				previous !== undefined && previous.spanId !== log.spanId && log.spanId !== ""
					? log.spanId
					: null,
		}
	})
}
