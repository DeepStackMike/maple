import { describe, expect, it } from "vitest"
import { Effect } from "effect"
import { compileLocalLogServicesQuery } from "./use-local-log-services"

describe("compileLocalLogServicesQuery", () => {
	it("builds the Logs service filter from log-producing services", () => {
		const { sql } = Effect.runSync(
			compileLocalLogServicesQuery("2026-07-30 13:05:00", "2026-07-30 14:05:00"),
		)

		expect(sql).toContain("FROM logs")
		expect(sql).toContain("ServiceName AS name")
		expect(sql).toContain("TimestampTime >= '2026-07-30 13:05:00'")
		expect(sql).toContain("TimestampTime <= '2026-07-30 14:05:00'")
		expect(sql).toContain("Timestamp >= '2026-07-30 13:05:00'")
		expect(sql).toContain("Timestamp <= '2026-07-30 14:05:00'")
		expect(sql).toContain("GROUP BY name")
		expect(sql).not.toContain("LIMIT")
		expect(sql).not.toContain("UNION ALL")
		expect(sql).not.toContain("logs_aggregates_hourly")
	})

	it("cannot offer a stale service that exists only in the hourly aggregate", () => {
		const { sql } = Effect.runSync(
			compileLocalLogServicesQuery("2026-07-01 00:00:00", "2026-07-30 23:59:59"),
		)

		expect(sql).toContain("FROM logs")
		expect(sql).not.toContain("logs_aggregates_hourly")
	})

	it("narrows by severity and search but never by the service it is listing", () => {
		const { sql } = Effect.runSync(
			compileLocalLogServicesQuery("2026-07-30 13:05:00", "2026-07-30 14:05:00", {
				severities: ["ERROR"],
				search: "timeout",
			}),
		)

		expect(sql).toContain("'ERROR'")
		expect(sql).toContain("timeout")
		expect(sql).not.toMatch(/ServiceName\s*=/)
	})
})

describe("compileLocalLogServicesQuery with attribute filters", () => {
	it("narrows the facet by log and resource attribute values, in or out", () => {
		const { sql } = Effect.runSync(
			compileLocalLogServicesQuery("2026-07-30 13:05:00", "2026-07-30 14:05:00", {
				attrs: ["log:http.route=/checkout", "!res:k8s.pod.name=web-1"],
			}),
		)

		expect(sql).toContain("LogAttributes['http.route']")
		expect(sql).toContain("'/checkout'")
		expect(sql).toContain("ResourceAttributes['k8s.pod.name']")
		expect(sql).toContain("'web-1'")
	})
})

describe("compileLocalLogServicesQuery under a project", () => {
	it("lists only the project's services", () => {
		const { sql } = Effect.runSync(
			compileLocalLogServicesQuery("2026-07-30 13:05:00", "2026-07-30 14:05:00", {}, [
				"shop-api",
				"shop-web",
			]),
		)

		expect(sql).toMatch(/ServiceName IN \('shop-api', ?'shop-web'\)/)
	})
})
