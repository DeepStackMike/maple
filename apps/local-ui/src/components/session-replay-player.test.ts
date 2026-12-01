import { describe, expect, it } from "vitest"
import { emptyReplayMessage, replayModeOf } from "./session-replay-player"

describe("a session with no recording to play", () => {
	it("reads the replay mode from the resource attributes", () => {
		expect(replayModeOf(JSON.stringify({ "maple.session.replay_mode": "buffer" }))).toBe("buffer")
		expect(replayModeOf(JSON.stringify({}))).toBeUndefined()
		expect(replayModeOf("not json")).toBeUndefined()
		expect(replayModeOf(undefined)).toBeUndefined()
	})

	it("says a discarded buffer is by design, live or ended", () => {
		expect(emptyReplayMessage({ recorded: false, mode: "buffer", active: false })).toMatch(/deleted after two minutes, as designed/)
		expect(emptyReplayMessage({ recorded: true, mode: "buffer", active: true })).toMatch(/kept only if an error or a feedback report/)
	})

	it("keeps the old messages outside buffer mode", () => {
		expect(emptyReplayMessage({ recorded: false, mode: undefined, active: false })).toMatch(/^Not recorded/)
		expect(emptyReplayMessage({ recorded: true, mode: "record", active: true })).toMatch(/^No replay chunks stored yet/)
		expect(emptyReplayMessage({ recorded: undefined, mode: undefined, active: false })).toBe("No replay chunks stored for this session.")
	})
})
