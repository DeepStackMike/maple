// The service page's API and Dependencies tabs: the pure halves.
//
// Harbr's fork. The rows come from `@maple/query-engine/ch/harbr-service-tabs`;
// this file merges them, sorts and searches them, and reads and writes the tab
// and sort state the URL carries (`tab`, `q`, `sort`, `dbsort`, `hostsort`,
// `ep`, `dbq`).

import type {
	ServiceDbQueryRow,
	ServiceEndpointRow,
	ServiceEndpointStatusClassRow,
	ServiceExternalEdgeRow,
} from "@maple/query-engine/ch/harbr-service-tabs"

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

export const SERVICE_TABS = [
	{ key: "overview", label: "Overview" },
	{ key: "api", label: "API" },
	{ key: "deps", label: "Dependencies" },
] as const

export type ServiceTab = (typeof SERVICE_TABS)[number]["key"]

/** `tab=api` or `tab=deps`; anything else is the overview, which carries no param. */
export function parseServiceTab(param: string | null): ServiceTab {
	return param === "api" || param === "deps" ? param : "overview"
}

/** Params a tab owns, dropped when another tab is opened. */
export const SERVICE_TAB_PARAMS = {
	overview: [],
	api: ["q", "sort", "ep"],
	deps: ["dbsort", "hostsort", "dbq"],
} as const satisfies Record<ServiceTab, ReadonlyArray<string>>

// ---------------------------------------------------------------------------
// Sorting: `sort=p95` is p95 in the column's natural direction, `sort=p95.asc`
// or `.desc` the other one; the table's default carries no param.
// ---------------------------------------------------------------------------

export type SortDir = "asc" | "desc"

export interface SortSpec<K extends string> {
	readonly key: K
	readonly dir: SortDir
}

export interface SortColumns<K extends string> {
	/** Each key's natural direction: names A→Z, numbers largest first. */
	readonly natural: Record<K, SortDir>
	readonly fallback: K
}

export function parseSort<K extends string>(param: string | null, columns: SortColumns<K>): SortSpec<K> {
	const [rawKey, rawDir] = (param ?? "").split(".")
	const key = rawKey && rawKey in columns.natural ? (rawKey as K) : columns.fallback
	const dir = rawDir === "asc" || rawDir === "desc" ? rawDir : columns.natural[key]
	return { key, dir }
}

/** The param for a spec: `null` for the default, the bare key in its natural direction. */
export function sortParam<K extends string>(spec: SortSpec<K>, columns: SortColumns<K>): string | null {
	const natural = columns.natural[spec.key]
	if (spec.key === columns.fallback && spec.dir === natural) return null
	return spec.dir === natural ? spec.key : `${spec.key}.${spec.dir}`
}

/** A header click: the same column flips, a new one starts in its natural direction. */
export function nextSort<K extends string>(
	current: SortSpec<K>,
	key: K,
	columns: SortColumns<K>,
): SortSpec<K> {
	if (current.key !== key) return { key, dir: columns.natural[key] }
	return { key, dir: current.dir === "asc" ? "desc" : "asc" }
}

/** Sorts a copy by `value`, ties broken by `name` A→Z. */
export function sortRows<T, K extends string>(
	rows: ReadonlyArray<T>,
	spec: SortSpec<K>,
	value: (row: T, key: K) => number | string,
	name: (row: T) => string,
): ReadonlyArray<T> {
	const sign = spec.dir === "asc" ? 1 : -1
	return [...rows].sort((a, b) => {
		const va = value(a, spec.key)
		const vb = value(b, spec.key)
		const primary =
			typeof va === "string" || typeof vb === "string" ? String(va).localeCompare(String(vb)) : va - vb
		return primary !== 0 ? primary * sign : name(a).localeCompare(name(b))
	})
}

/** Every word of the search must appear in the text, case-insensitively. */
export function matchesSearch(text: string, search: string): boolean {
	const words = search.toLowerCase().split(/\s+/).filter(Boolean)
	if (words.length === 0) return true
	const haystack = text.toLowerCase()
	return words.every((word) => haystack.includes(word))
}

// ---------------------------------------------------------------------------
// API tab
// ---------------------------------------------------------------------------

export interface StatusMix {
	readonly s2xx: number
	readonly s3xx: number
	readonly s4xx: number
	readonly s5xx: number
	readonly other: number
	readonly total: number
}

export interface ApiEndpoint {
	readonly spanName: string
	readonly method: string
	readonly route: string
	readonly requests: number
	readonly errorCount: number
	readonly errorRate: number
	readonly avgMs: number
	readonly p50Ms: number
	readonly p95Ms: number
	readonly bodyCount: number
	readonly bodyBytes: number
	/** 2xx/3xx/4xx/5xx from the hour-grain detail table; `null` when it holds no status for the endpoint. */
	readonly mix: StatusMix | null
	/** 4xx and 5xx shares from the exact-window rollups; `null` when no response carried a status. */
	readonly errorShares: ErrorShares | null
}

/** The 4xx and 5xx shares of the responses that carried a status. */
export interface ErrorShares {
	readonly s4xx: number
	readonly s5xx: number
}

/** From the exact-window counters every endpoint row and the totals carry. */
export function errorShares(counts: {
	readonly httpStatusCount: number
	readonly http4xxCount: number
	readonly http5xxCount: number
}): ErrorShares | null {
	if (counts.httpStatusCount <= 0) return null
	return {
		s4xx: counts.http4xxCount / counts.httpStatusCount,
		s5xx: counts.http5xxCount / counts.httpStatusCount,
	}
}

export interface ApiEndpoints {
	/** Endpoints a Server span answered with a status. */
	readonly served: ReadonlyArray<ApiEndpoint>
	/**
	 * Names shaped like endpoints that no Server span answered: outbound calls
	 * named after the HTTP method (`POST host`), which the rollups cannot tell
	 * apart from served routes (they keep no span kind).
	 */
	readonly unserved: ReadonlyArray<ApiEndpoint>
}

/** `GET /api/x` → `GET` and `/api/x`. */
export function splitEndpoint(spanName: string): { readonly method: string; readonly route: string } {
	const space = spanName.indexOf(" ")
	return space < 0
		? { method: "", route: spanName }
		: { method: spanName.slice(0, space), route: spanName.slice(space + 1) }
}

export function toApiEndpoints(
	rows: ReadonlyArray<ServiceEndpointRow>,
	classes: ReadonlyArray<ServiceEndpointStatusClassRow>,
): ApiEndpoints {
	const byName = new Map(classes.map((row) => [row.spanName, row]))
	const served: Array<ApiEndpoint> = []
	const unserved: Array<ApiEndpoint> = []
	for (const row of rows) {
		const cls = byName.get(row.spanName)
		const endpoint: ApiEndpoint = {
			spanName: row.spanName,
			...splitEndpoint(row.spanName),
			requests: row.estimatedSpanCount || row.spanCount,
			errorCount: row.estimatedErrorCount || row.errorCount,
			errorRate: row.errorRate,
			avgMs: row.avgDurationMs,
			p50Ms: row.p50DurationMs,
			p95Ms: row.p95DurationMs,
			bodyCount: row.requestBodyCount,
			bodyBytes: row.requestBodyBytes,
			mix: cls && cls.total > 0 ? cls : null,
			errorShares: errorShares(row),
		}
		// The same test as the totals' HAVING, so the table and the KPI strip agree.
		if (row.httpStatusCount > 0) served.push(endpoint)
		else unserved.push(endpoint)
	}
	return { served, unserved }
}

/** Shares of a mix, `null` without one. */
export function mixShares(mix: StatusMix | null) {
	if (mix === null || mix.total <= 0) return null
	return {
		s2xx: mix.s2xx / mix.total,
		s3xx: mix.s3xx / mix.total,
		s4xx: mix.s4xx / mix.total,
		s5xx: mix.s5xx / mix.total,
		other: mix.other / mix.total,
	}
}

/** All endpoints' mixes added up. */
export function totalMix(endpoints: ReadonlyArray<ApiEndpoint>): StatusMix | null {
	let total = 0
	const sum = { s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0, other: 0 }
	for (const { mix } of endpoints) {
		if (!mix) continue
		total += mix.total
		sum.s2xx += mix.s2xx
		sum.s3xx += mix.s3xx
		sum.s4xx += mix.s4xx
		sum.s5xx += mix.s5xx
		sum.other += mix.other
	}
	return total > 0 ? { ...sum, total } : null
}

export type ApiSortKey = "endpoint" | "requests" | "errorRate" | "s4xx" | "s5xx" | "p50" | "p95"

export const API_SORT: SortColumns<ApiSortKey> = {
	natural: {
		endpoint: "asc",
		requests: "desc",
		errorRate: "desc",
		s4xx: "desc",
		s5xx: "desc",
		p50: "desc",
		p95: "desc",
	},
	fallback: "requests",
}

export function apiSortValue(endpoint: ApiEndpoint, key: ApiSortKey): number | string {
	switch (key) {
		case "endpoint":
			return `${endpoint.route} ${endpoint.method}`
		case "requests":
			return endpoint.requests
		case "errorRate":
			return endpoint.errorRate
		case "s4xx":
			return endpoint.errorShares?.s4xx ?? -1
		case "s5xx":
			return endpoint.errorShares?.s5xx ?? -1
		case "p50":
			return endpoint.p50Ms
		case "p95":
			return endpoint.p95Ms
	}
}

/** Searched and sorted, as the table shows them. */
export function visibleEndpoints(
	endpoints: ReadonlyArray<ApiEndpoint>,
	search: string,
	spec: SortSpec<ApiSortKey>,
): ReadonlyArray<ApiEndpoint> {
	const found = endpoints.filter((e) => matchesSearch(e.spanName, search))
	return sortRows(found, spec, apiSortValue, (e) => e.spanName)
}

/** Status codes as the detail lists them: class first, then code. */
export function statusTone(code: string): "ok" | "redirect" | "client" | "server" | "other" {
	const n = Number(code)
	if (n >= 200 && n < 300) return "ok"
	if (n >= 300 && n < 400) return "redirect"
	if (n >= 400 && n < 500) return "client"
	if (n >= 500 && n < 600) return "server"
	return "other"
}

// ---------------------------------------------------------------------------
// Dependencies tab
// ---------------------------------------------------------------------------

export type DbSortKey = "query" | "calls" | "errors" | "avg" | "p95"

export const DB_SORT: SortColumns<DbSortKey> = {
	natural: { query: "asc", calls: "desc", errors: "desc", avg: "desc", p95: "desc" },
	fallback: "calls",
}

export function dbSortValue(row: ServiceDbQueryRow, key: DbSortKey): number | string {
	switch (key) {
		case "query":
			return row.queryLabel
		case "calls":
			return row.estimatedCallCount
		case "errors":
			return row.estimatedErrorCount
		case "avg":
			return row.avgDurationMs
		case "p95":
			return row.p95DurationMs
	}
}

/** A shape's identity in the URL: the rollup's key with the database it was sent to. */
export function dbQueryId(row: Pick<ServiceDbQueryRow, "dbSystem" | "dbNamespace" | "queryKey">): string {
	return `${row.dbSystem}|${row.dbNamespace}|${row.queryKey}`
}

export function databaseLabel(row: Pick<ServiceDbQueryRow, "dbSystem" | "dbNamespace">): string {
	return row.dbNamespace ? `${row.dbSystem} · ${row.dbNamespace}` : row.dbSystem
}

export type HostSortKey = "host" | "calls" | "errors" | "errorRate" | "p50" | "p95"

export const HOST_SORT: SortColumns<HostSortKey> = {
	natural: { host: "asc", calls: "desc", errors: "desc", errorRate: "desc", p50: "desc", p95: "desc" },
	fallback: "calls",
}

export function hostSortValue(row: ServiceExternalEdgeRow, key: HostSortKey): number | string {
	switch (key) {
		case "host":
			return row.targetName
		case "calls":
			return row.estimatedCallCount
		case "errors":
			return row.errorCount
		case "errorRate":
			return row.errorRate
		case "p50":
			return row.p50DurationMs
		case "p95":
			return row.p95DurationMs
	}
}

/** Every param the tabs own, `tab` included: none of them means anything off the service page. */
export const SERVICE_TAB_ALL_PARAMS: ReadonlyArray<string> = [
	"tab",
	...SERVICE_TAB_PARAMS.api,
	...SERVICE_TAB_PARAMS.deps,
]
