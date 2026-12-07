// Harbr: the Logs page's explorer state in the URL hash, after upstream
// v0.6.3's logs explorer (`apps/local-ui/src/native/pages/logs/query.ts`).
//
// Includes keep the fork's original names, now repeatable (`service`,
// `severity`, `env`), so every link into the Logs page still opens on the same
// filter; exclusions, the where clause and pinned columns use upstream's names
// (`excludedServices`, `excludedSeverities`, `excludedDeploymentEnvs`,
// `whereClause`, `columns`), so a filtered link reads the same in both.

import { compileLogsWhereClause } from "@maple/query-engine/ch/harbr-logs-explorer"
import type { LogFacet, LogFilters } from "../hooks/use-local-logs"
import { ATTRS_PARAM } from "./log-attribute-filters"

export const WHERE_PARAM = "whereClause"
export const COLUMNS_PARAM = "columns"

/** Each facet's include and exclude param. */
export const FACET_PARAMS = {
	service: { include: "service", exclude: "excludedServices" },
	severity: { include: "severity", exclude: "excludedSeverities" },
	environment: { include: "env", exclude: "excludedDeploymentEnvs" },
} as const satisfies Record<LogFacet, { readonly include: string; readonly exclude: string }>

/** Every param the explorer's filters live in: what "Clear all" removes. */
export const FILTER_PARAMS: ReadonlyArray<string> = [
	...Object.values(FACET_PARAMS).flatMap(({ include, exclude }) => [include, exclude]),
	ATTRS_PARAM,
	WHERE_PARAM,
]

/** A repeated param's values, blanks and repeats dropped, in URL order. */
export function listParam(query: URLSearchParams, key: string): string[] {
	// NUL is dropped here (and again before SQL, in `logsExplorerQuery`):
	// effect-orm 0.5.0's string literal does not escape it.
	return [
		...new Set(
			query
				.getAll(key)
				.map((value) => value.replace(/\u0000/g, ""))
				.filter((value) => value !== ""),
		),
	]
}

/** Severity facet values, upper-cased: `severity=error` and `severity=ERROR` are one level. */
const upperList = (values: string[] | undefined) =>
	values === undefined ? undefined : [...new Set(values.map((value) => value.trim().toUpperCase()))]

const orUndefined = (values: string[]) => (values.length > 0 ? values : undefined)

export interface ExplorerState {
	readonly filters: LogFilters
	/** The clause as written, valid or not: what the editor shows. */
	readonly whereText: string
	/** Why the clause is not applied; `null` when it is (or there is none). */
	readonly whereError: string | null
}

/**
 * The Logs page's filters from its URL. A where clause that does not compile
 * is left out of the filters (the list stays as it was) and its error comes
 * back to be shown beside it.
 */
export function explorerStateOf(query: URLSearchParams): ExplorerState {
	const list = (key: string) => orUndefined(listParam(query, key))
	const whereText = query.get(WHERE_PARAM) ?? ""
	const compiled = compileLogsWhereClause(whereText)
	return {
		filters: {
			services: list(FACET_PARAMS.service.include),
			excludedServices: list(FACET_PARAMS.service.exclude),
			severities: upperList(list(FACET_PARAMS.severity.include)),
			excludedSeverities: upperList(list(FACET_PARAMS.severity.exclude)),
			environments: list(FACET_PARAMS.environment.include),
			excludedEnvironments: list(FACET_PARAMS.environment.exclude),
			search: query.get("q") || undefined,
			attrs: list(ATTRS_PARAM),
			where: compiled.ok && whereText.trim() !== "" ? whereText.trim() : undefined,
		},
		whereText,
		whereError: compiled.ok ? null : compiled.error,
	}
}

/** How many filters narrow the list: each facet value, attribute chip and an applied clause. */
export function activeFilterCount(filters: LogFilters): number {
	const count = (values: ReadonlyArray<string> | undefined) => values?.length ?? 0
	return (
		count(filters.services) +
		count(filters.excludedServices) +
		count(filters.severities) +
		count(filters.excludedSeverities) +
		count(filters.environments) +
		count(filters.excludedEnvironments) +
		count(filters.attrs) +
		(filters.where ? 1 : 0)
	)
}

// ---------------------------------------------------------------------------
// Pinned attribute columns
// ---------------------------------------------------------------------------

/** Pins remembered per browser, for a Logs URL that names none. */
export const COLUMNS_STORAGE_KEY = "harbr.logs.columns"
/** More would squeeze the message out of the row. */
export const MAX_PINNED_COLUMNS = 6

/** A pinned column: a log attribute, or a resource attribute as `resource.<key>`. */
export interface PinnedColumn {
	readonly id: string
	readonly source: "log" | "resource"
	readonly key: string
}

export const RESOURCE_COLUMN_PREFIX = "resource."

export function pinnedColumnOf(id: string): PinnedColumn {
	return id.startsWith(RESOURCE_COLUMN_PREFIX)
		? { id, source: "resource", key: id.slice(RESOURCE_COLUMN_PREFIX.length) }
		: { id, source: "log", key: id }
}

export function columnIdOf(source: "log" | "resource", key: string): string {
	return source === "resource" ? `${RESOURCE_COLUMN_PREFIX}${key}` : key
}

/** A pinned column's value in a log row; `""` when the log has none. */
export function pinnedColumnValue(
	log: {
		readonly logAttributes: Record<string, string>
		readonly resourceAttributes: Record<string, string>
	},
	column: PinnedColumn,
): string {
	const map = column.source === "resource" ? log.resourceAttributes : log.logAttributes
	// Own keys only: `columns=toString` must not read `Object.prototype.toString`.
	return Object.hasOwn(map, column.key) ? (map[column.key] ?? "") : ""
}

const sanitizeColumns = (values: ReadonlyArray<unknown>): string[] =>
	[
		...new Set(
			values.filter(
				(value): value is string =>
					typeof value === "string" &&
					value.length <= 200 &&
					!value.includes("\u0000") &&
					pinnedColumnOf(value).key !== "",
			),
		),
	].slice(0, MAX_PINNED_COLUMNS)

/** Pins in the browser, else none. Never throws: storage can be blocked. */
export function storedColumns(storage: Pick<Storage, "getItem"> | undefined): string[] {
	try {
		const raw = storage?.getItem(COLUMNS_STORAGE_KEY)
		const parsed: unknown = raw ? JSON.parse(raw) : []
		return Array.isArray(parsed) ? sanitizeColumns(parsed) : []
	} catch {
		return []
	}
}

export function storeColumns(storage: Pick<Storage, "setItem"> | undefined, columns: ReadonlyArray<string>) {
	try {
		storage?.setItem(COLUMNS_STORAGE_KEY, JSON.stringify(sanitizeColumns(columns)))
	} catch {
		// Pins still ride in the URL.
	}
}

/**
 * The pinned columns: the URL's when it names any (a shared link shows what
 * its sender pinned), else the browser's own.
 */
export function pinnedColumnsOf(query: URLSearchParams, stored: ReadonlyArray<string>): string[] {
	const fromUrl = listParam(query, COLUMNS_PARAM)
	return sanitizeColumns(fromUrl.length > 0 ? fromUrl : stored)
}

/** The pins with one column added (at the end) or removed. */
export function togglePinnedColumn(columns: ReadonlyArray<string>, id: string): string[] {
	return columns.includes(id)
		? columns.filter((column) => column !== id)
		: sanitizeColumns([...columns, id])
}

/** Attribute keys seen on the loaded rows, most frequent first: what can be pinned. */
export function pinnableColumns(
	rows: ReadonlyArray<{
		readonly logAttributes: Record<string, string>
		readonly resourceAttributes: Record<string, string>
	}>,
): Array<{ id: string; count: number }> {
	const counts = new Map<string, number>()
	for (const row of rows) {
		for (const key of Object.keys(row.logAttributes)) counts.set(key, (counts.get(key) ?? 0) + 1)
		for (const key of Object.keys(row.resourceAttributes)) {
			const id = columnIdOf("resource", key)
			counts.set(id, (counts.get(id) ?? 0) + 1)
		}
	}
	return [...counts]
		.map(([id, count]) => ({ id, count }))
		.sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
}
