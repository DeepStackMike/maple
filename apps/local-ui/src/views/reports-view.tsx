// Reports (Harbr): every feedback report, with the crashes and kills beside it.
//
// The sessions in scope are the ones the Sessions list shows for the same header
// project, environment, time range and internal-traffic choice: started in the
// window. The ingest sidecar's `maple_reports` MCP tool lists the same thing for
// agents and the 3-day review.

import { Badge } from "@maple/ui/components/ui/badge"
import { shortId } from "@maple/ui/lib/ids"
import { cn } from "@maple/ui/lib/utils"
import { useEnvironment } from "../hooks/use-environment"
import { useInternalTraffic } from "../hooks/use-internal-traffic"
import { useNamespaceServices } from "../hooks/use-namespace-services"
import { useRange } from "../hooks/use-range"
import { useLocalReports, type DeathReport, type FeedbackReport } from "../hooks/use-session-flags"
import { useTimeWindow } from "../hooks/use-time-window"
import {
	InternalTrafficSelect,
	RefreshButton,
	TimeRangeSelect,
	Toolbar,
	ToolbarStat,
	ToolbarStats,
} from "../components/toolbar"
import { ErrorState, ListSkeleton } from "../components/view-states"
import { failedWithoutData } from "../lib/query"
import { hrefFor, useQueryParams } from "../lib/router"
import { SESSION_FLAG_STYLES } from "../lib/session-flags"
import { formatLocalDateTime, formatRelativeTime, formatUtcTitle, WIDEST_RANGE } from "../lib/time"

const KIND_LABELS = new Map([
	["crash", "Native crash"],
	["js_fatal", "JS fatal"],
	["unclean_exit", "Unclean exit"],
	["cpu_exception", "CPU kill"],
	["disk_write", "Disk-write kill"],
])

/** `#/sessions/<id>?jump=<seq>`, keeping the page-wide params (range, ns, env, internal). */
function sessionHref(sessionId: string, seq: number | null, query: URLSearchParams): string {
	const next = new URLSearchParams()
	for (const key of ["range", "ns", "env", "internal"]) {
		const value = query.get(key)
		if (value) next.set(key, value)
	}
	if (seq !== null) next.set("jump", String(seq))
	return hrefFor(`/sessions/${encodeURIComponent(sessionId)}`, next)
}

export function ReportsView() {
	const [query, setParams] = useQueryParams()
	const [range, setRange] = useRange()
	const timeWindow = useTimeWindow(range)
	const [env] = useEnvironment()
	const [internalTraffic, setInternalTraffic] = useInternalTraffic()
	const scope = useNamespaceServices(timeWindow.bounds)
	const reports = useLocalReports(timeWindow.bounds, scope, env)
	const data = reports.data
	const feedback = data?.feedback ?? []
	const crashes = (data?.deaths ?? []).filter((death) => death.category === "crash")
	const kills = (data?.deaths ?? []).filter((death) => death.category === "killed")
	const kind = query.get("kind") || undefined
	const deaths = (data?.deaths ?? []).filter((death) => kind === undefined || death.kind === kind)
	const kindCounts = new Map<string, number>()
	for (const death of data?.deaths ?? []) kindCounts.set(death.kind, (kindCounts.get(death.kind) ?? 0) + 1)

	return (
		<div className="flex h-full flex-col">
			<Toolbar>
				<h1 className="text-sm font-medium">Reports</h1>
				<ToolbarStats className="ml-auto shrink-0">
					<ToolbarStat value={feedback.length} label="feedback" />
					<ToolbarStat value={crashes.length} label="crashes" />
					<ToolbarStat value={kills.length} label="kills" />
					<InternalTrafficSelect value={internalTraffic} onChange={setInternalTraffic} />
					<RefreshButton advance={timeWindow.advance} since={reports.dataUpdatedAt} />
					<TimeRangeSelect value={range} onChange={setRange} />
				</ToolbarStats>
			</Toolbar>
			<div className="min-h-0 flex-1 overflow-auto">
				{scope.error ? (
					<ErrorState label="the project's services" error={scope.error} />
				) : reports.isPending ? (
					<ListSkeleton variant="card" rows={4} />
				) : failedWithoutData(reports) ? (
					<ErrorState label="reports" error={reports.error} onRetry={() => reports.refetch()} />
				) : (
					<div
						className={cn(
							"grid gap-6 p-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]",
							reports.isPlaceholderData && "opacity-60 transition-opacity",
						)}
					>
						<section aria-labelledby="reports-feedback">
							<h2 id="reports-feedback" className="mb-2 text-sm font-medium">
								Feedback{" "}
								<span className="text-muted-foreground tabular-nums">{feedback.length}</span>
							</h2>
							{feedback.length === 0 ? (
								<Empty
									onWiden={
										range === WIDEST_RANGE ? undefined : () => setRange(WIDEST_RANGE)
									}
								/>
							) : (
								<ul className="space-y-2" data-testid="feedback-list">
									{feedback.map((report) => (
										<FeedbackCard
											key={`${report.sessionId}:${report.seq}`}
											report={report}
											href={sessionHref(report.sessionId, report.seq, query)}
											query={query}
										/>
									))}
								</ul>
							)}
						</section>
						<section aria-labelledby="reports-deaths">
							<h2 id="reports-deaths" className="mb-2 text-sm font-medium">
								Crashes and kills{" "}
								<span className="text-muted-foreground tabular-nums">
									{data?.deaths.length ?? 0}
								</span>
							</h2>
							<p className="mb-2 text-xs text-muted-foreground">
								Reported on the next launch, so each links to the session that reported it.
							</p>
							{kindCounts.size > 0 ? (
								<div className="mb-2 flex flex-wrap gap-1" role="group" aria-label="Kind">
									{[...kindCounts].map(([name, count]) => (
										<button
											key={name}
											type="button"
											aria-pressed={kind === name}
											onClick={() => setParams({ kind: kind === name ? null : name })}
											className={cn(
												"rounded-full border px-2 py-0.5 text-xs tabular-nums hover:bg-accent",
												kind === name && "border-primary bg-primary/10 text-primary",
											)}
										>
											{KIND_LABELS.get(name) ?? name} {count}
										</button>
									))}
								</div>
							) : null}
							{deaths.length === 0 ? (
								<p className="text-sm text-muted-foreground">None in this window.</p>
							) : (
								<ul className="divide-y rounded-xl border" data-testid="death-list">
									{deaths.map((death, index) => (
										<DeathRow
											key={`${death.at}:${death.kind}:${index}`}
											death={death}
											href={
												death.sessionId
													? sessionHref(death.sessionId, death.seq, query)
													: null
											}
										/>
									))}
								</ul>
							)}
						</section>
					</div>
				)}
			</div>
		</div>
	)
}

function FeedbackCard({
	report,
	href,
	query,
}: {
	report: FeedbackReport
	href: string
	query: URLSearchParams
}) {
	return (
		<li className="rounded-xl border bg-card p-4" data-session-id={report.sessionId}>
			<p className="whitespace-pre-wrap text-sm">
				{report.text || <em className="text-muted-foreground">No text</em>}
			</p>
			<div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
				<span title={`${formatLocalDateTime(report.at)} (${formatUtcTitle(report.at)})`}>
					{formatRelativeTime(report.at)}
				</span>
				{report.route ? <span className="font-mono">{report.route}</span> : null}
				{report.build ? (
					<span className="font-mono" title={report.build}>
						build {report.build.slice(0, 8)}
					</span>
				) : null}
				{report.trigger ? <span>via {report.trigger}</span> : null}
				{report.category ? <Badge pill>{report.category}</Badge> : null}
				<span>
					{report.service}
					{report.environment ? `@${report.environment}` : ""}
				</span>
				{report.internal ? (
					<Badge variant="muted" pill>
						internal
					</Badge>
				) : null}
				{report.replay ? (
					<span
						className={cn(
							"rounded-full px-1.5 py-px text-[10px] font-medium",
							SESSION_FLAG_STYLES.replay,
						)}
					>
						Replay kept · {report.replay}
					</span>
				) : null}
			</div>
			{report.error ? (
				<p className="mt-1 text-xs text-severity-error">On error: {report.error}</p>
			) : null}
			<div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
				<a href={href} className="font-medium text-primary hover:underline">
					Open replay at the report
				</a>
				{report.screenshotUrl ? (
					<a
						href={report.screenshotUrl}
						target="_blank"
						rel="noreferrer noopener"
						className="text-primary hover:underline"
					>
						Screenshot
					</a>
				) : report.screenshot === "yes" ? (
					<span
						className="text-muted-foreground"
						title="The event says one was attached but carries no link"
					>
						Screenshot attached (no link)
					</span>
				) : null}
				<span className="font-mono text-muted-foreground">
					{shortId(report.sessionId, "session", { length: 8 })}
				</span>
			</div>
			{report.traceIds.length > 0 ? (
				<div className="mt-2 flex flex-wrap items-center gap-1 text-[11px]">
					<span className="text-muted-foreground">Traces</span>
					{report.traceIds.map((traceId) => (
						<a
							key={traceId}
							href={hrefFor(`/traces/${traceId}`, query)}
							className="rounded bg-muted px-1 font-mono hover:underline"
						>
							{traceId.slice(0, 8)}
						</a>
					))}
				</div>
			) : null}
		</li>
	)
}

function DeathRow({ death, href }: { death: DeathReport; href: string | null }) {
	return (
		<li className="px-3 py-2 text-sm" data-kind={death.kind}>
			<div className="flex items-center gap-2">
				<span
					className={cn(
						"shrink-0 rounded-full px-1.5 py-px text-[10px] font-medium",
						SESSION_FLAG_STYLES[death.category],
					)}
				>
					{KIND_LABELS.get(death.kind) ?? death.kind}
				</span>
				<span className="min-w-0 flex-1 truncate" title={death.summary}>
					{death.summary}
				</span>
				<span
					className="shrink-0 text-xs text-muted-foreground"
					title={`${death.source === "span" ? "Died" : "Reported"} ${formatLocalDateTime(death.at)} (${formatUtcTitle(death.at)})`}
				>
					{formatRelativeTime(death.at)}
				</span>
			</div>
			<div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
				<span>
					{death.service ?? "unknown service"}
					{death.environment ? `@${death.environment}` : ""}
				</span>
				{death.version ? <span className="font-mono">build {death.version.slice(0, 8)}</span> : null}
				{death.internal ? <span>internal</span> : null}
				{href ? (
					<a href={href} className="text-primary hover:underline">
						Session {death.sessionId ? shortId(death.sessionId, "session", { length: 8 }) : ""}
					</a>
				) : (
					<span>no session</span>
				)}
				{death.alsoReportedIn && death.alsoReportedIn.length > 0 ? (
					<span title={death.alsoReportedIn.join(", ")}>
						re-sent in {death.alsoReportedIn.length} more
					</span>
				) : null}
			</div>
		</li>
	)
}

function Empty({ onWiden }: { onWiden?: () => void }) {
	return (
		<div className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
			No feedback reports in this window.
			{onWiden ? (
				<>
					{" "}
					<button type="button" className="text-primary hover:underline" onClick={onWiden}>
						Widen to 30 days
					</button>
				</>
			) : null}
		</div>
	)
}
