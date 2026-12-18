import { IBlueprintPiece, ICommonContext, PieceLifespan, TSR } from '@sofie-automation/blueprints-integration'

import { SiyfosSourceConfig } from '../../../$schemas/generated/main-studio-config.js'
import { SomeObject } from '../../../common/definitions/objects.js'
import { literal } from '../../../common/util.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { AudioSourceType, StudioConfig, VisionMixerDevice } from '../../studio/helpers/config.js'
import { CasparCGLayers, VMixLayers } from '../../studio/layers.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { createDualChannelAudioBedTimelineObjects } from './audioBedTimeline.js'
import { createMediaFileExpectedPackage, toCasparPlayPath } from './mediaPackages.js'
import { RundownMetadata } from './metadata.js'
import { usesVmixProgram } from './visionMixer.js'

/** A-block background music (loops through rundown). */
export const BG_MUSIC_A_FILE = 'loops/bg_music_a'

/** C-block background music (declared by a `bg-music` piece). */
export const BG_MUSIC_C_FILE = 'loops/bg_music_c'

/** D-block background music (declared by a `bg-music` piece). */
export const BG_MUSIC_D_FILE = 'loops/bg_music_d'

/** RE piece type declaring the active bed from its part onward (`fileName` picks the bed file). */
export const BG_MUSIC_PIECE_OBJECT_TYPE = 'bg-music'

/** Koliska: louder sting at the start of each bed, then duck to underscore over 2s. */
export const KOLISKA_BED_VOLUME = 0.45

/** vMix studios play the kolíska beds on vMix inputs (`vmixProgram.bedAInput` / `bedCInput`) — Caspar stays silent. */
export function casparOwnsMusicBeds(config: StudioConfig): boolean {
	return config.visionMixer.type !== VisionMixerDevice.VMix
}

/** Kolíska hit-then-duck mixer keyframes for the Caspar audio beds (Caspar-PGM path only). */
export type VmixBed = 'A' | 'C' | 'D'

/** Map a `bg-music` piece file (`loops/bg_music_a.wav` / `bg_music_c`) to its vMix bed input. */
export function bgMusicBedForFileName(fileName: string | undefined): VmixBed | undefined {
	const base = toCasparPlayPath((fileName ?? '').trim()).toLowerCase()
	const letter = base.match(/bg_music_([a-z])\b/)?.[1]
	return letter === 'a' ? 'A' : letter === 'c' ? 'C' : letter === 'd' ? 'D' : undefined
}

/**
 * The bed a part's `bg-music` piece declares — last one wins when a part
 * carries several. `bed` is undefined for files that match no vMix bed input
 * (Caspar still plays the file; vMix can't, so no switch is emitted there).
 */
export function bgMusicDeclarationForObjects(
	objects: readonly SomeObject[]
): { fileName: string; bed?: VmixBed } | undefined {
	for (let i = objects.length - 1; i >= 0; i--) {
		const obj = objects[i]
		if (obj.objectType?.trim().toLowerCase() !== BG_MUSIC_PIECE_OBJECT_TYPE) continue
		const attrs = obj.attributes as { fileName?: unknown } | undefined
		const fileName =
			(typeof attrs?.fileName === 'string' && attrs.fileName.trim()) ||
			(typeof obj.clipName === 'string' && obj.clipName.trim()) ||
			''
		if (!fileName) continue
		return { fileName, bed: bgMusicBedForFileName(fileName) }
	}
	return undefined
}

/**
 * The bed a segment's parts declare — last declaring part in order wins.
 * Scans raw ingest payloads (RE `pieceType`/`objectType`), so it works at
 * getRundown time before convertIngestData runs.
 */
export function declaredVmixBedForIngestSegment(segment: {
	parts?: ReadonlyArray<{ float?: boolean; payload?: unknown }>
}): VmixBed | undefined {
	let bed: VmixBed | undefined
	for (const part of segment.parts ?? []) {
		const payload = part.payload as
			{ float?: boolean; skip?: boolean; pieces?: ReadonlyArray<Record<string, unknown>> } | undefined
		if (payload?.float || payload?.skip) continue
		// Last usable declaration in the part wins — same rule as
		// bgMusicDeclarationForObjects on converted objects (an unmapped last
		// file shadows the part's earlier pieces).
		for (let i = (payload?.pieces?.length ?? 0) - 1; i >= 0; i--) {
			const piece = payload?.pieces?.[i]
			const rawType = piece?.objectType ?? piece?.pieceType
			const type = typeof rawType === 'string' ? rawType.trim().toLowerCase() : ''
			if (type !== BG_MUSIC_PIECE_OBJECT_TYPE) continue
			const attrs = piece?.attributes as { fileName?: unknown } | undefined
			const fileName =
				(typeof attrs?.fileName === 'string' && attrs.fileName.trim()) ||
				(typeof piece?.clipName === 'string' && piece.clipName.trim()) ||
				''
			if (!fileName) continue
			bed = bgMusicBedForFileName(fileName) ?? bed
			break
		}
	}
	return bed
}

const VMIX_BED_LAYERS: Record<VmixBed, { input: VMixLayers; audio: VMixLayers }> = {
	A: { input: VMixLayers.VMixBedA, audio: VMixLayers.VMixBedAAudio },
	C: { input: VMixLayers.VMixBedC, audio: VMixLayers.VMixBedCAudio },
	D: { input: VMixLayers.VMixBedD, audio: VMixLayers.VMixBedDAudio },
}

/** vMix AUDIO volume for the kolíska beds — studio `vmixProgram.bedVolume` (0–100, default 70). */
export function getVmixBedVolume(config: StudioConfig): number {
	const raw = config.vmixProgram?.bedVolume
	if (typeof raw === 'number' && Number.isFinite(raw)) {
		return Math.min(100, Math.max(0, Math.round(raw)))
	}
	return 70
}

/** INPUT `playing:true` object for a vMix kolíska bed input. `restart` is a per-part truthy key — RESTART_INPUT fires on value change, restarting the track at its opening. */
function vmixBedPlayObject(
	bed: VmixBed,
	enable: TimelineBlueprintExt['enable'],
	priority: number
): TimelineBlueprintExt<TSR.TimelineContentVMixInput> {
	return literal<TimelineBlueprintExt<TSR.TimelineContentVMixInput>>({
		id: '',
		enable,
		layer: VMIX_BED_LAYERS[bed].input,
		priority,
		content: {
			deviceType: TSR.DeviceType.VMIX,
			type: TSR.TimelineContentTypeVMix.INPUT,
			playing: true,
			loop: true,
		},
	})
}

/** INPUT object that stops a vMix kolíska bed after its fade-out has completed. */
function vmixBedStopObject(
	bed: VmixBed,
	enable: TimelineBlueprintExt['enable'],
	priority: number
): TimelineBlueprintExt<TSR.TimelineContentVMixInput> {
	return literal<TimelineBlueprintExt<TSR.TimelineContentVMixInput>>({
		id: '',
		enable,
		layer: VMIX_BED_LAYERS[bed].input,
		priority,
		content: {
			deviceType: TSR.DeviceType.VMIX,
			type: TSR.TimelineContentTypeVMix.INPUT,
			playing: false,
			loop: true,
		},
	})
}

/**
 * AUDIO object for a vMix kolíska bed input. Beds ride bus B + Master
 * (`audioBuses: 'M,B'` — A is the ILU/SYN bus in the studio preset).
 */
function vmixBedAudioObject(
	bed: VmixBed,
	enable: TimelineBlueprintExt['enable'],
	priority: number,
	content: Partial<TSR.TimelineContentVMixAudio>
): TimelineBlueprintExt<TSR.TimelineContentVMixAudio> {
	return literal<TimelineBlueprintExt<TSR.TimelineContentVMixAudio>>({
		id: '',
		enable,
		layer: VMIX_BED_LAYERS[bed].audio,
		priority,
		content: {
			deviceType: TSR.DeviceType.VMIX,
			type: TSR.TimelineContentTypeVMix.AUDIO,
			audioBuses: 'M,B',
			...content,
		},
	})
}

/**
 * Restart envelope for an audible vMix bed: jump to `bedHitVolume` (the fade-up
 * is `bedRampUpMs`, default 0 — the bed restarts at the hit level), hold
 * `bedHitHoldMs`, then fade down to `bedVolume` over `bedRampDownMs`.
 * Called on every bed (re)start — first Take, wipe unmute, A/C swap.
 */
/** vMix studios always carry the bed inputs (`vmixProgram.bedAInput` / `bedCInput`); mappings are emitted for every vMix studio. */
function hasVmixBeds(config: StudioConfig): boolean {
	return config.visionMixer.type === VisionMixerDevice.VMix
}

/**
 * Which kolíska bed is active at a segment boundary — derived only from
 * explicit `bg-music` declarations in editorial rank order, never generation
 * order or segment names. Segments are recorded by externalId with their ingest
 * rank so a lone regenerated segment still resolves against its predecessors.
 */
interface VmixBedGenerationState {
	segments: Map<string, { rank: number; order: number; name: string; declaresBed?: VmixBed }>
	currentBed?: VmixBed
	nextOrder: number
}
const vmixBedGenerationByRundownId = new Map<string, VmixBedGenerationState>()

/** Fresh slate for a full rundown regeneration, seeded with the ingest segment order (called from getRundown). */
export function beginVmixBedGeneration(
	rundownId: string,
	segments: ReadonlyArray<{ externalId: string; rank: number; name: string; declaresBed?: VmixBed }>
): void {
	const state: VmixBedGenerationState = { segments: new Map(), nextOrder: 0 }
	vmixBedGenerationByRundownId.set(rundownId, state)
	seedVmixBedSegments(state, segments)
}

function seedVmixBedSegments(
	state: VmixBedGenerationState,
	segments: ReadonlyArray<{ externalId: string; rank: number; name: string; declaresBed?: VmixBed }>,
	keepExistingDeclarations = false
): void {
	for (const seg of [...segments].sort((a, b) => a.rank - b.rank)) {
		const existing = state.segments.get(seg.externalId)
		if (existing) {
			// The persisted snapshot is authoritative for rank — a reordered
			// story must not resolve against stale warm-state. order/name are
			// generation bookkeeping, not editorial position: keep them. On
			// snapshot restore keep declarations live generation recorded — the
			// snapshot only catches up at the next getRundown, so an edited
			// segment's newer declaration would otherwise be clobbered.
			existing.rank = seg.rank
			if (!keepExistingDeclarations) existing.declaresBed = seg.declaresBed
		} else {
			state.segments.set(seg.externalId, {
				rank: seg.rank,
				order: state.nextOrder++,
				name: seg.name,
				declaresBed: seg.declaresBed,
			})
		}
	}
}

/**
 * Rehydrate segment history persisted on the rundown (privateData) — Core can
 * regenerate a single segment after a worker restart, and without predecessors
 * a later regen would lose the explicit bed history.
 */
export function restoreVmixBedHistoryForGeneration(
	rundownId: string,
	segments: RundownMetadata['vmixBedSegments']
): void {
	if (!segments?.length) {
		return
	}
	let state = vmixBedGenerationByRundownId.get(rundownId)
	if (!state) {
		state = { segments: new Map(), nextOrder: 0 }
		vmixBedGenerationByRundownId.set(rundownId, state)
	}
	seedVmixBedSegments(state, segments, true)
}

/**
 * Called from `generateParts` with the segment identity so part-level pieces
 * know the active bed. `declaredBed` is the bed the segment's own `bg-music`
 * pieces declare (last declaring part wins) — it persists for later segments
 * but does NOT decide this segment's starting bed (its parts switch at their
 * own declaration via {@link setVmixBedForPartGeneration}).
 */
export function setVmixActiveBedForGeneration(
	rundownId: string,
	segmentExternalId: string | undefined,
	segmentName: string,
	rank?: number,
	declaredBed?: VmixBed
): void {
	let state = vmixBedGenerationByRundownId.get(rundownId)
	if (!state) {
		state = { segments: new Map(), nextOrder: 0 }
		vmixBedGenerationByRundownId.set(rundownId, state)
	}
	const existing = state.segments.get(segmentExternalId ?? segmentName)
	const record = {
		// Segments without a rank sort after ranked ones; rank ties keep
		// first-seen order (test fixtures give every segment rank 0).
		rank: rank ?? existing?.rank ?? Number.MAX_SAFE_INTEGER,
		order: existing?.order ?? state.nextOrder++,
		name: segmentName,
		declaresBed: declaredBed,
	}
	state.segments.set(segmentExternalId ?? segmentName, record)

	const ordered = [...state.segments.values()].sort((a, b) => a.rank - b.rank || a.order - b.order)
	// Explicit switch model: `bg-music` pieces declare the bed at their part
	// (`bg_music_c` → C onward). No declaration means no bed is active; never
	// resurrect A from a name, position, or missing generation history.
	const earlier = ordered.slice(0, ordered.indexOf(record))
	let bed: VmixBed | undefined
	for (const seg of earlier) {
		if (seg.declaresBed) bed = seg.declaresBed
	}
	state.currentBed = bed
}

/**
 * A `bg-music` piece switches the bed at its own part — called during
 * per-part generation so the declaring part's (and later parts') wipe mutes
 * already target the new bed.
 */
export function setVmixBedForPartGeneration(rundownId: string | undefined, bed: VmixBed): void {
	if (rundownId === undefined) return
	const state = vmixBedGenerationByRundownId.get(rundownId)
	if (state) {
		state.currentBed = bed
	}
}

export function getVmixActiveBedForGeneration(rundownId: string | undefined): VmixBed | undefined {
	return rundownId !== undefined ? vmixBedGenerationByRundownId.get(rundownId)?.currentBed : undefined
}

/** Test helper — vitest shares the module between cases. */
export function resetVmixBedGenerationForTests(): void {
	vmixBedGenerationByRundownId.clear()
}

/** vMix moderator mic input — `vmixProgram.micInput` (0 = mic ducking disabled). */
export function getVmixMicInput(config: StudioConfig): number {
	const raw = config.vmixProgram?.micInput
	return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0
}

/** Delay into SYN / Intro / Outro before the mic ramps down — `vmixProgram.micRampDelayMs` (default 150). */
export function getVmixMicRampDelayMs(config: StudioConfig): number {
	const raw = config.vmixProgram?.micRampDelayMs
	return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 150
}

/** SetVolumeFade length for the mic ramp — `vmixProgram.micRampMs` (default 150). */
export function getVmixMicRampMs(config: StudioConfig): number {
	const raw = config.vmixProgram?.micRampMs
	return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 150
}

/**
 * Baseline mic-on state for vMix studios — keeps the moderator mic live at full
 * volume on Master whenever no SYN / Intro / Outro piece is ramping it down.
 * Emitted into the rundown baseline (while:1, priority 0).
 */
export function createVmixMicBaselineAudioObject(
	config: StudioConfig
): TimelineBlueprintExt<TSR.TimelineContentVMixAudio> | undefined {
	if (getVmixMicInput(config) <= 0) return undefined
	return literal<TimelineBlueprintExt<TSR.TimelineContentVMixAudio>>({
		id: '',
		enable: { while: 1 },
		layer: VMixLayers.VMixMicAudio,
		priority: 0,
		content: {
			deviceType: TSR.DeviceType.VMIX,
			type: TSR.TimelineContentTypeVMix.AUDIO,
			muted: false,
			volume: 100,
			fade: getVmixMicRampMs(config),
			audioBuses: 'M',
		},
	})
}

/**
 * Mic ramp-down for SYN / Intro / Outro — `startMs` is where the countdown begins
 * (Take-relative); the actual fade starts `micRampDelayMs` later so a finishing
 * syllable lands, then fades volume to 0 over `micRampMs`. When the piece ends the
 * baseline object restores volume 100.
 */
export function createVmixMicRampDownTimelineObjects(
	config: StudioConfig,
	startMs: number,
	priority: number
): TimelineBlueprintExt<TSR.TimelineContentVMixAudio>[] {
	if (getVmixMicInput(config) <= 0) return []
	return [
		literal<TimelineBlueprintExt<TSR.TimelineContentVMixAudio>>({
			id: '',
			enable: { start: startMs + getVmixMicRampDelayMs(config) },
			layer: VMixLayers.VMixMicAudio,
			priority,
			content: {
				deviceType: TSR.DeviceType.VMIX,
				type: TSR.TimelineContentTypeVMix.AUDIO,
				muted: false,
				volume: 0,
				fade: getVmixMicRampMs(config),
				audioBuses: 'M',
			},
		}),
	]
}

/**
 * End background music cleanly at the Outro: fade the active vMix bed to zero
 * over the first second, keep inactive beds muted at zero, then stop the inputs.
 * Legacy Caspar-owned beds hard-stop at the same one-second mark with EMPTY
 * overrides (their mixer path has no independent per-input fade once the bed
 * object is already looping).
 */
function createOutroBedEndTimelineObjects(
	config: StudioConfig,
	prerollMs: number,
	activeBed: VmixBed | undefined,
	outroOffsetMs: number
): TimelineBlueprintExt[] {
	const bedEndStartMs = prerollMs + outroOffsetMs
	if (hasVmixBeds(config)) {
		return (Object.keys(VMIX_BED_LAYERS) as VmixBed[]).flatMap((bed) => {
			const isActive = bed === activeBed
			return [
				vmixBedAudioObject(bed, { start: bedEndStartMs }, 2, {
					muted: !isActive,
					volume: 0,
					...(isActive ? { fade: 1000 } : {}),
				}),
				vmixBedStopObject(bed, { start: bedEndStartMs + 1000 }, 2),
			]
		})
	}
	return [CasparCGLayers.CasparCGAudioBed, CasparCGLayers.CasparCGAudioBedPgm].map((layer) =>
		literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
			id: '',
			enable: { start: bedEndStartMs + 1000 },
			layer,
			priority: 2,
			content: {
				deviceType: TSR.DeviceType.CASPARCG,
				type: TSR.TimelineContentTypeCasparCg.MEDIA,
				file: 'EMPTY',
			},
		})
	)
}

/**
 * Mic ramp-down carrier for Intro/Outro overlays. Historically this piece also
 * muted the kolíska beds. Intro now carries only the moderator-mic ramp;
 * Outro additionally fades the active bed and stops all beds one second after the overlay starts.
 */
export function createBackgroundMusicMutePiece(
	config: StudioConfig,
	partExternalId: string,
	label: 'Intro' | 'Outro',
	durationMs?: number,
	activeBed?: VmixBed,
	outroOffsetMs: number = 0
): IBlueprintPiece {
	const persistAfterPart = label === 'Outro'
	const prerollMs = config.casparcgLatency
	// Gate on the same predicate as the baseline mic volume-100 object
	// (`usesVmixProgram` → getVMixProgramBaseline): on a vMix studio without the
	// program path the baseline never restores the mic, so ramping here would
	// leave the presenter's mic at 0 after the part ends.
	// The ramp must follow the cue, not the take: with a delayed outro the mic
	// stays up for speech before the jingle and fades as it starts — same offset
	// the bed end already uses.
	const micRampObjects = usesVmixProgram(config)
		? createVmixMicRampDownTimelineObjects(config, prerollMs + outroOffsetMs, 2)
		: []
	const bedEndObjects =
		label === 'Outro' ? createOutroBedEndTimelineObjects(config, prerollMs, activeBed, outroOffsetMs) : []
	return literal<IBlueprintPiece>({
		enable: {
			start: 0,
			...(durationMs !== undefined && !persistAfterPart ? { duration: durationMs } : {}),
		},
		externalId: `${partExternalId}_bg_music_mute`,
		name: `BG music mute (${label})`,
		lifespan: persistAfterPart ? PieceLifespan.OutOnRundownEnd : PieceLifespan.WithinPart,
		sourceLayerId: SourceLayer.BgMusicFx,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.BgMusicFx),
		content: {
			fileName: BG_MUSIC_A_FILE,
			ignoreAudioFormat: true,
			timelineObjects: [...micRampObjects, ...bedEndObjects],
		},
		expectedPackages: [],
		prerollDuration: prerollMs,
	})
}

/** Time before the intro ends when the baseline mic-on object takes over again. */
export const INTRO_MIC_RESTORE_BEFORE_END_MS = 1000

/** Intro mic-ramp piece (see {@link createBackgroundMusicMutePiece}). */
export function createIntroBackgroundMusicMutePiece(
	config: StudioConfig,
	partExternalId: string,
	durationMs?: number
): IBlueprintPiece {
	const muteDurationMs =
		durationMs === undefined ? undefined : Math.max(0, durationMs - INTRO_MIC_RESTORE_BEFORE_END_MS)
	return createBackgroundMusicMutePiece(config, partExternalId, 'Intro', muteDurationMs)
}

/** Outro mic-ramp piece (see {@link createBackgroundMusicMutePiece}). */
export function createOutroBackgroundMusicMutePiece(
	config: StudioConfig,
	partExternalId: string,
	durationMs?: number,
	activeBed?: VmixBed,
	outroOffsetMs?: number
): IBlueprintPiece {
	return createBackgroundMusicMutePiece(config, partExternalId, 'Outro', durationMs, activeBed, outroOffsetMs)
}

/**
 * The piece a `bg-music` RE piece emits: starts the declared bed (vMix input
 * restart + unmute, or the file on the Caspar bed layers) and hard-mutes the
 * other bed — the explicit "switch music from this part onward" marker.
 * Returns undefined on vMix when `fileName` maps to no bed input.
 */
export function createBackgroundMusicBedPiece(
	context: ICommonContext,
	config: StudioConfig,
	fileName: string,
	name: string,
	pieceExternalId: string
): IBlueprintPiece | undefined {
	const bed = bgMusicBedForFileName(fileName)
	const playFile = toCasparPlayPath(fileName)
	if (!casparOwnsMusicBeds(config) && !bed) return undefined
	const otherBeds = (Object.keys(VMIX_BED_LAYERS) as VmixBed[]).filter((other) => other !== bed)
	return literal<IBlueprintPiece>({
		enable: { start: 0 },
		externalId: pieceExternalId,
		name,
		lifespan: PieceLifespan.OutOnRundownEnd,
		sourceLayerId: SourceLayer.AudioBed,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.AudioBed),
		content: {
			fileName: playFile,
			timelineObjects: casparOwnsMusicBeds(config)
				? createDualChannelAudioBedTimelineObjects(playFile, {
						volume: KOLISKA_BED_VOLUME,
						priority: 1,
					})
				: [
						...(hasVmixBeds(config) && bed
							? [
									vmixBedPlayObject(bed, { start: 0 }, 1),
									vmixBedAudioObject(bed, { start: 0 }, 1, {
										muted: false,
										volume: getVmixBedVolume(config),
									}),
									...otherBeds.map((otherBed) =>
										vmixBedAudioObject(otherBed, { start: 0 }, 1, { muted: true })
									),
								]
							: []),
					],
		},
		expectedPackages: !casparOwnsMusicBeds(config)
			? []
			: [
					createMediaFileExpectedPackage(
						context,
						fileName,
						[CasparCGLayers.CasparCGAudioBed, CasparCGLayers.CasparCGAudioBedPgm],
						{
							includeSideEffects: true,
						}
					),
				],
		prerollDuration: config.casparcgLatency,
	})
}

/** True for the "SPRÁVY JEDNOU VETOU" segment — its SYNs carry a live moderator read, so the mic stays up. */
export function isSjvSegmentName(name: string): boolean {
	const normalized = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
	return /^spravy jednou/u.test(normalized)
}

/** True when the segment name starts with "sport" (accent-insensitive) — used for live-read mic behavior. */
export function isSportSegmentName(name: string): boolean {
	const normalized = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
	// Word-start match only — avoid false positives like "Transport".
	return /^sport(?:\b|$)/u.test(normalized)
}

/** True for the closing segment ("ZÁVER + AVIZO") — used for the LED avízo hold. */
export function isZaverSegmentName(name: string): boolean {
	const normalized = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
	return /^(?:zaver|avizo)(?:\b|$)/u.test(normalized)
}

/** True for the weather segment ("POČASIE") — predecessor check for the leave-weather teardown. */
export function isPocasieSegmentName(name: string): boolean {
	const normalized = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
	return /^pocasie(?:\b|$)/u.test(normalized)
}

/**
 * Name of the segment immediately before this one (editorial rank order), or
 * undefined when there is none. Segment-name checks (Počasie/Záver) answer
 * cross-segment questions at a segment's first part — within a segment the
 * loop sees the previous part's objects directly.
 */
export function previousSegmentNameForGeneration(
	rundownId: string,
	segmentExternalId: string | undefined,
	segmentName: string,
	rank?: number
): string | undefined {
	const state = vmixBedGenerationByRundownId.get(rundownId)
	if (!state) return undefined
	const selfKey = segmentExternalId ?? segmentName
	const self = state.segments.get(selfKey)
	const selfRank = rank ?? self?.rank ?? Number.MAX_SAFE_INTEGER
	const selfOrder = self?.order ?? Number.MAX_SAFE_INTEGER
	let previous: { rank: number; order: number; name: string } | undefined
	for (const [key, rec] of state.segments) {
		if (key === selfKey) continue
		// Precedes in editorial order: lower rank wins; rank ties (test
		// fixtures rank everything 0) fall back to first-seen order.
		const precedes =
			rec.rank < selfRank ||
			(rec.rank === selfRank && selfRank !== Number.MAX_SAFE_INTEGER && rec.order < selfOrder)
		if (
			precedes &&
			(!previous || rec.rank > previous.rank || (rec.rank === previous.rank && rec.order > previous.order))
		) {
			previous = rec
		}
	}
	return previous?.name
}

/** Sisyfos ForceMute channel entries for every configured Playback source. */
export function getPlaybackForceMuteChannels(
	config: StudioConfig
): { type: AudioSourceType.Playback; index: number; isOn: false }[] {
	const playbackSources = Object.values<SiyfosSourceConfig>(config.sisyfosSources).filter(
		(source) => source.type === AudioSourceType.Playback
	)

	return playbackSources.map((_source, index) => ({
		type: AudioSourceType.Playback,
		index,
		isOn: false as const,
	}))
}

/** Host mics — muted under SYN and during wipe SFX (mic becomes an input). */
export function getHostForceMuteChannels(
	config: StudioConfig
): { type: AudioSourceType.Host; index: number; isOn: false }[] {
	const hostSources = Object.values<SiyfosSourceConfig>(config.sisyfosSources).filter(
		(source) => source.type === AudioSourceType.Host
	)

	return hostSources.map((_source, index) => ({
		type: AudioSourceType.Host,
		index,
		isOn: false as const,
	}))
}

/** Playback + Host — mute set while wipe SFX is audible (Guest stays untouched). */
export function getWipeForceMuteChannels(
	config: StudioConfig
): { type: AudioSourceType; index: number; isOn: false }[] {
	return [...getPlaybackForceMuteChannels(config), ...getHostForceMuteChannels(config)]
}
