// Folding runs of low-signal sessions in the list. Mirrors the hosted app's
// `apps/web/src/components/replays/session-list-items.ts`.

import { isLocalSessionLive, type LocalSessionTimes } from "./session-liveness"
import { SESSION_TAG_LABELS, noiseTierOf, type SessionTag } from "./session-tags"

interface ListableSession extends LocalSessionTimes {
	readonly sessionId: string
	readonly errorCount: number
	readonly tags: ReadonlyArray<SessionTag>
}

export type SessionListItem<S extends ListableSession> =
	| { readonly kind: "session"; readonly session: S; readonly lowSignal: boolean }
	| {
			readonly kind: "quiet"
			/** The run's first session id: stable while later pages extend the run. */
			readonly key: string
			readonly count: number
			readonly summary: string
			/** Sessions per tier in the run, most common first. */
			readonly tiers: ReadonlyArray<{ readonly tag: SessionTag; readonly count: number }>
			readonly expanded: boolean
	  }

/**
 * A session you can skip: a noise tier with no errors that is not happening right
 * now. An errored bot or a live bounce still gets its own row.
 */
export const isLowSignal = (session: ListableSession, nowMs: number): boolean =>
	noiseTierOf(session.tags) !== undefined && session.errorCount === 0 && !isLocalSessionLive(session, nowMs)

const tiersOf = (sessions: ReadonlyArray<ListableSession>) => {
	const counts = new Map<SessionTag, number>()
	for (const session of sessions) {
		const tier = noiseTierOf(session.tags)
		if (tier !== undefined) counts.set(tier, (counts.get(tier) ?? 0) + 1)
	}
	return [...counts].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }))
}

const summarize = (tiers: ReadonlyArray<{ readonly tag: SessionTag; readonly count: number }>) =>
	tiers
		.map(({ tag, count }) => `${count} ${SESSION_TAG_LABELS[tag].toLowerCase()}${count === 1 ? "" : "s"}`)
		.join(" · ")

/**
 * The rows the list renders. With `collapse`, each run of two or more adjacent
 * low-signal sessions folds into one summary row, followed by its sessions when
 * the run's key is in `expanded`. A lone one stays a (dimmed) row of its own.
 */
export function sessionListItems<S extends ListableSession>(
	sessions: ReadonlyArray<S>,
	options: {
		readonly collapse: boolean
		readonly expanded: ReadonlySet<string>
		readonly nowMs: number
		/** Sessions never folded or dimmed, whatever their tier (Harbr: flagged ones). */
		readonly keep?: (session: S) => boolean
	},
): Array<SessionListItem<S>> {
	const items: Array<SessionListItem<S>> = []
	let run: Array<S> = []

	const flush = () => {
		if (run.length === 1) items.push({ kind: "session", session: run[0]!, lowSignal: true })
		if (run.length > 1) {
			const key = run[0]!.sessionId
			const expanded = options.expanded.has(key)
			const tiers = tiersOf(run)
			items.push({ kind: "quiet", key, count: run.length, summary: summarize(tiers), tiers, expanded })
			if (expanded) for (const session of run) items.push({ kind: "session", session, lowSignal: true })
		}
		run = []
	}

	for (const session of sessions) {
		const lowSignal = isLowSignal(session, options.nowMs) && !(options.keep?.(session) ?? false)
		if (options.collapse && lowSignal) {
			run.push(session)
			continue
		}
		flush()
		items.push({ kind: "session", session, lowSignal })
	}
	flush()
	return items
}
