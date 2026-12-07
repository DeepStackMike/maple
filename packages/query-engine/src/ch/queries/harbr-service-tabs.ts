// Service detail page: the API and Dependencies tabs.
//
// Harbr's fork. Hand-adapted from upstream MapleTechLabs/maple v0.6.4 (each
// query names its source below), against the tables Maple Local v0.6.3 defines
// (`packages/local-server/src/schema/local-schema.sql` at v0.6.3, schema 69):
//
//   service_operations_minutely / _hourly   per-endpoint totals (API tab)
//   service_endpoint_details_hourly         status, error.type, latency and body
//                                           distributions, user agents, slowest
//   service_map_db_query_shapes_hourly      database query shapes
//   service_external_edges_hourly           outbound hosts, queues, RPC targets
//   service_address_resolutions_hourly      which outbound address is a known service
//   traces                                  sub-minute window edges; slow DB spans
//
// Plain SQL strings, not effect-orm builders: the fork's datasource catalogue
// (`@maple/domain/tinybird/datasources`) predates three of these tables, and
// growing it would mean editing upstream files on every Maple upgrade. Every
// input reaches the SQL through `lit()` (a ClickHouse string literal) or as a
// validated number, and every statement is one read-only SELECT with no table
// function (Maple's query guard refuses `format()`, `file()` and the like).
//
// `harbrServiceTabsSampleQueries()` returns every statement here for a sample
// scope, so an upgrade test can run each one against a new Maple version.

import { Schema } from "effect"
import {
	DB_NAMESPACE_ATTR_SQL,
	DB_QUERY_LABEL_SQL,
	DB_STATEMENT_SQL,
	DB_SYSTEM_ATTR_SQL,
	presentableStatementSql,
} from "@maple/domain/tinybird/db-query-shape-sql"
import { CHNumber, CHNumberOrZero } from "../schema"
import { formatWarehouseDateTime, parseWarehouseDateTime } from "../../datetime"

// ---------------------------------------------------------------------------
// Scope and literals
// ---------------------------------------------------------------------------

export interface ServiceTabsScope {
	readonly serviceName: string
	/** The header's environment; `undefined` is every environment. `unknown` matches untagged rows. */
	readonly environment?: string | undefined
	/** `'YYYY-MM-DD HH:MM:SS'`, UTC, as the SPA's `TimeBounds` carry them. */
	readonly startTime: string
	readonly endTime: string
	/** `ILIKE` patterns on the endpoint name, e.g. the fork's health-check routes. */
	readonly excludeNamePatterns?: ReadonlyArray<string> | undefined
}

/** One statement and the schema of the rows it returns. */
export interface ServiceTabsQuery<A> {
	readonly name: string
	readonly sql: string
	readonly rowSchema: Schema.Codec<A, any>
}

const ORG = "'local'"
const UNKNOWN_ENVIRONMENT = "unknown"

/** A ClickHouse single-quoted string literal (backslash, quote and NUL escaped). */
export function lit(value: string): string {
	return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\0/g, "\\0")}'`
}

const DATETIME_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/

/** A window bound as `toDateTime('…')`, floored to the second (the column rejects fractions). */
function dateTimeLit(value: string): string {
	const match = DATETIME_RE.exec(value)
	if (!match) throw new Error(`Not a ClickHouse DateTime: ${value}`)
	return `toDateTime(${lit(match[0].replace("T", " "))})`
}

const clampLimit = (value: number | undefined, fallback: number, max: number) => {
	const n = Math.round(value ?? fallback)
	return Number.isFinite(n) ? Math.min(max, Math.max(1, n)) : fallback
}

const and = (conditions: ReadonlyArray<string | undefined>) =>
	conditions.filter((c): c is string => c !== undefined && c !== "").join("\n  AND ")

/** The deployment environment of a raw span: the semconv rename coalesce. */
const RAW_ENV_SQL =
	"coalesce(nullIf(ResourceAttributes['deployment.environment.name'], ''), ResourceAttributes['deployment.environment'])"

/** The header's environment on a column; `''` reads as `unknown`, as everywhere in the fork. */
function envCondition(column: string, environment: string | undefined): string | undefined {
	if (environment === undefined) return undefined
	return `coalesce(nullIf(${column}, ''), ${lit(UNKNOWN_ENVIRONMENT)}) = ${lit(environment)}`
}

function exclusionCondition(name: string, patterns: ReadonlyArray<string> | undefined): string | undefined {
	if (!patterns || patterns.length === 0) return undefined
	return `NOT (${patterns.map((p) => `${name} ILIKE ${lit(p)}`).join(" OR ")})`
}

/**
 * HTTP endpoints only: the normalized `METHOD /route` names. Same pattern as
 * the fork's `HTTP_ENDPOINT_NAME_RE` (`service-operations.ts`) and upstream's
 * `httpEndpointCondition(name, true)`.
 */
const httpEndpointCondition = (name: string) => `match(${name}, '^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) ')`

/**
 * A raw span's endpoint name, byte for byte the expression
 * `service_operations_minutely_mv` and `service_endpoint_details_hourly_mv`
 * write as `SpanName` (local-schema.sql v0.6.3), so the raw edges of the splice
 * land on the same rows as the rollups.
 */
export const RAW_ENDPOINT_NAME_SQL =
	"if(((SpanName LIKE 'http.server %' OR SpanName IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS')) AND (SpanAttributes['http.route'] != '' OR SpanAttributes['url.path'] != '')), concat(if(SpanName LIKE 'http.server %', replaceOne(SpanName, 'http.server ', ''), SpanName), ' ', if(SpanAttributes['http.route'] != '', SpanAttributes['http.route'], SpanAttributes['url.path'])), SpanName)"

const RAW_STATUS_SQL =
	"if(SpanAttributes['http.status_code'] != '', SpanAttributes['http.status_code'], SpanAttributes['http.response.status_code'])"
const RAW_BODY_SQL =
	"toUInt64OrNull(if(SpanAttributes['http.request.body.size'] != '', SpanAttributes['http.request.body.size'], SpanAttributes['http.request_content_length']))"

/** The HTTP measures of `service_operations_minutely_mv`, over raw spans. */
const RAW_HTTP_MEASURES = {
	bHttpStatusCount: `countIf(SpanKind = 'Server' AND ${RAW_STATUS_SQL} != '')`,
	bHttp4xxCount: `countIf(SpanKind = 'Server' AND toUInt16OrZero(${RAW_STATUS_SQL}) BETWEEN 400 AND 499)`,
	bHttp5xxCount: `countIf(SpanKind = 'Server' AND toUInt16OrZero(${RAW_STATUS_SQL}) BETWEEN 500 AND 599)`,
	bRequestBodyBytes: `sumIf(ifNull(${RAW_BODY_SQL}, 0), SpanKind = 'Server' AND ${RAW_BODY_SQL} IS NOT NULL)`,
	bRequestBodyCount: `countIf(SpanKind = 'Server' AND ${RAW_BODY_SQL} IS NOT NULL)`,
}

// ---------------------------------------------------------------------------
// Window tiling, as `rollup-splice.ts` (the fork's copy of upstream's) does it
// ---------------------------------------------------------------------------

interface Grain {
	readonly firstFull: string
	readonly endFloor: string
}

function grain(scope: ServiceTabsScope, unit: "HOUR" | "MINUTE"): Grain {
	const floor = unit === "HOUR" ? "toStartOfHour" : "toStartOfMinute"
	const start = dateTimeLit(scope.startTime)
	const end = dateTimeLit(scope.endTime)
	return {
		firstFull: `if(${start} = ${floor}(${start}), ${floor}(${start}), ${floor}(${start}) + INTERVAL 1 ${unit})`,
		endFloor: `${floor}(${end})`,
	}
}

const interior = (column: string, g: Grain) => `${column} >= ${g.firstFull} AND ${column} < ${g.endFloor}`
const edge = (column: string, g: Grain) => `(${column} < ${g.firstFull} OR ${column} >= ${g.endFloor})`

/**
 * The window for the hour-grain-only tables (details, DB shapes, external
 * edges): every hour that overlaps it, so the partial hours at each end count
 * whole. Upstream's `service-endpoint-details.ts` reads its table the same way
 * (`Hour` between both ends floored); `Hour < end` also drops the hour that
 * starts exactly at an aligned end, which holds nothing of the window.
 */
function wholeHours(scope: ServiceTabsScope, column = "Hour"): string {
	return `${column} >= toStartOfHour(${dateTimeLit(scope.startTime)}) AND ${column} < ${dateTimeLit(scope.endTime)}`
}

// ---------------------------------------------------------------------------
// API tab: per-endpoint totals
//
// Adapted from upstream v0.6.4 `packages/query-engine/src/ch/queries/service-api.ts`
// (`endpointWindows`, `serviceEndpointsWithHttpQuery`, `serviceApiTotalsQuery`):
// raw spans for the partial minutes at each end, minutely rows for the partial
// hours, hourly rows for the interior. The rollups keep a two-level t-digest
// (p50, p95), so there is no p99 here.
// ---------------------------------------------------------------------------

function endpointWindowsSql(scope: ServiceTabsScope): string {
	const minute = grain(scope, "MINUTE")
	const hour = grain(scope, "HOUR")
	const service = `ServiceName = ${lit(scope.serviceName)}`
	const rollupNameFilter = [
		httpEndpointCondition("SpanName"),
		exclusionCondition("SpanName", scope.excludeNamePatterns),
	]
	const rollupMeasures = `sum(SpanCount) AS bSpanCount,
    sum(EstimatedSpanCount) AS bEstimatedSpanCount,
    sum(ErrorCount) AS bErrorCount,
    sum(EstimatedErrorCount) AS bEstimatedErrorCount,
    sum(DurationSum) AS bDurationSum,
    quantilesTDigestMergeState(0.5, 0.95)(DurationQuantiles) AS bQ,
    sum(HttpStatusCount) AS bHttpStatusCount,
    sum(Http4xxCount) AS bHttp4xxCount,
    sum(Http5xxCount) AS bHttp5xxCount,
    sum(RequestBodyBytes) AS bRequestBodyBytes,
    sum(RequestBodyCount) AS bRequestBodyCount`

	const raw = `SELECT ${RAW_ENDPOINT_NAME_SQL} AS bSpanName,
    count() AS bSpanCount,
    sum(SampleRate) AS bEstimatedSpanCount,
    countIf(StatusCode = 'Error') AS bErrorCount,
    sumIf(SampleRate, StatusCode = 'Error') AS bEstimatedErrorCount,
    sum(toFloat64(Duration)) AS bDurationSum,
    quantilesTDigestState(0.5, 0.95)(Duration) AS bQ,
${Object.entries(RAW_HTTP_MEASURES)
	.map(([alias, expr]) => `    ${expr} AS ${alias}`)
	.join(",\n")}
  FROM traces
  WHERE ${and([
		`OrgId = ${ORG}`,
		service,
		`Timestamp >= ${dateTimeLit(scope.startTime)}`,
		`Timestamp <= ${dateTimeLit(scope.endTime)}`,
		edge("Timestamp", minute),
		envCondition(RAW_ENV_SQL, scope.environment),
		httpEndpointCondition(RAW_ENDPOINT_NAME_SQL),
		exclusionCondition(RAW_ENDPOINT_NAME_SQL, scope.excludeNamePatterns),
  ])}
  GROUP BY bSpanName`

	const minutely = `SELECT SpanName AS bSpanName,
    ${rollupMeasures}
  FROM service_operations_minutely
  WHERE ${and([
		`OrgId = ${ORG}`,
		service,
		interior("Minute", minute),
		edge("Minute", hour),
		envCondition("DeploymentEnv", scope.environment),
		...rollupNameFilter,
  ])}
  GROUP BY bSpanName`

	const hourly = `SELECT SpanName AS bSpanName,
    ${rollupMeasures}
  FROM service_operations_hourly
  WHERE ${and([
		`OrgId = ${ORG}`,
		service,
		interior("Hour", hour),
		envCondition("DeploymentEnv", scope.environment),
		...rollupNameFilter,
  ])}
  GROUP BY bSpanName`

	return `(${raw}\n  UNION ALL\n  ${minutely}\n  UNION ALL\n  ${hourly})`
}

/** The outer measures over a branch set whose columns carry `prefix` (`bSpanCount`…). */
const endpointMeasuresSql = (p: string) => `sum(${p}SpanCount) AS spanCount,
  sum(${p}EstimatedSpanCount) AS estimatedSpanCount,
  sum(${p}ErrorCount) AS errorCount,
  sum(${p}EstimatedErrorCount) AS estimatedErrorCount,
  if(sum(${p}EstimatedSpanCount) > 0, sum(${p}EstimatedErrorCount) / sum(${p}EstimatedSpanCount), 0) AS errorRate,
  if(sum(${p}SpanCount) > 0, sum(${p}DurationSum) / sum(${p}SpanCount) / 1000000, 0) AS avgDurationMs,
  if(sum(${p}SpanCount) > 0, arrayElement(quantilesTDigestMerge(0.5, 0.95)(${p}Q), 1) / 1000000, 0) AS p50DurationMs,
  if(sum(${p}SpanCount) > 0, arrayElement(quantilesTDigestMerge(0.5, 0.95)(${p}Q), 2) / 1000000, 0) AS p95DurationMs,
  sum(${p}HttpStatusCount) AS httpStatusCount,
  sum(${p}Http4xxCount) AS http4xxCount,
  sum(${p}Http5xxCount) AS http5xxCount,
  sum(${p}RequestBodyBytes) AS requestBodyBytes,
  sum(${p}RequestBodyCount) AS requestBodyCount`

const MEASURE_COLUMNS = [
	"SpanCount",
	"EstimatedSpanCount",
	"ErrorCount",
	"EstimatedErrorCount",
	"DurationSum",
	"HttpStatusCount",
	"Http4xxCount",
	"Http5xxCount",
	"RequestBodyBytes",
	"RequestBodyCount",
] as const

const endpointMeasureFields = {
	spanCount: CHNumber,
	estimatedSpanCount: CHNumber,
	errorCount: CHNumber,
	estimatedErrorCount: CHNumber,
	errorRate: CHNumber,
	avgDurationMs: CHNumber,
	p50DurationMs: CHNumber,
	p95DurationMs: CHNumber,
	httpStatusCount: CHNumber,
	http4xxCount: CHNumber,
	http5xxCount: CHNumber,
	requestBodyBytes: CHNumber,
	requestBodyCount: CHNumber,
}

export const serviceEndpointRowSchema = Schema.Struct({ spanName: Schema.String, ...endpointMeasureFields })
export type ServiceEndpointRow = typeof serviceEndpointRowSchema.Type

/**
 * Every HTTP endpoint of the service in the window, busiest first. Names a
 * Server span answered come before the rest (outbound calls named after their
 * method, see `serviceApiTotalsQuery`), so those never use up the LIMIT.
 */
export function serviceEndpointsQuery(
	scope: ServiceTabsScope,
	opts: { readonly limit?: number } = {},
): ServiceTabsQuery<ServiceEndpointRow> {
	return {
		name: "serviceEndpoints",
		rowSchema: serviceEndpointRowSchema,
		sql: `SELECT bSpanName AS spanName,
  ${endpointMeasuresSql("b")}
FROM ${endpointWindowsSql(scope)} AS endpoint_windows
GROUP BY spanName
ORDER BY httpStatusCount > 0 DESC, estimatedSpanCount DESC, spanName ASC
LIMIT ${clampLimit(opts.limit, 500, 2000)}`,
	}
}

export const serviceApiTotalsRowSchema = Schema.Struct(endpointMeasureFields)
export type ServiceApiTotalsRow = typeof serviceApiTotalsRowSchema.Type

/**
 * The same measures over every endpoint at once. Always one row.
 *
 * Only endpoints that answered with a status count: the rollups keep no span
 * kind, so an outbound call named `POST` with a `url.path` normalizes to
 * `POST host` and lands among the endpoints (see `HTTP_ENDPOINT_NAME_RE`'s
 * KNOWN GAP in `service-operations.ts`). A name no Server span ever answered is
 * one of those, and is left out of the totals as the table leaves it out.
 */
export function serviceApiTotalsQuery(scope: ServiceTabsScope): ServiceTabsQuery<ServiceApiTotalsRow> {
	const perEndpoint = `SELECT bSpanName,
    ${MEASURE_COLUMNS.map((c) => `sum(b${c}) AS c${c}`).join(",\n    ")},
    quantilesTDigestMergeState(0.5, 0.95)(bQ) AS cQ
  FROM ${endpointWindowsSql(scope)} AS endpoint_windows
  GROUP BY bSpanName
  HAVING sum(bHttpStatusCount) > 0`
	return {
		name: "serviceApiTotals",
		rowSchema: serviceApiTotalsRowSchema,
		sql: `SELECT ${endpointMeasuresSql("c")}
FROM (${perEndpoint}) AS served_endpoints`,
	}
}

// ---------------------------------------------------------------------------
// API tab: status classes and the endpoint detail
//
// Adapted from upstream v0.6.4 `packages/query-engine/src/ch/queries/service-endpoint-details.ts`
// (`serviceEndpointStatusBreakdownQuery`, `serviceEndpointDistributionQuery`,
// `serviceEndpointSlowestQuery`). The table holds Server spans that carry a
// response status only, at hour grain.
// ---------------------------------------------------------------------------

function detailScope(scope: ServiceTabsScope, spanName?: string): string {
	return and([
		`OrgId = ${ORG}`,
		`ServiceName = ${lit(scope.serviceName)}`,
		wholeHours(scope),
		envCondition("DeploymentEnv", scope.environment),
		spanName !== undefined ? `SpanName = ${lit(spanName)}` : httpEndpointCondition("SpanName"),
		spanName !== undefined ? undefined : exclusionCondition("SpanName", scope.excludeNamePatterns),
	])
}

const STATUS_NUM = "toUInt16OrZero(HttpStatusCode)"

export const serviceEndpointStatusClassRowSchema = Schema.Struct({
	spanName: Schema.String,
	total: CHNumber,
	s2xx: CHNumber,
	s3xx: CHNumber,
	s4xx: CHNumber,
	s5xx: CHNumber,
	/** 1xx or a status that is not a number. */
	other: CHNumber,
})
export type ServiceEndpointStatusClassRow = typeof serviceEndpointStatusClassRowSchema.Type

/** Each endpoint's responses by status class (sampling-weighted). */
export function serviceEndpointStatusClassesQuery(
	scope: ServiceTabsScope,
): ServiceTabsQuery<ServiceEndpointStatusClassRow> {
	return {
		name: "serviceEndpointStatusClasses",
		rowSchema: serviceEndpointStatusClassRowSchema,
		sql: `SELECT SpanName AS spanName,
  sum(EstimatedSpanCount) AS total,
  sumIf(EstimatedSpanCount, ${STATUS_NUM} BETWEEN 200 AND 299) AS s2xx,
  sumIf(EstimatedSpanCount, ${STATUS_NUM} BETWEEN 300 AND 399) AS s3xx,
  sumIf(EstimatedSpanCount, ${STATUS_NUM} BETWEEN 400 AND 499) AS s4xx,
  sumIf(EstimatedSpanCount, ${STATUS_NUM} BETWEEN 500 AND 599) AS s5xx,
  sumIf(EstimatedSpanCount, ${STATUS_NUM} < 200 OR ${STATUS_NUM} > 599) AS other
FROM service_endpoint_details_hourly
WHERE ${detailScope(scope)}
GROUP BY spanName
ORDER BY total DESC
LIMIT 2000`,
	}
}

export const serviceEndpointBreakdownRowSchema = Schema.Struct({
	httpStatusCode: Schema.String,
	errorType: Schema.String,
	spanCount: CHNumber,
	estimatedSpanCount: CHNumber,
})
export type ServiceEndpointBreakdownRow = typeof serviceEndpointBreakdownRowSchema.Type

/** One endpoint's responses by status code and `error.type`. */
export function serviceEndpointBreakdownQuery(
	scope: ServiceTabsScope,
	spanName: string,
): ServiceTabsQuery<ServiceEndpointBreakdownRow> {
	return {
		name: "serviceEndpointBreakdown",
		rowSchema: serviceEndpointBreakdownRowSchema,
		sql: `SELECT HttpStatusCode AS httpStatusCode,
  ErrorType AS errorType,
  sum(SpanCount) AS spanCount,
  sum(EstimatedSpanCount) AS estimatedSpanCount
FROM service_endpoint_details_hourly
WHERE ${detailScope(scope, spanName)}
GROUP BY httpStatusCode, errorType
ORDER BY estimatedSpanCount DESC, httpStatusCode ASC
LIMIT 200`,
	}
}

/** Latency levels the detail draws; any set reads the stored digests at finalize time. */
export const ENDPOINT_LATENCY_QUANTILE_LEVELS = [
	0.01, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 0.99, 0.999,
] as const

// An agent-less span still takes an approx_top_k slot as ''; it is not an agent.
const TOP_AGENTS_SQL = "arrayFilter(x -> x.1 != '', approx_top_kMerge(10)(UserAgents))"

export const serviceEndpointDistributionRowSchema = Schema.Struct({
	spanCount: CHNumber,
	latencyQuantilesMs: Schema.Array(CHNumber),
	bodyCount: CHNumber,
	bodyP50Bytes: CHNumber,
	bodyP95Bytes: CHNumber,
	bodyMaxBytes: CHNumber,
	userAgents: Schema.Array(Schema.String),
	userAgentCounts: Schema.Array(CHNumber),
})
export type ServiceEndpointDistributionRow = typeof serviceEndpointDistributionRowSchema.Type

/** Latency and body-size distributions and top user agents. Always one row. */
export function serviceEndpointDistributionQuery(
	scope: ServiceTabsScope,
	spanName: string,
): ServiceTabsQuery<ServiceEndpointDistributionRow> {
	const levels = ENDPOINT_LATENCY_QUANTILE_LEVELS.join(", ")
	return {
		name: "serviceEndpointDistribution",
		rowSchema: serviceEndpointDistributionRowSchema,
		sql: `SELECT sum(SpanCount) AS spanCount,
  if(sum(SpanCount) > 0, arrayMap(x -> x / 1000000, quantilesTDigestMerge(${levels})(DurationQuantiles)), []) AS latencyQuantilesMs,
  sum(BodyCount) AS bodyCount,
  if(sum(BodyCount) > 0, arrayElement(quantilesTDigestIfMerge(0.5, 0.95)(BodySizeQuantiles), 1), 0) AS bodyP50Bytes,
  if(sum(BodyCount) > 0, arrayElement(quantilesTDigestIfMerge(0.5, 0.95)(BodySizeQuantiles), 2), 0) AS bodyP95Bytes,
  max(BodySizeMax) AS bodyMaxBytes,
  arrayMap(x -> x.1, ${TOP_AGENTS_SQL}) AS userAgents,
  arrayMap(x -> x.2, ${TOP_AGENTS_SQL}) AS userAgentCounts
FROM service_endpoint_details_hourly
WHERE ${detailScope(scope, spanName)}`,
	}
}

export const serviceEndpointSlowestRowSchema = Schema.Struct({
	traceId: Schema.String,
	timestampMs: CHNumber,
	durationMs: CHNumber,
	httpStatusCode: Schema.String,
	/** -1 when the request carried no body size. */
	bodyBytes: CHNumber,
})
export type ServiceEndpointSlowestRow = typeof serviceEndpointSlowestRowSchema.Type

/**
 * The rollup keeps one slowest request per (hour, status, error.type, env) row;
 * merging per (hour, status) and taking the top few gives the slowest requests
 * without reading a raw span. Two of them never share an hour and a status.
 */
export function serviceEndpointSlowestQuery(
	scope: ServiceTabsScope,
	spanName: string,
	opts: { readonly limit?: number } = {},
): ServiceTabsQuery<ServiceEndpointSlowestRow> {
	return {
		name: "serviceEndpointSlowest",
		rowSchema: serviceEndpointSlowestRowSchema,
		sql: `SELECT Hour AS hour,
  HttpStatusCode AS httpStatusCode,
  argMaxMerge(SlowestTraceId) AS traceId,
  toUnixTimestamp64Milli(toDateTime64(argMaxMerge(SlowestTimestamp), 3)) AS timestampMs,
  max(SlowestDuration) / 1000000 AS durationMs,
  argMaxMerge(SlowestBodySize) AS bodyBytes
FROM service_endpoint_details_hourly
WHERE ${detailScope(scope, spanName)}
GROUP BY hour, httpStatusCode
ORDER BY durationMs DESC
LIMIT ${clampLimit(opts.limit, 10, 50)}`,
	}
}

// ---------------------------------------------------------------------------
// Dependencies tab: database query shapes
//
// Adapted from upstream v0.6.4 `packages/query-engine/src/ch/queries/service-map.ts`
// `serviceDbTopQueriesSQL`, for one calling service and every database it
// calls, from the hourly rollup alone (whole hours; upstream adds the
// in-progress hour from raw spans). The label is upstream's read-time one: the
// literal-stripped statement when there is one, else the rollup's label.
// ---------------------------------------------------------------------------

export const serviceDbQueryRowSchema = Schema.Struct({
	dbSystem: Schema.String,
	dbNamespace: Schema.String,
	queryKey: Schema.String,
	queryLabel: Schema.String,
	sampleStatement: Schema.String,
	callCount: CHNumber,
	estimatedCallCount: CHNumber,
	errorCount: CHNumber,
	estimatedErrorCount: CHNumber,
	errorRate: CHNumber,
	avgDurationMs: CHNumberOrZero,
	p50DurationMs: CHNumberOrZero,
	p95DurationMs: CHNumberOrZero,
	lastSeenHourMs: CHNumber,
})
export type ServiceDbQueryRow = typeof serviceDbQueryRowSchema.Type

export function serviceDbQueriesQuery(
	scope: ServiceTabsScope,
	opts: { readonly limit?: number } = {},
): ServiceTabsQuery<ServiceDbQueryRow> {
	return {
		name: "serviceDbQueries",
		rowSchema: serviceDbQueryRowSchema,
		sql: `SELECT dbSystem, dbNamespace, queryKey,
  if(sampleStatement != '', substring(${presentableStatementSql("sampleStatement")}, 1, 220), fallbackLabel) AS queryLabel,
  sampleStatement, callCount, estimatedCallCount, errorCount, estimatedErrorCount, errorRate, avgDurationMs,
  p50DurationMs, p95DurationMs, lastSeenHourMs
FROM (
  SELECT DbSystem AS dbSystem,
    DbNamespace AS dbNamespace,
    QueryKey AS queryKey,
    any(QueryLabel) AS fallbackLabel,
    anyIf(SampleStatement, SampleStatement != '') AS sampleStatement,
    sum(CallCount) AS callCount,
    sum(EstimatedCount) AS estimatedCallCount,
    sum(ErrorCount) AS errorCount,
    sum(EstimatedErrorCount) AS estimatedErrorCount,
    if(sum(EstimatedCount) > 0, sum(EstimatedErrorCount) / sum(EstimatedCount), 0) AS errorRate,
    sum(WeightedDurationSumMs) / nullIf(sum(EstimatedCount), 0) AS avgDurationMs,
    ifNotFinite(if(sum(CallCount) > 0, arrayElement(quantilesTDigestWeightedMerge(0.5, 0.95)(DurationQuantiles), 1) / 1000000, 0), 0) AS p50DurationMs,
    ifNotFinite(if(sum(CallCount) > 0, arrayElement(quantilesTDigestWeightedMerge(0.5, 0.95)(DurationQuantiles), 2) / 1000000, 0), 0) AS p95DurationMs,
    toUnixTimestamp(max(Hour)) * 1000 AS lastSeenHourMs
  FROM service_map_db_query_shapes_hourly
  WHERE ${and([
		`OrgId = ${ORG}`,
		`ServiceName = ${lit(scope.serviceName)}`,
		wholeHours(scope),
		envCondition("DeploymentEnv", scope.environment),
  ])}
  GROUP BY dbSystem, dbNamespace, queryKey
) AS shapes
ORDER BY estimatedCallCount DESC, queryKey ASC
LIMIT ${clampLimit(opts.limit, 200, 1000)}`,
	}
}

export const serviceDbQuerySpanRowSchema = Schema.Struct({
	traceId: Schema.String,
	spanId: Schema.String,
	timestampMs: CHNumber,
	durationMs: CHNumber,
	statusCode: Schema.String,
	statement: Schema.String,
})
export type ServiceDbQuerySpanRow = typeof serviceDbQuerySpanRowSchema.Type

export interface DbQueryRef {
	readonly dbSystem: string
	readonly dbNamespace: string
	readonly queryKey: string
	/** The shape's newest rollup hour (epoch ms); bounds the raw lookback. */
	readonly lastSeenHourMs?: number | undefined
}

/**
 * The rollup's grouping key (`DB_QUERY_KEY_SQL` in
 * `@maple/domain/tinybird/db-query-shape-sql`, which the v0.6.3
 * `service_map_db_query_shapes_hourly_mv` embeds) as a `multiIf`, which
 * evaluates a branch only when the ones before it fall through: the same key,
 * without normalizing the statement of every span (`coalesce` evaluates all its
 * arguments, eight regexes per span). Copied from upstream v0.6.4's
 * `DB_QUERY_KEY_LAZY_SQL` in the same file, which the fork's copy predates.
 */
const normalizeStatementSql = (stmt: string): string =>
	String.raw`replaceRegexpAll(replaceRegexpAll(replaceRegexpAll(replaceRegexpAll(replaceRegexpAll(lower(${stmt}), '\'[^\']*\'', '?'), '\\bin\\s*\\([^)]*\\)', 'in (?)'), '[0-9]+(\\.[0-9]+)?', '?'), '\\s+', ' '), '^\\s+|\\s+$', '')`

export const DB_QUERY_KEY_LAZY_SQL = `multiIf(
  SpanAttributes['db.query.fingerprint'] != '', SpanAttributes['db.query.fingerprint'],
  SpanAttributes['db.statement.fingerprint'] != '', SpanAttributes['db.statement.fingerprint'],
  ${DB_STATEMENT_SQL} != '', toString(cityHash64(${normalizeStatementSql(DB_STATEMENT_SQL)})),
  toString(cityHash64(${DB_QUERY_LABEL_SQL}))
)`

/** The raw read for slow spans never reaches back further than this. */
export const DB_QUERY_SPANS_MAX_LOOKBACK_MS = 7 * 86_400_000

const HOUR_MS = 3_600_000

const toWarehouse = formatWarehouseDateTime
const fromWarehouse = (value: string) => {
	const match = DATETIME_RE.exec(value)
	if (!match) throw new Error(`Not a ClickHouse DateTime: ${value}`)
	return parseWarehouseDateTime(match[0].replace("T", " "))
}

/**
 * The window the slow-span read covers: the page's window, ending at the end of
 * the shape's last-seen hour when that is earlier, and at most
 * `DB_QUERY_SPANS_MAX_LOOKBACK_MS` long. Shown in the detail's heading.
 */
export function dbQuerySpansWindow(
	scope: Pick<ServiceTabsScope, "startTime" | "endTime">,
	dbQuery: Pick<DbQueryRef, "lastSeenHourMs">,
): { readonly startMs: number; readonly endMs: number; readonly capped: boolean } {
	const pageStart = fromWarehouse(scope.startTime)
	const pageEnd = fromWarehouse(scope.endTime)
	const endMs =
		dbQuery.lastSeenHourMs !== undefined ? Math.min(pageEnd, dbQuery.lastSeenHourMs + HOUR_MS) : pageEnd
	const startMs = Math.max(pageStart, endMs - DB_QUERY_SPANS_MAX_LOOKBACK_MS)
	return { startMs: Math.min(startMs, endMs), endMs, capped: startMs > pageStart }
}

/**
 * The slowest spans of one query shape, each a link to its trace. Adapted from
 * upstream v0.6.4 `serviceDbQuerySpansQuery`: raw `traces` (the rollup keeps no
 * span ids), bounded to the service and to `dbQuerySpansWindow` (at most seven
 * days), so it reads a bounded slice of the sort key. The key is the rollup's
 * own, evaluated lazily, so it matches `queryKey` above.
 */
export function serviceDbQuerySpansQuery(
	scope: ServiceTabsScope,
	dbQuery: DbQueryRef,
	opts: { readonly limit?: number } = {},
): ServiceTabsQuery<ServiceDbQuerySpanRow> {
	const window = dbQuerySpansWindow(scope, dbQuery)
	return {
		name: "serviceDbQuerySpans",
		rowSchema: serviceDbQuerySpanRowSchema,
		sql: `SELECT TraceId AS traceId,
  SpanId AS spanId,
  toUnixTimestamp64Milli(Timestamp) AS timestampMs,
  toFloat64(Duration) / 1000000 AS durationMs,
  toString(StatusCode) AS statusCode,
  substring(${DB_STATEMENT_SQL}, 1, 400) AS statement
FROM traces
WHERE ${and([
			`OrgId = ${ORG}`,
			`ServiceName = ${lit(scope.serviceName)}`,
			`Timestamp >= ${dateTimeLit(toWarehouse(window.startMs))}`,
			`Timestamp <= ${dateTimeLit(toWarehouse(window.endMs))}`,
			"SpanKind IN ('Client', 'Producer')",
			envCondition(RAW_ENV_SQL, scope.environment),
			`${DB_SYSTEM_ATTR_SQL} = ${lit(dbQuery.dbSystem)}`,
			`${DB_NAMESPACE_ATTR_SQL} = ${lit(dbQuery.dbNamespace)}`,
			`${DB_QUERY_KEY_LAZY_SQL} = ${lit(dbQuery.queryKey)}`,
		])}
ORDER BY Duration DESC, traceId ASC, spanId ASC
LIMIT ${clampLimit(opts.limit, 10, 50)}`,
	}
}

// ---------------------------------------------------------------------------
// Dependencies tab: external hosts
//
// Adapted from upstream v0.6.4 `service-map.ts` `serviceExternalEdgesSQL`, from
// the hourly rollup alone (whole hours). Upstream drops HTTP targets whose
// address resolves to a known internal service, because it lists those under
// "Services"; this tab has no such section, so they stay and carry the service
// they resolve to instead.
// ---------------------------------------------------------------------------

export const serviceExternalEdgeRowSchema = Schema.Struct({
	targetType: Schema.String,
	targetSystem: Schema.String,
	targetName: Schema.String,
	resolvedService: Schema.String,
	callCount: CHNumber,
	estimatedCallCount: CHNumber,
	errorCount: CHNumber,
	errorRate: CHNumber,
	avgDurationMs: CHNumberOrZero,
	maxDurationMs: CHNumberOrZero,
	p50DurationMs: CHNumberOrZero,
	p95DurationMs: CHNumberOrZero,
})
export type ServiceExternalEdgeRow = typeof serviceExternalEdgeRowSchema.Type

/** A LEFT JOIN's unmatched `resolved.service` reads `''` (the engine's default, `join_use_nulls = 0`). */
export function serviceExternalEdgesQuery(
	scope: ServiceTabsScope,
	opts: { readonly limit?: number } = {},
): ServiceTabsQuery<ServiceExternalEdgeRow> {
	const env = scope.environment
	return {
		name: "serviceExternalEdges",
		rowSchema: serviceExternalEdgeRowSchema,
		sql: `SELECT edges.targetType AS targetType,
  edges.targetSystem AS targetSystem,
  edges.targetName AS targetName,
  if(edges.targetType = 'http', resolved.service, '') AS resolvedService,
  edges.callCount AS callCount,
  edges.estimatedCallCount AS estimatedCallCount,
  edges.errorCount AS errorCount,
  edges.errorRate AS errorRate,
  edges.avgDurationMs AS avgDurationMs,
  edges.maxDurationMs AS maxDurationMs,
  edges.p50DurationMs AS p50DurationMs,
  edges.p95DurationMs AS p95DurationMs
FROM (
  SELECT TargetType AS targetType,
    TargetSystem AS targetSystem,
    TargetName AS targetName,
    sum(CallCount) AS callCount,
    sum(if(SampleRateSum > 0, SampleRateSum, toFloat64(CallCount))) AS estimatedCallCount,
    sum(ErrorCount) AS errorCount,
    if(sum(CallCount) > 0, sum(ErrorCount) / sum(CallCount), 0) AS errorRate,
    sum(DurationSumMs) / nullIf(sum(CallCount), 0) AS avgDurationMs,
    max(MaxDurationMs) AS maxDurationMs,
    ifNotFinite(if(sum(CallCount) > 0, arrayElement(quantilesTDigestWeightedMerge(0.5, 0.95)(DurationQuantiles), 1) / 1000000, 0), 0) AS p50DurationMs,
    ifNotFinite(if(sum(CallCount) > 0, arrayElement(quantilesTDigestWeightedMerge(0.5, 0.95)(DurationQuantiles), 2) / 1000000, 0), 0) AS p95DurationMs
  FROM service_external_edges_hourly
  WHERE ${and([
		`OrgId = ${ORG}`,
		`ServiceName = ${lit(scope.serviceName)}`,
		wholeHours(scope),
		"TargetName != ''",
		envCondition("DeploymentEnv", env),
  ])}
  GROUP BY targetType, targetSystem, targetName
) AS edges
LEFT JOIN (
  SELECT ParentServerAddress AS address, any(ResolvedTargetService) AS service
  FROM service_address_resolutions_hourly
  WHERE ${and([
		`OrgId = ${ORG}`,
		`SourceService = ${lit(scope.serviceName)}`,
		wholeHours(scope),
		"ParentServerAddress != ''",
		envCondition("DeploymentEnv", env),
  ])}
  GROUP BY address
) AS resolved ON resolved.address = edges.targetName
ORDER BY estimatedCallCount DESC, targetName ASC
LIMIT ${clampLimit(opts.limit, 200, 1000)}`,
	}
}

// ---------------------------------------------------------------------------
// For the upgrade test
// ---------------------------------------------------------------------------

/** One statement of the sample set, with the schema its rows decode with. */
export interface ServiceTabsSampleQuery {
	readonly name: string
	readonly sql: string
	readonly rowSchema: Schema.Codec<unknown, any>
}

export interface ServiceTabsSample extends Partial<ServiceTabsScope> {
	/** The endpoint the detail statements read; default `GET /api/health`. */
	readonly spanName?: string
	/** The query shape the slow-span statement reads. */
	readonly dbQuery?: DbQueryRef
}

/**
 * Every statement this module sends, for a sample scope. The harbr-apps-maple
 * upgrade test runs each against a new Maple version before it is deployed and
 * decodes the rows with `rowSchema`: a dropped table or column, a function the
 * new engine lacks, or a column that changed type fails there rather than on
 * the page. Pass `spanName` and `dbQuery` that exist in the seeded data to get
 * rows rather than an empty answer.
 */
export function harbrServiceTabsSampleQueries(
	sample: ServiceTabsSample = {},
): ReadonlyArray<ServiceTabsSampleQuery> {
	const { spanName = "GET /api/health", dbQuery: sampleDbQuery, ...overrides } = sample
	const scope: ServiceTabsScope = {
		serviceName: "reef-api",
		environment: "production",
		startTime: "2026-12-01 10:17:23",
		endTime: "2026-12-07 15:42:10",
		excludeNamePatterns: ["%/health%", "%/ready%", "%/live%", "%/ping%", "%/api/telemetry%"],
		...overrides,
	}
	const dbQuery: DbQueryRef = sampleDbQuery ?? {
		dbSystem: "postgresql",
		dbNamespace: "reef",
		queryKey: "0",
	}
	const queries: ReadonlyArray<ServiceTabsQuery<any>> = [
		serviceEndpointsQuery(scope),
		serviceApiTotalsQuery(scope),
		serviceEndpointStatusClassesQuery(scope),
		serviceEndpointBreakdownQuery(scope, spanName),
		serviceEndpointDistributionQuery(scope, spanName),
		serviceEndpointSlowestQuery(scope, spanName),
		serviceDbQueriesQuery(scope),
		serviceDbQuerySpansQuery(scope, dbQuery),
		serviceExternalEdgesQuery(scope),
	]
	return queries.map(({ name, sql, rowSchema }) => ({ name, sql, rowSchema }))
}
