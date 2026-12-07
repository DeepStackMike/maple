// Harbr: the Logs page's where-clause bar and pinned-column picker, after
// upstream v0.6.3's logs explorer (advanced filter and stream columns).

import { useMemo, useState, type ReactNode } from "react"
import { compileLogsWhereClause } from "@maple/query-engine/ch/harbr-logs-explorer"
import { Button } from "@maple/ui/components/ui/button"
import { Checkbox } from "@maple/ui/components/ui/checkbox"
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "@maple/ui/components/ui/popover"
import { CodeIcon, XmarkIcon } from "@maple/ui/components/icons"
import { cn } from "@maple/ui/lib/utils"
import { MAX_PINNED_COLUMNS, pinnedColumnOf } from "../lib/logs-explorer"

const WHERE_EXAMPLE = "http.status_code >= 500 and service = reef-api"

/**
 * The where clause as an editable line. Enter applies it; a clause that does
 * not compile is never applied, and the reason shows under the field. The
 * applied clause (from the URL) re-seeds the field when it changes elsewhere.
 */
export function WhereClauseBar({
	value,
	error,
	onApply,
	trailing,
}: {
	/** Controls after Apply (the column picker, in list mode). */
	trailing?: ReactNode
	/** The clause in the URL, valid or not. */
	value: string
	/** Why the URL's clause is not applied. */
	error: string | null
	onApply: (clause: string | null) => void
}) {
	const [draft, setDraft] = useState(value)
	const [lastValue, setLastValue] = useState(value)
	const [draftError, setDraftError] = useState<string | null>(null)
	if (value !== lastValue) {
		setLastValue(value)
		setDraft(value)
		setDraftError(null)
	}
	const shownError = draftError ?? (draft === value ? error : null)

	const apply = () => {
		const text = draft.trim()
		if (text === "") {
			setDraftError(null)
			onApply(null)
			return
		}
		const compiled = compileLogsWhereClause(text)
		if (!compiled.ok) {
			setDraftError(compiled.error)
			return
		}
		setDraftError(null)
		onApply(text)
	}

	return (
		<div className="shrink-0 border-b px-4 py-1.5">
			<form
				className="flex min-w-0 items-center gap-2"
				onSubmit={(event) => {
					event.preventDefault()
					apply()
				}}
			>
				<label
					htmlFor="logs-where-clause"
					className="shrink-0 font-mono text-[11px] font-semibold tracking-wide text-muted-foreground uppercase"
				>
					Where
				</label>
				<input
					id="logs-where-clause"
					data-testid="logs-where-clause"
					value={draft}
					spellCheck={false}
					autoComplete="off"
					onChange={(event) => {
						setDraft(event.target.value)
						if (draftError) setDraftError(null)
					}}
					onKeyDown={(event) => {
						if (event.key === "Escape") {
							setDraft(value)
							setDraftError(null)
							event.currentTarget.blur()
						}
					}}
					placeholder={WHERE_EXAMPLE}
					aria-invalid={shownError ? true : undefined}
					aria-describedby={shownError ? "logs-where-clause-error" : undefined}
					className={cn(
						"h-7 min-w-0 flex-1 rounded-md border bg-background px-2 font-mono text-xs outline-none",
						"placeholder:text-muted-foreground/60 focus-visible:ring-1 focus-visible:ring-ring",
						shownError && "border-destructive/60",
					)}
				/>
				{value !== "" || draft !== "" ? (
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label="Clear the where clause"
						onClick={() => {
							setDraft("")
							setDraftError(null)
							onApply(null)
						}}
					>
						<XmarkIcon size={12} />
					</Button>
				) : null}
				<Button type="submit" variant="outline" size="xs" className="shrink-0">
					Apply
				</Button>
				{trailing}
			</form>
			{shownError ? (
				<p
					id="logs-where-clause-error"
					role="alert"
					data-testid="logs-where-clause-error"
					className="mt-1 text-[11px] break-words text-destructive"
				>
					{shownError} Not applied.
				</p>
			) : null}
		</div>
	)
}

/**
 * Pick log attributes to show as columns. Offers the keys on the loaded rows,
 * most common first, plus whatever is already pinned.
 */
export function ColumnsPicker({
	pinned,
	available,
	onToggle,
	onClear,
}: {
	pinned: ReadonlyArray<string>
	available: ReadonlyArray<{ id: string; count: number }>
	onToggle: (id: string) => void
	onClear: () => void
}) {
	const [open, setOpen] = useState(false)
	const [filter, setFilter] = useState("")
	const options = useMemo(() => {
		const seen = new Set(available.map((option) => option.id))
		const all = [...pinned.filter((id) => !seen.has(id)).map((id) => ({ id, count: 0 })), ...available]
		const needle = filter.trim().toLowerCase()
		return (needle ? all.filter((option) => option.id.toLowerCase().includes(needle)) : all).slice(0, 80)
	}, [available, pinned, filter])
	const full = pinned.length >= MAX_PINNED_COLUMNS

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				render={
					<Button
						variant="outline"
						size="xs"
						className="shrink-0 gap-1"
						data-testid="logs-columns-button"
						aria-label="Pin attribute columns"
					>
						<CodeIcon size={12} />
						<span className="hidden sm:inline">Columns</span>
						{pinned.length > 0 ? (
							<span className="rounded bg-muted px-1 font-mono text-[10px] tabular-nums">
								{pinned.length}
							</span>
						) : null}
					</Button>
				}
			/>
			<PopoverPopup align="end" className="w-[min(20rem,calc(100vw-2rem))] p-0">
				{open ? (
					<div className="flex max-h-[60vh] flex-col" data-testid="logs-columns-popup">
						<div className="flex items-center gap-2 border-b px-3 py-2">
							<PopoverTitle className="text-xs font-semibold">
								Pin attribute columns
							</PopoverTitle>
							{pinned.length > 0 ? (
								<button
									type="button"
									className="ml-auto text-[11px] text-muted-foreground hover:text-foreground"
									onClick={onClear}
								>
									Unpin all
								</button>
							) : null}
						</div>
						<div className="border-b px-3 py-2">
							<input
								value={filter}
								onChange={(event) => setFilter(event.target.value)}
								placeholder="Find an attribute…"
								aria-label="Find an attribute"
								className="h-7 w-full rounded-md border bg-background px-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
							/>
						</div>
						<div className="min-h-0 flex-1 overflow-y-auto py-1">
							{options.length === 0 ? (
								<p className="px-3 py-2 text-xs text-muted-foreground">
									No attributes on the loaded logs.
								</p>
							) : (
								options.map((option) => {
									const checked = pinned.includes(option.id)
									const column = pinnedColumnOf(option.id)
									return (
										<label
											key={option.id}
											className={cn(
												"flex cursor-pointer items-center gap-2 px-3 py-1 text-xs hover:bg-muted/50",
												!checked && full && "cursor-not-allowed opacity-50",
											)}
										>
											<Checkbox
												checked={checked}
												disabled={!checked && full}
												onCheckedChange={() => onToggle(option.id)}
												aria-label={`Pin ${option.id}`}
											/>
											<span
												className="min-w-0 flex-1 truncate font-mono"
												title={option.id}
											>
												{column.key}
											</span>
											{column.source === "resource" ? (
												<span className="shrink-0 text-[10px] text-muted-foreground">
													resource
												</span>
											) : null}
											{option.count > 0 ? (
												<span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
													{option.count}
												</span>
											) : null}
										</label>
									)
								})
							)}
						</div>
						{full ? (
							<p className="border-t px-3 py-1.5 text-[11px] text-muted-foreground">
								At most {MAX_PINNED_COLUMNS} columns.
							</p>
						) : null}
					</div>
				) : null}
			</PopoverPopup>
		</Popover>
	)
}
