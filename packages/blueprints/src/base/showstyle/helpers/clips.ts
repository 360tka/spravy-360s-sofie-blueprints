import {
	IBlueprintAdLibPiece,
	IBlueprintPiece,
	IBlueprintPieceType,
	ICommonContext,
	PieceLifespan,
	TSR,
} from '@sofie-automation/blueprints-integration'

import { InputConfig, VmixInputConfig } from '../../..//$schemas/generated/main-studio-config.js'
import { ObjectType, SomeObject, VideoObject, VideoPlayLayer } from '../../../common/definitions/objects.js'
import { DEFAULT_WIPE_FILE } from '../../../common/definitions/rundownEditorTypes.js'
import { assertUnreachable, literal } from '../../../common/util.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { SourceType, StudioConfig, VisionMixerDevice } from '../../studio/helpers/config.js'
import { CasparCGLayers, SisyfosLayers } from '../../studio/layers.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { getAudioObjectOnLayer } from './audio.js'
import { getPlaybackForceMuteChannels, getWipeForceMuteChannels } from './backgroundMusic.js'
import { createLedPodHeadlinePiece } from './ledPodHeadline.js'
import {
	createMediaFileExpectedPackage,
	DAILY_CLIP_PATH_PATTERN,
	isDemoMediaPath,
	toCasparPlayPath,
} from './mediaPackages.js'
import { createVisionMixerObjects } from './visionMixer.js'

export interface ClipProps {
	fileName: string
	duration?: number
	/** Milliseconds after part start at which the clip is scheduled (object objectTime). */
	objectTimeMs?: number
	sourceDuration?: number
	/** Milliseconds to SEEK into the file. */
	trimInMs?: number
	/** Milliseconds to drop from the tail. */
	trimOutMs?: number
	/** Caspar mixer volume 0–1. */
	volume?: number
}

/** Same path as baseline `LED_BACKGROUND_LOOP_FILE`. Do not import baseline here (webpack CJS cycle). */
export const DEFAULT_BG_LOOP_FILE = 'loops/bg_loop'

/** Fallback wipe length when RE leaves duration empty/0 (full stinger overlay). */
export const DEFAULT_WIPE_DURATION_MS = 2500

/**
 * Editorial cover reference within the wipe file — ms used with
 * {@link WIPE_PLAYOUT_LATENCY_MS} so the **air cut** lands on Resolve’s cover.
 *
 * Media (DaVinci / Caspar `|0/102|` @50fps, duration 2.04s): source `wipe.mov` is
 * 51 frames @25fps; full cover is source frames **19–20** (= timeline **760–840 ms**,
 * four 50fps frames). 30fps PGM captures show the same window at capture frames 23–24.
 * Cover centre ≈ **800 ms** into the file. Open-loop Sofie cannot ACK Caspar’s on-screen
 * frame, so the default RE cutPoint stays **380 ms** and baseline
 * {@link WIPE_PLAYOUT_LATENCY_MS} **380 ms** (+ classical {@link WIPE_COVER_CENTER_OFFSET_MS})
 * snaps air cut to **780–800 ms** — the cover centre — without rewriting every studio’s
 * stored latency Setting. Override per wipe via RE `attributes.cutPoint` (**ms into the
 * file**, not seconds like piece.duration). Per-file EffectsPlayer layers (205–208) keep
 * Take hot so that latency stays stable.
 */
export const WIPE_CUT_POINT_MS = 380

/**
 * Timeline ms of the first fully covering source frame (25fps frame 19) when the
 * mov plays in Caspar 1080p5000. Useful for docs / capture audits — air cut still
 * comes from {@link resolveWipeAirCutMs}, not this alone.
 */
export const WIPE_FILE_COVER_START_MS = 760

/** Cover window length: 2 source frames @25fps = 80 ms = 4 frames @50fps. */
export const WIPE_FILE_COVER_DURATION_MS = 80

/** Centre of {@link WIPE_FILE_COVER_START_MS}…+{@link WIPE_FILE_COVER_DURATION_MS}. */
export const WIPE_FILE_COVER_CENTER_MS = WIPE_FILE_COVER_START_MS + WIPE_FILE_COVER_DURATION_MS / 2

/** Studio / wipe editorial frame rate (Caspar 1080p5000). */
export const WIPE_FRAME_RATE = 50

/** One frame at {@link WIPE_FRAME_RATE} (20 ms). */
export const WIPE_FRAME_MS = 1000 / WIPE_FRAME_RATE

/**
 * Classical `wipes/wipe` (and themed SJV/ŠPORT/Počasie — same cover structure) keeps
 * two fully covering **source** frames (25fps 19+20). Air cut targets the centre of
 * that window on the 50fps grid so ±2 frames still hit cover.
 */
export const WIPE_COVER_FRAMES = 2

/** Half-frame bias into the classical 2-frame @50fps cover pad (= 10 ms). */
export const WIPE_COVER_CENTER_OFFSET_MS = WIPE_FRAME_MS / 2

/**
 * Caspar decode / compositor lag from Take (hot PLAY after LOADBG) until wipe
 * frame 0 is actually on PGM. `route://` and look MEDIA switch instantly at their
 * enable times, so the air cut must be editorial file-ms + this latency.
 *
 * With default {@link WIPE_CUT_POINT_MS} 380, baseline **380 ms** lands Resolve’s
 * cover centre (~780–800 ms wall) under PRELOAD. Cold PLAY without LOADBG is 40–60f
 * and cannot be absorbed by the cover window — wipe overlay uses explicit
 * playing:false + Sofie EffectsPlayer PRELOAD so Take is always a hot PLAY.
 * Adjust via studio Setting `wipePlayoutLatencyMs` if the baseline stack drifts —
 * not by padding RE cutPoint. Each wipe file has its own PGM EffectsPlayer layer
 * (205–208) so PRELOAD of a different sting cannot force a cold PLAY.
 */
export const WIPE_PLAYOUT_LATENCY_MS = 380

/**
 * @deprecated No longer applied. Early ADEL→GUBIK cuts were cold PLAY after
 * wrong-file PRELOAD eviction on shared layer 205 — fixed by per-file layers
 * 205–208. Kept as 0 so old call sites / docs stay compile-safe.
 */
export const CROSS_SLOT_WIPE_AIR_CUT_BIAS_MS = 0

/**
 * Sofie preroll so Caspar can LOADBG the alpha wipe before Take.
 * Wipe pieces must be {@link IBlueprintPieceType.InTransition} so this value is
 * **excluded** from Sofie `calculatePartPreroll` / `toPartDelay` — otherwise every
 * normal look piece (ILU, SYN, bed C) lands ~3s late (after wipe CLEAR). The wipe
 * child-group still starts at `control.start − preroll` for LOADBG ahead of Take.
 */
export const DEFAULT_WIPE_PREROLL_MS = 3000

/**
 * Animation length of themed story wipes (ms @ 50fps), shorter than the generic
 * 2500 ms RE default. Sofie overlay duration longer than the mov freezes the last
 * frame on PGM (operators reported SJV +7f / ŠPORT +8f / Počasie +8f of hold).
 * Keys are Caspar PLAY paths (no extension), matching {@link toCasparPlayPath}.
 */
export const THEMED_WIPE_ANIMATION_MS: Readonly<Record<string, number>> = {
	'wipes/wipe_sjv': 2500 - 7 * 20, // 2360 — 7 frames of freeze on last frame
	'wipes/wipe_sport': 2500 - 8 * 20, // 2340
	'wipes/wipe_pocasie': 2000, // wipe_pocasie.mov ends at 50 frames @25fps
}

function normalizeWipePlayPath(fileName: string | undefined): string | undefined {
	if (!fileName) return undefined
	const trimmed = fileName.trim().replace(/\\/g, '/')
	if (!trimmed) return undefined
	return trimmed.replace(/\.(mov|mp4|mxf|mkv|webm)$/i, '')
}

/** True for the classical story wipe (`wipes/wipe`), not themed SJV/ŠPORT/Počasie. */
export function isClassicalWipeFile(fileName?: string): boolean {
	const playPath = normalizeWipePlayPath(fileName)
	if (!playPath) return true
	if (playPath === DEFAULT_WIPE_FILE || playPath === 'wipe') return true
	// Reject themed keys explicitly; any other `wipe_*` is not classical.
	if (playPath in THEMED_WIPE_ANIMATION_MS) return false
	return /(?:^|\/)wipe$/i.test(playPath)
}

/** Snap Sofie enable times onto the 50fps grid (nearest frame). */
export function snapMsToFrame(ms: number, frameMs: number = WIPE_FRAME_MS): number {
	if (!Number.isFinite(ms) || ms <= 0) return 0
	return Math.round(ms / frameMs) * frameMs
}

/**
 * How long Host/Playback ForceMute + editorial Caspar duck last.
 * Must end with the wipe SFX — not an oversized tail after the stinger.
 * Defaults to the visual wipe length; override via RE wipe piece duration when set.
 * Themed `wipe_sjv` / `_sport` / `_pocasie` are capped to their animation length so
 * Caspar does not freeze the last frame past the sting.
 */
export function resolveWipeDurationMs(wipeDurationFromIngest?: number, wipeFile?: string): number {
	let duration = DEFAULT_WIPE_DURATION_MS
	if (
		typeof wipeDurationFromIngest === 'number' &&
		Number.isFinite(wipeDurationFromIngest) &&
		wipeDurationFromIngest > 0
	) {
		duration = Math.floor(wipeDurationFromIngest)
	}
	const playPath = normalizeWipePlayPath(wipeFile)
	if (playPath) {
		const themed = THEMED_WIPE_ANIMATION_MS[playPath]
		if (typeof themed === 'number' && themed > 0) {
			duration = Math.min(duration, themed)
		}
	}
	return duration
}

/**
 * Editorial wipe cut point — **ms into the wipe file** (Resolve), from RE `cutPoint`,
 * else {@link WIPE_CUT_POINT_MS}. Clamped to `[0, wipeDurationMs]`.
 *
 * Do **not** schedule timeline enables with this alone — use {@link resolveWipeAirCutMs}.
 */
export function resolveWipeCutPointMs(
	attributes?: { cutPoint?: unknown } | null,
	wipeDurationMs: number = DEFAULT_WIPE_DURATION_MS
): number {
	const raw = attributes?.cutPoint
	let cut = WIPE_CUT_POINT_MS
	if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
		cut = Math.floor(raw)
	} else if (typeof raw === 'string' && raw.trim() !== '') {
		const parsed = Number(raw)
		if (Number.isFinite(parsed) && parsed >= 0) {
			cut = Math.floor(parsed)
		}
	}
	const max = Math.max(0, Math.floor(wipeDurationMs))
	if (max > 0) {
		cut = Math.min(cut, max)
	}
	return cut
}

/**
 * Take-relative ms when PGM should hard-cut under the sting (route / look / countup /
 * keepalive).
 *
 * All hypercomposed wipes (classical + themed SJV/ŠPORT/Počasie): editorial file cut
 * + half-frame cover centre + playout latency, snapped to {@link WIPE_FRAME_MS}, so
 * the hard-cut lands in the middle of the source cover window (Resolve frames 19–20
 * @25fps ≈ 760–840 ms timeline; default air ≈ 780 ms when PRELOAD latency is stable).
 *
 * Themed files share the same cover structure as `wipes/wipe` — do not skip the
 * cover-centre bias. Clamped to the wipe duration so the switch cannot land after CLEAR.
 */
export function resolveWipeAirCutMs(
	attributes?: { cutPoint?: unknown } | null,
	wipeDurationMs: number = DEFAULT_WIPE_DURATION_MS,
	_wipeFile?: string,
	playoutLatencyMs: number = WIPE_PLAYOUT_LATENCY_MS
): number {
	const fileCutMs = resolveWipeCutPointMs(attributes, wipeDurationMs)
	// Cover bias applies to every wipe file — themed stingers match classical cover.
	const coverBiasMs = WIPE_COVER_CENTER_OFFSET_MS
	const latencyMs =
		typeof playoutLatencyMs === 'number' && Number.isFinite(playoutLatencyMs) && playoutLatencyMs >= 0
			? Math.floor(playoutLatencyMs)
			: WIPE_PLAYOUT_LATENCY_MS
	const airCutMs = snapMsToFrame(fileCutMs + coverBiasMs + latencyMs)
	const max = Math.max(0, Math.floor(wipeDurationMs))
	if (max > 0) {
		return Math.min(airCutMs, max)
	}
	return airCutMs
}

/**
 * @deprecated Pass-through. Cross-slot +11f bias was a misdiagnosis of cold PLAY
 * after wrong-file PRELOAD eviction — fixed by per-wipe EffectsPlayer layers.
 */
export function applyCrossSlotWipeAirCutBias(airCutMs: number, _wipeDurationMs: number, _crossSlot: boolean): number {
	return airCutMs
}

/** Studio Setting override, else {@link WIPE_PLAYOUT_LATENCY_MS}. */
export function wipePlayoutLatencyFromConfig(config?: { wipePlayoutLatencyMs?: number } | null): number {
	const raw = config?.wipePlayoutLatencyMs
	if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
		return Math.floor(raw)
	}
	return WIPE_PLAYOUT_LATENCY_MS
}

/**
 * Sofie / Caspar EffectsPlayer mapping for a wipe file. Classical → 205; themed
 * SJV / ŠPORT / Počasie → 206 / 207 / 208 so PRELOAD of one never LOADBG-evicts another.
 */
export function pgmWipeEffectsLayerForFile(fileName?: string): CasparCGLayers {
	const playPath = normalizeWipePlayPath(fileName)
	if (playPath === 'wipes/wipe_sjv') return CasparCGLayers.CasparCGPgmEffectsPlayerSjv
	if (playPath === 'wipes/wipe_sport') return CasparCGLayers.CasparCGPgmEffectsPlayerSport
	if (playPath === 'wipes/wipe_pocasie') return CasparCGLayers.CasparCGPgmEffectsPlayerPocasie
	return CasparCGLayers.CasparCGPgmEffectsPlayer
}

/** All PGM wipe EffectsPlayer Sofie layer ids (classical + themed). */
export const PGM_WIPE_EFFECTS_LAYERS: ReadonlySet<string> = new Set([
	CasparCGLayers.CasparCGPgmEffectsPlayer,
	CasparCGLayers.CasparCGPgmEffectsPlayerSjv,
	CasparCGLayers.CasparCGPgmEffectsPlayerSport,
	CasparCGLayers.CasparCGPgmEffectsPlayerPocasie,
])

export function isPgmWipeEffectsLayer(layer: string): boolean {
	return PGM_WIPE_EFFECTS_LAYERS.has(layer)
}

export function resolveVideoFileName(object: VideoObject): string | undefined {
	const fromAttributes = object.attributes?.fileName
	if (typeof fromAttributes === 'string' && fromAttributes.trim()) {
		return fromAttributes.trim()
	}
	if (typeof object.clipName === 'string' && object.clipName.trim()) {
		return object.clipName.trim()
	}
	return undefined
}

export function parseClipProps(object: VideoObject): ClipProps | undefined {
	const fileName = resolveVideoFileName(object)
	if (!fileName) {
		return undefined
	}

	return {
		fileName,
		duration: object.duration,
	}
}

/**
 * Clip props from Rundown Editor ingest.
 * Duration is already milliseconds after sofie-editor-parsers/index.ts conversion — do not multiply again.
 */
export function parseClipEditorProps(object: VideoObject): ClipProps | undefined {
	const fileName = resolveVideoFileName(object)
	if (!fileName) {
		return undefined
	}

	const sourceDurationRaw = object.attributes?.sourceDuration
	const sourceDuration = typeof sourceDurationRaw === 'number' ? sourceDurationRaw : undefined

	return {
		fileName,
		duration: object.duration,
		objectTimeMs: object.objectTime ?? 0,
		sourceDuration,
		trimInMs: secondsAttributeToMs(object.attributes?.trimIn),
		trimOutMs: secondsAttributeToMs(object.attributes?.trimOut),
		volume: parseClipVolume(object.attributes?.volume),
	}
}

function secondsAttributeToMs(value: unknown): number | undefined {
	if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
		return undefined
	}
	return Math.round(value * 1000)
}

/**
 * Caspar mixer volume. Values in (1, 100] are treated as percent.
 *
 * The RE volume field is perceived loudness percent, but Caspar `MIXER VOLUME`
 * is linear amplitude — sending the raw fraction made 0.1 sound like half of
 * 1.0. Perceptual taper: each halving of the value should halve loudness
 * (~−10 dB per halving → amplitude = value^(log2(10)/2)). 100 % → unity,
 * 50 % → −10 dB ≈ half loudness, 0 → muted. Callers must not re-parse an
 * already-parsed `ClipProps.volume` — the curve is not idempotent.
 */
export function parseClipVolume(value: unknown): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		return 1
	}
	// Clamp before pow: a fractional exponent on a negative base is NaN.
	const fraction = Math.min(1, Math.max(0, value > 1 && value <= 100 ? value / 100 : value))
	return Math.pow(fraction, (Math.LOG2E * Math.LN10) / 2)
}

export interface ClipPlayback {
	seekMs: number
	/** Playable window after trims — piece duration / expectedDuration fallback. */
	durationMs: number | undefined
	/** File position where playable content ends — the countdown's `content.sourceDuration`. */
	sourceDurationMs: number | undefined
	volume: number
}

/**
 * Apply trim-in / trim-out to the editorial `duration` (RE On air).
 * RE owns probe-vs-override resolution and always sends On air filled when a
 * probe succeeds — blueprints only trims what it is given. The probed
 * `sourceDuration` attribute stays informational; it is never a fallback.
 */
export function resolveClipPlayback(clip: ClipProps): ClipPlayback {
	const seekMs = clip.trimInMs && clip.trimInMs > 0 ? clip.trimInMs : 0
	const trimOutMs = clip.trimOutMs && clip.trimOutMs > 0 ? clip.trimOutMs : 0
	const volume = clip.volume ?? 1
	const baseMs = clip.duration && clip.duration > 0 ? clip.duration : undefined

	return {
		seekMs,
		durationMs: baseMs !== undefined ? Math.max(0, baseMs - seekMs - trimOutMs) : undefined,
		sourceDurationMs: baseMs !== undefined ? Math.max(0, baseMs - trimOutMs) : undefined,
		volume,
	}
}

export function getClipPlayerInput(config: StudioConfig): StudioConfig['atemSources'][any] | undefined {
	if (config.visionMixer.type === VisionMixerDevice.Atem) {
		const mediaplayerInput = Object.values<InputConfig>(config.atemSources).find(
			(s) => s.type === SourceType.MediaPlayer
		)

		return mediaplayerInput
	} else if (config.visionMixer.type === VisionMixerDevice.VMix) {
		const mediaplayerInput = Object.values<VmixInputConfig>(config.vmixSources).find(
			(s) => s.type === SourceType.MediaPlayer
		)

		return mediaplayerInput
	} else {
		assertUnreachable(config.visionMixer.type)
	}
}

/**
 * Editorial VT / VO / SYN / fullscreen graphics play on PGM ClipPlayer2 when
 * hypercomposed (LED≠PGM). That keeps LED ClipPlayer1 free for the baseline
 * `bg_loop` so the wall loop is never displaced by a story clip.
 */
export function getEditorialClipCasparLayer(config: StudioConfig): CasparCGLayers {
	if (config.casparcg.hypercomposed) {
		return CasparCGLayers.CasparCGClipPlayer2
	}
	return CasparCGLayers.CasparCGClipPlayer1
}

function isTruthyAttribute(value: boolean | string | undefined): boolean {
	return value === true || (typeof value === 'string' && value.toLowerCase() === 'true')
}

export function getVideoPlayLayer(object: VideoObject): VideoPlayLayer | undefined {
	const raw = object.attributes?.playLayer
	if (typeof raw !== 'string') {
		return undefined
	}
	const normalized = raw.toLowerCase()
	if (normalized === 'effects' || normalized === 'background' || normalized === 'wipe' || normalized === 'led-pod') {
		return normalized
	}
	return undefined
}

export function isLayeredVideoObject(object: VideoObject): boolean {
	return getVideoPlayLayer(object) !== undefined
}

/** Main VT/VO takeover clip — excludes intro / bg-loop / wipe layered videos. */
export function findMainVideoObject(objects: SomeObject[]): VideoObject | undefined {
	const candidates = objects.filter(
		(object): object is VideoObject => object.objectType === ObjectType.Video && !isLayeredVideoObject(object)
	)
	// Copied preset parts can carry a blank seeded duplicate before the filled copy —
	// the copy with editorial content must win over bare array order.
	return candidates.find((object) => resolveVideoFileName(object) !== undefined) ?? candidates[0]
}

function layeredVideoSourceLayer(playLayer: VideoPlayLayer): SourceLayer {
	if (playLayer === 'wipe') return SourceLayer.PgmWipe
	if (playLayer === 'effects') return SourceLayer.PgmIntro
	return SourceLayer.LedBgLoopZoom
}

function layeredVideoCasparLayer(playLayer: VideoPlayLayer): CasparCGLayers {
	if (playLayer === 'effects') return CasparCGLayers.CasparCGPgmIntroPlayer
	if (playLayer === 'wipe') return CasparCGLayers.CasparCGPgmEffectsPlayer
	return CasparCGLayers.CasparCGClipPlayer1
}

function layeredVideoLifespan(playLayer: VideoPlayLayer, object: VideoObject, fileName?: string): PieceLifespan {
	// Overlay intros are within the part; bg-loop sticks so operators can see/control it across takes.
	// Wipes are within-part (fire on take into the story).
	// Outro jingle freezes on its last frame for the rest of the rundown (no bed restart flash).
	if (playLayer === 'effects' && isOutroVideoObject(object, fileName)) return PieceLifespan.OutOnRundownEnd
	if (playLayer === 'effects' || playLayer === 'wipe') return PieceLifespan.WithinPart
	return PieceLifespan.OutOnRundownEnd
}

/**
 * Ensure layered video paths carry the Caspar media-folder prefix.
 * RE mediaPick sometimes stores a bare basename (`wipe`) even when `subdir` is set.
 * Themed story wipes (`wipes/wipe_sjv` / `_sport` / `_pocasie`) pass through unchanged —
 * media must exist under the Caspar media folder (demo-assets / megarepo).
 */
export function normalizeLayeredVideoFileName(playLayer: VideoPlayLayer, fileName: string): string {
	const trimmed = fileName.trim().replace(/\\/g, '/')
	if (!trimmed) {
		return playLayer === 'wipe' ? DEFAULT_WIPE_FILE : playLayer === 'background' ? DEFAULT_BG_LOOP_FILE : trimmed
	}
	const playPath = toCasparPlayPath(trimmed)
	// Valid flat persistent paths use the extensionless PLAY form; deep daily paths keep
	// their source extension so expected packages point at the operator-placed NAS file.
	if (isDemoMediaPath(trimmed)) {
		return DAILY_CLIP_PATH_PATTERN.test(trimmed) ? trimmed : playPath
	}
	// Nested / legacy paths flatten to <playLayer subdir>/<basename> — never pass depth > 2.
	const basename = playPath.replace(/^.*[/\\]/, '')
	if (playLayer === 'wipe') return `wipes/${basename}`
	if (playLayer === 'background') return `loops/${basename}`
	if (playLayer === 'effects') return `assets/${basename}`
	return playPath
}

/** True when a Caspar PLAY path is the weather stinger (`wipes/wipe_pocasie`). */
export function isWipePocasieFile(fileName: string | undefined): boolean {
	return /wipe_pocasie/i.test(fileName || '')
}

/** True when a Caspar PLAY path is the outro jingle overlay. */
export function isOutroVideoFile(fileName: string | undefined): boolean {
	return /(^|\/)outro(\.|$)/i.test((fileName || '').replace(/\\/g, '/'))
}

/**
 * True when this object is the outro. The Rundown Editor piece type survives ingest
 * and wins when present — a custom-named outro is still an outro even though the
 * filename does not match. Filename detection remains as the legacy fallback for
 * objects that never carried a type.
 */
export function isOutroVideoObject(object: VideoObject, fileName?: string): boolean {
	const pieceType = object.attributes?.videoPieceType
	if (typeof pieceType === 'string' && pieceType) return pieceType === 'outro'
	return isOutroVideoFile(fileName ?? resolveVideoFileName(object) ?? object.clipName)
}

/** All playable outro effects videos in this part. */
export function findOutroVideoObjects(objects: SomeObject[]): VideoObject[] {
	return objects.filter((obj): obj is VideoObject => {
		if (obj.objectType !== ObjectType.Video) return false
		if (getVideoPlayLayer(obj) !== 'effects') return false
		// A filename-less outro-typed object generates no piece — treating it as the
		// active outro would mute beds/duck audio for a soundtrack that never plays.
		if (resolveVideoFileName(obj) === undefined) return false
		return isOutroVideoObject(obj)
	})
}

/** The first playable `assets/outro` effects video in this part, when present. */
export function findOutroVideoObject(objects: SomeObject[]): VideoObject | undefined {
	return findOutroVideoObjects(objects)[0]
}

/**
 * The earliest scheduled start among the part's playable outro cues — the one
 * boundary every consumer (audio ducking, bed end, mic ramp) must agree on, so
 * array order can never move which cue the bed or the fade follows.
 */
export function earliestOutroOffsetMs(objects: SomeObject[]): number | undefined {
	const offsets = findOutroVideoObjects(objects).map((object) => object.objectTime ?? 0)
	return offsets.length ? Math.min(...offsets) : undefined
}

/** True when this part plays `assets/outro` (or RE piece type outro) on PGM 210. */
export function partHasOutroOverlay(objects: SomeObject[]): boolean {
	return Boolean(findOutroVideoObject(objects))
}

/**
 * True when the object carries an editorially explicit fileName — not a blank copy
 * that ingest normalization default-filled. Normalization marks default-filled copies
 * with `fileNameDefaulted`; objects without the marker (e.g. not yet normalized) are
 * treated as explicit when a fileName is present.
 */
export function hasEditorialLayeredFileName(object: VideoObject): boolean {
	if (resolveVideoFileName(object) === undefined) return false
	return object.attributes?.fileNameDefaulted !== true
}

/**
 * Effective piece type for the dedupe key. Ingest-normalized objects carry
 * `videoPieceType`, but objects normalized by older blueprint versions (kept in
 * Core's ingest data and regenerated after a blueprint update) and plain videos
 * promoted onto the effects layer by the intro parser do not. For those, derive
 * intro/outro from the filename so a legacy intro overlay and outro at the same
 * start time are not collapsed into each other; anything else shares the empty
 * type bucket exactly as before.
 */
function effectiveVideoPieceType(object: VideoObject, playLayer: VideoPlayLayer): string {
	const pieceType = object.attributes?.videoPieceType
	if (typeof pieceType === 'string' && pieceType) return pieceType
	if (playLayer === 'effects') {
		return isOutroVideoFile(resolveVideoFileName(object) ?? object.clipName) ? 'outro' : 'intro'
	}
	// Non-effects layers need a canonical fallback too: an untyped copy and a copy
	// explicitly typed with the layer name are the same cue — distinct keys would
	// let both survive and fight over an exclusive Caspar layer.
	return playLayer
}

/**
 * Dedupe survivor ranking: an editorially explicit copy beats a copy that ingest
 * default-filled, and any playable copy beats a blank one — a blank first copy
 * must never shadow a playable duplicate, or generation discards it and the
 * layer goes silent.
 */
export function layeredCopyPreferenceScore(object: VideoObject): number {
	if (hasEditorialLayeredFileName(object)) return 2
	if (resolveVideoFileName(object) !== undefined) return 1
	return 0
}

/**
 * Timeline pieces for Intro overlay (PgmIntroPlayer / 210), BG loop (ClipPlayer1 / 110),
 * and PGM wipe (UI + mute; hypercomposed studios attach EffectsPlayer overlay + delayed
 * MEDIA route cut in {@link finalizeHypercomposedPart}).
 * These are NOT adlibs — they play on take so operators have absolute control.
 */
/**
 * Copied preset parts can duplicate layered videos. Each playLayer owns exactly one
 * Caspar layer, so simultaneous copies can never both play — collapse each playLayer
 * to a single object, preferring copies with an explicit editorial fileName over
 * blank seeded duplicates (wipes always fall back to a default file, so without this
 * every duplicated wipe emitted two pieces fighting over the exclusive pgm_wipe layer).
 * Exported so derived-timing logic can reason about the exact same survivor selection
 * the generated pieces use — a discarded placeholder must never shape the part clock.
 */
export function dedupeLayeredVideoObjects(objects: SomeObject[]): VideoObject[] {
	const videos = objects.filter((o): o is VideoObject => o.objectType === ObjectType.Video)
	const deduped = new Map<string, VideoObject>()
	for (const object of videos) {
		const playLayer = getVideoPlayLayer(object)
		if (!playLayer) continue
		// Group by playLayer, piece type AND start time — sequential clips on the
		// same layer (e.g. two effects overlays at different times) are legitimate
		// and survive, and so do editorially distinct pieces sharing the layer
		// (an intro overlay and an outro both map to `effects` but play on
		// different Caspar layers); only simultaneous copies of one cue can
		// never both play.
		const key = `${playLayer}|${effectiveVideoPieceType(object, playLayer)}|${object.objectTime ?? 0}`
		const existing = deduped.get(key)
		if (!existing) {
			deduped.set(key, object)
		} else if (layeredCopyPreferenceScore(object) > layeredCopyPreferenceScore(existing)) {
			deduped.set(key, object)
		}
	}
	return [...deduped.values()]
}

export function parseLayeredVideosFromObjects(
	context: ICommonContext,
	config: StudioConfig,
	objects: SomeObject[],
	/** SJV/ŠPORT SYN: the mic rides the live read — wipe mutes keep Playback ducking but leave Host open. */
	keepHostLive: boolean = false
): IBlueprintPiece[] {
	const deduped = dedupeLayeredVideoObjects(objects)

	// In hypercomposed studios vMix owns every transition: only the earliest wipe
	// becomes the part-start Take (see finalizeHypercomposedPart). Later-offset
	// wipes can never play a visual effect there — emitting them as mute-only
	// pieces would duck playback/host audio with no accompanying stinger and
	// needlessly crowd the exclusive pgm_wipe layer, so they generate nothing.
	const hypercomposed = Boolean(config.casparcg.hypercomposed)
	const earliestWipeTime = hypercomposed
		? Math.min(
				...deduped
					.filter((object) => getVideoPlayLayer(object) === 'wipe')
					.map((object) => object.objectTime ?? 0),
				Number.POSITIVE_INFINITY
			)
		: Number.POSITIVE_INFINITY

	return deduped.flatMap((object) => {
		const playLayer = getVideoPlayLayer(object)
		if (!playLayer) {
			return []
		}

		if (hypercomposed && playLayer === 'wipe' && (object.objectTime ?? 0) !== earliestWipeTime) {
			return []
		}

		if (playLayer === 'led-pod') {
			return [createLedPodHeadlinePiece(context, config, object.id, object.objectTime ?? 0)]
		}

		const rawFileName =
			resolveVideoFileName(object) ??
			(playLayer === 'background' ? DEFAULT_BG_LOOP_FILE : playLayer === 'wipe' ? DEFAULT_WIPE_FILE : undefined)
		if (!rawFileName) {
			return []
		}

		const fileName = normalizeLayeredVideoFileName(playLayer, rawFileName)

		const casparLayer = layeredVideoCasparLayer(playLayer)
		const sourceLayer = layeredVideoSourceLayer(playLayer)
		const loop = playLayer === 'background' || isTruthyAttribute(object.attributes?.loop)
		const transitionLabel =
			typeof object.attributes?.transition === 'string' && object.attributes.transition.trim()
				? object.attributes.transition.trim()
				: undefined

		const displayName =
			playLayer === 'effects'
				? `${isOutroVideoObject(object, fileName) ? 'Outro' : 'Intro'} | ${fileName}`
				: playLayer === 'wipe'
					? `Wipe${transitionLabel ? ` · ${transitionLabel}` : ''} | ${fileName}`
					: `LED Background | ${fileName}`

		// Wipes are short PGM transitions: never leave an open-ended piece covering the wipe layer.
		// Outro holds last frame for the rundown — do not end the piece when the mov ends.
		// Always resolve wipe duration through resolveWipeDurationMs so themed caps apply even
		// when RE/ingest supplies a positive duration (e.g. 2500 on wipe_sport).
		const enableDuration =
			playLayer === 'background' || (playLayer === 'effects' && isOutroVideoObject(object, fileName))
				? undefined
				: playLayer === 'wipe'
					? resolveWipeDurationMs(object.duration > 0 ? object.duration : undefined, fileName)
					: object.duration > 0
						? object.duration
						: undefined

		const skipWipeOverlay = playLayer === 'wipe' && Boolean(config.casparcg.hypercomposed)

		const timelineObjects: TimelineBlueprintExt[] = skipWipeOverlay
			? []
			: [
					literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
						id: '',
						enable: { start: 0 },
						layer: casparLayer,
						// Intro and outro share the effects player at the same priority —
						// if they ever overlap in time the winner would be ordering luck.
						// Audio ducking, the bed end and recording arming already follow
						// the outro, so the outro must win the picture too: one effective
						// cue for every consumer instead of a per-consumer split.
						priority: playLayer === 'effects' && isOutroVideoObject(object, fileName) ? 2 : 1,
						content: {
							deviceType: TSR.DeviceType.CASPARCG,
							type: TSR.TimelineContentTypeCasparCg.MEDIA,
							file: toCasparPlayPath(fileName),
							...(loop ? { loop: true } : {}),
							// Outro: hold last frame after the jingle ends (piece OutOnRundownEnd).
							...(playLayer === 'effects' && isOutroVideoObject(object, fileName) ? { loop: false } : {}),
							// Force PLAY even when Package Manager has not verified the file yet.
							...(playLayer === 'effects' ? { mixer: { volume: 1 } } : {}),
						},
					}),
				]

		if (playLayer === 'wipe') {
			const wipeMutes = keepHostLive ? getPlaybackForceMuteChannels(config) : getWipeForceMuteChannels(config)
			if (wipeMutes.length > 0) {
				timelineObjects.push({
					...getAudioObjectOnLayer(config, SisyfosLayers.ForceMute, wipeMutes),
					enable: {
						start: 0,
						...(enableDuration !== undefined ? { duration: enableDuration } : {}),
					},
				})
			}
		}

		return [
			literal<IBlueprintPiece>({
				enable: {
					start: object.objectTime ?? 0,
					duration: enableDuration,
				},
				externalId: object.id,
				name: displayName,
				lifespan: layeredVideoLifespan(playLayer, object, fileName),
				sourceLayerId: sourceLayer,
				outputLayerId: getOutputLayerForSourceLayer(sourceLayer),
				// InTransition: Sofie ignores this piece's preroll when computing part
				// toPartDelay, so look MEDIA / bed C stay Take-relative while wipe still
				// LOADBGs via childGroup = control − preroll.
				...(playLayer === 'wipe' ? { pieceType: IBlueprintPieceType.InTransition } : {}),
				content: {
					fileName,
					ignoreAudioFormat: playLayer === 'effects' || playLayer === 'wipe',
					ignoreMediaObjectStatus: playLayer === 'wipe' || playLayer === 'effects',
					timelineObjects,
				},
				expectedPackages: [
					createMediaFileExpectedPackage(context, fileName, [casparLayer], {
						includeSideEffects: playLayer !== 'background',
					}),
				],
				prerollDuration:
					playLayer === 'wipe'
						? Math.max(config.casparcgLatency, DEFAULT_WIPE_PREROLL_MS)
						: config.casparcgLatency,
			}),
		]
	})
}

export function clipToAdlib(
	context: ICommonContext,
	config: StudioConfig,
	clipObject: VideoObject
): IBlueprintAdLibPiece | undefined {
	if (isLayeredVideoObject(clipObject)) {
		// Layered videos are timeline pieces, not adlibs.
		return undefined
	}

	const props = parseClipProps(clipObject)
	if (!props) {
		return undefined
	}

	const visionMixerInput = getClipPlayerInput(config)

	return literal<IBlueprintAdLibPiece>({
		_rank: 0,
		externalId: clipObject.id,
		name: props.fileName,
		lifespan: PieceLifespan.WithinPart,
		sourceLayerId: SourceLayer.VO,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.VO),
		expectedPackages: [
			createMediaFileExpectedPackage(context, props.fileName, [getEditorialClipCasparLayer(config)], {
				includeSideEffects: false,
			}),
		],
		content: {
			fileName: props.fileName,

			timelineObjects: [
				...createVisionMixerObjects(config, visionMixerInput?.input || 0, config.casparcgLatency),

				literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
					id: '',
					enable: { start: 0 },
					layer: getEditorialClipCasparLayer(config),
					content: {
						deviceType: TSR.DeviceType.CASPARCG,
						type: TSR.TimelineContentTypeCasparCg.MEDIA,

						file: props.fileName,
					},
					priority: 1,
				}),
			],
		},
	})
}

export function parseClipsFromObjects(
	context: ICommonContext,
	config: StudioConfig,
	objects: SomeObject[]
): IBlueprintAdLibPiece[] {
	const clips = objects.filter((o): o is VideoObject => o.objectType === ObjectType.Video)

	return clips.flatMap((o) => {
		const adlib = clipToAdlib(context, config, o)
		return adlib ? [adlib] : []
	})
}
