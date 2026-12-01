import { describe, expect, it } from "@effect/vitest"
import { compileUnsafe, compileUnionUnsafe } from "@maple-dev/effect-orm/clickhouse"
import { OrgId } from "@maple/domain"
import {
	reportEventsQuery,
	reportSessionsQuery,
	reportSpansQuery,
	sessionExitKindsQuery,
	sessionFlagMarksQuery,
} from "./session-flags"
import { sessionFlagFacetsQuery, sessionReplaysFacetsQuery, sessionReplaysListQuery } from "./session-replays"

const params = {
	orgId: OrgId.make("local"),
	startTime: "2026-11-01 00:00:00",
	endTime: "2026-12-01 00:00:00",
}
// Maple's query guard refuses table functions, and the UI proxy only passes one read-only statement.
const GUARD = /\b(?:file|url|s3|remote|input|format|hdfs|mysql|postgresql)\s*\(|;/i

describe("session flags", () => {
	it("filters the list by any of the selected flags, through SessionId semi-joins", () => {
		const { sql } = compileUnsafe(sessionReplaysListQuery({ flags: ["crash", "feedback"] }), params)
		expect(sql).toContain("match(Message, '^NativeExit: crash(:|$)')")
		expect(sql).toContain("Message = 'feedback.report'")
		// Crash also reads exit spans, a week before the window.
		expect(sql).toContain("SpanAttributes['session.id']")
		expect(sql).toContain("'app.diagnostic', 'app.unclean_exit', 'app.js_error'")
		expect(GUARD.test(sql)).toBe(false)
		expect(compileUnsafe(sessionReplaysListQuery({}), params).sql).not.toContain("feedback.report")
	})

	it("counts each flag under every other filter, without the flag selection", () => {
		const { sql } = compileUnionUnsafe(
			sessionFlagFacetsQuery({ flags: ["killed"], services: ["reef-mobile"] }),
			params,
		)
		for (const flag of ["feedback", "crash", "killed", "replay"])
			expect(sql).toContain(`'${flag}' AS name`)
		expect(sql).toContain("'flag' AS facetType")
		expect(sql).toContain("'reef-mobile'")
		expect(GUARD.test(sql)).toBe(false)
		// The ordinary facets read no session_events unless a flag filter is set.
		expect(compileUnionUnsafe(sessionReplaysFacetsQuery({}), params).sql).not.toContain("session_events")
		expect(compileUnionUnsafe(sessionReplaysFacetsQuery({ flags: ["feedback"] }), params).sql).toContain(
			"feedback.report",
		)
	})

	it("reads a page's marks, exit kinds and the Reports page as plain SELECTs", () => {
		const ids = ["S1", "it's"]
		const sqls = [
			compileUnsafe(sessionFlagMarksQuery(ids), params).sql,
			compileUnsafe(sessionExitKindsQuery(ids), params).sql,
			compileUnsafe(reportEventsQuery({ services: ["reef-mobile"], internalTraffic: "hide" }), params)
				.sql,
			compileUnsafe(reportSpansQuery({ services: ["reef-mobile"] }), params).sql,
			compileUnsafe(reportSessionsQuery(ids), params).sql,
		]
		for (const sql of sqls) {
			expect(sql.trimStart()).toMatch(/^(SELECT|WITH)\b/)
			expect(GUARD.test(sql)).toBe(false)
			if (process.env.PRINT_SQL) console.log(sql)
		}
		expect(sqls[0]).toContain("'it\\'s'")
		expect(compileUnsafe(sessionFlagMarksQuery([]), params).sql).toContain("WHERE")
	})
})
