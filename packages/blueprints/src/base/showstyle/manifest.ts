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
import { StudioConfig, VisionMixerDevice } from '../studio/helpers/config.js'
import { CasparCGLayers, VMixLayers } from '../studio/layers.js'
import { applyConfig } from './applyconfig/index.js'
import { SourceLayer } from './applyconfig/layers.js'
import { executeAction, executeDataStoreAction } from './executeActions/index.js'
import { getAbResolverConfiguration } from './getAbResolverConfiguration.js'
import { getAdlibItem } from './getAdlibItem.js'
import { getSegment } from './getSegment.js'
import { getShowStyleVariantId } from './getShowStyleVariantId.js'
import { isOutroVideoFile } from './helpers/clips.js'
import { parseConfig, ShowStyleConfig } from './helpers/config.js'
import {
	COUNTUP_HOLD_EXTERNAL_ID_SUFFIX,
	COUNTUP_REVEAL_EXTERNAL_ID_SUFFIX,
	createCountupHoldPiece,
	retimeCountupRevealPieceForShowClock,
} from './helpers/countupReveal.js'
import { armIdleLookPreviewForNext, armLastHeadlineHoldForNext } from './helpers/pgmLook.js'
import {
	createVmixRecordingPiece,
	createVmixRecordingStopPiece,
	vmixRecordingStopStartMs,
} from './helpers/studioCalibration.js'
import { getRundown } from './rundown/index.js'
import { syncIngestUpdateToPartInstance } from './syncIngestUpdateToPartInstance.js'
import { validateConfig } from './validateConfig.js'
import type { CountupRevealRetimeOptions } from './helpers/countupReveal.js'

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
	onTimelineGenerate: async (context, timeline, playoutPersistentState) => {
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
		if (!context.isRehearsal) {
			const now = context.getCurrentTime()
			let countupStartedAt = playoutState.getKey('countupStartedAt')
			if (typeof countupStartedAt !== 'number') {
				countupStartedAt = now
				playoutState.setKey('countupStartedAt', countupStartedAt)
				if (nextPartInstance?._id) playoutState.setKey('countupFirstTakePartInstanceId', nextPartInstance._id)
			}
			playoutState.setKey('countupLastTakeAt', now)
			if (nextPartInstance?._id) playoutState.setKey('countupLastTakePartInstanceId', nextPartInstance._id)
			await retimeCountupRevealPieces(context, config, Math.max(0, now - countupStartedAt))
		}
		// Out-of-order navigation latched earlier: keep the countup paused here too
		// (covers nexts that were already selected before the flag was set).
		if (playoutState.getKey('countupPaused')) {
			await ensureCountupHoldPiece(context, nextPartInstance, config)
		}
		if (config.visionMixer.type !== VisionMixerDevice.VMix || context.isRehearsal) return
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
		// A user-selected next (jump further than one TAKE, or TAKE previous)
		// breaks the story's logical order — latch the countup pause and arm the
		// selected part so the loop freezes at take and stays frozen. The initial
		// next selection before the first Take is also `manuallySelected`, so the
		// latch requires an on-air current part — never freeze an unstarted show.
		const currentPartInstance = await context.getPartInstance('current')
		const nextPartInstance = await context.getPartInstance('next')
		const countupStartedAt = playoutState.getKey('countupStartedAt')
		const reportedCurrentStart = currentPartInstance?.timings?.reportedStartedPlayback
		const plannedCurrentStart = currentPartInstance?.timings?.plannedStartedPlayback ?? reportedCurrentStart
		if (
			currentPartInstance &&
			!currentPartInstance.rehearsal &&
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
		if (nextPartInstance && !nextPartInstance.rehearsal && typeof countupStartedAt === 'number') {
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
		if (context.manuallySelected) {
			// Latch only when the selection breaks the story order — re-affirming the
			// auto-selected natural next (recorded below) must not freeze the loop.
			// Compare the underlying Part, not the PartInstance: a manual re-pick of
			// the same Part creates a fresh PartInstance. And the initial pre-show
			// selection never latches: no on-air current part.
			const expectedNextId = playoutState.getKey('expectedNextPartId')
			if (currentPartInstance && expectedNextId && nextPartInstance?.part._id !== expectedNextId) {
				playoutState.setKey('countupPaused', true)
			}
		} else if (nextPartInstance) {
			playoutState.setKey('expectedNextPartId', nextPartInstance.part._id)
		}
		if (playoutState.getKey('countupPaused')) {
			await ensureCountupHoldPiece(context, nextPartInstance, config)
		}
		if (config.casparcg.hypercomposed) {
			// Arm the on-air part's dormant preview piece with the actual next
			// part's look media — follows re-nexts and crosses segment boundaries.
			await armIdleLookPreviewForNext(context, config)
			// Arm the dormant headline-hold when the actual next part is the
			// intro — only that headline holds its last frame; re-nexts disarm.
			await armLastHeadlineHoldForNext(context)
		}
		if (config.visionMixer.type !== VisionMixerDevice.VMix) return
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
	countupFirstTakePartInstanceId?: string
	countupLastTakeAt?: number
	countupLastTakePartInstanceId?: string
	countupExactCorrectedPartInstanceId?: string
	/** Latched by `manuallySelected` onSetAsNext — holds `gfx/logo-counter` for the rest of the show. */
	countupPaused?: boolean
	/** Underlying Part id of the last auto-selected natural next — a manual selection differing from it breaks order. */
	expectedNextPartId?: string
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
 * Arm the nexted part with the countup hold piece (`playing:false` at priority 4)
 * unless it already carries one (e.g. a Core-continued infinite copy). The piece
 * stays dormant while the part is next and pauses the loop the instant the part
 * is taken — the producer stays paused because every later nexted part is armed
 * the same way while the flag is set.
 */
async function ensureCountupHoldPiece(
	context: Pick<IOnSetAsNextContext, 'getPieceInstances' | 'insertPiece'> & ICommonContext,
	partInstance: IBlueprintPartInstance | undefined,
	studioConfig: StudioConfig
): Promise<void> {
	if (!partInstance) return
	const nextPieces = await context.getPieceInstances('next')
	if (nextPieces.some((instance) => instance.piece.externalId?.endsWith(COUNTUP_HOLD_EXTERNAL_ID_SUFFIX))) return
	await context.insertPiece('next', createCountupHoldPiece(context, partInstance.part.externalId, studioConfig))
}

/**
 * Insert the vMix `RECORDING { on: true }` piece into 'next' unless it already
 * carries one (e.g. a Core-continued infinite). Shared by `onTake` (the part
 * being taken) and `onSetAsNext` (the part being armed while next).
 */
async function ensureVmixRecordingPiece(
	context: Pick<IOnSetAsNextContext, 'getPieceInstances' | 'insertPiece' | 'removePieceInstances'>,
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
	if (durationMs === undefined) {
		// The deadline was withdrawn (e.g. ingest edit removed the part duration) —
		// clear obsolete end instructions while preserving the recording-on
		// instruction itself; the recording then ends on deactivation as before.
		const staleStopIds: string[] = []
		let staleFiniteCopyId: string | undefined
		for (const instance of nextPieces) {
			if (instance.piece.sourceLayerId !== (SourceLayer.VmixRecording as string)) continue
			if (instance.piece.externalId === 'outro_vmix_recording_stop') staleStopIds.push(instance._id)
			else if ((instance.piece.enable as { duration?: number })?.duration !== undefined)
				staleFiniteCopyId = instance._id
		}
		if (staleStopIds.length) await context.removePieceInstances('next', staleStopIds)
		if (staleFiniteCopyId) {
			await context.removePieceInstances('next', [staleFiniteCopyId])
			await context.insertPiece('next', createVmixRecordingPiece())
		}
		return
	}
	// Reconcile, not just presence-check: the part clock can change after arming
	// (ingest refresh rewrites expectedDuration on the same instance), and a stale
	// instruction would still end the recording at the old deadline.
	const desiredStopStart = vmixRecordingStopStartMs(durationMs)
	let endIsCorrect = false
	const staleStopIds: string[] = []
	let staleFiniteCopyId: string | undefined
	for (const instance of nextPieces) {
		if (instance.piece.sourceLayerId !== (SourceLayer.VmixRecording as string)) continue
		if (instance.piece.externalId === 'outro_vmix_recording_stop') {
			if ((instance.piece.enable as { start?: number })?.start === desiredStopStart) endIsCorrect = true
			else staleStopIds.push(instance._id)
		} else if ((instance.piece.enable as { duration?: number })?.duration !== undefined) {
			if ((instance.piece.enable as { duration?: number }).duration === durationMs) endIsCorrect = true
			else staleFiniteCopyId = instance._id
		}
	}
	if (staleStopIds.length) await context.removePieceInstances('next', staleStopIds)
	if (staleFiniteCopyId) {
		// The finite copy IS the recording-on instruction — replacing it re-arms both.
		await context.removePieceInstances('next', [staleFiniteCopyId])
		await context.insertPiece('next', createVmixRecordingPiece(durationMs))
		return
	}
	if (!endIsCorrect) await context.insertPiece('next', createVmixRecordingStopPiece(durationMs))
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
	return pieceInstances.some((instance) => {
		// The generated piece identity is authoritative: `Outro |` / `Intro |` carry
		// the piece-type classification. The filename regex is only a fallback for
		// pieces that predate typed identities — an explicitly typed Intro using an
		// outro-looking filename must not arm an outro recording stop.
		if (instance.piece.name?.startsWith('Outro |')) return true
		if (instance.piece.name?.startsWith('Intro |')) return false
		return (instance.piece.content?.timelineObjects ?? []).some((obj) => {
			const file = (obj.content as { file?: unknown }).file
			return (
				obj.layer === (CasparCGLayers.CasparCGPgmIntroPlayer as string) &&
				typeof file === 'string' &&
				isOutroVideoFile(file)
			)
		})
	})
		? expectedDuration
		: undefined
}
