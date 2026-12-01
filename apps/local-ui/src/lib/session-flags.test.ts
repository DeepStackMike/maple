import { describe, expect, it } from "vitest"
import {
	mergeDeaths,
	screenshotLoadsInline,
	screenshotUrlOf,
	sessionFlagsFromParam,
	sessionFlagsOf,
	sessionFlagsToParam,
} from "./session-flags"
import { localSessionDurationMs, localSessionState, SESSION_IDLE_END_MS } from "./session-liveness"

const NOW = Date.parse("2026-12-01T12:00:00Z")

describe("session flags", () => {
	it("reads and writes the flags param, dropping unknown names", () => {
		expect(sessionFlagsFromParam("killed,nope,feedback")).toEqual(["feedback", "killed"])
		expect(sessionFlagsToParam(["crash", "bogus"])).toBe("crash")
		expect(sessionFlagsToParam([])).toBeNull()
	})

	it("combines transcript counts with exit-span kinds", () => {
		expect(sessionFlagsOf({ feedback: "1", crash: 0, killed: 0, replay: "" }, ["cpu_exception"])).toEqual(
			{
				feedback: true,
				crash: false,
				killed: true,
				replay: null,
			},
		)
		expect(sessionFlagsOf(undefined, ["js_fatal", "hang"]).crash).toBe(true)
	})

	it("merges a death's span with its transcript row, and keeps an unmatched row", () => {
		const out = mergeDeaths(
			[
				{
					sessionId: "S1",
					seq: 3,
					at: "2026-11-12 19:00:00",
					kind: "crash",
					message: "NativeExit: crash: SIGABRT",
				},
				{
					sessionId: "S2",
					seq: 9,
					at: "2026-11-13 10:00:00",
					kind: "unclean_exit",
					message: "NativeExit: unclean_exit: state active",
				},
			],
			[
				{
					service: "reef-mobile",
					environment: "production",
					kind: "crash",
					at: "2026-11-12 18:00:00",
					sessions: ["S1", "S5"],
					traceId: "t",
					version: "",
					attributes: { "reef.exit.signal": "SIGABRT" },
				},
			],
		)
		expect(out.map((d) => [d.kind, d.source, d.sessionId, d.seq])).toEqual([
			["unclean_exit", "transcript", "S2", 9],
			["crash", "span", "S1", 3],
		])
		expect(out[1]).toMatchObject({ summary: "crash: SIGABRT", alsoReportedIn: ["S5"] })
		expect(out[0]!.summary).toBe("unclean_exit: state active")
	})

	it("only links an https screenshot", () => {
		expect(screenshotUrlOf({ screenshot: "yes" })).toBeNull()
		expect(screenshotUrlOf({ screenshot_url: "https://r2.example/x.jpg" })).toBe(
			"https://r2.example/x.jpg",
		)
	})

	it("loads only known screenshot routes in the page", () => {
		const reef = "https://reef.sndng.co/api/admin/feedback/1b7e618b-57e3-4199-87f5-3c68cd8452aa/screenshot"
		expect(screenshotLoadsInline(reef)).toBe(true)
		for (const url of [
			"https://r2.example/x.jpg",
			"https://reef.sndng.co/api/admin/users/delete?id=1",
			"https://reef.sndng.co/api/admin/feedback/1b7e/screenshot?x=1",
			"https://reef.sndng.co.evil.example/api/admin/feedback/1b7e/screenshot",
			"https://evil.example/https://reef.sndng.co/api/admin/feedback/1b7e/screenshot",
		])
			expect(screenshotLoadsInline(url)).toBe(false)
	})
})

describe("the read-time idle rule", () => {
	const open = (lastMinutesAgo: number, lastEventMinutesAgo?: number) => ({
		status: "active",
		startTime: "2026-12-01 10:00:00",
		lastActivityAt: new Date(NOW - lastMinutesAgo * 60_000).toISOString(),
		lastEventAt:
			lastEventMinutesAgo === undefined
				? undefined
				: new Date(NOW - lastEventMinutesAgo * 60_000).toISOString(),
	})

	it("is live, then quiet, then ended at its last activity", () => {
		expect(localSessionState(open(1), NOW)).toBe("live")
		expect(localSessionState(open(20), NOW)).toBe("quiet")
		expect(localSessionState(open(SESSION_IDLE_END_MS / 60_000 + 1), NOW)).toBe("idle")
		// A later transcript row keeps it open: React Native's heartbeat lags.
		expect(localSessionState(open(90, 2), NOW)).toBe("live")
		expect(localSessionState({ ...open(1), status: "ended" }, NOW)).toBe("ended")
	})

	it("ends an idle session's duration at its last activity, transcript included", () => {
		expect(localSessionDurationMs(open(120, 100))).toBe(20 * 60_000)
	})
})
