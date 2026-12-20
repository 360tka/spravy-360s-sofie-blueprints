import { TSR } from '@sofie-automation/blueprints-integration'

import { literal } from '../../../common/util.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { StudioConfig } from '../../studio/helpers/config.js'
import { CasparCGLayers, VMixLayers } from '../../studio/layers.js'
import { getVmixCameraInput, getVmixLookFeedInput } from './visionMixer.js'

/**
 * Clear the look camera layer (115) so fullscreen editorial (SYN/VT) / weather underlay
 * is not covered by the camera. Emitted as a Caspar EMPTY on the Look A camera layer
 * ({@link remapLookLayers} sends it to Look B when needed); `finalizeHypercomposedPart`
 * converts it into the vMix look-input camera clear.
 */
export function createLookCameraClearTimelineObject(): TimelineBlueprintExt<TSR.TimelineContentCCGMedia> {
	return literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
		id: '',
		enable: { start: 0 },
		layer: CasparCGLayers.CasparCGPgmCamera,
		priority: 1,
		content: {
			deviceType: TSR.DeviceType.CASPARCG,
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: 'EMPTY',
		},
	})
}

/** Caspar FILL (top-left origin, 0–1) → vMix layer zoom / pan (centre origin, ±2 = one screen). */
export function vmixLayerTransformFromFill(fill: TSR.Mixer['fill']): Pick<TSR.VMixLayer, 'zoom' | 'panX' | 'panY'> {
	const { x, y, xScale } = fill && 'xScale' in fill ? fill : { x: 0, y: 0, xScale: 1 }
	return {
		zoom: xScale,
		panX: 2 * (x + xScale / 2 - 0.5),
		panY: 2 * (0.5 - (y + xScale / 2)),
	}
}

/**
 * vMix owns the live camera. Look CAM is layer 1 of the look's vMix input,
 * placed from the Caspar FILL. The Caspar look channels carry no bg_loop
 * baseline.
 * With `lookAFeedInput`/`lookBFeedInput` set, the NDI look feed goes on layer 2 ABOVE the
 * camera (the look input is a composite/virtual input in vMix) — graphics key over the
 * camera through the transparent cutout. Without it the camera layers on top of the feed
 * (legacy mode). Emits on the slot's layer directly (remap-safe: B ids are not in A→B).
 * `vmixProgram.cameraInput <= 0` disables the look camera entirely (empty objects, panes
 * keep `bg_loop` — see {@link hideLookBgLoopUnderDoubleBox}).
 */
export function createVMixLookCameraTimelineObjects(
	config: StudioConfig,
	fill: TSR.Mixer['fill'],
	base: Pick<TimelineBlueprintExt, 'enable' | 'priority'> = { enable: { start: 0 }, priority: 1 },
	slot: 'A' | 'B' = 'A',
	/** Part-authored Camera input for layer 1; defaults to the studio camera. */
	authoredCameraInput?: number
): TimelineBlueprintExt[] {
	const cameraInput =
		authoredCameraInput !== undefined && authoredCameraInput > 0 ? authoredCameraInput : getVmixCameraInput(config)
	if (cameraInput <= 0) return []
	const feedInput = getVmixLookFeedInput(config, slot)
	const layers: TSR.VMixLayers = { 1: { input: cameraInput, ...vmixLayerTransformFromFill(fill) } }
	if (feedInput > 0) layers[2] = { input: feedInput }
	return [
		literal<TimelineBlueprintExt<TSR.TimelineContentVMixInput>>({
			id: '',
			...base,
			layer: slot === 'A' ? VMixLayers.VMixLookInputA : VMixLayers.VMixLookInputB,
			content: {
				deviceType: TSR.DeviceType.VMIX,
				type: TSR.TimelineContentTypeVMix.INPUT,
				layers,
			},
		}),
	]
}
