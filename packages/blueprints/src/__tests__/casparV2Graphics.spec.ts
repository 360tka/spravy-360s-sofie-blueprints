import { describe, expect, it } from 'vitest'

import { PieceLifespan, TSR } from '@sofie-automation/blueprints-integration'

import { SourceLayer } from '../base/showstyle/applyconfig/layers.js'
import { resolveWipeAirCutMs, WIPE_CUT_POINT_MS, WIPE_FRAME_MS } from '../base/showstyle/helpers/clips.js'
import { ILU_HOLD_BEFORE_EOF_MS, parseGraphicsFromObjects } from '../base/showstyle/helpers/graphics.js'
import {
	LOOK_B_LAYERS,
	LOOK_HARD_CUT_KEEPALIVE_MS,
	SAME_SLOT_WIPE_AIR_CUT_LEAD_MS,
} from '../base/showstyle/helpers/pgmLook.js'
import { VMIX_STINGER_PREVIEW_LEAD_MS, vmixOutgoingOffAirMs } from '../base/showstyle/helpers/visionMixer.js'
import { generateGfxPart } from '../base/showstyle/part-adapters/gfx.js'
import { generateParts } from '../base/showstyle/part-adapters/index.js'
import { getBaseline } from '../base/showstyle/rundown/baseline.js'
import { convertIngestData } from '../base/showstyle/sofie-editor-parsers/index.js'
import { SourceType, StudioConfig, VisionMixerDevice } from '../base/studio/helpers/config.js'
import { CasparCGLayers, VMixLayers } from '../base/studio/layers.js'
import { PartContext } from '../common/context.js'
import { GraphicObjectAttributes, ObjectType } from '../common/definitions/objects.js'
import {
	loadSmokeRundownExport,
	mockIngestContext,
	mockSegmentContext,
	smokeExportToIngestSegment,
} from './helpers/smokeRundownIngest.js'

const POCASIE_WIPE_AIR_CUT_MS = resolveWipeAirCutMs({ cutPoint: WIPE_CUT_POINT_MS }, 2500, 'wipes/wipe_pocasie')
// wipe_pocasie is capped at the file's real 2000 ms — pinned as a literal so the
// specs fail if THEMED_WIPE_ANIMATION_MS drifts back to the generic 2340/2500.
const POCASIE_WIPE_END_MS = 2000
const POCASIE_SAME_SLOT_LOOK_CUT_MS = POCASIE_WIPE_AIR_CUT_MS - SAME_SLOT_WIPE_AIR_CUT_LEAD_MS

const baseStudioConfig: StudioConfig = {
	previewRenderer: '',
	casparcgLatency: 50,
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
		hypercomposed: {
			ledChannel: 1,
			pgmChannel: 2,
			bgChannelA: 3,
			bgChannelB: 4,
		},
	},
	sisyfosSources: {},
	vmixSources: {
		camera1: { input: 1, type: SourceType.Camera },
	},
	vmixProgram: { cameraInput: 1, lookAInput: 2, lookBInput: 3, cleanGfxInput: 4, bedAInput: 5, bedCInput: 6 },
}

function mockRundownContext() {
	return {
		getStudioConfig: () => ({ studio: baseStudioConfig }),
		getShowStyleConfig: () => ({ dvePresets: {} }),
		logDebug: () => undefined,
		logInfo: () => undefined,
		logWarning: () => undefined,
		logError: () => undefined,
	} as unknown as Parameters<typeof getBaseline>[0]
}

describe('casparV2Graphics', () => {
	it('routes gfx/l3d-tema to PGM lower-third with headline data', () => {
		const result = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'tema1',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/l3d-tema',
				objectTime: 0,
				duration: 5000,
				isAdlib: false,
				attributes: {
					headline: 'R. Fico o M. Ficovi',
				},
			},
		])

		const piece = result.pieces[0]
		expect(piece?.sourceLayerId).toBe(SourceLayer.PgmLowerThird)
		expect(piece?.lifespan).toBe(PieceLifespan.WithinPart)

		const caspar = piece?.content.timelineObjects?.find(
			(obj): obj is typeof obj & { content: TSR.TimelineContentCCGTemplate } =>
				obj.content.deviceType === TSR.DeviceType.CASPARCG &&
				'type' in obj.content &&
				obj.content.type === TSR.TimelineContentTypeCasparCg.TEMPLATE
		)

		expect(caspar?.layer).toBe(CasparCGLayers.CasparCGGraphicsPgmLowerThird)
		expect(caspar?.content.name).toBe('gfx/l3d-tema')
		expect(caspar?.content.data).toEqual({ headline: 'R. Fico o M. Ficovi' })
		expect(piece?.content).toMatchObject({
			templateData: { headline: 'R. Fico o M. Ficovi' },
		})
	})

	it('maps gfx/l3d-tema title-only ingest to headline and omits title', () => {
		const result = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'tema-title',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/l3d-tema',
				objectTime: 0,
				duration: 5000,
				isAdlib: false,
				attributes: {
					title: 'R. Fico o M. Ficovi',
				},
			},
		])

		const caspar = result.pieces[0]?.content.timelineObjects?.[0]?.content as TSR.TimelineContentCCGTemplate
		expect(caspar?.data).toEqual({ headline: 'R. Fico o M. Ficovi' })
		expect(caspar?.data).not.toHaveProperty('title')
	})

	it('prefers gfx/l3d-tema headline over title when both are set', () => {
		const result = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'tema-both',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/l3d-tema',
				objectTime: 0,
				duration: 5000,
				isAdlib: false,
				attributes: {
					headline: 'Canonical headline',
					title: 'Fallback title',
				},
			},
		])

		const caspar = result.pieces[0]?.content.timelineObjects?.[0]?.content as TSR.TimelineContentCCGTemplate
		expect(caspar?.data).toEqual({ headline: 'Canonical headline' })
		expect(caspar?.data).not.toHaveProperty('title')
	})

	it('routes gfx/l3d-mod and gfx/l3d-headline with full attribute payloads', () => {
		const mod = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'mod1',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/l3d-mod',
				objectTime: 0,
				duration: 3000,
				isAdlib: false,
				attributes: { name: 'Moderátor', title: 'Anchor' },
			},
		]).pieces[0]

		const headline = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'head1',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/l3d-headline',
				objectTime: 0,
				duration: 3000,
				isAdlib: false,
				attributes: { headline: 'Breaking', subline: 'Tonight' },
			},
		]).pieces[0]

		const syn = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'syn1',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/l3d-syn',
				objectTime: 0,
				duration: 3000,
				isAdlib: false,
				attributes: { name: 'Guest', role: 'Expert' },
			},
		]).pieces[0]

		const modCaspar = mod?.content.timelineObjects?.[0]?.content as TSR.TimelineContentCCGTemplate
		const headCaspar = headline?.content.timelineObjects?.[0]?.content as TSR.TimelineContentCCGTemplate
		const synCaspar = syn?.content.timelineObjects?.[0]

		expect(modCaspar.data).toEqual({ name: 'Moderátor', title: 'Anchor' })
		expect(headCaspar.data).toEqual({ headline: 'Breaking', subline: 'Tonight' })
		expect(mod?.sourceLayerId).toBe(SourceLayer.PgmLowerThird)
		expect(headline?.sourceLayerId).toBe(SourceLayer.PgmLowerThird)
		expect(syn?.sourceLayerId).toBe(SourceLayer.PgmLowerThird)
		expect(mod?.content.timelineObjects?.[0]?.layer).toBe(CasparCGLayers.CasparCGGraphicsHeadline)
		expect(headline?.content.timelineObjects?.[0]?.layer).toBe(CasparCGLayers.CasparCGGraphicsHeadline)
		expect(synCaspar?.layer).toBe(CasparCGLayers.CasparCGGraphicsPgmLowerThird)
		expect((synCaspar?.content as TSR.TimelineContentCCGTemplate).data).toEqual({
			name: 'Guest',
			title: 'Expert',
		})
	})

	it('normalizes mixed-case L3D clipNames and maps retired predstavovak to l3d-syn', () => {
		const piece = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'pred-mixed',
				objectType: ObjectType.Graphic,
				clipName: 'GFX/L3D-Predstavovak',
				objectTime: 0,
				duration: 3000,
				isAdlib: false,
				attributes: { headline: 'Gabi', subline: 'moderátorka' },
			},
		]).pieces[0]

		const caspar = piece?.content.timelineObjects?.[0]?.content as TSR.TimelineContentCCGTemplate
		expect(caspar?.name).toBe('gfx/l3d-syn')
		expect(caspar?.data).toEqual({ name: 'Gabi', title: 'moderátorka' })
		expect(caspar?.data).not.toHaveProperty('headline')
		expect(caspar?.data).not.toHaveProperty('subline')
	})

	it('defaults l3d-sport kicker to ŠPORT when missing', () => {
		const piece = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'sport1',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/l3d-sport',
				objectTime: 0,
				duration: 3000,
				isAdlib: false,
				attributes: { headline: 'Slovan' },
			},
		]).pieces[0]

		const caspar = piece?.content.timelineObjects?.[0]?.content as TSR.TimelineContentCCGTemplate
		expect(caspar?.data).toEqual({ headline: 'Slovan', kicker: 'ŠPORT' })
	})

	it('routes gfx/source to its own PGM SRC layer with source field only', () => {
		const piece = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'src1',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/source',
				objectTime: 0,
				duration: 3000,
				isAdlib: false,
				attributes: { source: 'TASR', sourceEnabled: false },
			},
		]).pieces[0]

		expect(piece?.sourceLayerId).toBe(SourceLayer.PgmSource)
		expect(piece?.content.timelineObjects?.[0]?.layer).toBe(CasparCGLayers.CasparCGGraphicsPgmSource)
		const caspar = piece?.content.timelineObjects?.[0]?.content as TSR.TimelineContentCCGTemplate
		expect(caspar?.name).toBe('gfx/source')
		expect(caspar?.data).toEqual({ source: 'TASR' })
	})

	it('routes gfx/subtitles to the fixed clean-GFX layer with valid cues and opening text only', () => {
		const piece = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'sub1',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/subtitles',
				objectTime: 0,
				duration: 3000,
				isAdlib: false,
				attributes: {
					text: ' Dobrý deň. ',
					source: 'TASR',
					cues: JSON.stringify([
						{ start: 0, end: 1500, text: 'Dobrý deň.' },
						{ start: 2000, end: 1000, text: 'zlý čas' },
						{ start: 0, end: 1, text: ' ' },
					]),
				},
			},
		]).pieces[0]

		expect(piece?.sourceLayerId).toBe(SourceLayer.PgmSubtitles)
		expect(piece?.content.timelineObjects?.[0]?.layer).toBe(CasparCGLayers.CasparCGGraphicsSubtitles)
		const caspar = piece?.content.timelineObjects?.[0]?.content as TSR.TimelineContentCCGTemplate
		expect(caspar?.name).toBe('gfx/subtitles')
		expect(caspar?.data).toEqual({
			text: 'Dobrý deň.',
			cues: JSON.stringify([{ start: 0, end: 1500, text: 'Dobrý deň.' }]),
		})
	})

	it('keeps SRC and L3D-T on separate source + Caspar layers so both air together', () => {
		const pieces = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'src1',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/source',
				objectTime: 0,
				duration: 3000,
				isAdlib: false,
				attributes: { source: 'TASR' },
			},
			{
				id: 'l3dt',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/l3d-tema',
				objectTime: 0,
				duration: 3000,
				isAdlib: false,
				attributes: { headline: 'Téma' },
			},
		]).pieces
		const src = pieces.find((p) => p.externalId?.includes('src1') || p.name?.includes('TASR'))
		const tema = pieces.find((p) => p !== src)
		expect(src?.sourceLayerId).toBe(SourceLayer.PgmSource)
		expect(tema?.sourceLayerId).toBe(SourceLayer.PgmLowerThird)
		expect(src?.sourceLayerId).not.toBe(tema?.sourceLayerId)
		expect(src?.content.timelineObjects?.[0]?.layer).not.toBe(tema?.content.timelineObjects?.[0]?.layer)
	})

	it('passes sourcePrefix to gfx/source only when the Zdroj prefix toggle is off', () => {
		const data = (attributes: Record<string, unknown>) => {
			const piece = parseGraphicsFromObjects(baseStudioConfig, [
				{
					id: 'src-prefix',
					objectType: ObjectType.Graphic,
					clipName: 'gfx/source',
					objectTime: 0,
					duration: 3000,
					isAdlib: false,
					attributes: { source: 'TASR', ...attributes },
				},
			]).pieces[0]
			return (piece?.content.timelineObjects?.[0]?.content as TSR.TimelineContentCCGTemplate)?.data
		}
		expect(data({ sourcePrefix: false })).toEqual({ source: 'TASR', sourcePrefix: false })
		expect(data({ sourcePrefix: 'false' })).toEqual({ source: 'TASR', sourcePrefix: false })
		// On, or absent on pieces made before the toggle: the template default (prefix on) applies.
		expect(data({ sourcePrefix: true })).toEqual({ source: 'TASR' })
		expect(data({})).toEqual({ source: 'TASR' })
		expect(data({ sourcePrefix: '' })).toEqual({ source: 'TASR' })
		expect(data({ sourcePrefix: '1' })).toEqual({ source: 'TASR' })
	})

	it('passes insideIlu to gfx/source when the DoubleBox window toggle is on', () => {
		const piece = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'src-ilu',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/source',
				objectTime: 0,
				duration: 3000,
				isAdlib: false,
				attributes: { source: 'TASR', insideIlu: true },
			},
		]).pieces[0]

		expect(piece?.content.timelineObjects?.[0]?.layer).toBe(CasparCGLayers.CasparCGGraphicsInsideIlu)
		const caspar = piece?.content.timelineObjects?.[0]?.content as TSR.TimelineContentCCGTemplate
		expect(caspar?.data).toEqual({ source: 'TASR', insideIlu: true })
	})

	it('routes legacy gfx/fullscreen to PGM clip player like weather HTML', () => {
		const piece = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'fs1',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/fullscreen',
				objectTime: 0,
				duration: 5000,
				isAdlib: false,
				attributes: { url: 'https://example.com/image.png' },
			},
		]).pieces[0]

		expect(piece?.sourceLayerId).toBe(SourceLayer.GFX)
		const template = piece?.content.timelineObjects?.find(
			(obj) =>
				obj.content.deviceType === TSR.DeviceType.CASPARCG &&
				'type' in obj.content &&
				obj.content.type === TSR.TimelineContentTypeCasparCg.TEMPLATE
		)
		expect(template?.layer).toBe(CasparCGLayers.CasparCGClipPlayer2)
		const caspar = template?.content as TSR.TimelineContentCCGTemplate
		expect(caspar?.name).toBe('gfx/fullscreen')
		expect(caspar?.useStopCommand).toBe(true)
		expect(piece?.content.timelineObjects?.some((obj) => obj.content.deviceType === TSR.DeviceType.VMIX)).toBe(true)
	})

	it('routes mixed-case gfx/l3d-syn to PGM lower-third', () => {
		const syn = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'syn-mixed',
				objectType: ObjectType.Graphic,
				clipName: 'GFX/L3D-Syn',
				objectTime: 0,
				duration: 3000,
				isAdlib: false,
				attributes: { name: 'Guest', role: 'Expert' },
			},
		]).pieces[0]

		expect(syn?.content.timelineObjects?.[0]?.layer).toBe(CasparCGLayers.CasparCGGraphicsPgmLowerThird)
	})

	it('routes whitespace-padded L3D clipNames to PgmLowerThird', () => {
		const syn = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'syn-padded',
				objectType: ObjectType.Graphic,
				clipName: '  gfx/l3d-syn  ',
				objectTime: 0,
				duration: 3000,
				isAdlib: false,
				attributes: { name: 'Guest', role: 'Expert' },
			},
		]).pieces[0]

		expect(syn?.sourceLayerId).toBe(SourceLayer.PgmLowerThird)
		expect(syn?.content.timelineObjects?.[0]?.layer).toBe(CasparCGLayers.CasparCGGraphicsPgmLowerThird)
		const caspar = syn?.content.timelineObjects?.[0]?.content as TSR.TimelineContentCCGTemplate
		expect(caspar?.name).toBe('gfx/l3d-syn')
	})

	it('turns gfx/logo-bug into the countup reveal piece, never the plain template', () => {
		const context = new PartContext(mockSegmentContext(), 'part-db-1')
		const result = parseGraphicsFromObjects(
			baseStudioConfig,
			[
				{
					id: 'logo1',
					objectType: ObjectType.Graphic,
					clipName: 'gfx/logo-bug',
					objectTime: 0,
					duration: 0,
					isAdlib: false,
					attributes: {},
				},
			],
			context
		)

		const piece = result.pieces[0]
		expect(piece?.externalId).toBe('logo1_countup_reveal')
		expect(piece?.sourceLayerId).toBe(SourceLayer.Logo)
		expect(piece?.lifespan).toBe(PieceLifespan.OutOnRundownEnd)

		const caspar = piece?.content.timelineObjects?.[0]
		expect(caspar?.layer).toBe(CasparCGLayers.CasparCGGraphicsLogo)
		expect((caspar?.content as TSR.TimelineContentCCGTemplate).name).toBe('gfx/logo-counter')
		expect(
			result.pieces.some((p) =>
				(p.content.timelineObjects ?? []).some(
					(obj) => (obj.content as TSR.TimelineContentCCGTemplate).name === 'gfx/logo-bug'
				)
			)
		).toBe(false)
	})

	it('keeps gfx/ilu-zaver on LED through Outro (OutOnRundownEnd)', () => {
		const piece = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'zaver-ilu',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/ilu-zaver',
				objectTime: 0,
				duration: 19000,
				isAdlib: false,
				attributes: { iluFile: 'clips/ILU AVIZO SAKOVA.mp4', sourceDuration: 12340 },
			},
		]).pieces[0]

		expect(piece?.sourceLayerId).toBe(SourceLayer.LowerThird)
		expect(piece?.lifespan).toBe(PieceLifespan.OutOnRundownEnd)
		// Duration must not end the piece early — hold until Take / OutOnRundownEnd.
		expect(piece?.enable).toEqual({ start: 0 })
		expect(piece?.content.timelineObjects?.[0]?.layer).toBe(CasparCGLayers.CasparCGIluPlayer)
		expect(piece?.content.timelineObjects?.[0]?.content).toMatchObject({
			loop: false,
			length: 12340 - ILU_HOLD_BEFORE_EOF_MS,
		})
	})

	it('does not play any countup media from baseline (template starts on first DoubleBox Take)', () => {
		const baseline = getBaseline(mockRundownContext())
		const countup = baseline.timelineObjects?.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGGraphicsLogo &&
				obj.content.deviceType === TSR.DeviceType.CASPARCG &&
				'type' in obj.content &&
				obj.content.type === TSR.TimelineContentTypeCasparCg.MEDIA &&
				(obj.content as { file?: string }).file === 'assets/countup'
		)
		expect(countup).toBeUndefined()
	})

	it('plays bg_loop + pod_headline on the LED from the baseline only before the first Take', () => {
		const timeline = getBaseline(mockRundownContext()).timelineObjects ?? []
		for (const [layer, file] of [
			[CasparCGLayers.CasparCGClipPlayer1, 'loops/bg_loop'],
			[CasparCGLayers.CasparCGLedPodHeadline, 'assets/pod_headline'],
		] as const) {
			const objs = timeline.filter((obj) => obj.layer === layer)
			// Pre-show dress only — after the first Take the editorial pieces own the layer.
			expect(objs).toHaveLength(1)
			expect(objs[0].enable).toEqual({ while: '.before_first_part' })
			expect(objs[0].content).toMatchObject({ type: TSR.TimelineContentTypeCasparCg.MEDIA, file, loop: true })
		}
	})

	it('does not start gfx/logo-bug HTML in rundown baseline', () => {
		const baseline = getBaseline(mockRundownContext())
		const logo = baseline.timelineObjects?.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGGraphicsLogo &&
				obj.content.deviceType === TSR.DeviceType.CASPARCG &&
				'type' in obj.content &&
				obj.content.type === TSR.TimelineContentTypeCasparCg.TEMPLATE
		)

		expect(logo).toBeUndefined()
	})

	it('baseline has no look-channel bg_loop, phase-locks db_loop, and emits no Caspar routes/CAM/wipes', () => {
		const baseline = getBaseline(mockRundownContext())
		const timeline = baseline.timelineObjects ?? []
		const lookALoop = timeline.find((obj) => obj.layer === CasparCGLayers.CasparCGLookBgLoop)
		const lookBLoop = timeline.find((obj) => obj.layer === CasparCGLayers.CasparCGLookBgLoopB)
		const pgmClip2 = timeline.find((obj) => obj.layer === CasparCGLayers.CasparCGClipPlayer2)

		expect(pgmClip2).toBeUndefined()
		// Every on-screen element comes from an editorial piece: no baseline bg_loop on the looks
		// (the LED pre-first-Take dress is covered above).
		expect(lookALoop).toBeUndefined()
		expect(lookBLoop).toBeUndefined()
		// Phase-locked db_loop runs on both slots at opacity 0.
		for (const layer of [CasparCGLayers.CasparCGPgmDoubleBoxLoop, CasparCGLayers.CasparCGPgmDoubleBoxLoopB]) {
			expect(timeline.find((obj) => obj.layer === layer)?.content).toMatchObject({
				file: 'loops/db_loop',
				loop: true,
				mixer: { opacity: 0 },
			})
		}
		// vMix owns program switching, the camera and the stingers.
		const caspar = new Set<string>(Object.values<string>(CasparCGLayers))
		const retiredLayers = new Set([
			'casparcg_pgm_route_a',
			'casparcg_pgm_route',
			'casparcg_pgm_camera_ingest',
			'casparcg_effects_player_pgm',
			'casparcg_effects_player_pgm_sjv',
			'casparcg_effects_player_pgm_sport',
			'casparcg_effects_player_pgm_pocasie',
		])
		for (const retired of retiredLayers) expect(caspar.has(retired)).toBe(false)
		expect(timeline.some((obj) => retiredLayers.has(String(obj.layer)))).toBe(false)
		expect(timeline.some((obj) => ((obj.content as { file?: string }).file ?? '').startsWith('route://'))).toBe(
			false
		)
		expect(timeline.some((obj) => obj.layer === VMixLayers.VMixMeProgram)).toBe(true)
	})

	it('excludes internal pieceName from Caspar data and templateData', () => {
		const result = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'tema1',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/l3d-tema',
				objectTime: 0,
				duration: 5000,
				isAdlib: false,
				attributes: {
					headline: 'Test headline',
					pieceName: 'Topic label',
				},
			},
		])

		const piece = result.pieces[0]
		const caspar = piece?.content.timelineObjects?.[0]?.content as TSR.TimelineContentCCGTemplate

		expect(caspar.data).toEqual({ headline: 'Test headline' })
		expect(caspar.useStopCommand).toBe(true)
		expect(piece?.content).toMatchObject({
			templateData: { headline: 'Test headline' },
		})
	})

	it('maps l3d-odporucanie to gfx/l3d-odporucanie Caspar template on disk', () => {
		const result = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'odp1',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/l3d-odporucanie',
				objectTime: 0,
				duration: 5000,
				isAdlib: false,
				attributes: {
					headline: 'Sledujte na www.360tka.sk',
				},
			},
		])

		const caspar = result.pieces[0]?.content.timelineObjects?.[0]
		expect((caspar?.content as TSR.TimelineContentCCGTemplate).name).toBe('gfx/l3d-odporucanie')
		expect((caspar?.content as TSR.TimelineContentCCGTemplate).data).toEqual({
			headline: 'Sledujte na www.360tka.sk',
		})
	})

	it('plays gfx/pocasie HTML over assets/bg_pocasie on ILU layer (bg_loop stays under on clip layer)', () => {
		const result = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'wx1',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/pocasie',
				objectTime: 0,
				duration: 10000,
				isAdlib: false,
				attributes: {},
			},
		])

		const timeline = result.pieces[0]?.content.timelineObjects ?? []
		const bg = timeline.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGPgmIluPlayer &&
				(obj.content as TSR.TimelineContentCCGMedia).type === TSR.TimelineContentTypeCasparCg.MEDIA
		)
		const html = timeline.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGGraphicsPgmLowerThird &&
				(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
		)

		expect((bg?.content as TSR.TimelineContentCCGMedia).file).toBe('assets/bg_pocasie')
		expect((bg?.content as TSR.TimelineContentCCGMedia).loop).toBe(true)
		expect((html?.content as TSR.TimelineContentCCGTemplate).name).toBe('gfx/pocasie')
		expect((html?.content as TSR.TimelineContentCCGTemplate).useStopCommand).toBe(true)
	})

	it('smoke weather part keeps bg_pocasie on Full look ILU and clears CAM', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-weather')
		const segment = convertIngestData(mockIngestContext, ingest)
		const weatherPart = segment.parts[0]
		expect(weatherPart).toBeDefined()
		if (!weatherPart) return

		const partContext = new PartContext(mockSegmentContext(), weatherPart.payload.externalId)
		const result = generateGfxPart(partContext, weatherPart as never, 'B')
		expect(result.part.autoNext).toBe(false)

		const timeline = result.pieces.flatMap((piece) => piece.content.timelineObjects ?? [])

		const bg = timeline.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGPgmIluPlayerB &&
				(obj.content as TSR.TimelineContentCCGMedia).type === TSR.TimelineContentTypeCasparCg.MEDIA &&
				(obj.content as TSR.TimelineContentCCGMedia).file === 'assets/bg_pocasie'
		)
		expect(bg).toBeDefined()
		// Idle Full channel: LOAD/PAUSE from Take, hot PLAY at cover cut (prerollDuration
		// is Sofie lookahead only — do not bake it into enable.start).
		const bgPiece = result.pieces.find((piece) =>
			(piece.content.timelineObjects ?? []).some((obj) => obj.id === bg?.id || obj === bg)
		)
		expect(Math.max(0, bgPiece?.prerollDuration ?? 0)).toBeGreaterThan(0)
		expect(bg?.enable).toEqual({ start: 0 })
		expect((bg?.content as TSR.TimelineContentCCGMedia).playing).toBe(false)
		expect(
			(bg?.keyframes ?? []).some(
				(kf) =>
					!Array.isArray(kf.enable) &&
					kf.enable?.start === POCASIE_WIPE_AIR_CUT_MS &&
					(kf.content as { playing?: boolean } | undefined)?.playing === true
			)
		).toBe(true)
		const clearPiece = result.pieces.find((piece) => piece.externalId?.endsWith('_l3d_clear'))
		expect(clearPiece?.enable).toEqual({ start: 0 })
		expect(clearPiece?.sourceLayerId).toBe(SourceLayer.PgmLayerClear)
		// CLEAR must not inherit look preroll — EMPTY stays Take-relative.
		expect(clearPiece?.prerollDuration ?? 0).toBe(0)
		const emptyObjs = (clearPiece?.content.timelineObjects ?? []).filter(
			(obj) => (obj.content as { file?: string }).file === 'EMPTY'
		)
		expect(emptyObjs.length).toBeGreaterThanOrEqual(3)
		// vMix owns the camera: the look-B camera EMPTY becomes a look-input clear (no layers).
		expect(
			(clearPiece?.content.timelineObjects ?? []).some(
				(obj) =>
					obj.layer === VMixLayers.VMixLookInputB &&
					Object.keys((obj.content as TSR.TimelineContentVMixInput).layers ?? {}).length === 0
			)
		).toBe(true)
		const clipEmpty = emptyObjs.find((obj) => obj.layer === CasparCGLayers.CasparCGClipPlayer2B)
		// EMPTY through full sting so sport cannot flash after wipe CLEAR; bg_loop (prio 3) wins at cut.
		// Themed wipe_pocasie is shorter than the generic 2500 ms RE default (no frozen last frame).
		expect(clipEmpty?.enable).toEqual({
			start: 0,
			duration: POCASIE_WIPE_END_MS,
		})
		// Weather owns look ILU — do not EMPTY bg_pocasie on the weather Take itself.
		expect(emptyObjs.some((obj) => obj.layer === CasparCGLayers.CasparCGPgmIluPlayerB)).toBe(false)
		// Weather stack restores loops/bg_loop under bg_pocasie + GFX.
		expect(result.pieces.some((piece) => piece.externalId?.endsWith('_full_bg_loop'))).toBe(true)
		const bgLoop = timeline.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGLookBgLoopB &&
				(obj.content as TSR.TimelineContentCCGMedia).file === 'loops/bg_loop'
		)
		expect(bgLoop).toBeDefined()
		expect(bgLoop?.enable).toEqual({ start: 0 })
		// Sticky bg_loop layer — not compose MEDIA, so no LOAD/PAUSE hot-cue under the sting.
		expect((bgLoop?.content as TSR.TimelineContentCCGMedia).playing).not.toBe(false)
		expect(bgLoop?.priority).toBeGreaterThanOrEqual(3)
		expect(
			timeline.some(
				(obj) =>
					obj.layer === VMixLayers.VMixLookInputB &&
					Object.keys((obj.content as TSR.TimelineContentVMixInput).layers ?? {}).length === 0
			)
		).toBe(true)
		const weatherL3d = timeline.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGGraphicsPgmLowerThirdB &&
				(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
		)
		// wipe_pocasie: the template enters at Take so the idle-preview-armed
		// warm CEF load stays live; a real-data UPDATE on the sting's last frame
		// starts the card cascade on air.
		expect(!Array.isArray(weatherL3d?.enable) && weatherL3d?.enable.start).toBe(0)
		expect((weatherL3d?.content as TSR.TimelineContentCCGTemplate).useStopCommand).toBe(true)
		// Take object stays silent — pocasie.update() always replays, so real data
		// before the last sting frame would cascade under the cover and show
		// half-grown cards at the wipe's clear.
		expect((weatherL3d?.content as TSR.TimelineContentCCGTemplate).data).toEqual({})
		const weatherL3dReplay = timeline.find(
			(obj) =>
				obj !== weatherL3d &&
				obj.layer === CasparCGLayers.CasparCGGraphicsPgmLowerThirdB &&
				(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
		)
		// UPDATE lands on the sting's last covered frame: the vMix stinger fires
		// VMIX_STINGER_PREVIEW_LEAD_MS after Take, so last-frame boundary =
		// lead + duration − one frame.
		expect(weatherL3dReplay?.enable).toEqual({
			start: VMIX_STINGER_PREVIEW_LEAD_MS + POCASIE_WIPE_END_MS - WIPE_FRAME_MS,
		})
		const replayData = (weatherL3dReplay?.content as TSR.TimelineContentCCGTemplate).data as
			Record<string, unknown> | undefined
		expect(replayData && Object.keys(replayData).length).toBeGreaterThan(0)
		expect(replayData?._replay).toBeUndefined()
		// No incoming-slot L3D EMPTY — it would CG STOP the armed warm template.
		const l3dEmpty = emptyObjs.find((obj) => obj.layer === CasparCGLayers.CasparCGGraphicsPgmLowerThirdB)
		expect(l3dEmpty).toBeUndefined()
	})

	it('same-slot wipe_pocasie keeps weather L3D at full air cut (look MEDIA leads)', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-weather')
		const segment = convertIngestData(mockIngestContext, ingest)
		const weatherPart = segment.parts[0]
		expect(weatherPart).toBeDefined()
		if (!weatherPart) return

		// Full→Full (e.g. ŠPORT→Počasie): previous look B → same-slot lead on MEDIA only.
		const partContext = new PartContext(mockSegmentContext(), weatherPart.payload.externalId)
		const result = generateGfxPart(partContext, weatherPart as never, 'B', 'B')
		// vMix holds the outgoing look until at least the off-air point (stinger cut − feed latency + margin).
		expect(result.part.inTransition?.previousPartKeepaliveDuration).toBe(
			Math.max(
				POCASIE_SAME_SLOT_LOOK_CUT_MS,
				vmixOutgoingOffAirMs(baseStudioConfig, true, LOOK_HARD_CUT_KEEPALIVE_MS)
			)
		)

		const timeline = result.pieces.flatMap((piece) => piece.content.timelineObjects ?? [])
		const bg = timeline.find(
			(obj) =>
				obj.layer === LOOK_B_LAYERS.ilu &&
				(obj.content as TSR.TimelineContentCCGMedia).file === 'assets/bg_pocasie'
		)
		expect(bg?.enable).toEqual({ start: POCASIE_SAME_SLOT_LOOK_CUT_MS })
		expect((bg?.content as TSR.TimelineContentCCGMedia).playing).not.toBe(false)

		const weatherL3d = timeline.find(
			(obj) =>
				obj.layer === LOOK_B_LAYERS.lowerThird &&
				(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
		)
		expect(!Array.isArray(weatherL3d?.enable) && weatherL3d?.enable.start).toBe(0)
		const weatherL3dReplay = timeline.find(
			(obj) =>
				obj !== weatherL3d &&
				obj.layer === LOOK_B_LAYERS.lowerThird &&
				(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
		)
		expect(weatherL3dReplay?.enable).toEqual({
			start: VMIX_STINGER_PREVIEW_LEAD_MS + POCASIE_WIPE_END_MS - WIPE_FRAME_MS,
		})

		const clearPiece = result.pieces.find((piece) => piece.externalId?.endsWith('_l3d_clear'))
		const l3dEmpty = (clearPiece?.content.timelineObjects ?? []).find(
			(obj) => obj.layer === LOOK_B_LAYERS.lowerThird && (obj.content as { file?: string }).file === 'EMPTY'
		)
		// No incoming-slot L3D EMPTY — it would CG STOP the armed warm template.
		expect(l3dEmpty).toBeUndefined()
	})

	it('mutes kolíska beds while the outro overlay plays', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-outro')
		const segment = convertIngestData(mockIngestContext, ingest)
		const outroPart = segment.parts.find((part) =>
			part.objects.some((obj) => {
				const clip = String((obj as { clipName?: string }).clipName || '').toLowerCase()
				const file =
					typeof (obj as { attributes?: { fileName?: string } }).attributes?.fileName === 'string'
						? (obj as { attributes: { fileName: string } }).attributes.fileName.toLowerCase()
						: ''
				return clip.includes('outro') || file.includes('outro')
			})
		)
		expect(outroPart).toBeDefined()
		if (!outroPart) return

		const partContext = new PartContext(mockSegmentContext(), outroPart.payload.externalId)
		const result = generateGfxPart(partContext, outroPart as never, 'B')
		expect(result.pieces.some((piece) => piece.name === 'BG music mute (Outro)')).toBe(true)
		expect(result.pieces.some((piece) => piece.name.startsWith('Outro |'))).toBe(true)
		// Outro plays no wipe — no vMix stinger fires.
		expect(result.pieces.some((piece) => piece.sourceLayerId === (SourceLayer.PgmWipe as string))).toBe(false)

		const generated = generateParts(mockSegmentContext(), segment)
		const generatedOutro = generated.parts.find((part) => part.part.externalId === outroPart.payload.externalId)
		expect(generatedOutro?.pieces.some((piece) => piece.name === 'BG music mute (Outro)')).toBe(true)
		const bgMute = generatedOutro?.pieces.find((piece) => piece.name === 'BG music mute (Outro)')
		expect(bgMute?.lifespan).toBe(PieceLifespan.OutOnRundownEnd)
		const outroVideo = generatedOutro?.pieces.find((piece) => piece.name.startsWith('Outro |'))
		expect(outroVideo?.lifespan).toBe(PieceLifespan.OutOnRundownEnd)
		expect(
			(outroVideo?.content.timelineObjects?.[0]?.content as TSR.TimelineContentCCGMedia | undefined)?.loop
		).toBe(false)
	})

	it('decodes legacy cities JSON for gfx/pocasie template data', () => {
		const result = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'wx-cities',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/pocasie',
				objectTime: 0,
				duration: 10000,
				isAdlib: false,
				attributes: {
					cities: '[{"region":"BA","name":"Bratislava","temp":12}]',
				},
			},
		])

		const piece = result.pieces[0]
		const caspar = piece?.content.timelineObjects?.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGGraphicsPgmLowerThird &&
				(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
		)?.content as TSR.TimelineContentCCGTemplate

		expect(caspar.data).toEqual({ BA_temp: 12, BA_name: 'Bratislava' })
		expect(piece?.content).toMatchObject({
			templateData: { BA_temp: 12, BA_name: 'Bratislava' },
		})
	})

	it('falls back from condition to image for gfx/pocasie template data', () => {
		const result = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'wx-condition',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/pocasie',
				objectTime: 0,
				duration: 10000,
				isAdlib: false,
				attributes: {
					cities: '[{"region":"BA","name":"Bratislava","temp":12,"condition":"cloudy"}]',
				},
			},
		])

		const piece = result.pieces[0]
		const caspar = piece?.content.timelineObjects?.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGGraphicsPgmLowerThird &&
				(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
		)?.content as TSR.TimelineContentCCGTemplate

		expect(caspar.data).toEqual({ BA_temp: 12, BA_name: 'Bratislava', BA_img: 'cloudy' })
	})

	it('passes through flat BA_temp…BB_temp without cities JSON and aliases MM→BB', () => {
		const result = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'wx-flat',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/pocasie',
				objectTime: 0,
				duration: 10000,
				isAdlib: false,
				attributes: {
					BA_temp: '8',
					NR_temp: '7',
					MM_temp: '3',
				} as GraphicObjectAttributes,
			},
		])

		const caspar = result.pieces[0]?.content.timelineObjects?.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGGraphicsPgmLowerThird &&
				(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
		)?.content as TSR.TimelineContentCCGTemplate

		expect(caspar.data).toMatchObject({
			BA_temp: '8',
			NR_temp: '7',
			BB_temp: '3',
		})
		expect(caspar.data).not.toHaveProperty('MM_temp')
		expect(caspar.data).not.toHaveProperty('cities')
	})

	it('maps cities.region MM to BB_temp for gfx/pocasie', () => {
		const result = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'wx-mm',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/pocasie',
				objectTime: 0,
				duration: 10000,
				isAdlib: false,
				attributes: {
					cities: '[{"region":"MM","name":"B. BYSTRICA","temp":"5"}]',
				},
			},
		])

		const caspar = result.pieces[0]?.content.timelineObjects?.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGGraphicsPgmLowerThird &&
				(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
		)?.content as TSR.TimelineContentCCGTemplate

		expect(caspar.data).toMatchObject({ BB_temp: '5', BB_name: 'B. BYSTRICA' })
	})

	it('falls back to DEFAULT_POCASIE_CITIES for malformed cities JSON', () => {
		const result = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'wx-bad-json',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/pocasie',
				objectTime: 0,
				duration: 10000,
				isAdlib: false,
				attributes: {
					cities: '{not-json',
				},
			},
		])

		const caspar = result.pieces[0]?.content.timelineObjects?.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGGraphicsPgmLowerThird &&
				(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
		)?.content as TSR.TimelineContentCCGTemplate

		expect(caspar.data).toMatchObject({
			BA_temp: '4',
			BA_name: 'BRATISLAVA',
			PO_temp: '1',
			PO_name: 'PREŠOV',
		})
		expect(caspar.data).not.toHaveProperty('cities')
	})

	it('falls back to DEFAULT_POCASIE_CITIES for empty cities arrays', () => {
		const result = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'wx-empty',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/pocasie',
				objectTime: 0,
				duration: 10000,
				isAdlib: false,
				attributes: {
					cities: '[]',
				},
			},
		])

		const caspar = result.pieces[0]?.content.timelineObjects?.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGGraphicsPgmLowerThird &&
				(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
		)?.content as TSR.TimelineContentCCGTemplate

		expect(caspar.data).toMatchObject({
			BA_temp: '4',
			BA_name: 'BRATISLAVA',
		})
	})

	it('applies casparcgLatency preroll to headline ILU adlibs', () => {
		const result = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'ilu-adlib',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/headline',
				objectTime: 0,
				duration: 8000,
				isAdlib: true,
				attributes: { iluFile: 'clips/headline1.mp4' },
			},
		])

		expect(result.adLibPieces[0]?.prerollDuration).toBe(baseStudioConfig.casparcgLatency)
	})

	it('maps Rundown Editor v2 piece types to gfx clipNames and template data', () => {
		const segment = convertIngestData(
			{
				logError: () => undefined,
				logWarning: () => undefined,
			} as never,
			{
				externalId: 'seg1',
				name: 'News',
				payload: { type: 'normal', name: 'News' },
				parts: [
					{
						externalId: 'part1',
						name: 'GFX',
						payload: {
							segmentId: 'seg1',
							externalId: 'part1',
							rank: 0,
							name: 'GFX',
							type: 'GFX',
							float: false,
							script: '',
							pieces: [
								{
									id: 'piece-tema',
									objectType: 'l3d-tema',
									objectTime: 0,
									duration: 5,
									clipName: '',
									attributes: { headline: 'Test headline' },
								},
								{
									id: 'piece-mod',
									objectType: 'l3d-mod',
									objectTime: 5,
									duration: 5,
									clipName: '',
									attributes: { name: 'Anchor' },
								},
							],
						},
					},
				],
			} as never
		)

		const gfxPart = segment.parts[0]
		const objects = gfxPart?.objects ?? []

		expect(objects[0]?.clipName).toBe('gfx/l3d-tema')
		expect(objects[0]?.attributes).toMatchObject({ headline: 'Test headline' })
		expect(objects[1]?.clipName).toBe('gfx/l3d-mod')
		expect(objects[1]?.attributes).toMatchObject({ name: 'Anchor' })
	})

	it('coerces opening-segment l3d-predstavovak to gfx/l3d-mod (presenter MOD)', () => {
		const segment = convertIngestData(
			{
				logError: () => undefined,
				logWarning: () => undefined,
			} as never,
			{
				externalId: 'seg-intro',
				name: 'Intro',
				payload: { type: 'opening', name: 'Intro' },
				parts: [
					{
						externalId: 'part-intro-mod',
						name: 'Gabriela Kajtárová',
						payload: {
							segmentId: 'seg-intro',
							externalId: 'part-intro-mod',
							rank: 0,
							name: 'Gabriela Kajtárová',
							type: 'Cam',
							float: false,
							script: '',
							pieces: [
								{
									id: 'piece-mod-stale',
									objectType: 'l3d-predstavovak',
									objectTime: 0,
									duration: 5,
									clipName: '',
									attributes: { name: 'Gabriela Kajtárová', title: 'moderátorka' },
								},
							],
						},
					},
				],
			} as never
		)

		const object = segment.parts[0]?.objects[0]
		expect(object?.clipName).toBe('gfx/l3d-mod')
		expect(object?.attributes).toMatchObject({ name: 'Gabriela Kajtárová', title: 'moderátorka' })
	})

	it('coerces story-segment l3d-predstavovak to gfx/l3d-syn (retired nameplate)', () => {
		const segment = convertIngestData(
			{
				logError: () => undefined,
				logWarning: () => undefined,
			} as never,
			{
				externalId: 'seg-tema-1',
				name: 'Tema 1',
				payload: { type: 'story', name: 'Tema 1' },
				parts: [
					{
						externalId: 'part-db',
						name: 'DoubleBox',
						payload: {
							segmentId: 'seg-tema-1',
							externalId: 'part-db',
							rank: 0,
							name: 'DoubleBox',
							type: 'DoubleBox',
							float: false,
							script: '',
							pieces: [
								{
									id: 'piece-guest',
									objectType: 'l3d-predstavovak',
									objectTime: 0,
									duration: 5,
									clipName: '',
									attributes: { name: 'Peter Pellegrini', title: 'Prezident SR' },
								},
							],
						},
					},
				],
			} as never
		)

		expect(segment.parts[0]?.objects[0]?.clipName).toBe('gfx/l3d-syn')
	})

	it('normalizes generic graphic template names without gfx/ prefixes', () => {
		const segment = convertIngestData(
			{
				logError: () => undefined,
				logWarning: () => undefined,
			} as never,
			{
				externalId: 'seg-generic',
				name: 'Generic GFX',
				payload: { type: 'normal', name: 'Generic GFX' },
				parts: [
					{
						externalId: 'part-generic',
						name: 'Generic GFX',
						payload: {
							segmentId: 'seg-generic',
							externalId: 'part-generic',
							rank: 0,
							name: 'Generic GFX',
							type: 'GFX',
							float: false,
							script: '',
							pieces: [
								{
									id: 'piece-predstavovak-generic',
									objectType: 'graphic',
									objectTime: 0,
									duration: 5,
									clipName: '',
									attributes: {
										template: 'l3d-predstavovak',
										headline: 'Gabi',
										subline: 'moderátorka',
									},
								},
							],
						},
					},
				],
			} as never
		)

		const object = segment.parts[0]?.objects[0]
		expect(object?.clipName).toBe('gfx/l3d-syn')

		const piece = parseGraphicsFromObjects(baseStudioConfig, segment.parts[0]?.objects ?? []).pieces[0]
		expect(piece?.sourceLayerId).toBe(SourceLayer.PgmLowerThird)
		expect(piece?.content.timelineObjects?.[0]?.layer).toBe(CasparCGLayers.CasparCGGraphicsPgmLowerThird)

		const caspar = piece?.content.timelineObjects?.[0]?.content as TSR.TimelineContentCCGTemplate
		expect(caspar?.name).toBe('gfx/l3d-syn')
		expect(caspar?.data).toEqual({ name: 'Gabi', title: 'moderátorka', template: 'l3d-predstavovak' })
	})
})
