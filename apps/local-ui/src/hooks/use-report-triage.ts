// Triage state of the Reports page's items (Harbr): new, seen or done, a note,
// and who changed it last. It is not telemetry, so it never goes through
// `/local/query`: the dashboard's own server (`maple-ui/server.ts`,
// `/api/triage`) checks the Logto gate and hands it to the ingest sidecar, which
// keeps it and shows the same state to agents through `maple_reports`.

import { useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { localApiBase } from "../lib/constants"
import type { TriageStatus } from "../lib/triage-keys"

export interface TriageChange {
	readonly at: string
	readonly by: string
	readonly status: TriageStatus
	/** Whether this change rewrote the note. */
	readonly note: boolean
}

export interface TriageState {
	readonly status: TriageStatus
	readonly note: string
	readonly updatedBy: string
	readonly updatedAt: string
	readonly history: ReadonlyArray<TriageChange>
}

interface TriageLookup {
	readonly me: string
	readonly items: Readonly<Record<string, TriageState>>
}

export interface ReportTriage {
	/** An item's state; `undefined` is new, never touched. */
	readonly stateOf: (key: string) => TriageState | undefined
	/** The first lookup has not answered yet. */
	readonly loading: boolean
	/** Why triage cannot be read (and so not written) here, or null. */
	readonly unavailable: string | null
	/** Who a change will be recorded as. */
	readonly me: string | null
	/** Keys with a change on its way to the server. */
	readonly saving: ReadonlySet<string>
	/** Shows at once, and goes back if the server refuses; rejects with the reason. */
	readonly set: (
		key: string,
		change: { readonly status?: TriageStatus; readonly note?: string },
	) => Promise<TriageState>
}

/** Keys per lookup request. The page loads up to a few thousand items. */
const LOOKUP_CHUNK = 1000

async function triageRequest<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
	let response: Response
	try {
		response = await fetch(`${localApiBase()}${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
			signal,
		})
	} catch (cause) {
		if (signal?.aborted) throw cause
		throw new Error("the dashboard's server did not answer", { cause })
	}
	const parsed: unknown = await response.json().catch(() => null)
	if (!response.ok) {
		const failure = (parsed ?? {}) as { error?: unknown; problems?: unknown }
		const problems = Array.isArray(failure.problems) ? failure.problems.join("; ") : ""
		const error = typeof failure.error === "string" ? failure.error : ""
		throw new Error(problems || error || `the server answered ${response.status}`)
	}
	return parsed as T
}

export function useReportTriage(keys: ReadonlyArray<string>): ReportTriage {
	const sorted = [...new Set(keys)].sort()
	const queryKey = ["local", "report-triage", sorted.join("\n")]
	const client = useQueryClient()
	const lookup = useQuery<TriageLookup>({
		queryKey,
		enabled: sorted.length > 0,
		staleTime: 15_000,
		retry: false,
		placeholderData: (previous) => previous,
		queryFn: async ({ signal }) => {
			const chunks: Array<Array<string>> = []
			for (let at = 0; at < sorted.length; at += LOOKUP_CHUNK)
				chunks.push(sorted.slice(at, at + LOOKUP_CHUNK))
			const answers = await Promise.all(
				chunks.map((chunk) =>
					triageRequest<TriageLookup>("/api/triage/lookup", { keys: chunk }, signal),
				),
			)
			return {
				me: answers[0]?.me ?? "",
				items: Object.assign({}, ...answers.map((answer) => answer.items)),
			}
		},
	})

	// A change shows before the server has it. Its entry stays until the answer is in the
	// lookup's own data (or the refusal has come back), so a refusal is a plain rollback.
	const [optimistic, setOptimistic] = useState<ReadonlyMap<string, { state: TriageState; op: number }>>(
		() => new Map(),
	)
	const ops = useRef(0)
	const latestKey = useRef(queryKey)
	latestKey.current = queryKey

	const stateOf = (key: string): TriageState | undefined =>
		optimistic.get(key)?.state ?? lookup.data?.items[key]

	const settle = (key: string, op: number) =>
		setOptimistic((current) => {
			if (current.get(key)?.op !== op) return current
			const next = new Map(current)
			next.delete(key)
			return next
		})

	return {
		stateOf,
		loading: sorted.length > 0 && lookup.data === undefined && lookup.isPending,
		unavailable: lookup.isError && lookup.data === undefined ? lookup.error.message : null,
		me: lookup.data?.me || null,
		saving: new Set(optimistic.keys()),
		set: async (key, change) => {
			const before = stateOf(key)
			const op = ++ops.current
			const state: TriageState = {
				status: change.status ?? before?.status ?? "new",
				note: change.note ?? before?.note ?? "",
				updatedBy: lookup.data?.me || "you",
				updatedAt: new Date().toISOString(),
				history: before?.history ?? [],
			}
			setOptimistic((current) => new Map(current).set(key, { state, op }))
			try {
				const saved = await triageRequest<{ item: TriageState }>("/api/triage", { key, ...change })
				client.setQueryData<TriageLookup>(latestKey.current, (data) =>
					data ? { ...data, items: { ...data.items, [key]: saved.item } } : data,
				)
				return saved.item
			} finally {
				settle(key, op)
			}
		},
	}
}
