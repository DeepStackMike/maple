// Local bindings for the shared @maple/ui toolbar family: refresh moves the
// view's time window (or refetches when it is already current), and the range
// select is bound to local mode's presets.

import { useCallback, useId, useRef, useState, type ComponentProps } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Checkbox } from "@maple/ui/components/ui/checkbox"
import { Label } from "@maple/ui/components/ui/label"
import { NativeSelect, NativeSelectOption } from "@maple/ui/components/ui/native-select"
import {
	RefreshButton as SharedRefreshButton,
	TimeRangeSelect as SharedTimeRangeSelect,
	ToolbarSearch as SharedToolbarSearch,
} from "@maple/ui/components/toolbar"
import { Popover, PopoverPopup } from "@maple/ui/components/ui/popover"
import {
	CUSTOM_RANGE_OPTION,
	DEFAULT_RANGE,
	formatAbsoluteRange,
	parseCustomRange,
	TIME_RANGES,
} from "../lib/time"
import { CustomRangePanel } from "./custom-range-popover"
import { cn } from "@maple/ui/lib/utils"
import { useNewDataSince } from "../hooks/use-local-server-status"
import { INTERNAL_TRAFFIC_MODES, type InternalTrafficMode } from "../lib/internal-traffic"

export { Toolbar, ToolbarStat, ToolbarStats } from "@maple/ui/components/toolbar"

/**
 * Harbr: the shared toolbar search, marked as the page's search box so `/`
 * focuses it (lib/focus-search.ts). `display: contents`, so the wrapper adds
 * no box and the input keeps its place in the toolbar's flex row.
 */
export function ToolbarSearch(props: ComponentProps<typeof SharedToolbarSearch>) {
	return (
		<span data-page-search="" className="contents">
			<SharedToolbarSearch {...props} />
		</span>
	)
}

/**
 * Manual reload for the active view. With a time window, refresh re-anchors it
 * to now (new query keys, so each query runs once); when the anchor is already
 * current it refetches the mounted `["local", ...]` queries instead. `since`
 * (the main query's `dataUpdatedAt`) turns on a "new data" hint once the
 * server has accepted telemetry after that.
 */
export function RefreshButton({
	className,
	advance,
	since = 0,
}: {
	className?: string
	advance?: () => boolean
	since?: number
}) {
	const queryClient = useQueryClient()
	const hasNewData = useNewDataSince(since)
	const onRefresh = useCallback((): Promise<void> => {
		if (advance?.()) return Promise.resolve()
		return queryClient.invalidateQueries({ queryKey: ["local"], refetchType: "active" })
	}, [advance, queryClient])

	return (
		<span className={cn("flex items-center gap-1", className)}>
			{hasNewData ? (
				<button
					type="button"
					onClick={() => void onRefresh()}
					className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs font-medium whitespace-nowrap text-primary transition-colors hover:bg-primary/15"
				>
					<span className="size-1.5 rounded-full bg-primary" />
					New data
				</button>
			) : null}
			<SharedRefreshButton onRefresh={onRefresh} />
		</span>
	)
}

const RANGE_LABELS: Record<string, string> = {
	"5m": "Last 5 minutes",
	"15m": "Last 15 minutes",
	"30m": "Last 30 minutes",
	"1h": "Last 1 hour",
	"6h": "Last 6 hours",
	"12h": "Last 12 hours",
	"24h": "Last 24 hours",
	"7d": "Last 7 days",
	"30d": "Last 30 days",
} satisfies Record<string, string>

/** What an unreadable range key resolves to — the same fallback `resolveRange` uses. */
const FALLBACK_RANGE_KEY = DEFAULT_RANGE

const RANGE_OPTIONS = TIME_RANGES.map((range) => ({
	key: range.key,
	label: RANGE_LABELS[range.key] ?? range.label,
}))

/**
 * The range control: the presets, plus a window the user names themselves.
 *
 * The custom window is a *value of the same `range` param*, not a second piece
 * of page state — so it lands in the URL the presets already live in, survives
 * a reload, travels down every link the views emit, and reaches the query
 * builders through the one `boundsForRange` call each hook already makes.
 *
 * Picking "Custom range…" opens the popover without committing anything: the
 * select is controlled, so it snaps back to the live window until Apply, and
 * Cancel leaves the page exactly as it was.
 */
export function TimeRangeSelect({ value, onChange }: { value: string; onChange: (next: string) => void }) {
	const [open, setOpen] = useState(false)
	const anchorRef = useRef<HTMLDivElement>(null)
	const custom = parseCustomRange(value)
	// A hand-edited or stale URL can carry a key that is neither. `resolveRange`
	// answers it with the default preset, so the control has to show that same
	// preset rather than whichever option a `<select>` with no match renders.
	const known = custom !== null || TIME_RANGES.some((r) => r.key === value)
	const selected = known ? value : FALLBACK_RANGE_KEY

	const ranges = [
		...RANGE_OPTIONS,
		// The active custom window needs an option of its own or the controlled
		// select has no matching value and silently shows the first preset.
		...(custom ? [{ key: value, label: formatAbsoluteRange(custom) }] : []),
		{ key: CUSTOM_RANGE_OPTION, label: "Custom range…" },
	]

	return (
		<div ref={anchorRef} className="flex items-center">
			<SharedTimeRangeSelect
				ranges={ranges}
				value={selected}
				onChange={(next) => {
					if (next === CUSTOM_RANGE_OPTION) setOpen(true)
					else {
						// Picking a preset while the picker is up answers the same
						// question the picker asks — take the preset and put it away.
						setOpen(false)
						onChange(next)
					}
				}}
			/>
			<Popover
				open={open}
				onOpenChange={(next, details) => {
					// `cancel()` and not just "don't call setOpen": Base UI keeps its own
					// copy of the open state and closes it whether or not the controlled
					// prop follows, unless the change is cancelled here.
					if (!next && dismissedByOwnControl(anchorRef.current, details)) {
						details.cancel()
						return
					}
					setOpen(next)
				}}
			>
				{/* Aligned to the control's right edge — it sits at the end of the
				    toolbar, and opening rightwards would run off the viewport. */}
				<PopoverPopup anchor={anchorRef} align="end" className="w-[24rem]">
					{open && (
						<CustomRangePanel
							currentRange={selected}
							onApply={(next) => {
								setOpen(false)
								onChange(next)
							}}
							onCancel={() => setOpen(false)}
						/>
					)}
				</PopoverPopup>
			</Popover>
		</div>
	)
}

/**
 * Whether a Base UI close request is really just the tail of the interaction
 * that opened the popover.
 *
 * A native `<select>` picked with the mouse fires `change` *before* the `click`
 * that ends the press — Chrome delivers the click to the `<select>` once its
 * platform menu has closed. The popover opens on the `change`, so that click
 * arrives with the popover already up, lands outside the popup, and Base UI
 * reads it as an outside press and closes the popup in the same frame it
 * appeared: the option worked, and nothing was ever visible. (A synthetic
 * `selectOption`/`fireEvent.change` sends no click, which is why this only
 * showed up under a real pointer.)
 *
 * So dismissals whose event belongs to the control itself — the select, its
 * wrapper, the chevron — are not presses outside the popover, and are ignored.
 * Everything else still dismisses: Escape, a press anywhere else on the page,
 * Cancel, Apply.
 */
function dismissedByOwnControl(anchor: HTMLElement | null, details: { event?: Event | undefined }): boolean {
	const event = details.event
	if (!anchor || !event) return false
	const within = (node: EventTarget | null) => node instanceof Node && anchor.contains(node)
	// `relatedTarget` covers focus leaving the popup *for* the select, which is
	// where focus returns when the platform menu closes.
	return within(event.target) || (event instanceof FocusEvent && within(event.relatedTarget))
}

/**
 * The probe filter, as a toolbar checkbox rather than a sidebar facet.
 *
 * It is not a facet: every facet section lists values the data reported and
 * counts them, and this one lists nothing — it is a standing decision about
 * what the view is for, which is why it sits beside the time range and survives
 * a reload. Spelled as what it *does* ("Hide health checks") and not as its
 * state, so the label does not change under the click that changes the box.
 */
export function HideHealthChecksToggle({
	hidden,
	onChange,
}: {
	hidden: boolean
	onChange: (hidden: boolean) => void
}) {
	const id = useId()
	return (
		<span className="flex items-center gap-1.5" title={HIDE_HEALTH_CHECKS_HINT}>
			<Checkbox id={id} checked={hidden} onCheckedChange={(val) => onChange(val === true)} />
			<Label htmlFor={id} className="cursor-pointer whitespace-nowrap text-xs font-normal">
				Hide health checks
			</Label>
		</span>
	)
}

const HIDE_HEALTH_CHECKS_HINT =
	"Hides traces whose route looks like a liveness probe — /health, /ready, /live, /ping, /api/telemetry"

/**
 * Which sessions a page shows: everyone but the owner (default), everyone, or
 * only the owner's (`harbr.traffic=internal`). A toolbar control beside the time
 * range for the same reason as "Hide health checks": it is a standing decision
 * about what the page is for, not a facet. Three states, so a select rather
 * than a checkbox; each option names the view it gives.
 */
export function InternalTrafficSelect({
	value,
	onChange,
}: {
	value: InternalTrafficMode
	onChange: (mode: InternalTrafficMode) => void
}) {
	return (
		<span title={INTERNAL_TRAFFIC_HINT}>
			<NativeSelect
				size="sm"
				aria-label="Internal traffic"
				value={value}
				onChange={(e) => onChange(e.target.value as InternalTrafficMode)}
			>
				{INTERNAL_TRAFFIC_MODES.map((mode) => (
					<NativeSelectOption key={mode.key} value={mode.key}>
						{mode.label}
					</NativeSelectOption>
				))}
			</NativeSelect>
		</span>
	)
}

const INTERNAL_TRAFFIC_HINT =
	"Internal sessions are your own: tagged by the ingest sidecar because you were signed in, flagged the device, or browsed from an address one of those used recently"
