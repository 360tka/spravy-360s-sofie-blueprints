import { describe, expect, it } from 'vitest'

import { LookaheadMode, TSR } from '@sofie-automation/blueprints-integration'

import { applyConfig } from '../base/studio/applyConfig/index.js'
import { getCasparCGMappings, getHypercomposedChannels } from '../base/studio/applyConfig/mappings/casparcg.js'
import {
	BgChannelLayers,
	LedChannelLayers,
	PgmChannelLayers,
} from '../base/studio/applyConfig/mappings/casparcgLayers.js'
import { StudioConfig, VisionMixerDevice } from '../base/studio/helpers/config.js'
import { CasparCGLayers } from '../base/studio/layers.js'

const baseStudioConfig: StudioConfig = {
	previewRenderer: '',
	casparcgLatency: 0,
	casparcgMediaFolder: 'c:/casparcg/sofie-demo-media',
	ingestMediaFolder: 'c:/casparcg/sofie-demo-media',
	httpProxyBaseUrl: 'http://localhost:8080/package',
	visionMixer: {
		type: VisionMixerDevice.VMix,
		host: '127.0.0.1',
		port: 8099,
		deviceId: 'vmix0',
	},
	audioMixer: {
		host: 'localhost',
		port: 1176,
		deviceId: 'sisyfos0',
	},
	casparcg: {
		host: 'localhost',
		port: 5250,
	},
	sisyfosSources: {},
	vmixSources: {},
	vmixProgram: { cameraInput: 1, lookAInput: 2, lookBInput: 3, cleanGfxInput: 4, bedAInput: 5, bedCInput: 6 },
}

function getMappingOptions(layer: CasparCGLayers, studioConfig: StudioConfig = baseStudioConfig) {
	const mappings = getCasparCGMappings({ studio: studioConfig })
	const mapping = mappings[layer]
	if (!mapping || mapping.options.mappingType !== TSR.MappingCasparCGType.Layer) {
		throw new Error(`Expected CasparCG layer mapping for ${layer}`)
	}
	return mapping.options
}

describe('casparcgMappings', () => {
	it('defaults hypercomposed channels to the vMix layout (LED=1, BG A=2, BG B=3, clean-GFX PGM=4) when the settings bag is absent', () => {
		expect(getHypercomposedChannels({ studio: baseStudioConfig })).toEqual({
			ledChannel: 1,
			pgmChannel: 4,
			bgChannelA: 2,
			bgChannelB: 3,
		})
	})

	it('defaults to the vMix layout when the hypercomposed bag is empty', () => {
		expect(
			getHypercomposedChannels({
				studio: { ...baseStudioConfig, casparcg: { ...baseStudioConfig.casparcg, hypercomposed: {} } },
			})
		).toEqual({ ledChannel: 1, pgmChannel: 4, bgChannelA: 2, bgChannelB: 3 })
	})

	it('uses configured hypercomposed channels when present', () => {
		const overrideConfig: StudioConfig = {
			...baseStudioConfig,
			casparcg: {
				...baseStudioConfig.casparcg,
				hypercomposed: {
					ledChannel: 4,
					pgmChannel: 5,
					bgChannelA: 6,
					bgChannelB: 7,
				},
			},
		}

		expect(getHypercomposedChannels({ studio: overrideConfig })).toEqual({
			ledChannel: 4,
			pgmChannel: 5,
			bgChannelA: 6,
			bgChannelB: 7,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGClipPlayer1, overrideConfig).channel).toBe(4)
		expect(getMappingOptions(CasparCGLayers.CasparCGGraphicsLogo, overrideConfig).channel).toBe(5)
		expect(getMappingOptions(CasparCGLayers.CasparCGClipPlayer2, overrideConfig).channel).toBe(6)
		expect(getMappingOptions(CasparCGLayers.CasparCGClipPlayer2B, overrideConfig).channel).toBe(7)
	})

	it('corrects identical LED and PGM channels to a distinct set', () => {
		expect(
			getHypercomposedChannels({
				studio: {
					...baseStudioConfig,
					casparcg: {
						...baseStudioConfig.casparcg,
						hypercomposed: {
							ledChannel: 3,
							pgmChannel: 3,
						},
					},
				},
			})
		).toEqual({
			ledChannel: 3,
			pgmChannel: 4,
			bgChannelA: 2,
			bgChannelB: 5,
		})
	})

	it('routes LED stack (graphics, primary clip) to channel 1', () => {
		expect(getMappingOptions(CasparCGLayers.CasparCGClipPlayer1)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 1,
			layer: LedChannelLayers.ClipPlayer,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGGraphicsLowerThird)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 1,
			layer: LedChannelLayers.GraphicsLowerThird,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGGraphicsLogo)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 4,
			layer: PgmChannelLayers.GraphicsLogo,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmIntroPlayer)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 4,
			layer: PgmChannelLayers.IntroOverlay,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGAudioBed)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 1,
			layer: LedChannelLayers.AudioBed,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGAudioBedPgm)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 4,
			layer: PgmChannelLayers.AudioBed,
		})
	})

	it('routes the clean-GFX PGM channel (logo, intro overlay, headline L3D) to channel 4', () => {
		expect(PgmChannelLayers.IntroOverlay).toBeGreaterThan(PgmChannelLayers.GraphicsLogo)
		expect(getMappingOptions(CasparCGLayers.CasparCGGraphicsHeadline)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 4,
			layer: PgmChannelLayers.GraphicsLowerThird,
		})
	})

	it('maps no Caspar program-switch layers (vMix owns routes, wipes and the camera)', () => {
		const mappings = getCasparCGMappings({ studio: baseStudioConfig })
		const retired = [
			'casparcg_pgm_route_a',
			'casparcg_pgm_route',
			'casparcg_effects_player_pgm',
			'casparcg_effects_player_pgm_sjv',
			'casparcg_effects_player_pgm_sport',
			'casparcg_effects_player_pgm_pocasie',
			'casparcg_pgm_camera_ingest',
			'casparcg_debug_label_cam_ingest',
		]
		for (const layer of retired) {
			expect(mappings[layer]).toBeUndefined()
		}
	})

	it('routes look A compose stack to BG channel 2', () => {
		expect(getMappingOptions(CasparCGLayers.CasparCGLookBgLoop)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 2,
			layer: BgChannelLayers.BgLoop,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGClipPlayer2)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 2,
			layer: BgChannelLayers.ClipPlayer,
		})
		expect(BgChannelLayers.ClipPlayer).toBeGreaterThan(BgChannelLayers.BgLoop)
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmCamera)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 2,
			layer: BgChannelLayers.Camera,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmIluPlayer)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 2,
			layer: BgChannelLayers.IluPlayer,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmDoubleBoxLoop)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 2,
			layer: BgChannelLayers.DoubleBoxLoop,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGGraphicsInsideIlu)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 2,
			layer: BgChannelLayers.InsideIluGraphics,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGGraphicsPgmLowerThird)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 2,
			layer: BgChannelLayers.GraphicsLowerThird,
		})
	})

	it('routes look B compose stack to BG channel 3 with the same relative layers', () => {
		expect(getMappingOptions(CasparCGLayers.CasparCGLookBgLoopB)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 3,
			layer: BgChannelLayers.BgLoop,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGClipPlayer2B)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 3,
			layer: BgChannelLayers.ClipPlayer,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmCameraB)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 3,
			layer: BgChannelLayers.Camera,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmIluPlayerB)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 3,
			layer: BgChannelLayers.IluPlayer,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmDoubleBoxLoopB)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 3,
			layer: BgChannelLayers.DoubleBoxLoop,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGGraphicsInsideIluB)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 3,
			layer: BgChannelLayers.InsideIluGraphics,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGGraphicsPgmLowerThirdB)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 3,
			layer: BgChannelLayers.GraphicsLowerThird,
		})
	})

	it('routes ILU player above clip player on LED channel so FILL does not affect bg loop', () => {
		expect(getMappingOptions(CasparCGLayers.CasparCGIluPlayer)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 1,
			layer: LedChannelLayers.IluPlayer,
		})
		expect(LedChannelLayers.IluPlayer).toBeGreaterThan(LedChannelLayers.ClipPlayer)
		expect(LedChannelLayers.IluPlayer).toBeLessThan(LedChannelLayers.GraphicsTicker)
	})

	it('stacks DoubleBox story ILU above CAM on the look', () => {
		expect(BgChannelLayers.IluPlayer).toBeGreaterThan(BgChannelLayers.Camera)
		expect(BgChannelLayers.InsideIluGraphics).toBeGreaterThan(BgChannelLayers.IluPlayer)
		expect(BgChannelLayers.DoubleBoxLoop).toBeGreaterThan(BgChannelLayers.InsideIluGraphics)
		expect(PgmChannelLayers.IluPlayer).toBeGreaterThan(PgmChannelLayers.Camera)
	})

	it('keeps HTML graphics layers distinct from clip player layer on LED channel', () => {
		const clipPlayerLayer = getMappingOptions(CasparCGLayers.CasparCGClipPlayer1).layer
		const iluPlayerLayer = getMappingOptions(CasparCGLayers.CasparCGIluPlayer).layer
		const gfxLayers = [
			getMappingOptions(CasparCGLayers.CasparCGGraphicsTicker).layer,
			getMappingOptions(CasparCGLayers.CasparCGGraphicsLowerThird).layer,
			getMappingOptions(CasparCGLayers.CasparCGGraphicsStrap).layer,
		]

		expect(iluPlayerLayer).not.toBe(clipPlayerLayer)
		for (const layer of gfxLayers) {
			expect(layer).not.toBe(clipPlayerLayer)
			expect(layer).not.toBe(iluPlayerLayer)
		}
	})

	it('preloads look compose media on the idle channel only (next part, distance 1)', () => {
		const mappings = getCasparCGMappings({ studio: baseStudioConfig })
		// Clip / ILU / cam PRELOAD with depth+distance 1: the immediate
		// next part LOADBGs paused onto the idle channel so the Take hot-PLAY is an
		// instant promote (no cold decode → no bg_loop blink on hard cuts). The
		// search must never reach past the next part — a deeper same-channel part
		// would arm the live layer's background (the old deep-PRELOAD failure).
		const preloaded = [
			CasparCGLayers.CasparCGClipPlayer2,
			CasparCGLayers.CasparCGClipPlayer2B,
			CasparCGLayers.CasparCGPgmIluPlayer,
			CasparCGLayers.CasparCGPgmIluPlayerB,
			CasparCGLayers.CasparCGPgmCamera,
			CasparCGLayers.CasparCGPgmCameraB,
		]
		for (const layer of preloaded) {
			expect(mappings[layer]?.lookahead).toBe(LookaheadMode.PRELOAD)
			expect(mappings[layer]?.lookaheadDepth).toBe(1)
			expect(mappings[layer]?.lookaheadMaxSearchDistance).toBe(1)
		}
		// LED ilu player preloads too: ilu-zaver arms while ZAVER is Next (weather cover).
		expect(mappings[CasparCGLayers.CasparCGIluPlayer]?.lookahead).toBe(LookaheadMode.PRELOAD)
		expect(mappings[CasparCGLayers.CasparCGIluPlayer]?.lookaheadMaxSearchDistance).toBe(1)
		// LED bg_loop + pod stay NONE: TSR Caspar demotes a same-layer lookahead (WHEN_CLEAR) to
		// LOADBG, and its 0.1 priority would beat the pre-show baseline — the LED would stay black.
		for (const layer of [CasparCGLayers.CasparCGClipPlayer1, CasparCGLayers.CasparCGLedPodHeadline]) {
			expect(mappings[layer]?.lookahead).toBe(LookaheadMode.NONE)
		}
		// db_loop is phase-locked from baseline (opacity only) — a LOADBG'd copy must never be promoted.
		expect(mappings[CasparCGLayers.CasparCGPgmDoubleBoxLoop]?.lookahead).toBe(LookaheadMode.NONE)
		expect(mappings[CasparCGLayers.CasparCGPgmDoubleBoxLoopB]?.lookahead).toBe(LookaheadMode.NONE)
		// Sticky bg_loop underlay stays NONE.
		expect(mappings[CasparCGLayers.CasparCGLookBgLoop]?.lookahead).toBe(LookaheadMode.NONE)
		expect(mappings[CasparCGLayers.CasparCGLookBgLoopB]?.lookahead).toBe(LookaheadMode.NONE)
		expect(mappings[CasparCGLayers.CasparCGGraphicsLogo]?.lookahead).toBe(LookaheadMode.NONE)
		expect(mappings[CasparCGLayers.CasparCGGraphicsInsideIlu]?.lookahead).toBe(LookaheadMode.NONE)
		expect(mappings[CasparCGLayers.CasparCGGraphicsInsideIluB]?.lookahead).toBe(LookaheadMode.NONE)
		expect(mappings[CasparCGLayers.CasparCGGraphicsPgmLowerThird]?.lookahead).toBe(LookaheadMode.NONE)
		expect(mappings[CasparCGLayers.CasparCGGraphicsPgmLowerThirdB]?.lookahead).toBe(LookaheadMode.NONE)
	})

	it('configures the CasparCG device at 1080p5000 (fps: 50) so casparcg-state time2Frames is correct', () => {
		// TSR defaults Caspar device fps to 25; a 50fps channel would then halve every
		// ms→frame conversion (seek / keyframes land at half time). `applyConfig` must carry fps: 50 on the playout device.
		const result = applyConfig({} as never, baseStudioConfig, {} as never)
		const caspar = result.playoutDevices.casparcg0
		expect(caspar.options.type).toBe(TSR.DeviceType.CASPARCG)
		expect((caspar.options as { options: { fps?: number } }).options.fps).toBe(50)
	})

	it('routes 360° sekúnd logo-bug to PGM (not LED, not BG look)', () => {
		expect(getMappingOptions(CasparCGLayers.CasparCGGraphicsLogo)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 4,
			layer: PgmChannelLayers.GraphicsLogo,
		})
	})
})
