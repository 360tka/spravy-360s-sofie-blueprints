import { dereferenceSync } from 'dereference-json-schema'

import {
	BlueprintManifestType,
	BlueprintPlayoutPersistentStore,
	IBlueprintPartInstance,
	IBlueprintPieceInstance,
	ICommonContext,
	IOnSetAsNextContext,
	IOnTakeContext,
	IRundownActivationContext,
	JSONBlobStringify,
	JSONSchema,
	ShowStyleBlueprintManifest,
} from '@sofie-automation/blueprints-integration'

import * as ConfigSchema from '../../$schemas/main-showstyle-config.json'
import { StudioConfig } from '../studio/helpers/config.js'
import { VMixLayers } from '../studio/layers.js'
import { applyConfig } from './applyconfig/index.js'
import { SourceLayer } from './applyconfig/layers.js'
import { executeAction, executeDataStoreAction } from './executeActions/index.js'
import { getAbResolverConfiguration } from './getAbResolverConfiguration.js'
import { getAdlibItem } from './getAdlibItem.js'
import { getSegment } from './getSegment.js'
import { getShowStyleVariantId } from './getShowStyleVariantId.js'
import { parseConfig, ShowStyleConfig } from './helpers/config.js'
import {
	COUNTUP_REVEAL_EXTERNAL_ID_SUFFIX,
	createCountupRevealPiece,
	delayCountupRevealToWipeEnd,
	retimeCountupRevealPieceForShowClock,
} from './helpers/countupReveal.js'
import {
	armIdleLookPreviewForNext,
	armLastHeadlineHoldForNext,
	ensureNextWipeUsesIdleLookSlot,
	syncWipeMutesForTransition,
} from './helpers/pgmLook.js'
import {
	createVmixRecordingPiece,
	pieceInstancesHaveOutro,
	planVmixRecordingDeadlineReconcile,
} from './helpers/studioCalibration.js'
import { bridgeLedPreShowIntoFirstPart } from './rundown/baseline.js'
import { getRundown } from './rundown/index.js'
import { syncIngestUpdateToPartInstance } from './syncIngestUpdateToPartInstance.js'
import { validateConfig } from './validateConfig.js'
import type { CountupPiecePrivateData, CountupRevealRetimeOptions } from './helpers/countupReveal.js'

/** Ignore correction differences within one 25 fps frame; larger differences are retimed exactly. */
const COUNTUP_TIMING_CORRECTION_DEADBAND_MS = 40

export const baseManifest: Omit<ShowStyleBlueprintManifest<ShowStyleConfig>, 'blueprintId' | 'configPresets'> = {
	/** The type of this blueprint */
	blueprintType: BlueprintManifestType.SHOWSTYLE,

	/** Version of this blueprint */
	blueprintVersion: __VERSION__,
	/** Version of blueprints-integration that this blueprint depends on */
	integrationVersion: __VERSION_INTEGRATION__,
	/** Version of timeline-state-resolver-types that this blueprint depends on */
	TSRVersion: __VERSION_TSR__,

	/** A list of config items this blueprint expects to be available on the ShowStyle */
	showStyleConfigSchema: JSONBlobStringify<JSONSchema>(
		dereferenceSync(JSON.parse(JSON.stringify(ConfigSchema))) as any
	),

	/** Returns the id of the show style variant to use for a rundown, return null to ignore that rundown */
	getShowStyleVariantId,
	/** Generate rundown from ingest data. return null to ignore that rundown */
	getRundown,
	/** Generate segment from ingest data */
	getSegment,
	/** Push autoNext / expectedDuration onto current and next PartInstances after ingest */
	syncIngestUpdateToPartInstance,
	/** Generate adlib piece from ingest data */
	getAdlibItem,
	/** Execute an action defined by an IBlueprintActionManifest */
	executeAction,
	/**
	 * Execute an action defined by an IBlueprintActionManifest.
	 *
	 * This callback allows an action to perform operations only on the Timeline Datastore.
	 * This allows for a _fast-path_ for rapid-fire actions, before the full `executeAction` callback resolves.
	 */
	executeDataStoreAction,

	/** Called just before `onTimelineGenerate` to perform AB-playback for the timeline */
	getAbResolverConfiguration,
	// translations: __TRANSLATION_BUNDLES__,

	/**
	 * Validate the config passed to this blueprint.
	 * Do various sanity checks of the config and return a list of messages to display to the user.
	 */
	validateConfig,
	/**
	 * Apply the config by generating the data to be saved into the db.
	 * This should be written to give a predictable and stable result, it can be called with the same config multiple times.
	 */
	applyConfig,
	/** Called when a RundownPlaylist has been activated */
	onRundownActivate: async (_context: IRundownActivationContext) => {
		// Noop
	},
	/**
	 * Refine the countup zero point once playout reports the first taken part.
	 * `onTake` only has the callback execution time; this replaces it with the
	 * same gateway-reported clock used later for the first DoubleBox correction.
	 */
	onTimelineGenerate: async (context, timeline, playoutPersistentState, _previousPartEndState, resolvedPieces) => {
		const playoutState = playoutPersistentState as BlueprintPlayoutPersistentStore<SpravyPlayoutState>
		const firstTakePartInstanceId = playoutState.getKey('countupFirstTakePartInstanceId')
		const reportedStartedPlayback = context.currentPartInstance?.timings?.reportedStartedPlayback
		if (
			context.currentPartInstance?._id === firstTakePartInstanceId &&
			typeof reportedStartedPlayback === 'number' &&
			playoutState.getKey('countupStartedAt') !== reportedStartedPlayback
		) {
			playoutState.setKey('countupStartedAt', reportedStartedPlayback)
		}
		bridgeLedPreShowIntoFirstPart(
			timeline,
			resolvedPieces,
			context.currentPartInstance?._id,
			context.previousPartInstance?._id
		)
		return { timeline }
	},
	/**
	 * Called during a Take — 'next' is the part being taken. On the first
	 * on-air Take of a vMix studio, insert the OutOnRundownEnd
	 * `RECORDING { on: true }` piece into the taken part so recording starts
	 * at the first Take, and flag the show as recording so `onSetAsNext` can
	 * keep arming subsequent parts. Rehearsal takes are ignored.
	 *
	 * The piece cannot rely on infinite continuation alone: on cores where
	 * `insertPiece` pieces are not flagged `dynamicallyInserted`,
	 * `getPlayheadTrackingInfinitesForPart` does not continue them into the
	 * next PartInstance, and Core never calls `onTake` for auto-next
	 * transitions — so the copy in the outgoing part would die at the part
	 * boundary (e.g. the auto-next out of the intro) with nothing to replace
	 * it. `onSetAsNext` covers those transitions by arming every nexted part.
	 */
	onTake: async (
		context: IOnTakeContext,
		playoutPersistentState: BlueprintPlayoutPersistentStore<unknown>
	): Promise<void> => {
		const config = parseConfig(context).studio
		const playoutState = playoutPersistentState as BlueprintPlayoutPersistentStore<SpravyPlayoutState>
		const nextPartInstance = await context.getPartInstance('next')
		const now = context.getCurrentTime()
		// The countup mirrors the record clock: zero at the first Take. Core never
		// clears persistent state, so restart it on a fresh activation (no part on
		// air yet). Rehearsal runs the same clock so a dry run matches the show;
		// the first on-air Take restarts it together with the real recording.
		let countupStartedAt = playoutState.getKey('countupStartedAt')
		if (
			typeof countupStartedAt !== 'number' ||
			!(await context.getPartInstance('current')) ||
			(playoutState.getKey('countupClockRehearsal') && !context.isRehearsal)
		) {
			countupStartedAt = now
			playoutState.setKey('countupStartedAt', countupStartedAt)
			playoutState.setKey('countupClockRehearsal', context.isRehearsal)
			playoutState.setKey('countupFirstTakePartInstanceId', nextPartInstance?._id)
			playoutState.setKey('countupExactCorrectedPartInstanceId', undefined)
		}
		playoutState.setKey('countupLastTakeAt', now)
		if (nextPartInstance?._id) playoutState.setKey('countupLastTakePartInstanceId', nextPartInstance._id)
		await retimeCountupRevealPieces(context, config, Math.max(0, now - countupStartedAt))
		if (context.isRehearsal) return
		await ensureVmixRecordingPiece(context, nextPartInstance)
		playoutState.setKey('vmixRecordingStarted', true)
	},
	/**
	 * Called whenever a PartInstance is set as Next — including by the
	 * auto-next path (`onPartPlaybackStarted` → `setNextPart`), which never
	 * calls `onTake`. Once the show has gone on air, arm the nexted part with
	 * the `RECORDING { on: true }` piece: it stays dormant while the part is
	 * next and enters the timeline exactly when that part is taken (manually
	 * or by auto-next), at the same instant the previous part's copy leaves —
	 * so the vMix recording stays continuous until the last copy dies at
	 * outro end / deactivate. Should Core ever continue the previous copy as
	 * an infinite, the source-layer presence check skips the re-insert.
	 *
	 * The flag alone cannot gate rehearsal: an active playlist can be
	 * flipped back to rehearsal without resetting persistent state, so part
	 * instances created while in rehearsal (`rehearsal: true`) are never
	 * armed.
	 */
	onSetAsNext: async (
		context: IOnSetAsNextContext,
		playoutPersistentState: BlueprintPlayoutPersistentStore<unknown>
	): Promise<void> => {
		const config = parseConfig(context).studio
		const playoutState = playoutPersistentState as BlueprintPlayoutPersistentStore<SpravyPlayoutState>
		const currentPartInstance = await context.getPartInstance('current')
		const nextPartInstance = await context.getPartInstance('next')
		const countupStartedAt = playoutState.getKey('countupStartedAt')
		const reportedCurrentStart = currentPartInstance?.timings?.reportedStartedPlayback
		const plannedCurrentStart = currentPartInstance?.timings?.plannedStartedPlayback ?? reportedCurrentStart
		if (
			currentPartInstance &&
			typeof countupStartedAt === 'number' &&
			typeof reportedCurrentStart === 'number' &&
			typeof plannedCurrentStart === 'number' &&
			playoutState.getKey('countupExactCorrectedPartInstanceId') !== currentPartInstance._id
		) {
			const corrected = await retimeCountupRevealPieces(
				context,
				config,
				Math.max(0, plannedCurrentStart - countupStartedAt),
				'current',
				{
					preserveScheduledThroughMs: Math.max(0, context.getCurrentTime() - plannedCurrentStart),
					changeDeadbandMs: COUNTUP_TIMING_CORRECTION_DEADBAND_MS,
				}
			)
			if (corrected) playoutState.setKey('countupExactCorrectedPartInstanceId', currentPartInstance._id)
		}
		if (
			currentPartInstance &&
			nextPartInstance &&
			typeof countupStartedAt === 'number' &&
			nextPartInstance.segmentId !== currentPartInstance.segmentId
		) {
			await resyncCountupAtSegmentStart(context, config, nextPartInstance)
		}
		if (nextPartInstance && typeof countupStartedAt === 'number') {
			const predictedElapsed = predictedShowElapsedAtAutoNextStart(
				currentPartInstance,
				countupStartedAt,
				playoutState.getKey('countupLastTakeAt'),
				playoutState.getKey('countupLastTakePartInstanceId')
			)
			if (predictedElapsed !== undefined) {
				await retimeCountupRevealPieces(context, config, predictedElapsed)
			}
		}
		// A wiped take must change the vMix PROGRAM input; repair segment-scoped
		// A/B mistakes before the preview arm reads the next part's slot.
		await ensureNextWipeUsesIdleLookSlot(context, config)
		// Same-input wiped Take: no stinger airs, so drop (or restore) its mutes.
		await syncWipeMutesForTransition(context, config)
		// Arm the on-air part's dormant preview piece with the actual next
		// part's look media — follows re-nexts and crosses segment boundaries.
		await armIdleLookPreviewForNext(context, config)
		// Arm the dormant headline-hold when the actual next part is the
		// intro — only that headline holds its last frame; re-nexts disarm.
		await armLastHeadlineHoldForNext(context)
		if (!playoutState.getKey('vmixRecordingStarted')) return
		if (!nextPartInstance || nextPartInstance.rehearsal) return
		await ensureVmixRecordingPiece(context, nextPartInstance)
	},
	// Uncomment this to enable config fixup migrations between blueprint versions.
	// Note: When defined, fixUpConfig must be run after every blueprint upload before
	// config can be validated/applied.
	// fixUpConfig: () => {
	// 	// Noop
	// },
}

interface SpravyPlayoutState {
	vmixRecordingStarted?: boolean
	countupStartedAt?: number
	/** The clock above was started by a rehearsal Take — the first on-air Take restarts it. */
	countupClockRehearsal?: boolean
	countupFirstTakePartInstanceId?: string
	countupLastTakeAt?: number
	countupLastTakePartInstanceId?: string
	countupExactCorrectedPartInstanceId?: string
}

async function retimeCountupRevealPieces(
	context: Pick<IOnSetAsNextContext, 'getPieceInstances' | 'updatePieceInstance'> & ICommonContext,
	studioConfig: StudioConfig,
	showElapsedAtPartStartMs: number,
	part: 'current' | 'next' = 'next',
	options?: CountupRevealRetimeOptions
): Promise<boolean> {
	const pieceInstances = await context.getPieceInstances(part)
	let foundRevealPiece = false
	for (const instance of pieceInstances) {
		if (!instance.piece.externalId?.endsWith(COUNTUP_REVEAL_EXTERNAL_ID_SUFFIX)) continue
		if (instance.infinite?.fromPreviousPart) continue
		foundRevealPiece = true
		const retimed = retimeCountupRevealPieceForShowClock(
			instance.piece,
			studioConfig,
			showElapsedAtPartStartMs,
			options
		)
		if (retimed !== instance.piece) await context.updatePieceInstance(instance._id, { content: retimed.content })
	}
	return foundRevealPiece
}

function predictedShowElapsedAtAutoNextStart(
	currentPartInstance: IBlueprintPartInstance | undefined,
	countupStartedAt: number,
	lastTakeAt: number | undefined,
	lastTakePartInstanceId: string | undefined
): number | undefined {
	if (!currentPartInstance?.part.autoNext) return undefined
	const startedPlayback =
		currentPartInstance.timings?.plannedStartedPlayback ??
		(currentPartInstance._id === lastTakePartInstanceId ? lastTakeAt : undefined)
	const expectedDuration = currentPartInstance.part.expectedDuration
	if (typeof startedPlayback !== 'number' || typeof expectedDuration !== 'number' || expectedDuration <= 0) {
		return undefined
	}
	return Math.max(0, startedPlayback + expectedDuration - countupStartedAt)
}

/**
 * Bounded or AdLib countup — keeps its own schedule. Falls back to what Core
 * already records (authored duration, AdLib source) so reveals created before
 * the `countupFixedSchedule` marker existed are recognised too.
 */
function isFixedScheduleCountup(instance: IBlueprintPieceInstance): boolean {
	return (
		!!(instance.piece.privateData as CountupPiecePrivateData | undefined)?.countupFixedSchedule ||
		instance.piece.enable.duration !== undefined ||
		instance.adLibSourceId !== undefined
	)
}

/**
 * Segment boundary: replace the countup carried in from the previous segment
 * with a fresh copy in the nexted part, so its milestones are rescheduled from
 * the record clock (onTake / the auto-next prediction retime it). Never at part
 * boundaries — the fresh CG ADD re-animates the counter, which the segment
 * transition covers. Bounded and AdLib counters keep their own schedule.
 */
async function resyncCountupAtSegmentStart(
	context: Pick<IOnSetAsNextContext, 'getPieceInstances' | 'insertPiece'> & ICommonContext,
	studioConfig: StudioConfig,
	nextPartInstance: IBlueprintPartInstance
): Promise<void> {
	const reveals = (await context.getPieceInstances('next')).filter((instance) =>
		instance.piece.externalId?.endsWith(COUNTUP_REVEAL_EXTERNAL_ID_SUFFIX)
	)
	// Nothing carried in, or the part already starts its own (authored or resynced) copy.
	if (!reveals.length || reveals.some((instance) => !instance.infinite?.fromPreviousPart)) return
	if (reveals.some(isFixedScheduleCountup)) return
	const piece = createCountupRevealPiece(context, studioConfig, nextPartInstance.part.externalId)
	// Same reveal timing as ingest: wiped parts reveal at sting end (blockTakeDuration), hard cuts at Take.
	const stingCoverMs = nextPartInstance.part.inTransition?.blockTakeDuration ?? 0
	if (stingCoverMs > 0) delayCountupRevealToWipeEnd([piece], stingCoverMs, studioConfig)
	await context.insertPiece('next', piece)
}

/**
 * Insert the vMix `RECORDING { on: true }` piece into 'next' unless it already
 * carries one (e.g. a Core-continued infinite). Shared by `onTake` (the part
 * being taken) and `onSetAsNext` (the part being armed while next).
 */
async function ensureVmixRecordingPiece(
	context: Pick<
		IOnSetAsNextContext,
		'getPieceInstances' | 'insertPiece' | 'removePieceInstances' | 'updatePieceInstance'
	>,
	nextPartInstance: IBlueprintPartInstance | undefined
): Promise<void> {
	const nextPieces = await context.getPieceInstances('next')
	const durationMs = vmixRecordingDurationForPart(nextPartInstance, nextPieces)
	// A part nexted before the source-layer rename can carry a copy on the legacy
	// `vmix_recording` id — its own control object shadows the TSR recording
	// layer. `updatePieceInstance` cannot change sourceLayerId, so remove it and
	// insert a fresh copy below.
	const legacyInstance = nextPieces.find(
		(instance) => instance.piece.sourceLayerId === (VMixLayers.VMixRecording as string)
	)
	if (legacyInstance) await context.removePieceInstances('next', [legacyInstance._id])
	const recordingInstance = nextPieces.find(
		(instance) => instance.piece.sourceLayerId === (SourceLayer.VmixRecording as string)
	)
	if (!recordingInstance || legacyInstance) {
		await context.insertPiece('next', createVmixRecordingPiece(durationMs))
		return
	}
	// An existing copy may be a Core-continued infinite that `updatePieceInstance`
	// refuses to touch — end it with a dedicated OFF object at the outro's
	// expected duration instead of mutating it. Skip the OFF when an armed copy
	// already ends the recording (`enable.duration`) or the OFF is already in
	// place — the stop piece shares the source layer, so the lookup above
	// cannot tell these apart and a repeat call would stack duplicates.
	// Reconcile, not just presence-check: the part clock can change after arming
	// (ingest refresh rewrites expectedDuration on the same instance), and a stale
	// instruction would still end the recording at the old deadline.
	const plan = planVmixRecordingDeadlineReconcile(nextPieces, durationMs)
	if (plan.removeIds.length) await context.removePieceInstances('next', plan.removeIds)
	for (const update of plan.updatePieces) await context.updatePieceInstance(update.id, { enable: update.enable })
	for (const piece of plan.insertPieces) await context.insertPiece('next', piece)
}

/**
 * Finite recording duration for the timed outro part (PGM 210 `assets/outro`
 * overlay + `expectedDuration`), so vMix emits STOP_RECORDING when the jingle
 * ends instead of waiting for deactivation. Undefined on ordinary parts.
 */
function vmixRecordingDurationForPart(
	partInstance: IBlueprintPartInstance | undefined,
	pieceInstances: IBlueprintPieceInstance[]
): number | undefined {
	const expectedDuration = partInstance?.part?.expectedDuration
	if (!expectedDuration || expectedDuration <= 0) return undefined
	return pieceInstancesHaveOutro(pieceInstances) ? expectedDuration : undefined
}
