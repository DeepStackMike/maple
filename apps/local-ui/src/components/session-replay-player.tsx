import "@rrweb/replay/dist/style.css"
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react"
import { Replayer } from "@rrweb/replay"
import { ReplayerEvents } from "@rrweb/types"
import { Button } from "@maple/ui/components/ui/button"
import { Spinner } from "@maple/ui/components/ui/spinner"
import { cn } from "@maple/ui/lib/utils"
import { formatClock } from "@maple/ui/lib/replay-format"
import { ErrorState } from "./view-states"
import { useLocalSessionReplay, type ReplayViewport } from "../hooks/use-local-session-replay"
import { failedWithoutData } from "../lib/query"

// Session replay for local mode.
//
// The cloud web app plays recordings through a studio with progressive chunk
// loading, idle skipping and a marker timeline. None of that exists in
// `apps/local-ui`, so this is a deliberately small player: every chunk of the
// session is loaded in one query, concatenated, and handed to rrweb's
// `Replayer` with the same construction options the cloud engine uses
// (`apps/web/src/components/replays/engine/rrweb-engine.ts`). Transport is a
// play/pause button, a speed toggle and a scrubber with transcript markers.

const SPEEDS = [1, 2, 4, 8] as const
const DEFAULT_VIEWPORT: ReplayViewport = { width: 1280, height: 720 }

/** Resolution of the playhead reported to `onTimeChange` — see the effect that emits it. */
const PLAYHEAD_TICK_MS = 200

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	value !== null && value !== undefined && Object.getPrototypeOf(value) === Object.prototype

/** `maple.session.recorded` from the session's resource attributes; `undefined` when unknown. */
export function recordedMarker(resourceAttributes: string | null | undefined): boolean | undefined {
	if (!resourceAttributes) return undefined
	try {
		const parsed: unknown = JSON.parse(resourceAttributes)
		if (!isPlainObject(parsed)) return undefined
		const marker = parsed["maple.session.recorded"]
		return marker === "true" ? true : marker === "false" ? false : undefined
	} catch {
		return undefined
	}
}

/** `maple.session.replay_mode` from the session's resource attributes (`buffer`, `record`), if set. */
export function replayModeOf(resourceAttributes: string | null | undefined): string | undefined {
	if (!resourceAttributes) return undefined
	try {
		const parsed: unknown = JSON.parse(resourceAttributes)
		if (!isPlainObject(parsed)) return undefined
		const mode = parsed["maple.session.replay_mode"]
		return typeof mode === "string" && mode !== "" ? mode : undefined
	} catch {
		return undefined
	}
}

/** What to say when a session has no recording to play, so a discarded buffer does not read as a fault. */
export function emptyReplayMessage(opts: { recorded: boolean | undefined; mode: string | undefined; active: boolean }): string {
	if (opts.mode === "buffer") {
		return opts.active
			? "Buffer mode: the recording is held on the server and kept only if an error or a feedback report happens in this session."
			: "Buffer mode: nothing in this session kept its recording (no error or feedback report), so it was deleted after two minutes, as designed."
	}
	if (opts.recorded === false) return "Not recorded: the SDK had replay disabled or unsampled for this session."
	return opts.active
		? "No replay chunks stored yet. The SDK uploads every few seconds while the page is open."
		: "No replay chunks stored for this session."
}

export type ReplayMarkerKind = "click" | "error" | "navigation" | "input" | "custom"

/** A transcript event placed on the scrubber, at its offset on the playback clock. */
export interface ReplayMarker {
	readonly id: string
	readonly offsetMs: number
	readonly kind: ReplayMarkerKind
	readonly label: string
}

const MARKER_STYLES = {
	error: "bg-destructive ring-destructive/30",
	click: "bg-amber-400 ring-amber-400/30",
	navigation: "bg-emerald-400 ring-emerald-400/30",
	input: "bg-sky-400 ring-sky-400/30",
	custom: "bg-violet-400 ring-violet-400/30",
} satisfies Record<ReplayMarkerKind, string>

export const MARKER_LABELS = {
	error: "Error",
	click: "Click",
	navigation: "Navigation",
	input: "Input",
	custom: "Custom event",
} satisfies Record<ReplayMarkerKind, string>

const MARKER_ORDER: ReadonlyArray<ReplayMarkerKind> = ["error", "click", "navigation", "input", "custom"]

/** The coloured dot for a marker kind, shared by the scrubber, the legend and the transcript. */
export function MarkerDot({ kind, className }: { kind: ReplayMarkerKind; className?: string }) {
	return (
		<span
			aria-hidden
			className={cn("inline-block size-2 shrink-0 rounded-full", MARKER_STYLES[kind], className)}
		/>
	)
}

/** Which marker is pointed at, and by which surface, so the other one can respond without scrolling itself. */
export interface ActiveMarker {
	readonly id: string
	readonly source: "scrubber" | "transcript"
}

/** Imperative surface the session view uses to jump the player from the transcript. */
export interface ReplayPlayerHandle {
	/**
	 * Move the playhead to `offsetMs` minus `leadMs`, keeping the current
	 * play/pause state, and scroll the player into view. The offset is clamped
	 * to the recording before the lead is applied, so an event logged after the
	 * last frame still lands on the final seconds of footage.
	 */
	seek(offsetMs: number, leadMs?: number): void
	/** Playhead position in ms. `0` before the replayer exists. */
	currentTime(): number
	/** Recording length in ms. `0` before the replayer exists. */
	duration(): number
}

interface SessionReplaySectionProps {
	sessionId: string
	/** The session's raw `ResourceAttributes` JSON, for the recorded marker. */
	resourceAttributes: string | null | undefined
	active: boolean
	markers?: ReadonlyArray<ReplayMarker>
	activeMarker?: ActiveMarker | null
	onActiveMarkerChange?: (active: ActiveMarker | null) => void
	/**
	 * The page the recording is on at the playhead, drawn into the frame's fake
	 * address bar. The caller resolves it from the transcript's navigations
	 * (`urlAt`), because rrweb's stream carries the DOM, not the location.
	 */
	chromeUrl?: string
	/**
	 * Playhead position in ms, on every frame while playing and on every seek.
	 *
	 * The surfaces that follow the playhead — the address bar, the highlighted
	 * row in the right-hand panel — live outside this component, and polling a
	 * ref would make them a frame behind whatever they are following.
	 */
	onTimeChange?: (ms: number) => void
	/** Fired once the replayer is built and its first frame drawn, with the recording length. */
	onReady?: (totalMs: number) => void
}

/** Loads the recording and picks the right empty/loading/player state. */
export const SessionReplaySection = forwardRef<ReplayPlayerHandle, SessionReplaySectionProps>(
	function SessionReplaySection(
		{
			sessionId,
			resourceAttributes,
			active,
			markers,
			activeMarker,
			onActiveMarkerChange,
			chromeUrl,
			onTimeChange,
			onReady,
		},
		ref,
	) {
		const recorded = recordedMarker(resourceAttributes)
		const mode = replayModeOf(resourceAttributes)
		// A buffer-mode session says recorded: false until it triggers, and still has chunks once it has.
		const replay = useLocalSessionReplay(sessionId, recorded !== false || mode === "buffer", active)

		if (recorded === false && mode !== "buffer") {
			return <p className="text-sm text-muted-foreground">{emptyReplayMessage({ recorded, mode, active })}</p>
		}
		if (replay.isPending) {
			return (
				<div className="flex items-center gap-2 text-sm text-muted-foreground">
					<Spinner className="size-4" /> Loading recording…
				</div>
			)
		}
		if (failedWithoutData(replay)) return <ErrorState label="replay" error={replay.error} />
		if (replay.data.events.length < 2) {
			return <p className="text-sm text-muted-foreground">{emptyReplayMessage({ recorded, mode, active })}</p>
		}
		return (
			<ReplayPlayer
				ref={ref}
				events={replay.data.events}
				viewport={replay.data.viewport ?? DEFAULT_VIEWPORT}
				markers={markers ?? []}
				activeMarker={activeMarker}
				onActiveMarkerChange={onActiveMarkerChange}
				chromeUrl={chromeUrl}
				onTimeChange={onTimeChange}
				onReady={onReady}
				footer={`${replay.data.chunkCount} chunk${replay.data.chunkCount === 1 ? "" : "s"} · ${formatBytes(replay.data.byteSize)}`}
			/>
		)
	},
)

/**
 * Three window dots and a fake address bar above the footage.
 *
 * Decoration with a job: rrweb replays a DOM, not a browser, so nothing inside
 * the frame says which page you are looking at — and a single-page app that
 * navigates five times looks like one page the whole way through. The bar is
 * the only place the current URL appears while the recording plays.
 */
function BrowserChrome({ url }: { url: string }) {
	return (
		<div className="flex items-center gap-2 border-b bg-muted/60 px-3 py-2">
			<span aria-hidden className="flex shrink-0 items-center gap-1.5">
				<span className="size-2.5 rounded-full bg-red-400/70" />
				<span className="size-2.5 rounded-full bg-amber-400/70" />
				<span className="size-2.5 rounded-full bg-emerald-400/70" />
			</span>
			<span
				className="min-w-0 flex-1 truncate rounded-md bg-background/70 px-2.5 py-1 text-center font-mono text-xs text-muted-foreground"
				title={url || undefined}
			>
				{url || "—"}
			</span>
		</div>
	)
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

interface ReplayPlayerProps {
	events: ReadonlyArray<unknown>
	viewport: ReplayViewport
	markers?: ReadonlyArray<ReplayMarker>
	activeMarker?: ActiveMarker | null
	onActiveMarkerChange?: (active: ActiveMarker | null) => void
	/** URL for the frame's address bar; the chrome is omitted when unset. */
	chromeUrl?: string
	onTimeChange?: (ms: number) => void
	onReady?: (totalMs: number) => void
	footer?: string
}

export const ReplayPlayer = forwardRef<ReplayPlayerHandle, ReplayPlayerProps>(function ReplayPlayer(
	{
		events,
		viewport,
		markers = [],
		activeMarker = null,
		onActiveMarkerChange,
		chromeUrl,
		onTimeChange,
		onReady,
		footer,
	},
	ref,
) {
	const surfaceRef = useRef<HTMLDivElement>(null)
	const mountRef = useRef<HTMLDivElement>(null)
	const replayerRef = useRef<Replayer | null>(null)
	const frameRef = useRef<number>(0)
	const playingRef = useRef(false)
	const [ready, setReady] = useState(false)
	const [playing, setPlaying] = useState(false)
	const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1)
	const [currentMs, setCurrentMs] = useState(0)
	const [totalMs, setTotalMs] = useState(0)
	playingRef.current = playing

	// The playhead notifications go out through a ref so a caller that passes an
	// inline arrow — every caller — doesn't re-subscribe on every render and
	// doesn't make the per-frame effect below depend on its identity. Declared
	// first so it is committed before the effects that read it.
	const callbacks = useRef({ onTimeChange, onReady })
	useEffect(() => {
		callbacks.current = { onTimeChange, onReady }
	})
	// Quantized, and floored so the reported playhead is never ahead of the
	// footage. What listens to it resolves to a transcript row and a URL, neither
	// of which can change faster than this, and re-rendering the page sixty times
	// a second to move a highlight is a cost with no visible return. The scrubber
	// keeps the unquantized `currentMs`.
	const tick = Math.floor(currentMs / PLAYHEAD_TICK_MS)
	const lastPositionRef = useRef(0)
	lastPositionRef.current = currentMs
	useEffect(() => {
		callbacks.current.onTimeChange?.(tick * PLAYHEAD_TICK_MS)
	}, [tick])
	useEffect(() => {
		if (ready) callbacks.current.onReady?.(totalMs)
	}, [ready, totalMs])

	// Letterbox the recorded viewport inside the surface, centred — the same
	// transform the cloud engine applies, keyed on the iframe rrweb built.
	const fit = useCallback(() => {
		const replayer = replayerRef.current
		const surface = surfaceRef.current
		if (!replayer || !surface) return
		const vw = Number(replayer.iframe?.getAttribute("width")) || viewport.width
		const vh = Number(replayer.iframe?.getAttribute("height")) || viewport.height
		const availW = surface.clientWidth
		const availH = surface.clientHeight
		if (!availW || !availH || !vw || !vh) return
		const scale = Math.min(availW / vw, availH / vh)
		const offsetX = Math.max(0, (availW - vw * scale) / 2)
		const offsetY = Math.max(0, (availH - vh * scale) / 2)
		replayer.wrapper.style.transformOrigin = "top left"
		replayer.wrapper.style.transform = `translate(${offsetX}px, ${offsetY}px) scale(${scale})`
	}, [viewport.height, viewport.width])

	// Build the replayer once per event stream.
	useEffect(() => {
		const mount = mountRef.current
		if (!mount) return
		mount.replaceChildren()
		const accent =
			getComputedStyle(document.documentElement).getPropertyValue("--primary").trim() || "#6366f1"
		const replayer = new Replayer(events as never, {
			root: mount,
			speed: 1,
			skipInactive: false,
			mouseTail: { duration: 600, lineCap: "round", lineWidth: 3, strokeStyle: accent },
			showWarning: false,
			showDebug: false,
			liveMode: false,
		})
		replayerRef.current = replayer
		replayer.on(ReplayerEvents.Finish, () => setPlaying(false))
		replayer.on(ReplayerEvents.Resize, () => fit())
		const totalTime = replayer.getMetaData().totalTime
		setTotalMs(totalTime)
		// Render the first frame without starting the clock; a rebuild for a refetched stream (a
		// live session that gained chunks) keeps the place the viewer had reached.
		const resumeAt = Math.min(lastPositionRef.current, totalTime)
		replayer.pause(resumeAt)
		setCurrentMs(resumeAt)
		setPlaying(false)
		setSpeed(1)
		setReady(true)
		fit()
		return () => {
			cancelAnimationFrame(frameRef.current)
			replayer.destroy()
			replayerRef.current = null
			setReady(false)
		}
	}, [events, fit])

	// Re-fit when the surface changes size.
	useEffect(() => {
		const surface = surfaceRef.current
		if (!surface || !globalThis.ResizeObserver) return
		const observer = new ResizeObserver(() => fit())
		observer.observe(surface)
		return () => observer.disconnect()
	}, [fit])

	// Drive the scrubber from the engine clock while playing.
	useEffect(() => {
		if (!playing) return
		const tick = () => {
			const replayer = replayerRef.current
			if (replayer) {
				const ms = replayer.getCurrentTime()
				setCurrentMs(Number.isFinite(ms) && ms > 0 ? Math.min(ms, totalMs) : 0)
			}
			frameRef.current = requestAnimationFrame(tick)
		}
		frameRef.current = requestAnimationFrame(tick)
		return () => cancelAnimationFrame(frameRef.current)
	}, [playing, totalMs])

	const togglePlay = () => {
		const replayer = replayerRef.current
		if (!replayer) return
		if (playing) {
			replayer.pause()
			setPlaying(false)
			return
		}
		const from = currentMs >= totalMs ? 0 : currentMs
		replayer.play(from)
		setPlaying(true)
	}

	const seek = useCallback(
		(ms: number) => {
			const replayer = replayerRef.current
			if (!replayer) return
			const clamped = Math.max(0, Math.min(ms, totalMs))
			setCurrentMs(clamped)
			if (playingRef.current) replayer.play(clamped)
			else replayer.pause(clamped)
		},
		[totalMs],
	)

	useImperativeHandle(
		ref,
		() => ({
			seek(offsetMs, leadMs = 0) {
				seek(Math.min(offsetMs, totalMs) - leadMs)
				surfaceRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
			},
			currentTime: () => replayerRef.current?.getCurrentTime() ?? 0,
			duration: () => totalMs,
		}),
		[seek, totalMs],
	)

	const changeSpeed = (next: (typeof SPEEDS)[number]) => {
		setSpeed(next)
		replayerRef.current?.setConfig({ speed: next })
	}

	const aspect =
		viewport.width > 0 && viewport.height > 0 ? `${viewport.width} / ${viewport.height}` : "16 / 9"
	const visibleMarkers = totalMs > 0 ? markers.filter((m) => m.offsetMs >= 0 && m.offsetMs <= totalMs) : []
	const hovered = activeMarker ? visibleMarkers.find((m) => m.id === activeMarker.id) : undefined
	const legendKinds = MARKER_ORDER.filter((kind) => visibleMarkers.some((m) => m.kind === kind))
	const setHover = (marker: ReplayMarker | null) =>
		onActiveMarkerChange?.(marker ? { id: marker.id, source: "scrubber" } : null)

	return (
		<div className="flex flex-col gap-2">
			<div
				className={cn(
					"w-full overflow-hidden bg-muted/30",
					chromeUrl === undefined ? "rounded-lg border" : "rounded-xl border shadow-sm",
				)}
			>
				{chromeUrl === undefined ? null : <BrowserChrome url={chromeUrl} />}
				<div
					ref={surfaceRef}
					className="relative w-full overflow-hidden"
					style={{ aspectRatio: aspect, maxHeight: "70vh" }}
				>
					<div
						ref={mountRef}
						className="absolute inset-0 [&_iframe]:border-0 [&_.replayer-wrapper]:absolute [&_.replayer-wrapper]:left-0 [&_.replayer-wrapper]:top-0"
					/>
					{!ready ? (
						<div className="absolute inset-0 grid place-items-center">
							<Spinner className="size-5" />
						</div>
					) : null}
				</div>
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<Button
					variant="outline"
					size="sm"
					onClick={togglePlay}
					disabled={!ready}
					aria-label={playing ? "Pause" : "Play"}
					className="w-20"
				>
					{playing ? "Pause" : currentMs >= totalMs && totalMs > 0 ? "Replay" : "Play"}
				</Button>
				<span className="w-24 shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
					{formatClock(currentMs)} / {formatClock(totalMs)}
				</span>
				<div className="relative min-w-40 flex-1">
					{/* Transcript markers sit above the scrubber; each is a button that seeks. */}
					<div
						className="pointer-events-none absolute inset-x-0 -top-2 h-2"
						aria-hidden={visibleMarkers.length === 0}
					>
						{visibleMarkers.map((marker) => {
							const isActive = activeMarker?.id === marker.id
							return (
								<button
									key={marker.id}
									type="button"
									onClick={() => seek(marker.offsetMs)}
									onMouseEnter={() => setHover(marker)}
									onMouseLeave={() => setHover(null)}
									onFocus={() => setHover(marker)}
									onBlur={() => setHover(null)}
									aria-label={`Jump to ${MARKER_LABELS[marker.kind].toLowerCase()} at ${formatClock(marker.offsetMs)}: ${marker.label}`}
									data-marker-kind={marker.kind}
									data-marker-id={marker.id}
									className={cn(
										"pointer-events-auto absolute top-0 size-2 -translate-x-1/2 rounded-full ring-2 transition-transform",
										MARKER_STYLES[marker.kind],
										isActive ? "z-10 scale-[1.75]" : "hover:scale-150",
									)}
									style={{ left: `${(marker.offsetMs / totalMs) * 100}%` }}
								/>
							)
						})}
					</div>
					{hovered ? (
						<div
							role="tooltip"
							data-marker-tooltip
							className="pointer-events-none absolute bottom-full z-20 mb-3 max-w-72 -translate-x-1/2 rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md"
							style={{
								left: `clamp(6rem, ${(hovered.offsetMs / totalMs) * 100}%, calc(100% - 6rem))`,
							}}
						>
							<span className="flex items-center gap-1.5">
								<MarkerDot kind={hovered.kind} />
								<span className="font-mono tabular-nums text-muted-foreground">
									{formatClock(hovered.offsetMs)}
								</span>
								<span className="font-medium">{MARKER_LABELS[hovered.kind]}</span>
							</span>
							<span className="mt-0.5 block truncate text-muted-foreground">
								{hovered.label}
							</span>
						</div>
					) : null}
					<input
						type="range"
						min={0}
						max={Math.max(1, Math.floor(totalMs))}
						step={100}
						value={Math.floor(currentMs)}
						onChange={(event) => seek(Number(event.currentTarget.value))}
						disabled={!ready}
						aria-label="Seek"
						className="w-full accent-primary"
					/>
				</div>
				<fieldset className="flex items-center gap-1 border-0 p-0" aria-label="Playback speed">
					{SPEEDS.map((value) => (
						<button
							key={value}
							type="button"
							onClick={() => changeSpeed(value)}
							className={cn(
								"rounded-md border px-2 py-0.5 font-mono text-xs transition-colors",
								speed === value
									? "border-primary bg-primary/10 text-foreground"
									: "text-muted-foreground hover:bg-accent/40",
							)}
						>
							{value}×
						</button>
					))}
				</fieldset>
				{footer ? <span className="ml-auto text-xs text-muted-foreground">{footer}</span> : null}
			</div>
			{legendKinds.length > 0 ? (
				<div
					className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground"
					aria-label="Marker legend"
				>
					<span>Markers from the event transcript:</span>
					{legendKinds.map((kind) => (
						<span key={kind} className="inline-flex items-center gap-1">
							<MarkerDot kind={kind} />
							{MARKER_LABELS[kind]}
						</span>
					))}
					<span className="ml-auto">Click a marker or a transcript row to jump there.</span>
				</div>
			) : null}
		</div>
	)
})
