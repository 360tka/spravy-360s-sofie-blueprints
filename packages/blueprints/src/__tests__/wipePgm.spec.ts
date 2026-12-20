import { beforeEach, describe, expect, it, vi } from 'vitest'

import { IBlueprintPieceType, PieceLifespan, TSR } from '@sofie-automation/blueprints-integration'

import { SourceLayer } from '../base/showstyle/applyconfig/layers.js'
import { PartProps, PartType, VOProps, VTProps } from '../base/showstyle/definitions/index.js'
import {
	resetVmixBedGenerationForTests,
	setVmixActiveBedForGeneration,
} from '../base/showstyle/helpers/backgroundMusic.js'
import { normalizeLayeredVideoFileName, resolveWipeAirCutMs } from '../base/showstyle/helpers/clips.js'
import {
	LOOK_B_LAYERS,
	LOOK_HARD_CUT_KEEPALIVE_MS,
	LOOK_HARD_CUT_OVERLAP_MS,
} from '../base/showstyle/helpers/pgmLook.js'
import { VMIX_STINGER_PREVIEW_LEAD_MS, vmixOutgoingOffAirMs } from '../base/showstyle/helpers/visionMixer.js'
import { generateParts } from '../base/showstyle/part-adapters/index.js'
import { generateLayeredVideoPart } from '../base/showstyle/part-adapters/layeredVideo.js'
import { generateVOPart } from '../base/showstyle/part-adapters/vo.js'
import { generateVTPart } from '../base/showstyle/part-adapters/vt.js'
import { convertIngestData } from '../base/showstyle/sofie-editor-parsers/index.js'
import { AudioSourceType } from '../base/studio/helpers/config.js'
import { CasparCGLayers, SisyfosLayers, VMixLayers } from '../base/studio/layers.js'
import { PartContext } from '../common/context.js'
import { ObjectType } from '../common/definitions/objects.js'
import {
	baseStudioConfig,
	loadSmokeRundownExport,
	mockIngestContext,
	mockSegmentContext,
	smokeExportToIngestSegment,
} from './helpers/smokeRundownIngest.js'

const WIPE_AIR_CUT_MS = resolveWipeAirCutMs()

/** Smoke SYN parts are hard cuts — inject a wipe for wipe-routing unit tests. */
function withWipeOnSyn(exportData: ReturnType<typeof loadSmokeRundownExport>, synExternalId?: string) {
	const ingest = smokeExportToIngestSegment(exportData, 'seg-tema-1')
	const syn =
		(synExternalId ? ingest.parts.find((part) => part.externalId === synExternalId) : undefined) ??
		ingest.parts.find((part) => {
			const payload = part.payload as { type?: string; pieces?: Array<{ objectType: string }> }
			return (
				/^(vo|syn)$/i.test(payload.type || '') ||
				(payload.pieces ?? []).some((piece) => /^(video|vo)$/i.test(piece.objectType))
			)
		})
	expect(syn, 'tema-1 should have a SYN/VO part').toBeDefined()
	if (!syn) throw new Error(`missing SYN in seg-tema-1`)

	const payload = syn.payload as {
		type: string
		pieces: Array<{
			id: string
			objectType: string
			objectTime?: number
			duration?: number
			clipName?: string
			attributes: Record<string, unknown>
		}>
	}
	if (!payload.pieces.some((p) => p.objectType.toLowerCase() === 'wipe')) {
		payload.pieces.push({
			id: `${syn.externalId}-wipe`,
			objectType: 'wipe',
			objectTime: 0,
			duration: 0,
			clipName: '',
			attributes: { fileName: 'wipes/wipe', transition: 'ILU TO SYN CLUSTER' },
		})
	}

	return { ingest, synExternalId: syn.externalId }
}

describe('wipe piece type → vMix stinger', () => {
	const exportData = loadSmokeRundownExport()

	beforeEach(() => {
		resetVmixBedGenerationForTests()
	})

	it('Full SYN wipe fires the vMix stinger onto the incoming look input', () => {
		const { ingest, synExternalId } = withWipeOnSyn(exportData)
		const segment = convertIngestData(mockIngestContext, ingest)
		const synPart = segment.parts.find((part) => part.payload.externalId === synExternalId)

		expect(synPart?.type).toBe(PartType.VO)
		const wipe = synPart?.objects.find(
			(obj) =>
				obj.objectType === ObjectType.Video && (obj.attributes as { playLayer?: string }).playLayer === 'wipe'
		)
		expect(wipe?.clipName).toBe('wipes/wipe')
		expect((wipe?.attributes as { transition?: string }).transition).toBe('ILU TO SYN CLUSTER')

		expect(synPart).toBeDefined()
		if (!synPart) return

		const partContext = new PartContext(mockSegmentContext(), synPart.payload.externalId)
		const result = generateVOPart(partContext, synPart as PartProps<VOProps>, 'B')
		const wipePiece = result.pieces.find((piece) => piece.name.startsWith('Wipe'))

		expect(wipePiece?.lifespan).toBe(PieceLifespan.WithinPart)
		expect(wipePiece?.sourceLayerId).toBe(SourceLayer.PgmWipe)
		expect(wipePiece?.outputLayerId).toBe('gfx')
		// vMix owns the stinger: no Caspar wipe overlay, no route://, no EffectsPlayer.
		const wipeObjs = wipePiece?.content.timelineObjects ?? []
		expect(wipeObjs.every((obj) => obj.content.deviceType === TSR.DeviceType.VMIX)).toBe(true)
		const stinger = wipeObjs.find((obj) => obj.layer === VMixLayers.VMixMeProgram)
		expect(stinger?.content).toMatchObject({
			type: TSR.TimelineContentTypeVMix.PROGRAM,
			input: baseStudioConfig.vmixProgram.lookBInput,
			transition: { effect: TSR.VMixTransitionType.Stinger1, duration: 2500 },
		})
		// Lead PREVIEW selects the incoming input first, then the stinger fires.
		expect(stinger?.enable).toEqual({ start: VMIX_STINGER_PREVIEW_LEAD_MS })
		expect(
			wipeObjs.find((obj) => obj.layer === VMixLayers.VMixMePreview && !Array.isArray(obj.enable))?.enable
		).toMatchObject({ start: 0 })
		expect(wipePiece?.content.ignoreMediaObjectStatus).toBe(true)
		// InTransition: Sofie must not fold wipe preroll into toPartDelay (look MEDIA late).
		expect(wipePiece?.pieceType).toBe(IBlueprintPieceType.InTransition)
		// Main VO clip must stay the story video, not the wipe.
		expect(result.pieces[0]?.name).toContain('clips/')
		expect(result.pieces[0]?.name).not.toContain('wipe')
	})

	it('warns on an unknown wipe file and keeps a finite authored seek on the idle-look hot cue', () => {
		const { ingest, synExternalId } = withWipeOnSyn(exportData)
		const syn = ingest.parts.find((part) => part.externalId === synExternalId)
		const payload = syn?.payload as { pieces: Array<{ objectType: string; attributes: Record<string, unknown> }> }
		const wipeIngest = payload.pieces.find((p) => p.objectType.toLowerCase() === 'wipe')
		if (!wipeIngest) throw new Error('missing wipe')
		wipeIngest.attributes.fileName = 'wipes/wipe_typo'
		const video = payload.pieces.find((p) => /^(video|vo)$/i.test(p.objectType))
		if (video) video.attributes.trimIn = 12
		const segment = convertIngestData(mockIngestContext, ingest)
		const synPart = segment.parts.find((part) => part.payload.externalId === synExternalId)
		if (!synPart) throw new Error('missing syn part')
		const warn = vi.fn()
		const segmentContext = { ...mockSegmentContext(), notifyUserWarning: warn } as unknown as ReturnType<
			typeof mockSegmentContext
		>
		const result = generateVOPart(
			new PartContext(segmentContext, synPart.payload.externalId),
			synPart as PartProps<VOProps>,
			'B',
			'A'
		)
		expect(warn.mock.calls[0][0]).toContain('wipes/wipe_typo')
		const seeks = result.pieces
			.flatMap((piece) => piece.content.timelineObjects ?? [])
			.filter((obj) => (obj.keyframes ?? []).length > 0)
			.map((obj) => (obj.content as TSR.TimelineContentCCGMedia).seek)
		expect(seeks).toContain(12000)
	})

	it('warns when a wipe starts after the Take or a part has a second wipe', () => {
		const run = (mutate: (pieces: Array<Record<string, unknown>>) => void) => {
			const { ingest, synExternalId } = withWipeOnSyn(exportData)
			const syn = ingest.parts.find((part) => part.externalId === synExternalId)
			const payload = syn?.payload as { pieces: Array<Record<string, unknown>> }
			mutate(payload.pieces)
			const segment = convertIngestData(mockIngestContext, ingest)
			const synPart = segment.parts.find((part) => part.payload.externalId === synExternalId)
			if (!synPart) throw new Error('missing syn part')
			const warn = vi.fn()
			const segmentContext = { ...mockSegmentContext(), notifyUserWarning: warn } as unknown as ReturnType<
				typeof mockSegmentContext
			>
			generateVOPart(
				new PartContext(segmentContext, synPart.payload.externalId),
				synPart as PartProps<VOProps>,
				'B',
				'A'
			)
			return warn.mock.calls.map((call) => String(call[0])).filter((m) => m.includes('separate Take'))
		}
		expect(run(() => {})).toHaveLength(0)
		expect(
			run((pieces) => {
				const wipe = pieces.find((p) => String(p.objectType).toLowerCase() === 'wipe')
				if (wipe) wipe.objectTime = 2000
			})
		).toHaveLength(1)
		expect(
			run((pieces) => {
				const wipe = pieces.find((p) => String(p.objectType).toLowerCase() === 'wipe')
				if (wipe) pieces.push({ ...wipe, id: 'second-wipe' })
			})
		).toHaveLength(1)
	})

	it('honours editorial wipe cutPoint from RE payload for the outgoing keepalive', () => {
		const { ingest, synExternalId } = withWipeOnSyn(exportData)
		const syn = ingest.parts.find((part) => part.externalId === synExternalId)
		expect(syn).toBeDefined()
		if (!syn) return
		const payload = syn.payload as {
			pieces: Array<{ objectType: string; attributes: Record<string, unknown> }>
		}
		const wipeIngest = payload.pieces.find((p) => p.objectType.toLowerCase() === 'wipe')
		expect(wipeIngest).toBeDefined()
		if (!wipeIngest) return
		// RE → Sofie path: cutPoint lives on attributes before convertIngestData.
		wipeIngest.attributes.cutPoint = 500

		const segment = convertIngestData(mockIngestContext, ingest)
		const synPart = segment.parts.find((part) => part.payload.externalId === synExternalId)
		expect(synPart).toBeDefined()
		if (!synPart) return

		const wipe = synPart.objects.find(
			(obj) =>
				obj.objectType === ObjectType.Video && (obj.attributes as { playLayer?: string }).playLayer === 'wipe'
		)
		expect((wipe?.attributes as { cutPoint?: number }).cutPoint).toBe(500)

		const wipePlayoutLatencyMs = 600
		const partContext = new PartContext(
			{
				...mockSegmentContext(),
				getStudioConfig: () => ({ studio: { ...baseStudioConfig, wipePlayoutLatencyMs } }),
			},
			synPart.payload.externalId
		)
		const result = generateVOPart(partContext, synPart as PartProps<VOProps>, 'B')
		const editorialAirCut = resolveWipeAirCutMs({ cutPoint: 500 }, 2500, 'wipes/wipe', wipePlayoutLatencyMs)
		expect(editorialAirCut).toBe(1120)
		expect(result.part.inTransition?.previousPartKeepaliveDuration).toBe(editorialAirCut)

		// vMix fires the stinger at a fixed lead; the cut lands inside the stinger itself.
		const stinger = result.pieces
			.flatMap((piece) => piece.content.timelineObjects ?? [])
			.find((obj) => obj.layer === VMixLayers.VMixMeProgram)
		expect(stinger?.enable).toEqual({ start: VMIX_STINGER_PREVIEW_LEAD_MS })

		const lookClip = result.pieces
			.flatMap((piece) => piece.content.timelineObjects ?? [])
			.find(
				(obj) =>
					(obj.layer === LOOK_B_LAYERS.clip || obj.layer === LOOK_B_LAYERS.camera) &&
					(obj.content as { type?: string; file?: string }).type === TSR.TimelineContentTypeCasparCg.MEDIA &&
					(obj.content as { file?: string }).file !== 'EMPTY' &&
					!(obj.content as { file?: string }).file?.startsWith('route://')
			)
		expect(lookClip).toBeDefined()
		// Idle Full channel (no previousLookSlot): LOAD from Take; vMix keeps the channel off air
		// until the stinger cut, so the clip RESUMEs at Take and is already running at the cut.
		expect(!Array.isArray(lookClip?.enable) && lookClip?.enable.start).toBe(0)
		expect((lookClip?.content as TSR.TimelineContentCCGMedia).playing).toBe(false)
		expect(
			(lookClip?.keyframes ?? []).some(
				(kf) =>
					!Array.isArray(kf.enable) &&
					kf.enable?.start === 0 &&
					(kf.content as { playing?: boolean } | undefined)?.playing === true
			)
		).toBe(true)
		// Sofie holds previous picture only for piece.postrollDuration past Take into
		// the next wipe's keepalive — reserve full sting headroom (≥ cutPoint).
		const lookClipPiece = result.pieces.find((piece) =>
			(piece.content.timelineObjects ?? []).some((obj) => obj === lookClip)
		)
		expect(lookClipPiece?.postrollDuration ?? 0).toBeGreaterThanOrEqual(2500)
	})

	it('reserves full-sting look postroll so a later wipe cutPoint > 380 ms can hold', () => {
		const { ingest, synExternalId } = withWipeOnSyn(exportData)
		const segment = convertIngestData(mockIngestContext, ingest)
		const synPart = segment.parts.find((part) => part.payload.externalId === synExternalId)
		expect(synPart).toBeDefined()
		if (!synPart) return

		const partContext = new PartContext(mockSegmentContext(), synPart.payload.externalId)
		const result = generateVOPart(partContext, synPart as PartProps<VOProps>, 'B')
		const lookPieces = result.pieces.filter((piece) =>
			(piece.content.timelineObjects ?? []).some((obj) => {
				const content = obj.content as { type?: string; file?: string }
				return (
					(obj.layer === LOOK_B_LAYERS.clip || obj.layer === LOOK_B_LAYERS.camera) &&
					content.type === TSR.TimelineContentTypeCasparCg.MEDIA &&
					content.file !== 'EMPTY' &&
					!content.file?.startsWith('route://')
				)
			})
		)
		expect(lookPieces.length).toBeGreaterThan(0)
		for (const piece of lookPieces) {
			expect(piece.postrollDuration ?? 0).toBeGreaterThanOrEqual(2500)
		}
	})

	it('keeps previous look through the wipe (no pre-sting hard cut)', () => {
		const { ingest, synExternalId } = withWipeOnSyn(exportData)
		const segment = convertIngestData(mockIngestContext, ingest)
		const synPart = segment.parts.find((part) => part.payload.externalId === synExternalId)
		expect(synPart).toBeDefined()
		if (!synPart) return

		const partContext = new PartContext(mockSegmentContext(), synPart.payload.externalId)
		const result = generateVOPart(partContext, synPart as PartProps<VOProps>, 'B')
		expect(result.part.inTransition?.previousPartKeepaliveDuration).toBe(
			vmixOutgoingOffAirMs(baseStudioConfig, true, LOOK_HARD_CUT_KEEPALIVE_MS)
		)
		expect(result.part.inTransition?.blockTakeDuration).toBe(2500 + VMIX_STINGER_PREVIEW_LEAD_MS)
		const stinger = result.pieces
			.flatMap((piece) => piece.content.timelineObjects ?? [])
			.find((obj) => obj.layer === VMixLayers.VMixMeProgram)
		expect(stinger?.enable).toEqual({ start: VMIX_STINGER_PREVIEW_LEAD_MS })
	})

	it('Full wiped story Takes LOADBG clip (no EMPTY) so baseline bg_loop cannot flash at air cut', () => {
		const { ingest, synExternalId } = withWipeOnSyn(exportData)
		const segment = convertIngestData(mockIngestContext, ingest)
		const synPart = segment.parts.find((part) => part.payload.externalId === synExternalId)
		expect(synPart).toBeDefined()
		if (!synPart) return

		const partContext = new PartContext(mockSegmentContext(), synPart.payload.externalId)
		// previousLookSlot A = DoubleBox→Full cross-slot wipe (real transition that used to EMPTY clip).
		const result = generateVOPart(partContext, synPart as PartProps<VOProps>, 'B', 'A')
		expect(result.part.autoNext).toBe(false)
		const clearPiece = result.pieces.find((piece) => piece.externalId?.endsWith('_l3d_clear'))
		const clipEmpty = clearPiece?.content.timelineObjects?.find(
			(obj) => obj.layer === LOOK_B_LAYERS.clip && (obj.content as { file?: string }).file === 'EMPTY'
		)
		expect(clipEmpty, 'story DB→Full wipe must not EMPTY clip (evicts LOADBG → bg_loop flash)').toBeUndefined()
		const lookClip = result.pieces
			.flatMap((piece) => piece.content.timelineObjects ?? [])
			.find(
				(obj) =>
					obj.layer === LOOK_B_LAYERS.clip &&
					(obj.content as { type?: string; file?: string }).type === TSR.TimelineContentTypeCasparCg.MEDIA &&
					(obj.content as { file?: string }).file !== 'EMPTY'
			)
		expect(lookClip).toBeDefined()
		expect((lookClip?.content as TSR.TimelineContentCCGMedia).playing).toBe(false)
		expect(
			(lookClip?.keyframes ?? []).some(
				(kf) =>
					!Array.isArray(kf.enable) &&
					kf.enable?.start === 0 &&
					(kf.content as { playing?: boolean } | undefined)?.playing === true
			)
		).toBe(true)
		const voPiece = result.pieces.find((piece) => piece.sourceLayerId === (SourceLayer.VO as string))
		// Sofie must not hold editorial MEDIA until Take+lookPreroll.
		expect(voPiece?.prerollDuration ?? 0).toBeLessThan(1500)
	})

	it('prefixes bare wipe basenames with wipes/', () => {
		const { ingest, synExternalId } = withWipeOnSyn(exportData)
		const synPayload = ingest.parts.find((part) => part.externalId === synExternalId)?.payload as {
			pieces: Array<{ objectType: string; attributes: Record<string, unknown> }>
		}
		const wipePiece = synPayload.pieces.find((piece) => piece.objectType.toLowerCase() === 'wipe')
		expect(wipePiece).toBeDefined()
		if (!wipePiece) return
		wipePiece.attributes.fileName = 'wipe'

		const segment = convertIngestData(mockIngestContext, ingest)
		const synPart = segment.parts.find((part) => part.payload.externalId === synExternalId)
		expect(synPart).toBeDefined()
		if (!synPart) return

		const partContext = new PartContext(mockSegmentContext(), synPart.payload.externalId)
		const result = generateVOPart(partContext, synPart as PartProps<VOProps>, 'B')
		const generated = result.pieces.find((piece) => piece.name.startsWith('Wipe'))
		expect((generated?.content as { fileName?: string } | undefined)?.fileName).toBe('wipes/wipe')
		expect(
			generated?.content.timelineObjects?.find((obj) => obj.layer === VMixLayers.VMixMeProgram)?.content
		).toMatchObject({ transition: { effect: TSR.VMixTransitionType.Stinger1 } })
	})

	it('accepts uppercase WIPE piece type ids from ingest', () => {
		const { ingest, synExternalId } = withWipeOnSyn(exportData)
		const synPayload = ingest.parts.find((part) => part.externalId === synExternalId)?.payload as {
			pieces: Array<{ objectType: string; attributes: Record<string, unknown> }>
		}
		const wipePiece = synPayload.pieces.find((piece) => piece.objectType.toLowerCase() === 'wipe')
		expect(wipePiece).toBeDefined()
		if (!wipePiece) return
		wipePiece.objectType = 'WIPE'

		const segment = convertIngestData(mockIngestContext, ingest)
		const synPart = segment.parts.find((part) => part.payload.externalId === synExternalId)
		const wipe = synPart?.objects.find(
			(obj) =>
				obj.objectType === ObjectType.Video && (obj.attributes as { playLayer?: string }).playLayer === 'wipe'
		)

		expect(wipe?.clipName).toBe('wipes/wipe')
	})

	it('does not steal the main VT clip when wipe is listed first', () => {
		const { ingest, synExternalId } = withWipeOnSyn(exportData)
		const syn = ingest.parts.find((part) => part.externalId === synExternalId)
		expect(syn).toBeDefined()
		if (!syn) return

		const payload = syn.payload as {
			type: string
			pieces: Array<{ id: string; objectType: string; attributes: Record<string, unknown> }>
		}
		payload.type = 'VT'
		const wipeIdx = payload.pieces.findIndex((piece) => piece.objectType.toLowerCase() === 'wipe')
		const videoIdx = payload.pieces.findIndex((piece) => piece.objectType.toLowerCase() === 'video')
		expect(wipeIdx).toBeGreaterThanOrEqual(0)
		expect(videoIdx).toBeGreaterThanOrEqual(0)
		const [wipe] = payload.pieces.splice(wipeIdx, 1)
		payload.pieces.unshift(wipe)

		const segment = convertIngestData(mockIngestContext, ingest)
		const vtPart = segment.parts.find((part) => part.payload.externalId === synExternalId)
		expect(vtPart?.type).toBe(PartType.VT)
		expect((vtPart as PartProps<VTProps>)?.payload.clipProps.fileName).toMatch(/clips\//)

		if (!vtPart || vtPart.type !== PartType.VT) return
		const partContext = new PartContext(mockSegmentContext(), vtPart.payload.externalId)
		const result = generateVTPart(partContext, vtPart as PartProps<VTProps>)
		expect(result.pieces.some((piece) => piece.name.startsWith('Wipe'))).toBe(true)
		expect(
			result.pieces[0]?.content.timelineObjects?.some((obj) => obj.layer === CasparCGLayers.CasparCGClipPlayer2B)
		).toBe(true)
		// SourceLayer.VT → clear the look-B camera so the clip is not covered by the live feed.
		const timeline = result.pieces.flatMap((piece) => piece.content.timelineObjects ?? [])
		expect(
			timeline.some(
				(obj) =>
					obj.layer === VMixLayers.VMixLookInputB &&
					Object.keys((obj.content as TSR.TimelineContentVMixInput).layers ?? {}).length === 0
			)
		).toBe(true)
	})

	it('routes wipe-only GFX parts to LayeredVideo (not Invalid GFX)', () => {
		const ingest = smokeExportToIngestSegment(exportData, 'seg-tema-1')
		ingest.parts.push({
			externalId: 'part-wipe-only',
			name: 'Wipe only',
			payload: {
				segmentId: 'seg-tema-1',
				externalId: 'part-wipe-only',
				rank: 99,
				name: 'Wipe only',
				type: 'GFX',
				float: false,
				script: '',
				duration: 0,
				pieces: [
					{
						id: 'wipe-only-1',
						objectType: 'wipe',
						objectTime: 0,
						duration: 0,
						clipName: '',
						attributes: { fileName: 'wipes/360_wipe', transition: 'Test' },
					},
				],
			},
		} as (typeof ingest.parts)[number])

		const segment = convertIngestData(mockIngestContext, ingest)
		const wipeOnly = segment.parts.find((part) => part.payload.externalId === 'part-wipe-only')
		expect(wipeOnly?.type).toBe(PartType.LayeredVideo)

		if (!wipeOnly || wipeOnly.type !== PartType.LayeredVideo) return
		const partContext = new PartContext(mockSegmentContext(), wipeOnly.payload.externalId)
		const result = generateLayeredVideoPart(partContext, wipeOnly, 'B')
		const wipePiece = result.pieces.find((piece) => piece.name.startsWith('Wipe'))
		expect(wipePiece).toBeDefined()
		const l3dClear = result.pieces.find((piece) => piece.externalId?.endsWith('_l3d_clear'))
		expect(l3dClear).toBeDefined()
		expect(l3dClear?.sourceLayerId).toBe(SourceLayer.PgmLayerClear)
		const l3dEmpty = l3dClear?.content.timelineObjects?.find(
			(obj) => obj.layer === LOOK_B_LAYERS.lowerThird && (obj.content as { file?: string }).file === 'EMPTY'
		)
		// No incoming L3D: EMPTY only needs to cover the outgoing keepalive;
		// finite so an ad-lib L3D later in the part can still play.
		expect(l3dEmpty?.enable).toEqual({ start: 0, duration: WIPE_AIR_CUT_MS + LOOK_HARD_CUT_OVERLAP_MS })
		const timeline = wipePiece?.content.timelineObjects ?? []
		// vMix stinger, no Caspar overlay.
		expect(timeline.every((obj) => obj.content.deviceType === TSR.DeviceType.VMIX)).toBe(true)
		expect(timeline.find((obj) => obj.layer === VMixLayers.VMixMeProgram)?.content).toMatchObject({
			type: TSR.TimelineContentTypeVMix.PROGRAM,
			transition: { effect: TSR.VMixTransitionType.Stinger1 },
		})
	})

	it('generates ForceMute timeline for playback + host channels during wipe', () => {
		const configWithPlayback = {
			...baseStudioConfig,
			sisyfosSources: {
				playback0: { source: 10, type: AudioSourceType.Playback },
				playback1: { source: 11, type: AudioSourceType.Playback },
				host0: { source: 1, type: AudioSourceType.Host },
				guest0: { source: 2, type: AudioSourceType.Guest },
			},
		}

		const rundownId = mockSegmentContext().rundownId
		setVmixActiveBedForGeneration(rundownId, 'seg-headlines', 'HEADLINES', 0, 'A')
		setVmixActiveBedForGeneration(rundownId, 'seg-tema-1', 'TÉMA', 1)
		const { ingest, synExternalId } = withWipeOnSyn(exportData)
		const segment = convertIngestData(mockIngestContext, ingest)
		const synPart = segment.parts.find((part) => part.payload.externalId === synExternalId)
		expect(synPart).toBeDefined()
		if (!synPart) return

		const partContext = new PartContext(
			{ ...mockSegmentContext(), getStudioConfig: () => ({ studio: configWithPlayback }) },
			synPart.payload.externalId
		)
		const result = generateVOPart(partContext, synPart as PartProps<VOProps>)
		const wipePiece = result.pieces.find((piece) => piece.name.startsWith('Wipe'))
		expect(wipePiece).toBeDefined()

		const muteObj = wipePiece?.content.timelineObjects?.find((obj) => obj.layer === SisyfosLayers.ForceMute)
		expect(muteObj).toBeDefined()
		// Mute holds through the stinger tail (fires VMIX_STINGER_PREVIEW_LEAD_MS after Take).
		expect(muteObj?.enable).toEqual({ start: 0, duration: 2500 + VMIX_STINGER_PREVIEW_LEAD_MS })
		const muteContent = muteObj?.content as TSR.TimelineContentSisyfosChannels
		expect(muteContent.type).toBe(TSR.TimelineContentTypeSisyfos.CHANNELS)
		expect(muteContent.channels).toEqual([
			{ mappedLayer: 'sisyfos_source_playback0', isPgm: 0 },
			{ mappedLayer: 'sisyfos_source_playback1', isPgm: 0 },
			{ mappedLayer: 'sisyfos_source_host0', isPgm: 0 },
		])
		expect(muteContent.channels.some((ch) => ch.mappedLayer.includes('guest'))).toBe(false)
	})

	it('hard-cut PGM route pieces use only casparcgLatency (no look/wipe preroll)', () => {
		const ingest = smokeExportToIngestSegment(exportData, 'seg-tema-1')
		const syn = ingest.parts.find((part) => {
			const payload = part.payload as { type?: string; pieces?: Array<{ objectType: string }> }
			return (
				/^(vo|syn)$/i.test(payload.type || '') ||
				(payload.pieces ?? []).some((piece) => /^(video|vo)$/i.test(piece.objectType))
			)
		})
		expect(syn).toBeDefined()
		if (!syn) return
		const payload = syn.payload as { pieces: Array<{ objectType: string }> }
		payload.pieces = payload.pieces.filter((piece) => piece.objectType.toLowerCase() !== 'wipe')
		const segment = convertIngestData(mockIngestContext, ingest)
		const synPart = segment.parts.find((part) => part.payload.externalId === syn.externalId)
		expect(synPart).toBeDefined()
		if (!synPart) return
		const partContext = new PartContext(mockSegmentContext(), synPart.payload.externalId)
		const result = generateVOPart(partContext, synPart as PartProps<VOProps>, 'B')
		const routePiece = result.pieces.find((piece) => piece.sourceLayerId === (SourceLayer.PgmRoute as string))
		expect(routePiece).toBeDefined()
		// Sofie holds Take by max piece preroll — look/wipe ms here made every hard cut lag ~1.5–3s.
		expect(routePiece?.prerollDuration).toBe(baseStudioConfig.casparcgLatency)
	})
})

describe('normalizeLayeredVideoFileName', () => {
	it('preserves valid two-level demo paths', () => {
		expect(normalizeLayeredVideoFileName('wipe', 'wipes/wipe')).toBe('wipes/wipe')
		expect(normalizeLayeredVideoFileName('background', 'loops/bg_loop')).toBe('loops/bg_loop')
		expect(normalizeLayeredVideoFileName('effects', 'assets/intro_michal')).toBe('assets/intro_michal')
	})

	it('prefixes bare basenames with the playLayer subdir', () => {
		expect(normalizeLayeredVideoFileName('wipe', 'wipe')).toBe('wipes/wipe')
		expect(normalizeLayeredVideoFileName('background', 'bg_loop')).toBe('loops/bg_loop')
	})

	it('flattens nested paths to two levels', () => {
		expect(normalizeLayeredVideoFileName('wipe', 'spravy/r1/clips/nested_wipe.mov')).toBe('wipes/nested_wipe')
		expect(normalizeLayeredVideoFileName('effects', 'deep/nested/intro.mov')).toBe('assets/intro')
	})

	it('preserves themed story wipe paths for demo-assets media', () => {
		expect(normalizeLayeredVideoFileName('wipe', 'wipes/wipe_sjv')).toBe('wipes/wipe_sjv')
		expect(normalizeLayeredVideoFileName('wipe', 'wipes/wipe_sport')).toBe('wipes/wipe_sport')
		expect(normalizeLayeredVideoFileName('wipe', 'wipes/wipe_pocasie')).toBe('wipes/wipe_pocasie')
	})

	it('does not treat inherited object keys as wipe aliases', () => {
		expect(normalizeLayeredVideoFileName('wipe', 'toString')).toBe('wipes/toString')
		expect(normalizeLayeredVideoFileName('wipe', 'constructor')).toBe('wipes/constructor')
	})
})

describe('wiped Take with unchanged vMix program input', () => {
	const exportData = loadSmokeRundownExport()
	const wipePiece = (id: string) => ({
		id: `${id}-wipe`,
		objectType: 'wipe',
		objectTime: 0,
		duration: 0,
		clipName: '',
		attributes: { fileName: 'wipes/wipe' },
	})
	const gfxPart = (id: string) => ({
		externalId: id,
		name: id,
		payload: {
			externalId: id,
			name: id,
			type: 'GFX',
			rank: 0,
			pieces: [
				wipePiece(id),
				{
					id: `${id}-l3d`,
					objectType: 'l3d-mod',
					objectTime: 0,
					duration: 0,
					clipName: '',
					attributes: { name: 'Meno', title: 'titulok' },
				},
			],
		},
	})
	const camPart = (id: string) => ({
		externalId: id,
		name: id,
		payload: {
			externalId: id,
			name: id,
			type: 'Cam',
			rank: 0,
			pieces: [
				wipePiece(id),
				{
					id: `${id}-cam`,
					objectType: 'camera',
					objectTime: 0,
					duration: 0,
					clipName: '',
					attributes: { camNo: 1 },
				},
			],
		},
	})
	const generate = (parts: Array<ReturnType<typeof gfxPart> | ReturnType<typeof camPart>>) => {
		resetVmixBedGenerationForTests()
		const ingest = { ...smokeExportToIngestSegment(exportData, 'seg-tema-1'), parts }
		const warn = vi.fn()
		const config = {
			...baseStudioConfig,
			sisyfosSources: {
				playback0: { source: 10, type: AudioSourceType.Playback },
				host0: { source: 1, type: AudioSourceType.Host },
			},
		}
		const ctx = {
			...mockSegmentContext(),
			getStudioConfig: () => ({ studio: config }),
			notifyUserWarning: warn,
		} as unknown as ReturnType<typeof mockSegmentContext>
		const result = generateParts(ctx, convertIngestData(mockIngestContext, ingest as never))
		const wipeMutes = (index: number) =>
			result.parts[index].pieces
				.filter((piece) => piece.sourceLayerId === (SourceLayer.PgmWipe as string))
				.flatMap((piece) => piece.content.timelineObjects ?? [])
				.filter((obj) => String(obj.layer) === (SisyfosLayers.ForceMute as string))
		const wipeWarnings = warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('will not fire'))
		return { result, wipeMutes, wipeWarnings }
	}

	it('warns but keeps the canonical wipe mutes when two consecutive Takes program the same raw input', () => {
		const { wipeMutes, wipeWarnings } = generate([gfxPart('a'), gfxPart('b')])
		// Mutes stay in the generated part — onSetAsNext decides from the real transition.
		expect(wipeMutes(0).length).toBeGreaterThan(0)
		expect(wipeMutes(1).length).toBeGreaterThan(0)
		expect(wipeWarnings).toHaveLength(1)
		expect(wipeWarnings[0]).toContain('"b"')
		expect(wipeWarnings[0]).toContain('taken from "a"')
	})

	it('leaves a look to camera wiped Take untouched', () => {
		const { wipeMutes, wipeWarnings } = generate([camPart('a'), gfxPart('b')])
		expect(wipeWarnings).toHaveLength(0)
		expect(wipeMutes(1).length).toBeGreaterThan(0)
	})
})
