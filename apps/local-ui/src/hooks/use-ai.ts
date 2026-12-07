// Data for the AI page (Harbr's fork).
//
// Every query is keyed on the header's environment and project, the page's
// filters and the window (`boundsKey` last, as `windowed` requires). They wait
// for the header's project to resolve, so a page never flashes another
// project's calls.

import { skipToken, useInfiniteQuery, useQuery, type QueryKey } from "@tanstack/react-query"
import { Effect, Schema } from "effect"
import { runLocalQuery } from "@maple/query-engine/local"
import {
	aiBreakdownQuery,
	aiCallsQuery,
	aiSessionCallsQuery,
	aiSessionsQuery,
	aiSummaryQuery,
	type AiCallCursor,
	type AiCallKind,
	type AiCallRow,
	type AiQuery,
	type AiScope,
	type AiSessionRow,
} from "@maple/query-engine/ch/harbr-ai"
import { AI_PAGE_SIZE, splitPage, type AiFilters } from "../lib/ai-page"
import { localApiBase } from "../lib/constants"
import { projectKey, scopedPlaceholder, scopedQueryFn, type ProjectScope } from "../lib/project-scope"
import { boundsKey, noCursor } from "../lib/query"
import { windowed } from "../lib/query-cache"
import type { TimeBounds } from "../lib/time"

/** Run one of the page's statements and decode its rows. */
export async function runAiQuery<A>(query: AiQuery<A>, signal?: AbortSignal): Promise<ReadonlyArray<A>> {
	const rows = await runLocalQuery(query.sql, localApiBase(), signal)
	return Effect.runPromise(Schema.decodeUnknownEffect(Schema.Array(query.rowSchema))(rows))
}

export interface AiContext {
	readonly bounds: TimeBounds
	readonly environment: string | undefined
	readonly project: ProjectScope
	readonly filters: AiFilters
}

function aiScope(ctx: AiContext): AiScope {
	return {
		startTime: ctx.bounds.startTime,
		endTime: ctx.bounds.endTime,
		environment: ctx.environment,
		services: ctx.project.services,
		...ctx.filters,
	}
}

const keyOf = (ctx: AiContext) => [ctx.environment ?? null, projectKey(ctx.project), ctx.filters] as const

/** The KPI strip. */
export function useAiSummary(ctx: AiContext) {
	return useQuery({
		...windowed(["local", "ai", "summary", ...keyOf(ctx), boundsKey(ctx.bounds)]),
		placeholderData: scopedPlaceholder(ctx.project),
		queryFn: scopedQueryFn(ctx.project, async ({ signal }) => {
			const rows = await runAiQuery(aiSummaryQuery(aiScope(ctx)), signal)
			return rows[0] ?? null
		}),
	})
}

/** By service, by agent and by model, fetched together. */
export function useAiBreakdowns(ctx: AiContext) {
	return useQuery({
		...windowed(["local", "ai", "breakdowns", ...keyOf(ctx), boundsKey(ctx.bounds)]),
		placeholderData: scopedPlaceholder(ctx.project),
		queryFn: scopedQueryFn(ctx.project, async ({ signal }) => {
			const scope = aiScope(ctx)
			const [service, agent, model] = await Promise.all([
				runAiQuery(aiBreakdownQuery(scope, "service"), signal),
				runAiQuery(aiBreakdownQuery(scope, "agent"), signal),
				runAiQuery(aiBreakdownQuery(scope, "model"), signal),
			])
			return { service, agent, model }
		}),
	})
}

interface CallsPage {
	readonly rows: ReadonlyArray<AiCallRow>
	readonly next: AiCallCursor | undefined
}

/** Calls newest first, a page at a time (keyset on Timestamp, SpanId). */
export function useAiCalls(ctx: AiContext, kind: AiCallKind, search: string) {
	return useInfiniteQuery({
		...windowed(["local", "ai", "calls", ...keyOf(ctx), kind, search, boundsKey(ctx.bounds)]),
		initialPageParam: noCursor<AiCallCursor>(),
		placeholderData: scopedPlaceholder(ctx.project),
		getNextPageParam: (last: CallsPage) => last.next,
		queryFn: scopedQueryFn<CallsPage, QueryKey, AiCallCursor | undefined>(
			ctx.project,
			async ({ pageParam, signal }) => {
				const fetched = await runAiQuery(
					aiCallsQuery(aiScope(ctx), { kind, search, cursor: pageParam, limit: AI_PAGE_SIZE + 1 }),
					signal,
				)
				const { rows, hasMore } = splitPage(fetched)
				const last = rows.at(-1)
				return {
					rows,
					next: hasMore && last ? { timestamp: last.timestamp, spanId: last.spanId } : undefined,
				}
			},
		),
	})
}

interface SessionsPage {
	readonly rows: ReadonlyArray<AiSessionRow>
	readonly nextOffset: number | undefined
}

/** Sessions most recently active first, a page at a time. */
export function useAiSessions(ctx: AiContext, search: string) {
	return useInfiniteQuery({
		...windowed(["local", "ai", "sessions", ...keyOf(ctx), search, boundsKey(ctx.bounds)]),
		initialPageParam: 0,
		placeholderData: scopedPlaceholder(ctx.project),
		getNextPageParam: (last: SessionsPage) => last.nextOffset,
		queryFn: scopedQueryFn<SessionsPage, QueryKey, number>(ctx.project, async ({ pageParam, signal }) => {
			const fetched = await runAiQuery(
				aiSessionsQuery(aiScope(ctx), { search, offset: pageParam, limit: AI_PAGE_SIZE + 1 }),
				signal,
			)
			const { rows, hasMore } = splitPage(fetched)
			return { rows, nextOffset: hasMore ? pageParam + AI_PAGE_SIZE : undefined }
		}),
	})
}

/** One session's LLM and tool calls in order, over the page's window. */
export function useAiSessionCalls(bounds: TimeBounds, sessionId: string | undefined) {
	return useQuery({
		...windowed(["local", "ai", "session-calls", sessionId ?? null, boundsKey(bounds)]),
		placeholderData: undefined,
		queryFn:
			sessionId !== undefined
				? ({ signal }) => runAiQuery(aiSessionCallsQuery(bounds, sessionId), signal)
				: skipToken,
	})
}
