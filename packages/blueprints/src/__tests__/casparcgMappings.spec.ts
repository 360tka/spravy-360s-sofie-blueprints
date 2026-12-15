import { describe, expect, it } from 'vitest'

import { LookaheadMode, TSR } from '@sofie-automation/blueprints-integration'

import { applyConfig } from '../base/studio/applyConfig/index.js'
import { getCasparCGMappings, getHypercomposedChannels } from '../base/studio/applyConfig/mappings/casparcg.js'
import {
	BgChannelLayers,
	CamIngestChannelLayers,
	LedChannelLayers,
	PgmChannelLayers,
} from '../base/studio/applyConfig/mappings/casparcgLayers.js'
import { SourceType, StudioConfig, VisionMixerDevice } from '../base/studio/helpers/config.js'
import { CasparCGLayers } from '../base/studio/layers.js'

const baseStudioConfig: StudioConfig = {
	previewRenderer: '',
	casparcgLatency: 0,
	casparcgMediaFolder: 'c:/casparcg/sofie-demo-media',
	ingestMediaFolder: 'c:/casparcg/sofie-demo-media',
	httpProxyBaseUrl: 'http://localhost:8080/package',
	visionMixer: {
		type: VisionMixerDevice.Atem,
		host: '127.0.0.1',
		port: 9910,
		deviceId: 'atem0',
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
	atemOutputs: {},
	atemSources: {
		camera1: { input: 1, type: SourceType.Camera },
	},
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
	it('defaults hypercomposed channels to LED=1, PGM=2, BG A=3, BG B=4, CAM ingest=5', () => {
		expect(getHypercomposedChannels({ studio: baseStudioConfig })).toEqual({
			ledChannel: 1,
			pgmChannel: 2,
			bgChannelA: 3,
			bgChannelB: 4,
			camIngestChannel: 5,
		})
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
					camIngestChannel: 8,
				},
			},
		}

		expect(getHypercomposedChannels({ studio: overrideConfig })).toEqual({
			ledChannel: 4,
			pgmChannel: 5,
			bgChannelA: 6,
			bgChannelB: 7,
			camIngestChannel: 8,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGClipPlayer1, overrideConfig).channel).toBe(4)
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmRoute, overrideConfig).channel).toBe(5)
		expect(getMappingOptions(CasparCGLayers.CasparCGClipPlayer2, overrideConfig).channel).toBe(6)
		expect(getMappingOptions(CasparCGLayers.CasparCGClipPlayer2B, overrideConfig).channel).toBe(7)
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmCameraIngest, overrideConfig).channel).toBe(8)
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
			bgChannelA: 5,
			bgChannelB: 6,
			camIngestChannel: 7,
		})
	})

	it('routes LED stack (graphics, preview, primary clip) to channel 1', () => {
		expect(getMappingOptions(CasparCGLayers.CasparCGClipPlayer1)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 1,
			layer: LedChannelLayers.ClipPlayer,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGClipPlayerPreview)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 1,
			layer: LedChannelLayers.ClipPreview,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGGraphicsLowerThird)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 1,
			layer: LedChannelLayers.GraphicsLowerThird,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGGraphicsLogo)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 2,
			layer: PgmChannelLayers.GraphicsLogo,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGEffectsPlayer)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 1,
			layer: LedChannelLayers.EffectsPlayer,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmEffectsPlayer)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 2,
			layer: PgmChannelLayers.EffectsPlayer,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmIntroPlayer)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 2,
			layer: PgmChannelLayers.IntroOverlay,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGAudioBed)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 1,
			layer: LedChannelLayers.AudioBed,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGAudioBedPgm)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 2,
			layer: PgmChannelLayers.AudioBed,
		})
	})

	it('routes PGM bus to channel 2 (dual always-live routes + logo above wipe)', () => {
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmRouteA)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 2,
			layer: PgmChannelLayers.RouteA,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmRoute)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 2,
			layer: PgmChannelLayers.RouteB,
		})
		expect(PgmChannelLayers.RouteB).toBeGreaterThan(PgmChannelLayers.RouteA)
		expect(PgmChannelLayers.GraphicsLogo).toBeGreaterThan(PgmChannelLayers.RouteB)
		expect(PgmChannelLayers.IntroOverlay).toBeGreaterThan(PgmChannelLayers.GraphicsLogo)
		expect(getMappingOptions(CasparCGLayers.CasparCGGraphicsHeadline)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 2,
			layer: PgmChannelLayers.GraphicsLowerThird,
		})
	})

	it('routes CAM ingest helper to channel 5 (sole DeckLink/dshow open)', () => {
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmCameraIngest)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 5,
			layer: CamIngestChannelLayers.Camera,
		})
	})

	it('routes look A compose stack to BG channel 3', () => {
		expect(getMappingOptions(CasparCGLayers.CasparCGLookBgLoop)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 3,
			layer: BgChannelLayers.BgLoop,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGClipPlayer2)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 3,
			layer: BgChannelLayers.ClipPlayer,
		})
		expect(BgChannelLayers.ClipPlayer).toBeGreaterThan(BgChannelLayers.BgLoop)
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmCamera)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 3,
			layer: BgChannelLayers.Camera,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmIluPlayer)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 3,
			layer: BgChannelLayers.IluPlayer,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmDoubleBoxLoop)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 3,
			layer: BgChannelLayers.DoubleBoxLoop,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGGraphicsInsideIlu)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 3,
			layer: BgChannelLayers.InsideIluGraphics,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGGraphicsPgmLowerThird)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 3,
			layer: BgChannelLayers.GraphicsLowerThird,
		})
	})

	it('routes look B compose stack to BG channel 4 with the same relative layers', () => {
		expect(getMappingOptions(CasparCGLayers.CasparCGLookBgLoopB)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 4,
			layer: BgChannelLayers.BgLoop,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGClipPlayer2B)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 4,
			layer: BgChannelLayers.ClipPlayer,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmCameraB)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 4,
			layer: BgChannelLayers.Camera,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmIluPlayerB)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 4,
			layer: BgChannelLayers.IluPlayer,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmDoubleBoxLoopB)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 4,
			layer: BgChannelLayers.DoubleBoxLoop,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGGraphicsInsideIluB)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 4,
			layer: BgChannelLayers.InsideIluGraphics,
		})
		expect(getMappingOptions(CasparCGLayers.CasparCGGraphicsPgmLowerThirdB)).toEqual({
			mappingType: TSR.MappingCasparCGType.Layer,
			channel: 4,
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
		// Clip / ILU / cam / db_loop PRELOAD with depth+distance 1: the immediate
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
			CasparCGLayers.CasparCGPgmDoubleBoxLoop,
			CasparCGLayers.CasparCGPgmDoubleBoxLoopB,
		]
		for (const layer of preloaded) {
			expect(mappings[layer]?.lookahead).toBe(LookaheadMode.PRELOAD)
			expect(mappings[layer]?.lookaheadDepth).toBe(1)
			expect(mappings[layer]?.lookaheadMaxSearchDistance).toBe(1)
		}
		// LED ilu player preloads too: ilu-zaver arms while ZAVER is Next (weather cover).
		expect(mappings[CasparCGLayers.CasparCGIluPlayer]?.lookahead).toBe(LookaheadMode.PRELOAD)
		expect(mappings[CasparCGLayers.CasparCGIluPlayer]?.lookaheadMaxSearchDistance).toBe(1)
		// Sticky bg_loop underlay and native cam ingest stay NONE.
		expect(mappings[CasparCGLayers.CasparCGLookBgLoop]?.lookahead).toBe(LookaheadMode.NONE)
		expect(mappings[CasparCGLayers.CasparCGLookBgLoopB]?.lookahead).toBe(LookaheadMode.NONE)
		expect(mappings[CasparCGLayers.CasparCGPgmCameraIngest]?.lookahead).toBe(LookaheadMode.NONE)
		expect(mappings[CasparCGLayers.CasparCGPgmRoute]?.lookahead).toBe(LookaheadMode.NONE)
		expect(mappings[CasparCGLayers.CasparCGPgmEffectsPlayer]?.lookahead).toBe(LookaheadMode.PRELOAD)
		expect(mappings[CasparCGLayers.CasparCGPgmEffectsPlayer]?.lookaheadDepth).toBe(1)
		expect(mappings[CasparCGLayers.CasparCGPgmEffectsPlayer]?.lookaheadMaxSearchDistance).toBe(100)
		expect(mappings[CasparCGLayers.CasparCGPgmEffectsPlayerSjv]?.lookahead).toBe(LookaheadMode.PRELOAD)
		expect(mappings[CasparCGLayers.CasparCGPgmEffectsPlayerSport]?.lookahead).toBe(LookaheadMode.PRELOAD)
		expect(mappings[CasparCGLayers.CasparCGPgmEffectsPlayerPocasie]?.lookahead).toBe(LookaheadMode.PRELOAD)
		expect(mappings[CasparCGLayers.CasparCGGraphicsLogo]?.lookahead).toBe(LookaheadMode.NONE)
		expect(mappings[CasparCGLayers.CasparCGGraphicsInsideIlu]?.lookahead).toBe(LookaheadMode.NONE)
		expect(mappings[CasparCGLayers.CasparCGGraphicsInsideIluB]?.lookahead).toBe(LookaheadMode.NONE)
		expect(mappings[CasparCGLayers.CasparCGGraphicsPgmLowerThird]?.lookahead).toBe(LookaheadMode.NONE)
		expect(mappings[CasparCGLayers.CasparCGGraphicsPgmLowerThirdB]?.lookahead).toBe(LookaheadMode.NONE)
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmEffectsPlayer).layer).toBe(PgmChannelLayers.EffectsPlayer)
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmEffectsPlayerSjv).layer).toBe(
			PgmChannelLayers.EffectsPlayerSjv
		)
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmEffectsPlayerSport).layer).toBe(
			PgmChannelLayers.EffectsPlayerSport
		)
		expect(getMappingOptions(CasparCGLayers.CasparCGPgmEffectsPlayerPocasie).layer).toBe(
			PgmChannelLayers.EffectsPlayerPocasie
		)
		expect(PgmChannelLayers.EffectsPlayer).toBe(205)
		expect(PgmChannelLayers.EffectsPlayerSjv).toBe(206)
		expect(PgmChannelLayers.EffectsPlayerSport).toBe(207)
		expect(PgmChannelLayers.EffectsPlayerPocasie).toBe(208)
		// Distinct physical layers — PRELOAD of one wipe file must not touch another.
		const wipeLayers = [
			PgmChannelLayers.EffectsPlayer,
			PgmChannelLayers.EffectsPlayerSjv,
			PgmChannelLayers.EffectsPlayerSport,
			PgmChannelLayers.EffectsPlayerPocasie,
		]
		expect(new Set(wipeLayers).size).toBe(4)
	})

	it('dual PGM routes never lookahead (a background route:// airs stale frames on PLAY)', () => {
		const mappings = getCasparCGMappings({ studio: baseStudioConfig })
		expect(mappings[CasparCGLayers.CasparCGPgmRoute]?.lookahead).toBe(LookaheadMode.NONE)
		expect(mappings[CasparCGLayers.CasparCGPgmRouteA]?.lookahead).toBe(LookaheadMode.NONE)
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
			channel: 2,
			layer: PgmChannelLayers.GraphicsLogo,
		})
	})
})
