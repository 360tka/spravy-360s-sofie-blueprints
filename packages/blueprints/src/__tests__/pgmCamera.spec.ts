import { describe, expect, it } from 'vitest'

import { TSR } from '@sofie-automation/blueprints-integration'

import {
	createLookCameraClearTimelineObject,
	createVMixLookCameraTimelineObjects,
	vmixLayerTransformFromFill,
} from '../base/showstyle/helpers/pgmCamera.js'
import {
	PGM_DOUBLEBOX_CAMERA_FILL,
	PGM_FULLSCREEN_CAMERA_FILL,
} from '../base/studio/applyConfig/mappings/casparcgLayers.js'
import { StudioConfig } from '../base/studio/helpers/config.js'
import { CasparCGLayers, VMixLayers } from '../base/studio/layers.js'
import { baseStudioConfig } from './helpers/smokeRundownIngest.js'

function withVmixProgram(overrides: Partial<StudioConfig['vmixProgram']>): StudioConfig {
	return { ...baseStudioConfig, vmixProgram: { ...baseStudioConfig.vmixProgram, ...overrides } }
}

describe('vmixLayerTransformFromFill', () => {
	it('maps the fullscreen Caspar FILL to zoom 1 / no pan', () => {
		expect(vmixLayerTransformFromFill(PGM_FULLSCREEN_CAMERA_FILL)).toEqual({ zoom: 1, panX: 0, panY: 0 })
	})

	it('maps the DoubleBox camera FILL to a zoomed, panned vMix layer', () => {
		const transform = vmixLayerTransformFromFill(PGM_DOUBLEBOX_CAMERA_FILL)
		expect(transform.zoom).toBeCloseTo(0.8)
		expect(transform.panX).toBeCloseTo(2 * (0.2 + 0.4 - 0.5))
		expect(transform.panY).toBeCloseTo(2 * (0.5 - (0.072 + 0.4)))
	})

	it('treats a missing FILL as fullscreen', () => {
		expect(vmixLayerTransformFromFill(undefined)).toEqual({ zoom: 1, panX: 0, panY: 0 })
	})
})

describe('createVMixLookCameraTimelineObjects', () => {
	it('places the camera on layer 1 of the slot look input (no feed input: camera only)', () => {
		const [obj] = createVMixLookCameraTimelineObjects(baseStudioConfig, PGM_DOUBLEBOX_CAMERA_FILL, undefined, 'B')
		expect(obj.layer).toBe(VMixLayers.VMixLookInputB)
		expect(obj.content).toMatchObject({
			deviceType: TSR.DeviceType.VMIX,
			type: TSR.TimelineContentTypeVMix.INPUT,
			layers: { 1: { input: baseStudioConfig.vmixProgram.cameraInput } },
		})
		expect(Object.keys((obj.content as TSR.TimelineContentVMixInput).layers ?? {})).toEqual(['1'])
	})

	it('layers the NDI look feed above the camera when a feed input is configured', () => {
		const config = withVmixProgram({ lookAFeedInput: 5, lookBFeedInput: 6 })
		const [a] = createVMixLookCameraTimelineObjects(config, PGM_FULLSCREEN_CAMERA_FILL, undefined, 'A')
		const [b] = createVMixLookCameraTimelineObjects(config, PGM_FULLSCREEN_CAMERA_FILL, undefined, 'B')
		expect(a.layer).toBe(VMixLayers.VMixLookInputA)
		expect((a.content as TSR.TimelineContentVMixInput).layers?.[2]).toEqual({ input: 5 })
		expect((b.content as TSR.TimelineContentVMixInput).layers?.[2]).toEqual({ input: 6 })
	})

	it('emits nothing when cameraInput is 0 (look camera disabled)', () => {
		expect(
			createVMixLookCameraTimelineObjects(withVmixProgram({ cameraInput: 0 }), PGM_FULLSCREEN_CAMERA_FILL)
		).toEqual([])
	})
})

describe('createLookCameraClearTimelineObject', () => {
	it('is a priority-1 EMPTY on the Look A camera layer (remapped / converted to a vMix clear at finalize)', () => {
		const obj = createLookCameraClearTimelineObject()
		expect(obj.layer).toBe(CasparCGLayers.CasparCGPgmCamera)
		expect(obj.priority).toBe(1)
		expect(obj.content).toMatchObject({ file: 'EMPTY' })
	})
})
