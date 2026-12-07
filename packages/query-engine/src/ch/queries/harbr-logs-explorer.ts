// Logs explorer: include / exclude facets and the where-clause filter.
//
// Harbr's fork. The behaviour is upstream MapleTechLabs/maple v0.6.3's logs
// explorer (`packages/views/src/logs/explorer/query.ts` and
// `advanced-filter-sync.ts`), rebuilt for the fork's React Local dashboard.
//
// No SQL is written here. Every filter compiles onto the options the upstream
// logs builders already take (`logsListQuery`, `logsTimeseriesQuery`,
// `logsBreakdownQuery` in `./logs`): `serviceNames` / `excludedServiceNames`,
// `severities` / `excludedSeverities`, `environments` / `excludedEnvironments`
// and `AttributeFilter`s on `LogAttributes` / `ResourceAttributes`. Values
// reach SQL only as effect-orm literals (`CH.lit`, quoted and escaped), a
// numeric comparison only as a finite number this module has checked, and an
// attribute key only after the where-clause grammar has limited it to
// `[A-Za-z0-9_.-]`. A clause this module cannot map is refused whole, with a
// message, rather than applied in part.
//
// `harbrLogsExplorerSampleQueries()` compiles every statement the Logs page
// sends with these filters set, with its row schema, so the Maple upgrade test
// runs the exact shapes the page produces against a new Maple version.

import { Schema } from "effect"
import { compileUnsafe } from "@maple-dev/effect-orm/clickhouse"
import type { AttributeFilter, AttributeFilterLeaf } from "@maple/domain/query-engine"
import { parseWhereClause, normalizeKey, type ParsedClause } from "@maple/domain/where-clause"
import { CHNumber } from "../schema"
import { logsBreakdownQuery, logsListQuery, logsTimeseriesQuery, type LogsListOpts } from "./logs"
import { severitySpellings } from "./query-helpers"

// ---------------------------------------------------------------------------
// The where clause
// ---------------------------------------------------------------------------

/** The longest clause accepted, and the most `AND`-ed parts: a filter, not a program. */
export const MAX_WHERE_CLAUSE_LENGTH = 2000
export const MAX_WHERE_CLAUSE_PARTS = 24

/** What a where clause narrows the logs to, in the builders' own terms. */
export interface LogsWhereClause {
	/** Any of these services; `undefined` is no constraint. Several `=` clauses intersect. */
	readonly services?: ReadonlyArray<string> | undefined
	readonly excludedServices: ReadonlyArray<string>
	/** Severity *levels* (`error`), matched in every spelling. */
	readonly severities?: ReadonlyArray<string> | undefined
	readonly excludedSeverities: ReadonlyArray<string>
	readonly environments?: ReadonlyArray<string> | undefined
	readonly excludedEnvironments: ReadonlyArray<string>
	readonly attributeFilters: ReadonlyArray<AttributeFilter>
	readonly resourceAttributeFilters: ReadonlyArray<AttributeFilter>
}

export type LogsWhereClauseResult =
	| { readonly ok: true; readonly clause: LogsWhereClause }
	| { readonly ok: false; readonly error: string }

export const EMPTY_WHERE_CLAUSE: LogsWhereClause = {
	excludedServices: [],
	excludedSeverities: [],
	excludedEnvironments: [],
	attributeFilters: [],
	resourceAttributeFilters: [],
}

type NamedField = "service" | "severity" | "environment"

/** The log's own columns a clause can name, after `normalizeKey`. */
const NAMED_FIELDS: ReadonlyMap<string, NamedField> = new Map([
	["service.name", "service"],
	["severity", "severity"],
	["level", "severity"],
	["severity_text", "severity"],
	["severitytext", "severity"],
	["deployment.environment", "environment"],
])

/** Keys a clause cannot filter on here, and what to do instead. */
const REFUSED_KEYS: ReadonlyMap<string, string> = new Map([
	["body", "Search the message with the search box; the where clause filters attributes."],
	["message", "Search the message with the search box; the where clause filters attributes."],
	["msg", "Search the message with the search box; the where clause filters attributes."],
	["trace_id", "Open the trace instead: a trace id is not a log attribute."],
	["traceid", "Open the trace instead: a trace id is not a log attribute."],
	["span_id", "Open the span instead: a span id is not a log attribute."],
	["spanid", "Open the span instead: a span id is not a log attribute."],
])

/**
 * Prefixes of OpenTelemetry resource attributes. A bare key starting with one
 * reads `ResourceAttributes`; every other bare key reads `LogAttributes`.
 * `resource.` and `attr.` / `attributes.` force the map explicitly.
 *
 * Checked against production (every log key over 30 days, 2026-12-07): the
 * resource map holds `service.*`, `process.*`, `deployment.*`, `telemetry.*`,
 * `host.*`, `vcs.*` and `maple.sdk.type`; the log map holds everything else,
 * `browser.web_vital.*` (the browser SDK's log events) and `log.*`
 * (`log.source`, `log.method`) included. So `browser.` routes to the resource
 * map only for the OTel browser *resource* keys, and `log.` is a key, not a
 * map prefix.
 */
const RESOURCE_PREFIXES = [
	"service.",
	"deployment.",
	"host.",
	"os.",
	"process.",
	"container.",
	"k8s.",
	"cloud.",
	"telemetry.",
	"vcs.",
	"faas.",
	"device.",
	"maple.sdk.",
]

/** The OTel browser resource attributes; every other `browser.*` key is a log attribute. */
const RESOURCE_KEYS = new Set(["browser.brands", "browser.language", "browser.mobile", "browser.platform"])

type AttributeMap = "log" | "resource"

/** Which map a clause key reads, and the attribute key itself (case kept). */
function attributeTarget(rawKey: string): { map: AttributeMap; key: string } | { error: string } {
	const target = routeAttributeKey(rawKey)
	if (target.key === "" || target.key.startsWith(".") || target.key.endsWith("."))
		return { error: `“${rawKey}” does not name an attribute.` }
	return target
}

/** The map a key reads and the key with any map prefix removed. */
function routeAttributeKey(rawKey: string): { map: AttributeMap; key: string } {
	const lower = rawKey.toLowerCase()
	for (const [prefix, map] of EXPLICIT_PREFIXES) {
		if (lower.startsWith(prefix)) return { map, key: rawKey.slice(prefix.length) }
	}
	const isResource =
		RESOURCE_KEYS.has(lower) || RESOURCE_PREFIXES.some((prefix) => lower.startsWith(prefix))
	return { map: isResource ? "resource" : "log", key: rawKey }
}

/** Prefixes that pick the map explicitly, and are not part of the key. */
const EXPLICIT_PREFIXES = [
	["resource.", "resource"],
	["attr.", "log"],
	["attributes.", "log"],
] as const

const NUMERIC_MODES = { ">": "gt", ">=": "gte", "<": "lt", "<=": "lte" } as const

function finiteNumber(value: string): number | null {
	if (!/^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(value.trim())) return null
	const n = Number(value)
	return Number.isFinite(n) ? n : null
}

/** One `key op value` as an attribute filter on a map, or why it cannot be one. */
function attributeLeaf(
	clause: ParsedClause,
): { map: AttributeMap; filter: AttributeFilter } | { error: string } {
	const target = attributeTarget(clause.rawKey ?? clause.key)
	if ("error" in target) return target
	const { key } = target
	const op = clause.operator
	const filter = ((): AttributeFilter | { error: string } => {
		switch (op) {
			case "=":
				return { key, value: clause.value, mode: "equals" }
			case "!=":
				return { key, value: clause.value, mode: "equals", negated: true }
			case "contains":
			case "!contains":
				if (clause.value === "") return { error: `“${key} ${op}” needs a value.` }
				return op === "contains"
					? { key, value: clause.value, mode: "contains" }
					: { key, value: clause.value, mode: "contains", negated: true }
			case "exists":
				return { key, mode: "exists" }
			case "!exists":
				return { key, mode: "exists", negated: true }
			case ">":
			case ">=":
			case "<":
			case "<=": {
				const n = finiteNumber(clause.value)
				if (n === null)
					return {
						error: `“${key} ${op} ${clause.value}” compares with a number; “${clause.value}” is not one.`,
					}
				return { key, value: String(n), mode: NUMERIC_MODES[op] }
			}
		}
	})()
	if ("error" in filter) return filter
	return { map: target.map, filter }
}

const intersect = (
	current: ReadonlyArray<string> | undefined,
	next: ReadonlyArray<string>,
): ReadonlyArray<string> => (current === undefined ? next : current.filter((value) => next.includes(value)))

/**
 * Compiles a where clause, upstream's grammar: `key op value` parts joined by
 * `AND`, one level of `(a OR b)` groups, operators `= != > >= < <= contains
 * !contains exists !exists`, values bare or in `"…"` / `'…'`. Named fields:
 * `service`, `severity` (or `level`) and `env` (`environment`), with `=` and
 * `!=`. Any other key is an attribute: `resource.` / `attr.` prefixes pick the
 * map, and a bare key reads the resource map when it is a resource-attribute
 * name (`service.namespace`, `host.name`, `k8s.pod.name`, ...), else the log's.
 *
 * Refuses the whole clause, with a message, when any part does not parse or
 * cannot be applied: a filter that silently drops half of what was typed
 * shows a list that looks filtered and is not.
 */
/**
 * The text from an opening quote that is never closed, else `null`. The
 * grammar reads a bare `"foo` after `contains` as a value starting with a
 * quote; a typo like that should be refused, not matched literally.
 */
function unclosedQuote(input: string): string | null {
	let quote: string | null = null
	let start = 0
	for (let i = 0; i < input.length; i++) {
		const char = input[i]
		if (quote !== null) {
			if (char === quote) quote = null
		} else if (char === '"' || char === "'") {
			quote = char
			start = i
		}
	}
	return quote === null ? null : input.slice(start, start + 40)
}

/** The input with quoted values blanked, so punctuation inside a value is not read as syntax. */
const stripQuoted = (input: string) => input.replace(/"[^"]*"|'[^']*'/g, '""')

export function compileLogsWhereClause(text: string | undefined): LogsWhereClauseResult {
	const input = (text ?? "").trim()
	if (input === "") return { ok: true, clause: EMPTY_WHERE_CLAUSE }
	if (input.length > MAX_WHERE_CLAUSE_LENGTH)
		return { ok: false, error: `The clause is longer than ${MAX_WHERE_CLAUSE_LENGTH} characters.` }
	if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input))
		return { ok: false, error: "The clause contains a control character." }

	const unclosed = unclosedQuote(input)
	if (unclosed !== null) return { ok: false, error: `Unclosed quote in “${unclosed}”.` }
	if (/\(\s*\)/.test(stripQuoted(input)))
		return { ok: false, error: "An empty group “()” has no condition in it." }

	const parsed = parseWhereClause(input, { orGroups: true })
	const warning = parsed.warnings[0]
	if (warning) {
		const unclosed = warning.message.startsWith("Unclosed quote")
		return {
			ok: false,
			error: unclosed
				? `Unclosed quote in “${warning.clause}”.`
				: `Can't read “${warning.clause}”. Write key op value, e.g. http.status_code >= 500 and service = reef-api.`,
		}
	}
	const leafCount = parsed.clauses.length + parsed.groups.reduce((n, group) => n + group.length, 0)
	if (leafCount > MAX_WHERE_CLAUSE_PARTS)
		return { ok: false, error: `At most ${MAX_WHERE_CLAUSE_PARTS} conditions.` }

	let services: ReadonlyArray<string> | undefined
	let severities: ReadonlyArray<string> | undefined
	let environments: ReadonlyArray<string> | undefined
	const excludedServices: string[] = []
	const excludedSeverities: string[] = []
	const excludedEnvironments: string[] = []
	const attributeFilters: AttributeFilter[] = []
	const resourceAttributeFilters: AttributeFilter[] = []

	const namedOf = (clause: ParsedClause) => NAMED_FIELDS.get(normalizeKey(clause.key))
	const refusal = (clause: ParsedClause) => REFUSED_KEYS.get(clause.key)

	const includeNamed = (field: NamedField, values: ReadonlyArray<string>) => {
		const normalized = field === "severity" ? values.map((v) => v.toUpperCase()) : values
		if (field === "service") services = intersect(services, normalized)
		else if (field === "severity") severities = intersect(severities, normalized)
		else environments = intersect(environments, normalized)
	}
	const excludeNamed = (field: NamedField, value: string) => {
		if (field === "service") excludedServices.push(value)
		else if (field === "severity") excludedSeverities.push(value.toUpperCase())
		else excludedEnvironments.push(value)
	}
	const namedError = (clause: ParsedClause, field: NamedField): string | undefined => {
		if (clause.operator !== "=" && clause.operator !== "!=")
			return `“${clause.key}” takes = or != (got ${clause.operator}).`
		if (clause.value === "") return `“${clause.key} ${clause.operator}” needs a value.`
		void field
		return undefined
	}

	for (const clause of parsed.clauses) {
		const refused = refusal(clause)
		if (refused) return { ok: false, error: `“${clause.key}”: ${refused}` }
		const field = namedOf(clause)
		if (field) {
			const error = namedError(clause, field)
			if (error) return { ok: false, error }
			if (clause.operator === "=") includeNamed(field, [clause.value])
			else excludeNamed(field, clause.value)
			continue
		}
		const leaf = attributeLeaf(clause)
		if ("error" in leaf) return { ok: false, error: leaf.error }
		;(leaf.map === "resource" ? resourceAttributeFilters : attributeFilters).push(leaf.filter)
	}

	for (const group of parsed.groups) {
		const text = group.map((m) => `${m.rawKey ?? m.key} ${m.operator} ${m.value}`.trim()).join(" OR ")
		const refused = group.map(refusal).find((r) => r !== undefined)
		if (refused) return { ok: false, error: refused }
		const fields = group.map(namedOf)
		if (fields.some((f) => f !== undefined)) {
			// `(service = a OR service = b)`: one named field, `=` only — an include list.
			const field = fields[0]
			const sameField = field !== undefined && fields.every((f) => f === field)
			if (!sameField || group.some((m) => m.operator !== "=" || m.value === ""))
				return {
					ok: false,
					error: `In (${text}): an OR group of service, severity or env must repeat one field with =.`,
				}
			includeNamed(
				field,
				group.map((m) => m.value),
			)
			continue
		}
		const leaves = group.map(attributeLeaf)
		const failed = leaves.find((leaf) => "error" in leaf)
		if (failed && "error" in failed) return { ok: false, error: failed.error }
		const ok = leaves as ReadonlyArray<{ map: AttributeMap; filter: AttributeFilter }>
		const [head, ...tail] = ok
		if (head === undefined) return { ok: false, error: "An empty group “()” has no condition in it." }
		const map = head.map
		if (!tail.every((leaf) => leaf.map === map))
			return {
				ok: false,
				error: `In (${text}): an OR group reads one attribute map; don't mix resource and log attributes.`,
			}
		;(map === "resource" ? resourceAttributeFilters : attributeFilters).push({
			...head.filter,
			or: tail.map((leaf) => leaf.filter),
		})
	}

	return {
		ok: true,
		clause: {
			services,
			excludedServices,
			severities,
			excludedSeverities,
			environments,
			excludedEnvironments,
			attributeFilters,
			resourceAttributeFilters,
		},
	}
}

// ---------------------------------------------------------------------------
// Facets + clause -> builder options
// ---------------------------------------------------------------------------

/** The Logs page's filters, as the page holds them. */
export interface LogsExplorerInput {
	/** The header project's services; `undefined` is every project. */
	readonly project?: ReadonlyArray<string> | undefined
	readonly services?: ReadonlyArray<string> | undefined
	readonly excludedServices?: ReadonlyArray<string> | undefined
	/** Exact `SeverityText` values from the facet (matched in every spelling). */
	readonly severities?: ReadonlyArray<string> | undefined
	readonly excludedSeverities?: ReadonlyArray<string> | undefined
	readonly environments?: ReadonlyArray<string> | undefined
	readonly excludedEnvironments?: ReadonlyArray<string> | undefined
	readonly search?: string | undefined
	/** Exact-match attribute chips (`attrs`), already in builder form. */
	readonly attributeFilters?: ReadonlyArray<AttributeFilter> | undefined
	readonly resourceAttributeFilters?: ReadonlyArray<AttributeFilter> | undefined
	/** A compiled where clause; an invalid one is the caller's to keep out. */
	readonly clause?: LogsWhereClause | undefined
}

/** The subset of the logs builders' options the explorer sets. */
export type LogsExplorerOptions = Pick<
	LogsListOpts,
	| "serviceNames"
	| "excludedServiceNames"
	| "severities"
	| "excludedSeverities"
	| "environments"
	| "excludedEnvironments"
	| "search"
	| "attributeFilters"
	| "resourceAttributeFilters"
>

export interface LogsExplorerQuery {
	/**
	 * True when the includes cannot overlap (a project and a service outside
	 * it, two different `service =`): answer empty without SQL. The builders
	 * read an empty include list as no filter at all.
	 */
	readonly matchesNothing: boolean
	readonly options: LogsExplorerOptions
}

const allSpellings = (levels: ReadonlyArray<string>) => [...new Set(levels.flatMap(severitySpellings))]
const spellings = (levels: ReadonlyArray<string> | undefined) =>
	levels === undefined ? undefined : allSpellings(levels)

const nonEmpty = <A>(values: ReadonlyArray<A> | undefined): ReadonlyArray<A> | undefined =>
	values && values.length > 0 ? values : undefined

const dedupe = (values: ReadonlyArray<string>) => [...new Set(values.filter((v) => v !== ""))]

/** Every include constraint, intersected; `undefined` when there is none. */
function includes(
	...lists: ReadonlyArray<ReadonlyArray<string> | undefined>
): ReadonlyArray<string> | undefined {
	return lists.reduce<ReadonlyArray<string> | undefined>(
		(acc, list) => (list === undefined ? acc : intersect(acc, dedupe(list))),
		undefined,
	)
}

/** NUL out of a value: effect-orm 0.5.0's string literal does not escape it. */
const noNul = (value: string) => value.replace(/\u0000/g, "")
const listNoNul = (values: ReadonlyArray<string> | undefined) =>
	values?.map(noNul).filter((value) => value !== "")
const leafNoNul = (leaf: AttributeFilterLeaf): AttributeFilterLeaf => ({
	...leaf,
	key: noNul(leaf.key),
	value: leaf.value === undefined ? undefined : noNul(leaf.value),
	values: leaf.values?.map(noNul),
})

const filterNoNul = (filter: AttributeFilter): AttributeFilter => ({
	...filter,
	...leafNoNul(filter),
	or: filter.or?.map(leafNoNul),
})

const filtersNoNul = (filters: ReadonlyArray<AttributeFilter> | undefined) => filters?.map(filterNoNul)

/**
 * Every string the page hands over with its NUL bytes removed. Facet values,
 * `q` and `attrs` come straight from the URL, where `%00` decodes to one; the
 * clause is refused at compile time if it holds a control character.
 */
function withoutNul(input: LogsExplorerInput): LogsExplorerInput {
	return {
		...input,
		project: input.project,
		services: listNoNul(input.services),
		excludedServices: listNoNul(input.excludedServices),
		severities: listNoNul(input.severities),
		excludedSeverities: listNoNul(input.excludedSeverities),
		environments: listNoNul(input.environments),
		excludedEnvironments: listNoNul(input.excludedEnvironments),
		search: input.search === undefined ? undefined : noNul(input.search),
		attributeFilters: filtersNoNul(input.attributeFilters),
		resourceAttributeFilters: filtersNoNul(input.resourceAttributeFilters),
	}
}

/**
 * The builders' options for the page's filters. Includes from the project,
 * the facets and the clause intersect (each is an AND of the others); excludes
 * add up. A severity is widened to every spelling of its level on both sides,
 * as upstream's scalar `severity` is.
 */
export function logsExplorerQuery(raw: LogsExplorerInput): LogsExplorerQuery {
	const input = withoutNul(raw)
	const clause = input.clause ?? EMPTY_WHERE_CLAUSE
	const services = includes(input.project, nonEmpty(input.services), clause.services)
	const severities = includes(spellings(nonEmpty(input.severities)), spellings(clause.severities))
	const environments = includes(nonEmpty(input.environments), clause.environments)
	const matchesNothing = services?.length === 0 || severities?.length === 0 || environments?.length === 0
	const excludedServices = dedupe([...(input.excludedServices ?? []), ...clause.excludedServices])
	const excludedSeverities = allSpellings(
		dedupe([...(input.excludedSeverities ?? []), ...clause.excludedSeverities]),
	)
	const excludedEnvironments = dedupe([
		...(input.excludedEnvironments ?? []),
		...clause.excludedEnvironments,
	])
	const attributeFilters = [...(input.attributeFilters ?? []), ...clause.attributeFilters]
	const resourceAttributeFilters = [
		...(input.resourceAttributeFilters ?? []),
		...clause.resourceAttributeFilters,
	]
	return {
		matchesNothing,
		options: {
			serviceNames: services,
			excludedServiceNames: nonEmpty(excludedServices),
			severities,
			excludedSeverities: nonEmpty(excludedSeverities),
			environments,
			excludedEnvironments: nonEmpty(excludedEnvironments),
			search: input.search || undefined,
			attributeFilters: nonEmpty(attributeFilters),
			resourceAttributeFilters: nonEmpty(resourceAttributeFilters),
		},
	}
}

// ---------------------------------------------------------------------------
// Sample queries, for the Maple upgrade test
// ---------------------------------------------------------------------------

const LogsListRow = Schema.Struct({
	timestamp: Schema.String,
	exactTimestamp: Schema.String,
	severityText: Schema.String,
	severityNumber: CHNumber,
	serviceName: Schema.String,
	body: Schema.String,
	traceId: Schema.String,
	spanId: Schema.String,
	recordIdentity: Schema.String,
	logAttributes: Schema.String,
	resourceAttributes: Schema.String,
})
const LogsHistogramRow = Schema.Struct({
	bucket: Schema.String,
	groupName: Schema.String,
	count: CHNumber,
})
const LogsFacetRow = Schema.Struct({ name: Schema.String, count: CHNumber })

export interface LogsExplorerSampleQuery {
	readonly name: string
	readonly sql: string
	readonly rowSchema: Schema.Codec<unknown, any>
}

export interface LogsExplorerSample {
	readonly startTime?: string
	readonly endTime?: string
	/** A where clause the sample statements carry; it must compile. */
	readonly whereClause?: string
	/** The trace the trace-timeline statement reads. */
	readonly traceId?: string
}

/**
 * Every statement the Logs page sends with the explorer's filters set: the
 * list (first page and a keyset page), the volume histogram on both its raw
 * and hourly routes, the three facets (all raw scans, as the hooks send them)
 * and the log sheet's trace timeline. Compiled with the exclusions, a
 * where clause and an attribute `OR` group, so a Maple upgrade that breaks any
 * of those shapes fails the test instead of the page.
 */
export function harbrLogsExplorerSampleQueries(
	sample: LogsExplorerSample = {},
): ReadonlyArray<LogsExplorerSampleQuery> {
	const startTime = sample.startTime ?? "2026-11-30 17:00:00"
	const endTime = sample.endTime ?? "2026-12-07 17:00:00"
	const compiled = compileLogsWhereClause(
		sample.whereClause ??
			"(http.status_code >= 500 OR call.id exists) AND resource.service.name exists AND env != local",
	)
	if (!compiled.ok) throw new Error(`Sample where clause does not compile: ${compiled.error}`)
	const { options } = logsExplorerQuery({
		excludedServices: ["git-smoke-api"],
		excludedSeverities: ["DEBUG"],
		resourceAttributeFilters: [],
		attributeFilters: [{ key: "http.route", value: "/health", mode: "equals", negated: true }],
		clause: compiled.clause,
	})
	const params = { orgId: "local", startTime, endTime }
	const facets = (groupBy: "service" | "severity" | "environment") =>
		logsBreakdownQuery({ groupBy, limit: null, source: "raw", ...options })
	const entries: ReadonlyArray<[string, { sql: string }, Schema.Codec<unknown, any>]> = [
		["logs.list", compileUnsafe(logsListQuery({ limit: 50, ...options }), params), LogsListRow],
		[
			"logs.list.page",
			compileUnsafe(
				logsListQuery({
					limit: 50,
					cursorIdentity: {
						timestamp: "2026-12-07 12:00:00.000000000",
						serviceName: "reef-api",
						traceId: "",
						spanId: "",
						recordIdentity: "",
					},
					...options,
				}),
				params,
			),
			LogsListRow,
		],
		[
			"logs.histogram.raw",
			compileUnsafe(logsTimeseriesQuery({ groupBy: ["severity"], bucketSeconds: 300, ...options }), {
				...params,
				bucketSeconds: 300,
			}),
			LogsHistogramRow,
		],
		[
			"logs.histogram.hourly",
			compileUnsafe(
				logsTimeseriesQuery({
					groupBy: ["severity"],
					bucketSeconds: 3600,
					serviceNames: options.serviceNames,
					excludedServiceNames: options.excludedServiceNames,
					excludedSeverities: options.excludedSeverities,
					excludedEnvironments: options.excludedEnvironments,
				}),
				{ ...params, bucketSeconds: 3600 },
			),
			LogsHistogramRow,
		],
		[
			// The log sheet's trace timeline: one trace's logs, oldest first, within an hour of the log.
			"logs.trace-timeline",
			compileUnsafe(
				logsListQuery({
					traceId: sample.traceId ?? "0af7651916cd43dd8448eb211c80319c",
					limit: 200,
					order: "asc",
				}),
				params,
			),
			LogsListRow,
		],
		["logs.facet.service", compileUnsafe(facets("service"), params), LogsFacetRow],
		["logs.facet.severity", compileUnsafe(facets("severity"), params), LogsFacetRow],
		["logs.facet.environment", compileUnsafe(facets("environment"), params), LogsFacetRow],
	]
	return entries.map(([name, { sql }, rowSchema]) => ({ name, sql, rowSchema }))
}
