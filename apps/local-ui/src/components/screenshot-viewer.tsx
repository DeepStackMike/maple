// A report's screenshot in a lightbox (Harbr): fit or zoom, previous and next
// across the reports in view, and a plain account of why it cannot be shown
// when it cannot.
//
// The image is not ours. It is served by the reporting app's own API behind that
// app's sign-in (Reef: `reef.sndng.co/api/admin/feedback/<id>/screenshot`, behind
// its Logto gate), and this dashboard is on another site. The browser loads it
// straight from there as an `<img>`: nothing passes through Maple and nothing is
// kept, so the route's `private, no-store` holds. That only works where the
// browser sends the other site's sign-in cookie on a cross-site image request
// (Chrome and Edge by default; not Safari, Firefox, Brave or a private window)
// and the viewer has signed in there. An `<img>` cannot say which of those
// failed, so the error state names them all and offers the new-tab link, which
// always works because it is a top-level visit.

import { useEffect, useRef, useState, type ReactNode } from "react"
import { Button } from "@maple/ui/components/ui/button"
import {
	Dialog,
	DialogClose,
	DialogDescription,
	DialogPopup,
	DialogTitle,
} from "@maple/ui/components/ui/dialog"
import { Kbd } from "@maple/ui/components/ui/kbd"
import { Spinner } from "@maple/ui/components/ui/spinner"
import { ChevronLeftIcon, ChevronRightIcon, MinusIcon, PlusIcon, XmarkIcon } from "@maple/ui/components/icons"
import { cn } from "@maple/ui/lib/utils"
import { hostOf } from "../lib/reports-triage"

export interface ViewerShot {
	readonly key: string
	readonly url: string
	/** The report's text, as the image's caption and alt. */
	readonly caption: string
	/** Route, build and time, already formatted. */
	readonly meta: ReadonlyArray<string>
	readonly replayHref: string
}

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4] as const

/** The next zoom step up or down from `zoom`, staying inside the steps. */
export function nextZoom(zoom: number, direction: 1 | -1): number {
	if (direction === 1)
		return ZOOM_STEPS.find((step) => step > zoom + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]!
	return [...ZOOM_STEPS].reverse().find((step) => step < zoom - 0.001) ?? ZOOM_STEPS[0]!
}

type LoadState = "loading" | "loaded" | "failed"

export function ScreenshotViewer({
	shots,
	currentKey,
	onSelect,
	onClose,
}: {
	/** Every report in view that carries a screenshot link, in list order. */
	shots: ReadonlyArray<ViewerShot>
	currentKey: string
	onSelect: (key: string) => void
	onClose: () => void
}) {
	const index = shots.findIndex((shot) => shot.key === currentKey)
	const shot = index === -1 ? undefined : shots[index]
	// "fit" scales the image into the frame; a number is a multiple of its own pixels.
	const [zoom, setZoom] = useState<"fit" | number>("fit")
	const [attempt, setAttempt] = useState(0)
	const [state, setState] = useState<LoadState>("loading")
	const [natural, setNatural] = useState<{ width: number; height: number } | null>(null)
	const frameRef = useRef<HTMLDivElement>(null)

	// A new image starts over: loading, fitted.
	const [shownKey, setShownKey] = useState(currentKey)
	if (shownKey !== currentKey) {
		setShownKey(currentKey)
		setState("loading")
		setNatural(null)
		setZoom("fit")
		setAttempt(0)
	}

	const previous = index > 0 ? shots[index - 1] : undefined
	const next = index !== -1 && index < shots.length - 1 ? shots[index + 1] : undefined

	// What "fit" amounts to as a multiple, so + and − step from what is on screen.
	const fittedScale = (): number => {
		const frame = frameRef.current
		if (!frame || !natural) return 1
		return Math.min(1, frame.clientWidth / natural.width, frame.clientHeight / natural.height)
	}
	const step = (direction: 1 | -1) =>
		setZoom((current) => nextZoom(current === "fit" ? fittedScale() : current, direction))

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.metaKey || event.ctrlKey || event.altKey) return
			const key = event.key
			if (key === "ArrowLeft" || key === "k") {
				if (previous) onSelect(previous.key)
			} else if (key === "ArrowRight" || key === "j") {
				if (next) onSelect(next.key)
			} else if (key === "+" || key === "=") {
				step(1)
			} else if (key === "-" || key === "_") {
				step(-1)
			} else if (key === "0" || key === "f") {
				setZoom("fit")
			} else if (key === "1") {
				setZoom(1)
			} else return
			event.preventDefault()
		}
		// Captured: the dialog stops key events inside its popup from bubbling this far.
		window.addEventListener("keydown", onKey, true)
		return () => window.removeEventListener("keydown", onKey, true)
	})

	if (!shot) return null
	const host = hostOf(shot.url)
	const zoomLabel = zoom === "fit" ? "Fit" : `${Math.round(zoom * 100)}%`

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) onClose()
			}}
		>
			<DialogPopup
				showCloseButton={false}
				bottomStickOnMobile={false}
				className="h-[calc(100dvh-2rem)] max-w-6xl overflow-hidden"
				data-testid="screenshot-viewer"
				data-state={state}
			>
				<div className="flex items-start gap-3 border-b px-4 py-2.5">
					<div className="min-w-0 flex-1">
						<DialogTitle className="truncate text-sm font-medium" title={shot.caption}>
							{shot.caption || "Screenshot"}
						</DialogTitle>
						<DialogDescription className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
							<span className="tabular-nums" data-testid="viewer-position">
								{index + 1} of {shots.length}
							</span>
							{shot.meta.map((part) => (
								<span key={part} className="truncate before:mr-2 before:content-['·']">
									{part}
								</span>
							))}
						</DialogDescription>
					</div>
					<DialogClose aria-label="Close" render={<Button size="icon-sm" variant="ghost" />}>
						<XmarkIcon />
					</DialogClose>
				</div>

				<div className="relative min-h-0 flex-1 bg-muted/40">
					<div
						ref={frameRef}
						className={cn(
							"absolute inset-0 overflow-auto",
							zoom === "fit" && "flex items-center justify-center overflow-hidden",
						)}
						data-testid="viewer-frame"
					>
						{state === "failed" ? (
							<ViewerError
								host={host}
								url={shot.url}
								onRetry={() => {
									setState("loading")
									setAttempt((count) => count + 1)
								}}
							/>
						) : (
							<img
								// A retry has to be a new element: a failed `<img>` does not ask again.
								key={`${shot.url}#${attempt}`}
								src={shot.url}
								alt={
									shot.caption
										? `Screenshot sent with: ${shot.caption}`
										: "Screenshot sent with a report"
								}
								// The other site learns nothing about this page.
								referrerPolicy="no-referrer"
								decoding="async"
								draggable={false}
								onLoad={(event) => {
									setNatural({
										width: event.currentTarget.naturalWidth,
										height: event.currentTarget.naturalHeight,
									})
									setState("loaded")
								}}
								onError={() => setState("failed")}
								onClick={() => setZoom((current) => (current === "fit" ? 1 : "fit"))}
								title={zoom === "fit" ? "Click for actual size" : "Click to fit"}
								style={
									zoom === "fit" || !natural
										? undefined
										: { width: natural.width * zoom, height: natural.height * zoom }
								}
								className={cn(
									"select-none",
									state === "loading" && "invisible",
									zoom === "fit"
										? "max-h-full max-w-full cursor-zoom-in object-contain"
										: "m-auto block max-w-none cursor-zoom-out",
								)}
							/>
						)}
						{state === "loading" ? (
							<div
								className="absolute inset-0 flex items-center justify-center gap-2 text-xs text-muted-foreground"
								role="status"
							>
								<Spinner className="size-3.5" />
								Loading from {host}…
							</div>
						) : null}
					</div>
					<NavButton
						side="left"
						label="Previous screenshot"
						disabled={!previous}
						onClick={() => previous && onSelect(previous.key)}
					>
						<ChevronLeftIcon />
					</NavButton>
					<NavButton
						side="right"
						label="Next screenshot"
						disabled={!next}
						onClick={() => next && onSelect(next.key)}
					>
						<ChevronRightIcon />
					</NavButton>
				</div>

				<div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-4 py-2 text-xs">
					<div className="flex items-center gap-1" role="group" aria-label="Zoom">
						<Button
							size="icon-xs"
							variant="outline"
							aria-label="Zoom out"
							disabled={state !== "loaded"}
							onClick={() => step(-1)}
						>
							<MinusIcon />
						</Button>
						<span className="w-10 text-center tabular-nums" data-testid="viewer-zoom">
							{zoomLabel}
						</span>
						<Button
							size="icon-xs"
							variant="outline"
							aria-label="Zoom in"
							disabled={state !== "loaded"}
							onClick={() => step(1)}
						>
							<PlusIcon />
						</Button>
						{/* Only the one that would change something: the readout already says "Fit". */}
						{state === "loaded" && zoom !== "fit" ? (
							<Button size="xs" variant="ghost" onClick={() => setZoom("fit")}>
								Fit
							</Button>
						) : null}
						{state === "loaded" && zoom !== 1 ? (
							<Button size="xs" variant="ghost" onClick={() => setZoom(1)}>
								Actual size
							</Button>
						) : null}
					</div>
					<span className="hidden items-center gap-1 text-muted-foreground lg:flex">
						<Kbd>←</Kbd>
						<Kbd>→</Kbd> reports <Kbd>+</Kbd>
						<Kbd>−</Kbd> zoom <Kbd>0</Kbd> fit <Kbd>Esc</Kbd> close
					</span>
					<span className="ml-auto flex items-center gap-3">
						<a href={shot.replayHref} className="font-medium text-primary hover:underline">
							Open replay at the report
						</a>
						<a
							href={shot.url}
							target="_blank"
							rel="noreferrer noopener"
							className="text-primary hover:underline"
						>
							Open in new tab
						</a>
					</span>
				</div>
			</DialogPopup>
		</Dialog>
	)
}

function NavButton({
	side,
	label,
	disabled,
	onClick,
	children,
}: {
	side: "left" | "right"
	label: string
	disabled: boolean
	onClick: () => void
	children: ReactNode
}) {
	return (
		<Button
			size="icon"
			variant="outline"
			aria-label={label}
			title={label}
			disabled={disabled}
			onClick={onClick}
			className={cn(
				"absolute top-1/2 -translate-y-1/2 rounded-full",
				side === "left" ? "left-2" : "right-2",
			)}
		>
			{children}
		</Button>
	)
}

/**
 * Why there is no picture. An image request reports only that it failed, never
 * a status, so this names each cause in the order it is likely and gives the way
 * round the first two.
 */
export function ViewerError({ host, url, onRetry }: { host: string; url: string; onRetry: () => void }) {
	return (
		<div className="m-auto max-w-md p-6 text-sm" role="alert" data-testid="viewer-error">
			<p className="font-medium">This screenshot can't be shown here</p>
			<p className="mt-2 text-muted-foreground">
				It is served by <span className="font-mono text-foreground">{host}</span> behind that app's
				own sign-in, and this dashboard is a different site. One of these is in the way:
			</p>
			<ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
				<li>you are not signed in to {host} in this browser;</li>
				<li>
					this browser does not send another site's sign-in to an embedded image (Safari, Firefox,
					Brave and private windows never do);
				</li>
				<li>the report has no stored screenshot any more.</li>
			</ul>
			<div className="mt-4 flex flex-wrap items-center gap-2">
				<Button
					size="sm"
					render={<a href={url} target="_blank" rel="noreferrer noopener" />}
					data-testid="viewer-open-tab"
				>
					Open in new tab
				</Button>
				<Button size="sm" variant="outline" onClick={onRetry}>
					Try again
				</Button>
			</div>
			<p className="mt-3 text-xs text-muted-foreground">
				The new tab signs you in if needed. Where the browser allows it, Try again then works here
				too.
			</p>
		</div>
	)
}
