import {
	ExpectedPackage,
	IBlueprintAdLibPiece,
	IBlueprintPart,
	IBlueprintPiece,
	IBlueprintPieceGeneric,
	IBlueprintPieceType,
	ICommonContext,
	IOnSetAsNextContext,
	ITranslatableMessage,
	PieceLifespan,
	TSR,
} from '@sofie-automation/blueprints-integration'

import { GraphicObject, ObjectType, SomeObject, VideoObject } from '../../../common/definitions/objects.js'
import { DEFAULT_WIPE_FILE } from '../../../common/definitions/rundownEditorTypes.js'
import { literal } from '../../../common/util.js'
import { getHypercomposedChannels } from '../../studio/applyConfig/mappings/casparcg.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { StudioConfig } from '../../studio/helpers/config.js'
import { CasparCGLayers, SisyfosLayers, VMixLayers } from '../../studio/layers.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { PartType } from '../definitions/index.js'
import { getAudioObjectOnLayer } from './audio.js'
import { getWipeForceMuteChannels } from './backgroundMusic.js'
import {
	applyCrossSlotWipeAirCutBias,
	DEFAULT_WIPE_DURATION_MS,
	DEFAULT_WIPE_PREROLL_MS,
	earliestOutroOffsetMs,
	getVideoPlayLayer,
	isPgmWipeEffectsLayer,
	isWipePocasieFile,
	layeredCopyPreferenceScore,
	normalizeLayeredVideoFileName,
	partHasOutroOverlay,
	pgmWipeEffectsLayerForFile,
	resolveWipeAirCutMs,
	resolveWipeDurationMs,
	WIPE_FRAME_MS,
	wipePlayoutLatencyFromConfig,
} from './clips.js'
import { delayCountupRevealToWipeEnd } from './countupReveal.js'
import { DOUBLEBOX_LOOP_FILE } from './doubleboxLoop.js'
import { createFullBgLoopPiece } from './fullBgLoop.js'
import {
	createLastHeadlineHoldMediaObject,
	LAST_HEADLINE_HOLD_INTO_INTRO_MS,
	LAST_HEADLINE_HOLD_PIECE_SUFFIX,
	partHasIluZaverObject,
} from './graphics.js'
import { createMediaFileExpectedPackage, toCasparPlayPath } from './mediaPackages.js'
import { createLookCameraClearTimelineObject, createVMixLookCameraTimelineObjects } from './pgmCamera.js'
import {
	createVMixTakeTimelineObjects,
	getVmixCameraInput,
	getVmixLookFeedInput,
	getVmixLookInput,
	usesVmixProgram,
	VMIX_HARD_CUT_RESUME_LEAD_MS,
	VMIX_STINGER_PREVIEW_LEAD_MS,
	vmixOutgoingOffAirMs,
	vmixStingerForWipeFile,
} from './visionMixer.js'

export type LookSlot = 'A' | 'B'

/** Editorial look layout: DoubleBox frame vs Full (independent of physical A/B channel). */
export type LookKind = 'doublebox' | 'full'

/** Default Take-relative air cut for classical `wipes/wipe` (cover-centre + latency). */
const DEFAULT_WIPE_AIR_CUT_MS = resolveWipeAirCutMs(undefined, DEFAULT_WIPE_DURATION_MS, DEFAULT_WIPE_FILE)

/** Opposite physical look channel (idle when `slot` is on PGM). */
export function otherLookSlot(slot: LookSlot): LookSlot {
	return slot === 'A' ? 'B' : 'A'
}

/** Default wait so CEF + clips can cue on the idle BG channel before a wiped Take. */
export const DEFAULT_LOOK_PREROLL_MS = 1500

/**
 * Hard-cut only: brief beat after outgoing `CG STOP` before the next L3D ADDs.
 * Wiped Takes must not use this — the wipe covers from frame 0; delaying the
 * overlay/route made Take look like a hard cut (tear/glitch) then a late sting.
 */
export const L3D_OUT_MS = 200

/**
 * Minimum look-MEDIA postroll so Sofie can hold the previous picture into the
 * next Take's wipe keepalive window.
 *
 * Sofie piece groups end at `control.end + postrollDuration`. The next part's
 * `previousPartKeepaliveDuration` (editorial RE `cutPoint`) only keeps picture
 * if this postroll is ≥ that keepalive. Inlining 2500 ({@link DEFAULT_WIPE_DURATION_MS})
 * avoids reading clips.ts at module init (webpack CJS: clips → baseline → pgmLook).
 */
export const LOOK_MEDIA_POSTROLL_MS = 2500

/**
 * Short finite EMPTY for hard-cut look-ILU pulse clears (not wiped). Kept at the
 * default cover-frame length so a lingering weather map dies quickly without
 * riding an open-ended EMPTY into the next Take.
 */
export const LOOK_ILU_HARD_CUT_CLEAR_MS = 380

/**
 * Same-slot / cross-slot hard cuts: delay incoming look PLAY (and cross-slot
 * `route://` flip) by this many ms so previous keepalive can cover Caspar's
 * cold-PLAY seam. Two frames @50fps.
 *
 * Must stay **strictly less** than {@link LOOK_HARD_CUT_KEEPALIVE_MS} — abutting
 * delay===keepalive (#120) still flashed black when incoming PLAY lagged a frame.
 */
export const LOOK_HARD_CUT_INCOMING_DELAY_MS = WIPE_FRAME_MS * 2

/** CUT hold on PGM route PLAYs; covers the stale frames queued by the lookahead LOADBG. */
export const LOOK_ROUTE_STALE_FRAME_HOLD_MS = WIPE_FRAME_MS * 3

/**
 * @deprecated Prefer {@link LOOK_HARD_CUT_INCOMING_DELAY_MS} / {@link LOOK_HARD_CUT_KEEPALIVE_MS}.
 * Kept as an alias of the incoming delay for leave-weather (+2f under cover) call sites.
 */
export const LOOK_HARD_CUT_OVERLAP_MS = LOOK_HARD_CUT_INCOMING_DELAY_MS

/**
 * Floor for Caspar cold PLAY→first-frame on look clips after LOAD/PAUSE is not
 * available (same-slot hard cuts). Operator Caspar logs (2026-09-28): Latency
 * 4–14 frames @50fps on SYN/ILU. Keepalive must cover delay + this floor or
 * baseline Full `loops/bg_loop` fills the hole on `route://4`.
 */
export const LOOK_HARD_CUT_CASPAR_LATENCY_MS = WIPE_FRAME_MS * 14

/**
 * Extra frames past the Caspar latency floor before cross-slot `route://` flips.
 * Abutting first-frame === route (#120/#122) still blinked black when Latency hit
 * the 14f ceiling after hot-PLAY at {@link LOOK_HARD_CUT_INCOMING_DELAY_MS}.
 * Capture audit (DB/ILU TARABA → SYN CLUSTER KOLIKOVA): +1f headroom removed the
 * remaining single black frame after #123’s 2f pad. Hold an extra frame (3f→4f) so
 * the incoming look still owns the last frame under cover when Caspar's hot-PLAY
 * lands at the latency ceiling — one-frame-longer overlap at the cut.
 */
export const LOOK_HARD_CUT_ROUTE_HEADROOM_MS = WIPE_FRAME_MS * 4

/**
 * Hold previous look MEDIA this long into the next hard-cut Take.
 * delay + Caspar latency floor + route headroom so same-slot cold PLAY / cross-slot
 * hot-PLAY cannot open a seam filled by baseline `bg_loop` or black.
 * Cross-slot idle looks use {@link applyHardCutIdleLookHotCue} instead (LOADBG).
 */
export const LOOK_HARD_CUT_KEEPALIVE_MS =
	LOOK_HARD_CUT_INCOMING_DELAY_MS + LOOK_HARD_CUT_CASPAR_LATENCY_MS + LOOK_HARD_CUT_ROUTE_HEADROOM_MS

/**
 * Outgoing look-MEDIA postroll on **hard-cut** Takes (no wipe on this part).
 * Kept near cover-frame + keepalive — full wipe-style postroll (2500) on hard cuts
 * made `bg_loop` / companion loops linger on DB↔Full switches.
 * Must be ≥ {@link LOOK_HARD_CUT_KEEPALIVE_MS}.
 */
export const LOOK_HARD_CUT_POSTROLL_MS = LOOK_ILU_HARD_CUT_CLEAR_MS + LOOK_HARD_CUT_KEEPALIVE_MS

/**
 * Same-slot wiped Takes (DB→DB / Full→Full): cold PLAY of incoming look MEDIA at the
 * air cut lands late vs the classical cover centre. Operator frame-by-frame:
 * GABIKA AVIZO→FERENCAK needed ~2f lead (#123); ESTOK→cifare still showed the cut
 * **3f too late** under that lead — raise to **5f** so cold-PLAY first frame meets
 * cover. Cover window is 4f @50fps (Resolve source frames 19–20), so a take that
 * only needed 2f stays inside cover. Wipe overlay / PGM route keep the full air cut.
 * Leave-weather Full→ZAVER skips this lead (see {@link LEAVE_WEATHER_WIPE_AIR_CUT_LAG_MS}).
 */
export const SAME_SLOT_WIPE_AIR_CUT_LEAD_MS = WIPE_FRAME_MS * 5

/**
 * Leave Počasie into wiped ZAVER / tip (Full→Full with `ilu-zaver`): weather stack
 * teardown + classical wipe after `wipe_pocasie` made the look cut **6f early** vs
 * cover (capture: Počasie → ILU AVIZO SAKOVA) when same-slot lead also advanced
 * the cut. Skip the same-slot lead and lag the look / WX-hide cut by this many ms
 * past the air cut so the switch stays under solid cover.
 */
export const LEAVE_WEATHER_WIPE_AIR_CUT_LAG_MS = WIPE_FRAME_MS * 4

/**
 * `wipe_pocasie` Take: CG ADD lands this long after Take — early enough that
 * the CEF load warms under the wipe cover. The template sits paused on its
 * first frame (empty data ⇒ no content cards) until the real-data UPDATE at
 * the sting's last frame starts the cascade on air.
 */
export const POCASIE_L3D_PRELOAD_MS = 400

/** Intro parts hold the last headline's L3D + clip ~1 s past the boundary, then hard-cut. */
function isIntroRawType(rawType: string | undefined): boolean {
	return /intro/i.test(rawType || '')
}

export const LOOK_A_LAYERS = {
	/** Sticky bg_loop underlay — remapped with the look; never hot-cued / EMPTYed. */
	bgLoop: CasparCGLayers.CasparCGLookBgLoop,
	clip: CasparCGLayers.CasparCGClipPlayer2,
	camera: CasparCGLayers.CasparCGPgmCamera,
	ilu: CasparCGLayers.CasparCGPgmIluPlayer,
	doubleBoxLoop: CasparCGLayers.CasparCGPgmDoubleBoxLoop,
	insideIlu: CasparCGLayers.CasparCGGraphicsInsideIlu,
	lowerThird: CasparCGLayers.CasparCGGraphicsPgmLowerThird,
} as const

export const LOOK_B_LAYERS = {
	bgLoop: CasparCGLayers.CasparCGLookBgLoopB,
	clip: CasparCGLayers.CasparCGClipPlayer2B,
	camera: CasparCGLayers.CasparCGPgmCameraB,
	ilu: CasparCGLayers.CasparCGPgmIluPlayerB,
	doubleBoxLoop: CasparCGLayers.CasparCGPgmDoubleBoxLoopB,
	insideIlu: CasparCGLayers.CasparCGGraphicsInsideIluB,
	lowerThird: CasparCGLayers.CasparCGGraphicsPgmLowerThirdB,
} as const

export type LookLayers = {
	bgLoop: CasparCGLayers
	clip: CasparCGLayers
	camera: CasparCGLayers
	ilu: CasparCGLayers
	doubleBoxLoop: CasparCGLayers
	insideIlu: CasparCGLayers
	lowerThird: CasparCGLayers
}

const LOOK_A_TO_B: Readonly<Record<string, string>> = {
	[VMixLayers.VMixLookInputA]: VMixLayers.VMixLookInputB,
	[VMixLayers.VMixLookInputAAudio]: VMixLayers.VMixLookInputBAudio,
	[LOOK_A_LAYERS.bgLoop]: LOOK_B_LAYERS.bgLoop,
	[LOOK_A_LAYERS.clip]: LOOK_B_LAYERS.clip,
	[LOOK_A_LAYERS.camera]: LOOK_B_LAYERS.camera,
	[LOOK_A_LAYERS.ilu]: LOOK_B_LAYERS.ilu,
	[LOOK_A_LAYERS.doubleBoxLoop]: LOOK_B_LAYERS.doubleBoxLoop,
	[LOOK_A_LAYERS.insideIlu]: LOOK_B_LAYERS.insideIlu,
	[LOOK_A_LAYERS.lowerThird]: LOOK_B_LAYERS.lowerThird,
}

const LOOK_B_TO_A: Readonly<Record<string, string>> = Object.fromEntries(
	Object.entries<string>(LOOK_A_TO_B).map(([layerA, layerB]) => [layerB, layerA])
)

const LOOK_A_SWAP_LAYER_IDS = new Set<string>(Object.keys(LOOK_A_TO_B))
const LOOK_B_SWAP_LAYER_IDS = new Set<string>(Object.values<string>(LOOK_A_TO_B))

function layerIsOnLookSlot(layer: string, slot: LookSlot): boolean {
	return (slot === 'A' ? LOOK_A_SWAP_LAYER_IDS : LOOK_B_SWAP_LAYER_IDS).has(layer)
}

/** Compose MEDIA that Takes LOADBG / hot-PLAY / EMPTY — excludes sticky bg_loop. */
const LOOK_COMPOSE_LAYERS = new Set<string>([
	LOOK_A_LAYERS.clip,
	LOOK_A_LAYERS.camera,
	LOOK_A_LAYERS.ilu,
	LOOK_A_LAYERS.doubleBoxLoop,
	LOOK_A_LAYERS.insideIlu,
	LOOK_A_LAYERS.lowerThird,
	LOOK_B_LAYERS.clip,
	LOOK_B_LAYERS.camera,
	LOOK_B_LAYERS.ilu,
	LOOK_B_LAYERS.doubleBoxLoop,
	LOOK_B_LAYERS.insideIlu,
	LOOK_B_LAYERS.lowerThird,
])

/**
 * vMix studios: every look-compose MEDIA object on these layers is priority 1 —
 * identical file/seek at equal priority + equal start diffs clean instead of a
 * later-id EMPTY shadowing the incoming look (superfly-timeline: equal priority
 * resolves by later start / id order). L3D templates, bg_loop, wipe/route and
 * calibration layers are excluded; ad-libs keep their +10.
 */
const VMIX_LOOK_COMPOSE_MEDIA_LAYERS = new Set<string>([
	LOOK_A_LAYERS.clip,
	LOOK_A_LAYERS.camera,
	LOOK_A_LAYERS.ilu,
	LOOK_A_LAYERS.doubleBoxLoop,
	LOOK_B_LAYERS.clip,
	LOOK_B_LAYERS.camera,
	LOOK_B_LAYERS.ilu,
	LOOK_B_LAYERS.doubleBoxLoop,
])

/** Sofie layers for the dual always-live PGM routes (A=bgA, B=bgB). */
export const PGM_ROUTE_LAYERS = {
	A: CasparCGLayers.CasparCGPgmRouteA,
	B: CasparCGLayers.CasparCGPgmRoute,
} as const

export function isPgmRouteLayer(layer: string): boolean {
	return layer === (PGM_ROUTE_LAYERS.A as string) || layer === (PGM_ROUTE_LAYERS.B as string)
}

export function isHypercomposedStudio(config: StudioConfig): boolean {
	return Boolean(config.casparcg.hypercomposed)
}

/**
 * Preferred physical slot for a look kind (docs / baseline underlay only).
 * Live Takes **ping-pong** via {@link resolveLookSlotForPart} so every on-air
 * cut builds on the idle channel (LOAD+RESUME) — kind no longer locks A/B.
 * - DoubleBox preferred → `'A'` / `bgChannelA` (default Caspar **3**)
 * - Full preferred → `'B'` / `bgChannelB` (default **4**)
 */
export function lookSlotForKind(kind: LookKind): LookSlot {
	return kind === 'doublebox' ? 'A' : 'B'
}

/** Editorial look kind from RE rawType / DoubleBox ILU graphic (not physical slot). */
export function lookKindForPart(rawType: string | undefined, objects: SomeObject[]): LookKind {
	return isDoubleBoxLook(rawType, objects) ? 'doublebox' : 'full'
}

/** True when this part should compose with the DoubleBox frame (FILL + db_loop). */
export function isDoubleBoxLook(rawType: string | undefined, objects: SomeObject[]): boolean {
	// ZAVER+AVIZO: an active `gfx/ilu-zaver` marks the closing avízo — always a Full
	// look. A stray `doublebox` type / `doublebox-ilu` object must not resurrect the shell.
	if (partHasIluZaverObject(objects)) return false
	if (/doublebox|double-box/i.test(rawType || '')) return true
	return objects.some((obj) => {
		if (obj.objectType !== ObjectType.Graphic) return false
		if ((obj as { isAdlib?: boolean }).isAdlib) return false
		const clip = String((obj as GraphicObject).clipName || '').toLowerCase()
		return clip === 'gfx/doublebox-ilu'
	})
}

/**
 * Tracks the last on-air look slot so non-look parts (Remote / Titles / DVE) can
 * peek a stable underlay. Look-bearing Takes claim the **idle** opposite of peek
 * (ping-pong) so compose MEDIA always LOADBGs off-air before `route://` flips.
 */
export interface LookSlotSequence {
	/** Remember the slot used by the latest look-bearing (or intro) part. */
	claim(slot: LookSlot): LookSlot
	/** Claim the idle channel (opposite of {@link peek}). */
	claimIdle(): LookSlot
	/** Last claimed slot, or `'B'` (baseline PGM `route://4`) if none yet — does not change state. */
	peek(): LookSlot
	/** True after at least one look-bearing / intro claim this generation. */
	hasClaimed(): boolean
}

export function createLookSlotSequence(): LookSlotSequence {
	let last: LookSlot | undefined
	let claimed = false
	return {
		claim(slot: LookSlot): LookSlot {
			last = slot
			claimed = true
			return slot
		},
		claimIdle(): LookSlot {
			const idle = otherLookSlot(last ?? 'B')
			last = idle
			claimed = true
			return idle
		},
		peek(): LookSlot {
			// Default B — baseline PGM is `route://4`; first look-bearing claims idle A.
			return last ?? 'B'
		},
		hasClaimed(): boolean {
			return claimed
		},
	}
}

/** Rundown id for the active blueprint generation (set by {@link beginLookSlotGeneration}). */
let activeLookSlotGenerationRundownId: string | undefined

const lookSlotSequencesByRundownId = new Map<string, LookSlotSequence>()

/** Start a fresh look-slot sequence for this rundown (called from getRundown). */
export function beginLookSlotGeneration(rundownId: string): void {
	lookSlotSequencesByRundownId.delete(rundownId)
	activeLookSlotGenerationRundownId = rundownId
}

/** Shared sequence for all segments in the current rundown generation. */
export function getLookSlotSequenceForGeneration(rundownId: string): LookSlotSequence {
	if (activeLookSlotGenerationRundownId !== rundownId) {
		beginLookSlotGeneration(rundownId)
	}

	let sequence = lookSlotSequencesByRundownId.get(rundownId)
	if (!sequence) {
		sequence = createLookSlotSequence()
		lookSlotSequencesByRundownId.set(rundownId, sequence)
	}
	return sequence
}

/** Test helper — vitest shares the module between cases. */
export function resetLookSlotGenerationForTests(): void {
	lookSlotSequencesByRundownId.clear()
	activeLookSlotGenerationRundownId = undefined
}

export function getLookLayers(slot: LookSlot): LookLayers {
	return slot === 'B' ? LOOK_B_LAYERS : LOOK_A_LAYERS
}

export function getLookCasparChannel(config: StudioConfig, slot: LookSlot): number {
	const channels = getHypercomposedChannels({ studio: config })
	return slot === 'B' ? channels.bgChannelB : channels.bgChannelA
}

export function getLookPrerollMs(config: StudioConfig): number {
	const raw = config.casparcg.hypercomposed?.lookPrerollMs
	if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
		return Math.floor(raw)
	}
	return DEFAULT_LOOK_PREROLL_MS
}

export function isLookComposeLayer(layer: string): boolean {
	return LOOK_COMPOSE_LAYERS.has(layer)
}

export function findWipeVideoObject(objects: SomeObject[]): VideoObject | undefined {
	const wipes = objects.filter(
		(object): object is VideoObject =>
			object.objectType === ObjectType.Video && getVideoPlayLayer(object) === 'wipe'
	)
	if (wipes.length === 0) return undefined
	// The transition fires at part start — only the earliest-scheduled wipe drives it.
	// Later wipes are independent editorial effects; their cutPoint must not move the
	// initial cut outside the first wipe's cover frame.
	const earliest = Math.min(...wipes.map((wipe) => wipe.objectTime ?? 0))
	const atTransition = wipes.filter((wipe) => (wipe.objectTime ?? 0) === earliest)
	// Pick the same copy layered-video dedupe would retain — the full
	// explicit/default-filled/blank ranking, first copy winning ties — so transition
	// timing always resolves from the object that actually generates the piece.
	let best = atTransition[0]
	for (const object of atTransition.slice(1)) {
		if (layeredCopyPreferenceScore(object) > layeredCopyPreferenceScore(best)) best = object
	}
	return best
}

/**
 * The generated piece belonging to the selected wipe object — matched by externalId,
 * not array order: with multiple time-offset wipes the first PgmWipe piece can belong
 * to a later wipe, and transforming it would detach the overlay the timing was resolved from.
 */
function findWipePieceForObject(pieces: IBlueprintPiece[], wipe: VideoObject | undefined): IBlueprintPiece | undefined {
	const wipePieces = pieces.filter((piece) => piece.sourceLayerId === (SourceLayer.PgmWipe as string))
	if (wipe) {
		return wipePieces.find((piece) => piece.externalId === wipe.id) ?? wipePieces[0]
	}
	return wipePieces[0]
}

/** Map a slot-A layer id onto `slot` via {@link LOOK_A_TO_B} (identity for A). */
function remapLayerId(layer: string, slot: LookSlot): string {
	if (slot === 'A') return layer
	return LOOK_A_TO_B[layer] ?? layer
}

/**
 * Remap every Caspar layer id in `pieces` (and their expected-package layer
 * lists) from slot A to `slot` — pieces are authored on the A set and swapped
 * onto B when the take claims the B channel. No-op for slot A.
 */
export function remapLookLayers(pieces: IBlueprintPieceGeneric[], slot: LookSlot): void {
	if (slot === 'A') return

	for (const piece of pieces) {
		for (const obj of piece.content.timelineObjects ?? []) {
			obj.layer = remapLayerId(String(obj.layer), slot)
		}
		for (const pkg of piece.expectedPackages ?? []) {
			if (!('layers' in pkg) || !Array.isArray(pkg.layers)) continue
			pkg.layers = pkg.layers.map((layer) => remapLayerId(String(layer), slot))
		}
	}
}

/** True when a look piece still opens native live capture (should not happen after ch5 ingest). */
function isLiveCameraProducerFile(file: unknown): boolean {
	if (typeof file !== 'string') return false
	const lower = file.toLowerCase().trim()
	return lower.startsWith('dshow://') || lower.startsWith('v4l2://') || lower.startsWith('decklink://')
}

function isLiveCameraTimelineContent(content: { type?: string; file?: unknown; inputType?: string }): boolean {
	if (content?.type === TSR.TimelineContentTypeCasparCg.INPUT && content.inputType === 'decklink') {
		return true
	}
	return content?.type === TSR.TimelineContentTypeCasparCg.MEDIA && isLiveCameraProducerFile(content.file)
}

function pieceUsesLiveCameraProducer(piece: IBlueprintPiece): boolean {
	return (piece.content.timelineObjects ?? []).some((obj) => {
		const content = obj.content as { type?: string; file?: unknown; inputType?: string }
		return isLiveCameraTimelineContent(content)
	})
}

function applyLookPreroll(pieces: IBlueprintPiece[], prerollMs: number): void {
	if (prerollMs <= 0) return

	for (const piece of pieces) {
		const objs = piece.content.timelineObjects ?? []
		const usesLook = objs.some((obj) => isLookComposeLayer(String(obj.layer)))
		if (!usesLook) continue
		// L3D HTML templates: ADD timing is Take-relative via applyL3dTakeOffsets.
		// Inflating prerollDuration on those pieces made Sofie hold the CG until
		// Take+preroll+enable (~4s after wipe CLEAR). Media LOADBG preroll stays.
		const hasL3dTemplate = objs.some((obj) => {
			const layer = String(obj.layer)
			if (!L3D_TEMPLATE_LAYERS.has(layer)) return false
			return isCasparTemplate(obj.content as { type?: string })
		})
		if (hasL3dTemplate) continue
		// Editorial look MEDIA (VO/VT clips, ILU, weather map): same Sofie hold —
		// piece.prerollDuration delayed audible/visible start ~1.2–1.5s after wipe end
		// (SJV ILU audio, sport leak under wipe_pocasie). Wipe piece already has
		// DEFAULT_WIPE_PREROLL_MS for LOADBG on the sting.
		const sourceId = String(piece.sourceLayerId)
		if (
			sourceId === (SourceLayer.VO as string) ||
			sourceId === (SourceLayer.VT as string) ||
			sourceId === (SourceLayer.GFX as string) ||
			// DoubleBox frame + Full companion loop: Sofie hold opened a black hole after
			// keepalive ended at cut while incoming db_loop waited Take+preroll.
			sourceId === (SourceLayer.PgmDoubleBoxLoop as string) ||
			sourceId === (SourceLayer.FullBgLoop as string)
		) {
			continue
		}
		const hasEditorialLookMedia = objs.some((obj) => {
			const layer = String(obj.layer)
			const content = obj.content as { type?: string; file?: string }
			if (!isCasparMedia(content) || content.file === 'EMPTY') return false
			return (
				layer === (LOOK_A_LAYERS.clip as string) ||
				layer === (LOOK_B_LAYERS.clip as string) ||
				layer === (LOOK_A_LAYERS.ilu as string) ||
				layer === (LOOK_B_LAYERS.ilu as string) ||
				layer === (CasparCGLayers.CasparCGIluPlayer as string)
			)
		})
		if (hasEditorialLookMedia) continue
		// Look CAM is MEDIA route://5 — same Sofie hold risk on wiped DB Takes.
		const hasLookRouteCamera = objs.some((obj) => {
			const layer = String(obj.layer)
			if (layer !== (LOOK_A_LAYERS.camera as string) && layer !== (LOOK_B_LAYERS.camera as string)) return false
			const content = obj.content as { type?: string; file?: string }
			return isCasparMedia(content) && typeof content.file === 'string' && content.file.startsWith('route://')
		})
		if (hasLookRouteCamera) continue
		// Native DeckLink/dshow must not LOADBG on look layers (ingest helper owns the device).
		// Look CAM is normally MEDIA route://5 — safe to preroll; skip only if a piece still has INPUT.
		if (pieceUsesLiveCameraProducer(piece)) continue
		piece.prerollDuration = Math.max(piece.prerollDuration ?? 0, prerollMs)
	}
}

/**
 * Same-slot hard cut: delay look compose MEDIA that would otherwise PLAY at Take so
 * previousPartKeepaliveDuration can hold the outgoing picture across
 * {@link LOOK_HARD_CUT_INCOMING_DELAY_MS}. Skips EMPTY clears, L3D templates, and continuous
 * `db_loop` (must not blink between DoubleBoxes).
 *
 * Do **not** LOAD/PAUSE (`playing: false`) here — same-slot would replace the on-air
 * outgoing clip. True overlap comes from keepalive covering delay + Caspar latency
 * ({@link LOOK_HARD_CUT_KEEPALIVE_MS}).
 */
function delayHardCutLookMedia(pieces: IBlueprintPiece[], delayMs: number): void {
	if (delayMs <= 0) return
	for (const piece of pieces) {
		for (const obj of piece.content.timelineObjects ?? []) {
			const layer = String(obj.layer)
			if (!isLookComposeLayer(layer) || L3D_TEMPLATE_LAYERS.has(layer)) continue
			const content = obj.content as { type?: string; file?: string }
			if (!isCasparMedia(content) || content.file === 'EMPTY') continue
			if (
				layer === (LOOK_A_LAYERS.doubleBoxLoop as string) ||
				layer === (LOOK_B_LAYERS.doubleBoxLoop as string)
			) {
				continue
			}
			shiftEnableStartIfAtTake(obj, delayMs)
		}
	}
}

/**
 * Cross-slot hard cut onto the **idle** look channel: LOAD/PAUSE compose MEDIA from
 * Take, then hot PLAY at `playAtMs`. The PGM `route://` flip is delayed separately
 * (see {@link LOOK_HARD_CUT_KEEPALIVE_MS}) so the first frame is ready before PGM
 * leaves the previous channel — otherwise baseline Full `loops/bg_loop` (or black)
 * flashes for Caspar Latency 4–14f.
 *
 * Same pattern as wiped {@link applyL3dTakeOffsets} `preloadIdleLookMedia`. Skips
 * EMPTY, L3D templates, and continuous `db_loop`. Preserves editorial `seek` on
 * clips; defaults to 0 only when unset. Look CAM `route://5` is unchanged (no seek).
 */
function applyHardCutIdleLookHotCue(pieces: IBlueprintPiece[], playAtMs: number): void {
	if (playAtMs < 0) return
	for (const piece of pieces) {
		for (const obj of piece.content.timelineObjects ?? []) {
			const layer = String(obj.layer)
			if (!isLookComposeLayer(layer) || L3D_TEMPLATE_LAYERS.has(layer)) continue
			const content = obj.content as { type?: string; file?: string; seek?: number }
			if (!isCasparMedia(content) || content.file === 'EMPTY') continue
			if (
				layer === (LOOK_A_LAYERS.doubleBoxLoop as string) ||
				layer === (LOOK_B_LAYERS.doubleBoxLoop as string)
			) {
				continue
			}
			const isRoute = typeof content.file === 'string' && content.file.startsWith('route://')
			if (isRoute) {
				applyCasparHotPlayCue(obj as TimelineBlueprintExt, playAtMs)
				continue
			}
			const seekMs = typeof content.seek === 'number' && Number.isFinite(content.seek) ? content.seek : 0
			applyCasparHotPlayCue(obj as TimelineBlueprintExt, playAtMs, { seekMs })
		}
	}
}

/**
 * Full-channel underlay as MEDIA `route://N` (not TSR ROUTE).
 * casparcg-state `setDefaultValue` coerces ROUTE `layer` null/undefined → 0, so AMCP
 * becomes `route://N-0` (empty layer → black PGM) instead of the full mix `route://N`.
 */
export function createFullChannelRouteContent(
	channel: number,
	mixer?: TSR.Mixer,
	/** Hard cuts only: CUT hold (ms) that drains stale frames queued in the LOADBG'd route. */
	cutHoldMs: number = 0
): TSR.TimelineContentCCGMedia {
	return {
		deviceType: TSR.DeviceType.CASPARCG,
		type: TSR.TimelineContentTypeCasparCg.MEDIA,
		file: `route://${channel}`,
		noStarttime: true,
		...(mixer ? { mixer } : {}),
		...(cutHoldMs > 0 ? { transitions: { inTransition: { type: TSR.Transition.CUT, duration: cutHoldMs } } } : {}),
	}
}

/** Parse `route://3` / `route://3-0` style MEDIA files back to the Caspar channel. */
export function parseRouteMediaChannel(file: unknown): number | undefined {
	if (typeof file !== 'string') return undefined
	const match = /^route:\/\/(\d+)(?:-\d+)?$/i.exec(file.trim())
	if (!match) return undefined
	return Number(match[1])
}

/** Mixer for a dual PGM route layer — visible carries picture + audio. */
function pgmRouteMixer(visible: boolean): TSR.Mixer {
	return {
		opacity: visible ? 1 : 0,
		volume: visible ? 1 : 0,
	}
}

/**
 * Default (flag-off) path — dual always-live PGM routes: layer A always `route://bgA`,
 * layer B always `route://bgB`. A cut enables the target first (opacity/volume 1),
 * then disables the other — never re-PLAYs a route producer (Caspar black-frame race
 * on channel 2).
 *
 * Until `routeStartMs`, the previous slot stays visible so wiped Takes keep the old
 * look under the sting; at `routeStartMs` the mixer swaps under cover.
 */
export function createPgmRouteTimelineObjects(
	config: StudioConfig,
	slot: LookSlot,
	options?: { routeStartMs?: number; previousSlot?: LookSlot }
): TimelineBlueprintExt<TSR.TimelineContentCCGMedia>[] {
	return createDualRouteTimelineObjects(config, slot, options)
}

function createDualRouteTimelineObjects(
	config: StudioConfig,
	slot: LookSlot,
	options?: { routeStartMs?: number; previousSlot?: LookSlot }
): TimelineBlueprintExt<TSR.TimelineContentCCGMedia>[] {
	const channels = getHypercomposedChannels({ studio: config })
	const routeStartMs = Math.max(0, Math.floor(options?.routeStartMs ?? 0))
	// Before the switch, keep the previous look on PGM (wipe cover / hard-cut keepalive).
	// Default previous = B (baseline) when unset.
	const holdSlot: LookSlot = options?.previousSlot ?? (routeStartMs > 0 ? otherLookSlot(slot) : slot)
	const holdA = holdSlot === 'A'
	const liveA = slot === 'A'

	const makeRoute = (
		channel: number,
		layer: CasparCGLayers,
		holdVisible: boolean,
		liveVisible: boolean
	): TimelineBlueprintExt<TSR.TimelineContentCCGMedia> => {
		const obj = literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
			id: '',
			enable: { start: 0 },
			layer,
			priority: 1,
			content: createFullChannelRouteContent(channel, pgmRouteMixer(holdVisible)),
		})
		if (routeStartMs > 0 && holdVisible !== liveVisible) {
			obj.keyframes = [
				{
					id: '',
					enable: { start: routeStartMs },
					content: {
						deviceType: TSR.DeviceType.CASPARCG,
						type: TSR.TimelineContentTypeCasparCg.MEDIA,
						mixer: pgmRouteMixer(liveVisible),
					},
				},
			]
		}
		return obj
	}

	// Order: enable target first, then disable the other (AMCP order ≈ timeline order).
	return slot === 'A'
		? [
				makeRoute(channels.bgChannelA, PGM_ROUTE_LAYERS.A, holdA, liveA),
				makeRoute(channels.bgChannelB, PGM_ROUTE_LAYERS.B, !holdA, !liveA),
			]
		: [
				makeRoute(channels.bgChannelB, PGM_ROUTE_LAYERS.B, !holdA, !liveA),
				makeRoute(channels.bgChannelA, PGM_ROUTE_LAYERS.A, holdA, liveA),
			]
}

/**
 * @deprecated Prefer {@link createPgmRouteTimelineObjects}. Returns the **live** slot's
 * route object only (tests / call sites that still expect a single timeline object).
 */
export function createPgmRouteTimelineObject(
	config: StudioConfig,
	slot: LookSlot,
	_wipeFile?: string,
	options?: { routeStartMs?: number; previousSlot?: LookSlot }
): TimelineBlueprintExt<TSR.TimelineContentCCGMedia> {
	const objs = createPgmRouteTimelineObjects(config, slot, {
		routeStartMs: options?.routeStartMs ?? 0,
		previousSlot: options?.previousSlot,
	})
	const liveLayer = slot === 'A' ? PGM_ROUTE_LAYERS.A : PGM_ROUTE_LAYERS.B
	return objs.find((obj) => obj.layer === liveLayer) ?? objs[0]
}

/**
 * Alpha-only wipe overlay mixer for PGM 205.
 *
 * Do **not** set `chroma` — even `Chroma.NONE` makes playout emit
 * `MIXER … CHROMA 0 undefined …` (broken AMCP). Do **not** set
 * `straightAlpha` on a layer: casparcg-state only emits it when
 * `layerNo === -1` as channel `MIXER STRAIGHT_ALPHA_OUTPUT` (DeckLink
 * key/fill output), never as a per-layer “treat clip as straight alpha”
 * switch. Caspar’s compositor always expects **premultiplied** content.
 */
export const PGM_WIPE_OVERLAY_MIXER: NonNullable<TSR.TimelineContentCCGMedia['mixer']> = {
	keyer: false,
	blend: TSR.BlendMode.NORMAL,
	opacity: 1,
	fill: { x: 0, y: 0, xScale: 1, yScale: 1 },
	volume: 1,
}

/**
 * Remastered `wipes/wipe*.mov` are straight (non-premul) alpha. Without this
 * FILTER, opaque wipe graphics look semi-translucent wherever alpha is soft —
 * Caspar composites as if RGB were already ×α.
 * Maps to AMCP `PLAY … FILTER premultiply=inplace=1`.
 */
export const PGM_WIPE_STRAIGHT_TO_PREMUL_FILTER = 'premultiply=inplace=1'

/**
 * One sticky cue per wipe EffectsPlayer (205–208). Priority 0 + `while:1` keeps
 * LOADBG alive when Sofie lookahead resolves to nothing — without this, TSR emits
 * `LOADBG … "EMPTY"` and destroys the next Take's PRELOAD (cold PLAY 10–14f late).
 * Opacity 0 / volume 0 so idle stings stay off PGM until a WithinPart wipe piece
 * (priority 1) hot-PLAYs with full opacity.
 */
export const STICKY_PGM_WIPE_FILES: ReadonlyArray<{ file: string; layer: CasparCGLayers }> = [
	{ file: DEFAULT_WIPE_FILE, layer: CasparCGLayers.CasparCGPgmEffectsPlayer },
	{ file: 'wipes/wipe_sjv', layer: CasparCGLayers.CasparCGPgmEffectsPlayerSjv },
	{ file: 'wipes/wipe_sport', layer: CasparCGLayers.CasparCGPgmEffectsPlayerSport },
	{ file: 'wipes/wipe_pocasie', layer: CasparCGLayers.CasparCGPgmEffectsPlayerPocasie },
]

/** Baseline timeline: paused opacity-0 wipe cues on every PGM EffectsPlayer layer. */
export function createStickyWipeBaselineTimeline(): TimelineBlueprintExt<TSR.TimelineContentCCGMedia>[] {
	return STICKY_PGM_WIPE_FILES.map(({ file, layer }) =>
		literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
			id: '',
			enable: { while: 1 },
			priority: 0,
			layer,
			content: {
				deviceType: TSR.DeviceType.CASPARCG,
				type: TSR.TimelineContentTypeCasparCg.MEDIA,
				file: toCasparPlayPath(file),
				seek: 0,
				playing: false,
				// Premul on the paused LOADBG so WithinPart hot PLAY stays a bare
				// `PLAY 2-20x` promote. Filter only on the PLAY keyframe makes TSR emit
				// `PLAY … "wipes/…" … VF "premultiply=…"` and rebuild the producer cold
				// (self-keyed flash). A cosmetic `LOAD … VF "…"` / File not found from
				// casparcg-state is harmless and must not "fix" this away.
				videoFilter: PGM_WIPE_STRAIGHT_TO_PREMUL_FILTER,
				mixer: {
					...PGM_WIPE_OVERLAY_MIXER,
					opacity: 0,
					volume: 0,
				},
			},
		})
	)
}

/**
 * Explicit LOADBG → hot PLAY: `playing: false` cues Caspar LOAD/PAUSE, then a
 * keyframe sets `playing: true` at `playAtMs` (object-relative). Sofie Lookahead
 * PRELOAD copies strip keyframes without `preserveForLookahead`, so EffectsPlayer
 * PRELOAD LOADBGs the paused cue while Next; Take applies the PLAY keyframe hot.
 * Idle look layers (lookahead NONE) use the same pattern with `playAtMs` = air cut
 * so LOAD runs from Take under the sting and PLAY is hot when `route://` flips.
 *
 * Pass `revealMixer: true` when the object arms at opacity 0 (wipe overlay + sticky
 * baseline) so Take raises opacity/volume with the PLAY — never MIXER OPACITY 1
 * while still paused (that ghost-flashed wipe frame 0 on Take).
 *
 * Keep the PLAY keyframe bare (playing only). casparcg-state attaches transitions to
 * the producer's LOAD; a transition-bearing PLAY keyframe made Promoter not emit the
 * PLAY at all.
 */
function applyCasparHotPlayCue(
	obj: TimelineBlueprintExt,
	playAtMs: number,
	options?: { seekMs?: number; revealMixer?: boolean; revealVolume?: number }
): void {
	const content = obj.content as TSR.TimelineContentCCGMedia
	content.playing = false
	if (options?.seekMs !== undefined) {
		content.seek = options.seekMs
	}
	const existing = (obj.keyframes ?? []) as NonNullable<
		TimelineBlueprintExt<TSR.TimelineContentCCGMedia>['keyframes']
	>
	obj.keyframes = [
		...existing,
		{
			id: '',
			enable: { start: Math.max(0, Math.floor(playAtMs)) },
			content: {
				deviceType: TSR.DeviceType.CASPARCG,
				type: TSR.TimelineContentTypeCasparCg.MEDIA,
				playing: true,
				...(options?.revealMixer ? { mixer: { opacity: 1, volume: options.revealVolume ?? 1 } } : {}),
			},
		},
	]
}

/**
 * Studio `audioLevels.wipeSfxVolume` (0–1 Caspar mixer) — wipe sting loudness.
 * Unset: 1 (full). vMix stinger audio lives inside the vMix inputs; this only
 * affects the Caspar EffectsPlayer path.
 */
export function getWipeSfxVolume(config: StudioConfig): number {
	const raw = config.audioLevels?.wipeSfxVolume
	if (typeof raw === 'number' && Number.isFinite(raw)) {
		return Math.min(1, Math.max(0, raw))
	}
	return 1
}

function createPgmWipeOverlayTimelineObject(
	wipeFile: string,
	wipeDurationMs: number,
	startMs: number = 0,
	sfxVolume: number = 1
): TimelineBlueprintExt<TSR.TimelineContentCCGMedia> {
	const overlay = literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
		id: '',
		enable: { start: startMs, duration: wipeDurationMs },
		layer: pgmWipeEffectsLayerForFile(wipeFile),
		priority: 1,
		content: {
			deviceType: TSR.DeviceType.CASPARCG,
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: toCasparPlayPath(wipeFile),
			// Frame 0 for Sofie PRELOAD LOADBG + Take hot-PLAY (same decoder cue).
			seek: 0,
			// Premul on LOADBG so Take emits bare `PLAY 2-20x` (not PLAY with clip+VF).
			videoFilter: PGM_WIPE_STRAIGHT_TO_PREMUL_FILTER,
			// Match sticky baseline opacity 0 so PRELOAD / Take ownership never
			// MIXER-OPACITY-1 a paused frame 0 (ghost card). Reveal on hot PLAY.
			mixer: {
				...PGM_WIPE_OVERLAY_MIXER,
				opacity: 0,
				volume: 0,
			},
		},
	})
	// LOADBG (playing:false, opacity 0) from object start; hot PLAY + reveal at Take.
	// Sofie PRELOAD while Next strips this keyframe → paused LOADBG on EffectsPlayer.
	// After duration ends, sticky baseline (opacity 0, playing false) resumes on this
	// layer — never LOADBG EMPTY — so the next PRELOAD of this file stays hot.
	applyCasparHotPlayCue(overlay, 0, { seekMs: 0, revealMixer: true, revealVolume: sfxVolume })
	return overlay
}

/**
 * All hypercomposed story-block wipes PLAY on a PGM EffectsPlayer layer (205–208
 * by wipe file) and hard-cut MEDIA `route://N` at the air cut (editorial file cut
 * + playout latency) under the cover.
 *
 * DoubleBox previously used Caspar STING on the route, but casparcg-state coerces
 * ROUTE `layer` → 0 (`route://N-0` → black PGM) and STING `delay` was easy to
 * mis-unit (frames vs ms → TRIGGER_POINT=0). Overlay + delayed MEDIA cut matches
 * the working Full-section path (SJV / ŠPORT / Počasie / tip).
 */
/** ExpectedPackages for a wipe route piece: the wipe file on its overlay (205–208) + both route layers. */
function expectedWipePackages(
	context: ICommonContext,
	wipeFile: string,
	routeLayers: CasparCGLayers[]
): ExpectedPackage.ExpectedPackageMediaFile[] {
	return [createMediaFileExpectedPackage(context, wipeFile, [pgmWipeEffectsLayerForFile(wipeFile), ...routeLayers])]
}

function createPgmRoutePiece(
	context: ICommonContext,
	config: StudioConfig,
	partExternalId: string,
	slot: LookSlot,
	wipe: VideoObject | undefined,
	wipeFile: string | undefined,
	wipeCutPointMsOverride?: number,
	previousSlot?: LookSlot,
	/** Hard-cut cross-slot delay; wiped Takes use wipeCutPointMs instead. */
	hardCutRouteStartMs: number = 0
): IBlueprintPiece {
	const hasWipe = Boolean(wipe && wipeFile)
	const wipeDurationMs = resolveWipeDurationMs(wipe?.duration, wipeFile)
	const wipeCutPointMs =
		wipeCutPointMsOverride ??
		resolveWipeAirCutMs(wipe?.attributes, wipeDurationMs, wipeFile, wipePlayoutLatencyFromConfig(config))
	const transitionLabel =
		typeof wipe?.attributes?.transition === 'string' && wipe.attributes.transition.trim()
			? wipe.attributes.transition.trim()
			: undefined

	const routeStartMs = hasWipe ? wipeCutPointMs : hardCutRouteStartMs
	const timelineObjects: TimelineBlueprintExt[] = []
	if (hasWipe && wipeFile) {
		// Overlay from Take (0) — never leave a naked hard-cut window before the sting.
		timelineObjects.push(createPgmWipeOverlayTimelineObject(wipeFile, wipeDurationMs, 0, getWipeSfxVolume(config)))
	}
	timelineObjects.push(
		...createPgmRouteTimelineObjects(config, slot, {
			routeStartMs,
			previousSlot: previousSlot ?? (routeStartMs > 0 ? otherLookSlot(slot) : undefined),
		})
	)

	if (hasWipe) {
		const wipeMutes = getWipeForceMuteChannels(config)
		if (wipeMutes.length > 0) {
			timelineObjects.push({
				...getAudioObjectOnLayer(config, SisyfosLayers.ForceMute, wipeMutes),
				enable: {
					start: 0,
					duration: wipeDurationMs,
				},
			})
		}
	}

	const routeLayers = [PGM_ROUTE_LAYERS.A, PGM_ROUTE_LAYERS.B]

	return literal<IBlueprintPiece>({
		enable: {
			start: 0,
		},
		externalId: `${partExternalId}_pgm_route`,
		name: hasWipe
			? `Wipe${transitionLabel ? ` · ${transitionLabel}` : ''} | route://${getLookCasparChannel(config, slot)}`
			: `PGM route | ${slot}`,
		lifespan: PieceLifespan.WithinPart,
		sourceLayerId: hasWipe ? SourceLayer.PgmWipe : SourceLayer.PgmRoute,
		outputLayerId: getOutputLayerForSourceLayer(hasWipe ? SourceLayer.PgmWipe : SourceLayer.PgmRoute),
		...(hasWipe ? { pieceType: IBlueprintPieceType.InTransition } : {}),
		content: {
			fileName: wipeFile,
			ignoreAudioFormat: true,
			ignoreMediaObjectStatus: true,
			timelineObjects,
		},
		expectedPackages: wipeFile ? expectedWipePackages(context, wipeFile, routeLayers) : undefined,
		// Wipe overlay needs a long LOADBG window. Sofie excludes InTransition preroll
		// from toPartDelay — do not put this preroll on Normal look pieces.
		prerollDuration: hasWipe
			? Math.max(config.casparcgLatency, getLookPrerollMs(config), DEFAULT_WIPE_PREROLL_MS)
			: config.casparcgLatency,
	})
}

function attachRouteToWipePiece(
	context: ICommonContext,
	config: StudioConfig,
	wipePiece: IBlueprintPiece,
	slot: LookSlot,
	wipeFile: string,
	wipeDurationMs: number,
	wipeCutPointMs: number = DEFAULT_WIPE_AIR_CUT_MS,
	previousSlot?: LookSlot
): void {
	const mutes = (wipePiece.content.timelineObjects ?? []).filter(
		(obj) => String(obj.layer) === (SisyfosLayers.ForceMute as string)
	)
	// Keep ForceMute aligned with the wipe SFX / overlay window (not an open-ended mute).
	for (const mute of mutes) {
		mute.enable = { start: 0, duration: wipeDurationMs }
	}
	const routeLayers = [PGM_ROUTE_LAYERS.A, PGM_ROUTE_LAYERS.B]
	wipePiece.content.timelineObjects = [
		createPgmWipeOverlayTimelineObject(wipeFile, wipeDurationMs, 0, getWipeSfxVolume(config)),
		...createPgmRouteTimelineObjects(config, slot, {
			routeStartMs: wipeCutPointMs,
			previousSlot: previousSlot ?? otherLookSlot(slot),
		}),
		...mutes,
	]
	wipePiece.enable = { start: 0 }
	wipePiece.pieceType = IBlueprintPieceType.InTransition
	wipePiece.prerollDuration = Math.max(config.casparcgLatency, getLookPrerollMs(config), DEFAULT_WIPE_PREROLL_MS)
	wipePiece.content.ignoreAudioFormat = true
	wipePiece.content.ignoreMediaObjectStatus = true
	wipePiece.expectedPackages = expectedWipePackages(context, wipeFile, routeLayers)
	const channel = getLookCasparChannel(config, slot)
	if (!wipePiece.name.includes('route://')) {
		wipePiece.name = `${wipePiece.name.replace(/\s*\|\s*[\w./-]+$/, '')} | route://${channel}`
	}
}

/**
 * Map story looks onto BG A / BG B (physical ping-pong) and hold PGM on a full-channel route.
 * Wiped Takes PLAY wipe on PGM EffectsPlayer and hard-cut MEDIA `route://N` at the wipe
 * cut point. Look **kind** (DoubleBox vs Full) drives FILL / db_loop / clears; look
 * **slot** is the idle channel claimed this Take so compose MEDIA always LOADBGs
 * off-air before `route://` flips. Hard cuts re-assert `route://N` with no transition.
 * Logo / intro stay on PGM above the route.
 *
 * During wipe SFX, mute Caspar mixer volume on SYN/ILU/look clip layers so only the wipe
 * bed is audible (Sisyfos ForceMute alone does not duck route:// clip audio).
 */
export function finalizeHypercomposedPart(
	context: ICommonContext,
	config: StudioConfig,
	part: IBlueprintPart,
	partExternalId: string,
	objects: SomeObject[],
	pieces: IBlueprintPiece[],
	lookSlot: LookSlot = 'A',
	/** Look claimed for the previous part. Same slot ⇒ this channel is still on-air (rare after ping-pong). */
	previousLookSlot?: LookSlot,
	/** Editorial layout; defaults from ingest objects / DoubleBox ILU graphic. */
	rawType?: string,
	/** Ad-lib pieces generated for this part — remapped onto `lookSlot` like scheduled pieces. */
	adLibPieces?: IBlueprintAdLibPiece[],
	/** The previous on-air part carried Počasie media — gates the leave-weather teardown. */
	previousPartHadWeather: boolean = false,
	/** The ilu-zaver avízo is already on the LED (continued OutOnRundownEnd piece) — do not re-gap it. */
	iluZaverOnAir: boolean = false
): void {
	if (!isHypercomposedStudio(config)) return

	const vmixProgram = usesVmixProgram(config)
	if (vmixProgram) stripVisionMixerProgramObjects(pieces)

	const lookKind = lookKindForPart(rawType, objects)
	const idleOtherSlot = otherLookSlot(lookSlot)

	if (shouldClearLookCamera(pieces)) {
		const clearObj = createLookCameraClearTimelineObject()
		const hostPiece = pieces.find(
			(piece) =>
				piece.sourceLayerId === (SourceLayer.VO as string) ||
				piece.sourceLayerId === (SourceLayer.VT as string) ||
				piece.sourceLayerId === (SourceLayer.GFX as string)
		)
		if (hostPiece) {
			hostPiece.content.timelineObjects = [...(hostPiece.content.timelineObjects ?? []), clearObj]
		} else {
			pieces.push(
				literal<IBlueprintPiece>({
					enable: { start: 0 },
					externalId: `${partExternalId}_look_cam_clear`,
					name: 'Look CAM clear',
					lifespan: PieceLifespan.WithinPart,
					sourceLayerId: SourceLayer.Camera,
					outputLayerId: getOutputLayerForSourceLayer(SourceLayer.Camera),
					content: { timelineObjects: [clearObj] },
				})
			)
		}
	}

	remapLookLayers(pieces, lookSlot)
	if (adLibPieces) remapLookLayers(adLibPieces, lookSlot)

	const wipe = findWipeVideoObject(objects)
	const wipeFile = wipe
		? normalizeLayeredVideoFileName(
				'wipe',
				(typeof wipe.attributes?.fileName === 'string' && wipe.attributes.fileName.trim()) ||
					wipe.clipName ||
					DEFAULT_WIPE_FILE
			)
		: undefined
	const wipeDurationMs = resolveWipeDurationMs(wipe?.duration, wipeFile)
	const hasWipe = Boolean(wipe && wipeFile)
	const wipePocasie = Boolean(wipeFile && isWipePocasieFile(wipeFile))
	const sameLookChannel = previousLookSlot !== undefined && previousLookSlot === lookSlot
	// Air cut = editorial cutPoint + cover centre + PRELOAD latency. Cross-slot
	// bias is a no-op (early ADEL→GUBIK was cold PLAY after wrong-file PRELOAD
	// on shared 205 — fixed by per-file layers 205–208).
	const wipeCutPointMs = applyCrossSlotWipeAirCutBias(
		resolveWipeAirCutMs(wipe?.attributes, wipeDurationMs, wipeFile, wipePlayoutLatencyFromConfig(config)),
		wipeDurationMs,
		Boolean(hasWipe && previousLookSlot !== undefined && !sameLookChannel)
	)
	// Leave-weather into wiped ZAVER: detect early so look cut / keepalive / WX hide
	// can wait for solid cover (not Take, not a bare air-cut while the sting is still
	// incomplete — and not same-slot lead, which made Počasie→AVIZO 6f early).
	// ZAVER now owns look ILU media (the avízo window) — `partHasLookIluMedia`
	// alone can no longer exclude it. Only the active ilu-zaver LED piece marks a
	// wiped ZAVER take; weather parts never carry one. The teardown must only
	// run when the outgoing part was actually Počasie — a wipe between záver
	// blocks (ZAVER Cam/SYN → wipe → ZAVER Cam) must not delay the LED avízo or
	// the clears, that would restart the on-air clip mid-part.
	const leaveWeatherUnderWipe = Boolean(hasWipe && partHasActiveIluZaver(pieces) && previousPartHadWeather)
	// Same-slot wiped Takes cold-PLAY look MEDIA at the cut (cannot LOADBG over on-air).
	// After look ping-pong this path is rare — every look-bearing Take claims idle.
	// Lead the look cut so first frame meets cover — except leave-weather, which lags
	// past the air cut instead (weather teardown + classical wipe after wipe_pocasie).
	// Wipe overlay / PGM route / countup keep the full air cut (route unchanged on
	// Full→Full ZAVER; countup uses wipeCutPointMs below).
	const wipeLookCutMs = leaveWeatherUnderWipe
		? Math.min(wipeDurationMs, wipeCutPointMs + LEAVE_WEATHER_WIPE_AIR_CUT_LAG_MS)
		: hasWipe && sameLookChannel
			? Math.max(0, wipeCutPointMs - SAME_SLOT_WIPE_AIR_CUT_LEAD_MS)
			: wipeCutPointMs
	/** Hide previous weather L3D/ILU this far into the Take (look cut + 2f under cover). */
	const leaveWeatherHideMs = leaveWeatherUnderWipe
		? Math.min(wipeDurationMs, wipeLookCutMs + LOOK_HARD_CUT_OVERLAP_MS)
		: wipeLookCutMs
	// On-air wipe air cut. Leave-weather into a wiped Full (ZAVER) must hold the
	// outgoing weather picture under the sting until cover is solid — the PGM route
	// switch, the outgoing-weather clear, the idle look hot-PLAY and the countup must
	// all land at leaveWeatherHideMs, not the bare air cut. Without this the route
	// flips at the air cut (~780) a frame before the wipe fully covers and the weather
	// map/cities visibly drop out of PGM early (leave-weather lag was previously only
	// reflected in keepalive + an idle-slot clear, never the actual on-screen cut).
	const wipeRouteCutMs = leaveWeatherUnderWipe ? leaveWeatherHideMs : wipeCutPointMs

	// vMix cut (Take-relative): hard cut at LOOK_HARD_CUT_KEEPALIVE_MS; wiped at the
	// stinger cut point (LEAD + studio stingerCutPointMs). The outgoing channel goes
	// off air feed-latency early + margin — EMPTY / preview reveals land just after
	// the visible cut, never during it.
	const vmixOffAirMs = vmixProgram ? vmixOutgoingOffAirMs(config, hasWipe, LOOK_HARD_CUT_KEEPALIVE_MS) : 0

	if (hasWipe) {
		applyLookPreroll(pieces, getLookPrerollMs(config))
		// Keep previous look VIDEO only until the cover cut — not the full sting.
		// Leave-weather extends keepalive to leaveWeatherHideMs so cities/map stay until
		// the sting is actually covering (look cut = air + leave lag; hide = look + 2f).
		// Same-slot non-weather uses wipeLookCutMs (air cut − lead) so the switch matches
		// the early look PLAY. Full-sting keepalive left DB→DB / Full→Full switches until
		// wipe CLEAR (new look could not win while the previous part still occupied the
		// channel).
		// L3D templates are CLEARed separately at Take — keepalive must not stack them.
		// vMix stingers fire VMIX_STINGER_PREVIEW_LEAD_MS after Take (the lead PREVIEW
		// selects the incoming look first) — block/mute windows must cover the shifted
		// sting tail, not just the bare wipe duration.
		const stingCoverMs = wipeDurationMs + (vmixProgram ? VMIX_STINGER_PREVIEW_LEAD_MS : 0)
		part.inTransition = {
			blockTakeDuration: stingCoverMs,
			// vMix holds the outgoing look until at least the off-air point (cut −
			// feed latency + margin) so the stinger never cuts to an EMPTYed channel.
			previousPartKeepaliveDuration: vmixProgram
				? Math.max(leaveWeatherHideMs, vmixOffAirMs)
				: leaveWeatherHideMs,
			partContentDelayDuration: 0,
		}
		if (vmixProgram) {
			rampVmixLookClipAudio(pieces, stingCoverMs)
		} else {
			muteEditorialClipAudioDuringWipe(pieces, stingCoverMs)
		}
		// Countup reveal must land when the sting is fully done — not at Take (AMCP
		// showed PLAY countup → route:// → wipe first-frame when reveal was at 0) and
		// not at the cover cut, where it led the first L3D-tema by ~2 s on air. The
		// tema enters as the wipe ends, so the countup joins it from the right there.
		delayCountupRevealToWipeEnd(pieces, stingCoverMs, config)
	} else if (previousLookSlot !== undefined) {
		// Hard cut (same-slot or cross-slot): hold previous look past the incoming
		// delay so Caspar cold-PLAY cannot open a black / bg_loop seam. Keepalive
		// covers delay + measured Caspar Latency floor + route headroom (same-slot
		// cannot LOADBG over on-air). Cross-slot idle looks LOADBG from Take and
		// hot-PLAY with route://. Do **not** raise look `prerollDuration` here —
		// Sofie toPartDelay would hold Camera/ILU (~1500 ms) past keepalive and open
		// a black / bg_loop hole on Full↔DB hard cuts (AMCP: LOAD at Take, route://
		// ~1.8s later). Idle LOADBG needs no Sofie preroll; same-slot cold-PLAYs at
		// LOOK_HARD_CUT_INCOMING_DELAY_MS under keepalive.
		part.inTransition = {
			blockTakeDuration: 0,
			previousPartKeepaliveDuration: LOOK_HARD_CUT_KEEPALIVE_MS,
			partContentDelayDuration: 0,
		}
		if (sameLookChannel) {
			delayHardCutLookMedia(pieces, LOOK_HARD_CUT_INCOMING_DELAY_MS)
		} else {
			// LOAD from Take; hot PLAY at the short delay so Caspar can decode while
			// PGM still shows the previous channel (route delayed to keepalive below).
			// vMix: the Cut lands at keepalive — RESUME early enough that the first
			// frame crosses the feed latency right at the cut (cut − worst-case
			// latency − one frame of headroom).
			applyHardCutIdleLookHotCue(
				pieces,
				vmixProgram
					? Math.max(0, LOOK_HARD_CUT_KEEPALIVE_MS - VMIX_HARD_CUT_RESUME_LEAD_MS)
					: LOOK_HARD_CUT_INCOMING_DELAY_MS
			)
		}
	}

	const hasIncomingLookL3d = partHasIncomingL3dTemplate(pieces, LOOK_L3D_TEMPLATE_LAYERS)
	const hasIncomingHeadlineL3d = partHasIncomingL3dTemplate(pieces, HEADLINE_L3D_TEMPLATE_LAYERS)
	const hasIncomingL3d = hasIncomingLookL3d || hasIncomingHeadlineL3d
	const earliestLookL3dObjectTimeMs = minIncomingL3dPieceStartMs(pieces, LOOK_L3D_TEMPLATE_LAYERS)
	// CLEAR until the first incoming L3D is on-air. Wiped Takes: that is max(wipeEnd,
	// earliest objectTime) so start:1s under wipe_sport cannot gap-fill previous CG.
	// wipe_pocasie preloads weather GFX early so its cascade plays under cover.
	// Take-relative time the incoming L3D reaches air — after the wipe ends (or
	// the weather preload lead for wipe_pocasie), or after L3D_OUT_MS on hard cuts.
	const l3dOnAirMs = (earliestObjectTimeMs: number): number =>
		hasWipe
			? wipePocasie
				? POCASIE_L3D_PRELOAD_MS
				: Math.max(wipeDurationMs, earliestObjectTimeMs)
			: L3D_OUT_MS + earliestObjectTimeMs
	const l3dClearDurationMs = hasIncomingLookL3d ? l3dOnAirMs(earliestLookL3dObjectTimeMs) : undefined
	// Leave-weather into wiped ZAVER: hold previous weather L3D until cover is solid —
	// not cleared at Take while wipe overlay is still loading. Wipe-only GFX shells
	// keep L3D CLEAR at Take. Require an *active* on-air ilu-zaver piece — an
	// ad-lib-only ingest hit must not delay L3D CLEAR on unrelated wiped GFX.
	// The outgoing look stays on PGM through the transition (sting cover / hard-cut
	// keepalive) — clearing its L3D at Take makes it vanish before the picture
	// switches, so align the clear with the cut, not the Take.
	// Incoming-slot EMPTY clears stale CG from Take (the layer may hold a previous
	// strap that would gap-fill or flash at the route flip). Only the *outgoing*
	// slot's clear waits for the picture cut (otherSlotL3dClearStartMs below);
	// leave-weather ZAVER additionally holds the incoming clear until cover.
	const l3dClearStartMs = leaveWeatherUnderWipe ? leaveWeatherHideMs : 0
	const previousLookKeepaliveMs = hasWipe
		? leaveWeatherHideMs
		: previousLookSlot !== undefined
			? LOOK_HARD_CUT_KEEPALIVE_MS
			: 0
	const staleL3dHoldMs = Math.max(0, previousLookKeepaliveMs - l3dClearStartMs) + LOOK_HARD_CUT_OVERLAP_MS
	// Incoming-slot EMPTY ends at the scheduled ADD (like the dedicated channel);
	// the outgoing slot has its own clear below. Only an L3D-free Take keeps the
	// keepalive hold so a stale template cannot reappear mid-transition.
	const l3dClearHoldMs = hasIncomingLookL3d ? clearHoldFor(l3dClearDurationMs, l3dClearStartMs) : staleL3dHoldMs

	// Kill any keepalive'd / leftover L3D before the delayed ADD. Same-template Takes
	// (SJV→SJV, ŠPORT→ŠPORT) otherwise become CG UPDATE (text swap, no IN anim).
	// All Caspar EMPTYs share {@link SourceLayer.PgmLayerClear} (not GFX) so SYN VO is
	// not pruned by exclusiveGroup `pgm`.
	const clearObjects: TimelineBlueprintExt<TSR.TimelineContentCCGMedia>[] = []
	if (hasIncomingL3d || hasWipe || previousLookSlot !== undefined) {
		// Keep EMPTY through the outgoing-look keepalive (or until the delayed CG ADD,
		// when that is later), but end it afterwards so an ad-lib L3D later in the part
		// can still play. wipe_pocasie skips it — the idle-preview's armed template
		// would be killed before the Take's CG UPDATE reaches it.
		if (!wipePocasie) {
			clearObjects.push(...buildL3dLayerClearObjects(lookSlot, l3dClearHoldMs, l3dClearStartMs))
		}
		// An incoming headline keeps the dedicated channel TEMPLATE→TEMPLATE so its
		// Take is a CG UPDATE (l3d-headline.update() animates the swap); an EMPTY here
		// would force a fresh CEF ADD that briefly replays the previous text.
		if (!hasIncomingHeadlineL3d) {
			// Intro keeps the last headline's postrolled L3D on screen ~1 s past the
			// boundary: no take-time EMPTY (that killed + re-ADDed it = blink) — an
			// open-ended EMPTY starting then hard-cuts it with no CG STOP slide.
			const headlineClearStartMs = isIntroRawType(rawType) ? LAST_HEADLINE_HOLD_INTO_INTRO_MS : l3dClearStartMs
			const headlineClearDurationMs = isIntroRawType(rawType) ? undefined : staleL3dHoldMs
			clearObjects.push(
				emptyLookMediaObject(
					CasparCGLayers.CasparCGGraphicsHeadline,
					headlineClearDurationMs,
					headlineClearStartMs
				)
			)
		}
		// The previous on-air L3D sits on the *other* look slot (Takes ping-pong).
		// Open-ended EMPTY so its keepalive'd template cannot resume when that feed is
		// claimed again later. On wiped Takes hold it with the outgoing picture until
		// the route cut under cover — same rule as the other-slot clears below.
		const otherSlotL3dClearStartMs =
			previousLookSlot !== undefined ? (hasWipe ? wipeRouteCutMs : LOOK_HARD_CUT_KEEPALIVE_MS) : l3dClearStartMs
		clearObjects.push(...buildL3dLayerClearObjects(idleOtherSlot, undefined, otherSlotL3dClearStartMs))
	}
	// Full wipe onto a *new* look channel: EMPTY stale CAM / db_loop on the incoming
	// Full channel under the sting. EMPTY the clip layer only when this part has
	// no incoming clip MEDIA (clear leftover SYN) or for wipe_pocasie (prio-3 weather
	// bg_loop). Story Takes with clip MEDIA must not EMPTY — prio-2 EMPTY evicts
	// idle LOADBG (`preloadIdleLookMedia`) and lets baseline `loops/bg_loop` flash
	// at the air cut (operator 2026-09-28). Full→Full must also not EMPTY the live
	// clip (black blink). Never EMPTY look CAM when this part owns it.
	if (hasWipe && lookKind === 'full' && !sameLookChannel) {
		const clearClip = wipePocasie || !partHasLookClipMedia(pieces, lookSlot)
		clearObjects.push(
			...buildLookChannelClearObjects(
				lookSlot,
				clearClip ? (wipePocasie ? wipeDurationMs : wipeCutPointMs) : undefined,
				{
					clearCamera: !partHasLookCameraMedia(pieces, lookSlot),
					clearClip,
				}
			)
		)
	}
	// Any wiped Full Take: kill leftover DoubleBox frame on the *other* (idle /
	// previous) channel. When that channel is still the outgoing PGM look, delay
	// EMPTY to the route cut so the frame holds under the sting; when it is already
	// off-air, clear at Take.
	// ZAVER also CLEARs the other channel's frame the same way (ilu-zaver part).
	if (hasWipe && (lookKind === 'full' || partHasActiveIluZaver(pieces))) {
		const dbLoopClearStartMs =
			previousLookSlot !== undefined && previousLookSlot === idleOtherSlot ? wipeRouteCutMs : 0
		clearObjects.push(
			emptyLookMediaObject(getLookLayers(idleOtherSlot).doubleBoxLoop, undefined, dbLoopClearStartMs)
		)
	}
	// ilu-zaver is 'doublebox' since the ZAVER shell — keep the other-slot teardown
	// kind-agnostic so a leftover DoubleBox / weather stack cannot survive into závěr.
	if (partHasActiveIluZaver(pieces)) {
		// Wiped ZAVER after DoubleBox: db_loop EMPTY is already scheduled at wipeRouteCutMs
		// above — do not also EMPTY it at Take via the bulk other-slot clear (that would kill
		// the on-air frame under the sting before the route cut). Same delay for CAM / ILU /
		// L3D when the other slot is still the outgoing PGM look. Leave-weather uses
		// wipeRouteCutMs (cover-solid hold) so the outgoing weather is not cleared at the
		// bare air cut while the sting is still incomplete.
		const otherSlotClearStartMs =
			hasWipe && previousLookSlot !== undefined && previousLookSlot === idleOtherSlot ? wipeRouteCutMs : 0
		clearObjects.push(
			...buildLookChannelClearObjects(idleOtherSlot, undefined, {
				clearDoubleBoxLoop: !(hasWipe && previousLookSlot === idleOtherSlot),
				clearStartMs: otherSlotClearStartMs,
			}),
			...buildLookIluClearObjects(idleOtherSlot, undefined, otherSlotClearStartMs),
			...buildL3dLayerClearObjects(idleOtherSlot, undefined, otherSlotClearStartMs)
		)
	}
	// Leaving Počasie: clear bg_pocasie under wipe cover. Finite EMPTY through wipe end
	// let weather postroll flash one frame after sting CLEAR — leave-weather ZAVER uses
	// open-ended EMPTY instead (safe: bg_pocasie is WithinPart, it cannot resurrect
	// two parts later — ZAVER may be followed by SYN/Cam parts, not only Outro).
	// Leave-weather / non-ILU Takes: EMPTY look ILU so `bg_pocasie` cannot linger
	// into ZAVER (Full) or the next story. DoubleBox Takes without look ILU also CLEAR
	// the other channel's ILU so a lingering weather map dies under the sting.
	if (!partHasLookIluMedia(pieces, lookSlot)) {
		if (hasWipe) {
			if (leaveWeatherUnderWipe) {
				clearObjects.push(...buildLookIluClearObjects(lookSlot, undefined, leaveWeatherHideMs))
			} else {
				const leaveWeatherClearMs = Math.max(0, wipeDurationMs - wipeCutPointMs)
				clearObjects.push(...buildLookIluClearObjects(lookSlot, leaveWeatherClearMs, wipeCutPointMs))
			}
			if (lookKind === 'doublebox') {
				const leaveWeatherClearMs = Math.max(0, wipeDurationMs - wipeCutPointMs)
				clearObjects.push(...buildLookIluClearObjects(idleOtherSlot, leaveWeatherClearMs, wipeCutPointMs))
			}
		} else {
			clearObjects.push(...buildLookIluClearObjects(lookSlot, LOOK_ILU_HARD_CUT_CLEAR_MS))
		}
	}
	// vMix inputs keep NDI audio live off-program: EMPTY the outgoing look's
	// media layers at the off-air point (cut − feed latency + margin) so
	// ILU/SYN audio dies with the switch (postroll otherwise keeps the clip
	// audible ~2.5s into the next part) and the EMPTY lands just past the vMix
	// Cut / stinger cut so it can never tear a frame of empty channel into
	// program. Same-slot has no separate outgoing channel — the incoming
	// compose owns it.
	if (vmixProgram && previousLookSlot !== undefined && !sameLookChannel) {
		const outgoingLayers = getLookLayers(previousLookSlot)
		clearObjects.push(
			emptyLookMediaObject(outgoingLayers.clip, undefined, vmixOffAirMs),
			emptyLookMediaObject(outgoingLayers.ilu, undefined, vmixOffAirMs),
			emptyLookMediaObject(outgoingLayers.camera, undefined, vmixOffAirMs)
		)
	}
	if (clearObjects.length > 0) {
		appendPgmLayerClearPiece(pieces, partExternalId, clearObjects)
	}

	if (wipePocasie) {
		// Priority 3 WithinPart bg_loop — must beat clip EMPTY (prio 2) that now lasts
		// through the sting, so weather underlay wins at the cover cut.
		const bgLoop = createFullBgLoopPiece(context, config, partExternalId)
		for (const obj of bgLoop.content.timelineObjects ?? []) {
			obj.priority = Math.max(obj.priority ?? 0, 3)
		}
		remapLookLayers([bgLoop], lookSlot)
		pieces.push(bgLoop)
	}

	applyL3dTakeOffsets(pieces, hasWipe ? wipeDurationMs : 0, wipePocasie, wipeLookCutMs, {
		// Idle look channel under the sting: LOAD/PAUSE all compose MEDIA from Take so
		// PLAY at the air cut is hot when route://N flips. Same-slot (rare after ping-pong)
		// must not early-LOAD (replaces on-air under the wipe); wipeLookCutMs leads the
		// cold PLAY by SAME_SLOT_WIPE_AIR_CUT_LEAD_MS so cover centre meets first frame.
		// Weather L3D / L3D CLEAR stay on the full air cut (wipeRouteCutMs) — do not
		// advance gfx/pocasie with the same-slot look lead.
		preloadIdleLookMedia: hasWipe && !sameLookChannel,
		wipeAirCutMs: wipeRouteCutMs,
		// vMix holds the outgoing look until the stinger cut — clip/ILU RESUME at
		// Take so the first frame is already running when the cut lands. Except
		// bg_pocasie: its in-anim must start *at* the cut, synced with the GFX
		// unroll — a Take-resume leaves it mid-animation at the reveal.
		resumeClipIluAtTake: vmixProgram && !wipePocasie,
		// vMix stingers fire VMIX_STINGER_PREVIEW_LEAD_MS after Take — the pocasie
		// cascade UPDATE must count the lead so it lands on the sting's last frame.
		stingLeadMs: vmixProgram ? VMIX_STINGER_PREVIEW_LEAD_MS : 0,
	})

	// Wiped ZAVER: LED `ilu-zaver` lands at leaveWeatherHideMs under cover — with the
	// WX hide and route flip, not at Take before wipe frame 0. Ad-lib-only ingest
	// must not delay other LED ILU (e.g. headline) sitting on the same Caspar layer.
	// When the avízo is already on the LED (zaver Cam/SYN interleave — the piece is
	// OutOnRundownEnd and continues through non-zaver parts), delaying would EMPTY
	// the wall until the cut: keep it at 0 so the identical content diffs to no-op.
	// Leave-weather needs no delay at all: the fullscreen weather board keeps the
	// LED wall off-camera through the pre-cover window, so PLAY at Take starts the
	// clip during the sting — landing it at the cut left it ~4f after pull-out.
	if (hasWipe && partHasActiveIluZaver(pieces) && !iluZaverOnAir && !previousPartHadWeather) {
		// Land the LED window with the rest of the leave-weather teardown — the
		// route flip, WX hide and look ILU PLAY all share leaveWeatherHideMs.
		delayLedIluZaverToWipeCut(pieces, leaveWeatherHideMs)
	}

	const alreadyRouted = pieces.some((piece) =>
		(piece.content.timelineObjects ?? []).some((obj) => isPgmRouteLayer(String(obj.layer)))
	)
	if (vmixProgram) {
		moveLookCameraToVmix(config, pieces, lookSlot)
		attachVmixTake(
			config,
			pieces,
			partExternalId,
			lookSlot,
			hasWipe ? wipe : undefined,
			hasWipe ? wipeFile : undefined,
			wipeDurationMs,
			!hasWipe && previousLookSlot !== undefined && !sameLookChannel ? LOOK_HARD_CUT_KEEPALIVE_MS : 0
		)
		// Phase-locked db_loop: both slots run `loops/db_loop` from baseline;
		// DoubleBox takes only reveal opacity (never a producer restart).
		applyVmixDoubleBoxPhaseLock(pieces, lookSlot, vmixOffAirMs)
		stripVmixDoubleBoxLoopClears(pieces)
		normalizeVmixLookComposeObjects(pieces)
	} else if (!alreadyRouted) {
		const wipePiece = findWipePieceForObject(pieces, wipe)
		if (wipePiece && wipeFile) {
			attachRouteToWipePiece(
				context,
				config,
				wipePiece,
				lookSlot,
				wipeFile,
				wipeDurationMs,
				wipeRouteCutMs,
				previousLookSlot
			)
		} else {
			const hardCutRouteStartMs =
				!hasWipe && previousLookSlot !== undefined && !sameLookChannel ? LOOK_HARD_CUT_KEEPALIVE_MS : 0
			pieces.push(
				createPgmRoutePiece(
					context,
					config,
					partExternalId,
					lookSlot,
					wipe,
					wipe ? wipeFile : undefined,
					hasWipe ? wipeRouteCutMs : undefined,
					previousLookSlot,
					hardCutRouteStartMs
				)
			)
		}
	}

	if (partHasOutroOverlay(objects)) {
		// Outro.mov owns the soundtrack — duck look-clip audio and wipe SFX that would ride PGM.
		// The duck applies from the outro cue's scheduled start: pieces that begin
		// before it keep their audio instead of going silent for the whole part.
		// Ducking starts at the earliest playable outro cue — array order must not
		// move the boundary when several time-distinct outros survive dedupe.
		const outroBoundaryMs = earliestOutroOffsetMs(objects) ?? 0
		muteLookClipAudioForRestOfPart(pieces, outroBoundaryMs)
		mutePgmWipeOverlayAudio(pieces, outroBoundaryMs)
	}

	// Wiped Takes: reserve full sting postroll so the next Take's keepalive can hold
	// picture through editorial cutPoint. Hard cuts keep the legacy short postroll so
	// companion bg_loop does not linger on DB↔Full switches.
	applyLookMediaPostroll(
		pieces,
		hasWipe
			? Math.max(LOOK_MEDIA_POSTROLL_MS, DEFAULT_WIPE_DURATION_MS, wipeCutPointMs, wipeDurationMs)
			: LOOK_HARD_CUT_POSTROLL_MS
	)
}

const VISION_MIXER_PROGRAM_LAYERS = new Set<string>([VMixLayers.VMixMeProgram, VMixLayers.VMixMePreview])

/** The Take owns the vMix program bus — drop the generic adapters' PROGRAM / PREVIEW objects. */
function stripVisionMixerProgramObjects(pieces: IBlueprintPiece[]): void {
	for (const piece of pieces) {
		if (!piece.content.timelineObjects) continue
		piece.content.timelineObjects = piece.content.timelineObjects.filter(
			(obj) => !VISION_MIXER_PROGRAM_LAYERS.has(String(obj.layer))
		)
	}
}

/**
 * vMix program switch for a Take. Wiped Takes fire the wipe's stinger at Take — vMix holds
 * the outgoing look until the stinger's own cut point, where the idle Caspar look hot-PLAYs.
 * Hard cuts CUT once the keepalive has given the idle look its first frame.
 */
function attachVmixTake(
	config: StudioConfig,
	pieces: IBlueprintPiece[],
	partExternalId: string,
	slot: LookSlot,
	wipe: VideoObject | undefined,
	wipeFile: string | undefined,
	wipeDurationMs: number,
	hardCutStartMs: number
): void {
	// Look-bearing Takes program the look input. Takes with no look content on the
	// claimed slot (headlines / LED-only moments) must not cut PGM to a black NDI —
	// program the raw camera input instead (clean GFX rides above via Overlay 1).
	const cameraInput = getVmixCameraInput(config)
	const input = partHasLookMedia(pieces, slot) || cameraInput <= 0 ? getVmixLookInput(config, slot) : cameraInput
	const transition: TSR.VMixTransition = wipeFile
		? { effect: vmixStingerForWipeFile(wipeFile), duration: wipeDurationMs }
		: { effect: TSR.VMixTransitionType.Cut, duration: 0 }
	const timelineObjects: IBlueprintPiece['content']['timelineObjects'] = createVMixTakeTimelineObjects(input, {
		start: wipeFile ? 0 : hardCutStartMs,
		transition,
		previewInput: getVmixLookInput(config, otherLookSlot(slot)),
	})
	// Feed mode keeps the camera on look-input layer 1 statically — no prio-0
	// `{2: feed}` object that would drop the camera when a take lacks one.
	const label = `vMix ${transition.effect} → ${input}`

	const wipePiece = wipeFile ? findWipePieceForObject(pieces, wipe) : undefined
	if (wipeFile) {
		const mutes = (wipePiece?.content.timelineObjects ?? []).filter(
			(obj) => String(obj.layer) === (SisyfosLayers.ForceMute as string)
		)
		if (mutes.length === 0) {
			const wipeMutes = getWipeForceMuteChannels(config)
			if (wipeMutes.length > 0) {
				mutes.push(getAudioObjectOnLayer(config, SisyfosLayers.ForceMute, wipeMutes))
			}
		}
		for (const mute of mutes) {
			// Stinger fires VMIX_STINGER_PREVIEW_LEAD_MS after Take — hold the mute through its tail.
			mute.enable = { start: 0, duration: wipeDurationMs + VMIX_STINGER_PREVIEW_LEAD_MS }
		}
		timelineObjects.push(...mutes)
	}
	if (wipePiece) {
		wipePiece.content.timelineObjects = timelineObjects
		wipePiece.enable = { start: 0 }
		wipePiece.pieceType = IBlueprintPieceType.InTransition
		wipePiece.prerollDuration = config.casparcgLatency
		wipePiece.content.ignoreAudioFormat = true
		wipePiece.content.ignoreMediaObjectStatus = true
		wipePiece.expectedPackages = undefined
		wipePiece.name = `${wipePiece.name.replace(/\s*\|\s*[\w./-]+$/, '')} | ${label}`
		return
	}

	const transitionLabel =
		typeof wipe?.attributes?.transition === 'string' && wipe.attributes.transition.trim()
			? wipe.attributes.transition.trim()
			: undefined
	const sourceLayerId = wipeFile ? SourceLayer.PgmWipe : SourceLayer.PgmRoute
	pieces.push(
		literal<IBlueprintPiece>({
			enable: { start: 0 },
			externalId: `${partExternalId}_pgm_route`,
			name: wipeFile
				? `Wipe${transitionLabel ? ` · ${transitionLabel}` : ''} | ${label}`
				: `PGM ${slot} | ${label}`,
			lifespan: PieceLifespan.WithinPart,
			sourceLayerId,
			outputLayerId: getOutputLayerForSourceLayer(sourceLayerId),
			...(wipeFile ? { pieceType: IBlueprintPieceType.InTransition } : {}),
			content: {
				fileName: wipeFile,
				ignoreAudioFormat: true,
				ignoreMediaObjectStatus: true,
				timelineObjects,
			},
			prerollDuration: config.casparcgLatency,
		})
	)
}

/**
 * Phase-locked db_loop on vMix: baseline plays `loops/db_loop` on BOTH slots at
 * opacity 0, so a DoubleBox take only raises opacity — never restarts the
 * producer (a restart would de-phase the frame vs the other channel). The
 * DoubleBox-frame piece claims the incoming slot at Take (opacity 1); the other
 * slot reveals at the outgoing off-air point so the idle channel is already
 * framed when the next Take composes on it. Runs after {@link remapLookLayers}
 * so the A→B remap cannot collapse the two objects onto one channel.
 */
function applyVmixDoubleBoxPhaseLock(pieces: IBlueprintPiece[], lookSlot: LookSlot, offAirMs: number): void {
	const claimed = getLookLayers(lookSlot).doubleBoxLoop
	const other = getLookLayers(otherLookSlot(lookSlot)).doubleBoxLoop
	for (const piece of pieces) {
		const objects = piece.content.timelineObjects ?? []
		const claimedObjects = objects.filter((obj) => {
			if (String(obj.layer) !== (claimed as string)) return false
			const content = obj.content as TSR.TimelineContentCCGMedia
			return isCasparMedia(content) && content.file === toCasparPlayPath(DOUBLEBOX_LOOP_FILE)
		})
		if (claimedObjects.length === 0) continue
		for (const obj of claimedObjects) {
			const content = obj.content as TSR.TimelineContentCCGMedia
			content.mixer = { ...(content.mixer ?? {}), opacity: 1 }
			obj.keyframes = (obj.keyframes ?? []).filter(
				(kf) => (kf.content as { playing?: boolean }).playing !== false
			)
		}
		const base = claimedObjects[0]
		objects.push(
			literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
				id: '',
				enable: { start: Math.max(0, Math.floor(offAirMs)) },
				layer: other,
				priority: base.priority ?? 1,
				content: {
					deviceType: TSR.DeviceType.CASPARCG,
					type: TSR.TimelineContentTypeCasparCg.MEDIA,
					file: toCasparPlayPath(DOUBLEBOX_LOOP_FILE),
					loop: true,
					mixer: { opacity: 1 },
				},
			})
		)
		piece.content.timelineObjects = objects
	}
}

/**
 * vMix studios never stop the phase-locked db_loop — drop any EMPTY / paused /
 * foreign-file MEDIA a clear path emitted on the look db_loop layers.
 */
function stripVmixDoubleBoxLoopClears(pieces: IBlueprintPiece[]): void {
	const dbLoopLayers = new Set<string>([LOOK_A_LAYERS.doubleBoxLoop, LOOK_B_LAYERS.doubleBoxLoop])
	for (const piece of pieces) {
		const objects = piece.content.timelineObjects
		if (!objects) continue
		piece.content.timelineObjects = objects.filter((obj) => {
			if (!dbLoopLayers.has(String(obj.layer))) return true
			const content = obj.content as TSR.TimelineContentCCGMedia
			if (!isCasparMedia(content)) return true
			if (content.playing === false) return false
			return content.file === toCasparPlayPath(DOUBLEBOX_LOOP_FILE)
		})
	}
}

/**
 * vMix studios: equal priority (1) on every look-compose MEDIA object — clip /
 * camera / ILU / db_loop, incoming and EMPTY clears alike — so identical content
 * diffs clean and a later-id EMPTY can never shadow the incoming look. Also sets
 * `noStarttime` on clip/ILU media so playTime is null and a rebased instance
 * cannot trigger a seek-forward reload (editorial `seek` is kept for LOADBG).
 */
function normalizeVmixLookComposeObjects(pieces: IBlueprintPiece[]): void {
	const clipIluLayers = new Set<string>([
		LOOK_A_LAYERS.clip,
		LOOK_B_LAYERS.clip,
		LOOK_A_LAYERS.ilu,
		LOOK_B_LAYERS.ilu,
	])
	for (const piece of pieces) {
		for (const obj of piece.content.timelineObjects ?? []) {
			const layer = String(obj.layer)
			if (!VMIX_LOOK_COMPOSE_MEDIA_LAYERS.has(layer)) continue
			const content = obj.content as TSR.TimelineContentCCGMedia
			if (!isCasparMedia(content)) continue
			obj.priority = 1
			if (clipIluLayers.has(layer) && content.file !== 'EMPTY') {
				content.noStarttime = true
			}
		}
	}
}

/**
 * vMix owns the live camera: any Caspar look CAM left on this Take (route:// ingest or a
 * camera EMPTY) becomes the matching vMix look-input camera layer, or clears it.
 */
function moveLookCameraToVmix(config: StudioConfig, pieces: IBlueprintPiece[], slot: LookSlot): void {
	const cameraLayer = getLookLayers(slot).camera as string
	for (const piece of pieces) {
		const objects = piece.content.timelineObjects
		if (!objects) continue
		piece.content.timelineObjects = objects.flatMap((obj) => {
			if (String(obj.layer) !== cameraLayer) return [obj]
			const content = obj.content as TSR.TimelineContentCCGMedia
			if (content.type !== TSR.TimelineContentTypeCasparCg.MEDIA) return [obj]
			const base = { enable: obj.enable, priority: obj.priority }
			if (content.file === 'EMPTY') {
				// Feed mode keeps the camera on look-input layer 1 statically — a
				// camera EMPTY must not emit an INPUT object that drops layer 1.
				if (getVmixLookFeedInput(config, slot) > 0) return []
				return [
					literal<TimelineBlueprintExt<TSR.TimelineContentVMixInput>>({
						id: '',
						...base,
						layer: slot === 'A' ? VMixLayers.VMixLookInputA : VMixLayers.VMixLookInputB,
						content: {
							deviceType: TSR.DeviceType.VMIX,
							type: TSR.TimelineContentTypeVMix.INPUT,
							layers: {},
						},
					}),
				]
			}
			if (parseRouteMediaChannel(content.file) === undefined) return [obj]
			const vmixObjects = createVMixLookCameraTimelineObjects(config, content.mixer?.fill, base, slot)
			remapLookLayers([{ content: { timelineObjects: vmixObjects } } as IBlueprintPiece], slot)
			return vmixObjects
		})
	}
}

/** True when Full-look CAM on 115 would cover SYN/VT (110) or weather underlay (116). */
function shouldClearLookCamera(pieces: IBlueprintPiece[]): boolean {
	for (const piece of pieces) {
		if (piece.sourceLayerId === (SourceLayer.VO as string) || piece.sourceLayerId === (SourceLayer.VT as string)) {
			return true
		}
		for (const obj of piece.content.timelineObjects ?? []) {
			const content = obj.content as { type?: string; file?: string }
			if (
				content?.type === TSR.TimelineContentTypeCasparCg.MEDIA &&
				typeof content.file === 'string' &&
				/bg_pocasie/i.test(content.file)
			) {
				return true
			}
		}
	}
	return false
}

/** Layers whose Caspar MEDIA audio rides the PGM route and must duck under wipe SFX. */
const EDITORIAL_AUDIO_LOOK_LAYERS = new Set<string>([
	CasparCGLayers.CasparCGClipPlayer2,
	CasparCGLayers.CasparCGClipPlayer2B,
	CasparCGLayers.CasparCGPgmIluPlayer,
	CasparCGLayers.CasparCGPgmIluPlayerB,
	CasparCGLayers.CasparCGIluPlayer,
])

/** Numeric start of a timeline object enable (non-array enables only). */
function timelineObjectStartMs(obj: TimelineBlueprintExt): number {
	const enable = obj.enable
	if (!enable || Array.isArray(enable)) return 0
	return typeof enable.start === 'number' ? enable.start : 0
}

/**
 * Duck one media object for the outro jingle. Objects starting at or after the
 * cue go silent for their whole life; objects already playing keep their lead-in
 * audio and get a volume-0 keyframe at the cue boundary (object-relative), so
 * air audio matches the jingle handoff instead of going silent early or never.
 */
function duckMediaObjectAtBoundary(
	obj: TimelineBlueprintExt,
	absoluteObjStartMs: number,
	outroStartMs: number,
	setVolume: (obj: TimelineBlueprintExt, volume: number) => void
): void {
	// Hot-play reveal keyframes can carry volume — keyframe content deep-merges,
	// so any volume-carrying keyframe after the boundary would re-raise it. For
	// objects starting inside the cue that is every keyframe (threshold 0); for
	// objects already playing, the ones at or after the boundary.
	const keyframeThresholdMs =
		absoluteObjStartMs >= outroStartMs ? 0 : Math.max(0, Math.floor(outroStartMs - absoluteObjStartMs))
	const keyframes = (obj.keyframes ?? []).map((keyframe) => {
		const start = (keyframe.enable as { start?: number })?.start
		const mixer = (keyframe.content as { mixer?: { volume?: number } })?.mixer
		if (
			typeof start === 'number' &&
			start >= keyframeThresholdMs &&
			mixer &&
			typeof mixer.volume === 'number' &&
			mixer.volume > 0
		) {
			return {
				...keyframe,
				content: { ...keyframe.content, mixer: { ...mixer, volume: 0 } },
			}
		}
		return keyframe
	})
	if (absoluteObjStartMs >= outroStartMs) {
		setVolume(obj, 0)
		obj.keyframes = keyframes
		return
	}
	const muteAtMs = keyframeThresholdMs
	obj.keyframes = [
		...keyframes,
		{
			id: '',
			enable: { start: muteAtMs },
			content: {
				deviceType: TSR.DeviceType.CASPARCG,
				type: TSR.TimelineContentTypeCasparCg.MEDIA,
				// Volume only — keyframe content deep-merges (the bare-PLAY keyframe
				// pattern depends on it), and copying the base mixer would freeze its
				// opacity over any reveal keyframe that fired before the boundary.
				mixer: { volume: 0 },
			},
		},
	]
}

/** Set the Caspar mixer volume on a clip/ILU MEDIA object in place. */
function setLookClipMixerVolume(obj: TimelineBlueprintExt, volume: number): void {
	const content = obj.content as TSR.TimelineContentCCGMedia
	content.mixer = { ...(content.mixer ?? {}), volume }
}

/** Hold look-clip Caspar mixer at 0 for the rest of the part (outro jingle). */
function muteLookClipAudioForRestOfPart(pieces: IBlueprintPiece[], outroStartMs: number = 0): void {
	for (const piece of pieces) {
		const pieceStartMs = typeof piece.enable?.start === 'number' ? piece.enable.start : 0
		for (const obj of piece.content.timelineObjects ?? []) {
			if (!EDITORIAL_AUDIO_LOOK_LAYERS.has(String(obj.layer))) continue
			const content = obj.content as TSR.TimelineContentCCGMedia | undefined
			if (!content || content.type !== TSR.TimelineContentTypeCasparCg.MEDIA) continue
			const objStartMs = timelineObjectStartMs(obj as TimelineBlueprintExt)
			duckMediaObjectAtBoundary(
				obj as TimelineBlueprintExt,
				pieceStartMs + objStartMs,
				outroStartMs,
				setLookClipMixerVolume
			)
		}
	}
}

/** Wipe overlay SFX must not mix under `outro.mov` (PGM 210 owns the sting). */
function mutePgmWipeOverlayAudio(pieces: IBlueprintPiece[], outroStartMs: number = 0): void {
	for (const piece of pieces) {
		const pieceStartMs = typeof piece.enable?.start === 'number' ? piece.enable.start : 0
		for (const obj of piece.content.timelineObjects ?? []) {
			if (!isPgmWipeEffectsLayer(String(obj.layer))) continue
			const content = obj.content as TSR.TimelineContentCCGMedia | undefined
			if (!content || content.type !== TSR.TimelineContentTypeCasparCg.MEDIA) continue
			const objStartMs = timelineObjectStartMs(obj as TimelineBlueprintExt)
			duckMediaObjectAtBoundary(
				obj as TimelineBlueprintExt,
				pieceStartMs + objStartMs,
				outroStartMs,
				(target, volume) => {
					const targetContent = target.content as TSR.TimelineContentCCGMedia
					targetContent.mixer = { ...(targetContent.mixer ?? {}), volume }
				}
			)
		}
	}
}

/** vMix wiped Takes: look clip/ILU layers ramp volume back over the sting. */
const VMIX_RAMP_AUDIO_LOOK_LAYERS = new Set<string>([
	CasparCGLayers.CasparCGClipPlayer2,
	CasparCGLayers.CasparCGClipPlayer2B,
	CasparCGLayers.CasparCGPgmIluPlayer,
	CasparCGLayers.CasparCGPgmIluPlayerB,
])

/** Ramp keyframe offset after Take (start of the sting) for the vMix clip/ILU audio fade. */
const VMIX_WIPE_AUDIO_RAMP_KEYFRAME_MS = 40

/**
 * vMix studios: instead of muting editorial clip audio for the sting window and
 * jumping back (which restarted the bed "jumping" on every wipe), hold the look
 * clip/ILU mixer at volume 0 and ramp to the editorial level over `stingCoverMs`
 * via a LINEAR mixer transition (`MIXER <ch>-<layer> VOLUME <v> <frames> LINEAR`).
 * The transition must live at mixer level on the keyframe — casparcg-state reads
 * `mixer.changeTransition`/`inTransition`, not a per-property TransitionObject.
 * The LED `ilu-zaver` player keeps the old mute.
 */
function rampVmixLookClipAudio(pieces: IBlueprintPiece[], stingCoverMs: number): void {
	const transition: TSR.CasparCGTransitionInner = { duration: stingCoverMs, easing: TSR.Ease.LINEAR }
	for (const piece of pieces) {
		// SYN clips carry no volume ramping — the bite/bed plays at its editorial
		// level from Take (SJV/ŠPORT ILU beds must not fade in under the live read).
		if (piece.sourceLayerId === (SourceLayer.VO as string)) continue
		for (const obj of piece.content.timelineObjects ?? []) {
			const layer = String(obj.layer)
			const content = obj.content as TSR.TimelineContentCCGMedia | undefined
			if (!content || content.type !== TSR.TimelineContentTypeCasparCg.MEDIA || content.file === 'EMPTY') continue

			if (VMIX_RAMP_AUDIO_LOOK_LAYERS.has(layer)) {
				const baseVolume =
					typeof content.mixer?.volume === 'number' && Number.isFinite(content.mixer.volume)
						? content.mixer.volume
						: 1
				content.mixer = { ...(content.mixer ?? {}), volume: 0 }
				const existing = ((obj as TimelineBlueprintExt).keyframes ?? []) as NonNullable<
					TimelineBlueprintExt<TSR.TimelineContentCCGMedia>['keyframes']
				>
				;(obj as TimelineBlueprintExt).keyframes = [
					...existing,
					{
						id: '',
						enable: { start: VMIX_WIPE_AUDIO_RAMP_KEYFRAME_MS },
						content: {
							deviceType: TSR.DeviceType.CASPARCG,
							type: TSR.TimelineContentTypeCasparCg.MEDIA,
							mixer: {
								volume: baseVolume,
								inTransition: transition,
								changeTransition: transition,
								outTransition: transition,
							},
						},
					},
				]
				continue
			}

			// LED ilu-zaver keeps the legacy mute-until-cut behaviour.
			if (layer === (CasparCGLayers.CasparCGIluPlayer as string)) {
				const baseVolume =
					typeof content.mixer?.volume === 'number' && Number.isFinite(content.mixer.volume)
						? content.mixer.volume
						: 1
				const existing = ((obj as TimelineBlueprintExt).keyframes ?? []) as NonNullable<
					TimelineBlueprintExt<TSR.TimelineContentCCGMedia>['keyframes']
				>
				;(obj as TimelineBlueprintExt).keyframes = [
					...existing,
					{
						id: '',
						enable: { start: 0, duration: stingCoverMs },
						content: {
							deviceType: TSR.DeviceType.CASPARCG,
							type: TSR.TimelineContentTypeCasparCg.MEDIA,
							mixer: { volume: 0 },
						},
					},
					{
						id: '',
						enable: { start: stingCoverMs },
						content: {
							deviceType: TSR.DeviceType.CASPARCG,
							type: TSR.TimelineContentTypeCasparCg.MEDIA,
							mixer: { volume: baseVolume },
						},
					},
				]
			}
		}
	}
}

/** Caspar-PGM path: hold editorial look clip/ILU audio at 0 for the wipe duration. */
function muteEditorialClipAudioDuringWipe(pieces: IBlueprintPiece[], wipeDurationMs: number): void {
	for (const piece of pieces) {
		const objects = piece.content.timelineObjects ?? []
		for (const obj of objects) {
			if (!EDITORIAL_AUDIO_LOOK_LAYERS.has(String(obj.layer))) continue
			const content = obj.content as TSR.TimelineContentCCGMedia | undefined
			if (!content || content.type !== TSR.TimelineContentTypeCasparCg.MEDIA) continue

			const baseVolume =
				typeof content.mixer?.volume === 'number' && Number.isFinite(content.mixer.volume)
					? content.mixer.volume
					: 1

			const existing = ((obj as TimelineBlueprintExt).keyframes ?? []) as NonNullable<
				TimelineBlueprintExt<TSR.TimelineContentCCGMedia>['keyframes']
			>
			;(obj as TimelineBlueprintExt).keyframes = [
				...existing,
				{
					id: '',
					enable: { start: 0, duration: wipeDurationMs },
					content: {
						deviceType: TSR.DeviceType.CASPARCG,
						type: TSR.TimelineContentTypeCasparCg.MEDIA,
						mixer: { volume: 0 },
					},
				},
				{
					id: '',
					enable: { start: wipeDurationMs },
					content: {
						deviceType: TSR.DeviceType.CASPARCG,
						type: TSR.TimelineContentTypeCasparCg.MEDIA,
						mixer: { volume: baseVolume },
					},
				},
			]
		}
	}
}

const LOOK_L3D_TEMPLATE_LAYERS = new Set<string>([
	CasparCGLayers.CasparCGGraphicsInsideIlu,
	CasparCGLayers.CasparCGGraphicsInsideIluB,
	CasparCGLayers.CasparCGGraphicsPgmLowerThird,
	CasparCGLayers.CasparCGGraphicsPgmLowerThirdB,
])
const HEADLINE_L3D_TEMPLATE_LAYERS = new Set<string>([CasparCGLayers.CasparCGGraphicsHeadline])
const L3D_TEMPLATE_LAYERS = new Set<string>([...LOOK_L3D_TEMPLATE_LAYERS, ...HEADLINE_L3D_TEMPLATE_LAYERS])

/** True when the timeline object content is a Caspar TEMPLATE. */
function isCasparTemplate(content: { type?: string }): boolean {
	return content?.type === TSR.TimelineContentTypeCasparCg.TEMPLATE
}

/** True when the timeline object content is Caspar MEDIA. */
function isCasparMedia(content: { type?: string }): boolean {
	return content?.type === TSR.TimelineContentTypeCasparCg.MEDIA
}

/**
 * EMPTY hold needed from `clearStartMs` until the delayed CG ADD. Delayed clears
 * (leave-weather ZAVER) also overlap the ADD by 2f so the outgoing template cannot
 * flash for a frame when EMPTY ends at the same instant the new L3D enables.
 */
function clearHoldFor(clearDurationMs: number | undefined, clearStartMs: number): number | undefined {
	if (clearDurationMs === undefined) return undefined
	if (clearStartMs <= 0) return clearDurationMs
	return Math.max(0, clearDurationMs - clearStartMs) + LOOK_HARD_CUT_OVERLAP_MS
}

/** Shift a Take-time (`start: 0`) enable by `delayMs`; non-zero or non-numeric starts are left alone. */
function shiftEnableStartIfAtTake(obj: { enable?: unknown }, delayMs: number): void {
	if (delayMs <= 0) return
	const enable = obj.enable as { start?: number | string | null } | Array<unknown> | undefined
	if (!enable || Array.isArray(enable)) return
	if (typeof enable.start === 'number' && enable.start === 0) {
		enable.start = delayMs
	}
}

/**
 * On Take: previous L3D is EMPTYed (see {@link appendL3dLayerClear}) so keepalive
 * cannot stack two templates. Incoming L3Ds ADD after a gap — never CG UPDATE.
 *
 * Wiped Takes: wipe overlay covers from 0. Look MEDIA (clips / CAM / Full ILU /
 * weather map / bg_loop) hard-cuts at the look cut so same-channel rebuilds are not
 * visible under a still-open route. Incoming L3Ds ADD after the sting ends so the
 * in-anim is not buried under wipe SFX — except `wipe_pocasie`, where weather GFX
 * lands at the **full air cut** (CLEAR duration aligns with that instant). Same-slot
 * look MEDIA may lead by {@link SAME_SLOT_WIPE_AIR_CUT_LEAD_MS}; do not advance the
 * weather template with that lead.
 *
 * Look compose MEDIA under wipe ({@link applyCasparHotPlayCue}):
 * - **Idle look channel** (Full↔DB / DB→Full): LOAD/PAUSE from Take, then keyframe
 *   `playing: true` at the full air cut so the first frame is ready when `route://N`
 *   flips (no cold PLAY lag). Clip audio stays ducked for the sting
 *   ({@link muteEditorialClipAudioDuringWipe}).
 * - **Same look channel** (DB→DB / Full→Full): delay incoming PLAY to
 *   `wipeLookCutMs` (caller passes air cut − {@link SAME_SLOT_WIPE_AIR_CUT_LEAD_MS})
 *   only — never pause/seek from Take (that LOAD replaces the on-air outgoing clip).
 * - Outgoing MEDIA stays via `previousPartKeepaliveDuration` + look postroll
 *   (= same look-cut instant).
 * `db_loop` stays at enable 0 (same file, OutOnSegmentEnd fill — never EMPTY look A
 * on DoubleBox Takes).
 *
 * Object `enable.start` is **Take-relative** once Sofie `toPartDelay` is correct.
 * Wipe pieces use {@link IBlueprintPieceType.InTransition} so their large
 * `DEFAULT_WIPE_PREROLL_MS` does **not** inflate `toPartDelay` (live AMCP showed
 * ILU/weather LOAD ~500ms after wipe CLEAR ≈ Take+3s when wipe was Normal).
 * `piece.prerollDuration` on Normal pieces still shifts the child group to
 * `control.start − preroll` (LOADBG ahead of control) — do not bake preroll into
 * these enable delays. L3D template pieces also must not inherit look preroll
 * (see {@link applyLookPreroll}) or Sofie holds the CG late.
 *
 * Hard cuts: look MEDIA at 0; L3Ds wait a short {@link L3D_OUT_MS} after CLEAR.
 */
function applyL3dTakeOffsets(
	pieces: IBlueprintPiece[],
	wipeDurationMs: number,
	wipePocasie = false,
	wipeLookCutMs: number = DEFAULT_WIPE_AIR_CUT_MS,
	options?: {
		preloadIdleLookMedia?: boolean
		wipeAirCutMs?: number
		resumeClipIluAtTake?: boolean
		stingLeadMs?: number
	}
): void {
	const hasWipe = wipeDurationMs > 0
	const preloadIdleLookMedia = Boolean(options?.preloadIdleLookMedia)
	const resumeClipIluAtTake = Boolean(options?.resumeClipIluAtTake)
	const stingLeadMs = options?.stingLeadMs ?? 0
	const wipeAirCutMs =
		typeof options?.wipeAirCutMs === 'number' && Number.isFinite(options.wipeAirCutMs)
			? Math.max(0, Math.floor(options.wipeAirCutMs))
			: wipeLookCutMs

	for (const piece of pieces) {
		const lookMediaDelay = hasWipe ? wipeLookCutMs : 0
		const pieceStartMs =
			typeof piece.enable?.start === 'number' && Number.isFinite(piece.enable.start)
				? Math.max(0, Math.floor(piece.enable.start))
				: 0
		let l3dDurationPadMs = 0
		const pocasieReplayObjects: TimelineBlueprintExt[] = []

		for (const obj of piece.content.timelineObjects ?? []) {
			const layer = String(obj.layer)
			const content = obj.content as { type?: string; file?: string; seek?: number; playing?: boolean }

			if (L3D_TEMPLATE_LAYERS.has(layer) && isCasparTemplate(content)) {
				if (hasWipe && wipePocasie) {
					// Weather GFX ADDs early — only its CEF load warms under the
					// wipe cover; the _replay copy below owns the on-air cascade.
					// Rebase both the piece and the object: the WX piece's editorial
					// start sits ~2 s in, which would push the ADD past the reveal.
					if (typeof piece.enable?.start === 'number' && piece.enable.start > POCASIE_L3D_PRELOAD_MS) {
						// 0, not POCASIE_L3D_PRELOAD_MS — the armed template needs the
						// incoming object live from Take or the gap CG STOPs it.
						piece.enable.start = 0
					}
					const rebasedStart = Math.max(
						0,
						POCASIE_L3D_PRELOAD_MS - Math.max(0, (piece.enable as { start?: number })?.start ?? 0)
					)
					const objEnable = obj.enable as { start?: number | string | null } | undefined
					if (objEnable && !Array.isArray(obj.enable) && typeof objEnable.start === 'number') {
						// Piece already at ≤400 ms: the ADD lands later than its
						// original slot — pad the finite piece window like the
						// generic path so the template keeps its declared duration.
						const addDelayMs = rebasedStart - objEnable.start
						if (addDelayMs > 0) l3dDurationPadMs = Math.max(l3dDurationPadMs, addDelayMs)
						// Start at Take — the idle-preview-armed template dies with
						// the preview piece; any gap would CG STOP it and force a
						// cold re-ADD. The ADD keeps data {} (blanked below) so the
						// warm load stays paused on the map frame; the last-frame
						// copy below owns the on-air cascade.
						objEnable.start = 0
					}
					// Second copy lands on the sting's LAST frame — its CG UPDATE
					// carries the real city data, and pocasie.update()→play() starts
					// the card cascade exactly as the cover lifts. Nothing of the
					// weather GFX may show earlier: the Take object below keeps {}
					// so the warm load paints only the map frame.
					if (wipeDurationMs > 0 && (content as { name?: string }).name === 'gfx/pocasie') {
						const templateContent = content as TSR.TimelineContentCCGTemplate
						// enable.start is piece-relative: a piece that kept a
						// sub-preload start would push the trigger past the cut.
						// Sting head (vMix lead) + duration − one frame = the last
						// covered frame boundary.
						const replayStartMs = Math.max(
							0,
							stingLeadMs +
								wipeDurationMs -
								WIPE_FRAME_MS -
								Math.max(0, (piece.enable as { start?: number })?.start ?? 0)
						)
						pocasieReplayObjects.push(
							literal<TimelineBlueprintExt<TSR.TimelineContentCCGTemplate>>({
								id: '',
								enable: { start: replayStartMs },
								layer: obj.layer,
								priority: obj.priority,
								content: {
									...templateContent,
								},
							})
						)
						// update() always calls play() — blank the Take object's payload
						// so neither the warm-load ADD nor an early UPDATE can cascade
						// under the wipe cover; the last-frame copy owns the unroll.
						templateContent.data = {}
					}
					continue
				}
				let l3dInDelay = L3D_OUT_MS
				if (hasWipe) {
					if (pieceStartMs === 0) {
						// After the sting ends.
						l3dInDelay = wipeDurationMs
					} else if (pieceStartMs < wipeDurationMs) {
						// Editorial start falls under the sting — land at wipe end.
						l3dInDelay = wipeDurationMs - pieceStartMs
					} else {
						// Already after the sting — piece.enable.start is enough.
						l3dInDelay = 0
					}
				}
				if (l3dInDelay > 0 && obj.enable && !Array.isArray(obj.enable) && obj.enable.start === 0) {
					l3dDurationPadMs = Math.max(l3dDurationPadMs, l3dInDelay)
				}
				shiftEnableStartIfAtTake(obj, l3dInDelay)
				continue
			}

			if (!isLookComposeLayer(layer) || L3D_TEMPLATE_LAYERS.has(layer)) continue
			if (!isCasparMedia(content)) continue
			// Look / L3D CLEAR EMPTYs must stay at Take (sport SYN + previous L3D),
			// except leave-weather ILU EMPTY which is scheduled at the air cut above.
			if (content.file === 'EMPTY') continue

			// Continuous db_loop OutOnSegmentEnd — keep enable 0 so the frame never
			// blinks off between DoubleBoxes in the same tema (either physical slot).
			if (
				hasWipe &&
				(layer === (LOOK_A_LAYERS.doubleBoxLoop as string) || layer === (LOOK_B_LAYERS.doubleBoxLoop as string))
			) {
				continue
			}

			if (hasWipe && preloadIdleLookMedia) {
				// Idle look channel: LOAD/PAUSE from Take; hot PLAY at the full air cut
				// (route:// flip). route:// CAM uses noStarttime — do not force seek:0.
				const isRoute = typeof content.file === 'string' && content.file.startsWith('route://')
				// vMix: clip/ILU RESUME at Take — the channel is off-air until the
				// stinger cut, so the clip is already running when the cut lands.
				const isLookClipOrIlu =
					layer === (LOOK_A_LAYERS.clip as string) ||
					layer === (LOOK_B_LAYERS.clip as string) ||
					layer === (LOOK_A_LAYERS.ilu as string) ||
					layer === (LOOK_B_LAYERS.ilu as string)
				const playAtMs = resumeClipIluAtTake && isLookClipOrIlu ? 0 : wipeAirCutMs
				applyCasparHotPlayCue(obj as TimelineBlueprintExt, playAtMs, isRoute ? undefined : { seekMs: 0 })
				continue
			}

			// Live look channel (same-slot wipe): delayed PLAY only — do not LOAD/PAUSE
			// over the on-air outgoing clip under the sting.
			shiftEnableStartIfAtTake(obj, lookMediaDelay)
		}

		if (pocasieReplayObjects.length > 0) {
			piece.content.timelineObjects = [...(piece.content.timelineObjects ?? []), ...pocasieReplayObjects]
			// The board only becomes visible when the _replay cascades at the
			// cut — pad by the wipe so a finite piece still shows its full
			// declared duration on air (barely covering the cut would CG-stop
			// it mid-cascade).
			l3dDurationPadMs = Math.max(l3dDurationPadMs, wipeDurationMs)
		}

		// The shifted ADD eats into a finite piece window — pad it so the strap still
		// gets its full declared on-air duration (a wiped Take otherwise hides it ~2s early).
		if (
			l3dDurationPadMs > 0 &&
			typeof piece.enable?.duration === 'number' &&
			Number.isFinite(piece.enable.duration)
		) {
			piece.enable.duration += l3dDurationPadMs
		}
	}
}

/** True when any piece carries an incoming Caspar TEMPLATE object on one of `layers`. */
function partHasIncomingL3dTemplate(pieces: IBlueprintPiece[], layers: Set<string>): boolean {
	return pieces.some((piece) =>
		(piece.content.timelineObjects ?? []).some((obj) => {
			const layer = String(obj.layer)
			if (!layers.has(layer)) return false
			return isCasparTemplate(obj.content as { type?: string })
		})
	)
}

/** Earliest piece.enable.start among pieces that carry an incoming L3D template. */
function minIncomingL3dPieceStartMs(pieces: IBlueprintPiece[], layers: Set<string>): number {
	let minStart: number | undefined
	for (const piece of pieces) {
		const hasL3d = (piece.content.timelineObjects ?? []).some((obj) => {
			const layer = String(obj.layer)
			if (!layers.has(layer)) return false
			return isCasparTemplate(obj.content as { type?: string })
		})
		if (!hasL3d) continue
		const start = piece.enable?.start
		if (typeof start !== 'number' || !Number.isFinite(start) || start < 0) continue
		const floored = Math.floor(start)
		minStart = minStart === undefined ? floored : Math.min(minStart, floored)
	}
	return minStart ?? 0
}

/** True when this part already owns look ILU MEDIA (e.g. weather `bg_pocasie`). */
function partHasLookIluMedia(pieces: IBlueprintPiece[], lookSlot: LookSlot): boolean {
	const iluLayer = getLookLayers(lookSlot).ilu
	return pieces.some((piece) =>
		(piece.content.timelineObjects ?? []).some((obj) => {
			if (String(obj.layer) !== (iluLayer as string)) return false
			const content = obj.content as { type?: string; file?: string }
			if (!isCasparMedia(content)) return false
			return content.file !== 'EMPTY'
		})
	)
}

/**
 * True when on-air pieces include LED `gfx/ilu-zaver` MEDIA with an `iluFile`.
 * Ad-lib-only ingest (absent from `pieces`) must not count — that false positive
 * delayed unrelated LED ILU / L3D CLEAR on wiped GFX shells.
 */
function isActiveIluZaverPiece(piece: IBlueprintPiece): boolean {
	// parseGraphic names pieces `gfx/ilu-zaver | …` from raw clipName; isIluZaver trims
	// via normalizeGraphicClipName — trim here so leading/trailing whitespace still matches.
	// Headlines share CasparCGIluPlayer but use SourceLayer.IluMedia and a different name.
	if (
		!String(piece.name || '')
			.trim()
			.toLowerCase()
			.startsWith('gfx/ilu-zaver')
	)
		return false
	const fileName = (piece.content as { fileName?: string }).fileName
	if (!fileName) return false
	return (piece.content.timelineObjects ?? []).some((obj) => {
		if (String(obj.layer) !== (CasparCGLayers.CasparCGIluPlayer as string)) return false
		const content = obj.content as { type?: string; file?: string }
		return isCasparMedia(content) && content.file !== 'EMPTY'
	})
}

/** True when any piece in the part is an active ilu-zaver overlay (leaving-weather hold path). */
function partHasActiveIluZaver(pieces: IBlueprintPiece[]): boolean {
	return pieces.some(isActiveIluZaverPiece)
}

/** True when this part plays look CAM (live `route://5` / DeckLink) — do not EMPTY it. */
function partHasLookCameraMedia(pieces: IBlueprintPiece[], lookSlot: LookSlot): boolean {
	const cameraLayer = getLookLayers(lookSlot).camera
	const vmixCameraLayer = lookSlot === 'A' ? VMixLayers.VMixLookInputA : VMixLayers.VMixLookInputB
	return pieces.some((piece) =>
		(piece.content.timelineObjects ?? []).some((obj) => {
			if (String(obj.layer) === (vmixCameraLayer as string)) {
				return Boolean((obj.content as TSR.TimelineContentVMixInput).layers?.[1])
			}
			if (String(obj.layer) !== (cameraLayer as string)) return false
			const content = obj.content as { type?: string; file?: string; inputType?: string }
			if (content?.type === TSR.TimelineContentTypeCasparCg.INPUT) return true
			if (!isCasparMedia(content) || content.file === 'EMPTY') return false
			return true
		})
	)
}

/** True when this part plays non-EMPTY Caspar MEDIA on the look clip layer (SYN/VT/ILU clips). */
function partHasLookClipMedia(pieces: IBlueprintPiece[], lookSlot: LookSlot): boolean {
	const clipLayer = getLookLayers(lookSlot).clip
	return pieces.some((piece) =>
		(piece.content.timelineObjects ?? []).some((obj) => {
			if (String(obj.layer) !== (clipLayer as string)) return false
			const content = obj.content as { type?: string; file?: string }
			if (!isCasparMedia(content) || content.file === 'EMPTY') return false
			return true
		})
	)
}

/** True when this part plays non-EMPTY Caspar MEDIA on the look `db_loop` layer. */
function partHasLookDoubleBoxLoopMedia(pieces: IBlueprintPiece[], lookSlot: LookSlot): boolean {
	const dbLoopLayer = getLookLayers(lookSlot).doubleBoxLoop
	return pieces.some((piece) =>
		(piece.content.timelineObjects ?? []).some((obj) => {
			if (String(obj.layer) !== (dbLoopLayer as string)) return false
			const content = obj.content as { type?: string; file?: string }
			return isCasparMedia(content) && content.file !== 'EMPTY'
		})
	)
}

/**
 * True when the Take composes any look content on `lookSlot` — clip / ILU / CAM /
 * db_loop / scheduled look-baked L3D template. Companion `bg_loop` and EMPTY
 * clear objects do not count. The dedicated headline L3D rides clean GFX, so a
 * headline-only Take still falls back to the camera input instead of cutting to
 * a look that has no picture.
 */
function partHasLookMedia(pieces: IBlueprintPiece[], lookSlot: LookSlot): boolean {
	return (
		partHasLookClipMedia(pieces, lookSlot) ||
		partHasLookIluMedia(pieces, lookSlot) ||
		partHasLookCameraMedia(pieces, lookSlot) ||
		partHasLookDoubleBoxLoopMedia(pieces, lookSlot) ||
		partHasIncomingL3dTemplate(pieces, LOOK_L3D_TEMPLATE_LAYERS)
	)
}

/**
 * Priority-2 `EMPTY` MEDIA object for a look layer — clears whatever the
 * previous part left (clip / CAM / loop) for `clearDurationMs` starting at
 * `clearStartMs`; open-ended when no duration is given.
 */
function emptyLookMediaObject(
	layer: CasparCGLayers,
	clearDurationMs?: number,
	clearStartMs: number = 0
): TimelineBlueprintExt<TSR.TimelineContentCCGMedia> {
	return literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
		id: '',
		enable: {
			start: clearStartMs,
			...(clearDurationMs !== undefined ? { duration: clearDurationMs } : {}),
		},
		layer,
		priority: 2,
		content: {
			deviceType: TSR.DeviceType.CASPARCG,
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: 'EMPTY',
		},
	})
}

/** externalId suffix of the dormant 'Idle look preview' placeholder piece. */
export const IDLE_LOOK_PREVIEW_EXTERNAL_ID_SUFFIX = '_lookidlepreview'

/** Extra hold after the computed off-air point before re-arming that channel with the next look. */
export const IDLE_LOOK_PREVIEW_REARM_DELAY_MS = 1500

/** Preview-piece content key holding the pre-mutation clears of pieces an arm delayed/deleted. */
const IDLE_PREVIEW_CLEARS_STASH = 'idlePreviewClearsStash'

/**
 * Dormant 'Idle look preview' placeholder, emitted on every playable part so
 * `onSetAsNext` can later arm it with paused clones of the *actual* next part's
 * look media. `insertPiece` cannot reach the on-air `'current'` part and
 * `updatePieceInstance` can only mutate an existing piece, so the piece must
 * already exist — it ships empty and is a no-op until armed.
 */
export function createIdleLookPreviewPiece(partExternalId: string): IBlueprintPiece {
	return literal<IBlueprintPiece>({
		enable: { start: 0 },
		externalId: `${partExternalId}${IDLE_LOOK_PREVIEW_EXTERNAL_ID_SUFFIX}`,
		name: 'Idle look preview',
		lifespan: PieceLifespan.WithinPart,
		sourceLayerId: SourceLayer.LookIdlePreview,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.LookIdlePreview),
		content: {
			timelineObjects: [] as TimelineBlueprintExt[],
		},
	})
}

/**
 * Hidden `AUDIO {muted:false}` on the claimed look input at Take — the on-air
 * counterpart of the idle-preview mute window: a take/cancel inside
 * {@link IDLE_LOOK_PREVIEW_REARM_DELAY_MS} (or a timeline rebuild that drops the
 * armed unmute) can leave the input muted, so the part that takes it on air
 * always restores its audio itself. Emitted on every look-claiming part.
 */
export function createLookAudioResetPiece(partExternalId: string, slot: LookSlot): IBlueprintPiece {
	return literal<IBlueprintPiece>({
		enable: { start: 0 },
		externalId: `${partExternalId}_look_audio_reset`,
		name: 'Look audio reset',
		lifespan: PieceLifespan.WithinPart,
		sourceLayerId: SourceLayer.LookAudioReset,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.LookAudioReset),
		content: {
			timelineObjects: [
				literal<TimelineBlueprintExt<TSR.TimelineContentVMixAudio>>({
					id: '',
					enable: { start: 0 },
					layer: slot === 'A' ? VMixLayers.VMixLookInputAAudio : VMixLayers.VMixLookInputBAudio,
					priority: 1,
					content: {
						deviceType: TSR.DeviceType.VMIX,
						type: TSR.TimelineContentTypeVMix.AUDIO,
						muted: false,
						audioBuses: 'M,A',
					},
				}),
			] as TimelineBlueprintExt[],
		},
	})
}

/** Clip / ILU / `db_loop` layers a preview may clone on `slot` (vMix drops db_loop — it is phase-locked). */
export function idleLookMediaLayers(slot: LookSlot, vmixProgram: boolean): CasparCGLayers[] {
	const layers = getLookLayers(slot)
	return vmixProgram ? [layers.clip, layers.ilu] : [layers.clip, layers.ilu, layers.doubleBoxLoop]
}

/**
 * Look slots on which `pieces` carry live look MEDIA — the channel currently on
 * PGM. EMPTY clears and (vMix) the phase-locked opacity-0 `db_loop` re-assert
 * don't count: they are placeholders, not the live signal. On vMix a look can
 * also hold program with no Caspar MEDIA at all (camera-only parts drive the
 * vMix input directly), so a `vmix_me_program` object targeting a look input
 * marks that slot live too.
 */
export function liveLookSlotsForPieces(
	pieces: ReadonlyArray<{
		content?: { timelineObjects?: ReadonlyArray<{ layer?: unknown; content?: unknown }> }
	}>,
	vmixProgram: boolean,
	vmixLookInputs?: { a: number | undefined; b: number | undefined }
): Set<LookSlot> {
	const liveLayers = (slot: LookSlot): Set<string> => {
		const layers = getLookLayers(slot)
		return new Set<string>(
			(vmixProgram
				? [layers.clip, layers.camera, layers.ilu]
				: [layers.clip, layers.camera, layers.ilu, layers.doubleBoxLoop]
			).map(String)
		)
	}
	const liveA = liveLayers('A')
	const liveB = liveLayers('B')
	const slots = new Set<LookSlot>()
	for (const piece of pieces) {
		for (const obj of piece.content?.timelineObjects ?? []) {
			const layer = String(obj.layer)
			const content = obj.content as TSR.TimelineContentCCGMedia | undefined
			if (isCasparMedia(content ?? {}) && content?.file && content.file !== 'EMPTY') {
				if (liveA.has(layer)) slots.add('A')
				else if (liveB.has(layer)) slots.add('B')
				continue
			}
			if (vmixProgram && vmixLookInputs && layer === (VMixLayers.VMixMeProgram as string)) {
				const program = obj.content as TSR.TimelineContentVMixProgram | undefined
				if (
					program?.deviceType === TSR.DeviceType.VMIX &&
					program.type === TSR.TimelineContentTypeVMix.PROGRAM
				) {
					if (program.input === vmixLookInputs.a) slots.add('A')
					else if (program.input === vmixLookInputs.b) slots.add('B')
				}
			}
		}
	}
	return slots
}

function swapLookSlotLayerId(layer: string): string {
	return LOOK_A_TO_B[layer] ?? LOOK_B_TO_A[layer] ?? layer
}

function swapVmixLookInputNumber(config: StudioConfig, input: number): number {
	const lookA = getVmixLookInput(config, 'A')
	const lookB = getVmixLookInput(config, 'B')
	if (input === lookA) return lookB
	if (input === lookB) return lookA
	return input
}

/**
 * Per-piece commit marker for the non-atomic runtime rewrite. Content and marker
 * are written in one PieceInstance update, so a retry can tell a repaired piece
 * from an original one instead of swapping already-repaired objects back.
 */
const VMIX_LOOK_SLOT_REPAIR_PRIVATE_DATA_KEY = 'vmixLookSlotRepair'
const VMIX_LOOK_SLOT_REPAIR_INVALID_REASON_KEY =
	'vMix look-slot repair is incomplete; re-select this part before taking it'
const VMIX_LOOK_SLOT_REPAIR_ORIGINAL_INVALID_REASON_ARG = 'originalInvalidReason'

function vmixLookSlotRepairInvalidReason(originalInvalidReason?: ITranslatableMessage): ITranslatableMessage {
	return {
		key: VMIX_LOOK_SLOT_REPAIR_INVALID_REASON_KEY,
		...(originalInvalidReason
			? { args: { [VMIX_LOOK_SLOT_REPAIR_ORIGINAL_INVALID_REASON_ARG]: originalInvalidReason } }
			: {}),
	}
}

function originalInvalidReasonFromVmixRepair(invalidReason?: ITranslatableMessage): ITranslatableMessage | undefined {
	const original = invalidReason?.args?.[VMIX_LOOK_SLOT_REPAIR_ORIGINAL_INVALID_REASON_ARG] as
		ITranslatableMessage | undefined
	return original && typeof original.key === 'string' ? original : undefined
}

function hasVmixLookSlotRepairMarker(piece: IBlueprintPiece, from: LookSlot, to: LookSlot): boolean {
	if (!piece.privateData || typeof piece.privateData !== 'object') return false
	const marker = (piece.privateData as Record<string, unknown>)[VMIX_LOOK_SLOT_REPAIR_PRIVATE_DATA_KEY] as
		{ version?: unknown; from?: unknown; to?: unknown } | undefined
	return marker?.version === 1 && marker.from === from && marker.to === to
}

function withVmixLookSlotRepairMarker(piece: IBlueprintPiece, from: LookSlot, to: LookSlot): IBlueprintPiece {
	const privateData =
		piece.privateData && typeof piece.privateData === 'object' ? (piece.privateData as Record<string, unknown>) : {}
	return {
		...piece,
		privateData: {
			...privateData,
			[VMIX_LOOK_SLOT_REPAIR_PRIVATE_DATA_KEY]: { version: 1, from, to },
		},
	}
}

function runtimeRepairErrorMessage(error: unknown): string {
	if (error instanceof Error) return error.message
	if (typeof error === 'string') return error
	if (typeof error === 'number' || typeof error === 'boolean' || typeof error === 'bigint') return `${error}`
	return 'unknown error'
}

function retargetVmixContentForLookSlotSwap(
	content: TSR.TSRTimelineContent,
	config: StudioConfig,
	destinationSlot?: LookSlot
): TSR.TSRTimelineContent | undefined {
	const vmixContent = content as {
		deviceType?: unknown
		type?: unknown
		input?: unknown
		layers?: Record<number, { input?: unknown } | undefined>
	}
	if (vmixContent.deviceType !== TSR.DeviceType.VMIX) return content

	let next = vmixContent
	let changed = false
	if (typeof vmixContent.input === 'number') {
		const input = swapVmixLookInputNumber(config, vmixContent.input)
		if (input !== vmixContent.input) {
			next = { ...next, input }
			changed = true
		}
	}

	if (vmixContent.type === TSR.TimelineContentTypeVMix.INPUT && destinationSlot && vmixContent.layers) {
		const feedInput = getVmixLookFeedInput(config, destinationSlot)
		if (feedInput > 0) {
			// Feed mode never emits camera EMPTYs: the static baseline camera must
			// remain under the NDI feed rather than be replaced by an empty input.
			if (Object.keys(vmixContent.layers).length === 0) return undefined
			const feedLayer = vmixContent.layers?.[2]
			if (feedLayer?.input !== feedInput) {
				next = {
					...next,
					layers: {
						...vmixContent.layers,
						2: { ...feedLayer, input: feedInput },
					},
				}
				changed = true
			}
		} else if (vmixContent.layers?.[2] !== undefined) {
			const layers = { ...vmixContent.layers }
			delete layers[2]
			next = { ...next, layers }
			changed = true
		}
	}
	return changed ? (next as unknown as TSR.TSRTimelineContent) : content
}

type BlueprintPieceTimelineObject = NonNullable<NonNullable<IBlueprintPiece['content']>['timelineObjects']>[number]

function emptyVmixLookInputTimelineObject(slot: LookSlot): TimelineBlueprintExt<TSR.TimelineContentVMixInput> {
	return literal<TimelineBlueprintExt<TSR.TimelineContentVMixInput>>({
		id: '',
		enable: { start: 0 },
		layer: slot === 'A' ? VMixLayers.VMixLookInputA : VMixLayers.VMixLookInputB,
		priority: 1,
		content: {
			deviceType: TSR.DeviceType.VMIX,
			type: TSR.TimelineContentTypeVMix.INPUT,
			layers: {},
		},
	})
}

/**
 * Legacy look inputs carry no static camera outside rehearsal. A Take composed
 * for a feed-mode slot can therefore have no INPUT object at all; if runtime
 * repair moves it onto a legacy slot it must still shadow the rehearsal
 * calibration camera with an explicit empty composition.
 */
function ensureLegacyDestinationLookInputClear(
	pieces: IBlueprintPiece[],
	config: StudioConfig,
	destinationSlot: LookSlot,
	continuedPieces: ReadonlySet<IBlueprintPiece>
): IBlueprintPiece[] {
	if (getVmixLookFeedInput(config, destinationSlot) > 0) return pieces
	const inputLayer = destinationSlot === 'A' ? VMixLayers.VMixLookInputA : VMixLayers.VMixLookInputB
	const hasInputObject = pieces.some((piece) =>
		(piece.content?.timelineObjects ?? []).some((obj) => {
			if (obj.layer !== inputLayer) return false
			const input = obj.content as TSR.TimelineContentVMixInput | undefined
			return input?.deviceType === TSR.DeviceType.VMIX && input.type === TSR.TimelineContentTypeVMix.INPUT
		})
	)
	if (hasInputObject) return pieces

	const clearPieceIndex = pieces.findIndex(
		(piece) => piece.sourceLayerId === (SourceLayer.PgmLayerClear as string) && !continuedPieces.has(piece)
	)
	const targetIndex =
		clearPieceIndex >= 0
			? clearPieceIndex
			: pieces.findIndex((piece) => !continuedPieces.has(piece) && piece.content?.timelineObjects)
	if (targetIndex < 0) return pieces

	const retargeted = [...pieces]
	const piece = retargeted[targetIndex]
	retargeted[targetIndex] = {
		...piece,
		content: {
			...piece.content,
			timelineObjects: [
				...(piece.content?.timelineObjects ?? []),
				emptyVmixLookInputTimelineObject(destinationSlot),
			],
		},
	}
	return retargeted
}

function retargetTimelineObjectForLookSlotSwap(
	obj: BlueprintPieceTimelineObject,
	config: StudioConfig
): BlueprintPieceTimelineObject | undefined {
	const layer = swapLookSlotLayerId(String(obj.layer))
	const destinationSlot =
		layer === (VMixLayers.VMixLookInputA as string)
			? 'A'
			: layer === (VMixLayers.VMixLookInputB as string)
				? 'B'
				: undefined
	const content = retargetVmixContentForLookSlotSwap(obj.content, config, destinationSlot)
	if (content === undefined) return undefined
	if (layer === String(obj.layer) && content === obj.content) return obj
	return { ...obj, layer, content }
}

function retargetPieceForLookSlotSwap(piece: IBlueprintPiece, config: StudioConfig): IBlueprintPiece {
	if (piece.sourceLayerId === (SourceLayer.StudioCalibrationClear as string)) return piece
	const objects = piece.content?.timelineObjects
	if (!objects?.length) return piece

	let changed = false
	const timelineObjects = objects.flatMap((obj) => {
		const retargeted = retargetTimelineObjectForLookSlotSwap(obj, config)
		if (retargeted === undefined) {
			changed = true
			return []
		}
		if (retargeted !== obj) changed = true
		return [retargeted]
	})
	if (!changed) return piece
	return { ...piece, content: { ...piece.content, timelineObjects } }
}

/**
 * Move a wrongly-generated wiped or cross-slot hard-cut part onto the opposite
 * look slot. The part was composed for an idle channel; only its A/B labels are
 * wrong for the input actually on program. After swapping those labels, force the
 * outgoing channel's media clears to the vMix off-air point so old clip/ILU audio
 * cannot stay live on the input the transition just left.
 */
function retargetPartPiecesAcrossLookSlots(
	pieces: IBlueprintPiece[],
	config: StudioConfig,
	outgoingSlot: LookSlot,
	offAirMs: number,
	partExternalId: string,
	continuedPieces: ReadonlySet<IBlueprintPiece> = new Set()
): IBlueprintPiece[] {
	const destinationSlot = otherLookSlot(outgoingSlot)
	const repairComplete = (piece: IBlueprintPiece) => hasVmixLookSlotRepairMarker(piece, outgoingSlot, destinationSlot)
	const outgoingLayers = getLookLayers(outgoingSlot)
	// db_loop is phase-locked on vMix and must never receive EMPTY.
	const clearLayers = [outgoingLayers.clip, outgoingLayers.ilu, outgoingLayers.lowerThird].map(String)
	const clearLayerSet = new Set(clearLayers)
	const presentClears = new Set<string>()

	let retargeted = pieces.map((piece) =>
		continuedPieces.has(piece) || repairComplete(piece) ? piece : retargetPieceForLookSlotSwap(piece, config)
	)
	retargeted = retargeted.map((piece) => {
		if (continuedPieces.has(piece)) return piece
		const alreadyRepaired = repairComplete(piece)
		const objects = piece.content?.timelineObjects
		if (!objects?.length) return piece

		let changed = false
		const timelineObjects = objects.map((obj) => {
			const layer = String(obj.layer)
			const media = obj.content as TSR.TimelineContentCCGMedia | undefined
			if (!clearLayerSet.has(layer) || !isCasparMedia(media ?? {}) || media?.file !== 'EMPTY') return obj
			presentClears.add(layer)
			if (alreadyRepaired || Array.isArray(obj.enable)) return obj
			if (obj.enable?.start === offAirMs && obj.enable.duration === undefined) return obj
			changed = true
			return { ...obj, enable: { start: offAirMs } }
		})
		if (!changed) return piece
		return { ...piece, content: { ...piece.content, timelineObjects } }
	})

	const missingClears = clearLayers
		.filter((layer) => !presentClears.has(layer))
		.map((layer) => {
			const clear = emptyLookMediaObject(layer as CasparCGLayers, undefined, offAirMs)
			if (layer === String(outgoingLayers.clip) || layer === String(outgoingLayers.ilu)) clear.priority = 1
			return clear
		})
	if (missingClears.length > 0) {
		const clearPieceIndex = retargeted.findIndex(
			(piece) => piece.sourceLayerId === (SourceLayer.PgmLayerClear as string) && !continuedPieces.has(piece)
		)
		if (clearPieceIndex >= 0) {
			const clearPiece = retargeted[clearPieceIndex]
			retargeted[clearPieceIndex] = {
				...clearPiece,
				content: {
					...clearPiece.content,
					timelineObjects: [...(clearPiece.content?.timelineObjects ?? []), ...missingClears],
				},
			}
		} else {
			retargeted.push(
				literal<IBlueprintPiece>({
					enable: { start: 0 },
					externalId: `${partExternalId}_runtime_outgoing_look_clear`,
					name: 'Runtime outgoing look CLEAR',
					lifespan: PieceLifespan.WithinPart,
					sourceLayerId: SourceLayer.PgmLayerClear,
					outputLayerId: getOutputLayerForSourceLayer(SourceLayer.PgmLayerClear),
					content: { timelineObjects: missingClears },
				})
			)
		}
	}

	const finalizedPieces = ensureLegacyDestinationLookInputClear(retargeted, config, destinationSlot, continuedPieces)
	return finalizedPieces.map((piece, index) => {
		const original = pieces[index]
		if ((original && piece === original) || repairComplete(piece)) return piece
		return withVmixLookSlotRepairMarker(piece, outgoingSlot, destinationSlot)
	})
}

function isEmptyLookCleanupObject(obj: BlueprintPieceTimelineObject): boolean {
	const media = obj.content as TSR.TimelineContentCCGMedia | undefined
	if (isCasparMedia(media ?? {}) && media?.file === 'EMPTY') return true
	const input = obj.content as TSR.TimelineContentVMixInput | undefined
	return (
		input?.deviceType === TSR.DeviceType.VMIX &&
		input.type === TSR.TimelineContentTypeVMix.INPUT &&
		Object.keys(input.layers ?? {}).length === 0
	)
}

/**
 * Raw-camera hard cuts do not own either look input, so the usual PROGRAM-slot
 * comparison cannot repair their outgoing cleanup. Move only timed EMPTY
 * cleanup from the stale idle slot onto the look that is actually live now;
 * input-number and preview semantics stay unchanged.
 */
function retargetRawCameraOutgoingClears(
	pieces: IBlueprintPiece[],
	currentSlot: LookSlot,
	offAirMs: number,
	continuedPieces: ReadonlySet<IBlueprintPiece>
): IBlueprintPiece[] {
	const staleSlot = otherLookSlot(currentSlot)
	return pieces.map((piece) => {
		if (continuedPieces.has(piece) || piece.sourceLayerId !== (SourceLayer.PgmLayerClear as string)) return piece
		const objects = piece.content?.timelineObjects
		if (!objects?.length) return piece

		let changed = false
		const timelineObjects = objects.map((obj) => {
			if (Array.isArray(obj.enable) || typeof obj.enable?.start !== 'number') return obj
			const layer = String(obj.layer)
			if (!isEmptyLookCleanupObject(obj)) return obj
			if (obj.enable.start >= offAirMs) {
				if (!layerIsOnLookSlot(layer, staleSlot)) return obj
				const retargetedLayer = swapLookSlotLayerId(layer)
				if (retargetedLayer === layer) return obj
				changed = true
				return { ...obj, layer: retargetedLayer }
			}
			// The part was authored for the idle slot, so its start-of-Take EMPTYs
			// can land on the channel that is actually live now. Firing them before
			// the off-air point would tear the outgoing picture ahead of the camera
			// Cut — hold them to the same off-air point as the retargeted clears.
			if (!layerIsOnLookSlot(layer, currentSlot)) return obj
			changed = true
			return { ...obj, enable: { ...obj.enable, start: offAirMs } }
		})
		if (!changed) return piece
		return { ...piece, content: { ...piece.content, timelineObjects } }
	})
}

function vmixProgramTimelineObjectForPieces(pieces: IBlueprintPiece[]): BlueprintPieceTimelineObject | undefined {
	for (const piece of pieces) {
		for (const obj of piece.content?.timelineObjects ?? []) {
			if (String(obj.layer) !== (VMixLayers.VMixMeProgram as string)) continue
			const program = obj.content as TSR.TimelineContentVMixProgram | undefined
			if (
				program?.deviceType === TSR.DeviceType.VMIX &&
				program.type === TSR.TimelineContentTypeVMix.PROGRAM &&
				typeof program.input === 'number'
			) {
				return obj
			}
		}
	}
	return undefined
}

function vmixProgramInputForPieces(pieces: IBlueprintPiece[]): number | undefined {
	const obj = vmixProgramTimelineObjectForPieces(pieces)
	const program = obj?.content as TSR.TimelineContentVMixProgram | undefined
	return typeof program?.input === 'number' ? program.input : undefined
}

function hasCrossSlotHardCutProgram(pieces: IBlueprintPiece[]): boolean {
	const obj = vmixProgramTimelineObjectForPieces(pieces)
	if (!obj || Array.isArray(obj.enable)) return false
	const program = obj.content as TSR.TimelineContentVMixProgram | undefined
	return (
		program?.transition?.effect === TSR.VMixTransitionType.Cut && obj.enable?.start === LOOK_HARD_CUT_KEEPALIVE_MS
	)
}

/**
 * Runtime guard for the vMix invariant a transition depends on: a wiped Take must
 * change the PROGRAM input, and a cross-slot hard cut must still target the idle
 * input its media was staged for. Segment-scoped ingest can generate either case
 * for the live input; repair the actual next part before arming its idle preview,
 * in rehearsal and on air.
 */
export async function ensureNextWipeUsesIdleLookSlot(
	context: Pick<
		IOnSetAsNextContext,
		| 'getPartInstance'
		| 'getPieceInstances'
		| 'updatePieceInstance'
		| 'insertPiece'
		| 'updatePartInstance'
		| 'logWarning'
		| 'logError'
	>,
	config: StudioConfig
): Promise<boolean> {
	if (!usesVmixProgram(config)) return false

	const [currentPartInstance, nextPartInstance] = await Promise.all([
		context.getPartInstance('current'),
		context.getPartInstance('next'),
	])
	if (!nextPartInstance) return false

	const [currentPieceInstances, nextPieceInstances] = await Promise.all([
		context.getPieceInstances('current'),
		context.getPieceInstances('next'),
	])

	const currentPieces = currentPieceInstances.map((instance) => instance.piece)
	const nextPieces = nextPieceInstances.map((instance) => instance.piece)
	const hasWipe = nextPieceInstances.some(
		(instance) => instance.piece.sourceLayerId === (SourceLayer.PgmWipe as string)
	)
	if (!hasWipe && !hasCrossSlotHardCutProgram(nextPieces)) return false
	const lookAInput = getVmixLookInput(config, 'A')
	const lookBInput = getVmixLookInput(config, 'B')
	// Before the first Take there is no current part, but the baseline owns program
	// and starts on look B. Enforce the same invariant against that baseline.
	const currentInput = currentPartInstance ? vmixProgramInputForPieces(currentPieces) : lookBInput
	const nextInput = vmixProgramInputForPieces(nextPieces)
	if (currentInput === undefined || nextInput === undefined) return false

	const inputSlot = (input: number): LookSlot | undefined =>
		input === lookAInput ? 'A' : input === lookBInput ? 'B' : undefined
	const currentSlot = inputSlot(currentInput)
	const nextSlot = inputSlot(nextInput)
	if (!currentSlot) return false

	const outgoingSlot = currentSlot
	const destinationSlot = otherLookSlot(outgoingSlot)
	// Continued infinites can carry a marker forward from the part where the
	// repair happened. They are not rewritten here, so they must not make a fresh
	// correct next part look like a partially committed repair.
	const repairStarted = nextPieceInstances.some(
		(instance) =>
			!instance.infinite?.fromPreviousPart &&
			hasVmixLookSlotRepairMarker(instance.piece, outgoingSlot, destinationSlot)
	)
	const cameraInput = getVmixCameraInput(config)
	const rawCameraHardCut = !hasWipe && cameraInput > 0 && nextInput === cameraInput
	const repairLookSlot = currentSlot === nextSlot || repairStarted
	if (!repairLookSlot && !rawCameraHardCut) return false

	const offAirMs = vmixOutgoingOffAirMs(config, hasWipe, LOOK_HARD_CUT_KEEPALIVE_MS)
	const continuedPieces = new Set(
		nextPieceInstances.filter((instance) => instance.infinite?.fromPreviousPart).map((instance) => instance.piece)
	)
	const retargetedPieces = repairLookSlot
		? retargetPartPiecesAcrossLookSlots(
				nextPieces,
				config,
				outgoingSlot,
				offAirMs,
				nextPartInstance.part.externalId,
				continuedPieces
			)
		: retargetRawCameraOutgoingClears(nextPieces, currentSlot, offAirMs, continuedPieces)

	const updateEntries = nextPieceInstances.map((instance, index) => ({
		instance,
		retargeted: retargetedPieces[index],
	}))
	// Keep PROGRAM last: a failure before it still looks unrepaired on the next
	// onSetAsNext pass, instead of falsely appearing complete because the input moved.
	updateEntries.sort(
		(a, b) =>
			Number(Boolean(vmixProgramTimelineObjectForPieces([a.instance.piece]))) -
			Number(Boolean(vmixProgramTimelineObjectForPieces([b.instance.piece])))
	)

	const pendingPieceUpdates = updateEntries.filter(
		({ instance, retargeted }) => retargeted && retargeted !== instance.piece
	)
	const needsInsert = retargetedPieces.length > nextPieceInstances.length
	let repairTakeBlock = nextPartInstance.invalidReason?.key === VMIX_LOOK_SLOT_REPAIR_INVALID_REASON_KEY
	const originalInvalidReason = repairTakeBlock
		? originalInvalidReasonFromVmixRepair(nextPartInstance.invalidReason)
		: nextPartInstance.invalidReason

	// Piece writes are not atomic, so own the Take block before touching them. If
	// a write or compensating restore fails, the block is already in place. An
	// unrelated existing invalidReason rides inside ours and is restored only
	// after the repair completes.
	// shortcut: the block gates only manual Takes — Core schedules auto-next from
	// the timeline without consulting invalidReason, so a timed auto-next can still
	// enter a write-failed part. In-memory writes fail only on blueprint bugs, and
	// mutating the current part's autoNext here risks a stalled show after a
	// successful retry; upgrade if write failures ever prove reachable.
	if ((pendingPieceUpdates.length > 0 || needsInsert) && !repairTakeBlock) {
		try {
			await context.updatePartInstance(
				'next',
				{},
				{ invalidReason: vmixLookSlotRepairInvalidReason(originalInvalidReason) }
			)
			repairTakeBlock = true
		} catch (invalidError) {
			const message = runtimeRepairErrorMessage(invalidError)
			context.logError(`Unable to block the next part before vMix look-slot repair: ${message}`)
			throw new Error(`Unable to block the next part before vMix look-slot repair: ${message}`, {
				cause: invalidError,
			})
		}
	}

	const updatedPieces: Array<{
		id: string
		content: IBlueprintPiece['content']
		privateData: IBlueprintPiece['privateData']
	}> = []
	let changed = false
	let writeFailed = false
	let writeError: unknown
	try {
		for (const { instance, retargeted } of pendingPieceUpdates) {
			updatedPieces.push({
				id: instance._id,
				content: instance.piece.content,
				privateData: instance.piece.privateData,
			})
			await context.updatePieceInstance(instance._id, {
				content: retargeted.content,
				privateData: retargeted.privateData,
			})
			changed = true
		}
		if (needsInsert) {
			await context.insertPiece('next', retargetedPieces[retargetedPieces.length - 1])
			changed = true
		}
	} catch (error) {
		writeFailed = true
		writeError = error
	}

	if (writeFailed) {
		const restoreFailures: string[] = []
		for (const update of updatedPieces.reverse()) {
			try {
				await context.updatePieceInstance(update.id, {
					content: update.content,
					privateData: update.privateData,
				})
			} catch {
				restoreFailures.push(update.id)
			}
		}
		const message = runtimeRepairErrorMessage(writeError)
		if (restoreFailures.length > 0) {
			context.logError(
				`vMix look-slot repair failed (${message}); restoring original pieces failed for ${restoreFailures.join(', ')}`
			)
		} else {
			context.logWarning(`vMix look-slot repair failed (${message}); original pieces were restored`)
		}
		return false
	}

	if (!changed && !repairStarted && !repairTakeBlock) return false

	if (repairTakeBlock) {
		try {
			await context.updatePartInstance('next', {}, { invalidReason: originalInvalidReason })
		} catch (invalidError) {
			context.logError(
				`Unable to clear the repaired next part's Take block: ${runtimeRepairErrorMessage(invalidError)}`
			)
			return false
		}
	}

	if (changed) {
		context.logWarning(
			repairLookSlot
				? `Retargeted ${hasWipe ? 'wiped' : 'hard-cut'} part "${nextPartInstance.part.title}" from look ${outgoingSlot} to ${destinationSlot}: generated input matched the live program input`
				: `Retargeted outgoing look cleanup for raw-camera hard-cut part "${nextPartInstance.part.title}" onto live look ${currentSlot}`
		)
	}
	return true
}

/**
 * Paused **foreground** preview of the next part's clip / ILU / `db_loop` on the
 * off-air look channel — the runtime half. Sofie lookahead can only arm nextUp
 * (`LOADBG` — invisible on the input); this arms the dormant placeholder piece
 * in the CURRENT part with `playing: false` clones of the NEXT part's real look
 * MEDIA, enabled once this part's incoming take has carried the previous
 * channel off air plus {@link IDLE_LOOK_PREVIEW_REARM_DELAY_MS}, so a slightly
 * late physical cut cannot expose the re-arm. At the take, the incoming part's own `playing: false`
 * object is media-identical → no producer swap → the hot-PLAY keyframe is a
 * bare `RESUME`.
 *
 * Runs from `onSetAsNext`, so it follows the **actual** next — including a part
 * in another segment (segment-scoped generation could never see it) and
 * operator re-nexts / jumps — and clears the placeholder when the preview
 * cannot or must not show: no next, no look media, or the next part's media
 * targets the channel currently live on PGM (same-slot take the generation
 * ping-pong could not foresee).
 */
export async function armIdleLookPreviewForNext(
	context: Pick<IOnSetAsNextContext, 'getPartInstance' | 'getPieceInstances' | 'updatePieceInstance'>,
	config: StudioConfig
): Promise<void> {
	const [currentPartInstance, nextPartInstance] = await Promise.all([
		context.getPartInstance('current'),
		context.getPartInstance('next'),
	])
	if (!currentPartInstance) return

	const currentPieces = await context.getPieceInstances('current')
	const previewInstance = currentPieces.find(
		(instance) => instance.piece.sourceLayerId === (SourceLayer.LookIdlePreview as string)
	)
	if (!previewInstance) return

	// Restore clears mutated by a previous arm before anything else — a
	// cancelled or re-nexted run must rebuild from the unmodified objects.
	type PieceTimelineObjects = NonNullable<typeof previewInstance.piece.content>['timelineObjects']
	type PreviewContent = typeof previewInstance.piece.content & {
		[IDLE_PREVIEW_CLEARS_STASH]?: Record<string, PieceTimelineObjects>
	}
	const stash = (previewInstance.piece.content as PreviewContent | undefined)?.[IDLE_PREVIEW_CLEARS_STASH]
	const restoredObjects = new Map<string, PieceTimelineObjects>()
	if (stash) {
		for (const instance of currentPieces) {
			if (instance._id === previewInstance._id) continue
			const original = stash[instance._id]
			if (!original) continue
			restoredObjects.set(instance._id, original)
			await context.updatePieceInstance(instance._id, {
				content: { ...instance.piece.content, timelineObjects: original },
			})
		}
	}

	const vmixProgram = usesVmixProgram(config)
	const offAirMs = vmixProgram
		? vmixOutgoingOffAirMs(
				config,
				(currentPartInstance.part.inTransition?.blockTakeDuration ?? 0) > 0,
				LOOK_HARD_CUT_KEEPALIVE_MS
			)
		: Math.max(0, Math.floor(currentPartInstance.part.inTransition?.previousPartKeepaliveDuration ?? 0))
	const previewStartMs = offAirMs + IDLE_LOOK_PREVIEW_REARM_DELAY_MS
	const previewPriority = vmixProgram ? 1 : 3

	const previewObjects: TimelineBlueprintExt[] = []
	const seenLayers = new Set<string>()
	let previewSlot: LookSlot | undefined
	let clonedInput = false
	let vmixTargetLayer: VMixLayers | undefined

	if (nextPartInstance && !nextPartInstance.invalidReason) {
		const nextPieces = await context.getPieceInstances('next')
		const nextObjects = nextPieces.flatMap((instance) => instance.piece.content?.timelineObjects ?? [])

		// Only real look MEDIA counts — outgoing EMPTY clears placed on the other
		// slot's layers must not steer the preview to the wrong channel.
		const isLookMedia = (obj: (typeof nextObjects)[number]): boolean => {
			const content = obj.content as TSR.TimelineContentCCGMedia | undefined
			return (
				content?.deviceType === TSR.DeviceType.CASPARCG &&
				content.type === TSR.TimelineContentTypeCasparCg.MEDIA &&
				!!content.file &&
				content.file !== 'EMPTY'
			)
		}

		// The next part's look media layers already carry the slot it claimed at
		// generation (A/B remapped layer ids) — take the slot they target.
		const nextSlot: LookSlot | undefined = nextObjects.some(
			(obj) => isLookMedia(obj) && idleLookMediaLayers('A', vmixProgram).includes(obj.layer as CasparCGLayers)
		)
			? 'A'
			: nextObjects.some(
						(obj) =>
							isLookMedia(obj) &&
							idleLookMediaLayers('B', vmixProgram).includes(obj.layer as CasparCGLayers)
				  )
				? 'B'
				: undefined

		// A previously-armed placeholder must not count as live media for the guard.
		const liveSlots = liveLookSlotsForPieces(
			currentPieces.filter((instance) => instance._id !== previewInstance._id).map((instance) => instance.piece),
			vmixProgram,
			vmixProgram ? { a: config.vmixProgram?.lookAInput, b: config.vmixProgram?.lookBInput } : undefined
		)

		if (nextSlot && !liveSlots.has(nextSlot)) {
			previewSlot = nextSlot
			const targetLayers = idleLookMediaLayers(nextSlot, vmixProgram).map(String)
			for (const obj of nextObjects) {
				if (!isLookMedia(obj) || !targetLayers.includes(String(obj.layer)) || seenLayers.has(String(obj.layer)))
					continue
				const content = obj.content as TSR.TimelineContentCCGMedia
				seenLayers.add(String(obj.layer))
				previewObjects.push(
					literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
						id: '',
						enable: { start: previewStartMs },
						layer: obj.layer,
						priority: previewPriority,
						content: {
							...content,
							playing: false,
							mixer: { ...(content.mixer ?? {}), volume: 0 },
						},
					})
				)
			}

			// vMix phase-lock: when the next part owns the DoubleBox frame on its
			// claimed slot, reveal db_loop there during the preview window — the
			// off-air channel is already dressed through prep instead of popping
			// the frame on at the Take's wipe. Opacity 1 distinguishes the claimed
			// frame object from a non-frame part's opacity-0 _db_loop_hold.
			if (vmixProgram) {
				const frameLayer = String(getLookLayers(nextSlot).doubleBoxLoop)
				const ownsFrame = nextObjects.some((obj) => {
					if (String(obj.layer) !== frameLayer || seenLayers.has(frameLayer)) return false
					const content = obj.content as TSR.TimelineContentCCGMedia | undefined
					return (
						isCasparMedia(content ?? {}) &&
						content?.file === toCasparPlayPath(DOUBLEBOX_LOOP_FILE) &&
						content?.mixer?.opacity === 1
					)
				})
				if (ownsFrame) {
					seenLayers.add(frameLayer)
					previewObjects.push(
						literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
							id: '',
							enable: { start: previewStartMs },
							layer: getLookLayers(nextSlot).doubleBoxLoop,
							priority: previewPriority,
							content: {
								deviceType: TSR.DeviceType.CASPARCG,
								type: TSR.TimelineContentTypeCasparCg.MEDIA,
								file: toCasparPlayPath(DOUBLEBOX_LOOP_FILE),
								loop: true,
								mixer: { opacity: 1 },
							},
						})
					)
				}
			}

			// Pocasie cold-loads its CEF for ~5 s — arm it on the idle channel with
			// empty data so the cascade warms hidden. The Take's own object then
			// diffs into a CG UPDATE that replays the unroll on air (no re-ADD).
			const l3dLayer = String(getLookLayers(nextSlot).lowerThird)
			for (const obj of nextObjects) {
				if (String(obj.layer) !== l3dLayer || seenLayers.has(l3dLayer)) continue
				const content = obj.content as TSR.TimelineContentCCGTemplate | undefined
				if (!isCasparTemplate(content ?? {}) || content?.name !== 'gfx/pocasie') continue
				seenLayers.add(l3dLayer)
				previewObjects.push(
					literal<TimelineBlueprintExt<TSR.TimelineContentCCGTemplate>>({
						id: '',
						enable: { start: previewStartMs },
						layer: obj.layer,
						priority: previewPriority,
						content: { ...content, data: {} },
					})
				)
			}

			// vMix: also clone the next part's look-INPUT object onto the target input
			// at the same start so the camera is pre-positioned off-air with the media.
			if (vmixProgram) {
				vmixTargetLayer = nextSlot === 'A' ? VMixLayers.VMixLookInputA : VMixLayers.VMixLookInputB
				const sourceInput = nextObjects.find((obj) => {
					if (String(obj.layer) !== (vmixTargetLayer as string)) return false
					const content = obj.content as TSR.TimelineContentVMixInput | undefined
					return (
						content?.deviceType === TSR.DeviceType.VMIX &&
						content.type === TSR.TimelineContentTypeVMix.INPUT
					)
				})
				if (sourceInput) {
					clonedInput = true
					previewObjects.push(
						literal<TimelineBlueprintExt<TSR.TimelineContentVMixInput>>({
							id: '',
							enable: { start: previewStartMs },
							layer: vmixTargetLayer,
							priority: sourceInput.priority ?? previewPriority,
							content: { ...(sourceInput.content as TSR.TimelineContentVMixInput) },
						})
					)
				}
			}
		}
	}

	// Delay the whole off-air-channel re-arm, not just the preview clone: media
	// layers the preview covers are replaced at previewStartMs, while uncovered
	// clears (CAM / L3D / stale layers) move to the same safe point.
	if (previewObjects.length > 0 && previewSlot) {
		if (vmixProgram) {
			// The delayed EMPTYs also used to stop the outgoing clip/ILU audio at
			// offAirMs — hold the off-air look INPUT muted for the delay window so
			// the still-playing media cannot leak audio onto the program bus.
			const audioLayer = previewSlot === 'A' ? VMixLayers.VMixLookInputAAudio : VMixLayers.VMixLookInputBAudio
			previewObjects.push(
				literal<TimelineBlueprintExt<TSR.TimelineContentVMixAudio>>({
					id: '',
					enable: { start: offAirMs, duration: IDLE_LOOK_PREVIEW_REARM_DELAY_MS },
					layer: audioLayer,
					priority: previewPriority,
					content: {
						deviceType: TSR.DeviceType.VMIX,
						type: TSR.TimelineContentTypeVMix.AUDIO,
						muted: true,
					},
				}),
				literal<TimelineBlueprintExt<TSR.TimelineContentVMixAudio>>({
					id: '',
					enable: { start: previewStartMs },
					layer: audioLayer,
					priority: previewPriority,
					content: {
						deviceType: TSR.DeviceType.VMIX,
						type: TSR.TimelineContentTypeVMix.AUDIO,
						muted: false,
						audioBuses: 'M,A',
					},
				})
			)
		}
		const offAirLayers = new Set(Object.values<CasparCGLayers>(getLookLayers(previewSlot)).map(String))
		const newStash: Record<string, PieceTimelineObjects> = {}
		const mutations: Array<{
			instance: (typeof currentPieces)[number]
			filtered: PieceTimelineObjects
		}> = []
		for (const instance of currentPieces) {
			if (instance._id === previewInstance._id) continue
			const objects = restoredObjects.get(instance._id) ?? instance.piece.content?.timelineObjects
			if (!objects?.length) continue
			let changed = false
			const filtered = objects.flatMap((obj) => {
				if (Array.isArray(obj.enable) || obj.enable?.start !== offAirMs) return [obj]
				const media = obj.content as TSR.TimelineContentCCGMedia | undefined
				if (isCasparMedia(media ?? {}) && media?.file === 'EMPTY' && offAirLayers.has(String(obj.layer))) {
					changed = true
					return seenLayers.has(String(obj.layer))
						? []
						: [{ ...obj, enable: { ...obj.enable, start: previewStartMs } }]
				}
				const input = obj.content as TSR.TimelineContentVMixInput | undefined
				if (
					String(obj.layer) === (vmixTargetLayer as string) &&
					input?.type === TSR.TimelineContentTypeVMix.INPUT &&
					Object.keys(input.layers ?? {}).length === 0
				) {
					changed = true
					return clonedInput ? [] : [{ ...obj, enable: { ...obj.enable, start: previewStartMs } }]
				}
				return [obj]
			})
			if (changed) {
				newStash[instance._id] = objects
				mutations.push({ instance, filtered })
			}
		}
		// Write the stash with the preview before mutating other pieces — if a
		// later update fails, the next run still has the originals to restore.
		await context.updatePieceInstance(previewInstance._id, {
			content: {
				...previewInstance.piece.content,
				timelineObjects: previewObjects,
				[IDLE_PREVIEW_CLEARS_STASH]: newStash,
			} as PreviewContent,
		})
		for (const { instance, filtered } of mutations) {
			await context.updatePieceInstance(instance._id, {
				content: { ...instance.piece.content, timelineObjects: filtered },
			})
		}
		return
	}

	const existingObjects = previewInstance.piece.content?.timelineObjects ?? []
	if (existingObjects.length === 0 && previewObjects.length === 0 && stash === undefined) return
	await context.updatePieceInstance(previewInstance._id, {
		content: {
			...previewInstance.piece.content,
			timelineObjects: previewObjects,
			[IDLE_PREVIEW_CLEARS_STASH]: undefined,
		} as PreviewContent,
	})
}

/**
 * Arm the on-air part's dormant `_headline_hold` piece when the actual next
 * part is the intro — write a keep-playing clone of the live headline ILU
 * into it so the clip plays out to its own last frame instead of sliding out.
 * Runs from `onSetAsNext`, so it follows the real rundown order across segment
 * boundaries and re-nexts: re-nexting to a non-intro part restores the empty
 * objects, letting the clip slide normally.
 */
export async function armLastHeadlineHoldForNext(
	context: Pick<IOnSetAsNextContext, 'getPartInstance' | 'getPieceInstances' | 'updatePieceInstance'>
): Promise<void> {
	const [currentPartInstance, nextPartInstance] = await Promise.all([
		context.getPartInstance('current'),
		context.getPartInstance('next'),
	])
	if (!currentPartInstance) return

	const currentPieces = await context.getPieceInstances('current')
	const holdInstance = currentPieces.find(
		(instance) =>
			typeof instance.piece.externalId === 'string' &&
			instance.piece.externalId.endsWith(LAST_HEADLINE_HOLD_PIECE_SUFFIX)
	)
	if (!holdInstance) return

	// A Take-blocked next (incomplete look-slot repair, or any editorial invalid)
	// cannot air — disarm rather than hold a headline for a part that cannot play.
	const nextIsIntro =
		!nextPartInstance?.invalidReason &&
		(nextPartInstance?.part.privateData as { partType?: string } | undefined)?.partType === PartType.Intro

	// The live headline ILU on LED 115 (scheduled media — the armed hold's own
	// clone matches it too, but file/mixer are identical by construction).
	const iluEntry = currentPieces
		.flatMap((instance) => (instance.piece.content?.timelineObjects ?? []).map((obj) => ({ instance, obj })))
		.find(({ obj }) => {
			if (String(obj.layer) !== (CasparCGLayers.CasparCGIluPlayer as string)) return false
			if ((obj.priority ?? 0) >= 10) return false
			const content = obj.content as { type?: string; file?: string } | undefined
			return (
				content !== undefined &&
				isCasparMedia(content) &&
				typeof content.file === 'string' &&
				content.file !== 'EMPTY'
			)
		})
	const iluContent = iluEntry?.obj.content as { file?: string; mixer?: object; length?: number } | undefined

	// The held frame must release during the intro, not ride it whole —
	// a postroll sized to the intro's expectedDuration outlived the intro on
	// air (early takes) and flashed the headline into the MOD cam shot.
	const holdIntoIntroMs = LAST_HEADLINE_HOLD_INTO_INTRO_MS
	const targetObjects =
		nextIsIntro && iluContent?.file
			? [createLastHeadlineHoldMediaObject(iluContent.file, iluContent.mixer, iluContent.length)]
			: []
	const existingObjects = holdInstance.piece.content?.timelineObjects ?? []
	if (
		existingObjects.length === 0 &&
		targetObjects.length === 0 &&
		holdInstance.piece.postrollDuration === holdIntoIntroMs
	)
		return
	await context.updatePieceInstance(holdInstance._id, {
		postrollDuration: holdIntoIntroMs,
		content: { ...holdInstance.piece.content, timelineObjects: targetObjects },
	})
}

/**
 * EMPTY the look L3D layer at Take (or `clearStartMs`) so a keepalive'd previous
 * template cannot stack under the wipe / hard-cut gap. Duration covers until the
 * delayed CG ADD; omit duration when there is no incoming L3D (wiped Take into a
 * graphic-free part).
 */
function buildL3dLayerClearObjects(
	lookSlot: LookSlot,
	clearDurationMs?: number,
	clearStartMs: number = 0
): TimelineBlueprintExt<TSR.TimelineContentCCGMedia>[] {
	return [emptyLookMediaObject(getLookLayers(lookSlot).lowerThird, clearDurationMs, clearStartMs)]
}

/**
 * Full logical CLEAR of the Full look (ch4): EMPTY leftover SYN/CAM/`db_loop` so
 * `wipe_pocasie` cannot keep the last sport VID playing under weather HTML.
 * Weather keeps ILU (`bg_pocasie`) + L3D; those layers are not EMPTYed for the part.
 * When `clipClearMs` is set, clip EMPTY is finite so {@link createFullBgLoopPiece} can
 * restore `loops/bg_loop` under the weather stack after the cover cut.
 * Skip camera EMPTY when the incoming part owns look CAM (ZAVER / cam Takes).
 * Skip clip EMPTY for story DB→Full wipes (`clearClip: false`) so idle LOADBG survives.
 */
function buildLookChannelClearObjects(
	lookSlot: LookSlot,
	clipClearMs?: number,
	options?: {
		clearCamera?: boolean
		clearDoubleBoxLoop?: boolean
		clearClip?: boolean
		/** Take-relative EMPTY start (default 0). Used to hold opposite-slot clears under wipe cover. */
		clearStartMs?: number
	}
): TimelineBlueprintExt<TSR.TimelineContentCCGMedia>[] {
	const layers = getLookLayers(lookSlot)
	const clearCamera = options?.clearCamera !== false
	const clearDoubleBoxLoop = options?.clearDoubleBoxLoop !== false
	const clearClip = options?.clearClip !== false
	const clearStartMs = options?.clearStartMs ?? 0
	return [
		...(clearClip ? [emptyLookMediaObject(layers.clip, clipClearMs, clearStartMs)] : []),
		...(clearCamera ? [emptyLookMediaObject(layers.camera, undefined, clearStartMs)] : []),
		...(clearDoubleBoxLoop ? [emptyLookMediaObject(layers.doubleBoxLoop, undefined, clearStartMs)] : []),
	]
}

/** EMPTY look ILU so previous `bg_pocasie` cannot ride keepalive/postroll into ZAVER. */
function buildLookIluClearObjects(
	lookSlot: LookSlot,
	clearDurationMs?: number,
	clearStartMs: number = 0
): TimelineBlueprintExt<TSR.TimelineContentCCGMedia>[] {
	return [emptyLookMediaObject(getLookLayers(lookSlot).ilu, clearDurationMs, clearStartMs)]
}

/**
 * Single hidden piece for all look EMPTYs on this Take. Source layer has no
 * exclusiveGroup and is distinct from PgmLowerThird so SYN VO + incoming L3D survive.
 */
function appendPgmLayerClearPiece(
	pieces: IBlueprintPiece[],
	partExternalId: string,
	timelineObjects: TimelineBlueprintExt<TSR.TimelineContentCCGMedia>[]
): void {
	const clearsL3d = timelineObjects.some((obj) => L3D_TEMPLATE_LAYERS.has(String(obj.layer)))
	pieces.push(
		literal<IBlueprintPiece>({
			enable: { start: 0 },
			externalId: `${partExternalId}_l3d_clear`,
			name: clearsL3d ? 'L3D CLEAR (auto-hide previous)' : 'Look CLEAR (ch4 layers)',
			lifespan: PieceLifespan.WithinPart,
			sourceLayerId: SourceLayer.PgmLayerClear,
			outputLayerId: getOutputLayerForSourceLayer(SourceLayer.PgmLayerClear),
			content: { timelineObjects },
		})
	)
}

/**
 * Outgoing look VIDEO stays up through the wipe cover / keepalive window.
 * Sofie pieces only continue `postrollDuration` past Take into the next part's
 * `previousPartKeepaliveDuration` (editorial RE `cutPoint`). Always reserve at
 * least a full default sting ({@link LOOK_MEDIA_POSTROLL_MS}) so a later wipe's
 * cutPoint > 380 ms can actually hold picture; wiped Takes also cover this
 * part's own sting length when longer.
 *
 * After segment generation, {@link raiseLookMediaPostrollForNextKeepalive} also
 * raises each part to the *following* on-air wipe's cutPoint when that exceeds
 * the default floor (e.g. hard-cut → wipe with cutPoint 3000 ms).
 */
export function applyLookMediaPostroll(pieces: IBlueprintPiece[], postrollMs: number = LOOK_MEDIA_POSTROLL_MS): void {
	const minPostroll = Math.max(0, Math.floor(postrollMs))
	for (const piece of pieces) {
		// Idle-preview clones are WithinPart paused duplicates of the *incoming*
		// part's media — holding them past the take would shadow the incoming
		// part's own objects on the same layers.
		if (piece.sourceLayerId === (SourceLayer.LookIdlePreview as string)) continue
		// LED tema-zoom rides the transition too — an outgoing zoomed `bg_loop`
		// must survive until the cut, not snap to fullscreen at the wipe start.
		if (piece.sourceLayerId === (SourceLayer.LedBgLoopZoom as string)) {
			piece.postrollDuration = Math.max(piece.postrollDuration ?? 0, minPostroll)
			continue
		}
		const objects = piece.content.timelineObjects ?? []
		const keepPicture = objects.some((obj) => {
			const layer = String(obj.layer)
			const content = obj.content as { type?: string; file?: string }
			if (isPgmRouteLayer(layer) && isCasparMedia(content)) return true
			if (!isLookComposeLayer(layer) || L3D_TEMPLATE_LAYERS.has(layer)) return false
			if (!isCasparMedia(content)) return false
			if (content.file === 'EMPTY') return false
			return true
		})
		if (!keepPicture) continue
		piece.postrollDuration = Math.max(piece.postrollDuration ?? 0, minPostroll)
	}
}

/**
 * After a segment's parts are generated, raise each part's look-MEDIA postroll to
 * cover the next on-air part's `previousPartKeepaliveDuration` (RE wipe cutPoint).
 * Needed when that cut exceeds {@link LOOK_MEDIA_POSTROLL_MS} (default sting floor) —
 * Sofie cannot hold the previous picture past piece postroll even if keepalive is longer.
 * Cross-slot Takes also reserve the delayed idle-preview re-arm window; same-slot
 * keeps the shorter postroll so old media cannot shadow the incoming look.
 */
export function raiseLookMediaPostrollForNextKeepalive(
	parts: Array<{ part: IBlueprintPart; pieces: IBlueprintPiece[] }>,
	config: StudioConfig
): void {
	const vmixProgram = usesVmixProgram(config)
	const vmixLookInputs = vmixProgram
		? { a: config.vmixProgram?.lookAInput, b: config.vmixProgram?.lookBInput }
		: undefined
	const liveSlot = (pieces: IBlueprintPiece[]): LookSlot | undefined => {
		const slots = liveLookSlotsForPieces(pieces, vmixProgram, vmixLookInputs)
		return slots.size === 1 ? [...slots][0] : undefined
	}

	for (let i = 0; i < parts.length; i++) {
		let nextKeepalive = 0
		let nextSlot: LookSlot | undefined
		let nextPart: IBlueprintPart | undefined
		for (let j = i + 1; j < parts.length; j++) {
			const next = parts[j].part
			if (next.invalid || next.floated) continue
			const keepalive = next.inTransition?.previousPartKeepaliveDuration
			if (typeof keepalive === 'number' && Number.isFinite(keepalive) && keepalive > 0) {
				nextKeepalive = Math.floor(keepalive)
			}
			nextSlot = liveSlot(parts[j].pieces)
			nextPart = next
			break
		}
		if (nextKeepalive > 0) {
			const currentSlot = liveSlot(parts[i].pieces)
			const crossSlot = currentSlot && nextSlot && currentSlot !== nextSlot
			// Cross-slot re-arm lands at offAirMs + delay — same derivation as
			// armIdleLookPreviewForNext on the incoming part.
			const offAirMs = vmixProgram
				? vmixOutgoingOffAirMs(
						config,
						(nextPart?.inTransition?.blockTakeDuration ?? 0) > 0,
						LOOK_HARD_CUT_KEEPALIVE_MS
					)
				: Math.max(0, Math.floor(nextPart?.inTransition?.previousPartKeepaliveDuration ?? 0))
			const minPostroll = crossSlot
				? Math.max(nextKeepalive, offAirMs + IDLE_LOOK_PREVIEW_REARM_DELAY_MS)
				: nextKeepalive
			applyLookMediaPostroll(parts[i].pieces, minPostroll)
		}
	}
}

/**
 * Sofie generates segments independently — {@link raiseLookMediaPostrollForNextKeepalive}
 * cannot see a wipe on the *next* segment. SPRÁVY segment boundaries almost always
 * open with a wipe; without a full-sting postroll on the last on-air part, Sofie
 * drops previous look MEDIA after {@link LOOK_HARD_CUT_POSTROLL_MS} (~400 ms) while
 * the next wipe's air cut is still ~760 ms out — black / early cut under the sting
 * (seen on SYN ADEL → ILU GUBIK and other cross-segment wipes).
 */
export function raiseLookMediaPostrollForCrossSegmentWipe(
	parts: Array<{ part: IBlueprintPart; pieces: IBlueprintPiece[] }>
): void {
	for (let i = parts.length - 1; i >= 0; i--) {
		const part = parts[i].part
		if (part.invalid || part.floated) continue
		applyLookMediaPostroll(parts[i].pieces, LOOK_MEDIA_POSTROLL_MS)
		break
	}
}

/**
 * LED `bg_loop` tema-zoom pieces ({@link SourceLayer.LedBgLoopZoom}) switch at
 * `wipeCutPointMs` — the move must land with the picture cut, not at Take while
 * the sting is still open. Zoom pieces are attached after finalize, so callers
 * pass the route-flip time read back off the generated route object.
 */
export function delayLedBgLoopZoomToWipeCut(pieces: IBlueprintPiece[], wipeCutPointMs: number): void {
	if (wipeCutPointMs <= 0) return
	for (const piece of pieces) {
		if (piece.sourceLayerId !== (SourceLayer.LedBgLoopZoom as string)) continue
		for (const obj of piece.content.timelineObjects ?? []) {
			const content = obj.content as { type?: string; file?: string }
			if (!isCasparMedia(content) || content.file === 'EMPTY') continue
			shiftEnableStartIfAtTake(obj, wipeCutPointMs)
		}
	}
}

/**
 * Delay LED `ilu-zaver` MEDIA to the wipe air cut so the LED switch lands under
 * the PGM sting with WX hide / route flip — not at Take before wipe frame 0.
 * Only shifts active závěr pieces — never other CasparCGIluPlayer MEDIA (headlines).
 */
function delayLedIluZaverToWipeCut(pieces: IBlueprintPiece[], wipeCutPointMs: number): void {
	if (wipeCutPointMs <= 0) return
	for (const piece of pieces) {
		if (!isActiveIluZaverPiece(piece)) continue
		for (const obj of piece.content.timelineObjects ?? []) {
			// LED layer only — the look ILU copy carries the idle-preload PLAY
			// keyframe from applyL3dTakeOffsets (hot PLAY at the route cut); a
			// shifted enable.start would cold-PLAY it instead.
			if (String(obj.layer) !== (CasparCGLayers.CasparCGIluPlayer as string)) continue
			const content = obj.content as { type?: string; file?: string }
			if (!isCasparMedia(content) || content.file === 'EMPTY') continue
			shiftEnableStartIfAtTake(obj, wipeCutPointMs)
		}
	}
}
