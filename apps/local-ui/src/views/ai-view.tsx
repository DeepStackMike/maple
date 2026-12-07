// The AI page (Harbr's fork): LLM calls, tool calls and agent sessions from
// `ai_trace_index`. A KPI strip, breakdowns by service, agent and model that
// filter the page (`service=`, `agent=`, `model=`), and a Calls or Sessions
// table (`view=`) with links into the trace view. Ideas from upstream v0.6.4's
// hosted AI pages (`apps/web/src/native/pages/agent-sessions/`).

import { Fragment, useMemo, useState, type ReactNode } from "react"
import { ChevronDownIcon, ChevronRightIcon, XmarkIcon } from "@maple/ui/components/icons"
import { Badge } from "@maple/ui/components/ui/badge"
import { Button } from "@maple/ui/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@maple/ui/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@maple/ui/components/ui/tabs"
import { ToggleGroup, ToggleGroupItem } from "@maple/ui/components/ui/toggle-group"
import { errorRateClass } from "@maple/ui/lib/error-rate"
import { formatDuration, formatErrorRate, formatNumber } from "@maple/ui/lib/format"
import { cn } from "@maple/ui/lib/utils"
import type { AiBreakdownRow, AiCallRow, AiSessionRow, AiSummaryRow } from "@maple/query-engine/ch/harbr-ai"
import { CenteredSpinner, DetailFrame } from "../components/service-api-tab"
import { MutedBox, SectionTitle } from "../components/service-tabs-parts"
import { RefreshButton, TimeRangeSelect, ToolbarSearch } from "../components/toolbar"
import { EmptyState, ErrorState } from "../components/view-states"
import {
	useAiBreakdowns,
	useAiCalls,
	useAiSessionCalls,
	useAiSessions,
	useAiSummary,
	AI_SESSION_SPAN_LIMIT,
	type AiContext,
} from "../hooks/use-ai"
import { useEnvironment } from "../hooks/use-environment"
import { useNamespaceServices } from "../hooks/use-namespace-services"
import { useRange } from "../hooks/use-range"
import { useTimeWindow } from "../hooks/use-time-window"
import {
	AI_KINDS,
	AI_VIEWS,
	cacheHitShare,
	callFailure,
	callKind,
	callSubject,
	dimensionLabel,
	isPicked,
	parseAiFilters,
	parseAiKind,
	parseAiView,
	promptTokens,
	toggleFilter,
	tokenBreakdownText,
	traceHref,
	uniqueRows,
	type AiDimension,
} from "../lib/ai-page"
import { failedWithoutData } from "../lib/query"
import { useQueryParams, type ParamUpdates } from "../lib/router"
import { formatLocalTimestamp, toClickHouseDateTime, WIDEST_RANGE } from "../lib/time"

const formatTokens = (n: number) => formatNumber(Math.round(n))

export function AiView() {
	const [range, setRange] = useRange()
	const timeWindow = useTimeWindow(range)
	const { bounds } = timeWindow
	const [environment] = useEnvironment()
	const project = useNamespaceServices(bounds)
	const [query, setParams] = useQueryParams()
	const filters = parseAiFilters(query)
	// Query keys hash `filters` by value, so a fresh object each render refetches nothing.
	const ctx: AiContext = { bounds, environment, project, filters }
	const view = parseAiView(query.get("view"))
	const summary = useAiSummary(ctx)

	const activeFilters = (["service", "agent", "model"] as const).filter((key) => filters[key] !== undefined)

	return (
		<div className="flex h-full flex-col" data-testid="ai-view">
			<div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2">
				<h1 className="text-sm font-medium">AI</h1>
				{activeFilters.map((key) => (
					<Badge
						key={key}
						variant="outline"
						className="max-w-full gap-1 px-1.5 py-0 text-[11px]"
						data-filter={key}
					>
						<span className="text-muted-foreground">{key}</span>
						<span className="truncate">{dimensionLabel(key, filters[key] ?? "")}</span>
						<button
							type="button"
							aria-label={`Clear ${key} filter`}
							className="text-muted-foreground hover:text-foreground"
							onClick={() => setParams({ [key]: null, sid: null })}
						>
							<XmarkIcon className="size-3" />
						</button>
					</Badge>
				))}
				<div className="ml-auto flex flex-wrap items-center gap-2">
					<RefreshButton advance={timeWindow.advance} since={summary.dataUpdatedAt} />
					<TimeRangeSelect value={range} onChange={setRange} />
				</div>
			</div>

			<div className="min-h-0 flex-1 overflow-auto">
				{project.error ? (
					<ErrorState label="the project's services" error={project.error} />
				) : summary.isPending ? (
					<CenteredSpinner />
				) : failedWithoutData(summary) ? (
					<ErrorState label="AI calls" error={summary.error} onRetry={() => summary.refetch()} />
				) : !summary.data || summary.data.spans === 0 ? (
					<EmptyState
						title={
							activeFilters.length > 0
								? "No AI spans match these filters in this range"
								: "No AI spans in this range"
						}
						hint="Spans carrying maple_ai.* attributes land here. Widen the range, or clear a filter."
						action={
							range !== WIDEST_RANGE || activeFilters.length > 0 ? (
								<div className="flex flex-wrap justify-center gap-2">
									{activeFilters.length > 0 ? (
										<Button
											variant="outline"
											size="sm"
											data-testid="ai-clear-filters"
											onClick={() =>
												setParams({
													service: null,
													agent: null,
													model: null,
													sid: null,
												})
											}
										>
											Clear filters
										</Button>
									) : null}
									{range !== WIDEST_RANGE ? (
										<Button
											variant="outline"
											size="sm"
											onClick={() => setRange(WIDEST_RANGE)}
										>
											Widen to 30 days
										</Button>
									) : null}
								</div>
							) : undefined
						}
					/>
				) : (
					<div className="min-w-0 space-y-6 p-4">
						<AiKpis summary={summary.data} />
						<Breakdowns ctx={ctx} setParams={setParams} />
						<Tabs
							className="min-w-0 gap-3"
							value={view}
							onValueChange={(next) =>
								setParams({
									view: parseAiView(String(next)) === "sessions" ? "sessions" : null,
									sid: null,
								})
							}
						>
							<div className="border-b">
								<TabsList variant="underline">
									{AI_VIEWS.map((option) => (
										<TabsTrigger
											key={option.key}
											value={option.key}
											className="h-8 text-xs"
											data-testid={`ai-view-${option.key}`}
										>
											{option.label}
										</TabsTrigger>
									))}
								</TabsList>
							</div>
							{/* Only the active panel mounts (Base UI's default), so a hidden view runs no query. */}
							<TabsContent value="calls" className="min-w-0">
								<CallsSection ctx={ctx} query={query} setParams={setParams} />
							</TabsContent>
							<TabsContent value="sessions" className="min-w-0">
								<SessionsSection ctx={ctx} query={query} setParams={setParams} />
							</TabsContent>
						</Tabs>
					</div>
				)}
			</div>
		</div>
	)
}

// ---------------------------------------------------------------------------
// KPI strip
// ---------------------------------------------------------------------------

function Kpi({
	label,
	value,
	sub,
	hint,
	valueClassName,
}: {
	label: string
	value: ReactNode
	sub?: ReactNode
	hint?: string
	valueClassName?: string
}) {
	return (
		<div className="min-w-0 rounded-md border bg-card px-3 py-2" title={hint} data-kpi={label}>
			<div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
				{label}
			</div>
			<div className={cn("text-lg font-semibold tabular-nums", valueClassName)}>{value}</div>
			{sub ? (
				<div className="text-[11px] leading-snug text-muted-foreground tabular-nums">{sub}</div>
			) : null}
		</div>
	)
}

function AiKpis({ summary }: { summary: AiSummaryRow }) {
	const prompt = promptTokens(summary)
	const hit = cacheHitShare(summary)
	const hasCost = summary.cost > 0
	return (
		<section
			className={cn(
				"grid grid-cols-2 gap-3 sm:grid-cols-4",
				hasCost ? "xl:grid-cols-8" : "xl:grid-cols-7",
			)}
			data-testid="ai-kpis"
		>
			<Kpi label="LLM calls" value={formatNumber(summary.llmCalls)} />
			<Kpi label="Tool calls" value={formatNumber(summary.toolCalls)} />
			<Kpi
				label="Errors"
				value={formatNumber(summary.callErrors)}
				sub={`${formatErrorRate(summary.errorRate)} of calls`}
				hint={`LLM ${formatNumber(summary.llmErrors)} · tool ${formatNumber(summary.toolErrors)}`}
				valueClassName={
					summary.callErrors > 0 ? errorRateClass(summary.errorRate, { neutral: "" }) : undefined
				}
			/>
			<Kpi
				label="Input tokens"
				value={formatTokens(prompt)}
				sub={`${formatTokens(summary.inputTokens)} new · ${formatTokens(summary.cacheReadTokens)} read · ${formatTokens(summary.cacheWriteTokens)} write`}
				hint={`Uncached input, cache read and cache write${hit === null ? "" : `; ${formatErrorRate(hit)} read from cache`}`}
			/>
			<Kpi
				label="Output tokens"
				value={formatTokens(summary.outputTokens)}
				sub={
					summary.reasoningTokens > 0
						? `${formatTokens(summary.reasoningTokens)} reasoning`
						: undefined
				}
				hint="Output; reasoning tokens are counted apart"
			/>
			<Kpi label="LLM p50" value={summary.llmCalls > 0 ? formatDuration(summary.p50LlmMs) : "—"} />
			<Kpi label="LLM p95" value={summary.llmCalls > 0 ? formatDuration(summary.p95LlmMs) : "—"} />
			{hasCost ? <Kpi label="Cost" value={formatCost(summary.cost)} /> : null}
		</section>
	)
}

const formatCost = (cost: number) => `$${cost < 1 ? cost.toFixed(4) : cost.toFixed(2)}`

// ---------------------------------------------------------------------------
// Breakdowns
// ---------------------------------------------------------------------------

const BREAKDOWNS: ReadonlyArray<{ key: AiDimension; title: string; hint: string }> = [
	{ key: "service", title: "By service", hint: "LLM and tool calls" },
	{ key: "agent", title: "By agent", hint: "Tool calls rarely name their agent" },
	{ key: "model", title: "By model", hint: "LLM calls" },
]

function Breakdowns({ ctx, setParams }: { ctx: AiContext; setParams: (updates: ParamUpdates) => void }) {
	const breakdowns = useAiBreakdowns(ctx)
	if (breakdowns.isPending) return <CenteredSpinner className="h-32" />
	if (failedWithoutData(breakdowns))
		return <ErrorState label="breakdowns" error={breakdowns.error} onRetry={() => breakdowns.refetch()} />
	if (!breakdowns.data) return null
	const data = breakdowns.data
	return (
		<section className="grid min-w-0 gap-3 lg:grid-cols-2 2xl:grid-cols-3" data-testid="ai-breakdowns">
			{BREAKDOWNS.map(({ key, title, hint }) => (
				<div key={key} className="min-w-0 space-y-2">
					<SectionTitle hint={hint}>{title}</SectionTitle>
					<BreakdownTable
						dimension={key}
						rows={data[key]}
						selected={ctx.filters[key]}
						onPick={(name) =>
							setParams({ [key]: toggleFilter(ctx.filters[key], name), sid: null })
						}
					/>
				</div>
			))}
		</section>
	)
}

function BreakdownTable({
	dimension,
	rows,
	selected,
	onPick,
}: {
	dimension: AiDimension
	rows: ReadonlyArray<AiBreakdownRow>
	selected: string | undefined
	onPick: (name: string) => void
}) {
	if (rows.length === 0) return <MutedBox>No calls.</MutedBox>
	return (
		<div className="rounded-md border">
			<Table data-testid={`ai-breakdown-${dimension}`} className="[&_td]:px-2 [&_th]:px-2">
				<TableHeader>
					<TableRow>
						<TableHead>
							{dimension === "service" ? "Service" : dimension === "agent" ? "Agent" : "Model"}
						</TableHead>
						<TableHead className="text-right">Calls</TableHead>
						<TableHead className="text-right">Tokens</TableHead>
						<TableHead className="text-right">Errors</TableHead>
						<TableHead className="text-right">p95</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{rows.map((row) => {
						const isSelected = isPicked(selected, row.name)
						const calls = row.llmCalls + row.toolCalls
						return (
							<TableRow
								key={row.name}
								className={cn("cursor-pointer", isSelected && "bg-muted/60")}
								onClick={() => onPick(row.name)}
								data-breakdown-row={row.name}
							>
								<TableCell className="max-w-[9rem] sm:max-w-[14rem]">
									<button
										type="button"
										aria-pressed={isSelected}
										className={cn(
											"block w-full truncate text-left text-xs outline-none focus-visible:underline",
											row.name === "" && "text-muted-foreground italic",
											isSelected && "font-medium",
										)}
										title={
											isSelected
												? "Clear this filter"
												: `Show only ${dimensionLabel(dimension, row.name)}`
										}
										onClick={(event) => {
											event.stopPropagation()
											onPick(row.name)
										}}
									>
										{dimensionLabel(dimension, row.name)}
									</button>
								</TableCell>
								<TableCell
									className="text-right text-xs tabular-nums"
									title={`${formatNumber(row.llmCalls)} LLM · ${formatNumber(row.toolCalls)} tool`}
								>
									{formatNumber(calls)}
								</TableCell>
								<TableCell
									className="text-right text-xs tabular-nums"
									title={tokenBreakdownText(row, formatTokens)}
								>
									{row.tokens > 0 ? formatTokens(row.tokens) : "—"}
								</TableCell>
								<TableCell
									className={cn(
										"text-right text-xs tabular-nums",
										row.callErrors > 0 ? "text-severity-error" : "text-muted-foreground",
									)}
								>
									{formatNumber(row.callErrors)}
								</TableCell>
								<TableCell className="text-right text-xs">
									{row.llmCalls > 0 ? formatDuration(row.p95LlmMs) : "—"}
								</TableCell>
							</TableRow>
						)
					})}
				</TableBody>
			</Table>
		</div>
	)
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

function CallsSection({
	ctx,
	query,
	setParams,
}: {
	ctx: AiContext
	query: URLSearchParams
	setParams: (updates: ParamUpdates) => void
}) {
	const kind = parseAiKind(query.get("kind"))
	const search = query.get("q") ?? ""
	const calls = useAiCalls(ctx, kind, search)
	const rows = useMemo(() => calls.data?.pages.flatMap((page) => page.rows) ?? [], [calls.data])

	return (
		<section className="min-w-0 space-y-2" data-testid="ai-calls">
			<div className="flex flex-wrap items-center gap-3">
				<ToggleGroup
					value={[kind]}
					onValueChange={(values) => {
						const next = values.find((value) => value !== kind)
						if (next === "llm" || next === "tool" || next === "all")
							setParams({ kind: next === "llm" ? null : next })
					}}
					variant="outline"
					size="sm"
					aria-label="Which calls"
					className="shrink-0"
				>
					{AI_KINDS.map((option) => (
						<ToggleGroupItem key={option.key} value={option.key} data-kind={option.key}>
							{option.label}
						</ToggleGroupItem>
					))}
				</ToggleGroup>
				<span className="text-xs text-muted-foreground tabular-nums" data-testid="ai-calls-count">
					{calls.hasNextPage ? `${formatNumber(rows.length)}+` : formatNumber(rows.length)}{" "}
					{kind === "all" ? "spans" : "calls"}
				</span>
				<ToolbarSearch
					query={search}
					onSearch={(value) => setParams({ q: value ?? null })}
					placeholder="Search agent, model, tool"
					className="ml-auto w-full sm:w-64"
				/>
			</div>
			{calls.isPending ? (
				<CenteredSpinner className="h-32" />
			) : failedWithoutData(calls) ? (
				<ErrorState label="calls" error={calls.error} onRetry={() => calls.refetch()} />
			) : rows.length === 0 ? (
				<MutedBox>
					{search
						? `No ${kind === "tool" ? "tool call" : kind === "llm" ? "LLM call" : "span"} matches “${search}”.`
						: kind === "tool"
							? "No tool calls in this range."
							: kind === "llm"
								? "No LLM calls in this range."
								: "No AI spans in this range."}
				</MutedBox>
			) : (
				<>
					<CallsTable rows={rows} showService testId="ai-calls-table" />
					{calls.hasNextPage ? (
						<div className="flex justify-center">
							<Button
								variant="outline"
								size="sm"
								onClick={() => calls.fetchNextPage()}
								disabled={calls.isFetchingNextPage}
								data-testid="ai-calls-more"
							>
								{calls.isFetchingNextPage ? "Loading…" : "Load more"}
							</Button>
						</div>
					) : null}
				</>
			)}
		</section>
	)
}

const CALL_COLUMNS = 8

function CallsTable({
	rows,
	showService,
	testId,
	nested = false,
}: {
	rows: ReadonlyArray<AiCallRow>
	showService: boolean
	testId: string
	/** Inside an expanded row that already sticks to the screen's edge: no second frame. */
	nested?: boolean
}) {
	const columns = showService ? CALL_COLUMNS : CALL_COLUMNS - 1
	const Frame = nested ? Fragment : DetailFrame
	return (
		<div className="rounded-md border">
			<Table data-testid={testId}>
				<TableHeader>
					<TableRow>
						<TableHead>Time</TableHead>
						{showService ? <TableHead>Service</TableHead> : null}
						<TableHead>Agent</TableHead>
						<TableHead>Model or tool</TableHead>
						<TableHead className="text-right">Tokens</TableHead>
						<TableHead className="text-right">Duration</TableHead>
						<TableHead>Status</TableHead>
						<TableHead className="text-right">Trace</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{rows.map((row) => {
						const failure = callFailure(row)
						const kind = callKind(row)
						return (
							<Fragment key={`${row.traceId}:${row.spanId}`}>
								<TableRow data-call={row.spanId} className={cn(failure && "border-b-0")}>
									<TableCell
										className="text-xs whitespace-nowrap tabular-nums"
										title={`${row.timestamp} UTC`}
									>
										{formatLocalTimestamp(row.timestamp)}
									</TableCell>
									{showService ? (
										<TableCell className="max-w-[9rem] truncate text-xs">
											{row.serviceName}
										</TableCell>
									) : null}
									<TableCell
										className={cn(
											"max-w-[9rem] truncate text-xs",
											!row.agentName && "text-muted-foreground",
										)}
									>
										{row.agentName || "—"}
									</TableCell>
									<TableCell className="max-w-[14rem] text-xs">
										<span className="flex min-w-0 items-center gap-1.5">
											<Badge
												variant={kind === "Tool" ? "info" : "muted"}
												size="xs"
												className="shrink-0"
											>
												{kind}
											</Badge>
											<span
												className="truncate font-mono"
												title={
													row.isToolCall === 1 && row.toolDescription
														? row.toolDescription
														: undefined
												}
											>
												{callSubject(row) || (
													<span className="text-muted-foreground">—</span>
												)}
											</span>
										</span>
									</TableCell>
									<TableCell
										className="text-right text-xs tabular-nums whitespace-nowrap"
										title={tokenBreakdownText(row, formatTokens)}
									>
										{row.tokens > 0 ? (
											<>
												{formatTokens(promptTokens(row))}
												<span className="text-muted-foreground"> → </span>
												{formatTokens(row.outputTokens + row.reasoningTokens)}
											</>
										) : (
											<span className="text-muted-foreground">—</span>
										)}
									</TableCell>
									<TableCell className="text-right text-xs">
										{formatDuration(row.durationMs)}
									</TableCell>
									<TableCell className="text-xs">
										{failure ? (
											<span className="font-medium text-severity-error">Error</span>
										) : (
											<span className="text-muted-foreground">OK</span>
										)}
									</TableCell>
									<TableCell className="text-right text-xs">
										<a
											href={traceHref(row.traceId, row.spanId)}
											className="font-mono text-primary hover:underline"
											data-trace-link={row.traceId}
											data-span={row.spanId}
										>
											{row.traceId.slice(0, 8)}
										</a>
									</TableCell>
								</TableRow>
								{failure ? (
									<TableRow className="hover:bg-transparent" data-call-error={row.spanId}>
										<TableCell
											colSpan={columns}
											className="bg-severity-error/5 pt-0 whitespace-normal"
										>
											<Frame>
												<div className="space-y-1 text-xs">
													<div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
														{failure.type ? (
															<span className="shrink-0 font-mono font-medium text-severity-error">
																{failure.type}
															</span>
														) : null}
														<span className="line-clamp-3 min-w-0 break-all text-muted-foreground">
															{failure.message || "No status message"}
														</span>
													</div>
													{failure.toolResult ? (
														<details>
															<summary className="cursor-pointer text-muted-foreground">
																Tool result
															</summary>
															<pre className="mt-1 max-h-48 overflow-auto rounded border bg-muted/30 p-2 font-mono text-[11px] whitespace-pre-wrap break-all">
																{failure.toolResult}
															</pre>
														</details>
													) : null}
												</div>
											</Frame>
										</TableCell>
									</TableRow>
								) : null}
							</Fragment>
						)
					})}
				</TableBody>
			</Table>
		</div>
	)
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

const SESSION_COLUMNS = 9

function SessionsSection({
	ctx,
	query,
	setParams,
}: {
	ctx: AiContext
	query: URLSearchParams
	setParams: (updates: ParamUpdates) => void
}) {
	const search = query.get("q") ?? ""
	const selected = query.get("sid") ?? undefined
	const sessions = useAiSessions(ctx, search)
	const rows = useMemo(
		() => uniqueRows(sessions.data?.pages ?? [], (session) => session.sessionId),
		[sessions.data],
	)

	return (
		<section className="min-w-0 space-y-2" data-testid="ai-sessions">
			<div className="flex flex-wrap items-center gap-3">
				<span className="text-xs text-muted-foreground tabular-nums" data-testid="ai-sessions-count">
					{sessions.hasNextPage ? `${formatNumber(rows.length)}+` : formatNumber(rows.length)}{" "}
					sessions
				</span>
				<ToolbarSearch
					query={search}
					onSearch={(value) => setParams({ q: value ?? null, sid: null })}
					placeholder="Search agent, model, tool"
					className="ml-auto w-full sm:w-64"
				/>
			</div>
			{sessions.isPending ? (
				<CenteredSpinner className="h-32" />
			) : failedWithoutData(sessions) ? (
				<ErrorState label="sessions" error={sessions.error} onRetry={() => sessions.refetch()} />
			) : rows.length === 0 ? (
				<MutedBox>
					{search
						? `No session has a span matching “${search}”.`
						: "No AI trace in this range carries a session id (maple_ai.session.id)."}
				</MutedBox>
			) : (
				<>
					<div className="rounded-md border">
						<Table data-testid="ai-sessions-table">
							<TableHeader>
								<TableRow>
									<TableHead>Session</TableHead>
									<TableHead>First</TableHead>
									<TableHead>Last</TableHead>
									<TableHead>Service</TableHead>
									<TableHead>Agents</TableHead>
									<TableHead className="text-right">LLM</TableHead>
									<TableHead className="text-right">Tools</TableHead>
									<TableHead className="text-right">Tokens</TableHead>
									<TableHead className="text-right">Errors</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{rows.map((session) => (
									<Fragment key={session.sessionId}>
										<SessionRow
											session={session}
											open={selected === session.sessionId}
											onToggle={() =>
												setParams({
													sid:
														selected === session.sessionId
															? null
															: session.sessionId,
												})
											}
										/>
										{selected === session.sessionId ? (
											<TableRow className="hover:bg-transparent">
												<TableCell
													colSpan={SESSION_COLUMNS}
													className="bg-muted/20 p-0 whitespace-normal"
												>
													<DetailFrame>
														<SessionCalls
															ctx={ctx}
															sessionId={session.sessionId}
														/>
													</DetailFrame>
												</TableCell>
											</TableRow>
										) : null}
									</Fragment>
								))}
							</TableBody>
						</Table>
					</div>
					{sessions.hasNextPage ? (
						<div className="flex justify-center">
							<Button
								variant="outline"
								size="sm"
								onClick={() => sessions.fetchNextPage()}
								disabled={sessions.isFetchingNextPage}
								data-testid="ai-sessions-more"
							>
								{sessions.isFetchingNextPage ? "Loading…" : "Load more"}
							</Button>
						</div>
					) : null}
				</>
			)}
			<p className="text-xs text-muted-foreground">
				A session is every trace in which an AI span carries its{" "}
				<span className="font-mono">maple_ai.session.id</span>, and every AI span of those traces,
				within the range picked. Its counts are over the spans that match the filters and search.
			</p>
		</section>
	)
}

const msLabel = (ms: number) => formatLocalTimestamp(toClickHouseDateTime(ms), { precision: "s" })

function SessionRow({
	session,
	open,
	onToggle,
}: {
	session: AiSessionRow
	open: boolean
	onToggle: () => void
}) {
	return (
		<TableRow
			className={cn("cursor-pointer", open && "bg-muted/40")}
			onClick={onToggle}
			data-session={session.sessionId}
		>
			<TableCell className="max-w-[10rem]">
				<button
					type="button"
					className="flex w-full min-w-0 items-center gap-1.5 text-left outline-none focus-visible:underline"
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
					<span className="truncate font-mono text-xs" title={session.sessionId}>
						{session.sessionId}
					</span>
				</button>
			</TableCell>
			<TableCell className="text-xs whitespace-nowrap tabular-nums">
				{msLabel(session.firstTimestampMs)}
			</TableCell>
			<TableCell className="text-xs whitespace-nowrap tabular-nums">
				{msLabel(session.lastTimestampMs)}
			</TableCell>
			<TableCell className="max-w-[9rem] truncate text-xs">{session.services.join(", ")}</TableCell>
			<TableCell
				className={cn(
					"max-w-[12rem] truncate text-xs",
					session.agents.length === 0 && "text-muted-foreground",
				)}
				title={session.agents.join(", ")}
			>
				{session.agents.length > 0 ? session.agents.join(", ") : "—"}
			</TableCell>
			<TableCell className="text-right text-xs tabular-nums">
				{formatNumber(session.llmCalls)}
			</TableCell>
			<TableCell className="text-right text-xs tabular-nums">
				{formatNumber(session.toolCalls)}
			</TableCell>
			<TableCell
				className="text-right text-xs tabular-nums"
				title={tokenBreakdownText(session, formatTokens)}
			>
				{session.tokens > 0 ? formatTokens(session.tokens) : "—"}
			</TableCell>
			<TableCell
				className={cn(
					"text-right text-xs tabular-nums",
					session.callErrors > 0 ? "text-severity-error" : "text-muted-foreground",
				)}
			>
				{formatNumber(session.callErrors)}
			</TableCell>
		</TableRow>
	)
}

function SessionCalls({ ctx, sessionId }: { ctx: AiContext; sessionId: string }) {
	const [pickedAll, setPickedAll] = useState(false)
	const calls = useAiSessionCalls(ctx, sessionId, "calls")
	// A session whose framework marks no LLM or tool call (Mastra before reef-agents' fix)
	// still has its agent and workflow spans: show those rather than nothing.
	const noCalls = calls.data !== undefined && calls.data.rows.length === 0
	const showAll = pickedAll || noCalls
	const all = useAiSessionCalls(ctx, sessionId, "all", showAll)
	const shown = showAll ? all : calls
	const rows = shown.data?.rows ?? []
	const services = new Set(rows.map((row) => row.serviceName))
	return (
		<div className="space-y-2 p-3" data-testid="ai-session-calls" data-spans={showAll ? "all" : "calls"}>
			{shown.isPending ? (
				<CenteredSpinner className="h-20" />
			) : failedWithoutData(shown) ? (
				<ErrorState label="the session's spans" error={shown.error} onRetry={() => shown.refetch()} />
			) : rows.length === 0 ? (
				<MutedBox>No AI spans in this session in this range.</MutedBox>
			) : (
				<>
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
						<SectionTitle>
							{shown.data?.truncated
								? `First ${formatNumber(rows.length)}`
								: formatNumber(rows.length)}{" "}
							{showAll ? "spans" : "calls"}
						</SectionTitle>
						<span className="text-xs text-muted-foreground">
							{noCalls
								? "No LLM or tool call is marked in this session: its agent and workflow spans, in order"
								: showAll
									? "Every AI span, in order"
									: "LLM and tool calls, in order"}
						</span>
						{noCalls ? null : (
							<Button
								variant="link"
								size="xs"
								className="ml-auto"
								data-testid="ai-session-spans-toggle"
								onClick={() => setPickedAll((v) => !v)}
							>
								{showAll ? "Calls only" : "All spans"}
							</Button>
						)}
					</div>
					<CallsTable
						rows={rows}
						showService={services.size > 1}
						testId="ai-session-calls-table"
						nested
					/>
					{shown.data?.truncated ? (
						<p className="text-xs text-muted-foreground">
							Showing the first {formatNumber(AI_SESSION_SPAN_LIMIT)}; open a trace for the
							rest.
						</p>
					) : null}
				</>
			)}
		</div>
	)
}
