import { describe, expect, it } from "vitest"
import { explorerStateOf, pinnedColumnOf, pinnedColumnsOf, pinnedColumnValue } from "./logs-explorer"

const log = { logAttributes: { "http.route": "/a" }, resourceAttributes: { "service.namespace": "reef" } }

describe("pinned columns", () => {
	it("reads own keys only", () => {
		expect(pinnedColumnValue(log, pinnedColumnOf("toString"))).toBe("")
		expect(pinnedColumnValue(log, pinnedColumnOf("__proto__"))).toBe("")
		expect(pinnedColumnValue(log, pinnedColumnOf("http.route"))).toBe("/a")
		expect(pinnedColumnValue(log, pinnedColumnOf("resource.service.namespace"))).toBe("reef")
	})

	it("drops a column with an empty key and strips NUL", () => {
		const query = new URLSearchParams("columns=resource.&columns=http.route&columns=a%00b")
		expect(pinnedColumnsOf(query, [])).toEqual(["http.route", "ab"])
	})
})

describe("explorerStateOf", () => {
	it("upper-cases severities so `error` and `ERROR` are one level", () => {
		const { filters } = explorerStateOf(
			new URLSearchParams("severity=error&severity=ERROR&excludedSeverities=debug"),
		)
		expect(filters.severities).toEqual(["ERROR"])
		expect(filters.excludedSeverities).toEqual(["DEBUG"])
	})

	it("strips NUL from list params", () => {
		const { filters } = explorerStateOf(
			new URLSearchParams("service=a%00b&excludedServices=%00&env=prod"),
		)
		expect(filters.services).toEqual(["ab"])
		expect(filters.excludedServices).toBeUndefined()
		expect(filters.environments).toEqual(["prod"])
	})
})
