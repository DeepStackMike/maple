import { describe, expect, it } from "@effect/vitest"
import {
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
const GUARD = /\b(?:file|url|s3|remote|input|format|hdfs|mysql|postgresql|cluster|numbers)\s*\(|;|\bSETTINGS\b/i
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
		const { sql } = serviceDbQuerySpansQuery(scope, { dbSystem: "postgresql", dbNamespace: "reef", queryKey: "42" })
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
})
