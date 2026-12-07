import { describe, expect, it } from "vitest"
import {
	facetCounts,
	facetParam,
	facetValuesFromParam,
	filterItems,
	groupItems,
	localDayOf,
	matchesStatusFilter,
	NO_VALUE,
	selectionAfterLeaving,
	selectionFromQuery,
	sortItems,
	STATUS_FILTERS,
	statusFilterCounts,
	statusFilterFromParam,
	statusFilterParam,
	stepSelection,
	triageRows,
	uniqueKeys,
	type FacetDef,
	type StatusFilter,
	type TriageInput,
} from "./reports-triage"

interface Report {
	readonly key: string
	readonly at: string
	readonly text: string
	readonly route: string
	readonly build: string
}

const reports: ReadonlyArray<Report> = [
	{
		key: "a",
		at: "2026-12-01 10:00:00",
		text: "Timer resets when I lock the phone",
		route: "/cooking",
		build: "b1",
	},
	{ key: "b", at: "2026-12-01 09:00:00", text: "Spanish text on the home card", route: "/", build: "b1" },
	{ key: "c", at: "2026-11-30 23:30:00", text: "Timer sound is too quiet", route: "/cooking", build: "b2" },
	{ key: "d", at: "2026-11-30 08:00:00", text: "Love the new home", route: "", build: "b2" },
]

const facets: ReadonlyArray<FacetDef<Report>> = [
	{ key: "route", title: "Route", valueOf: (r) => r.route },
	{ key: "build", title: "Build", valueOf: (r) => r.build },
]

const input = (over: Partial<TriageInput<Report>> = {}): TriageInput<Report> => ({
	facets,
	selection: {},
	search: "",
	textOf: (r) => `${r.text}\n${r.route}`,
	...over,
})

const keys = (items: ReadonlyArray<Report>) => items.map((r) => r.key).join("")

describe("filterItems", () => {
	it("needs every search word, in any order and case", () => {
		expect(keys(filterItems(reports, input({ search: "TIMER phone" })))).toBe("a")
		expect(keys(filterItems(reports, input({ search: "timer" })))).toBe("ac")
		expect(keys(filterItems(reports, input({ search: "  " })))).toBe("abcd")
	})

	it("matches any chosen value within a facet and every facet across them", () => {
		expect(keys(filterItems(reports, input({ selection: { route: ["/cooking", "/"] } })))).toBe("abc")
		expect(keys(filterItems(reports, input({ selection: { route: ["/cooking"], build: ["b2"] } })))).toBe(
			"c",
		)
	})

	it("files a missing value under (none)", () => {
		expect(keys(filterItems(reports, input({ selection: { route: [NO_VALUE] } })))).toBe("d")
	})
})

describe("facetCounts", () => {
	it("counts a facet under the search and the other facets, not under itself", () => {
		const counts = facetCounts(
			reports,
			input({ search: "timer", selection: { route: ["/cooking"], build: ["b1"] } }),
		)
		// Route is counted with build=b1 and the search applied.
		expect(counts.route).toEqual([{ name: "/cooking", count: 1 }])
		// Build is counted with route=/cooking and the search, so b2 is still offered.
		expect(counts.build).toEqual([
			{ name: "b1", count: 1 },
			{ name: "b2", count: 1 },
		])
	})

	it("keeps a chosen value that now matches nothing, at 0", () => {
		const counts = facetCounts(reports, input({ search: "love", selection: { route: ["/cooking"] } }))
		expect(counts.route).toEqual([
			{ name: NO_VALUE, count: 1 },
			{ name: "/cooking", count: 0 },
		])
	})

	it("lists the largest first", () => {
		expect(facetCounts(reports, input()).route!.map((option) => option.name)).toEqual([
			"/cooking",
			NO_VALUE,
			"/",
		])
	})
})

describe("sortItems and groupItems", () => {
	it("sorts by time either way", () => {
		expect(keys(sortItems(reports, "oldest", (r) => r.at))).toBe("dcba")
		expect(keys(sortItems([...reports].reverse(), "newest", (r) => r.at))).toBe("abcd")
	})

	it("puts the most recently triaged first, then the never-triaged newest first", () => {
		const triagedAt = new Map([
			["c", "2026-12-01T16:55:00.000Z"],
			["d", "2026-12-01T16:57:00.000Z"],
		])
		const sorted = sortItems(reports, "triaged", (r) => r.at, (r) => triagedAt.get(keys([r])))
		expect(keys(sorted)).toBe("dcab")
	})

	it("puts the largest group first and keeps each group's order", () => {
		const groups = groupItems(reports, { key: "route", title: "Route", valueOf: (r) => r.route })
		expect(groups.map((g) => [g.label, keys(g.items)])).toEqual([
			["/cooking", "ac"],
			["(none)", "d"],
			["/", "b"],
		])
	})

	it("keeps a day grouping in list order", () => {
		const groups = groupItems(reports, {
			key: "day",
			title: "Day",
			valueOf: (r) => r.at.slice(0, 10),
			inListOrder: true,
		})
		expect(groups.map((g) => [g.key, g.items.length])).toEqual([
			["2026-12-01", 2],
			["2026-11-30", 2],
		])
	})

	it("is one unnamed group when not grouped", () => {
		expect(groupItems(reports, undefined)).toEqual([{ key: "", label: "", items: reports }])
	})
})

describe("triageRows", () => {
	it("drops a collapsed group's items but keeps its heading", () => {
		const groups = groupItems(reports, { key: "build", title: "Build", valueOf: (r) => r.build })
		const rows = triageRows(groups, new Set(["b1"]))
		expect(
			rows.map((row) =>
				row.type === "group" ? `[${row.group.key}${row.collapsed ? "-" : "+"}]` : row.item.key,
			),
		).toEqual(["[b1-]", "[b2+]", "c", "d"])
	})

	it("has no headings when ungrouped", () => {
		expect(
			triageRows(groupItems(reports, undefined), new Set()).every((row) => row.type === "item"),
		).toBe(true)
	})
})

describe("stepSelection", () => {
	const order = ["a", "b", "c"]
	it("starts at the near end, steps, and stops at the ends", () => {
		expect(stepSelection(order, null, 1)).toBe("a")
		expect(stepSelection(order, null, -1)).toBe("c")
		expect(stepSelection(order, "a", 1)).toBe("b")
		expect(stepSelection(order, "c", 1)).toBe("c")
		expect(stepSelection(order, "a", -1)).toBe("a")
	})

	it("restarts when the selected item was filtered away, and is null on an empty list", () => {
		expect(stepSelection(order, "gone", 1)).toBe("a")
		expect(stepSelection([], "a", 1)).toBeNull()
	})
})

describe("URL params", () => {
	it("round-trips values holding commas and spaces", () => {
		const values = ["/search?q=a,b", "two words", NO_VALUE]
		expect(facetValuesFromParam(facetParam(values))).toEqual(values)
		expect(facetParam([])).toBeNull()
		expect(facetValuesFromParam(null)).toEqual([])
	})

	it("survives the URL and ignores facets it does not know", () => {
		const query = new URLSearchParams()
		query.set("route", facetParam(["/a,b", "/c"])!)
		query.set("other", "x")
		const again = new URLSearchParams(query.toString())
		expect(selectionFromQuery(facets, again)).toEqual({ route: ["/a,b", "/c"] })
	})

	it("keeps a malformed value rather than throwing", () => {
		expect(facetValuesFromParam("%E0%A4%A")).toEqual(["%E0%A4%A"])
	})
})

describe("helpers", () => {
	it("numbers repeated keys", () => {
		expect(uniqueKeys(["a", "b", "a", "a"])).toEqual(["a", "b", "a~2", "a~3"])
	})

	it("reads the warehouse's UTC string as a local day", () => {
		expect(localDayOf("2026-12-01 14:56:12.208000000")).toMatch(/^2026-1[12]-(30|01|02)$/)
		expect(localDayOf("nonsense")).toBe("")
	})
})

describe("status filter", () => {
	const items = [{ status: "new" }, { status: "seen" }, { status: "done" }, { status: "done" }] as const

	it("opens on what is not done, and keeps the default out of the URL", () => {
		expect(statusFilterFromParam(null)).toBe("open")
		expect(statusFilterFromParam("nonsense")).toBe("open")
		expect(statusFilterFromParam("done")).toBe("done")
		expect(statusFilterParam("open")).toBeNull()
		expect(statusFilterParam("all")).toBe("all")
	})

	it("matches and counts each choice", () => {
		const shown = (filter: StatusFilter) =>
			items.filter((item) => matchesStatusFilter(item.status, filter)).length
		expect(STATUS_FILTERS.map(shown)).toEqual([2, 1, 1, 2, 4])
		expect(statusFilterCounts(items)).toEqual({ open: 2, new: 1, seen: 1, done: 2, all: 4 })
	})

	it("moves the selection on when its item leaves the list", () => {
		expect(selectionAfterLeaving(["a", "b", "c"], "b")).toBe("c")
		expect(selectionAfterLeaving(["a", "b", "c"], "c")).toBe("b")
		expect(selectionAfterLeaving(["a"], "a")).toBeNull()
		expect(selectionAfterLeaving(["a"], "z")).toBeNull()
	})
})
