// Reports (Harbr): every feedback report, and the crashes and kills, built to be
// worked through a few hundred at a time.
//
// Two tabs, each a compact list with an expandable detail: search, a sidebar of
// filters with counts, grouping, sorting, and j/k, Enter and Esc. All of it is in
// the URL and all of it runs over the rows the page loaded, so a filter never
// costs a query and nothing is written anywhere.
//
// The sessions in scope are the ones the Sessions list shows for the same header
// project, environment, time range and internal-traffic choice: started in the
// window. The ingest sidecar's `maple_reports` MCP tool lists the same thing for
// agents and the 3-day review.

import { useEffect, useRef, useState, type ReactNode } from "react"
import { Badge } from "@maple/ui/components/ui/badge"
import { Button } from "@maple/ui/components/ui/button"
import { Kbd } from "@maple/ui/components/ui/kbd"
import { ListFooter } from "@maple/ui/components/ui/list-footer"
import { NativeSelect, NativeSelectOption } from "@maple/ui/components/ui/native-select"
import { FilterSection, SearchableFilterSection } from "@maple/ui/components/filters/filter-section"
import {
	FilterSidebarBody,
	FilterSidebarFrame,
	FilterSidebarHeader,
} from "@maple/ui/components/filters/filter-sidebar"
import { ChevronDownIcon, ChevronRightIcon } from "@maple/ui/components/icons"
import { shortId } from "@maple/ui/lib/ids"
import { cn } from "@maple/ui/lib/utils"
import { useEnvironment } from "../hooks/use-environment"
import { useInternalTraffic } from "../hooks/use-internal-traffic"
import { useNamespaceServices } from "../hooks/use-namespace-services"
import { useRange } from "../hooks/use-range"
import {
	REPORT_ROW_LIMIT,
	useLocalReports,
	type DeathReport,
	type FeedbackReport,
} from "../hooks/use-session-flags"
import { useTimeWindow } from "../hooks/use-time-window"
import { PageShell } from "../components/page-shell"
import { ScreenshotViewer, type ViewerShot } from "../components/screenshot-viewer"
import {
	InternalTrafficSelect,
	RefreshButton,
	TimeRangeSelect,
	Toolbar,
	ToolbarSearch,
	ToolbarStats,
} from "../components/toolbar"
import { ErrorState, ListSkeleton } from "../components/view-states"
import { failedWithoutData } from "../lib/query"
import {
	dayLabel,
	facetCounts,
	facetLabel,
	facetParam,
	filterItems,
	groupItems,
	localDayOf,
	NO_VALUE,
	searchTerms,
	selectionFromQuery,
	sortFromParam,
	sortItems,
	stepSelection,
	triageRows,
	uniqueKeys,
	type FacetDef,
	type GroupDef,
	type ReportsTab,
} from "../lib/reports-triage"
import { hrefFor, useQueryParams, type ParamUpdates } from "../lib/router"
import { SESSION_FLAG_STYLES, screenshotLoadsInline } from "../lib/session-flags"

const hostOf = (url: string): string => {
	try {
		return new URL(url).host
	} catch {
		return "another host"
	}
}
import { formatLocalDateTime, formatRelativeTime, formatUtcTitle, WIDEST_RANGE } from "../lib/time"

const KIND_LABELS = new Map([
	["crash", "Native crash"],
	["js_fatal", "JS fatal"],
	["unclean_exit", "Unclean exit"],
	["cpu_exception", "CPU kill"],
	["disk_write", "Disk-write kill"],
])

const kindLabel = (kind: string): string => KIND_LABELS.get(kind) ?? kind
const shortBuild = (build: string): string => (/^[0-9a-f]{12,}$/i.test(build) ? build.slice(0, 8) : build)
const appOf = (service: string | undefined, environment: string | undefined): string =>
	service ? `${service}${environment ? `@${environment}` : ""}` : ""

type FeedbackItem = FeedbackReport & { readonly key: string }
type DeathItem = DeathReport & { readonly key: string }

const shotStateOf = (report: FeedbackReport): string =>
	report.screenshotUrl ? "link" : report.screenshot === "yes" ? "attached" : "none"

const SHOT_LABELS = new Map([
	["link", "Viewable"],
	["attached", "Attached, no link"],
	["none", "None"],
])

const FEEDBACK_FACETS: ReadonlyArray<FacetDef<FeedbackItem>> = [
	{ key: "cat", title: "Category", valueOf: (r) => r.category },
	{ key: "route", title: "Route", valueOf: (r) => r.route, searchable: true },
	{ key: "build", title: "Build", valueOf: (r) => r.build, label: shortBuild, searchable: true },
	{ key: "trigger", title: "Trigger", valueOf: (r) => r.trigger },
	{ key: "user", title: "User", valueOf: (r) => r.userId, searchable: true },
	{ key: "app", title: "App", valueOf: (r) => appOf(r.service, r.environment) },
	{
		key: "shot",
		title: "Screenshot",
		valueOf: shotStateOf,
		label: (value) => SHOT_LABELS.get(value) ?? value,
	},
	{
		key: "replay",
		title: "Replay",
		valueOf: (r) => (r.replay ? `kept:${r.replay}` : "no"),
		label: (value) => (value === "no" ? "Not kept" : `Kept · ${value.slice("kept:".length)}`),
	},
]

const DEATH_FACETS: ReadonlyArray<FacetDef<DeathItem>> = [
	{ key: "kind", title: "Kind", valueOf: (d) => d.kind, label: kindLabel },
	{ key: "app", title: "App", valueOf: (d) => appOf(d.service, d.environment) },
	{ key: "build", title: "Build", valueOf: (d) => d.version ?? "", label: shortBuild, searchable: true },
	{
		key: "seen",
		title: "Dated",
		valueOf: (d) => d.source,
		label: (value) => (value === "span" ? "At death" : "At report"),
	},
]

const DAY_GROUP = { key: "day", title: "Day", label: dayLabel, inListOrder: true } as const

const FEEDBACK_GROUPS: ReadonlyArray<GroupDef<FeedbackItem>> = [
	{ key: "route", title: "Route", valueOf: (r) => r.route },
	{ key: "build", title: "Build", valueOf: (r) => r.build, label: shortBuild },
	{ key: "cat", title: "Category", valueOf: (r) => r.category },
	{ key: "user", title: "User", valueOf: (r) => r.userId },
	{ ...DAY_GROUP, valueOf: (r) => localDayOf(r.at) },
]

const DEATH_GROUPS: ReadonlyArray<GroupDef<DeathItem>> = [
	{ key: "kind", title: "Kind", valueOf: (d) => d.kind, label: kindLabel },
	// The same crash again and again reads as one line with a count.
	{ key: "what", title: "Summary", valueOf: (d) => d.summary },
	{ key: "build", title: "Build", valueOf: (d) => d.version ?? "", label: shortBuild },
	{ ...DAY_GROUP, valueOf: (d) => localDayOf(d.at) },
]

/** Everything a tab owns in the URL, dropped when the other tab is opened. */
const TAB_PARAMS = [
	...new Set([...FEEDBACK_FACETS, ...DEATH_FACETS].map((facet) => facet.key)),
	"group",
	"sel",
	"open",
	"view",
]
const clearing = (keys: ReadonlyArray<string>): ParamUpdates =>
	Object.fromEntries(keys.map((key) => [key, null]))

/** The page-wide params a link to another page carries (range, project, environment, traffic). */
function pageParams(query: URLSearchParams): URLSearchParams {
	const next = new URLSearchParams()
	for (const key of ["range", "ns", "env", "internal"]) {
		const value = query.get(key)
		if (value) next.set(key, value)
	}
	return next
}

/** `#/sessions/<id>?jump=<seq>`, keeping the page-wide params. */
function sessionHref(sessionId: string, seq: number | null, query: URLSearchParams): string {
	const next = pageParams(query)
	if (seq !== null) next.set("jump", String(seq))
	return hrefFor(`/sessions/${encodeURIComponent(sessionId)}`, next)
}

const whenTitle = (at: string): string => `${formatLocalDateTime(at)} (${formatUtcTitle(at)})`

export function ReportsView() {
	const [query, setParams] = useQueryParams()
	const [range, setRange] = useRange()
	const timeWindow = useTimeWindow(range)
	const [env] = useEnvironment()
	const [internalTraffic, setInternalTraffic] = useInternalTraffic()
	const scope = useNamespaceServices(timeWindow.bounds)
	const reports = useLocalReports(timeWindow.bounds, scope, env)
	const data = reports.data
	// A link from before the tabs filtered the kills with `kind` alone.
	const tab: ReportsTab =
		query.get("tab") === "deaths" || (!query.get("tab") && query.get("kind")) ? "deaths" : "feedback"

	const feedback = data?.feedback ?? []
	const deaths = data?.deaths ?? []
	const feedbackKeys = uniqueKeys(feedback.map((r) => `${r.sessionId}:${r.seq}`))
	const feedbackItems: Array<FeedbackItem> = feedback.map((r, i) => ({ ...r, key: feedbackKeys[i]! }))
	const deathKeys = uniqueKeys(
		deaths.map((d) => `${d.at.replace(" ", "T")}:${d.kind}:${d.sessionId ?? ""}`),
	)
	const deathItems: Array<DeathItem> = deaths.map((d, i) => ({ ...d, key: deathKeys[i]! }))

	const toolbarRight = (
		<ToolbarStats className="ml-auto shrink-0">
			<InternalTrafficSelect value={internalTraffic} onChange={setInternalTraffic} />
			<RefreshButton advance={timeWindow.advance} since={reports.dataUpdatedAt} />
			<TimeRangeSelect value={range} onChange={setRange} />
		</ToolbarStats>
	)
	const tabs = (
		<div className="flex items-center gap-1" role="tablist" aria-label="Reports">
			{(
				[
					["feedback", "Feedback", feedback.length],
					["deaths", "Crashes and kills", deaths.length],
				] as const
			).map(([name, label, count]) => (
				<button
					key={name}
					type="button"
					role="tab"
					aria-selected={tab === name}
					data-testid={`tab-${name}`}
					onClick={() =>
						setParams({ ...clearing(TAB_PARAMS), tab: name === "feedback" ? null : name })
					}
					className={cn(
						"rounded-md px-2 py-1 text-sm whitespace-nowrap hover:bg-accent",
						tab === name ? "bg-accent font-medium" : "text-muted-foreground",
					)}
				>
					{label} <span className="tabular-nums text-muted-foreground">{count}</span>
				</button>
			))}
		</div>
	)
	const blocked = scope.error ? (
		<ErrorState label="the project's services" error={scope.error} />
	) : reports.isPending ? (
		<ListSkeleton variant="card" rows={6} />
	) : failedWithoutData(reports) ? (
		<ErrorState label="reports" error={reports.error} onRetry={() => reports.refetch()} />
	) : null
	const hiddenInternal =
		internalTraffic === "hide" ? (
			<>
				{" "}
				Your own sessions are hidden.{" "}
				<button
					type="button"
					className="text-primary hover:underline"
					onClick={() => setInternalTraffic("all")}
				>
					Show all traffic
				</button>
			</>
		) : null
	const widen =
		range === WIDEST_RANGE ? null : (
			<>
				{" "}
				<button
					type="button"
					className="text-primary hover:underline"
					onClick={() => setRange(WIDEST_RANGE)}
				>
					Widen to 30 days
				</button>
			</>
		)
	const shared = {
		query,
		setParams,
		toolbarRight,
		tabs,
		blocked,
		stale: reports.isPlaceholderData,
		truncated: data?.truncated ?? false,
	}

	if (tab === "deaths") {
		return (
			<TriagePanel<DeathItem>
				{...shared}
				items={deathItems}
				facets={DEATH_FACETS}
				groups={DEATH_GROUPS}
				noun="crashes and kills"
				searchPlaceholder="Search summary, kind, build, session…"
				textOf={(d) =>
					[
						d.summary,
						d.kind,
						kindLabel(d.kind),
						d.service,
						d.environment,
						d.version,
						d.sessionId,
						d.traceId,
					]
						.filter(Boolean)
						.join("\n")
				}
				intro="Reported on the next launch, so each links to the session that reported it."
				empty={
					<>
						No crashes or kills in this window.{hiddenInternal}
						{widen}
					</>
				}
				hrefOf={(d) => (d.sessionId ? sessionHref(d.sessionId, d.seq, query) : null)}
				renderRow={(d, search) => <DeathLine death={d} search={search} />}
				renderDetail={(d, tools) => <DeathDetail death={d} query={query} tools={tools} />}
			/>
		)
	}
	const viewing = query.get("view") === "shot" ? query.get("sel") : null
	return (
		<TriagePanel<FeedbackItem>
			{...shared}
			items={feedbackItems}
			facets={FEEDBACK_FACETS}
			groups={FEEDBACK_GROUPS}
			noun="reports"
			searchPlaceholder="Search text, route, user, build…"
			textOf={(r) =>
				[r.text, r.error, r.route, r.category, r.trigger, r.build, r.userId, r.service, r.sessionId]
					.filter(Boolean)
					.join("\n")
			}
			empty={
				<>
					No feedback reports in this window.{hiddenInternal}
					{widen}
				</>
			}
			hrefOf={(r) => sessionHref(r.sessionId, r.seq, query)}
			suspended={viewing !== null}
			onShortcut={(key, r) => {
				if (key !== "s" || !r.screenshotUrl || !screenshotLoadsInline(r.screenshotUrl)) return false
				setParams({ sel: r.key, view: "shot" })
				return true
			}}
			renderRow={(r, search) => <FeedbackLine report={r} search={search} />}
			renderDetail={(r, tools) => (
				<FeedbackDetail
					report={r}
					query={query}
					tools={tools}
					onView={() => setParams({ sel: r.key, view: "shot" })}
				/>
			)}
			renderOverlay={(ordered) => {
				if (viewing === null) return null
				const shots = ordered.flatMap((r): Array<ViewerShot> =>
					r.screenshotUrl && screenshotLoadsInline(r.screenshotUrl)
						? [
								{
									key: r.key,
									url: r.screenshotUrl,
									caption: r.text,
									meta: [
										r.route,
										r.build ? `build ${shortBuild(r.build)}` : "",
										formatLocalDateTime(r.at),
									].filter((part) => part !== ""),
									replayHref: sessionHref(r.sessionId, r.seq, query),
								},
							]
						: [],
				)
				return (
					<ScreenshotViewer
						shots={shots}
						currentKey={viewing}
						onSelect={(key) => setParams({ sel: key })}
						onClose={() => setParams({ view: null })}
					/>
				)
			}}
		/>
	)
}

// ---------------------------------------------------------------------------
// The list: one generic panel for both tabs
// ---------------------------------------------------------------------------

/** What a detail can do to the list around it. */
interface DetailTools {
	/** Narrow the list to this value of a facet. */
	readonly only: (facetKey: string, value: string) => void
	readonly search: string
}

const PAGE = 100
const isTyping = (target: EventTarget | null): boolean =>
	target instanceof HTMLElement &&
	(target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))

function TriagePanel<T extends { readonly key: string; readonly at: string }>({
	query,
	setParams,
	toolbarRight,
	tabs,
	blocked,
	stale,
	truncated,
	items,
	facets,
	groups,
	noun,
	searchPlaceholder,
	textOf,
	intro,
	empty,
	hrefOf,
	suspended = false,
	onShortcut,
	renderRow,
	renderDetail,
	renderOverlay,
}: {
	query: URLSearchParams
	setParams: (updates: ParamUpdates) => void
	toolbarRight: ReactNode
	tabs: ReactNode
	/** A loading or error state that stands in for the list. */
	blocked: ReactNode
	stale: boolean
	truncated: boolean
	items: ReadonlyArray<T>
	facets: ReadonlyArray<FacetDef<T>>
	groups: ReadonlyArray<GroupDef<T>>
	noun: string
	searchPlaceholder: string
	textOf: (item: T) => string
	intro?: string
	/** Shown when the window holds nothing at all. */
	empty: ReactNode
	/** Where `r` goes: the replay at the report. */
	hrefOf: (item: T) => string | null
	/** A dialog is open over the list and owns the keyboard. */
	suspended?: boolean
	onShortcut?: (key: string, item: T) => boolean
	renderRow: (item: T, search: string) => ReactNode
	renderDetail: (item: T, tools: DetailTools) => ReactNode
	/** Given the filtered items in list order. */
	renderOverlay?: (ordered: ReadonlyArray<T>) => ReactNode
}) {
	const search = query.get("q") ?? ""
	const selection = selectionFromQuery(facets, query)
	const input = { facets, selection, search, textOf }
	const counts = facetCounts(items, input)
	const sort = sortFromParam(query.get("sort"))
	const group = groups.find((candidate) => candidate.key === query.get("group"))
	const grouped = groupItems(
		sortItems(filterItems(items, input), sort, (item) => item.at),
		group,
	)
	const ordered = grouped.flatMap((bucket) => bucket.items)

	const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
	const rows = triageRows(grouped, collapsed)
	const navKeys = rows.flatMap((row) => (row.type === "item" ? [row.item.key] : []))
	const selected = query.get("sel")
	const open = query.get("open") === "1"

	// Rendered a page at a time. A change of filters starts over; a selection past
	// the end (j held down, a shared link) pulls the pages it needs.
	const filterSignature = `${search}\u0000${JSON.stringify(selection)}\u0000${sort}\u0000${group?.key ?? ""}`
	const [paging, setPaging] = useState({ signature: filterSignature, limit: PAGE })
	if (paging.signature !== filterSignature) setPaging({ signature: filterSignature, limit: PAGE })
	const selectedAt = selected === null ? -1 : navKeys.indexOf(selected)
	const limit = Math.max(paging.limit, Math.ceil((selectedAt + 1) / PAGE) * PAGE)
	let budget = limit
	const shownRows = rows.filter((row) => row.type === "group" || budget-- > 0)

	const activeFilterCount = Object.values(selection).reduce((sum, values) => sum + values.length, 0)
	const clearFilters = () => setParams({ ...clearing(facets.map((facet) => facet.key)), q: null })

	const listRef = useRef<HTMLDivElement>(null)
	const searchRef = useRef<HTMLDivElement>(null)
	useEffect(() => {
		if (selected === null) return
		listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" })
	}, [selected])

	// Every render gets the handler that closes over this render's list.
	useEffect(() => {
		if (suspended) return
		const onKey = (event: KeyboardEvent) => {
			if (event.metaKey || event.ctrlKey || event.altKey) return
			if (isTyping(event.target)) {
				if (event.key === "Escape" && event.target instanceof HTMLElement) event.target.blur()
				return
			}
			// A dialog or the Filters drawer is open: its keys are its own.
			if (document.querySelector('[role="dialog"]')) return
			const current = ordered.find((item) => item.key === selected)
			const onControl =
				event.target instanceof HTMLElement && event.target.closest("a, button") !== null
			switch (event.key) {
				case "j":
				case "k": {
					const next = stepSelection(navKeys, selected, event.key === "j" ? 1 : -1)
					if (next !== null) setParams({ sel: next })
					break
				}
				case "Enter":
				case "o":
					// Enter on a focused link or button is that control's own.
					if (!current || (event.key === "Enter" && onControl)) return
					setParams({ open: open ? null : "1" })
					break
				case "Escape":
					if (open) setParams({ open: null })
					else if (selected !== null) setParams({ sel: null })
					else return
					break
				case "/":
					searchRef.current?.querySelector("input")?.focus()
					break
				case "r": {
					const href = current ? hrefOf(current) : null
					if (!href) return
					window.location.hash = href
					break
				}
				default:
					if (!current || !onShortcut?.(event.key, current)) return
			}
			event.preventDefault()
		}
		window.addEventListener("keydown", onKey)
		return () => window.removeEventListener("keydown", onKey)
	})

	const tools: DetailTools = {
		only: (facetKey, value) =>
			setParams({ [facetKey]: facetParam([value || NO_VALUE]), sel: null, open: null }),
		search,
	}

	const sidebar = (
		<FilterSidebarFrame className="w-56 shrink-0 px-4">
			<FilterSidebarHeader canClear={activeFilterCount > 0 || search !== ""} onClear={clearFilters} />
			<FilterSidebarBody>
				{facets.map((facet) => {
					const Section = facet.searchable ? SearchableFilterSection : FilterSection
					return (
						<Section
							key={facet.key}
							title={facet.title}
							persistKey={`reports-${facet.key}`}
							options={counts[facet.key] ?? []}
							selected={selection[facet.key] ?? []}
							onChange={(values) =>
								setParams({ [facet.key]: facetParam(values), sel: null, open: null })
							}
							getOptionLabel={(value) => facetLabel(facet, value)}
						/>
					)
				})}
			</FilterSidebarBody>
		</FilterSidebarFrame>
	)

	const toolbar = (
		<Toolbar>
			<div ref={searchRef} className="min-w-48 flex-1">
				<ToolbarSearch
					query={search}
					onSearch={(value) => setParams({ q: value ?? null, sel: null, open: null })}
					placeholder={searchPlaceholder}
					debounceMs={150}
				/>
			</div>
			{toolbarRight}
		</Toolbar>
	)

	return (
		<PageShell sidebar={sidebar} toolbar={toolbar} activeFilterCount={activeFilterCount}>
			<div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-background px-4 py-2">
				{tabs}
				<span className="text-xs text-muted-foreground tabular-nums" data-testid="match-count">
					{ordered.length === items.length
						? `${items.length.toLocaleString()} ${noun}`
						: `${ordered.length.toLocaleString()} of ${items.length.toLocaleString()} ${noun}`}
				</span>
				<span className="ml-auto flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
					<span className="hidden items-center gap-1 2xl:flex" aria-hidden="true">
						<Kbd>j</Kbd>
						<Kbd>k</Kbd> move <Kbd>Enter</Kbd> open <Kbd>r</Kbd> replay
						{onShortcut ? (
							<>
								{" "}
								<Kbd>s</Kbd> screenshot
							</>
						) : null}{" "}
						<Kbd>/</Kbd> search
					</span>
					<label className="flex items-center gap-1.5">
						Group
						<NativeSelect
							size="sm"
							aria-label="Group by"
							value={group?.key ?? ""}
							onChange={(event) => {
								setCollapsed(new Set())
								setParams({ group: event.target.value || null })
							}}
						>
							<NativeSelectOption value="">None</NativeSelectOption>
							{groups.map((candidate) => (
								<NativeSelectOption key={candidate.key} value={candidate.key}>
									{candidate.title}
								</NativeSelectOption>
							))}
						</NativeSelect>
					</label>
					<label className="flex items-center gap-1.5">
						Sort
						<NativeSelect
							size="sm"
							aria-label="Sort"
							value={sort}
							onChange={(event) =>
								setParams({ sort: event.target.value === "oldest" ? "oldest" : null })
							}
						>
							<NativeSelectOption value="newest">Newest</NativeSelectOption>
							<NativeSelectOption value="oldest">Oldest</NativeSelectOption>
						</NativeSelect>
					</label>
				</span>
			</div>
			{blocked ?? (
				<div ref={listRef} className={cn(stale && "opacity-60 transition-opacity")}>
					{truncated ? (
						<p
							className="border-b bg-muted/40 px-4 py-2 text-xs text-muted-foreground"
							role="status"
						>
							This window holds more than the newest {REPORT_ROW_LIMIT.toLocaleString()} rows
							the page loads. Narrow the time range to reach the older ones.
						</p>
					) : null}
					{intro && items.length > 0 ? (
						<p className="px-4 pt-2 text-xs text-muted-foreground">{intro}</p>
					) : null}
					{items.length === 0 ? (
						<div className="m-4 rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
							{empty}
						</div>
					) : ordered.length === 0 ? (
						<div className="m-4 rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
							Nothing matches these filters.{" "}
							<button
								type="button"
								className="text-primary hover:underline"
								onClick={clearFilters}
							>
								Clear filters
							</button>
						</div>
					) : (
						<ul data-testid="triage-list" className="divide-y border-b">
							{shownRows.map((row) =>
								row.type === "group" ? (
									<li key={`group:${row.group.key}`} className="bg-muted/40">
										<button
											type="button"
											aria-expanded={!row.collapsed}
											data-testid="group-heading"
											onClick={() =>
												setCollapsed((previous) => {
													const next = new Set(previous)
													if (!next.delete(row.group.key)) next.add(row.group.key)
													return next
												})
											}
											className="flex w-full items-center gap-2 px-4 py-1.5 text-left text-xs font-medium hover:bg-accent"
										>
											{row.collapsed ? <ChevronRightIcon /> : <ChevronDownIcon />}
											<span className="min-w-0 truncate" title={row.group.label}>
												{row.group.label}
											</span>
											<span className="tabular-nums text-muted-foreground">
												{row.group.items.length}
											</span>
										</button>
									</li>
								) : (
									<li
										key={row.item.key}
										data-row-key={row.item.key}
										aria-current={row.item.key === selected ? "true" : undefined}
										className={cn(
											"scroll-mt-12",
											row.item.key === selected &&
												"bg-accent/50 shadow-[inset_2px_0_0_var(--color-primary)]",
										)}
									>
										<button
											type="button"
											aria-expanded={row.item.key === selected && open}
											onClick={() =>
												setParams(
													row.item.key === selected && open
														? { open: null }
														: { sel: row.item.key, open: "1" },
												)
											}
											className="block w-full px-4 py-2 text-left hover:bg-accent/40"
										>
											{renderRow(row.item, search)}
										</button>
										{row.item.key === selected && open ? (
											<div
												className="border-t bg-background px-4 py-3"
												data-testid="row-detail"
											>
												{renderDetail(row.item, tools)}
											</div>
										) : null}
									</li>
								),
							)}
						</ul>
					)}
					{navKeys.length > 0 ? (
						<ListFooter
							shown={Math.min(limit, navKeys.length)}
							total={navKeys.length}
							noun={noun}
							singular={noun === "reports" ? "report" : noun}
							hasMore={navKeys.length > limit}
							onLoadMore={() => setPaging({ signature: filterSignature, limit: limit + PAGE })}
						/>
					) : null}
				</div>
			)}
			{renderOverlay?.(ordered)}
		</PageShell>
	)
}

// ---------------------------------------------------------------------------
// Rows and details
// ---------------------------------------------------------------------------

/** `text` with each search word marked. */
function Marked({ text, search }: { text: string; search: string }) {
	const terms = searchTerms(search)
	if (terms.length === 0) return text
	const lower = text.toLowerCase()
	const parts: Array<ReactNode> = []
	let cursor = 0
	while (cursor < text.length && parts.length < 80) {
		let at = -1
		let length = 0
		for (const term of terms) {
			const found = lower.indexOf(term, cursor)
			if (found !== -1 && (at === -1 || found < at)) {
				at = found
				length = term.length
			}
		}
		if (at === -1) break
		if (at > cursor) parts.push(text.slice(cursor, at))
		parts.push(
			<mark key={at} className="rounded-xs bg-primary/20 text-inherit">
				{text.slice(at, at + length)}
			</mark>,
		)
		cursor = at + length
	}
	if (cursor < text.length) parts.push(text.slice(cursor))
	return <>{parts}</>
}

const pill = "inline-flex shrink-0 items-center rounded-full px-1.5 py-px text-[10px] font-medium"

function FeedbackLine({ report, search }: { report: FeedbackItem; search: string }) {
	return (
		<span
			className="flex flex-col gap-1 lg:flex-row lg:items-center lg:gap-3"
			data-session-id={report.sessionId}
		>
			<span className="line-clamp-2 min-w-0 flex-1 text-sm lg:line-clamp-1">
				{report.category ? (
					<Badge variant="meta" pill size="xs" className="mr-1.5 align-middle">
						{report.category}
					</Badge>
				) : null}
				{report.text ? (
					<Marked text={report.text} search={search} />
				) : (
					<em className="text-muted-foreground">No text</em>
				)}
			</span>
			<span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
				<span className="flex items-center gap-1 lg:w-24 lg:justify-end">
					{report.screenshotUrl ? (
						<span
							className={cn(pill, SESSION_FLAG_STYLES.feedback)}
							title="Has a screenshot you can open here"
						>
							Shot
						</span>
					) : null}
					{report.replay ? (
						<span
							className={cn(pill, SESSION_FLAG_STYLES.replay)}
							title={`Replay kept · ${report.replay}`}
						>
							Replay
						</span>
					) : null}
				</span>
				{report.route ? (
					<span className="max-w-40 truncate font-mono lg:w-36" title={report.route}>
						<Marked text={report.route} search={search} />
					</span>
				) : (
					<span className="hidden lg:block lg:w-36" />
				)}
				<span className="font-mono lg:w-16" title={report.build}>
					{report.build ? shortBuild(report.build) : ""}
				</span>
				<span
					className="ml-auto whitespace-nowrap lg:w-16 lg:text-right"
					title={whenTitle(report.at)}
				>
					{formatRelativeTime(report.at)}
				</span>
			</span>
		</span>
	)
}

function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex min-w-0 gap-2">
			<dt className="w-16 shrink-0 text-muted-foreground">{label}</dt>
			<dd className="min-w-0 break-words">{children}</dd>
		</div>
	)
}

/** A value that narrows the list to itself when pressed. */
function Only({
	facet,
	value,
	tools,
	children,
	mono = true,
}: {
	facet: string
	value: string
	tools: DetailTools
	children?: ReactNode
	mono?: boolean
}) {
	return (
		<button
			type="button"
			title="Show only these"
			onClick={() => tools.only(facet, value)}
			className={cn(
				"text-left underline decoration-dotted underline-offset-2 hover:text-primary",
				mono && "font-mono",
			)}
		>
			{children ?? value}
		</button>
	)
}

function TraceLinks({ traceIds, query }: { traceIds: ReadonlyArray<string>; query: URLSearchParams }) {
	if (traceIds.length === 0) return null
	return (
		<div className="mt-3 flex flex-wrap items-center gap-1 text-[11px]">
			<span className="text-muted-foreground">Session traces</span>
			{traceIds.map((traceId) => (
				<a
					key={traceId}
					href={hrefFor(`/traces/${traceId}`, pageParams(query))}
					className="rounded bg-muted px-1 font-mono hover:underline"
				>
					{traceId.slice(0, 8)}
				</a>
			))}
		</div>
	)
}

function FeedbackDetail({
	report,
	query,
	tools,
	onView,
}: {
	report: FeedbackItem
	query: URLSearchParams
	tools: DetailTools
	onView: () => void
}) {
	return (
		<div className="flex flex-col gap-4 md:flex-row">
			<div className="min-w-0 flex-1">
				<p className="whitespace-pre-wrap text-sm">
					{report.text ? (
						<Marked text={report.text} search={tools.search} />
					) : (
						<em className="text-muted-foreground">No text</em>
					)}
				</p>
				{report.error ? (
					<p className="mt-1 text-xs text-severity-error">On error: {report.error}</p>
				) : null}
				<dl className="mt-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
					<Field label="When">
						<span title={formatUtcTitle(report.at)}>{formatLocalDateTime(report.at)}</span>
					</Field>
					{report.route ? (
						<Field label="Route">
							<Only facet="route" value={report.route} tools={tools} />
						</Field>
					) : null}
					{report.build ? (
						<Field label="Build">
							<Only facet="build" value={report.build} tools={tools} />
						</Field>
					) : null}
					{report.userId ? (
						<Field label="User">
							<Only facet="user" value={report.userId} tools={tools} />
						</Field>
					) : null}
					{report.trigger ? <Field label="Trigger">{report.trigger}</Field> : null}
					{report.category ? <Field label="Category">{report.category}</Field> : null}
					<Field label="App">
						{appOf(report.service, report.environment) || "unknown"}
						{report.internal ? (
							<Badge variant="muted" pill size="xs" className="ml-1.5">
								internal
							</Badge>
						) : null}
					</Field>
					<Field label="Session">
						<span className="font-mono" title={report.sessionId}>
							{shortId(report.sessionId, "session", { length: 8 })}
						</span>
						{report.replay ? (
							<span className={cn(pill, SESSION_FLAG_STYLES.replay, "ml-1.5")}>
								Replay kept · {report.replay}
							</span>
						) : null}
					</Field>
				</dl>
				<div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
					<a
						href={sessionHref(report.sessionId, report.seq, query)}
						className="font-medium text-primary hover:underline"
					>
						Open replay at the report
					</a>
					{report.screenshotUrl ? (
						<>
							{screenshotLoadsInline(report.screenshotUrl) ? (
								<Button
									size="xs"
									variant="outline"
									onClick={onView}
									data-testid="view-screenshot"
								>
									View screenshot
								</Button>
							) : (
								<span
									className="text-muted-foreground"
									title="Only known screenshot routes open in the page; this one is a link"
								>
									Screenshot on {hostOf(report.screenshotUrl)}
								</span>
							)}
							<a
								href={report.screenshotUrl}
								target="_blank"
								rel="noreferrer noopener"
								className="text-primary hover:underline"
							>
								Open in new tab
							</a>
						</>
					) : report.screenshot === "yes" ? (
						<span
							className="text-muted-foreground"
							title="The event says one was attached but carries no link"
						>
							Screenshot attached (no link)
						</span>
					) : null}
				</div>
				<TraceLinks traceIds={report.traceIds} query={query} />
			</div>
			{report.screenshotUrl && screenshotLoadsInline(report.screenshotUrl) ? (
				<ScreenshotThumb url={report.screenshotUrl} onView={onView} />
			) : null}
		</div>
	)
}

/**
 * The screenshot, small, beside an open report. Loaded straight from the app that
 * holds it (see `screenshot-viewer.tsx`), so where the browser will not send that
 * app's sign-in it says so and leaves the viewer and the new-tab link to explain.
 */
function ScreenshotThumb({ url, onView }: { url: string; onView: () => void }) {
	const [failedUrl, setFailedUrl] = useState<string | null>(null)
	if (failedUrl === url) {
		return (
			<p
				className="w-full shrink-0 self-start rounded-lg border border-dashed p-3 text-xs text-muted-foreground md:w-44"
				data-testid="thumb-unavailable"
			>
				No preview here: the screenshot is behind another site's sign-in.{" "}
				<button type="button" className="text-primary hover:underline" onClick={onView}>
					Why, and how to see it
				</button>
			</p>
		)
	}
	return (
		<button
			type="button"
			onClick={onView}
			title="View screenshot"
			className="w-fit shrink-0 self-start overflow-hidden rounded-lg border bg-muted/40 hover:border-primary"
			data-testid="screenshot-thumb"
		>
			<img
				key={url}
				src={url}
				alt="Screenshot sent with this report"
				referrerPolicy="no-referrer"
				loading="lazy"
				decoding="async"
				onError={() => setFailedUrl(url)}
				className="block max-h-56 w-auto max-w-44 object-contain"
			/>
		</button>
	)
}

function DeathLine({ death, search }: { death: DeathItem; search: string }) {
	return (
		<span className="flex flex-col gap-1 lg:flex-row lg:items-center lg:gap-3" data-kind={death.kind}>
			<span className="flex min-w-0 flex-1 items-center gap-2 text-sm">
				<span className={cn(pill, SESSION_FLAG_STYLES[death.category])}>{kindLabel(death.kind)}</span>
				<span className="min-w-0 truncate" title={death.summary}>
					<Marked text={death.summary} search={search} />
				</span>
			</span>
			<span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
				<span className="max-w-40 truncate lg:w-40">
					{appOf(death.service, death.environment) || "unknown app"}
				</span>
				<span className="font-mono lg:w-16" title={death.version}>
					{death.version ? shortBuild(death.version) : ""}
				</span>
				<span
					className="ml-auto whitespace-nowrap lg:w-16 lg:text-right"
					title={`${death.source === "span" ? "Died" : "Reported"} ${whenTitle(death.at)}`}
				>
					{formatRelativeTime(death.at)}
				</span>
			</span>
		</span>
	)
}

function DeathDetail({
	death,
	query,
	tools,
}: {
	death: DeathItem
	query: URLSearchParams
	tools: DetailTools
}) {
	return (
		<div>
			<p className="whitespace-pre-wrap break-words font-mono text-xs">
				<Marked text={death.summary} search={tools.search} />
			</p>
			<dl className="mt-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
				<Field label={death.source === "span" ? "Died" : "Reported"}>
					<span title={formatUtcTitle(death.at)}>{formatLocalDateTime(death.at)}</span>
					{death.source === "transcript" ? (
						<span className="text-muted-foreground">
							{" "}
							(no exit span arrived, so this is the next launch)
						</span>
					) : null}
				</Field>
				<Field label="Kind">
					<Only facet="kind" value={death.kind} tools={tools} mono={false}>
						{kindLabel(death.kind)}
					</Only>
				</Field>
				<Field label="App">
					{appOf(death.service, death.environment) || "unknown"}
					{death.internal ? (
						<Badge variant="muted" pill size="xs" className="ml-1.5">
							internal
						</Badge>
					) : null}
				</Field>
				{death.version ? (
					<Field label="Build">
						<Only facet="build" value={death.version} tools={tools} />
					</Field>
				) : null}
				<Field label="Session">
					{death.sessionId ? (
						<span className="font-mono" title={death.sessionId}>
							{shortId(death.sessionId, "session", { length: 8 })}
						</span>
					) : (
						"none"
					)}
				</Field>
			</dl>
			<div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
				{death.sessionId ? (
					<a
						href={sessionHref(death.sessionId, death.seq, query)}
						className="font-medium text-primary hover:underline"
					>
						{death.seq === null
							? "Open the session that reported it"
							: "Open replay at the report"}
					</a>
				) : (
					<span className="text-muted-foreground">No session reported it</span>
				)}
				{death.traceId ? (
					<a
						href={hrefFor(`/traces/${death.traceId}`, pageParams(query))}
						className="text-primary hover:underline"
					>
						Exit span
					</a>
				) : null}
				{(death.alsoReportedIn ?? []).length > 0 ? (
					<span className="flex flex-wrap items-center gap-1 text-muted-foreground">
						Re-sent in
						{(death.alsoReportedIn ?? []).map((id) => (
							<a
								key={id}
								href={sessionHref(id, null, query)}
								className="font-mono text-primary hover:underline"
							>
								{shortId(id, "session", { length: 8 })}
							</a>
						))}
					</span>
				) : null}
			</div>
			<TraceLinks traceIds={death.traceIds} query={query} />
		</div>
	)
}
