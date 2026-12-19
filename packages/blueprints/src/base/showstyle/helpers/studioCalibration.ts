import { IBlueprintPiece, IBlueprintPieceInstance, PieceLifespan, TSR } from '@sofie-automation/blueprints-integration'

import { literal } from '../../../common/util.js'
import { PGM_FULLSCREEN_CAMERA_FILL } from '../../studio/applyConfig/mappings/casparcgLayers.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { StudioConfig } from '../../studio/helpers/config.js'
import { CasparCGLayers, VMixLayers } from '../../studio/layers.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { isOutroVideoFile } from './clips.js'
import { vmixLayerTransformFromFill } from './pgmCamera.js'
import { getVmixCameraInput, getVmixLookFeedInput } from './visionMixer.js'

/**
 * Caspar PLAY path (no extension) for the pre-first-Take LED calibration frame.
 * Disk: `assets/testframe.png` in the studio CasparCG media folder.
 */
export const LED_TEST_FRAME_FILE = 'assets/testframe'

/**
 * Caspar PLAY path for the calibration DoubleBox frame — same file the show
 * DoubleBox pieces play (the `db_loop` alpha loop).
 */
export const CALIBRATION_FRAME_FILE = 'loops/db_loop'

export interface ResolvedRehearsalCalibration {
	/** Caspar file for the LED test frame; undefined = layer disabled. */
	ledTestFrameFile: string | undefined
	/** Caspar file for the look-B calibration frame; undefined = layer disabled. */
	lookFrameFile: string | undefined
	/** Rehearsal camera under the look-B feed. */
	cameraOnLookB: boolean
}

/** Studio `rehearsalCalibration` with defaults applied (defaults = historical behaviour). */
export function resolveRehearsalCalibration(config?: StudioConfig): ResolvedRehearsalCalibration {
	const raw = config?.rehearsalCalibration
	if (raw?.enabled === false) return { ledTestFrameFile: undefined, lookFrameFile: undefined, cameraOnLookB: false }
	const file = (value: string | undefined, fallback: string) => {
		const trimmed = (value ?? fallback).trim()
		return trimmed === '' ? undefined : trimmed
	}
	return {
		ledTestFrameFile: file(raw?.ledTestFrameFile, LED_TEST_FRAME_FILE),
		lookFrameFile: file(raw?.lookFrameFile, CALIBRATION_FRAME_FILE),
		cameraOnLookB: raw?.cameraOnLookB !== false,
	}
}

/**
 * OutOnRundownEnd EMPTYs on the calibration layers so the baseline testframe /
 * look-B db_loop dies with the first Take, whichever part is taken first.
 * Emitted into every part — the spare calibration layers (LED 114, BG B 119)
 * are never touched by show pieces, so these clears cannot fight them.
 */
export function createStudioCalibrationClearPiece(
	partExternalId: string,
	config?: StudioConfig
): IBlueprintPiece | undefined {
	const calibration = resolveRehearsalCalibration(config)
	const calibrationLayers: CasparCGLayers[] = []
	if (calibration.ledTestFrameFile) calibrationLayers.push(CasparCGLayers.CasparCGLedTestframe)
	if (calibration.lookFrameFile) calibrationLayers.push(CasparCGLayers.CasparCGLookCalibFrame)
	// vMix feed mode: the pre-first-Take calibration camera is look-B input layer 1 (DoubleBox FILL).
	// The baseline INPUT object is priority 0 while:1, so the first Take on slot B
	// wins by being a piece — but a first Take on slot A would leave the calibration framing alive
	// on B (and B is the baseline program input). Re-assert the static baseline
	// layers {1: cam fullscreen, 2: feed} at priority 0: same layers, camera back to fullscreen.
	const calibrationInputObjects: TimelineBlueprintExt[] = []
	const feedB = config ? getVmixLookFeedInput(config, 'B') : 0
	const cameraInput = config ? getVmixCameraInput(config) : 0
	if (calibration.cameraOnLookB && feedB > 0 && cameraInput > 0) {
		calibrationInputObjects.push(
			literal<TimelineBlueprintExt<TSR.TimelineContentVMixInput>>({
				id: '',
				enable: { while: 1 },
				layer: VMixLayers.VMixLookInputB,
				priority: 0,
				content: {
					deviceType: TSR.DeviceType.VMIX,
					type: TSR.TimelineContentTypeVMix.INPUT,
					layers: {
						1: { input: cameraInput, ...vmixLayerTransformFromFill(PGM_FULLSCREEN_CAMERA_FILL) },
						2: { input: feedB },
					},
				},
			})
		)
	}
	// Nothing calibrated (disabled / all layers off): nothing to clear.
	if (!calibrationLayers.length && !calibrationInputObjects.length) return undefined
	return literal<IBlueprintPiece>({
		enable: { start: 0 },
		externalId: `${partExternalId}_calibration_clear`,
		name: 'Studio calibration clear',
		lifespan: PieceLifespan.OutOnRundownEnd,
		sourceLayerId: SourceLayer.StudioCalibrationClear,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.StudioCalibrationClear),
		content: {
			timelineObjects: [
				...calibrationLayers.map((layer) =>
					literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
						id: '',
						enable: { while: 1 },
						layer,
						priority: 2,
						content: {
							deviceType: TSR.DeviceType.CASPARCG,
							type: TSR.TimelineContentTypeCasparCg.MEDIA,
							file: 'EMPTY',
						},
					})
				),
				...calibrationInputObjects,
			],
		},
	})
}

/**
 * vMix `RECORDING { on: true }` — inserted into the taken part by `onTake` on
 * the first on-air Take (skipped in rehearsal), and armed into every nexted
 * part by `onSetAsNext` once the show is on air. Auto-next transitions never
 * call `onTake`, so arming at set-next time is what keeps recording alive
 * across them regardless of whether Core continues the previous copy as an
 * infinite — each copy dies at its part boundary while the next one starts at
 * the same instant. The last one leaves the timeline at outro end /
 * deactivate and emits STOP_RECORDING, so one show is one recording.
 */
export function createVmixRecordingPiece(durationMs?: number): IBlueprintPiece {
	return literal<IBlueprintPiece>({
		enable: { start: 0, ...(durationMs !== undefined ? { duration: durationMs } : {}) },
		externalId: 'first_take_vmix_recording',
		name: 'vMix recording',
		lifespan: PieceLifespan.OutOnRundownEnd,
		sourceLayerId: SourceLayer.VmixRecording,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.VmixRecording),
		content: {
			timelineObjects: [
				literal<TimelineBlueprintExt<TSR.TimelineContentVMixRecording>>({
					id: '',
					enable: { while: 1 },
					layer: VMixLayers.VMixRecording,
					priority: 1,
					content: {
						deviceType: TSR.DeviceType.VMIX,
						type: TSR.TimelineContentTypeVMix.RECORDING,
						on: true,
					},
				}),
			],
		},
	})
}

/**
 * vMix `RECORDING { on: false }` scheduled at the outro's expected end. When a
 * recording copy is already armed in the part (e.g. a Core-continued infinite
 * that `updatePieceInstance` refuses to touch), this priority-2 OFF object wins
 * the layer at `startMs` and emits STOP_RECORDING without mutating the existing
 * piece. OutOnRundownEnd so a stray copy cannot re-enable recording afterwards.
 */
// Two frames before expectedDuration so the piece still lands inside the
// part when auto-next would cut at exactly that instant. Shared with the
// reconcile path, which must recognize the factory's output as correct.
export function vmixRecordingStopStartMs(startMs: number): number {
	return Math.max(0, startMs - 40)
}

export function createVmixRecordingStopPiece(startMs: number): IBlueprintPiece {
	return literal<IBlueprintPiece>({
		enable: { start: vmixRecordingStopStartMs(startMs) },
		externalId: 'outro_vmix_recording_stop',
		name: 'vMix recording stop',
		lifespan: PieceLifespan.OutOnRundownEnd,
		sourceLayerId: SourceLayer.VmixRecording,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.VmixRecording),
		content: {
			timelineObjects: [
				literal<TimelineBlueprintExt<TSR.TimelineContentVMixRecording>>({
					id: '',
					enable: { while: 1 },
					layer: VMixLayers.VMixRecording,
					priority: 2,
					content: {
						deviceType: TSR.DeviceType.VMIX,
						type: TSR.TimelineContentTypeVMix.RECORDING,
						on: false,
					},
				}),
			],
		},
	})
}

/** True when any piece instance carries the outro identity — typed piece names
 * authoritative, filename regex only for pre-typed pieces. Shared by the arming
 * hooks and the ingest-sync reconciliation so classification cannot diverge. */
export function pieceInstancesHaveOutro(pieceInstances: IBlueprintPieceInstance[]): boolean {
	return pieceInstances.some((instance) => {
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
}

/**
 * Plan the recording-end reconciliation for one part instance, pure: which
 * piece instances to remove, update in place, or insert so the armed instruction
 * matches the part's current outro deadline. Corrections are in-place `enable`
 * updates wherever possible — never remove-and-reinsert — because vMix is
 * stateful: replacing the recording-on copy of a part whose stop already fired
 * would start a *new* recording and split what should be one file. Withdrawal
 * (`undefined`) strips the deadline in place and drops the one-shot OFF pieces,
 * preserving the recording-on instruction itself. Pure so both the async arming
 * hooks and the synchronous ingest-sync hook can execute the same plan.
 */
export function planVmixRecordingDeadlineReconcile(
	pieceInstances: IBlueprintPieceInstance[],
	durationMs: number | undefined
): {
	removeIds: string[]
	updatePieces: { id: string; enable: IBlueprintPiece['enable'] }[]
	insertPieces: IBlueprintPiece[]
} {
	const recordingPieces = pieceInstances.filter(
		(instance) => instance.piece.sourceLayerId === (SourceLayer.VmixRecording as string)
	)
	const stops = recordingPieces.filter((instance) => instance.piece.externalId === 'outro_vmix_recording_stop')
	const copies = recordingPieces.filter((instance) => instance.piece.externalId !== 'outro_vmix_recording_stop')
	const removeIds: string[] = []
	const updatePieces: { id: string; enable: IBlueprintPiece['enable'] }[] = []
	const insertPieces: IBlueprintPiece[] = []

	if (durationMs === undefined) {
		// Withdrawal: one-shot OFF pieces are now meaningless — they would end a
		// recording that should run until deactivation.
		removeIds.push(...stops.map((instance) => instance._id))
		for (const copy of copies) {
			const enable = copy.piece.enable as { start?: number; duration?: number }
			if (enable?.duration === undefined) continue
			// Only Core-CONTINUED copies have their enable owned by the continuation
			// logic — an original instance is still blueprint-controlled, so it keeps
			// piece identity through in-place updates. Continued copies are already
			// unbounded, which is exactly the withdrawn state.
			if (copy.infinite && (copy.infinite.fromPreviousPart || copy.infinite.fromPreviousPlayhead)) continue
			const { duration: _dropped, ...rest } = enable
			updatePieces.push({ id: copy._id, enable: { start: 0, ...rest } })
		}
		return { removeIds, updatePieces, insertPieces }
	}

	const desiredStopStart = vmixRecordingStopStartMs(durationMs)
	let endIsCorrect = false
	const staleStopIds: string[] = []
	let staleCopy: IBlueprintPieceInstance | undefined
	for (const stop of stops) {
		if ((stop.piece.enable as { start?: number })?.start === desiredStopStart) endIsCorrect = true
		else staleStopIds.push(stop._id)
	}
	for (const copy of copies) {
		const enable = copy.piece.enable as { duration?: number } | undefined
		if (enable?.duration === undefined) continue
		// Only Core-CONTINUED copies cannot be corrected in place — their deadline
		// stays owned by the inserted OFF one-shot. Originals are blueprint-controlled.
		if (copy.infinite && (copy.infinite.fromPreviousPart || copy.infinite.fromPreviousPlayhead)) continue
		if (enable.duration === durationMs) endIsCorrect = true
		else if (!staleCopy) staleCopy = copy
	}
	// Correct the first stale stop in place; duplicates are removed outright.
	if (staleStopIds.length) {
		updatePieces.push({ id: staleStopIds[0], enable: { start: desiredStopStart } })
		removeIds.push(...staleStopIds.slice(1))
		endIsCorrect = true
	}
	if (staleCopy) {
		updatePieces.push({
			id: staleCopy._id,
			enable: { ...(staleCopy.piece.enable as object), duration: durationMs } as IBlueprintPiece['enable'],
		})
		endIsCorrect = true
	}
	// Only an OFF one-shot is ever inserted here — safe even on a part currently
	// on air. Inserting recording-ON stays with the arming hooks exclusively.
	if (!endIsCorrect) insertPieces.push(createVmixRecordingStopPiece(durationMs))
	return { removeIds, updatePieces, insertPieces }
}
