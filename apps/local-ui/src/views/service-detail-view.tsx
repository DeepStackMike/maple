import { useMemo } from "react"
import { ArrowLeftIcon } from "@maple/ui/components/icons"
import { Badge } from "@maple/ui/components/ui/badge"
import { Button } from "@maple/ui/components/ui/button"
import { LatencyValue } from "@maple/ui/components/latency-value"
import { latencyToneClass } from "@maple/ui/lib/latency-tone"
import { ServiceDot } from "@maple/ui/components/service-dot"
import { Spinner } from "@maple/ui/components/ui/spinner"
import {
	ApdexAreaChart,
	ChartSkeleton,
	ErrorRateAreaChart,
	LatencyLineChart,
	ThroughputAreaChart,
} from "@maple/ui/components/charts"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@maple/ui/components/ui/table"
import { formatDuration, formatErrorRate, formatNumber } from "@maple/ui/lib/format"
import { errorRateClass } from "@maple/ui/lib/error-rate"
import { ErrorRateValue } from "@maple/ui/components/error-rate-value"
import { cn } from "@maple/ui/lib/utils"
import {
	useLocalServiceGoldenSignals,
	useLocalServiceOperations,
	useLocalServiceOperationsTimeseries,
	useLocalServiceOverview,
} from "../hooks/use-local-service-detail"
import { useHideHealthChecks } from "../hooks/use-hide-health-checks"
import { useRange } from "../hooks/use-range"
import { useTimeWindow } from "../hooks/use-time-window"
import { hrefFor } from "../lib/router"
import { chartWindow, rangeWindowSeconds, WIDEST_RANGE, type TimeBounds } from "../lib/time"
import { LinkRow, RowLink } from "../components/row-link"
import { SeriesChart } from "../components/series-chart"
import { HideHealthChecksToggle, RefreshButton, TimeRangeSelect } from "../components/toolbar"
import type { GoldenSignalPoint } from "../lib/golden-signals"
import { EmptyState, ErrorState } from "../components/view-states"
import { failedWithoutData } from "../lib/query"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@maple/ui/components/ui/tabs"
import { useEnvironment } from "../hooks/use-environment"
import { useNamespaceServices } from "../hooks/use-namespace-services"
import { inProject, type ServiceTabsContext } from "../hooks/use-service-tabs"
import { useQueryParams } from "../lib/router"
import { parseServiceTab, SERVICE_TAB_PARAMS, SERVICE_TABS, type ServiceTab } from "../lib/service-tabs"
import { ServiceApiTab } from "../components/service-api-tab"
import { ServiceDependenciesTab } from "../components/service-dependencies-tab"

const CHART_SERIES_LIMIT = 8

interface ServiceDetailViewProps {
	serviceName: string
	backLabel: string
	onBack: () => void
}

/**
 * Drill-down to traces touching this service. Span scope: most services never
 * own a trace's root span, so a root-scoped search would come back empty.
 */
function tracesHref(serviceName: string, range: string, spanName?: string): string {
	const params = new URLSearchParams({ scope: "spans", service: serviceName, range })
	if (spanName) params.set("span", spanName)
	return hrefFor("/traces", params)
}

export function ServiceDetailView({ serviceName, backLabel, onBack }: ServiceDetailViewProps) {
	const [range, setRange] = useRange()
	const timeWindow = useTimeWindow(range)
	const { bounds } = timeWindow
	const [hideHealthChecks, setHideHealthChecks] = useHideHealthChecks()

	const overview = useLocalServiceOverview(serviceName, bounds)
	// The header's environment badges and refresh hint read the overview on every
	// tab; the Overview's own charts and table mount with that tab only.
	const stats = overview.data?.stats

	// Harbr: the API and Dependencies tabs (`tab=api|deps`; the overview carries no param).
	const [query, setParams] = useQueryParams()
	const tab = parseServiceTab(query.get("tab"))
	const [environment] = useEnvironment()
	const project = useNamespaceServices(bounds)
	const tabsCtx: ServiceTabsContext = { serviceName, bounds, environment, project }
	const windowSeconds = rangeWindowSeconds(range)
	// The API and Dependencies tabs wait for the header's project to resolve; a
	// failed lookup says so rather than leaving their queries skipped forever.
	const projectGate = project.error ? (
		<ErrorState label="the project's services" error={project.error} />
	) : !project.isPending && !inProject(tabsCtx) ? (
		<div className="flex h-full items-center justify-center">
			<EmptyState
				title={`${serviceName} is not in the ${project.namespace ?? ""} project`}
				hint="Pick its project, or all projects, in the header."
			/>
		</div>
	) : null
	const openTab = (next: ServiceTab) => {
		const clear: Record<string, null> = {}
		for (const key of SERVICE_TAB_PARAMS[tab]) clear[key] = null
		setParams({ ...clear, tab: next === "overview" ? null : next })
	}

	return (
		<div className="flex h-full flex-col">
			<div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2">
				<Button variant="ghost" size="sm" onClick={onBack} className="gap-1.5">
					<ArrowLeftIcon />
					{backLabel}
				</Button>
				<span className="flex min-w-0 items-center gap-2">
					<ServiceDot serviceName={serviceName} />
					<span className="truncate text-sm font-medium">{serviceName}</span>
				</span>
				{stats?.deploymentEnvironments.map((environment) => (
					<Badge key={environment} variant="outline" className="px-1.5 py-0 text-[10px]">
						{environment}
					</Badge>
				))}
				<div className="ml-auto flex flex-wrap items-center gap-2">
					{tab !== "deps" ? (
						<HideHealthChecksToggle hidden={hideHealthChecks} onChange={setHideHealthChecks} />
					) : null}
					<Button variant="outline" size="sm" render={<a href={tracesHref(serviceName, range)} />}>
						View traces
					</Button>
					<RefreshButton advance={timeWindow.advance} since={overview.dataUpdatedAt} />
					<TimeRangeSelect value={range} onChange={setRange} />
				</div>
			</div>

			<Tabs
				className="flex min-h-0 flex-1 flex-col gap-0"
				value={tab}
				onValueChange={(next) => openTab(parseServiceTab(String(next)))}
			>
				<div className="shrink-0 border-b px-4">
					<TabsList variant="underline">
						{SERVICE_TABS.map((option) => (
							<TabsTrigger
								key={option.key}
								value={option.key}
								className="h-8 text-xs"
								data-testid={`service-tab-${option.key}`}
							>
								{option.label}
							</TabsTrigger>
						))}
					</TabsList>
				</div>

				{/* Only the active panel mounts (Base UI's default), so a hidden tab runs no query. */}
				<TabsContent value="overview" className="min-h-0 flex-1 overflow-auto">
					<OverviewTab
						serviceName={serviceName}
						range={range}
						setRange={setRange}
						bounds={bounds}
						hideHealthChecks={hideHealthChecks}
						overview={overview}
					/>
				</TabsContent>
				<TabsContent value="api" className="min-h-0 flex-1 overflow-auto">
					{projectGate ?? (
						<ServiceApiTab
							ctx={tabsCtx}
							windowSeconds={windowSeconds}
							hideHealthChecks={hideHealthChecks}
							query={query}
							setParams={setParams}
						/>
					)}
				</TabsContent>
				<TabsContent value="deps" className="min-h-0 flex-1 overflow-auto">
					{projectGate ?? (
						<ServiceDependenciesTab ctx={tabsCtx} query={query} setParams={setParams} />
					)}
				</TabsContent>
			</Tabs>
		</div>
	)
}

/** The Overview tab's body: its own queries mount and run only while it is shown. */
function OverviewTab({
	serviceName,
	range,
	setRange,
	bounds,
	hideHealthChecks,
	overview,
}: {
	serviceName: string
	range: string
	setRange: (range: string) => void
	bounds: TimeBounds
	hideHealthChecks: boolean
	overview: ReturnType<typeof useLocalServiceOverview>
}) {
	const operations = useLocalServiceOperations(serviceName, bounds, hideHealthChecks)
	const topSpanNames = useMemo(
		() => (operations.data ?? []).slice(0, CHART_SERIES_LIMIT).map((op) => op.spanName),
		[operations.data],
	)
	const firstSeenMs = overview.data?.firstSeenMs ?? null
	const chart = useMemo(() => chartWindow(bounds, firstSeenMs), [bounds, firstSeenMs])
	const timeseries = useLocalServiceOperationsTimeseries(serviceName, topSpanNames, bounds, chart)
	const goldenSignals = useLocalServiceGoldenSignals(serviceName, bounds, chart)
	const stats = overview.data?.stats

	return overview.isPending ? (
		<div className="flex h-full items-center justify-center">
			<Spinner />
		</div>
	) : failedWithoutData(overview) ? (
		<ErrorState label="service" error={overview.error} onRetry={() => overview.refetch()} />
	) : !stats ? (
		<div className="flex h-full flex-col items-center justify-center gap-3">
			<EmptyState
				title="No spans from this service in this range"
				hint="Widen the time range, or send some traffic to this service."
			/>
			{range !== WIDEST_RANGE ? (
				<Button variant="outline" size="sm" onClick={() => setRange(WIDEST_RANGE)}>
					Widen to 30 days
				</Button>
			) : null}
		</div>
	) : (
		<div className="space-y-6 p-4">
			<section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
				<StatCard label="Spans" value={formatNumber(stats.spanCount)} />
				<StatCard
					label="Errors"
					value={formatNumber(stats.errorCount)}
					danger={stats.errorCount > 0}
				/>
				<StatCard
					label="Error rate"
					value={formatErrorRate(stats.errorRate)}
					valueClassName={errorRateClass(stats.errorRate, { neutral: "" })}
				/>
				<StatCard
					label="p50"
					value={formatDuration(stats.p50LatencyMs)}
					valueClassName={latencyToneClass(stats.p50LatencyMs, "p50")}
				/>
				<StatCard
					label="p95"
					value={formatDuration(stats.p95LatencyMs)}
					valueClassName={latencyToneClass(stats.p95LatencyMs, "p95")}
				/>
				<StatCard
					label="p99"
					value={formatDuration(stats.p99LatencyMs)}
					valueClassName={latencyToneClass(stats.p99LatencyMs, "p99")}
				/>
			</section>

			{failedWithoutData(goldenSignals) ? (
				<ErrorState
					label="service charts"
					error={goldenSignals.error}
					onRetry={() => goldenSignals.refetch()}
				/>
			) : (
				<GoldenSignals points={goldenSignals.data} isPending={goldenSignals.isPending} />
			)}

			<section className="space-y-2">
				<h3 className="text-sm font-medium">Throughput by operation</h3>
				<SeriesChart
					points={timeseries.data}
					window={chart}
					fill="zero"
					unit="requests_per_sec"
					isPending={timeseries.isPending && topSpanNames.length > 0}
				/>
			</section>

			<section className="space-y-2">
				<h3 className="text-sm font-medium">Top operations</h3>
				{operations.isPending ? (
					<div className="flex h-24 items-center justify-center rounded-md border">
						<Spinner />
					</div>
				) : failedWithoutData(operations) ? (
					<ErrorState
						label="operations"
						error={operations.error}
						onRetry={() => operations.refetch()}
					/>
				) : (operations.data ?? []).length === 0 ? (
					<div className="flex h-24 items-center justify-center rounded-md border text-sm text-muted-foreground">
						{hideHealthChecks
							? "No operations in this range, other than health checks."
							: "No operations recorded in this range."}
					</div>
				) : (
					<div className="rounded-md border">
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Operation</TableHead>
									<TableHead className="text-right">Spans</TableHead>
									<TableHead className="text-right">Errors</TableHead>
									<TableHead className="text-right">Error rate</TableHead>
									<TableHead className="text-right">Avg</TableHead>
									<TableHead className="text-right">p50</TableHead>
									<TableHead className="text-right">p95</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{(operations.data ?? []).map((op) => (
									<LinkRow key={op.spanName}>
										<TableCell className="max-w-96 truncate font-mono text-xs">
											<RowLink
												href={tracesHref(serviceName, range, op.spanName)}
												label={`Traces with ${op.spanName}`}
											>
												{op.spanName}
											</RowLink>
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{formatNumber(op.estimatedSpanCount || op.spanCount)}
										</TableCell>
										<TableCell
											className={cn(
												"text-right tabular-nums",
												op.errorCount > 0 && "text-severity-error",
											)}
										>
											{formatNumber(op.estimatedErrorCount || op.errorCount)}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											<ErrorRateValue rate={op.errorRate} />
										</TableCell>
										<TableCell className="text-right">
											<LatencyValue ms={op.avgDurationMs} scale="avg" />
										</TableCell>
										<TableCell className="text-right">
											<LatencyValue ms={op.p50DurationMs} scale="p50" />
										</TableCell>
										<TableCell className="text-right">
											<LatencyValue ms={op.p95DurationMs} scale="p95" />
										</TableCell>
									</LinkRow>
								))}
							</TableBody>
						</Table>
					</div>
				)}
			</section>
		</div>
	)
}

function StatCard({
	label,
	value,
	danger,
	valueClassName,
}: {
	label: string
	value: string
	danger?: boolean
	/** Applied after `danger`, so it wins: carries the latency magnitude ramp. */
	valueClassName?: string
}) {
	return (
		<div className="rounded-md border bg-card px-3 py-2">
			<div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
				{label}
			</div>
			<div
				className={cn(
					"text-lg font-semibold tabular-nums",
					danger && "text-severity-error",
					valueClassName,
				)}
			>
				{value}
			</div>
		</div>
	)
}

const GOLDEN_CHART_CLASS = "h-44 w-full"

/** The four charts web's service page opens with: latency, throughput, Apdex, error rate. */
function GoldenSignals({
	points,
	isPending,
}: {
	points: ReadonlyArray<GoldenSignalPoint> | undefined
	isPending: boolean
}) {
	const data = useMemo(() => (points ? [...points] : []), [points])
	const tiles = [
		{
			title: "Latency",
			chart: (
				<LatencyLineChart
					data={data}
					className={GOLDEN_CHART_CLASS}
					legend="visible"
					tooltip="visible"
				/>
			),
		},
		{
			title: "Throughput",
			chart: (
				<ThroughputAreaChart
					data={data}
					className={GOLDEN_CHART_CLASS}
					tooltip="visible"
					rateMode="per_second"
				/>
			),
		},
		{
			title: "Apdex",
			chart: <ApdexAreaChart data={data} className={GOLDEN_CHART_CLASS} tooltip="visible" />,
		},
		{
			title: "Error rate",
			chart: <ErrorRateAreaChart data={data} className={GOLDEN_CHART_CLASS} tooltip="visible" />,
		},
	]
	return (
		<section className="grid gap-3 md:grid-cols-2">
			{tiles.map((tile) => (
				<div key={tile.title} className="space-y-2 rounded-md border p-3">
					<h3 className="text-sm font-medium">{tile.title}</h3>
					{isPending ? <ChartSkeleton variant="area" className={GOLDEN_CHART_CLASS} /> : tile.chart}
				</div>
			))}
		</section>
	)
}
