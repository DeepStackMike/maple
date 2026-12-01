import { useState, type ReactNode } from "react"
import { Badge } from "@maple/ui/components/ui/badge"
import { ListFooter } from "@maple/ui/components/ui/list-footer"
import { StatusDot } from "@maple/ui/components/ui/status-dot"
import { shortId } from "@maple/ui/lib/ids"
import {
	ChevronRightIcon,
	ClockIcon,
	CircleWarningIcon,
	ComputerIcon,
	EyeIcon,
	GlobeIcon,
	MobileIcon,
	PulseIcon,
} from "@maple/ui/components/icons"
import { cn } from "@maple/ui/lib/utils"
import { useLocalSessions, useLocalSessionFacets, type SessionListRow } from "../hooks/use-local-sessions"
import { useLiveClock } from "../hooks/use-live-clock"
import { useEnvironment } from "../hooks/use-environment"
import { useInternalTraffic } from "../hooks/use-internal-traffic"
import { useNamespaceServices } from "../hooks/use-namespace-services"
import { useRange } from "../hooks/use-range"
import { useTimeWindow } from "../hooks/use-time-window"
import { countryLabel, countryName, flagEmoji } from "../lib/geo"
import { hrefFor, useQueryParams } from "../lib/router"
import { formatLocalDateTime, formatRelativeTime, formatUtcTitle, WIDEST_RANGE } from "../lib/time"
import { formatSessionDuration } from "@maple/ui/lib/replay-format"
import { initialsFrom } from "@maple/ui/lib/initials"
import { gradientFor, hostFromUrl, isMobileDevice } from "@maple/ui/lib/replay"
import {
	isLocalSessionLive,
	localSessionDurationMs,
	localSessionState,
	sessionCanChange,
} from "../lib/session-liveness"
import { NO_MARKS, useSessionMarks, type SessionMarks } from "../hooks/use-session-flags"
import {
	asSessionFlag,
	SESSION_FLAG_DESCRIPTIONS,
	SESSION_FLAG_DOTS,
	SESSION_FLAG_LABELS,
	SESSION_FLAGS,
	sessionFlagsFromParam,
	sessionFlagsToParam,
} from "../lib/session-flags"
import { SessionFlagBadges } from "../components/session-flag-badges"
import { sessionListItems } from "../lib/session-list-items"
import {
	asSessionTag,
	isQualityTier,
	nextTagSelection,
	SESSION_TAG_DESCRIPTIONS,
	SESSION_TAG_DOTS,
	SESSION_TAG_LABELS,
	SESSION_TAG_ORDER,
	SESSION_TAG_STYLES,
	sessionTagsFromParam,
	sessionTagsToParam,
	type SessionTag,
} from "../lib/session-tags"
import {
	FilterSection,
	SearchableFilterSection,
	serviceColorMap,
	SingleCheckboxFilter,
	type FilterOption,
} from "@maple/ui/components/filters/filter-section"
import {
	FilterSidebarBody,
	FilterSidebarFrame,
	FilterSidebarHeader,
} from "@maple/ui/components/filters/filter-sidebar"
import { PageShell } from "../components/page-shell"
import {
	InternalTrafficSelect,
	Toolbar,
	ToolbarSearch,
	ToolbarStat,
	ToolbarStats,
	TimeRangeSelect,
	RefreshButton,
} from "../components/toolbar"
import { SignalEmptyState } from "../components/signal-empty-state"
import { ErrorState, ListSkeleton } from "../components/view-states"
import { failedWithoutData } from "../lib/query"

/** Re-inject a selected value that the server-side facet branch excluded. */
function withSelected(options: ReadonlyArray<FilterOption>, selected?: string): FilterOption[] {
	const list = options.map((o) => ({ name: o.name, count: o.count }))
	if (selected && !list.some((o) => o.name === selected)) list.unshift({ name: selected, count: 0 })
	return list
}

// Every tag in a fixed order, counts filled from the facet. Each count is taken
// under the other selected tags, so it reads as "sessions you would get by ticking it".
function tagOptions(counts: ReadonlyArray<FilterOption>): FilterOption[] {
	return SESSION_TAG_ORDER.map((tag) => ({
		name: tag,
		count: counts.find((item) => item.name === tag)?.count ?? 0,
	}))
}

const tagLabel = (name: string) => {
	const tag = asSessionTag(name)
	return tag === undefined ? name : SESSION_TAG_LABELS[tag]
}

// The same colour the tag's pill has on the cards, so the two read as one vocabulary.
const tagDot = (name: string) => {
	const tag = asSessionTag(name)
	if (tag === undefined) return undefined
	return <span aria-hidden className={cn("size-2 shrink-0 rounded-full", SESSION_TAG_DOTS[tag])} />
}

const tagDescription = (name: string) => {
	const tag = asSessionTag(name)
	return tag === undefined ? undefined : SESSION_TAG_DESCRIPTIONS[tag]
}

// Every flag in a fixed order, counts filled from the facet.
function flagOptions(counts: ReadonlyArray<FilterOption>): FilterOption[] {
	return SESSION_FLAGS.map((flag) => ({
		name: flag,
		count: counts.find((item) => item.name === flag)?.count ?? 0,
	}))
}

const flagLabel = (name: string) => {
	const flag = asSessionFlag(name)
	return flag === undefined ? name : SESSION_FLAG_LABELS[flag]
}

const flagDot = (name: string) => {
	const flag = asSessionFlag(name)
	if (flag === undefined) return undefined
	return <span aria-hidden className={cn("size-2 shrink-0 rounded-full", SESSION_FLAG_DOTS[flag])} />
}

const flagDescription = (name: string) => {
	const flag = asSessionFlag(name)
	return flag === undefined ? undefined : SESSION_FLAG_DESCRIPTIONS[flag]
}

const CLEARED_FILTERS = {
	flags: null,
	service: null,
	browser: null,
	device: null,
	country: null,
	page: null,
	tags: null,
	errors: null,
} as const

export function SessionsListView() {
	const [query, setParams] = useQueryParams()
	const [range, setRange] = useRange()
	const timeWindow = useTimeWindow(range)
	const service = query.get("service") || undefined
	const browser = query.get("browser") || undefined
	const device = query.get("device") || undefined
	const country = query.get("country") || undefined
	const pagePath = query.get("page") || undefined
	// Comma-separated in the hash; unknown names are dropped, so a hand-edited URL
	// cannot send the query a tag it does not know.
	const selectedTags = sessionTagsFromParam(query.get("tags"))
	// Any-of, comma-separated in the hash: `flags=crash,killed`.
	const selectedFlags = sessionFlagsFromParam(query.get("flags"))
	const errorsOnly = query.get("errors") === "1"
	const search = query.get("q") || undefined
	// From the header, not a sidebar section: the environment says which
	// deployment the whole session is about. `useLocalSessions` has carried the
	// option since the header shipped; this view was the one that never passed
	// it, so a header reading `production` sat above a list showing every
	// deployment — `unknown` included.
	const [env] = useEnvironment()
	const [internalTraffic, setInternalTraffic] = useInternalTraffic()

	const filters = {
		service,
		browser,
		device,
		country,
		pagePath,
		tags: selectedTags,
		flags: selectedFlags,
		errorsOnly,
		search,
		env,
	}
	// The header project, as its services; both queries wait for it.
	const scope = useNamespaceServices(timeWindow.bounds)
	const facets = useLocalSessionFacets(filters, timeWindow.bounds, scope)
	const list = useLocalSessions(filters, timeWindow.bounds, scope)
	const { isPending, error, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } = list
	const loaded = list.data?.pages.flat() ?? []
	// Each loaded page's flags and last transcript row, by SessionId.
	const marks = useSessionMarks(
		loaded.map((session) => session.sessionId),
		timeWindow.bounds,
	)
	const marksOf = (id: string): SessionMarks => marks.data?.get(id) ?? NO_MARKS
	const sessions = loaded.map((session) => ({
		...session,
		lastEventAt: marksOf(session.sessionId).lastEventAt,
	}))

	const setSingle = (key: string, vals: string[]) => setParams({ [key]: vals.at(-1) ?? null })
	const setTags = (values: string[]) =>
		setParams({ tags: sessionTagsToParam(nextTagSelection(selectedTags, values)) })
	const addTag = (tag: SessionTag) => setTags([...selectedTags, tag])
	const activeFilterCount =
		[service, browser, device, country, pagePath, errorsOnly].filter(Boolean).length +
		selectedTags.length +
		selectedFlags.length
	const hasActiveFilters = activeFilterCount > 0
	const facetData = facets.data
	// A tier filter already decided what to show; folding its rows would hide the answer.
	const collapseLowSignal = !selectedTags.some(isQualityTier)
	// Only sessions still reading `"active"` can cross the live boundary while the
	// list sits open; a page of ended ones needs no timer at all.
	const nowMs = useLiveClock({ enabled: sessions.some((session) => sessionCanChange(session)) })
	const [expandedRuns, setExpandedRuns] = useState<ReadonlySet<string>>(() => new Set())
	const items = sessionListItems(sessions, {
		collapse: collapseLowSignal,
		expanded: expandedRuns,
		nowMs,
		keep: (session) => flagCount(marksOf(session.sessionId)) > 0,
	})
	const toggleRun = (key: string) =>
		setExpandedRuns((previous) => {
			const next = new Set(previous)
			if (!next.delete(key)) next.add(key)
			return next
		})

	const sidebar = (
		<FilterSidebarFrame className="w-56 shrink-0 px-4" waiting={facets.isFetching}>
			<FilterSidebarHeader canClear={hasActiveFilters} onClear={() => setParams(CLEARED_FILTERS)} />
			<FilterSidebarBody>
				<SingleCheckboxFilter
					title="Has errors"
					checked={errorsOnly}
					onChange={(checked) => setParams({ errors: checked ? "1" : null })}
					count={facetData?.errorCount}
				/>
				{/* What happened to the session: a report, a crash or kill reported on the
				    next launch, or a replay kept by a trigger. Any ticked flag matches. */}
				<FilterSection
					title="Flagged"
					options={facetData ? flagOptions(facetData.flag) : []}
					selected={selectedFlags}
					onChange={(values) => setParams({ flags: sessionFlagsToParam(values) })}
					getOptionLabel={flagLabel}
					getOptionDescription={flagDescription}
					renderOptionIcon={flagDot}
				/>
				{/* The cheapest cut through the noise: "Engaged" alone drops bots,
				    bounces, idle tabs and glances. Every ticked tag is required. */}
				<FilterSection
					title="Session type"
					options={facetData ? tagOptions(facetData.tag) : []}
					selected={selectedTags}
					onChange={setTags}
					getOptionLabel={tagLabel}
					getOptionDescription={tagDescription}
					renderOptionIcon={tagDot}
				/>
				{/* Every page a session reached, not just where it landed — the toolbar
				    search covers the entry URL. Top 200 by sessions. */}
				<SearchableFilterSection
					title="Page visited"
					options={facetData ? withSelected(facetData.page, pagePath) : []}
					selected={pagePath ? [pagePath] : []}
					onChange={(vals) => setSingle("page", vals)}
				/>
				<SearchableFilterSection
					title="Service"
					options={facetData ? withSelected(facetData.service, service) : []}
					selected={service ? [service] : []}
					onChange={(vals) => setSingle("service", vals)}
					colorMap={serviceColorMap(facetData?.service ?? [])}
				/>
				<SearchableFilterSection
					title="Browser"
					options={facetData ? withSelected(facetData.browser, browser) : []}
					selected={browser ? [browser] : []}
					onChange={(vals) => setSingle("browser", vals)}
				/>
				<FilterSection
					title="Device"
					options={facetData ? withSelected(facetData.device, device) : []}
					selected={device ? [device] : []}
					onChange={(vals) => setSingle("device", vals)}
				/>
				<SearchableFilterSection
					title="Country"
					options={facetData ? withSelected(facetData.country, country) : []}
					selected={country ? [country] : []}
					onChange={(vals) => setSingle("country", vals)}
					// The facet groups by the `Country` column, so the option value has
					// to stay the ISO code the query filters on; only its label is the
					// readable form.
					getOptionLabel={countryLabel}
				/>
			</FilterSidebarBody>
		</FilterSidebarFrame>
	)

	const toolbar = (
		<Toolbar>
			<ToolbarSearch
				query={search ?? ""}
				onSearch={(value) => setParams({ q: value ?? null })}
				placeholder="Search by URL…"
				className="min-w-48 flex-1"
			/>
			{/* Same shape as the other views so it stays on one row. The error
			    count already sits on the sidebar's "Has errors" filter. */}
			<ToolbarStats className="shrink-0">
				{/* Window-wide counts from the facet query, under the same filters as
				    the list — not the rows scrolled into memory so far. */}
				{facetData?.total !== undefined ? (
					<ToolbarStat value={facetData.total} label="sessions" />
				) : (
					<ToolbarStat value={sessions.length} label={hasNextPage ? "sessions+" : "sessions"} />
				)}
				<ToolbarStat value={facetData?.live ?? 0} label="live" dot />
				<InternalTrafficSelect value={internalTraffic} onChange={setInternalTraffic} />
				<RefreshButton advance={timeWindow.advance} since={list.dataUpdatedAt} />
				<TimeRangeSelect value={range} onChange={setRange} />
			</ToolbarStats>
		</Toolbar>
	)

	return (
		<PageShell sidebar={sidebar} toolbar={toolbar} activeFilterCount={activeFilterCount}>
			{scope.error ? (
				<ErrorState label="the project's services" error={scope.error} />
			) : isPending ? (
				<ListSkeleton variant="card" rows={6} />
			) : failedWithoutData(list) ? (
				<ErrorState label="sessions" error={error} onRetry={() => refetch()} />
			) : sessions.length === 0 ? (
				<SignalEmptyState
					signal="sessions"
					filtered={hasActiveFilters || !!search}
					onClearFilters={() => setParams({ ...CLEARED_FILTERS, q: null })}
					range={range}
					onWidenRange={() => setRange(WIDEST_RANGE)}
				/>
			) : (
				<div className={cn("p-4", list.isPlaceholderData && "opacity-60 transition-opacity")}>
					<div className="space-y-2">
						{items.map((item) =>
							item.kind === "quiet" ? (
								<QuietRunRow
									key={`quiet:${item.key}`}
									count={item.count}
									summary={item.summary}
									tiers={item.tiers}
									expanded={item.expanded}
									onToggle={() => toggleRun(item.key)}
								/>
							) : (
								<SessionCard
									key={item.session.sessionId}
									session={item.session}
									marks={marksOf(item.session.sessionId)}
									lowSignal={item.lowSignal}
									live={isLocalSessionLive(item.session, nowMs)}
									idle={localSessionState(item.session, nowMs) === "idle"}
									href={hrefFor(
										`/sessions/${encodeURIComponent(item.session.sessionId)}`,
										query,
									)}
									onFilterTag={addTag}
								/>
							),
						)}
					</div>
					<ListFooter
						hasMore={hasNextPage}
						loading={isFetchingNextPage}
						onLoadMore={() => fetchNextPage()}
						className="pb-0"
					/>
				</div>
			)}
		</PageShell>
	)
}

/**
 * One session. The card is a link, but its tag pills are filter buttons, and a
 * button inside an anchor is invalid HTML — so the anchor wraps only the name
 * and stretches its hit area over the whole card (the `RowLink` pattern), and
 * the pills sit above that overlay.
 */
function SessionCard({
	session,
	marks,
	href,
	live,
	idle,
	lowSignal,
	onFilterTag,
}: {
	session: SessionListRow & { readonly lastEventAt?: string }
	marks: SessionMarks
	/** No `ended` row and idle past 30 minutes: read as ended (see `localSessionState`). */
	idle: boolean
	href: string
	/** Recent heartbeat, not just `status === "active"`; see `isLocalSessionLive`. */
	live: boolean
	/** A noise tier with no errors: drawn quieter so the sessions worth opening stand out. */
	lowSignal: boolean
	onFilterTag: (tag: SessionTag) => void
}) {
	const label = session.userName || session.userEmail || session.userId || "Anonymous"
	const initial = initialsFrom(label)
	const DeviceIcon = isMobileDevice(session.deviceType) ? MobileIcon : ComputerIcon

	return (
		<div
			className={cn(
				"group relative flex w-full items-center gap-4 rounded-xl border border-border bg-card px-4 text-left transition-all hover:-translate-y-px hover:border-primary/40 hover:bg-accent/40 hover:shadow-sm has-[a[data-row-link]:focus-visible]:ring-2 has-[a[data-row-link]:focus-visible]:ring-ring",
				lowSignal ? "py-2 opacity-70 hover:opacity-100" : "py-3",
			)}
		>
			<div
				className={cn(
					"grid shrink-0 place-items-center rounded-full bg-gradient-to-br font-semibold text-white shadow-sm",
					gradientFor(session.sessionId),
					lowSignal ? "size-8 text-xs" : "size-10 text-sm",
				)}
			>
				{initial}
			</div>

			<div className="min-w-0 flex-1">
				<div className="flex min-w-0 items-center gap-2">
					<a
						href={href}
						data-row-link=""
						// The overlay covers the card, so a title on any inner element would
						// never show; the start time's absolute form rides on the link instead.
						title={`Started ${formatLocalDateTime(session.startTime)} (${formatUtcTitle(session.startTime)})`}
						className="max-w-[16rem] truncate text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-xl after:content-['']"
					>
						{label}
					</a>
					<StatusDot
						tone={live ? "ok" : "neutral"}
						title={live ? "live" : idle ? "ended (idle 30 minutes, no end row)" : "ended"}
					/>
					<span className="shrink-0 font-mono text-xs text-muted-foreground">
						{shortId(session.sessionId, "session", { length: 8 })} ·{" "}
						{formatSessionDuration(localSessionDurationMs(session))}
					</span>
					<SessionFlagBadges flags={marks.flags} />
					<SessionTags tags={session.tags} onFilter={onFilterTag} />
				</div>
				<div className="mt-1 flex items-center gap-3 text-xs text-muted-foreground">
					<span className="flex min-w-0 items-center gap-1.5">
						<GlobeIcon className="size-3.5 shrink-0 opacity-60" />
						<span className="max-w-[18rem] truncate">{hostFromUrl(session.urlInitial)}</span>
					</span>
					<span className="hidden items-center gap-1.5 sm:flex">
						<DeviceIcon className="size-3.5 shrink-0 opacity-60" />
						<span className="truncate">
							{session.browserName || "Unknown"}
							{session.osName ? ` · ${session.osName}` : ""}
						</span>
					</span>
					{session.country ? (
						<span className="hidden items-center gap-1.5 sm:flex" title={session.country}>
							<span aria-hidden>{flagEmoji(session.country)}</span>
							<span className="truncate">
								{countryName(session.country) ?? session.country}
							</span>
						</span>
					) : null}
				</div>
			</div>

			<div className="flex shrink-0 items-center gap-2.5 text-xs text-muted-foreground">
				<Stat icon={<PulseIcon className="size-3.5" />} value={session.clickCount} title="clicks" />
				<Stat
					icon={<EyeIcon className="size-3.5" />}
					value={session.pageViews || 1}
					title="page views"
				/>
				{session.traceCount > 0 && (
					<Badge pill className="bg-primary/10 tabular-nums text-primary">
						{session.traceCount} trace{session.traceCount === 1 ? "" : "s"}
					</Badge>
				)}
				{session.errorCount > 0 && (
					<Badge pill className="bg-severity-error/10 tabular-nums text-severity-error">
						<CircleWarningIcon className="size-3" />
						{session.errorCount}
					</Badge>
				)}
			</div>

			<div className="flex shrink-0 items-center gap-3">
				<span className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm text-muted-foreground">
					<ClockIcon className="size-3.5 opacity-60" />
					{formatRelativeTime(session.startTime)}
				</span>
				<span className="grid size-7 place-items-center rounded-full bg-primary/10 text-primary opacity-0 transition-opacity group-hover:opacity-100">
					<PlayGlyph />
				</span>
			</div>
		</div>
	)
}

/** Tag pills, in display order. Each is a filter button above the card's link overlay. */
function SessionTags({
	tags,
	onFilter,
}: {
	tags: ReadonlyArray<SessionTag>
	onFilter: (tag: SessionTag) => void
}) {
	return (
		<span className="hidden min-w-0 items-center gap-1 overflow-hidden md:flex">
			{SESSION_TAG_ORDER.filter((tag) => tags.includes(tag)).map((tag) => (
				<button
					key={tag}
					type="button"
					onClick={() => onFilter(tag)}
					title={`${SESSION_TAG_DESCRIPTIONS[tag]}. Click to filter.`}
					className={cn(
						"relative inline-flex shrink-0 items-center rounded-full px-1.5 py-px text-[10px] font-medium hover:ring-1 hover:ring-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
						SESSION_TAG_STYLES[tag],
					)}
				>
					{SESSION_TAG_LABELS[tag]}
				</button>
			))}
		</span>
	)
}

/** Stands in for a run of low-signal sessions; the list stays in time order. */
function QuietRunRow({
	count,
	summary,
	tiers,
	expanded,
	onToggle,
}: {
	count: number
	summary: string
	tiers: ReadonlyArray<{ readonly tag: SessionTag; readonly count: number }>
	expanded: boolean
	onToggle: () => void
}) {
	return (
		<button
			type="button"
			onClick={onToggle}
			aria-expanded={expanded}
			className="flex w-full items-center gap-3 rounded-xl border border-dashed border-border bg-muted/30 px-4 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
		>
			<span className="shrink-0 whitespace-nowrap font-medium tabular-nums">
				{count} low-signal session{count === 1 ? "" : "s"}
			</span>
			<span className="flex min-w-0 items-center gap-3 overflow-hidden" title={summary}>
				{tiers.map(({ tag, count: n }) => (
					<span key={tag} className="flex shrink-0 items-center gap-1.5">
						<span className={cn("size-1.5 rounded-full", SESSION_TAG_DOTS[tag])} aria-hidden />
						<span className="tabular-nums">{n}</span> {SESSION_TAG_LABELS[tag].toLowerCase()}
						{n === 1 ? "" : "s"}
					</span>
				))}
			</span>
			<span className="ml-auto flex shrink-0 items-center gap-1">
				{expanded ? "Hide" : "Show"}
				<ChevronRightIcon
					size={14}
					aria-hidden
					className={cn("transition-transform", expanded && "rotate-90")}
				/>
			</span>
		</button>
	)
}

const flagCount = (marks: SessionMarks) =>
	Number(marks.flags.feedback) +
	Number(marks.flags.crash) +
	Number(marks.flags.killed) +
	Number(marks.flags.replay !== null)

function Stat({ icon, value, title }: { icon: ReactNode; value: number; title: string }) {
	return (
		<span className="inline-flex items-center gap-1 tabular-nums" title={title}>
			<span className="opacity-60">{icon}</span>
			{value}
		</span>
	)
}

function PlayGlyph() {
	return (
		<svg viewBox="0 0 24 24" className="size-3.5 translate-x-px fill-current" aria-hidden>
			<path d="M8 5v14l11-7z" />
		</svg>
	)
}
