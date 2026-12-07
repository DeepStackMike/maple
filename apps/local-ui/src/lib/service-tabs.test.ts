import { describe, expect, it } from "vitest"
import type {
	ServiceEndpointRow,
	ServiceEndpointStatusClassRow,
} from "@maple/query-engine/ch/harbr-service-tabs"
import {
	API_SORT,
	SERVICE_TAB_ALL_PARAMS,
	errorShares,
	DB_SORT,
	matchesSearch,
	mixShares,
	nextSort,
	parseServiceTab,
	parseSort,
	sortParam,
	splitEndpoint,
	toApiEndpoints,
	totalMix,
	visibleEndpoints,
} from "./service-tabs"

const row = (spanName: string, over: Partial<ServiceEndpointRow> = {}): ServiceEndpointRow => ({
	spanName,
	spanCount: 10,
	estimatedSpanCount: 10,
	errorCount: 0,
	estimatedErrorCount: 0,
	errorRate: 0,
	avgDurationMs: 5,
	p50DurationMs: 4,
	p95DurationMs: 9,
	httpStatusCount: 10,
	http4xxCount: 0,
	http5xxCount: 0,
	requestBodyBytes: 0,
	requestBodyCount: 0,
	...over,
})

const cls = (
	spanName: string,
	over: Partial<ServiceEndpointStatusClassRow> = {},
): ServiceEndpointStatusClassRow => ({
	spanName,
	total: 10,
	s2xx: 10,
	s3xx: 0,
	s4xx: 0,
	s5xx: 0,
	other: 0,
	...over,
})

describe("service tabs", () => {
	it("reads the tab, defaulting to the overview", () => {
		expect(parseServiceTab("api")).toBe("api")
		expect(parseServiceTab("deps")).toBe("deps")
		expect(parseServiceTab(null)).toBe("overview")
		expect(parseServiceTab("nope")).toBe("overview")
	})

	it("round-trips sort params, the default carrying none", () => {
		expect(parseSort(null, API_SORT)).toEqual({ key: "requests", dir: "desc" })
		expect(parseSort("p95", API_SORT)).toEqual({ key: "p95", dir: "desc" })
		expect(parseSort("p95.asc", API_SORT)).toEqual({ key: "p95", dir: "asc" })
		expect(parseSort("bogus.asc", API_SORT)).toEqual({ key: "requests", dir: "asc" })
		expect(parseSort("query", DB_SORT)).toEqual({ key: "query", dir: "asc" })
		expect(sortParam({ key: "requests", dir: "desc" }, API_SORT)).toBeNull()
		expect(sortParam({ key: "requests", dir: "asc" }, API_SORT)).toBe("requests.asc")
		expect(sortParam({ key: "endpoint", dir: "asc" }, API_SORT)).toBe("endpoint")
		const first = nextSort({ key: "requests", dir: "desc" }, "p95", API_SORT)
		expect(first).toEqual({ key: "p95", dir: "desc" })
		expect(nextSort(first, "p95", API_SORT)).toEqual({ key: "p95", dir: "asc" })
	})

	it("splits endpoint names", () => {
		expect(splitEndpoint("GET /api/x y")).toEqual({ method: "GET", route: "/api/x y" })
		expect(splitEndpoint("plain")).toEqual({ method: "", route: "plain" })
	})

	it("keeps names no Server span answered out of the served list", () => {
		const { served, unserved } = toApiEndpoints(
			[row("GET /a"), row("POST monitor.example.com", { httpStatusCount: 0 })],
			[cls("GET /a", { s2xx: 6, s4xx: 3, s5xx: 1 })],
		)
		expect(served.map((e) => e.spanName)).toEqual(["GET /a"])
		expect(unserved.map((e) => e.spanName)).toEqual(["POST monitor.example.com"])
		expect(mixShares(served[0]!.mix)).toEqual({ s2xx: 0.6, s3xx: 0, s4xx: 0.3, s5xx: 0.1, other: 0 })
	})

	it("adds the mixes up, and has none without status rows", () => {
		const { served } = toApiEndpoints(
			[row("GET /a"), row("GET /b")],
			[cls("GET /a", { total: 4, s2xx: 4 }), cls("GET /b", { total: 6, s2xx: 3, s3xx: 3 })],
		)
		expect(totalMix(served)).toEqual({ s2xx: 7, s3xx: 3, s4xx: 0, s5xx: 0, other: 0, total: 10 })
		expect(totalMix(toApiEndpoints([row("GET /c")], []).served)).toBeNull()
	})

	it("searches every word and sorts with a stable tie-break", () => {
		const { served } = toApiEndpoints(
			[
				row("GET /api/users", { p95DurationMs: 30 }),
				row("POST /api/users", { p95DurationMs: 30 }),
				row("GET /api/orders", { p95DurationMs: 50 }),
			],
			[],
		)
		expect(
			visibleEndpoints(served, "users get", { key: "p95", dir: "desc" }).map((e) => e.spanName),
		).toEqual(["GET /api/users"])
		expect(visibleEndpoints(served, "", { key: "p95", dir: "desc" }).map((e) => e.spanName)).toEqual([
			"GET /api/orders",
			"GET /api/users",
			"POST /api/users",
		])
		expect(matchesSearch("GET /x", "")).toBe(true)
	})

	it("takes 4xx and 5xx from the exact counters, and serves only what answered with a status", () => {
		const { served, unserved } = toApiEndpoints(
			[
				row("GET /a", { httpStatusCount: 20, http4xxCount: 5, http5xxCount: 1 }),
				// The hourly table has a status for it, the exact window none: not served.
				row("GET /edge", { httpStatusCount: 0 }),
			],
			[cls("GET /a", { s4xx: 9 }), cls("GET /edge")],
		)
		expect(served.map((e) => e.spanName)).toEqual(["GET /a"])
		expect(unserved.map((e) => e.spanName)).toEqual(["GET /edge"])
		expect(served[0]!.errorShares).toEqual({ s4xx: 0.25, s5xx: 0.05 })
		expect(errorShares({ httpStatusCount: 0, http4xxCount: 0, http5xxCount: 0 })).toBeNull()
	})

	it("names every tab param, for the back fallback to strip", () => {
		expect([...SERVICE_TAB_ALL_PARAMS].sort()).toEqual([
			"dbq",
			"dbsort",
			"ep",
			"hostsort",
			"q",
			"sort",
			"tab",
		])
	})
})
