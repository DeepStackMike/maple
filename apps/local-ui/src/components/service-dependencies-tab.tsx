// The service page's Dependencies tab (Harbr's fork): the database query
// shapes this service sends, with a shape's slowest spans opened in place
// (`dbq=`), and the hosts, queues and RPC targets it calls. Adapted in shape
// from upstream v0.6.4's hosted Dependencies tab
// (`apps/web/src/native/pages/service-detail/DependenciesTab.ts`).

import { Fragment, useMemo } from "react"
import { ChevronDownIcon, ChevronRightIcon } from "@maple/ui/components/icons"
import { ErrorRateValue } from "@maple/ui/components/error-rate-value"
import { LatencyValue } from "@maple/ui/components/latency-value"
import { Badge } from "@maple/ui/components/ui/badge"
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@maple/ui/components/ui/table"
import { formatDuration, formatNumber } from "@maple/ui/lib/format"
import { cn } from "@maple/ui/lib/utils"
import {
	dbQuerySpansWindow,
	type ServiceDbQueryRow,
	type ServiceExternalEdgeRow,
} from "@maple/query-engine/ch/harbr-service-tabs"
import {
	useServiceDbQuerySpans,
	useServiceDependencies,
	type ServiceTabsContext,
} from "../hooks/use-service-tabs"
import { failedWithoutData } from "../lib/query"
import { hrefFor, type ParamUpdates } from "../lib/router"
import {
	DB_SORT,
	HOST_SORT,
	databaseLabel,
	dbSortValue,
	hostSortValue,
	nextSort,
	parseSort,
	dbQueryId,
	sortParam,
	sortRows,
	type DbSortKey,
	type HostSortKey,
} from "../lib/service-tabs"
import { formatLocalTimestamp, toClickHouseDateTime } from "../lib/time"
import { CenteredSpinner, DetailFrame } from "./service-api-tab"
import { MutedBox, SectionTitle, SortHead } from "./service-tabs-parts"
import { ErrorState } from "./view-states"

export function ServiceDependenciesTab({
	ctx,
	query,
	setParams,
}: {
	ctx: ServiceTabsContext
	query: URLSearchParams
	setParams: (updates: ParamUpdates) => void
}) {
	const deps = useServiceDependencies(ctx)
	const dbSort = parseSort(query.get("dbsort"), DB_SORT)
	const hostSort = parseSort(query.get("hostsort"), HOST_SORT)
	const selected = query.get("dbq") ?? undefined

	const dbQueries = useMemo(
		() => sortRows(deps.data?.dbQueries ?? [], dbSort, dbSortValue, (row) => row.queryLabel),
		[deps.data, dbSort],
	)
	const hosts = useMemo(
		() => sortRows(deps.data?.hosts ?? [], hostSort, hostSortValue, (row) => row.targetName),
		[deps.data, hostSort],
	)

	if (deps.isPending) return <CenteredSpinner />
	if (failedWithoutData(deps))
		return <ErrorState label="dependencies" error={deps.error} onRetry={() => deps.refetch()} />

	const onDbSort = (column: DbSortKey) =>
		setParams({ dbsort: sortParam(nextSort(dbSort, column, DB_SORT), DB_SORT) })
	const onHostSort = (column: HostSortKey) =>
		setParams({ hostsort: sortParam(nextSort(hostSort, column, HOST_SORT), HOST_SORT) })
	const databases = new Set(dbQueries.map(databaseLabel))

	return (
		<div className="space-y-8 p-4" data-testid="service-deps-tab">
			<section className="space-y-2">
				<SectionTitle
					hint={
						dbQueries.length > 0
							? `${dbQueries.length} query shapes · ${databases.size} ${databases.size === 1 ? "database" : "databases"}`
							: undefined
					}
				>
					Database queries
				</SectionTitle>
				{dbQueries.length === 0 ? (
					<MutedBox>No database calls from this service in this range.</MutedBox>
				) : (
					<div className="overflow-x-auto rounded-md border">
						<Table data-testid="deps-db">
							<TableHeader>
								<TableRow>
									<SortHead column="query" sort={dbSort} onSort={onDbSort} align="left">
										Query shape
									</SortHead>
									<SortHead column="calls" sort={dbSort} onSort={onDbSort}>
										Calls
									</SortHead>
									<SortHead column="errors" sort={dbSort} onSort={onDbSort}>
										Errors
									</SortHead>
									<SortHead column="avg" sort={dbSort} onSort={onDbSort}>
										Avg
									</SortHead>
									<SortHead column="p95" sort={dbSort} onSort={onDbSort}>
										p95
									</SortHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{dbQueries.map((row) => {
									const id = dbQueryId(row)
									const open = selected === id
									return (
										<Fragment key={id}>
											<TableRow
												className={cn("cursor-pointer", open && "bg-muted/40")}
												onClick={() => setParams({ dbq: open ? null : id })}
												data-shape={id}
											>
												<TableCell className="max-w-[14rem] sm:max-w-[36rem]">
													<button
														type="button"
														aria-expanded={open}
														className="flex w-full min-w-0 items-center gap-2 text-left outline-none focus-visible:underline"
														onClick={(event) => {
															event.stopPropagation()
															setParams({ dbq: open ? null : id })
														}}
													>
														{open ? (
															<ChevronDownIcon className="size-3 shrink-0" />
														) : (
															<ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" />
														)}
														<Badge
															variant="meta"
															className="hidden shrink-0 px-1.5 py-0 text-[10px] sm:inline-flex"
															title={databaseLabel(row)}
														>
															{databaseLabel(row)}
														</Badge>
														<span
															className="truncate font-mono text-xs"
															title={row.queryLabel}
														>
															{row.queryLabel}
														</span>
													</button>
												</TableCell>
												<TableCell className="text-right tabular-nums">
													{formatNumber(row.estimatedCallCount)}
												</TableCell>
												<TableCell
													className={cn(
														"text-right tabular-nums whitespace-nowrap",
														row.estimatedErrorCount > 0 && "text-severity-error",
													)}
												>
													{formatNumber(row.estimatedErrorCount)}
													{row.estimatedErrorCount > 0 ? (
														<span className="ml-1 text-xs">
															(<ErrorRateValue rate={row.errorRate} />)
														</span>
													) : null}
												</TableCell>
												<TableCell className="text-right">
													<LatencyValue ms={row.avgDurationMs} scale="avg" />
												</TableCell>
												<TableCell className="text-right">
													<LatencyValue ms={row.p95DurationMs} scale="p95" />
												</TableCell>
											</TableRow>
											{open ? (
												<TableRow className="hover:bg-transparent">
													<TableCell
														colSpan={5}
														className="bg-muted/20 p-0 whitespace-normal"
													>
														<DetailFrame>
															<DbQueryDetail ctx={ctx} dbQuery={row} />
														</DetailFrame>
													</TableCell>
												</TableRow>
											) : null}
										</Fragment>
									)
								})}
							</TableBody>
						</Table>
					</div>
				)}
			</section>

			<section className="space-y-2">
				<SectionTitle hint={hosts.length > 0 ? `${hosts.length} targets` : undefined}>
					External hosts
				</SectionTitle>
				{hosts.length === 0 ? (
					<MutedBox>
						No outbound HTTP, messaging or RPC calls from this service in this range.
					</MutedBox>
				) : (
					<div className="overflow-x-auto rounded-md border">
						<Table data-testid="deps-hosts">
							<TableHeader>
								<TableRow>
									<SortHead column="host" sort={hostSort} onSort={onHostSort} align="left">
										Host
									</SortHead>
									<SortHead column="calls" sort={hostSort} onSort={onHostSort}>
										Calls
									</SortHead>
									<SortHead column="errors" sort={hostSort} onSort={onHostSort}>
										Errors
									</SortHead>
									<SortHead column="errorRate" sort={hostSort} onSort={onHostSort}>
										Error rate
									</SortHead>
									<SortHead column="p50" sort={hostSort} onSort={onHostSort}>
										p50
									</SortHead>
									<SortHead column="p95" sort={hostSort} onSort={onHostSort}>
										p95
									</SortHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{hosts.map((row) => (
									<HostRow
										key={`${row.targetType}|${row.targetSystem}|${row.targetName}`}
										row={row}
										query={query}
									/>
								))}
							</TableBody>
						</Table>
					</div>
				)}
			</section>
			<p className="text-xs text-muted-foreground">
				Both tables come from hourly tables, so they count the partial hours at each end of the range
				whole. A shape&apos;s slowest spans are read from the range itself.
			</p>
		</div>
	)
}

/** The page's standing choices, carried to the service an address resolves to. */
function serviceLinkParams(query: URLSearchParams): URLSearchParams {
	const next = new URLSearchParams({ tab: "deps" })
	for (const key of ["range", "env", "ns", "health"]) {
		const value = query.get(key)
		if (value) next.set(key, value)
	}
	return next
}

function HostRow({ row, query }: { row: ServiceExternalEdgeRow; query: URLSearchParams }) {
	return (
		<TableRow data-host={row.targetName}>
			<TableCell className="max-w-[14rem] sm:max-w-[32rem]">
				<div className="flex min-w-0 items-center gap-2">
					<Badge variant="meta" className="shrink-0 px-1.5 py-0 text-[10px]">
						{row.targetSystem ? `${row.targetType} · ${row.targetSystem}` : row.targetType}
					</Badge>
					<span className="truncate font-mono text-xs" title={row.targetName}>
						{row.targetName}
					</span>
					{row.resolvedService ? (
						<a
							href={hrefFor(
								`/services/${encodeURIComponent(row.resolvedService)}`,
								serviceLinkParams(query),
							)}
							className="shrink-0 text-xs text-muted-foreground hover:text-foreground hover:underline"
							title="This address resolves to a service Maple knows"
						>
							→ {row.resolvedService}
						</a>
					) : null}
				</div>
			</TableCell>
			<TableCell className="text-right tabular-nums">{formatNumber(row.estimatedCallCount)}</TableCell>
			<TableCell className={cn("text-right tabular-nums", row.errorCount > 0 && "text-severity-error")}>
				{formatNumber(row.errorCount)}
			</TableCell>
			<TableCell className="text-right tabular-nums">
				<ErrorRateValue rate={row.errorRate} />
			</TableCell>
			<TableCell className="text-right">
				<LatencyValue ms={row.p50DurationMs} scale="p50" />
			</TableCell>
			<TableCell className="text-right" title={`max ${formatDuration(row.maxDurationMs)}`}>
				<LatencyValue ms={row.p95DurationMs} scale="p95" />
			</TableCell>
		</TableRow>
	)
}

const WINDOW_DAY = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
})

/** "Dec 1, 10:00 – Dec 7, 16:00", plus why when the read was capped. */
function spanWindowLabel(window: { startMs: number; endMs: number; capped: boolean }): string {
	const span = `${WINDOW_DAY.format(window.startMs)} – ${WINDOW_DAY.format(window.endMs)}`
	return window.capped ? `${span} (the last 7 days this shape was seen)` : span
}

function DbQueryDetail({ ctx, dbQuery }: { ctx: ServiceTabsContext; dbQuery: ServiceDbQueryRow }) {
	const spans = useServiceDbQuerySpans(ctx, dbQuery)
	const spansWindow = dbQuerySpansWindow(ctx.bounds, dbQuery)
	return (
		<div className="min-w-0 space-y-4 p-4" data-testid="shape-detail">
			{dbQuery.sampleStatement ? (
				<section className="space-y-1">
					<SectionTitle>Sample statement</SectionTitle>
					<pre className="max-h-48 overflow-auto rounded-md border bg-background p-2 font-mono text-xs whitespace-pre-wrap break-all">
						{dbQuery.sampleStatement}
					</pre>
				</section>
			) : null}
			<section className="space-y-1">
				<SectionTitle
					hint={`p50 ${formatDuration(dbQuery.p50DurationMs)} · p95 ${formatDuration(dbQuery.p95DurationMs)}`}
				>
					Slowest spans, {spanWindowLabel(spansWindow)}
				</SectionTitle>
				{spans.isPending ? (
					<CenteredSpinner className="h-20" />
				) : failedWithoutData(spans) ? (
					<ErrorState label="slow spans" error={spans.error} onRetry={() => spans.refetch()} />
				) : (spans.data ?? []).length === 0 ? (
					<p className="text-xs text-muted-foreground">
						No span of this shape is stored in that window (the rollup keeps query shapes longer
						than spans).
					</p>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full text-xs" data-testid="shape-spans">
							<thead className="text-muted-foreground">
								<tr>
									<th className="py-1 pr-3 text-left font-normal">When</th>
									<th className="py-1 pr-3 text-left font-normal">Status</th>
									<th className="py-1 text-left font-normal">Statement</th>
									<th className="py-1 text-right font-normal">Duration</th>
									<th className="py-1 text-right font-normal">Trace</th>
								</tr>
							</thead>
							<tbody>
								{(spans.data ?? []).map((span) => (
									<tr key={`${span.traceId}|${span.spanId}`} className="border-t">
										<td className="py-1 pr-3 tabular-nums whitespace-nowrap">
											{formatLocalTimestamp(toClickHouseDateTime(span.timestampMs), {
												precision: "s",
											})}
										</td>
										<td
											className={cn(
												"py-1",
												span.statusCode === "Error" && "text-severity-error",
											)}
										>
											{span.statusCode || "Unset"}
										</td>
										<td
											className="max-w-96 truncate py-1 font-mono"
											title={span.statement}
										>
											{span.statement || (
												<span className="text-muted-foreground">—</span>
											)}
										</td>
										<td className="py-1 text-right">
											<LatencyValue ms={span.durationMs} scale="p95" />
										</td>
										<td className="py-1 text-right">
											<a
												href={hrefFor(
													`/traces/${encodeURIComponent(span.traceId)}`,
													new URLSearchParams({ spanId: span.spanId }),
												)}
												className="font-mono text-primary hover:underline"
												data-trace-link={span.traceId}
											>
												{span.traceId.slice(0, 8)}
											</a>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</section>
		</div>
	)
}
