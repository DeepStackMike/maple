// Harbr: the log sheet's trace timeline, after upstream v0.6.3's log sheet
// (`LogSheetView.ts` `TraceTimeline`): the trace's spans as bars on its clock,
// then every log in the trace at its offset, with span boundaries and this log
// marked. A click on another log opens it in the sheet.

import { useMemo } from "react"
import { ServiceDot } from "@maple/ui/components/service-dot"
import { Skeleton, SkeletonList } from "@maple/ui/components/ui/skeleton"
import { getServiceColor } from "@maple/ui/lib/colors"
import { formatDuration } from "@maple/ui/lib/format"
import { shortId } from "@maple/ui/lib/ids"
import { getSeverityColor } from "@maple/ui/lib/severity"
import { cn } from "@maple/ui/lib/utils"
import { useLocalTraceDetail } from "../hooks/use-local-trace-detail"
import { TRACE_LOG_LIMIT, traceLogsWindow, useLocalTraceLogs } from "../hooks/use-local-trace-logs"
import { logKey, type LocalLog } from "../lib/log-shape"
import { failedWithoutData } from "../lib/query"
import { timelineLogs, timelineSpans } from "../lib/trace-timeline"
import { hrefFor } from "../lib/router"
import { TraceAnatomy } from "./trace-waterfall"

const offsetLabel = (ms: number) => (ms < 0 ? `−${formatDuration(-ms)}` : `+${formatDuration(ms)}`)

const Heading = ({ children }: { children: React.ReactNode }) => (
	<h4 className="text-xs font-medium text-muted-foreground">{children}</h4>
)

export function LogTraceTimeline({
	log,
	onSelectLog,
	onNavigate,
}: {
	log: LocalLog
	onSelectLog?: (log: LocalLog) => void
	/** Called before following a link out of the sheet (it closes it). */
	onNavigate: () => void
}) {
	const trace = useLocalTraceDetail(log.traceId || undefined)
	const logs = useLocalTraceLogs(log)
	const data = trace.data

	const spans = useMemo(
		() => (data ? timelineSpans(data.rootSpans, data.traceStartTime, data.totalDurationMs) : null),
		[data],
	)
	const spanNames = useMemo(
		() => new Map<string, string>((data?.spans ?? []).map((s) => [s.spanId, s.spanName])),
		[data],
	)
	const rows = logs.data ?? []
	const offsets = useMemo(() => timelineLogs(rows, data?.traceStartTime), [rows, data?.traceStartTime])
	const currentKey = logKey(log)

	return (
		<div className="space-y-4" data-testid="log-trace-timeline">
			<div className="space-y-1.5">
				<Heading>Spans</Heading>
				{trace.isPending ? (
					<Skeleton className="h-24 w-full" />
				) : failedWithoutData(trace) || !data || !spans ? (
					<p className="rounded-md border border-dashed px-2 py-1.5 text-[11px] text-muted-foreground">
						Couldn't load the trace's spans.
					</p>
				) : spans.spans.length === 0 ? (
					<p className="text-xs text-muted-foreground">No spans recorded for this trace.</p>
				) : (
					<>
						<TraceAnatomy traceId={log.traceId} data={data} />
						<div className="overflow-hidden rounded-md border" data-testid="log-trace-spans">
							{spans.spans.map((span) => {
								const isLogSpan = span.spanId === log.spanId
								return (
									<a
										key={span.spanId}
										href={hrefFor(
											`/traces/${encodeURIComponent(log.traceId)}`,
											new URLSearchParams({ spanId: span.spanId }),
										)}
										onClick={onNavigate}
										title={`${span.serviceName} · ${span.spanName} · ${formatDuration(span.durationMs)} at ${offsetLabel(span.offsetMs)}`}
										className={cn(
											"grid grid-cols-[minmax(0,42%)_1fr] items-center gap-2 border-b px-2 py-0.5 text-[11px] last:border-b-0 hover:bg-muted/50",
											isLogSpan && "bg-primary/5",
										)}
									>
										<span
											className="flex min-w-0 items-center gap-1"
											style={{ paddingLeft: `${Math.min(span.depth, 8) * 8}px` }}
										>
											<ServiceDot serviceName={span.serviceName} size="sm" />
											<span
												className={cn(
													"truncate font-mono",
													span.isError && "text-severity-error",
													isLogSpan && "font-semibold",
												)}
											>
												{span.spanName}
											</span>
										</span>
										<span className="relative h-2.5 rounded-sm bg-muted/60">
											<span
												className="absolute inset-y-0 rounded-sm"
												style={{
													left: `${span.leftPct}%`,
													width: `${span.widthPct}%`,
													backgroundColor: span.isError
														? "var(--severity-error)"
														: getServiceColor(span.serviceName),
												}}
											/>
										</span>
									</a>
								)
							})}
							{spans.hidden > 0 ? (
								<p className="px-2 py-1 text-[11px] text-muted-foreground">
									{spans.hidden} more spans on the trace page.
								</p>
							) : null}
						</div>
					</>
				)}
			</div>

			<div className="space-y-1.5">
				<Heading>
					Logs in this trace
					{rows.length > 1 ? (
						<span
							className="ml-1 text-muted-foreground/70"
							title={
								rows.length >= TRACE_LOG_LIMIT
									? `The first ${TRACE_LOG_LIMIT} logs`
									: undefined
							}
						>
							{rows.length >= TRACE_LOG_LIMIT ? `${TRACE_LOG_LIMIT}+` : rows.length}
						</span>
					) : null}
				</Heading>
				{traceLogsWindow(log.timestamp) === null ? (
					<p className="rounded-md border border-dashed px-2 py-1.5 text-[11px] text-muted-foreground">
						This log's timestamp doesn't parse, so its trace's logs can't be placed in time.
					</p>
				) : logs.isPending ? (
					<SkeletonList rows={4} gap="1" renderRow={() => <Skeleton className="h-5 w-full" />} />
				) : failedWithoutData(logs) ? (
					<p className="rounded-md border border-dashed px-2 py-1.5 text-[11px] text-muted-foreground">
						Couldn't load the trace's logs.
					</p>
				) : rows.length <= 1 ? (
					<p className="text-xs text-muted-foreground">No other logs in this trace.</p>
				) : (
					<div className="overflow-hidden rounded-md border" data-testid="log-trace-logs">
						{rows.map((row, index) => {
							const isCurrent = logKey(row) === currentKey
							const { offsetMs, spanBoundary } = offsets[index] ?? {
								offsetMs: 0,
								spanBoundary: null,
							}
							return (
								<div key={logKey(row)}>
									{spanBoundary ? (
										<div className="flex items-center gap-2 bg-muted/40 px-2 py-0.5">
											<span className="h-px flex-1 bg-border" />
											<span className="max-w-[60%] truncate font-mono text-[10px] text-muted-foreground">
												{spanNames.get(spanBoundary) ?? shortId(spanBoundary, "span")}
											</span>
											<span className="h-px flex-1 bg-border" />
										</div>
									) : null}
									<button
										type="button"
										disabled={isCurrent || !onSelectLog}
										aria-current={isCurrent ? "true" : undefined}
										onClick={() => onSelectLog?.(row)}
										className={cn(
											"flex w-full items-center gap-1.5 border-b border-l-2 px-2 py-1 text-left font-mono text-xs last:border-b-0",
											"enabled:cursor-pointer enabled:hover:bg-muted/50",
											isCurrent && "bg-primary/5",
										)}
										style={{
											borderLeftColor: getSeverityColor(row.severityText.toUpperCase()),
										}}
									>
										<span
											className={cn(
												"w-14 shrink-0 truncate text-right text-[10px] tabular-nums",
												offsetMs < 0 ? "text-severity-warn" : "text-muted-foreground",
											)}
											title={
												data
													? "Offset from the trace start"
													: "Offset from the first log shown"
											}
										>
											{offsetLabel(offsetMs)}
										</span>
										{row.serviceName !== log.serviceName ? (
											<span className="flex max-w-[72px] shrink-0 items-center gap-1 truncate text-[10px] text-muted-foreground">
												<ServiceDot serviceName={row.serviceName} size="sm" />
												<span className="truncate">{row.serviceName}</span>
											</span>
										) : null}
										<span
											className={cn(
												"min-w-0 flex-1 truncate text-[11px]",
												isCurrent ? "text-foreground" : "text-foreground/75",
											)}
										>
											{row.body || (
												<span className="text-muted-foreground">(empty body)</span>
											)}
										</span>
									</button>
								</div>
							)
						})}
					</div>
				)}
			</div>
		</div>
	)
}
