import { cn } from "@maple/ui/lib/utils"
import {
	flagsShown,
	SESSION_FLAG_DESCRIPTIONS,
	SESSION_FLAG_LABELS,
	SESSION_FLAG_STYLES,
	type SessionFlags,
} from "../lib/session-flags"

/**
 * A session's flags as pills: Feedback, Crash, Killed, and Replay kept (with what
 * kept it). Plain spans, not buttons: on a list card they sit under the card's
 * link overlay, and the sidebar's Flagged section is the filter.
 */
export function SessionFlagBadges({ flags, className }: { flags: SessionFlags; className?: string }) {
	const shown = flagsShown(flags)
	if (shown.length === 0) return null
	return (
		<span
			className={cn("flex shrink-0 items-center gap-1", className)}
			data-session-flags={shown.join(",")}
		>
			{shown.map((flag) => (
				<span
					key={flag}
					title={SESSION_FLAG_DESCRIPTIONS[flag]}
					className={cn(
						"inline-flex shrink-0 items-center rounded-full px-1.5 py-px text-[10px] font-medium",
						SESSION_FLAG_STYLES[flag],
					)}
				>
					{flag === "replay" && flags.replay
						? `Replay kept · ${flags.replay}`
						: SESSION_FLAG_LABELS[flag]}
				</span>
			))}
		</span>
	)
}
