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

/**
 * The trace's logs, oldest first. Bounded to an hour either side of the log
 * the sheet shows: a trace's logs cannot drift further, and a trace-id read
 * over all of history would scan every partition on each open.
 */
export function useLocalTraceLogs(log: Pick<LocalLog, "traceId" | "timestamp"> | null) {
	const traceId = log?.traceId || undefined
	const atMs = log ? parseClickHouseDateTime(log.timestamp) : null
	return useQuery<ReadonlyArray<LocalLog>>({
		queryKey: ["local", "logs", "trace-timeline", traceId, atMs],
		staleTime: 60_000,
		queryFn:
			traceId && atMs !== null
				? async ({ signal }) => {
						const compiled = CH.compile(
							CH.logsListQuery({ traceId, limit: TRACE_LOG_LIMIT, order: "asc" }),
							localParams({
								startTime: toClickHouseDateTime(atMs - HOUR_MS),
								endTime: toClickHouseDateTime(atMs + HOUR_MS),
							}),
						)
						const rows = await executeLocalCompiledQuery(compiled, signal)
						return rows.map(normalizeLog)
					}
				: skipToken,
	})
}
