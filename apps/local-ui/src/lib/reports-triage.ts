// Reports triage (Harbr): search, facets with counts, grouping, sorting and the
// URL params of the Reports page. Everything here works on the rows the page has
// already loaded, so no filter adds a query and the list stays the one the
// sidecar's `maple_reports` returns.

import { Option } from "effect"
import { trySync } from "@maple/ui/lib/try-sync"
import { decodeSegment } from "./router"
import type { TriageStatus } from "./triage-keys"

export const REPORT_TABS = ["feedback", "deaths"] as const
export type ReportsTab = (typeof REPORT_TABS)[number]

/** One filterable property of an item. Its `key` is also its URL param. */
export interface FacetDef<T> {
	readonly key: string
	readonly title: string
	/** The item's value; `""` is shown as "(none)". */
	readonly valueOf: (item: T) => string
	/** How a value reads in the sidebar and as a group heading. */
	readonly label?: (value: string) => string
	/** Many distinct values: gets a search box in the sidebar. */
	readonly searchable?: boolean
}

/** What an item with no value for a facet is filed under, in the sidebar and the URL. */
export const NO_VALUE = "(none)"

const valueFor = <T>(facet: FacetDef<T>, item: T): string => facet.valueOf(item) || NO_VALUE

export const facetLabel = <T>(facet: FacetDef<T>, value: string): string =>
	value === NO_VALUE ? "(none)" : (facet.label?.(value) ?? value)

/** Chosen values per facet key. A facet matches when the item has any of them. */
export type FacetSelection = Readonly<Record<string, ReadonlyArray<string>>>

// A value may hold a comma (a route with a query, a free-text category), so each
// is percent-encoded before joining.
export const facetParam = (values: ReadonlyArray<string>): string | null =>
	values.length === 0 ? null : values.map((value) => encodeURIComponent(value)).join(",")

export function facetValuesFromParam(param: string | null | undefined): Array<string> {
	if (!param) return []
	const values = param.split(",").map(decodeSegment)
	return [...new Set(values.filter((value) => value !== ""))]
}

export function selectionFromQuery<T>(
	facets: ReadonlyArray<FacetDef<T>>,
	query: URLSearchParams,
): Record<string, Array<string>> {
	const selection: Record<string, Array<string>> = {}
	for (const facet of facets) {
		const values = facetValuesFromParam(query.get(facet.key))
		if (values.length > 0) selection[facet.key] = values
	}
	return selection
}

/** The words of a search, lower-cased. Every one has to appear. */
export const searchTerms = (search: string): Array<string> =>
	search
		.toLowerCase()
		.split(/\s+/)
		.filter((term) => term !== "")

export const matchesSearch = (haystack: string, terms: ReadonlyArray<string>): boolean => {
	if (terms.length === 0) return true
	const text = haystack.toLowerCase()
	return terms.every((term) => text.includes(term))
}

export interface TriageInput<T> {
	readonly facets: ReadonlyArray<FacetDef<T>>
	readonly selection: FacetSelection
	readonly search: string
	/** Everything the search box looks through for one item. */
	readonly textOf: (item: T) => string
}

const matchesFacets = <T>(item: T, input: TriageInput<T>, except?: string): boolean =>
	input.facets.every((facet) => {
		if (facet.key === except) return true
		const chosen = input.selection[facet.key]
		return chosen === undefined || chosen.length === 0 || chosen.includes(valueFor(facet, item))
	})

/** Items passing the search and every facet. */
export function filterItems<T>(items: ReadonlyArray<T>, input: TriageInput<T>): Array<T> {
	const terms = searchTerms(input.search)
	return items.filter((item) => matchesSearch(input.textOf(item), terms) && matchesFacets(item, input))
}

export interface FacetCount {
	readonly name: string
	readonly count: number
}

/**
 * Each facet's values with how many items would show if that value were chosen:
 * counted under the search and every *other* facet, so ticking a second value in
 * a facet never zeroes its siblings. Chosen values stay listed at 0. Largest first.
 */
export function facetCounts<T>(
	items: ReadonlyArray<T>,
	input: TriageInput<T>,
): Record<string, Array<FacetCount>> {
	const terms = searchTerms(input.search)
	const searched = items.filter((item) => matchesSearch(input.textOf(item), terms))
	const out: Record<string, Array<FacetCount>> = {}
	for (const facet of input.facets) {
		const counts = new Map<string, number>()
		for (const item of searched) {
			if (!matchesFacets(item, input, facet.key)) continue
			const value = valueFor(facet, item)
			counts.set(value, (counts.get(value) ?? 0) + 1)
		}
		for (const chosen of input.selection[facet.key] ?? []) if (!counts.has(chosen)) counts.set(chosen, 0)
		out[facet.key] = [...counts]
			.map(([name, count]) => ({ name, count }))
			.sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1))
	}
	return out
}

export const REPORT_SORTS = ["newest", "oldest", "triaged"] as const
export type ReportSort = (typeof REPORT_SORTS)[number]

export const sortFromParam = (param: string | null | undefined): ReportSort =>
	param === "oldest" ? "oldest" : param === "triaged" ? "triaged" : "newest"

/**
 * By time; ties keep their loaded order. `at` is the warehouse's sortable UTC string. `triaged`
 * puts the most recently marked first (by the sidecar's ISO `updatedAt`), then the never-marked
 * ones newest first, so whatever was just marked done is at the top of the Done view.
 */
export function sortItems<T>(
	items: ReadonlyArray<T>,
	sort: ReportSort,
	atOf: (item: T) => string,
	triagedAtOf: (item: T) => string | undefined = () => undefined,
): Array<T> {
	const direction = sort === "oldest" ? 1 : -1
	return items
		.map((item, index) => ({ item, index, at: atOf(item), triagedAt: triagedAtOf(item) }))
		.sort((a, b) => {
			if (sort === "triaged" && a.triagedAt !== b.triagedAt) {
				if (a.triagedAt === undefined) return 1
				if (b.triagedAt === undefined) return -1
				return a.triagedAt < b.triagedAt ? 1 : -1
			}
			return a.at === b.at ? a.index - b.index : a.at < b.at ? -direction : direction
		})
		.map((entry) => entry.item)
}

export interface ItemGroup<T> {
	/** The grouped value; `""` when the list is not grouped. */
	readonly key: string
	readonly label: string
	readonly items: ReadonlyArray<T>
}

/** How a list can be grouped: by one of its facets, or by local day. */
export interface GroupDef<T> {
	readonly key: string
	readonly title: string
	readonly valueOf: (item: T) => string
	readonly label?: (value: string) => string
	/** Groups keep the order their first item has in the sorted list, instead of largest first. */
	readonly inListOrder?: boolean
}

/**
 * The sorted items in groups. Largest group first (ties by name), so the route
 * or build with the most reports leads; a day grouping follows the list's order.
 * Ungrouped is one unnamed group.
 */
export function groupItems<T>(items: ReadonlyArray<T>, group: GroupDef<T> | undefined): Array<ItemGroup<T>> {
	if (!group) return [{ key: "", label: "", items }]
	const buckets = new Map<string, Array<T>>()
	for (const item of items) {
		const value = group.valueOf(item) || NO_VALUE
		const bucket = buckets.get(value)
		if (bucket) bucket.push(item)
		else buckets.set(value, [item])
	}
	const groups = [...buckets].map(([key, grouped]) => ({
		key,
		label: key === NO_VALUE ? "(none)" : (group.label?.(key) ?? key),
		items: grouped,
	}))
	return group.inListOrder
		? groups
		: groups.sort((a, b) => b.items.length - a.items.length || (a.label < b.label ? -1 : 1))
}

export type TriageRow<T> =
	| { readonly type: "group"; readonly group: ItemGroup<T>; readonly collapsed: boolean }
	| { readonly type: "item"; readonly item: T }

/** Group headings and the items under them, in display order; a collapsed group keeps only its heading. */
export function triageRows<T>(
	groups: ReadonlyArray<ItemGroup<T>>,
	collapsed: ReadonlySet<string>,
): Array<TriageRow<T>> {
	const rows: Array<TriageRow<T>> = []
	for (const group of groups) {
		const isCollapsed = group.key !== "" && collapsed.has(group.key)
		if (group.key !== "") rows.push({ type: "group", group, collapsed: isCollapsed })
		if (!isCollapsed) for (const item of group.items) rows.push({ type: "item", item })
	}
	return rows
}

/** The item `step` places from the selected one, clamped to the ends. No selection starts at the first (or last). */
export function stepSelection(
	keys: ReadonlyArray<string>,
	selected: string | null,
	step: 1 | -1,
): string | null {
	if (keys.length === 0) return null
	const at = selected === null ? -1 : keys.indexOf(selected)
	if (at === -1) return step === 1 ? keys[0]! : keys[keys.length - 1]!
	return keys[Math.min(keys.length - 1, Math.max(0, at + step))]!
}

/** `YYYY-MM-DD` in the viewer's zone, from the warehouse's UTC `YYYY-MM-DD HH:MM:SS[.fff]`. */
export function localDayOf(at: string): string {
	const date = new Date(`${at.slice(0, 19).replace(" ", "T")}Z`)
	if (Number.isNaN(date.getTime())) return ""
	const pad = (value: number) => String(value).padStart(2, "0")
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function dayLabel(day: string): string {
	const date = new Date(`${day}T12:00:00`)
	return Number.isNaN(date.getTime())
		? day
		: date.toLocaleDateString(undefined, {
				weekday: "short",
				year: "numeric",
				month: "short",
				day: "numeric",
			})
}

/** Unique keys for a list, in order: a repeated base gets `~2`, `~3`… */
export function uniqueKeys(bases: ReadonlyArray<string>): Array<string> {
	const seen = new Map<string, number>()
	return bases.map((base) => {
		const count = (seen.get(base) ?? 0) + 1
		seen.set(base, count)
		return count === 1 ? base : `${base}~${count}`
	})
}

/** The site a screenshot is served from, for the viewer's copy. */
export function hostOf(url: string): string {
	return Option.getOrElse(
		trySync(() => new URL(url).host),
		() => "its site",
	)
}

// ---------------------------------------------------------------------------
// Triage status: new, seen, done (kept by the sidecar, see `triage-keys.ts`)
// ---------------------------------------------------------------------------

/** What the Status select offers. `open` is what is left to do: new or seen. */
export const STATUS_FILTERS = ["open", "new", "seen", "done", "all"] as const
export type StatusFilter = (typeof STATUS_FILTERS)[number]

/** The `status` hash param. Absent is `open`: the page opens on what is not done. */
export const statusFilterFromParam = (param: string | null | undefined): StatusFilter =>
	STATUS_FILTERS.find((filter) => filter === param) ?? "open"

/** The param for a choice, or `null` for the default so a plain link stays plain. */
export const statusFilterParam = (filter: StatusFilter): string | null => (filter === "open" ? null : filter)

export const matchesStatusFilter = (status: TriageStatus, filter: StatusFilter): boolean =>
	filter === "all" || (filter === "open" ? status !== "done" : status === filter)

/** How many items each Status choice would show. */
export function statusFilterCounts(
	items: ReadonlyArray<{ readonly status: TriageStatus }>,
): Record<StatusFilter, number> {
	const counts = { open: 0, new: 0, seen: 0, done: 0, all: items.length }
	for (const item of items) {
		counts[item.status] += 1
		if (item.status !== "done") counts.open += 1
	}
	return counts
}

/**
 * Where the selection goes when the selected item leaves the list (marked done
 * under "not done"): the next one down, else the one above, else nowhere.
 */
export function selectionAfterLeaving(keys: ReadonlyArray<string>, leaving: string): string | null {
	const at = keys.indexOf(leaving)
	if (at === -1) return null
	return keys[at + 1] ?? keys[at - 1] ?? null
}
