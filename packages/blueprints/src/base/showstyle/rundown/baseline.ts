import {
	BlueprintResultBaseline,
	IShowStyleUserContext,
	OnGenerateTimelineObj,
	TimelineObjClassesCore,
	TSR,
} from '@sofie-automation/blueprints-integration'

import { literal } from '../../../common/util.js'
import {
	PGM_DOUBLEBOX_CAMERA_FILL,
	PGM_FULLSCREEN_CAMERA_FILL,
} from '../../studio/applyConfig/mappings/casparcgLayers.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { StudioConfig } from '../../studio/helpers/config.js'
import { CasparCGLayers, SisyfosLayers, VMixLayers } from '../../studio/layers.js'
import { getSisyfosBaseline } from '../helpers/audio.js'
import { createVmixMicBaselineAudioObject } from '../helpers/backgroundMusic.js'
import { DEFAULT_BG_LOOP_FILE } from '../helpers/clips.js'
import { parseConfig } from '../helpers/config.js'
import { createDebugChannelLabelTimeline } from '../helpers/debugChannelLabels.js'
import { DOUBLEBOX_LOOP_FILE } from '../helpers/doubleboxLoop.js'
import { LED_POD_HEADLINE_FILE } from '../helpers/ledPodHeadline.js'
import { toCasparPlayPath } from '../helpers/mediaPackages.js'
import { vmixLayerTransformFromFill } from '../helpers/pgmCamera.js'
import { resolveRehearsalCalibration } from '../helpers/studioCalibration.js'
import {
	getVmixCameraInput,
	getVmixCleanGfxInput,
	getVmixLookFeedInput,
	getVmixLookInput,
} from '../helpers/visionMixer.js'

// Defined in helpers/countupReveal.ts so countupReveal does not have to import
// baseline (baseline → pgmLook → countupReveal would form a module cycle).
export { PGM_COUNTUP_FILE } from '../helpers/countupReveal.js'

/** Rundown-activation baseline: LED/look underlays, calibration frames, beds, routes and mixer program/preview seeding per studio type. */
export function getBaseline(context: IShowStyleUserContext): BlueprintResultBaseline {
	const config = parseConfig(context).studio

	return {
		timelineObjects: [
			...getVMixBaseline(config),

			// Look channels stay transparent (the camera lives on the vMix look inputs) —
			// no bg_loop; both slots run a phase-locked opacity-0 db_loop (invisible,
			// structural) so DoubleBox takes reveal, never restart, the frame.
			...([CasparCGLayers.CasparCGPgmDoubleBoxLoop, CasparCGLayers.CasparCGPgmDoubleBoxLoopB] as const).map(
				(layer) =>
					literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
						id: '',
						enable: { while: 1 },
						priority: 0,
						layer,
						content: {
							deviceType: TSR.DeviceType.CASPARCG,
							type: TSR.TimelineContentTypeCasparCg.MEDIA,
							file: DOUBLEBOX_LOOP_FILE,
							loop: true,
							mixer: { opacity: 0 },
						},
					})
			),
			// Studio calibration until the first Take — rehearsal only
			// (`.rundown_rehersal` class on the core rundown_status object).
			// Killed at first Take by the per-part OutOnRundownEnd
			// EMPTY (createStudioCalibrationClearPiece). LED gets the
			// presenter-alignment test frame; the on-air look channel (B)
			// gets the DoubleBox frame so framing can be checked live on PGM.
			...getRehearsalCalibrationFrames(config),

			...getLedPreShowFrames(),

			...createDebugChannelLabelTimeline(config),

			literal<TimelineBlueprintExt<TSR.TimelineContentSisyfosChannels>>({
				id: '',
				enable: {
					while: 1,
				},
				layer: SisyfosLayers.Baseline,
				content: {
					deviceType: TSR.DeviceType.SISYFOS,
					type: TSR.TimelineContentTypeSisyfos.CHANNELS,
					overridePriority: -10,

					channels: getSisyfosBaseline(config),
				},
				priority: 0,
			}),
		],
	}
}

/**
 * LED pre-show dress (exception to the editorial rule, like calibration): the show
 * opens on headlines, so from activation until the first Take the LED runs the
 * headline `bg_loop` (110) + pod (112) instead of black on the recording. Ends with
 * `.before_first_part`; the first headline's own pieces carry the same files on.
 * Lookahead can't do this — TSR Caspar turns same-layer lookahead into LOADBG.
 */
const LED_PRE_SHOW_LAYERS: ReadonlyArray<[string, string]> = [
	[CasparCGLayers.CasparCGClipPlayer1, DEFAULT_BG_LOOP_FILE],
	[CasparCGLayers.CasparCGLedPodHeadline, toCasparPlayPath(LED_POD_HEADLINE_FILE)],
]

/**
 * `.before_first_part` drops the instant the first Take lands, but Core starts that
 * part's pieces `toPartDelay` (the part's max preroll) later — the LED went black in
 * between. During the first part only, keep the pre-show object alive under (priority
 * 0 < 1) any piece the part puts on the same layer, so the hand-over has no gap.
 * Called from `onTimelineGenerate`.
 */
export function bridgeLedPreShowIntoFirstPart(
	timeline: OnGenerateTimelineObj<TSR.TSRTimelineContent>[],
	resolvedPieces: ReadonlyArray<{ _id: string; partInstanceId: string }>,
	currentPartInstanceId: string | undefined,
	previousPartInstanceId: string | undefined
): void {
	if (!currentPartInstanceId || previousPartInstanceId) return
	const layers = new Set(LED_PRE_SHOW_LAYERS.map(([layer]) => layer))
	const partPieceIds = new Set(
		resolvedPieces.filter((p) => p.partInstanceId === currentPartInstanceId).map((p) => p._id)
	)
	const partLayers = new Set(
		timeline.filter((o) => o.pieceInstanceId && partPieceIds.has(o.pieceInstanceId)).map((o) => String(o.layer))
	)
	for (const obj of timeline) {
		const layer = String(obj.layer)
		const enable = Array.isArray(obj.enable) ? undefined : obj.enable
		if (layers.has(layer) && partLayers.has(layer) && enable?.while === PRE_SHOW_WHILE) {
			obj.enable = { while: 1 }
		}
	}
}

const PRE_SHOW_WHILE = `.${TimelineObjClassesCore.BeforeFirstPart}`

function getLedPreShowFrames(): TimelineBlueprintExt[] {
	return LED_PRE_SHOW_LAYERS.map(([layer, file]) =>
		literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
			id: '',
			enable: { while: PRE_SHOW_WHILE },
			priority: 0,
			layer,
			content: {
				deviceType: TSR.DeviceType.CASPARCG,
				type: TSR.TimelineContentTypeCasparCg.MEDIA,
				file,
				loop: true,
			},
		})
	)
}

/**
 * Rehearsal-only calibration frames (LED test frame, look-B DoubleBox frame),
 * configurable via studio `rehearsalCalibration`. Killed at the first Take by
 * the per-part OutOnRundownEnd EMPTY (createStudioCalibrationClearPiece).
 */
function getRehearsalCalibrationFrames(config: StudioConfig): TimelineBlueprintExt[] {
	const { ledTestFrameFile, lookFrameFile } = resolveRehearsalCalibration(config)
	const rehearsal = { while: `.${TimelineObjClassesCore.RundownRehearsal}` }
	const objects: TimelineBlueprintExt[] = []
	if (ledTestFrameFile) {
		objects.push(
			literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
				id: '',
				enable: rehearsal,
				priority: 0,
				layer: CasparCGLayers.CasparCGLedTestframe,
				content: {
					deviceType: TSR.DeviceType.CASPARCG,
					type: TSR.TimelineContentTypeCasparCg.MEDIA,
					file: ledTestFrameFile,
				},
			})
		)
	}
	if (lookFrameFile) {
		objects.push(
			literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
				id: '',
				enable: rehearsal,
				priority: 0,
				layer: CasparCGLayers.CasparCGLookCalibFrame,
				content: {
					deviceType: TSR.DeviceType.CASPARCG,
					type: TSR.TimelineContentTypeCasparCg.MEDIA,
					file: lookFrameFile,
					loop: true,
				},
			})
		)
	}
	return objects
}

/**
 * vMix-switched program: look B on air until the first Take and both look inputs with no camera layer so a finished CAM piece clears it.
 */
function getVMixProgramBaseline(config: StudioConfig): TimelineBlueprintExt[] {
	const lookB = getVmixLookInput(config, 'B')
	const lookInputs = [VMixLayers.VMixLookInputA, VMixLayers.VMixLookInputB] as const
	const micBaseline = createVmixMicBaselineAudioObject(config)
	return [
		literal<TimelineBlueprintExt<TSR.TimelineContentVMixProgram>>({
			id: '',
			enable: { while: 1 },
			priority: 0,
			layer: VMixLayers.VMixMeProgram,
			content: {
				deviceType: TSR.DeviceType.VMIX,
				type: TSR.TimelineContentTypeVMix.PROGRAM,
				input: lookB,
			},
		}),
		...lookInputs.flatMap((layer): TimelineBlueprintExt[] => {
			const slot = layer === VMixLayers.VMixLookInputA ? 'A' : 'B'
			const feedInput = getVmixLookFeedInput(config, slot)
			const cameraInput = getVmixCameraInput(config)
			const layers: TSR.VMixLayers = {}
			if (feedInput > 0) {
				// Static camera on layer 1 of BOTH look inputs (fullscreen at rest —
				// camera parts re-assert their own FILL) under the NDI feed on 2.
				if (cameraInput > 0) {
					layers[1] = {
						input: cameraInput,
						...vmixLayerTransformFromFill(PGM_FULLSCREEN_CAMERA_FILL),
					}
				}
				layers[2] = { input: feedInput }
			}
			const inputObject = (enable: TimelineBlueprintExt['enable'], layers: TSR.VMixLayers) =>
				literal<TimelineBlueprintExt<TSR.TimelineContentVMixInput>>({
					id: '',
					enable,
					priority: 0,
					layer,
					content: {
						deviceType: TSR.DeviceType.VMIX,
						type: TSR.TimelineContentTypeVMix.INPUT,
						layers,
					},
				})
			// Pre-first-Take calibration monoscope on the baseline on-air look (B),
			// REHEARSAL ONLY: camera UNDER the NDI feed on layer 1, framed into the
			// DoubleBox window — the rehearsal-only db_loop frame (Caspar look-B 119)
			// is inside the feed, so the frame keys the camera into the window (Cam1
			// under db_loop). Any Take that claims look B replaces this baseline
			// INPUT object, clearing the calibration layer. On air the monoscope
			// must never show on air.
			if (cameraInput > 0 && slot === 'B' && resolveRehearsalCalibration(config).cameraOnLookB) {
				const rehearsalLayers: TSR.VMixLayers = { ...layers }
				rehearsalLayers[1] = {
					input: cameraInput,
					...vmixLayerTransformFromFill(PGM_DOUBLEBOX_CAMERA_FILL),
				}
				return [
					inputObject({ while: `.${TimelineObjClassesCore.RundownRehearsal}` }, rehearsalLayers),
					inputObject({ while: `.${TimelineObjClassesCore.RundownActive}` }, layers),
				]
			}
			return [inputObject({ while: 1 }, layers)]
		}),
		// Stingers transition the Preview input — seed it with look A so the first
		// stung Take (to A — B is on air) airs the right feed even before the lead PREVIEW lands.
		literal<TimelineBlueprintExt<TSR.TimelineContentVMixPreview>>({
			id: '',
			enable: { while: 1 },
			priority: 0,
			layer: VMixLayers.VMixMePreview,
			content: {
				deviceType: TSR.DeviceType.VMIX,
				type: TSR.TimelineContentTypeVMix.PREVIEW,
				input: getVmixLookInput(config, 'A'),
			},
		}),
		// Moderator mic live at full volume — SYN / Intro / Outro ramp pieces
		// shadow this (higher priority) and the baseline restores on their end.
		...(micBaseline ? [micBaseline] : []),
	]
}

/** vMix baseline: look program/preview objects and the clean-GFX overlay (Overlay 1). */
function getVMixBaseline(config: StudioConfig): TimelineBlueprintExt[] {
	const dskInput = getVmixCleanGfxInput(config)

	return [
		...getVMixProgramBaseline(config),
		literal<TimelineBlueprintExt<TSR.TimelineContentVMixOverlay>>({
			id: '',
			enable: { while: 1 },
			priority: 0,
			layer: VMixLayers.VMixOverlayGraphics,
			content: {
				deviceType: TSR.DeviceType.VMIX,
				type: TSR.TimelineContentTypeVMix.OVERLAY,

				input: dskInput,
			},
		}),
	]
}
