import {
	IBlueprintAdLibPiece,
	IBlueprintPiece,
	ICommonContext,
	PieceLifespan,
	TSR,
} from '@sofie-automation/blueprints-integration'

import { literal } from '../../../common/util.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { StudioConfig } from '../../studio/helpers/config.js'
import { CasparCGLayers } from '../../studio/layers.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { createMediaFileExpectedPackage, toCasparPlayPath } from './mediaPackages.js'

/**
 * PGM logo + elapsed-seconds counter — `gfx/logo-counter` HTML template on the
 * logo layer. Editorial only: generated from the rundown's `logo-bug`
 * (Počítadlo) piece ({@link createCountupRevealPiece}), never from baseline or
 * part-type automation. CG ADD starts hidden; a CG UPDATE reveals it from the
 * right when the wipe ends. Further UPDATEs carry exact `seconds` values at the
 * milestones below, each with a counting tick on the dedicated tick layers.
 */
export const PGM_COUNTUP_TEMPLATE = 'gfx/logo-counter'
/** Compatibility export for older imports; this is now a template path, not a media file. */
export const PGM_COUNTUP_FILE = PGM_COUNTUP_TEMPLATE

/** Milestone moments — elapsed seconds from the first on-air Take (the recording start). */
export const COUNTUP_MILESTONE_SECONDS = [100, 200, 300] as const
export const COUNTUP_REVEAL_EXTERNAL_ID_SUFFIX = '_countup_reveal'
/** The template counts up for this long after each milestone UPDATE. */
export const COUNTUP_COUNTER_WINDOW_SECONDS = 5

/** Counting ticks under each milestone — disk: `assets/countup_ticks.wav` (5 ticks at 0–4 s). */
export const COUNTUP_TICKS_FILE = 'assets/countup_ticks'
/** Package Manager path must include the real `.wav` (extensionless assets/* default to `.mov`). */
const COUNTUP_TICKS_PACKAGE_FILE = 'assets/countup_ticks.wav'
/** How long each milestone's tick file occupies the dedicated tick layers. */
export const COUNTUP_TICK_DURATION_MS = 6000

/**
 * Studio `audioLevels.countupVolume` (0–1 Caspar mixer) for the counting ticks. Defaults to 0.5
 * (the ticks ride the clean-GFX feed into vMix and read loud).
 */
export function getCountupVolume(config: StudioConfig): number {
	const raw = config.audioLevels?.countupVolume
	if (typeof raw === 'number' && Number.isFinite(raw)) {
		return Math.min(1, Math.max(0, raw))
	}
	return 0.5
}

type CountupTemplateTimelineObject = TimelineBlueprintExt<TSR.TimelineContentCCGTemplate>
type CountupTemplateKeyframes = NonNullable<CountupTemplateTimelineObject['keyframes']>

function countupTemplateContent(data: Record<string, unknown>): TSR.TimelineContentCCGTemplate {
	return {
		deviceType: TSR.DeviceType.CASPARCG,
		type: TSR.TimelineContentTypeCasparCg.TEMPLATE,
		templateType: 'html',
		name: PGM_COUNTUP_TEMPLATE,
		data,
		useStopCommand: true,
	}
}

function countupKeyframe(startMs: number, data: Record<string, unknown>): CountupTemplateKeyframes[number] {
	return {
		id: '',
		enable: { start: Math.max(0, Math.floor(startMs)) },
		content: countupTemplateContent(data),
	}
}

interface CountupMilestoneStart {
	seconds: number
	startMs: number
}

function countupMilestoneStarts(revealOffsetMs: number, showElapsedAtPartStartMs?: number): CountupMilestoneStart[] {
	return COUNTUP_MILESTONE_SECONDS.flatMap((seconds) => {
		const startMs =
			showElapsedAtPartStartMs === undefined
				? revealOffsetMs + seconds * 1000
				: seconds * 1000 - showElapsedAtPartStartMs
		if (showElapsedAtPartStartMs !== undefined && startMs < revealOffsetMs) return []
		return [{ seconds, startMs }]
	})
}

/** Reveal at `revealOffsetMs`, then send exact elapsed seconds at 100/200/300. */
function countupRevealKeyframes(
	revealOffsetMs = 0,
	showElapsedAtPartStartMs?: number,
	milestoneStarts = countupMilestoneStarts(revealOffsetMs, showElapsedAtPartStartMs)
): CountupTemplateKeyframes {
	return [
		countupKeyframe(revealOffsetMs, { hidden: false, showCounter: false }),
		...milestoneStarts.map(({ seconds, startMs }) => countupKeyframe(startMs, { seconds, showCounter: true })),
	]
}

/** True for the counting-tick media objects, so the wipe-end retime can rebuild them. */
function isCountupTickObject(obj: TimelineBlueprintExt): boolean {
	const content = obj.content as TSR.TimelineContentCCGMedia
	return (
		content?.type === TSR.TimelineContentTypeCasparCg.MEDIA && content.file === toCasparPlayPath(COUNTUP_TICKS_FILE)
	)
}

/**
 * One tick-file PLAY per milestone on the dedicated tick layers (same mechanism
 * as the headline-SFX path — PGM rides the clean-GFX feed, the LED copy is
 * harmless). Dedicated layers so a 6 s tick never displaces the continuous
 * underscore on the audio beds. Three separate duration-limited objects because
 * one object cannot restart; the layer falls silent between milestones.
 */
function countupTickTimelineObjects(
	config: StudioConfig,
	revealOffsetMs: number,
	showElapsedAtPartStartMs?: number,
	milestoneStarts = countupMilestoneStarts(revealOffsetMs, showElapsedAtPartStartMs)
): TimelineBlueprintExt<TSR.TimelineContentCCGMedia>[] {
	const file = toCasparPlayPath(COUNTUP_TICKS_FILE)
	const volume = getCountupVolume(config)
	return [CasparCGLayers.CasparCGAudioTickPgm, CasparCGLayers.CasparCGAudioTick].flatMap((layer) =>
		milestoneStarts.map(({ startMs }) =>
			literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
				id: '',
				enable: {
					start: Math.max(0, Math.floor(startMs)),
					duration: COUNTUP_TICK_DURATION_MS,
				},
				layer,
				priority: 2,
				content: {
					deviceType: TSR.DeviceType.CASPARCG,
					type: TSR.TimelineContentTypeCasparCg.MEDIA,
					file,
					loop: false,
					mixer: { volume },
				},
			})
		)
	)
}

/** Timeline object for the reveal copy or the pause-hold override. */
function countupTimelineObject(mode: 'reveal' | 'hold', revealOffsetMs = 0): CountupTemplateTimelineObject {
	const hidden = mode === 'reveal'
	const priority = mode === 'hold' ? 4 : 2
	return literal<CountupTemplateTimelineObject>({
		id: '',
		enable: { while: 1 },
		layer: CasparCGLayers.CasparCGGraphicsLogo,
		priority,
		content: countupTemplateContent({
			hidden,
			showCounter: false,
			counterWindowSeconds: COUNTUP_COUNTER_WINDOW_SECONDS,
			...(mode === 'hold' ? { hold: true } : {}),
		}),
		...(mode === 'reveal' ? { keyframes: countupRevealKeyframes(revealOffsetMs) } : {}),
	})
}

/**
 * Shared piece factory for the reveal copy. The piece itself starts at the part
 * start (CG ADD hidden must exist before any UPDATE can land); `startMs` is the
 * editorial reveal offset — the authored `start` of the Počítadlo piece.
 */
function createCountupPiece(
	context: ICommonContext,
	config: StudioConfig,
	partExternalId: string,
	mode: 'reveal',
	options?: { startMs?: number; durationMs?: number }
): IBlueprintPiece {
	const name = '360 countup'
	const startMs = Math.max(0, options?.startMs ?? 0)
	// Authored Počítadlo duration > 0: the counter ends at start + duration (the
	// piece's enable.duration, template runs its CG STOP / out animation). The
	// lifespan stays OutOnRundownEnd either way so a Take before that end does
	// not kill the counter — Core keeps the infinite instance's start across
	// parts, so the bounded interval survives Takes. Otherwise it stays until
	// rundown end.
	const durationMs = options?.durationMs !== undefined && options.durationMs > 0 ? options.durationMs : undefined
	return literal<IBlueprintPiece>({
		enable: durationMs !== undefined ? { start: 0, duration: Math.floor(startMs + durationMs) } : { start: 0 },
		externalId: `${partExternalId}${COUNTUP_REVEAL_EXTERNAL_ID_SUFFIX}`,
		name,
		lifespan: PieceLifespan.OutOnRundownEnd,
		sourceLayerId: SourceLayer.Logo,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.Logo),
		content: {
			timelineObjects: [countupTimelineObject(mode, startMs), ...countupTickTimelineObjects(config, startMs)],
		},
		expectedPackages: [
			createMediaFileExpectedPackage(context, COUNTUP_TICKS_PACKAGE_FILE, [
				CasparCGLayers.CasparCGAudioTickPgm,
				CasparCGLayers.CasparCGAudioTick,
			]),
		],
		prerollDuration: config.casparcgLatency,
	})
}

/**
 * Add `gfx/logo-counter` hidden at the editorial Počítadlo piece's part. On
 * wiped Takes {@link delayCountupRevealToWipeEnd} moves the reveal UPDATE to
 * the end of the wipe; the template then animates in from the right.
 */
export function createCountupRevealPiece(
	context: ICommonContext,
	config: StudioConfig,
	partExternalId: string,
	options?: { startMs?: number; durationMs?: number }
): IBlueprintPiece {
	return createCountupPiece(context, config, partExternalId, 'reveal', options)
}

/**
 * Manual-trigger Počítadlo (RE `logo-bug` with `adlib: true`): the same reveal
 * template and ticks as the scheduled piece, started at the operator's trigger.
 * Priority is raised above the scheduled copy so a manual start wins. Always
 * OutOnRundownEnd; milestone seconds count from the trigger (no show-clock retime).
 */
export function createCountupRevealAdLib(
	context: ICommonContext,
	config: StudioConfig,
	partExternalId: string,
	index: number
): IBlueprintAdLibPiece {
	const piece = createCountupPiece(context, config, partExternalId, 'reveal')
	return {
		externalId: piece.externalId ?? `${partExternalId}${COUNTUP_REVEAL_EXTERNAL_ID_SUFFIX}`,
		name: piece.name,
		lifespan: piece.lifespan,
		sourceLayerId: piece.sourceLayerId,
		outputLayerId: piece.outputLayerId,
		content: {
			timelineObjects: (piece.content.timelineObjects ?? []).map((obj) => ({
				...obj,
				priority: (obj.priority ?? 0) + 10,
			})),
		},
		expectedPackages: piece.expectedPackages,
		prerollDuration: piece.prerollDuration,
		_rank: index,
	}
}

function countupRevealOffsetMs(obj: CountupTemplateTimelineObject): number {
	const revealKeyframe = obj.keyframes?.find((keyframe) => {
		const data = (keyframe.content as TSR.TimelineContentCCGTemplate).data as Record<string, unknown> | undefined
		return data?.hidden === false && data.seconds === undefined
	})
	const enable = revealKeyframe?.enable
	return !Array.isArray(enable) && typeof enable?.start === 'number' ? enable.start : 0
}

export interface CountupRevealRetimeOptions {
	/** Existing milestone keyframes at or before this part-relative time have already fired; keep their timing. */
	preserveScheduledThroughMs?: number
	/** Return the original piece when no milestone/tick timing changes by more than this many milliseconds. */
	changeDeadbandMs?: number
}

function numericEnableStart(enable: unknown): number | undefined {
	if (Array.isArray(enable) || typeof enable !== 'object' || enable === null) return undefined
	const start = (enable as { start?: unknown }).start
	return typeof start === 'number' ? start : undefined
}

function countupTemplateMilestoneStarts(obj: CountupTemplateTimelineObject): CountupMilestoneStart[] {
	return (obj.keyframes ?? []).flatMap((keyframe) => {
		const data = (keyframe.content as TSR.TimelineContentCCGTemplate).data as Record<string, unknown> | undefined
		const startMs = numericEnableStart(keyframe.enable)
		return typeof data?.seconds === 'number' && startMs !== undefined ? [{ seconds: data.seconds, startMs }] : []
	})
}

function correctedCountupMilestoneStarts(
	revealOffsetMs: number,
	showElapsedAtPartStartMs: number,
	existingStarts: CountupMilestoneStart[],
	preserveScheduledThroughMs?: number
): CountupMilestoneStart[] {
	const exactStarts = countupMilestoneStarts(revealOffsetMs, showElapsedAtPartStartMs)
	return COUNTUP_MILESTONE_SECONDS.flatMap((seconds) => {
		const existingStart = existingStarts.find((milestone) => milestone.seconds === seconds)?.startMs
		if (
			preserveScheduledThroughMs !== undefined &&
			existingStart !== undefined &&
			existingStart <= preserveScheduledThroughMs
		) {
			return [{ seconds, startMs: existingStart }]
		}
		const exactStart = exactStarts.find((milestone) => milestone.seconds === seconds)
		return exactStart ? [exactStart] : []
	})
}

function countupTimingSignature(piece: IBlueprintPiece): {
	milestones: CountupMilestoneStart[]
	tickStarts: number[]
} {
	const timelineObjects = piece.content.timelineObjects ?? []
	const templateObject = timelineObjects.find(
		(obj) => String(obj.layer) === (CasparCGLayers.CasparCGGraphicsLogo as string)
	) as CountupTemplateTimelineObject | undefined
	return {
		milestones: (templateObject ? countupTemplateMilestoneStarts(templateObject) : []).sort(
			(a, b) => a.seconds - b.seconds
		),
		tickStarts: timelineObjects
			.filter((obj) => isCountupTickObject(obj as TimelineBlueprintExt))
			.map((obj) => numericEnableStart(obj.enable))
			.filter((start): start is number => start !== undefined)
			.sort((a, b) => a - b),
	}
}

function countupTimingChangeExceedsDeadband(
	before: IBlueprintPiece,
	after: IBlueprintPiece,
	deadbandMs: number
): boolean {
	const beforeSignature = countupTimingSignature(before)
	const afterSignature = countupTimingSignature(after)
	if (beforeSignature.milestones.length !== afterSignature.milestones.length) return true
	if (beforeSignature.tickStarts.length !== afterSignature.tickStarts.length) return true
	for (let i = 0; i < beforeSignature.milestones.length; i++) {
		const beforeMilestone = beforeSignature.milestones[i]
		const afterMilestone = afterSignature.milestones[i]
		if (beforeMilestone.seconds !== afterMilestone.seconds) return true
		if (Math.abs(beforeMilestone.startMs - afterMilestone.startMs) > deadbandMs) return true
	}
	for (let i = 0; i < beforeSignature.tickStarts.length; i++) {
		if (Math.abs(beforeSignature.tickStarts[i] - afterSignature.tickStarts[i]) > deadbandMs) return true
	}
	return false
}

export function retimeCountupRevealPieceForShowClock(
	piece: IBlueprintPiece,
	config: StudioConfig,
	showElapsedAtPartStartMs: number,
	options: CountupRevealRetimeOptions = {}
): IBlueprintPiece {
	const retimed = structuredClone(piece)
	const timelineObjects = retimed.content.timelineObjects ?? []
	let revealOffsetMs: number | undefined
	let milestoneStarts: CountupMilestoneStart[] = []
	for (const obj of timelineObjects) {
		if (String(obj.layer) !== (CasparCGLayers.CasparCGGraphicsLogo as string)) continue
		const content = obj.content as TSR.TimelineContentCCGTemplate
		if (content.type !== TSR.TimelineContentTypeCasparCg.TEMPLATE) continue
		revealOffsetMs = countupRevealOffsetMs(obj as CountupTemplateTimelineObject)
		milestoneStarts = correctedCountupMilestoneStarts(
			revealOffsetMs,
			Math.max(0, showElapsedAtPartStartMs),
			countupTemplateMilestoneStarts(obj as CountupTemplateTimelineObject),
			options.preserveScheduledThroughMs
		)
		;(obj as CountupTemplateTimelineObject).keyframes = countupRevealKeyframes(
			revealOffsetMs,
			undefined,
			milestoneStarts
		)
	}
	if (revealOffsetMs === undefined) return retimed
	retimed.content.timelineObjects = [
		...timelineObjects.filter((obj) => !isCountupTickObject(obj as TimelineBlueprintExt)),
		...countupTickTimelineObjects(config, revealOffsetMs, undefined, milestoneStarts),
	]
	if (
		options.changeDeadbandMs !== undefined &&
		!countupTimingChangeExceedsDeadband(piece, retimed, options.changeDeadbandMs)
	) {
		return piece
	}
	return retimed
}

/**
 * Wiped first-DoubleBox: ADD the template from Take (piece stays at 0), but send
 * the reveal UPDATE, milestone schedule and counting ticks from the end of the
 * wipe — the sting is fully done and the first L3D-tema enters at the same
 * moment. The piece remains relative to Take, so milestone keyframes and tick
 * starts must include the wipe offset.
 */
export function delayCountupRevealToWipeEnd(pieces: IBlueprintPiece[], wipeEndMs: number, config: StudioConfig): void {
	const revealAtMs = Math.max(0, Math.floor(wipeEndMs))
	for (const piece of pieces) {
		if (!piece.externalId?.endsWith(COUNTUP_REVEAL_EXTERNAL_ID_SUFFIX)) continue
		// A bounded piece (authored duration) ends the same length after the delayed reveal.
		const authoredDuration = (piece.enable as { duration?: number }).duration
		piece.enable = { start: 0 }
		const timelineObjects = piece.content.timelineObjects ?? []
		let skipPiece = false
		for (const obj of timelineObjects) {
			if (String(obj.layer) !== (CasparCGLayers.CasparCGGraphicsLogo as string)) continue
			const content = obj.content as TSR.TimelineContentCCGTemplate
			if (content.type !== TSR.TimelineContentTypeCasparCg.TEMPLATE) continue
			// A nonzero authored `start` is an explicit editorial override and fires at
			// that exact offset — even ahead of the wipe end (bg-loop convention).
			if (countupRevealOffsetMs(obj as CountupTemplateTimelineObject) > 0) {
				skipPiece = true
				break
			}
			;(obj as CountupTemplateTimelineObject).keyframes = countupRevealKeyframes(revealAtMs)
		}
		if (skipPiece) {
			if (authoredDuration !== undefined) piece.enable = { start: 0, duration: authoredDuration }
			continue
		}
		if (authoredDuration !== undefined) piece.enable = { start: 0, duration: authoredDuration + revealAtMs }
		piece.content.timelineObjects = [
			...timelineObjects.filter((obj) => !isCountupTickObject(obj as TimelineBlueprintExt)),
			...countupTickTimelineObjects(config, revealAtMs),
		]
	}
}

/** externalId suffix for the hold piece (no `_countup_` substring — it must not look like the reveal copy). */
export const COUNTUP_HOLD_EXTERNAL_ID_SUFFIX = '_countuphold'

/**
 * Out-of-order navigation hold: a priority-4 copy of the same template carrying
 * `hold: true`. The template hides the counter and ignores later milestone data;
 * because this copy is OutOnRundownEnd, lower-priority sustain updates cannot
 * reanimate it for the rest of the rundown.
 */
export function createCountupHoldPiece(
	_context: ICommonContext,
	partExternalId: string,
	config: StudioConfig
): IBlueprintPiece {
	return literal<IBlueprintPiece>({
		enable: { start: 0 },
		externalId: `${partExternalId}${COUNTUP_HOLD_EXTERNAL_ID_SUFFIX}`,
		name: '360 countup (pause)',
		lifespan: PieceLifespan.OutOnRundownEnd,
		sourceLayerId: SourceLayer.CountupHold,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.CountupHold),
		content: {
			// Priority-4 EMPTY on the dedicated tick layers: a paused countup must not
			// tick at later milestones. Safe to hold indefinitely — ticks are the only
			// media ever PLAYed on these layers, and a hold is rundown-permanent anyway.
			timelineObjects: [countupTimelineObject('hold'), ...countupTickSuppressObjects()],
		},
		prerollDuration: config.casparcgLatency,
	})
}

/** Priority-4 EMPTY on both tick layers — suppresses every remaining milestone tick. */
function countupTickSuppressObjects(): TimelineBlueprintExt<TSR.TimelineContentCCGMedia>[] {
	return [CasparCGLayers.CasparCGAudioTickPgm, CasparCGLayers.CasparCGAudioTick].map((layer) =>
		literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
			id: '',
			enable: { start: 0 },
			layer,
			priority: 4,
			content: {
				deviceType: TSR.DeviceType.CASPARCG,
				type: TSR.TimelineContentTypeCasparCg.MEDIA,
				file: 'EMPTY',
			},
		})
	)
}
