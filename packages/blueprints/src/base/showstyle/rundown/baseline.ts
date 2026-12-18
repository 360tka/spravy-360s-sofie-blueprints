import {
	BlueprintResultBaseline,
	IShowStyleUserContext,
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
import { parseConfig } from '../helpers/config.js'
import { createDebugChannelLabelTimeline } from '../helpers/debugChannelLabels.js'
import { DOUBLEBOX_LOOP_FILE } from '../helpers/doubleboxLoop.js'
import { vmixLayerTransformFromFill } from '../helpers/pgmCamera.js'
import { CALIBRATION_FRAME_FILE, LED_TEST_FRAME_FILE } from '../helpers/studioCalibration.js'
import {
	getVmixCameraInput,
	getVmixCleanGfxInput,
	getVmixLookFeedInput,
	getVmixLookInput,
} from '../helpers/visionMixer.js'

/** Caspar PLAY path (no extension) for the LED background loop on clip layer 110. */
export const LED_BACKGROUND_LOOP_FILE = 'loops/bg_loop'

// Defined in helpers/countupReveal.ts so countupReveal does not have to import
// baseline (baseline → pgmLook → countupReveal would form a module cycle).
export { PGM_COUNTUP_FILE } from '../helpers/countupReveal.js'

/** Rundown-activation baseline: LED/look underlays, calibration frames, beds, routes and mixer program/preview seeding per studio type. */
export function getBaseline(context: IShowStyleUserContext): BlueprintResultBaseline {
	const config = parseConfig(context).studio

	return {
		timelineObjects: [
			...getVMixBaseline(config),

			literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
				id: '',
				enable: { while: 1 },
				priority: 0,
				layer: CasparCGLayers.CasparCGClipPlayer1,
				content: {
					deviceType: TSR.DeviceType.CASPARCG,
					type: TSR.TimelineContentTypeCasparCg.MEDIA,

					file: LED_BACKGROUND_LOOP_FILE,
					loop: true,
				},
			}),

			// Look channels stay transparent (the camera lives on the vMix look inputs) —
			// no bg_loop; instead both slots run a phase-locked opacity-0 db_loop so
			// DoubleBox takes reveal, never restart, the frame.
			// Exception — vMix without look feed inputs: there is no static camera under
			// the NDI feed on the look input, so a transparent channel shows black. Keep
			// the bg_loop underlay per slot without a feed input so an unwiped VT/VO has
			// a visible picture until its clip feed is up.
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
			...(
				[
					{ layer: CasparCGLayers.CasparCGLookBgLoop, slot: 'A' },
					{ layer: CasparCGLayers.CasparCGLookBgLoopB, slot: 'B' },
				] as const
			)
				.filter(({ slot }) => getVmixLookFeedInput(config, slot) === 0)
				.map(({ layer }) =>
					literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
						id: '',
						enable: { while: 1 },
						priority: 0,
						layer,
						content: {
							deviceType: TSR.DeviceType.CASPARCG,
							type: TSR.TimelineContentTypeCasparCg.MEDIA,
							file: LED_BACKGROUND_LOOP_FILE,
							loop: true,
						},
					})
				),
			// Studio calibration until the first Take — rehearsal only
			// (`.rundown_rehersal` class on the core rundown_status object).
			// On air the LED keeps bg_loop and look B stays
			// bg_loop. Killed at first Take by the per-part OutOnRundownEnd
			// EMPTY (createStudioCalibrationClearPiece). LED gets the
			// presenter-alignment test frame; the on-air look channel (B)
			// gets the DoubleBox frame so framing can be checked live on PGM.
			literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
				id: '',
				enable: { while: `.${TimelineObjClassesCore.RundownRehearsal}` },
				priority: 0,
				layer: CasparCGLayers.CasparCGLedTestframe,
				content: {
					deviceType: TSR.DeviceType.CASPARCG,
					type: TSR.TimelineContentTypeCasparCg.MEDIA,
					file: LED_TEST_FRAME_FILE,
				},
			}),
			literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
				id: '',
				enable: { while: `.${TimelineObjClassesCore.RundownRehearsal}` },
				priority: 0,
				layer: CasparCGLayers.CasparCGLookCalibFrame,
				content: {
					deviceType: TSR.DeviceType.CASPARCG,
					type: TSR.TimelineContentTypeCasparCg.MEDIA,
					file: CALIBRATION_FRAME_FILE,
					loop: true,
				},
			}),
			literal<TimelineBlueprintExt<TSR.TimelineContentCCGRoute>>({
				id: '',
				enable: { while: 1 },
				priority: 0,
				layer: CasparCGLayers.CasparCGClipPlayerPreview,
				content: {
					deviceType: TSR.DeviceType.CASPARCG,
					type: TSR.TimelineContentTypeCasparCg.ROUTE,

					mappedLayer: CasparCGLayers.CasparCGClipPlayer1,
					mode: 'BACKGROUND',
				},
			}),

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
			// must never show: only bg_loop until the first Take.
			if (cameraInput > 0 && slot === 'B') {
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
