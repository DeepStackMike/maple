// Harbr: every log in one log's trace, for the log sheet's trace timeline
// (upstream v0.6.3 `LogSheetView.ts` `TraceTimeline`).

import { skipToken, useQuery } from "@tanstack/react-query"
import { CH } from "@maple/query-engine"
import { executeLocalCompiledQuery, localParams } from "@/lib/query"
import { normalizeLog, type LocalLog } from "../lib/log-shape"
import { parseClickHouseDateTime, toClickHouseDateTime } from "../lib/time"

/** Upstream's `TRACE_LOG_LIMIT`: a full page reads as "at least". */
export const TRACE_LOG_LIMIT = 200

const HOUR_MS = 60 * 60 * 1000

/** Logs are read in windows aligned to this, so every log of one trace shares a cache entry. */
const WINDOW_STEP_MS = 15 * 60 * 1000

/**
 * The read window for a log's trace: the 15-minute step holding the log, an
 * hour either side. `null` for a timestamp that does not parse, which the
 * timeline shows as such rather than waiting on a query that never runs.
 */
export function traceLogsWindow(timestamp: string): { startTime: string; endTime: string } | null {
	const atMs = parseClickHouseDateTime(timestamp)
	if (atMs === null) return null
	const step = Math.floor(atMs / WINDOW_STEP_MS) * WINDOW_STEP_MS
	return {
		startTime: toClickHouseDateTime(step - HOUR_MS),
		endTime: toClickHouseDateTime(step + WINDOW_STEP_MS + HOUR_MS),
	}
}

/**
 * The trace's logs, oldest first, read within {@link traceLogsWindow}: a
 * trace's logs cannot drift further, and a trace-id read over all of history
 * would scan every partition. A sibling log of the same trace (clicked in the
 * timeline) lands in the same window and so hits the cache.
 */
export function useLocalTraceLogs(log: Pick<LocalLog, "traceId" | "timestamp"> | null) {
	const traceId = log?.traceId || undefined
	const window = log ? traceLogsWindow(log.timestamp) : null
	return useQuery<ReadonlyArray<LocalLog>>({
		queryKey: ["local", "logs", "trace-timeline", traceId, window?.startTime ?? null],
		staleTime: 60_000,
		queryFn:
			traceId && window
				? async ({ signal }) => {
						const compiled = CH.compile(
							CH.logsListQuery({ traceId, limit: TRACE_LOG_LIMIT, order: "asc" }),
							localParams(window),
						)
						const rows = await executeLocalCompiledQuery(compiled, signal)
						return rows.map(normalizeLog)
					}
				: skipToken,
	})
}
