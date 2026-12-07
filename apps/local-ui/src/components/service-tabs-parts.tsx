// Pieces the service page's API and Dependencies tabs share (Harbr's fork).

import type { ReactNode } from "react"
import { ChevronDownIcon, ChevronUpIcon } from "@maple/ui/components/icons"
import { TableHead } from "@maple/ui/components/ui/table"
import { formatErrorRate } from "@maple/ui/lib/format"
import { cn } from "@maple/ui/lib/utils"
import { mixShares, type SortSpec, type StatusMix } from "../lib/service-tabs"

/** A header cell that sorts its column; `aria-sort` says which way. */
export function SortHead<K extends string>({
	column,
	sort,
	onSort,
	children,
	align = "right",
	className,
}: {
	column: K
	sort: SortSpec<K>
	onSort: (column: K) => void
	children: ReactNode
	align?: "left" | "right"
	className?: string
}) {
	const active = sort.key === column
	return (
		<TableHead
			aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
			className={cn(align === "right" && "text-right", className)}
		>
			<button
				type="button"
				data-sort={column}
				onClick={() => onSort(column)}
				className={cn(
					"inline-flex items-center gap-1 hover:text-foreground",
					align === "right" && "flex-row-reverse",
					active && "text-foreground",
				)}
			>
				{children}
				<span className={cn("size-3", !active && "invisible")} aria-hidden>
					{sort.dir === "asc" ? (
						<ChevronUpIcon className="size-3" />
					) : (
						<ChevronDownIcon className="size-3" />
					)}
				</span>
			</button>
		</TableHead>
	)
}

const MIX_SEGMENTS = [
	{ key: "s2xx", label: "2xx", fill: "bg-severity-info" },
	{ key: "s3xx", label: "3xx", fill: "bg-severity-debug" },
	{ key: "s4xx", label: "4xx", fill: "bg-severity-warn" },
	{ key: "s5xx", label: "5xx", fill: "bg-severity-error" },
	{ key: "other", label: "other", fill: "bg-muted-foreground/50" },
] as const

/** 2xx / 3xx / 4xx / 5xx as one bar; an unknown mix is an empty track. */
export function StatusMixBar({ mix, className }: { mix: StatusMix | null; className?: string }) {
	const shares = mixShares(mix)
	const title = shares
		? MIX_SEGMENTS.filter((s) => shares[s.key] > 0)
				.map((s) => `${s.label} ${formatErrorRate(shares[s.key])}`)
				.join(" · ")
		: "No response status recorded for this endpoint in these hours"
	return (
		<div
			className={cn("flex h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-muted", className)}
			title={title}
			role="img"
			aria-label={title}
		>
			{shares
				? MIX_SEGMENTS.map((s) =>
						shares[s.key] > 0 ? (
							<div
								key={s.key}
								className={cn("h-full", s.fill)}
								style={{ width: `${shares[s.key] * 100}%` }}
							/>
						) : null,
					)
				: null}
		</div>
	)
}

export function StatusMixLegend({ mix }: { mix: StatusMix | null }) {
	const shares = mixShares(mix)
	return (
		<div
			className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"
			title="Responses by status class, from whole hours"
		>
			<span>Hourly:</span>
			{MIX_SEGMENTS.filter((s) => s.key !== "other" || (shares?.other ?? 0) > 0).map((s) => (
				<span key={s.key} className="inline-flex items-center gap-1.5">
					<span className={cn("size-2 rounded-full", s.fill)} aria-hidden />
					{s.label}
					{shares ? (
						<span className="tabular-nums text-foreground">{formatErrorRate(shares[s.key])}</span>
					) : null}
				</span>
			))}
		</div>
	)
}

export function Kpi({
	label,
	value,
	hint,
	valueClassName,
}: {
	label: string
	value: ReactNode
	hint?: string
	valueClassName?: string
}) {
	return (
		<div className="rounded-md border bg-card px-3 py-2" title={hint}>
			<div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
				{label}
			</div>
			<div className={cn("text-lg font-semibold tabular-nums", valueClassName)}>{value}</div>
		</div>
	)
}

/** A horizontal bar of `value` against `max`, for the small distributions in a detail. */
export function ShareBar({ value, max, className }: { value: number; max: number; className?: string }) {
	const pct = max > 0 ? Math.max(1, Math.min(100, (value / max) * 100)) : 0
	return (
		<div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
			<div
				className={cn("h-full rounded-full bg-primary/70", className)}
				style={{ width: `${pct}%` }}
			/>
		</div>
	)
}

export function SectionTitle({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
	return (
		<div className="flex flex-wrap items-baseline justify-between gap-2">
			<h3 className="text-sm font-medium">{children}</h3>
			{hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
		</div>
	)
}

export function MutedBox({ children }: { children: ReactNode }) {
	return (
		<div className="flex min-h-24 items-center justify-center rounded-md border px-4 py-6 text-center text-sm text-muted-foreground">
			{children}
		</div>
	)
}
