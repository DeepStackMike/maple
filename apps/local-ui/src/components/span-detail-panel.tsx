// Intentionally divergent from the web app's `@/components/traces/span-detail-panel`:
// that one is wired to effect-atom, infra correlation, and timezone preferences local
// mode doesn't have. The shareable pieces (AttributesSection, SeverityBadge,
// HttpSpanLabel, format/colors libs) already come from @maple/ui.

import { useMemo, useState } from "react"
import { HttpSpanLabel } from "@maple/ui/components/traces/http-span-label"
import { SeverityBadge } from "@maple/ui/components/logs/severity-badge"
import { Badge } from "@maple/ui/components/ui/badge"
import { KeyValue, KeyValueList } from "@maple/ui/components/ui/key-value"
import { Skeleton, SkeletonList } from "@maple/ui/components/ui/skeleton"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@maple/ui/components/ui/tabs"
import { ScrollArea } from "@maple/ui/components/ui/scroll-area"
import { XmarkIcon, ClockIcon, CircleInfoIcon, FileIcon } from "@maple/ui/components/icons"
import {
	AttributesSection,
	CopyableValue,
	ResourceAttributesSection,
	SelectableValue,
} from "@maple/ui/components/attributes"
import { ServiceDot } from "@maple/ui/components/service-dot"
import { SpanPositionBar } from "@maple/ui/components/traces/span-position-bar"
import { IconButton } from "@maple/ui/components/ui/icon-button"
import { getCacheInfo, cacheResultStyles } from "@maple/ui/lib/cache"
import { getServiceColor } from "@maple/ui/lib/colors"
import { formatDuration } from "@maple/ui/lib/format"
import { getSpanKindLabel, getSpanStatusBadgeClass } from "@maple/ui/lib/span-kind"
import type { SpanNode } from "@maple/ui/lib/types"
import { useLocalSpanDetail } from "../hooks/use-local-span-detail"
import { useLocalSpanLogs } from "../hooks/use-local-span-logs"
import { ErrorSection } from "@maple/ui/components/error-section"
import { logKey, type LocalLog } from "../lib/log-shape"
import { formatLocalDateTime, formatLocalTimestamp, formatUtcTitle } from "../lib/time"
import { LogDetailSheet } from "./log-detail-sheet"
import { StackTrace } from "./stack-trace"
import { CodeBlock } from "./code-block"
import { collectCodeAttributes } from "../lib/code-block"
import { CopyButton } from "@maple/ui/components/ui/copy-button"
import { calculateSelfTime } from "@maple/ui/lib/colors"
import { formatPercent } from "@maple/ui/lib/format"
import { spanSummaryBlocks } from "../lib/span-summary"
import { SpanSummaryBlocks } from "./span-summary-blocks"

/** The panel's two tabs, named so a caller can open it on one. */
export type SpanPanelTab = "details" | "logs"
import { failedWithoutData } from "../lib/query"

/** Matches the query limit in `useLocalSpanLogs`; a full page means "at least". */
const LOG_LIMIT = 100

/**
 * A deep-linked panel opens with nothing focused, so the trace view's Escape handler
 * would never hear the key: take focus then. A click keeps focus where it was (the
 * timeline's own keyboard navigation).
 */
const focusOnMount = (node: HTMLElement | null) => {
	if (node && (document.activeElement === null || document.activeElement === document.body)) {
		node.focus({ preventScroll: true })
	}
}

interface SpanDetailPanelProps {
	span: SpanNode
	/** The trace's start and length, for the span's position bar. */
	traceStartTime: string
	totalDurationMs: number
	onClose: () => void
	/**
	 * Which tab is showing. Controlled from the view rather than held here
	 * because opening the panel *on the logs* is something the waterfall asks
	 * for — a log marker's click says which span and which tab in one gesture,
	 * and an uncontrolled `defaultValue` cannot hear the second half.
	 */
	tab: SpanPanelTab
	onTabChange: (tab: SpanPanelTab) => void
	/** Harbr: selects another span of the trace (the parent ID's link). Omit for none. */
	onSelectSpan?: (spanId: string) => void
}

/**
 * The span exception, read off the attribute map.
 *
 * `spanDetailQuery` reads `traces` without its event columns
 * — the `exception` span event only survives as the `error_events` row the MV
 * materializes from it. What the panel *does* have is the attribute map, and
 * our own SDKs (and plenty of OTel instrumentations) set `exception.type` and
 * `exception.stacktrace` there as well. The `error.*` spellings are the fallback
 * some libraries use instead.
 *
 * Returns the keys it consumed so the generic attributes table can drop them: a
 * stacktrace in a value cell is unreadable, and showing it twice makes the panel
 * look like it found two errors.
 */
function readSpanException(attributes: Record<string, string>) {
	const pick = (...keys: ReadonlyArray<string>) => {
		for (const key of keys) {
			const value = attributes[key]
			if (value) return { value, key }
		}
		return null
	}
	const type = pick("exception.type", "error.type")
	const message = pick("exception.message", "error.message")
	const stack = pick("exception.stacktrace")
	if (!type && !message && !stack) return null

	return {
		type: type?.value ?? "",
		message: message?.value ?? "",
		stack: stack?.value ?? "",
		consumedKeys: [type?.key, message?.key, stack?.key].filter((key) => key !== undefined),
	}
}

function withoutKeys(attributes: Record<string, string>, keys: ReadonlyArray<string>) {
	if (keys.length === 0) return attributes
	const rest = { ...attributes }
	for (const key of keys) delete rest[key]
	return rest
}

export function SpanDetailPanel({
	span,
	traceStartTime,
	totalDurationMs,
	onClose,
	tab,
	onTabChange,
	onSelectSpan,
}: SpanDetailPanelProps) {
	const cacheInfo = getCacheInfo(span.spanAttributes)
	const statusStyle = getSpanStatusBadgeClass(span.statusCode)
	const kindLabel = getSpanKindLabel(span.spanKind)
	const serviceColor = getServiceColor(span.serviceName)

	const logs = useLocalSpanLogs(span.traceId, span.spanId, span.startTime, span.durationMs)
	const logCount = logs.data?.length ?? null

	// Full attribute maps load lazily: the hierarchy query only returns the
	// trimmed keys the tree renders. Missing (placeholder) spans have no row to
	// look up, so we fall back to whatever the tree carried.
	const detail = useLocalSpanDetail(
		span.isMissing ? undefined : span.traceId,
		span.isMissing ? undefined : span.spanId,
	)

	// The lazy map once it lands, the tree's trimmed one until then — and for a
	// missing span, which has no row to look up, permanently.
	// Memoized on the two sources rather than recomputed: the `?? {}` tail makes a
	// fresh object every render, and `payloads` below runs language detection
	// over every attribute this map holds.
	const spanAttributes = useMemo(
		() => detail.data?.spanAttributes ?? span.spanAttributes ?? {},
		[detail.data?.spanAttributes, span.spanAttributes],
	)
	const exception = readSpanException(spanAttributes)

	// The attributes whose value is a document rather than a scalar —
	// `db.query.text`, a `gen_ai.*` message array, an HTTP body. They come out of
	// the table for the same reason the stacktrace does: a 4,000-character JSON
	// payload in a value cell is unreadable, and reading it is the whole point of
	// having opened the panel.
	const payloads = useMemo(() => collectCodeAttributes(spanAttributes), [spanAttributes])
	// Harbr: upstream's grouped blocks (HTTP, database, cache, platform) and summary figures.
	const resourceAttributes = detail.data?.resourceAttributes ?? span.resourceAttributes ?? {}
	const blocks = useMemo(
		() => spanSummaryBlocks(spanAttributes, resourceAttributes),
		[spanAttributes, resourceAttributes],
	)
	// A missing (placeholder) span has no timing of its own to subtract from.
	const selfTimeMs =
		span.children.length > 0 && !span.isMissing ? calculateSelfTime(span, span.children) : null
	const traceShare = totalDurationMs > 0 && !span.isMissing ? span.durationMs / totalDurationMs : null
	const tableAttributes = withoutKeys(spanAttributes, [
		...(exception?.consumedKeys ?? []),
		...payloads.map((payload) => payload.key),
	])

	return (
		<aside
			ref={focusOnMount}
			tabIndex={-1}
			className="relative z-10 flex h-full w-full shrink-0 flex-col overflow-hidden border-l bg-background focus:outline-none sm:w-[28rem]"
		>
			{/* Header: the left rail carries the span's service identity color */}
			<div className="relative flex shrink-0 items-center justify-between border-b px-3 py-2">
				<span
					aria-hidden
					className="absolute inset-y-0 left-0 w-0.5"
					style={{ backgroundColor: serviceColor }}
				/>
				<div className="mr-2 min-w-0 flex-1 overflow-hidden">
					<SelectableValue
						value={span.spanName}
						label="span name"
						className="flex min-w-0 items-center"
						textClassName="min-w-0 flex-1"
					>
						<HttpSpanLabel
							spanName={span.spanName}
							spanAttributes={span.spanAttributes}
							spanKind={span.spanKind}
							textClassName="font-semibold text-sm"
						/>
					</SelectableValue>
					<div className="mt-0.5 flex min-w-0 items-center gap-1.5">
						<ServiceDot serviceName={span.serviceName} size="sm" />
						<CopyableValue value={span.serviceName} className="min-w-0 truncate">
							<span className="font-mono text-3xs" style={{ color: serviceColor }}>
								{span.serviceName}
							</span>
						</CopyableValue>
						<span className="shrink-0 text-3xs text-muted-foreground">{kindLabel}</span>
					</div>
				</div>
				<IconButton size="icon" label="Close span details" onClick={onClose} className="shrink-0">
					<XmarkIcon />
				</IconButton>
			</div>

			{/* Everything under the title scrolls as one, so a tall error card never squeezes the
			    tab body into a scroll box of its own. */}
			<ScrollArea className="min-h-0 flex-1">
				{/* Summary stats */}
				<div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5 text-xs">
					<div className="flex items-center gap-1.5">
						<ClockIcon size={12} className="text-muted-foreground" />
						<span className="font-mono">
							<CopyableValue value={formatDuration(span.durationMs)}>
								{formatDuration(span.durationMs)}
							</CopyableValue>
						</span>
					</div>
					{selfTimeMs !== null && (
						<span
							className="font-mono whitespace-nowrap text-muted-foreground"
							title="Time not spent in child spans"
						>
							self <span className="text-foreground">{formatDuration(selfTimeMs)}</span>
						</span>
					)}
					{traceShare !== null && (
						<span className="font-mono whitespace-nowrap text-muted-foreground">
							{formatPercent(traceShare, { floor: 0.001 })} of trace
						</span>
					)}
					<Badge variant="outline" size="xs" className={statusStyle}>
						{span.statusCode || "Unset"}
					</Badge>
					{cacheInfo?.result && (
						<Badge variant="outline" size="xs" className={cacheResultStyles[cacheInfo.result]}>
							{cacheInfo.result === "hit" ? "HIT" : "MISS"}
						</Badge>
					)}
				</div>

				<SpanSummaryBlocks blocks={blocks} />

				{/* Error section */}
				{span.statusCode === "Error" && span.statusMessage && (
					<ErrorSection
						message={span.statusMessage}
						prompt={{
							serviceName: span.serviceName,
							operation: span.spanName,
							attributes: detail.data?.spanAttributes ?? span.spanAttributes,
						}}
					/>
				)}

				{/* Tabs */}
				<Tabs value={tab} onValueChange={(next) => onTabChange(next as SpanPanelTab)}>
					<TabsList
						variant="underline"
						className="sticky top-0 z-10 w-full justify-start bg-background px-4 *:data-[slot=tabs-tab]:grow-0"
					>
						<TabsTrigger value="details">
							<CircleInfoIcon size={14} /> Details
						</TabsTrigger>
						<TabsTrigger value="logs">
							<FileIcon size={14} /> Logs
							{logCount !== null && logCount > 0 && (
								<Badge variant="secondary" size="xs" className="ml-1">
									{logCount >= LOG_LIMIT ? `${LOG_LIMIT}+` : logCount}
								</Badge>
							)}
						</TabsTrigger>
					</TabsList>

					<TabsContent value="details" className="mt-0">
						<div className="space-y-3 p-3">
							{/* Above Timing: on an errored span this is the whole reason the
							    panel is open, and it is the only block whose height depends on
							    the data rather than on the layout. */}
							{exception ? (
								<div className="space-y-1">
									<h4 className="text-xs font-medium text-muted-foreground">Exception</h4>
									<StackTrace
										stack={exception.stack}
										exceptionType={exception.type}
										exceptionMessage={exception.message}
									/>
								</div>
							) : null}

							<div className="space-y-1">
								<h4 className="text-xs font-medium text-muted-foreground">Timing</h4>
								<SpanPositionBar
									span={span}
									traceStartTime={traceStartTime}
									totalDurationMs={totalDurationMs}
									color={serviceColor}
								/>
								<KeyValueList className="gap-1 rounded-md border p-2">
									<KeyValue label="Start time" mono>
										<span title={formatUtcTitle(span.startTime)}>
											<CopyableValue value={span.startTime}>
												{formatLocalDateTime(span.startTime)}
											</CopyableValue>
										</span>
									</KeyValue>
								</KeyValueList>
							</div>

							<div className="space-y-1">
								<h4 className="text-xs font-medium text-muted-foreground">Identifiers</h4>
								<KeyValueList className="gap-1 rounded-md border p-2">
									<KeyValue label="Span ID" mono>
										<IdValue value={span.spanId} label="span ID" />
									</KeyValue>
									<KeyValue label="Trace ID" mono>
										<IdValue value={span.traceId} label="trace ID" />
									</KeyValue>
									{span.parentSpanId && (
										<KeyValue label="Parent span ID" mono>
											<IdValue
												value={span.parentSpanId}
												label="parent span ID"
												onSelect={
													onSelectSpan
														? () => onSelectSpan(span.parentSpanId)
														: undefined
												}
											/>
										</KeyValue>
									)}
								</KeyValueList>
							</div>

							{payloads.length > 0 ? (
								<div className="space-y-1">
									<h4 className="text-xs font-medium text-muted-foreground">Payloads</h4>
									<div className="space-y-2">
										{payloads.map((payload) => (
											<CodeBlock
												key={payload.key}
												value={payload.value}
												language={payload.language}
												label={payload.key}
												copyLabel={payload.key}
												compact
											/>
										))}
									</div>
								</div>
							) : null}

							{span.isMissing ? (
								<AttributesSection
									attributes={tableAttributes}
									title="Span attributes"
									groupByNamespace
								/>
							) : detail.isPending ? (
								<SkeletonList
									rows={4}
									gap="2"
									renderRow={(i) => (
										<Skeleton className={i % 2 === 0 ? "h-4 w-32" : "h-24 w-full"} />
									)}
								/>
							) : (
								<>
									{failedWithoutData(detail) && (
										<p className="rounded-md border border-dashed px-2 py-1.5 text-[11px] text-muted-foreground">
											Couldn't load all attributes. Showing the ones loaded with the
											trace.
										</p>
									)}
									<AttributesSection
										attributes={tableAttributes}
										title="Span attributes"
										groupByNamespace
									/>
									<ResourceAttributesSection
										attributes={resourceAttributes}
										groupByNamespace
									/>
								</>
							)}
						</div>
					</TabsContent>

					<TabsContent value="logs" className="mt-0">
						<SpanLogs
							logs={logs.data ?? []}
							isPending={logs.isPending}
							isError={failedWithoutData(logs)}
						/>
					</TabsContent>
				</Tabs>
			</ScrollArea>
		</aside>
	)
}

function SpanLogs({
	logs,
	isPending,
	isError,
}: {
	logs: ReadonlyArray<LocalLog>
	isPending: boolean
	isError: boolean
}) {
	const [selectedLog, setSelectedLog] = useState<LocalLog | null>(null)
	const [sheetOpen, setSheetOpen] = useState(false)

	if (isPending) {
		return (
			<SkeletonList
				rows={3}
				gap="2"
				className="p-2"
				renderRow={() => (
					<div className="space-y-1">
						<Skeleton className="h-3 w-24" />
						<Skeleton className="h-4 w-full" />
					</div>
				)}
			/>
		)
	}

	if (isError) {
		return <div className="p-4 text-center text-sm text-destructive">Failed to load logs</div>
	}

	if (logs.length === 0) {
		return (
			<div className="p-4 text-center text-sm text-muted-foreground">No logs found for this span</div>
		)
	}

	return (
		<>
			<div className="divide-y">
				{logs.map((log) => (
					<button
						key={logKey(log)}
						type="button"
						className="flex w-full cursor-pointer flex-col gap-1 p-2 text-left hover:bg-muted/30"
						onClick={() => {
							setSelectedLog(log)
							setSheetOpen(true)
						}}
					>
						<div className="flex items-center gap-2 text-[10px] text-muted-foreground">
							<span className="font-mono" title={formatUtcTitle(log.timestamp)}>
								{formatLocalTimestamp(log.timestamp)}
							</span>
							<SeverityBadge severity={log.severityText} className="shrink-0" />
						</div>
						<p className="line-clamp-3 whitespace-pre-wrap break-all font-mono text-xs">
							{log.body}
						</p>
					</button>
				))}
			</div>
			<LogDetailSheet log={selectedLog} open={sheetOpen} onOpenChange={setSheetOpen} />
		</>
	)
}

/**
 * Harbr: an ID with a visible one-click copy button beside it (upstream's span
 * card copies on click too; the button makes it findable), and, for the
 * parent, a link that selects that span.
 */
function IdValue({ value, label, onSelect }: { value: string; label: string; onSelect?: () => void }) {
	return (
		<span className="flex min-w-0 items-center gap-1">
			{onSelect ? (
				<button
					type="button"
					onClick={onSelect}
					title="Select the parent span"
					className="min-w-0 truncate text-left underline decoration-dotted underline-offset-2 hover:text-primary"
				>
					{value}
				</button>
			) : (
				<CopyableValue value={value} label={label} className="min-w-0 truncate">
					{value}
				</CopyableValue>
			)}
			<CopyButton
				value={value}
				label={label}
				iconSize={11}
				data-testid={`copy-${label.replace(/\s+/g, "-")}`}
				className="size-5 shrink-0 text-muted-foreground hover:text-foreground"
			/>
		</span>
	)
}
