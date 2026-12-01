import { isSessionLive, sessionDurationMs, type SessionLiveness } from "@maple/ui/lib/replay-format"
import { parseClickHouseDateTime, type WarehouseTime } from "./time"

/** The session fields that decide live-ness, as the local queries decode them. */
export interface LocalSessionTimes {
	readonly status: string
	readonly startTime: WarehouseTime
	readonly lastActivityAt: WarehouseTime
	readonly durationMs?: number | null
	/**
	 * The newest transcript row (`sessionFlagMarksQuery`), when it has been read.
	 * React Native writes its heartbeat less often than its transcript, so this is
	 * often the later of the two.
	 */
	readonly lastEventAt?: WarehouseTime
}

/**
 * The read-time idle rule (Harbr). A session with no `ended` row and no activity
 * for this long is read as ended at its last activity. Nothing is written: the
 * sidecar's `maple_sessions` applies the same rule (session-ingest
 * `session-flags.ts`), and the apps' own `ended` rows always win.
 */
export const SESSION_IDLE_END_MS = 30 * 60_000

const maxMs = (...values: ReadonlyArray<WarehouseTime | undefined>): number | null => {
	let best: number | null = null
	for (const value of values) {
		const ms = value === undefined ? null : parseClickHouseDateTime(value)
		if (ms !== null && (best === null || ms > best)) best = ms
	}
	return best
}

/** Start, heartbeat or transcript, whichever is latest. */
export function lastActivityMs(session: LocalSessionTimes): number | null {
	return maxMs(session.startTime, session.lastActivityAt, session.lastEventAt)
}

const isoOrNull = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString())

const toLiveness = (session: LocalSessionTimes): SessionLiveness => ({
	status: session.status,
	lastActivityAt: isoOrNull(lastActivityMs(session)),
	startTime: isoOrNull(parseClickHouseDateTime(session.startTime)) ?? "",
	durationMs: session.durationMs,
})

/**
 * Live by the shared heartbeat window, not `status === "active"`: a tab that dies
 * never writes its end row, so status alone keeps it "active" for its whole retention.
 */
export function isLocalSessionLive(session: LocalSessionTimes, nowMs = Date.now()): boolean {
	return isSessionLive(toLiveness(session), nowMs)
}

/** Stored duration, or start to last activity for sessions that never wrote an end row. */
export function localSessionDurationMs(session: LocalSessionTimes): number | null {
	return sessionDurationMs(toLiveness(session))
}

/**
 * - `live`: active within the live window (five minutes);
 * - `quiet`: no `ended` row, quiet for under {@link SESSION_IDLE_END_MS};
 * - `ended`: the app wrote its `ended` row;
 * - `idle`: no `ended` row and idle past {@link SESSION_IDLE_END_MS}, so read as ended.
 */
export type LocalSessionState = "live" | "quiet" | "ended" | "idle"

export function localSessionState(session: LocalSessionTimes, nowMs = Date.now()): LocalSessionState {
	if (session.status !== "active") return "ended"
	if (isLocalSessionLive(session, nowMs)) return "live"
	const last = lastActivityMs(session)
	return last !== null && nowMs - last <= SESSION_IDLE_END_MS ? "quiet" : "idle"
}

/** True while the session can still change state, so a clock is worth running. */
export const sessionCanChange = (session: LocalSessionTimes, nowMs = Date.now()): boolean => {
	const state = localSessionState(session, nowMs)
	return state === "live" || state === "quiet"
}
