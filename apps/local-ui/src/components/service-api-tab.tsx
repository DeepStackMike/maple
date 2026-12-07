// The service page's API tab (Harbr's fork): every HTTP endpoint the service
// serves, with requests, error rate, status mix and latency, and one endpoint's
// detail opened in place (`ep=`). Adapted in shape from upstream v0.6.4's hosted
// API tab (`apps/web/src/native/pages/service-detail/ApiTab.ts`, `endpoint-rows.ts`).

import { Fragment, useMemo, useState, type ReactNode } from "react"
import { ChevronDownIcon, ChevronRightIcon } from "@maple/ui/components/icons"
import { ErrorRateValue } from "@maple/ui/components/error-rate-value"
import { LatencyValue } from "@maple/ui/components/latency-value"
import { Button } from "@maple/ui/components/ui/button"
import { SearchInput } from "@maple/ui/components/ui/search-input"
import { Spinner } from "@maple/ui/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@maple/ui/components/ui/table"
import { formatBytes, formatDuration, formatErrorRate, formatNumber, formatRate } from "@maple/ui/lib/format"
import { latencyToneClass } from "@maple/ui/lib/latency-tone"
import { errorRateClass } from "@maple/ui/lib/error-rate"
import { cn } from "@maple/ui/lib/utils"
import { ENDPOINT_LATENCY_QUANTILE_LEVELS } from "@maple/query-engine/ch/harbr-service-tabs"
import { useServiceApi, useServiceEndpointDetail, type ServiceTabsContext } from "../hooks/use-service-tabs"
import { failedWithoutData } from "../lib/query"
import { hrefFor, type ParamUpdates } from "../lib/router"
import {
	API_SORT,
	errorShares,
	nextSort,
	parseSort,
	sortParam,
	statusTone,
	totalMix,
	visibleEndpoints,
	type ApiEndpoint,
	type ApiSortKey,
} from "../lib/service-tabs"
import { formatLocalTimestamp, toClickHouseDateTime } from "../lib/time"
import { ErrorState } from "./view-states"
import {
	Kpi,
	MutedBox,
	SectionTitle,
	ShareBar,
	SortHead,
	StatusMixBar,
	StatusMixLegend,
} from "./service-tabs-parts"

const COLUMN_COUNT = 7

const methodTone = (method: string): string =>
	method === "POST" || method === "PUT" || method === "PATCH"
		? "text-severity-warn"
		: method === "DELETE"
			? "text-severity-error"
			: "text-muted-foreground"

export function ServiceApiTab({
	ctx,
	windowSeconds,
	hideHealthChecks,
	query,
	setParams,
}: {
	ctx: ServiceTabsContext
	/** The range the reader picked, unpadded (`rangeWindowSeconds`): what a rate divides by. */
	windowSeconds: number
	hideHealthChecks: boolean
	query: URLSearchParams
	setParams: (updates: ParamUpdates) => void
}) {
	const api = useServiceApi(ctx, hideHealthChecks, windowSeconds)
	const search = query.get("q") ?? ""
	const sort = parseSort(query.get("sort"), API_SORT)
	const selected = query.get("ep") ?? undefined
	const [showUnserved, setShowUnserved] = useState(false)

	const served = api.data?.served
	const rows = useMemo(() => visibleEndpoints(served ?? [], search, sort), [served, search, sort])
	const mix = useMemo(() => totalMix(served ?? []), [served])
	const totals = api.data?.totals ?? null

	if (api.isPending) return <CenteredSpinner />
	if (failedWithoutData(api))
		return <ErrorState label="API endpoints" error={api.error} onRetry={() => api.refetch()} />
	if (!api.data) return null

	const { unserved } = api.data
	const shares = totals ? errorShares(totals) : null
	const seconds = Math.max(1, api.data.windowSeconds)
	const hasBody = (totals?.requestBodyCount ?? 0) > 0

	const onSort = (column: ApiSortKey) =>
		setParams({ sort: sortParam(nextSort(sort, column, API_SORT), API_SORT) })
	const toggle = (spanName: string) => setParams({ ep: selected === spanName ? null : spanName })

	return (
		<div className="space-y-6 p-4" data-testid="service-api-tab">
			{served && served.length > 0 && totals ? (
				<section
					className={cn(
						"grid grid-cols-2 gap-3 sm:grid-cols-4",
						hasBody ? "lg:grid-cols-8" : "lg:grid-cols-7",
					)}
					data-testid="api-kpis"
				>
					<Kpi label="Requests" value={formatNumber(totals.estimatedSpanCount)} />
					<Kpi
						label="Req/s"
						value={formatRate(totals.estimatedSpanCount / seconds)}
						hint="Requests over the range picked, per second"
					/>
					<Kpi
						label="Error rate"
						value={formatErrorRate(totals.errorRate)}
						hint="Spans with an error status (5xx and failures), sampling-weighted"
						valueClassName={errorRateClass(totals.errorRate, { neutral: "" })}
					/>
					<Kpi
						label="4xx"
						hint="Share of responses with a status, exact to the minute"
						value={shares ? formatErrorRate(shares.s4xx) : "—"}
						valueClassName={shares && shares.s4xx > 0 ? "text-severity-warn" : undefined}
					/>
					<Kpi
						label="5xx"
						hint="Share of responses with a status, exact to the minute"
						value={shares ? formatErrorRate(shares.s5xx) : "—"}
						valueClassName={shares && shares.s5xx > 0 ? "text-severity-error" : undefined}
					/>
					<Kpi
						label="p50"
						value={formatDuration(totals.p50DurationMs)}
						valueClassName={latencyToneClass(totals.p50DurationMs, "p50")}
					/>
					<Kpi
						label="p95"
						value={formatDuration(totals.p95DurationMs)}
						valueClassName={latencyToneClass(totals.p95DurationMs, "p95")}
					/>
					{hasBody ? (
						<Kpi
							label="Avg body"
							value={formatBytes(totals.requestBodyBytes / totals.requestBodyCount)}
							hint={`${formatNumber(totals.requestBodyCount)} requests carried a body size`}
						/>
					) : null}
				</section>
			) : null}

			<section className="space-y-2">
				<div className="flex flex-wrap items-center gap-3">
					<SectionTitle>Endpoints</SectionTitle>
					<span
						className="text-xs text-muted-foreground tabular-nums"
						data-testid="api-endpoint-count"
					>
						{search ? `${rows.length} of ${served?.length ?? 0}` : `${served?.length ?? 0}`}{" "}
						endpoints
					</span>
					<div className="ml-auto flex flex-wrap items-center gap-3">
						<StatusMixLegend mix={mix} />
						<SearchInput
							value={search}
							onValueChange={(value) => setParams({ q: value || null })}
							placeholder="Search endpoints"
							aria-label="Search endpoints"
							className="w-56"
						/>
					</div>
				</div>

				{(served ?? []).length === 0 ? (
					<MutedBox>
						{hideHealthChecks
							? "No HTTP endpoints answered in this range, other than health checks."
							: "No HTTP endpoints answered in this range."}
					</MutedBox>
				) : rows.length === 0 ? (
					<MutedBox>No endpoint matches “{search}”.</MutedBox>
				) : (
					<div className="overflow-x-auto rounded-md border">
						<Table data-testid="api-endpoints">
							<TableHeader>
								<TableRow>
									<SortHead column="endpoint" sort={sort} onSort={onSort} align="left">
										Endpoint
									</SortHead>
									<SortHead column="requests" sort={sort} onSort={onSort}>
										Requests
									</SortHead>
									<SortHead column="errorRate" sort={sort} onSort={onSort}>
										Error rate
									</SortHead>
									<TableHead
										className="w-28"
										title="2xx / 3xx / 4xx / 5xx, from whole hours"
									>
										Status (hourly)
									</TableHead>
									<SortHead column="s4xx" sort={sort} onSort={onSort}>
										4xx · 5xx
									</SortHead>
									<SortHead column="p50" sort={sort} onSort={onSort}>
										p50
									</SortHead>
									<SortHead column="p95" sort={sort} onSort={onSort}>
										p95
									</SortHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{rows.map((endpoint) => (
									<Fragment key={endpoint.spanName}>
										<EndpointRow
											endpoint={endpoint}
											open={selected === endpoint.spanName}
											onToggle={() => toggle(endpoint.spanName)}
										/>
										{selected === endpoint.spanName ? (
											<TableRow className="hover:bg-transparent">
												<TableCell
													colSpan={COLUMN_COUNT}
													className="bg-muted/20 p-0 whitespace-normal"
												>
													<DetailFrame>
														<EndpointDetail ctx={ctx} endpoint={endpoint} />
													</DetailFrame>
												</TableCell>
											</TableRow>
										) : null}
									</Fragment>
								))}
							</TableBody>
						</Table>
					</div>
				)}
				<p className="text-xs text-muted-foreground">
					Requests, error rate, 4xx, 5xx and latency are exact to the minute. The status bar and the
					endpoint detail come from an hourly table, so they count the partial hours at each end of
					the range whole.
				</p>
				{unserved.length > 0 ? (
					<div className="space-y-2 text-xs text-muted-foreground">
						<p>
							{unserved.length} span {unserved.length === 1 ? "name" : "names"} shaped like an
							endpoint never got a response from this service: outbound calls named after their
							HTTP method. They are not counted above.{" "}
							<Button variant="link" size="xs" onClick={() => setShowUnserved((v) => !v)}>
								{showUnserved ? "Hide" : "Show"}
							</Button>
						</p>
						{showUnserved ? (
							<ul className="space-y-0.5 font-mono" data-testid="api-unserved">
								{unserved.map((e) => (
									<li key={e.spanName}>
										{e.spanName} · {formatNumber(e.requests)}
									</li>
								))}
							</ul>
						) : null}
					</div>
				) : null}
			</section>
		</div>
	)
}

function EndpointRow({
	endpoint,
	open,
	onToggle,
}: {
	endpoint: ApiEndpoint
	open: boolean
	onToggle: () => void
}) {
	const shares = endpoint.errorShares
	return (
		<TableRow
			className={cn("cursor-pointer", open && "bg-muted/40")}
			onClick={onToggle}
			data-endpoint={endpoint.spanName}
		>
			<TableCell className="max-w-[14rem] sm:max-w-[28rem]">
				<button
					type="button"
					className="flex w-full min-w-0 items-center gap-2 text-left outline-none focus-visible:underline"
					aria-expanded={open}
					onClick={(event) => {
						event.stopPropagation()
						onToggle()
					}}
				>
					{open ? (
						<ChevronDownIcon className="size-3 shrink-0" />
					) : (
						<ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" />
					)}
					<span
						className={cn(
							"w-12 shrink-0 text-[10px] font-medium uppercase",
							methodTone(endpoint.method),
						)}
					>
						{endpoint.method}
					</span>
					<span className="truncate font-mono text-xs" title={endpoint.route}>
						{endpoint.route}
					</span>
				</button>
			</TableCell>
			<TableCell className="text-right tabular-nums">{formatNumber(endpoint.requests)}</TableCell>
			<TableCell className="text-right tabular-nums">
				<ErrorRateValue rate={endpoint.errorRate} />
			</TableCell>
			<TableCell>
				<StatusMixBar mix={endpoint.mix} />
			</TableCell>
			<TableCell className="text-right text-xs tabular-nums whitespace-nowrap">
				<span className={shares && shares.s4xx > 0 ? "text-severity-warn" : "text-muted-foreground"}>
					{shares ? formatErrorRate(shares.s4xx) : "—"}
				</span>
				<span className="text-muted-foreground"> · </span>
				<span className={shares && shares.s5xx > 0 ? "text-severity-error" : "text-muted-foreground"}>
					{shares ? formatErrorRate(shares.s5xx) : "—"}
				</span>
			</TableCell>
			<TableCell className="text-right">
				<LatencyValue ms={endpoint.p50Ms} scale="p50" />
			</TableCell>
			<TableCell className="text-right">
				<LatencyValue ms={endpoint.p95Ms} scale="p95" />
			</TableCell>
		</TableRow>
	)
}

const STATUS_TEXT = {
	ok: "text-severity-info",
	redirect: "text-severity-debug",
	client: "text-severity-warn",
	server: "text-severity-error",
	other: "text-muted-foreground",
} as const satisfies Record<ReturnType<typeof statusTone>, string>

const levelLabel = (level: number) => `p${+(level * 100).toFixed(1)}`

function EndpointDetail({ ctx, endpoint }: { ctx: ServiceTabsContext; endpoint: ApiEndpoint }) {
	const detail = useServiceEndpointDetail(ctx, endpoint.spanName)
	if (detail.isPending) return <CenteredSpinner className="h-32" />
	if (failedWithoutData(detail))
		return <ErrorState label="endpoint detail" error={detail.error} onRetry={() => detail.refetch()} />
	if (!detail.data) return null
	const { breakdown, distribution, slowest } = detail.data
	const breakdownTotal = breakdown.reduce((sum, row) => sum + row.estimatedSpanCount, 0)
	const quantiles = distribution?.latencyQuantilesMs ?? []
	const maxQuantile = Math.max(0, ...quantiles)
	const agents = (distribution?.userAgents ?? []).map((agent, i) => ({
		agent,
		count: distribution?.userAgentCounts[i] ?? 0,
	}))
	const maxAgent = Math.max(0, ...agents.map((a) => a.count))
	const hasBody = (distribution?.bodyCount ?? 0) > 0

	return (
		<div className="grid gap-6 p-4 lg:grid-cols-2 [&>section]:min-w-0" data-testid="endpoint-detail">
			<section className="space-y-2">
				<SectionTitle hint={`${formatNumber(breakdownTotal)} responses`}>
					Status and error.type
				</SectionTitle>
				{breakdown.length === 0 ? (
					<p className="text-xs text-muted-foreground">
						No responses with a status in these hours.
					</p>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full text-xs" data-testid="endpoint-breakdown">
							<thead className="text-muted-foreground">
								<tr>
									<th className="py-1 text-left font-normal">Status</th>
									<th className="py-1 text-left font-normal">error.type</th>
									<th className="py-1 text-right font-normal">Responses</th>
									<th className="w-24 py-1 text-right font-normal">Share</th>
								</tr>
							</thead>
							<tbody>
								{breakdown.map((row) => (
									<tr key={`${row.httpStatusCode}|${row.errorType}`} className="border-t">
										<td
											className={cn(
												"py-1 font-mono",
												STATUS_TEXT[statusTone(row.httpStatusCode)],
											)}
										>
											{row.httpStatusCode}
										</td>
										<td
											className="max-w-48 truncate py-1 font-mono"
											title={row.errorType}
										>
											{row.errorType || (
												<span className="text-muted-foreground">—</span>
											)}
										</td>
										<td className="py-1 text-right tabular-nums">
											{formatNumber(row.estimatedSpanCount)}
										</td>
										<td className="py-1 text-right tabular-nums">
											{breakdownTotal > 0
												? formatErrorRate(row.estimatedSpanCount / breakdownTotal)
												: "—"}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</section>

			<section className="space-y-2">
				<SectionTitle hint="Server spans with a status, whole hours">
					Latency distribution
				</SectionTitle>
				{quantiles.length === 0 ? (
					<p className="text-xs text-muted-foreground">No latency recorded in these hours.</p>
				) : (
					<div className="space-y-1" data-testid="endpoint-latency">
						{quantiles.map((ms, i) => {
							const level = ENDPOINT_LATENCY_QUANTILE_LEVELS[i] ?? 0
							return (
								<div
									key={level}
									className="grid grid-cols-[3.5rem_1fr_4.5rem] items-center gap-2 text-xs"
								>
									<span className="text-muted-foreground tabular-nums">
										{levelLabel(level)}
									</span>
									<ShareBar value={ms} max={maxQuantile} />
									<LatencyValue
										ms={ms}
										scale={level >= 0.95 ? "p95" : "p50"}
										className="text-right"
									/>
								</div>
							)
						})}
					</div>
				)}
			</section>

			{hasBody && distribution ? (
				<section className="space-y-2" data-testid="endpoint-body">
					<SectionTitle hint={`${formatNumber(distribution.bodyCount)} requests with a body size`}>
						Request body size
					</SectionTitle>
					{(
						[
							["p50", distribution.bodyP50Bytes],
							["p95", distribution.bodyP95Bytes],
							["max", distribution.bodyMaxBytes],
						] as const
					).map(([label, bytes]) => (
						<div
							key={label}
							className="grid grid-cols-[3.5rem_1fr_4.5rem] items-center gap-2 text-xs"
						>
							<span className="text-muted-foreground">{label}</span>
							<ShareBar value={bytes} max={distribution.bodyMaxBytes} />
							<span className="text-right tabular-nums">{formatBytes(bytes)}</span>
						</div>
					))}
				</section>
			) : null}

			<section className="space-y-2">
				<SectionTitle hint="approximate top 10">Top user agents</SectionTitle>
				{agents.length === 0 ? (
					<p className="text-xs text-muted-foreground">No user agent recorded on these requests.</p>
				) : (
					<ul className="space-y-1.5" data-testid="endpoint-agents">
						{agents.map(({ agent, count }) => (
							<li key={agent} className="space-y-0.5 text-xs">
								<div className="flex items-baseline gap-2">
									<span className="min-w-0 flex-1 truncate font-mono" title={agent}>
										{agent}
									</span>
									<span className="tabular-nums text-muted-foreground">
										{formatNumber(count)}
									</span>
								</div>
								<ShareBar value={count} max={maxAgent} />
							</li>
						))}
					</ul>
				)}
			</section>

			<section className="space-y-2">
				<SectionTitle hint="the slowest per hour and status">Slowest requests</SectionTitle>
				{slowest.length === 0 ? (
					<p className="text-xs text-muted-foreground">None in these hours.</p>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full text-xs" data-testid="endpoint-slowest">
							<thead className="text-muted-foreground">
								<tr>
									<th className="py-1 text-left font-normal">When</th>
									<th className="py-1 text-left font-normal">Status</th>
									<th className="py-1 text-right font-normal">Duration</th>
									<th className="py-1 text-right font-normal">Trace</th>
								</tr>
							</thead>
							<tbody>
								{slowest.map((row) => (
									<tr key={`${row.traceId}|${row.timestampMs}`} className="border-t">
										<td className="py-1 tabular-nums whitespace-nowrap">
											{formatLocalTimestamp(toClickHouseDateTime(row.timestampMs), {
												precision: "s",
											})}
										</td>
										<td
											className={cn(
												"py-1 font-mono",
												STATUS_TEXT[statusTone(row.httpStatusCode)],
											)}
										>
											{row.httpStatusCode}
										</td>
										<td className="py-1 text-right">
											<LatencyValue ms={row.durationMs} scale="p95" />
										</td>
										<td className="py-1 text-right">
											{row.traceId ? (
												<a
													href={hrefFor(
														`/traces/${encodeURIComponent(row.traceId)}`,
													)}
													className="font-mono text-primary hover:underline"
													data-trace-link={row.traceId}
												>
													{row.traceId.slice(0, 8)}
												</a>
											) : (
												"—"
											)}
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

/**
 * An expanded row's content. On a phone the table scrolls sideways, so the
 * detail sticks to the visible left edge and is never wider than the screen;
 * from `md` up it spans the table as usual.
 */
export function DetailFrame({ children }: { children: ReactNode }) {
	return <div className="sticky left-0 max-w-[calc(100vw-2rem)] md:max-w-none">{children}</div>
}

export function CenteredSpinner({ className }: { className?: string }) {
	return (
		<div className={cn("flex h-48 items-center justify-center", className)}>
			<Spinner />
		</div>
	)
}
