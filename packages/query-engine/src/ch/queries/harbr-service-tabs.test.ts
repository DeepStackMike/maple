import { describe, expect, it } from "@effect/vitest"
import { DB_QUERY_KEY_SQL, DB_QUERY_LABEL_SQL } from "@maple/domain/tinybird/db-query-shape-sql"
import {
	DB_QUERY_KEY_LAZY_SQL,
	dbQuerySpansWindow,
	harbrServiceTabsSampleQueries,
	lit,
	serviceApiTotalsQuery,
	serviceDbQuerySpansQuery,
	serviceEndpointsQuery,
	serviceEndpointBreakdownQuery,
	serviceExternalEdgesQuery,
	type ServiceTabsScope,
} from "./harbr-service-tabs"

// Maple's query guard refuses table functions, and the UI proxy passes one read-only statement.
const GUARD =
	/\b(?:file|url|s3|remote|input|format|hdfs|mysql|postgresql|cluster|numbers)\s*\(|;|\bSETTINGS\b/i
const WRITE = /\b(?:INSERT|ALTER|DROP|CREATE|TRUNCATE|OPTIMIZE|DELETE\s+FROM|SYSTEM)\b/

const scope: ServiceTabsScope = {
	serviceName: "reef-api",
	environment: "production",
	startTime: "2026-12-01 10:17:23",
	endTime: "2026-12-07 15:42:10",
	excludeNamePatterns: ["%/health%"],
}

describe("harbr service tabs", () => {
	it("lists every statement, each one read-only SELECT with no table function", () => {
		const queries = harbrServiceTabsSampleQueries()
		expect(queries.map((q) => q.name)).toEqual([
			"serviceEndpoints",
			"serviceApiTotals",
			"serviceEndpointStatusClasses",
			"serviceEndpointBreakdown",
			"serviceEndpointDistribution",
			"serviceEndpointSlowest",
			"serviceDbQueries",
			"serviceDbQuerySpans",
			"serviceExternalEdges",
		])
		for (const { name, sql } of queries) {
			expect(sql.trimStart().startsWith("SELECT"), name).toBe(true)
			expect(GUARD.test(sql), name).toBe(false)
			expect(WRITE.test(sql), name).toBe(false)
		}
	})

	it("quotes every input as a ClickHouse literal", () => {
		expect(lit("a'b\\c")).toBe("'a\\'b\\\\c'")
		const { sql } = serviceEndpointBreakdownQuery({ ...scope, serviceName: "x' OR 1=1 --" }, "GET /a'b")
		expect(sql).toContain("ServiceName = 'x\\' OR 1=1 --'")
		expect(sql).toContain("SpanName = 'GET /a\\'b'")
	})

	it("refuses a bound that is not a DateTime", () => {
		expect(() => serviceEndpointsQuery({ ...scope, startTime: "now() --" })).toThrow()
	})

	it("tiles the window: raw edge minutes, minutely edge hours, hourly interior", () => {
		const { sql } = serviceEndpointsQuery(scope)
		expect(sql).toContain("FROM traces")
		expect(sql).toContain("FROM service_operations_minutely")
		expect(sql).toContain("FROM service_operations_hourly")
		expect(sql).toContain("Timestamp < if(toDateTime('2026-12-01 10:17:23') = toStartOfMinute(")
		expect(sql).toContain("Hour < toStartOfHour(toDateTime('2026-12-07 15:42:10'))")
		expect(sql).toContain("coalesce(nullIf(DeploymentEnv, ''), 'unknown') = 'production'")
		expect(sql).toContain("NOT (SpanName ILIKE '%/health%')")
	})

	it("reads every environment when none is selected", () => {
		const { sql } = serviceEndpointsQuery({ ...scope, environment: undefined })
		expect(sql).not.toContain("'unknown'")
	})

	it("keeps outbound calls named like endpoints out of the totals", () => {
		expect(serviceApiTotalsQuery(scope).sql).toContain("HAVING sum(bHttpStatusCount) > 0")
	})

	it("bounds the slow-span read to the service and the window", () => {
		const { sql } = serviceDbQuerySpansQuery(scope, {
			dbSystem: "postgresql",
			dbNamespace: "reef",
			queryKey: "42",
		})
		expect(sql).toContain("ServiceName = 'reef-api'")
		expect(sql).toContain("Timestamp >= toDateTime('2026-12-01 10:17:23')")
		expect(sql).toContain("Timestamp <= toDateTime('2026-12-07 15:42:10')")
		expect(sql).toContain("= '42'")
	})

	it("joins outbound addresses to the service they resolve to", () => {
		const { sql } = serviceExternalEdgesQuery(scope)
		expect(sql).toContain("FROM service_external_edges_hourly")
		expect(sql).toContain("LEFT JOIN")
		expect(sql).toContain("SourceService = 'reef-api'")
	})

	it("keeps each sample's row schema and takes the endpoint and query shape to read", () => {
		const queries = harbrServiceTabsSampleQueries({
			serviceName: "gap-api",
			spanName: "GET /api/alerts",
			dbQuery: { dbSystem: "postgresql", dbNamespace: "gap", queryKey: "77" },
		})
		for (const q of queries) expect(q.rowSchema, q.name).toBeDefined()
		const byName = new Map(queries.map((q) => [q.name, q.sql]))
		expect(byName.get("serviceEndpointBreakdown")).toContain("SpanName = 'GET /api/alerts'")
		expect(byName.get("serviceDbQuerySpans")).toContain("= '77'")
		expect(byName.get("serviceEndpoints")).toContain("ServiceName = 'gap-api'")
	})

	it("escapes NUL", () => {
		expect(lit("a\0b")).toBe("'a\\0b'")
	})

	it("derives the same key as the rollup, lazily", () => {
		expect(DB_QUERY_KEY_LAZY_SQL.startsWith("multiIf(")).toBe(true)
		// Each branch's expression is the rollup key's own text.
		const statementBranch = DB_QUERY_KEY_LAZY_SQL.split("\n")
			.find((line) => line.includes("toString(cityHash64(replaceRegexpAll"))
			?.split("!= '', ")[1]
			?.replace(/,$/, "")
		expect(statementBranch).toBeDefined()
		expect(DB_QUERY_KEY_SQL).toContain(statementBranch!)
		expect(DB_QUERY_KEY_LAZY_SQL).toContain(`toString(cityHash64(${DB_QUERY_LABEL_SQL}))`)
		expect(DB_QUERY_KEY_SQL).toContain(`toString(cityHash64(${DB_QUERY_LABEL_SQL}))`)
		const { sql } = serviceDbQuerySpansQuery(scope, {
			dbSystem: "postgresql",
			dbNamespace: "reef",
			queryKey: "1",
		})
		expect(sql).toContain("multiIf(")
		expect(sql).not.toContain("coalesce(\n  nullIf(SpanAttributes['db.query.fingerprint']")
	})

	it("reads slow spans over at most seven days, ending at the shape's last-seen hour", () => {
		const wide = { startTime: "2026-11-07 12:00:00", endTime: "2026-12-07 12:00:00" }
		const lastSeen = Date.parse("2026-12-03T09:00:00Z")
		const w = dbQuerySpansWindow(wide, { lastSeenHourMs: lastSeen })
		expect(new Date(w.endMs).toISOString()).toBe("2026-12-03T10:00:00.000Z")
		expect(new Date(w.startMs).toISOString()).toBe("2026-11-26T10:00:00.000Z")
		expect(w.capped).toBe(true)
		const { sql } = serviceDbQuerySpansQuery(
			{ ...scope, ...wide },
			{ dbSystem: "postgresql", dbNamespace: "reef", queryKey: "1", lastSeenHourMs: lastSeen },
		)
		expect(sql).toContain("Timestamp >= toDateTime('2026-11-26 10:00:00')")
		expect(sql).toContain("Timestamp <= toDateTime('2026-12-03 10:00:00')")
		const narrow = dbQuerySpansWindow(scope, {})
		expect(narrow.capped).toBe(false)
	})

	it("lists served endpoints before outbound names, so those cannot use up the limit", () => {
		expect(serviceEndpointsQuery(scope).sql).toContain("ORDER BY httpStatusCount > 0 DESC")
	})
})
