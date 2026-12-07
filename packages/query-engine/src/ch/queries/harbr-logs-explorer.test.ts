import { describe, expect, it } from "@effect/vitest"
import { compileUnsafe } from "@maple-dev/effect-orm/clickhouse"
import { OrgId } from "@maple/domain"
import {
	compileLogsWhereClause,
	harbrLogsExplorerSampleQueries,
	logsExplorerQuery,
	MAX_WHERE_CLAUSE_LENGTH,
	type LogsWhereClause,
} from "./harbr-logs-explorer"
import { logsBreakdownQuery, logsListQuery, logsTimeseriesQuery } from "./logs"

const params = {
	orgId: OrgId.make("local"),
	startTime: "2026-12-01 00:00:00",
	endTime: "2026-12-02 00:00:00",
	bucketSeconds: 300,
}

const clauseOf = (text: string): LogsWhereClause => {
	const result = compileLogsWhereClause(text)
	if (!result.ok) throw new Error(result.error)
	return result.clause
}

const errorOf = (text: string): string => {
	const result = compileLogsWhereClause(text)
	if (result.ok) throw new Error(`expected "${text}" to be refused`)
	return result.error
}

const listSql = (text: string) => {
	const { options, matchesNothing } = logsExplorerQuery({ clause: clauseOf(text) })
	expect(matchesNothing).toBe(false)
	return compileUnsafe(logsListQuery({ limit: 50, ...options }), params).sql
}

describe("compileLogsWhereClause", () => {
	it("is empty for no clause", () => {
		expect(compileLogsWhereClause(undefined)).toEqual(compileLogsWhereClause("  "))
		expect(clauseOf("").attributeFilters).toEqual([])
	})

	it("maps the task's example onto a numeric attribute filter and a service include", () => {
		const clause = clauseOf("http.status_code >= 500 and service = reef-api")
		expect(clause.services).toEqual(["reef-api"])
		expect(clause.attributeFilters).toEqual([{ key: "http.status_code", value: "500", mode: "gte" }])
		expect(clause.resourceAttributeFilters).toEqual([])
	})

	it("reads named fields in both polarities, severities as levels", () => {
		const clause = clauseOf(
			"service != git-smoke-api AND level = error AND env != local AND severity != debug",
		)
		expect(clause.excludedServices).toEqual(["git-smoke-api"])
		expect(clause.severities).toEqual(["ERROR"])
		expect(clause.excludedSeverities).toEqual(["DEBUG"])
		expect(clause.excludedEnvironments).toEqual(["local"])
	})

	it("intersects repeated includes, and an OR group of one field is a list", () => {
		expect(clauseOf("service = a AND service = b").services).toEqual([])
		expect(clauseOf("(service = a OR service = b)").services).toEqual(["a", "b"])
		expect(clauseOf("(service = a OR service = b) AND service = b").services).toEqual(["b"])
	})

	it("routes resource-attribute names and prefixes to the resource map, keeping key case", () => {
		const clause = clauseOf(
			"service.namespace = reef AND resource.Custom.Key exists AND attr.service.namespace = x AND userId = 42",
		)
		expect(clause.resourceAttributeFilters).toEqual([
			{ key: "service.namespace", value: "reef", mode: "equals" },
			{ key: "Custom.Key", mode: "exists" },
		])
		expect(clause.attributeFilters).toEqual([
			{ key: "service.namespace", value: "x", mode: "equals" },
			{ key: "userId", value: "42", mode: "equals" },
		])
	})

	it("maps every attribute operator", () => {
		const clause = clauseOf(
			'a = 1 AND b != 2 AND c contains "x y" AND d !contains z AND e exists AND f !exists AND g > 1 AND h < 2.5 AND i <= -3',
		)
		expect(clause.attributeFilters).toEqual([
			{ key: "a", value: "1", mode: "equals" },
			{ key: "b", value: "2", mode: "equals", negated: true },
			{ key: "c", value: "x y", mode: "contains" },
			{ key: "d", value: "z", mode: "contains", negated: true },
			{ key: "e", mode: "exists" },
			{ key: "f", mode: "exists", negated: true },
			{ key: "g", value: "1", mode: "gt" },
			{ key: "h", value: "2.5", mode: "lt" },
			{ key: "i", value: "-3", mode: "lte" },
		])
	})

	it("keeps an attribute OR group as one filter with alternatives", () => {
		const clause = clauseOf("(http.status_code >= 500 OR http.response.status_code >= 500)")
		expect(clause.attributeFilters).toEqual([
			{
				key: "http.status_code",
				value: "500",
				mode: "gte",
				or: [{ key: "http.response.status_code", value: "500", mode: "gte" }],
			},
		])
	})

	it("refuses what it cannot apply, with a message, instead of applying part", () => {
		expect(errorOf("http.status_code >= abc")).toMatch(/not one/)
		expect(errorOf("http.status_code >= 1e999")).toMatch(/not one/)
		expect(errorOf("service > a")).toMatch(/takes = or !=/)
		expect(errorOf("service =")).toMatch(/Can't read/)
		expect(errorOf("body contains boom")).toMatch(/search box/)
		expect(errorOf("trace_id = abc")).toMatch(/trace/)
		expect(errorOf('a = "open')).toMatch(/Unclosed quote|Can't read/)
		expect(errorOf("just some words")).toMatch(/Can't read/)
		expect(errorOf("(a = 1 OR service = x)")).toMatch(/OR group/)
		expect(errorOf("(a = 1 OR resource.b = 2)")).toMatch(/one attribute map/)
		expect(errorOf("((a = 1 OR b = 2))")).toMatch(/Can't read/)
		expect(errorOf("x".repeat(MAX_WHERE_CLAUSE_LENGTH + 1))).toMatch(/longer/)
		expect(errorOf("a = 1\u0000")).toMatch(/control character/)
		expect(errorOf(Array.from({ length: 30 }, (_, i) => `k${i} = 1`).join(" AND "))).toMatch(/At most/)
	})

	it("refuses keys outside the grammar's character set, so a key never carries SQL", () => {
		expect(errorOf("a'b = 1")).toMatch(/Unclosed quote|Can't read/)
		expect(errorOf("a) OR 1=1 -- = 1")).toMatch(/Can't read/)
		expect(errorOf("`x` = 1")).toMatch(/Can't read/)
		expect(errorOf("resource. = 1")).toMatch(/does not name an attribute/)
	})
})

describe("compileLogsWhereClause: review fixes", () => {
	it("routes keys as production stores them", () => {
		const clause = clauseOf(
			"browser.web_vital.name = lcp AND log.source = console AND browser.language = en AND maple.sdk.type = browser AND maple.log.source exists",
		)
		expect(clause.attributeFilters).toEqual([
			{ key: "browser.web_vital.name", value: "lcp", mode: "equals" },
			{ key: "log.source", value: "console", mode: "equals" },
			{ key: "maple.log.source", mode: "exists" },
		])
		expect(clause.resourceAttributeFilters).toEqual([
			{ key: "browser.language", value: "en", mode: "equals" },
			{ key: "maple.sdk.type", value: "browser", mode: "equals" },
		])
	})

	it("refuses an empty group", () => {
		expect(errorOf("()")).toMatch(/empty group/)
		expect(errorOf("a = 1 AND ( )")).toMatch(/empty group/)
		expect(clauseOf('a = "()"').attributeFilters).toEqual([{ key: "a", value: "()", mode: "equals" }])
	})

	it("counts every OR branch against the limit", () => {
		const branches = Array.from({ length: 25 }, (_, i) => `k${i} = 1`).join(" OR ")
		expect(errorOf(`(${branches})`)).toMatch(/At most/)
	})

	it("refuses an unclosed quote after contains", () => {
		expect(errorOf('body.x contains "foo')).toMatch(/Unclosed quote/)
		expect(errorOf("a !contains 'foo")).toMatch(/Unclosed quote/)
		expect(clauseOf(`a contains "it's"`).attributeFilters).toEqual([
			{ key: "a", value: "it's", mode: "contains" },
		])
	})
})

describe("logsExplorerQuery strips NUL from URL values", () => {
	it("cleans facets, search and attribute filters before SQL", () => {
		const { options } = logsExplorerQuery({
			services: ["a\u0000b"],
			excludedServices: ["\u0000"],
			environments: ["prod\u0000"],
			search: "x\u0000y",
			attributeFilters: [{ key: "k\u0000", value: "v\u0000", mode: "equals" }],
		})
		expect(options.serviceNames).toEqual(["ab"])
		expect(options.excludedServiceNames).toBeUndefined()
		expect(options.environments).toEqual(["prod"])
		expect(options.search).toBe("xy")
		expect(options.attributeFilters?.[0]).toMatchObject({ key: "k", value: "v" })
		const sql = compileUnsafe(logsListQuery({ limit: 1, ...options }), params).sql
		expect(sql).not.toContain("\u0000")
	})
})

describe("where clause SQL is quoted, never interpolated", () => {
	it("puts a hostile value inside one escaped string literal", () => {
		const sql = listSql(`user = "x' OR 1=1 --"`)
		expect(sql).toContain(`'x\\' OR 1=1 --'`)
		expect(sql).not.toMatch(/'x' OR 1=1/)
	})

	it("escapes backslashes and the other quote", () => {
		const sql = listSql(`path = 'a\\'`)
		expect(sql).toContain(`'a\\\\'`)
		const sql2 = listSql(`q contains "it's; DROP TABLE logs"`)
		// effect-orm escapes `;` as well, as \x3B.
		expect(sql2).toContain(`'it\\'s\\x3B DROP TABLE logs'`)
	})

	it("quotes a hostile service value too", () => {
		const sql = listSql(`service = "a'); DROP TABLE logs; --"`)
		expect(sql).toContain(`ServiceName = 'a\\')\\x3B DROP TABLE logs\\x3B --'`)
	})

	it("compiles numeric comparisons from checked numbers only", () => {
		const sql = listSql("http.status_code >= 500")
		expect(sql).toMatch(/toFloat64OrZero\(.*http\.status_code.*\) >= 500/)
	})

	it("reads attributes with a quoted map key", () => {
		const sql = listSql("my-key.x = 1")
		expect(sql).toContain("LogAttributes['my-key.x']")
	})
})

describe("logsExplorerQuery: facet include and exclude", () => {
	it("compiles an included and an excluded service to IN and NOT IN", () => {
		const { options } = logsExplorerQuery({
			services: ["reef-api", "gap-api"],
			excludedServices: ["git-smoke-api"],
		})
		const sql = compileUnsafe(logsListQuery({ limit: 50, ...options }), params).sql
		expect(sql).toContain("ServiceName IN ('reef-api', 'gap-api')")
		expect(sql).toContain("ServiceName NOT IN ('git-smoke-api')")
	})

	it("widens severities to every spelling on both sides", () => {
		const { options } = logsExplorerQuery({ severities: ["ERROR"], excludedSeverities: ["debug"] })
		expect(options.severities).toEqual(["ERROR", "Error", "error"])
		expect(options.excludedSeverities).toEqual(["DEBUG", "Debug", "debug"])
		const sql = compileUnsafe(logsListQuery({ limit: 50, ...options }), params).sql
		expect(sql).toContain("SeverityText IN ('ERROR', 'Error', 'error')")
		expect(sql).toContain("SeverityText NOT IN ('DEBUG', 'Debug', 'debug')")
	})

	it("excludes an environment on the raw map and on the hourly rollup", () => {
		const { options } = logsExplorerQuery({ excludedEnvironments: ["local"] })
		const raw = compileUnsafe(logsListQuery({ limit: 50, ...options }), params).sql
		expect(raw).toMatch(/NOT IN \('local'\)/)
		const hourly = compileUnsafe(
			logsTimeseriesQuery({ groupBy: ["severity"], bucketSeconds: 3600, ...options }),
			{ ...params, bucketSeconds: 3600 },
		).sql
		expect(hourly).toContain("logs_aggregates_hourly")
		expect(hourly).toMatch(/NOT IN \('local'\)/)
	})

	it("intersects the project, the facet and the clause; an empty intersection matches nothing", () => {
		const inProject = logsExplorerQuery({
			project: ["reef-api", "reef-agents"],
			services: ["reef-api", "gap-api"],
		})
		expect(inProject.options.serviceNames).toEqual(["reef-api"])
		expect(inProject.matchesNothing).toBe(false)
		const none = logsExplorerQuery({ project: ["reef-api"], clause: clauseOf("service = gap-api") })
		expect(none.matchesNothing).toBe(true)
		const severity = logsExplorerQuery({ severities: ["INFO"], clause: clauseOf("level = error") })
		expect(severity.matchesNothing).toBe(true)
	})

	it("adds exclusions from the facet and the clause together", () => {
		const { options } = logsExplorerQuery({
			excludedServices: ["a"],
			clause: clauseOf("service != b AND http.route != /health"),
			attributeFilters: [{ key: "k", value: "v", mode: "equals" }],
		})
		expect(options.excludedServiceNames).toEqual(["a", "b"])
		expect(options.attributeFilters).toEqual([
			{ key: "k", value: "v", mode: "equals" },
			{ key: "http.route", value: "/health", mode: "equals", negated: true },
		])
		const sql = compileUnsafe(logsListQuery({ limit: 50, ...options }), params).sql
		expect(sql).toMatch(/NOT \(.*LogAttributes\['http\.route'\] = '\/health'.*\)/)
	})

	it("leaves the options empty for no filters, so the builders' fast paths stay open", () => {
		const { options, matchesNothing } = logsExplorerQuery({})
		expect(matchesNothing).toBe(false)
		expect(Object.values(options).every((v) => v === undefined)).toBe(true)
		const sql = compileUnsafe(logsBreakdownQuery({ groupBy: "service", ...options }), params).sql
		expect(sql).toContain("logs_aggregates_hourly")
	})
})

describe("harbrLogsExplorerSampleQueries", () => {
	it("compiles every statement as one read-only SELECT with no table function or SETTINGS", () => {
		const samples = harbrLogsExplorerSampleQueries()
		expect(samples.map((s) => s.name)).toEqual([
			"logs.list",
			"logs.list.page",
			"logs.histogram.raw",
			"logs.histogram.hourly",
			"logs.trace-timeline",
			"logs.facet.service",
			"logs.facet.severity",
			"logs.facet.environment",
		])
		for (const { sql } of samples) {
			expect(sql.trimStart()).toMatch(/^(SELECT|WITH)\b/)
			expect(sql).not.toMatch(/\bSETTINGS\b/)
			expect(sql).not.toMatch(/\b(file|url|format|remote|s3|input)\s*\(/i)
			expect(sql).not.toMatch(/;\s*\S/)
			if (!sql.includes("TraceId = ")) expect(sql).toContain("NOT IN ('git-smoke-api')")
		}
		expect(samples[2]!.sql).not.toContain("logs_aggregates_hourly")
		expect(samples[3]!.sql).toContain("logs_aggregates_hourly")
	})

	it("refuses a sample clause that does not compile", () => {
		expect(() => harbrLogsExplorerSampleQueries({ whereClause: "nope" })).toThrow(/does not compile/)
	})
})
