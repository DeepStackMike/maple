// Harbr: the span panel's grouped blocks (HTTP, database, cache, platform),
// laid out as upstream v0.6.3's `PlatformSummary`: a title row with a badge,
// then a key/value grid that goes two-wide when the panel has room.

import { CopyableValue } from "@maple/ui/components/attributes"
import { cn } from "@maple/ui/lib/utils"
import type { BadgeTone, SummaryBlock } from "../lib/span-summary"

const BADGE_TONE = {
	error: "border-severity-error/30 bg-severity-error/10 text-severity-error",
	warn: "border-severity-warn/30 bg-severity-warn/10 text-severity-warn",
	info: "border-severity-info/30 bg-severity-info/10 text-severity-info",
} satisfies Record<BadgeTone, string>

export function SpanSummaryBlocks({ blocks }: { blocks: ReadonlyArray<SummaryBlock> }) {
	if (blocks.length === 0) return null
	return (
		<div className="@container/platform divide-y border-b" data-testid="span-summary-blocks">
			{blocks.map((block) => (
				<section
					key={block.id}
					data-testid={`span-block-${block.id}`}
					aria-label={block.title}
					className="space-y-1.5 px-3 py-2 text-xs"
				>
					<div className="flex min-w-0 items-center gap-1.5">
						<span className="truncate font-medium">{block.title}</span>
						{block.badge ? (
							<span
								className={cn(
									"ml-auto shrink-0 rounded border px-1.5 py-px font-mono text-[10px]",
									BADGE_TONE[block.badge.tone],
								)}
							>
								{block.badge.value}
							</span>
						) : null}
					</div>
					{block.fields.length > 0 ? (
						<dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-[11px] @min-[22rem]/platform:grid-cols-2">
							{block.fields.map((field) => (
								<div
									key={field.label}
									className={cn(
										"flex min-w-0 items-baseline gap-2",
										field.wide && "@min-[22rem]/platform:col-span-2",
									)}
								>
									<dt className="w-20 shrink-0 text-muted-foreground">{field.label}</dt>
									<dd className="min-w-0 flex-1 truncate font-mono" title={field.value}>
										{field.copyable ? (
											<CopyableValue
												value={field.value}
												label={field.label}
												className="max-w-full truncate"
											>
												{field.display ?? field.value}
											</CopyableValue>
										) : (
											(field.display ?? field.value)
										)}
									</dd>
								</div>
							))}
						</dl>
					) : null}
				</section>
			))}
		</div>
	)
}
