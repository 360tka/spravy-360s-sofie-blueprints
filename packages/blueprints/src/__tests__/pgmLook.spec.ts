import { beforeEach, describe, expect, it } from 'vitest'

import { IBlueprintAdLibPiece, IBlueprintPiece, PieceLifespan, TSR } from '@sofie-automation/blueprints-integration'

import { SourceLayer } from '../base/showstyle/applyconfig/layers.js'
import {
	CameraProps,
	IntroProps,
	PartProps,
	PartType,
	RemoteProps,
	SegmentProps,
	SegmentType,
	VOProps,
} from '../base/showstyle/definitions/index.js'
import { beginVmixBedGeneration } from '../base/showstyle/helpers/backgroundMusic.js'
import { resolveWipeAirCutMs, resolveWipeDurationMs, WIPE_CUT_POINT_MS } from '../base/showstyle/helpers/clips.js'
import { createCountupRevealClaim } from '../base/showstyle/helpers/countupReveal.js'
import { LAST_HEADLINE_HOLD_INTO_INTRO_MS } from '../base/showstyle/helpers/graphics.js'
import {
	armIdleLookPreviewForNext,
	armLastHeadlineHoldForNext,
	createIdleLookPreviewPiece,
	createLookSlotSequence,
	DEFAULT_LOOK_PREROLL_MS,
	finalizeHypercomposedPart,
	getLookCasparChannel,
	IDLE_LOOK_PREVIEW_REARM_DELAY_MS,
	isDoubleBoxLook,
	L3D_OUT_MS,
	LEAVE_WEATHER_WIPE_AIR_CUT_LAG_MS,
	LOOK_A_LAYERS,
	LOOK_B_LAYERS,
	LOOK_HARD_CUT_CASPAR_LATENCY_MS,
	LOOK_HARD_CUT_INCOMING_DELAY_MS,
	LOOK_HARD_CUT_KEEPALIVE_MS,
	LOOK_HARD_CUT_OVERLAP_MS,
	LOOK_HARD_CUT_POSTROLL_MS,
	LOOK_HARD_CUT_ROUTE_HEADROOM_MS,
	LOOK_ILU_HARD_CUT_CLEAR_MS,
	LOOK_MEDIA_POSTROLL_MS,
	lookSlotForKind,
	parseRouteMediaChannel,
	raiseLookMediaPostrollForCrossSegmentWipe,
	raiseLookMediaPostrollForNextKeepalive,
	resetLookSlotGenerationForTests,
} from '../base/showstyle/helpers/pgmLook.js'
import { generateCameraPart } from '../base/showstyle/part-adapters/camera.js'
import { generateParts, resolveLookSlotForPart } from '../base/showstyle/part-adapters/index.js'
import { generateIntroPart } from '../base/showstyle/part-adapters/intro.js'
import { generateVOPart } from '../base/showstyle/part-adapters/vo.js'
import { convertIngestData } from '../base/showstyle/sofie-editor-parsers/index.js'
import { PGM_FULLSCREEN_CAMERA_FILL } from '../base/studio/applyConfig/mappings/casparcgLayers.js'
import { SourceType } from '../base/studio/helpers/config.js'
import { CasparCGLayers } from '../base/studio/layers.js'
import { PartContext } from '../common/context.js'
import { ObjectType, SomeObject } from '../common/definitions/objects.js'
import { findLivePgmRouteObj, routeSwitchStartMs } from './helpers/pgmRouteTestUtils.js'
import {
	hybridCasparConfig,
	loadSmokeRundownExport,
	mockIngestContext,
	mockSegmentContext,
	smokeExportToIngestSegment,
} from './helpers/smokeRundownIngest.js'

const WIPE_AIR_CUT_MS = resolveWipeAirCutMs()
/** Tema wipes in the smoke export set cutPoint 420 (editorial cover cut), shifting the air cut a frame later. */
const TEMA_WIPE_AIR_CUT_MS = resolveWipeAirCutMs({ cutPoint: 420 }, 2500, 'wipes/wipe')
/** Themed story wipes share classical cover-centre bias (same Resolve cover window). */
const THEMED_WIPE_AIR_CUT_MS = resolveWipeAirCutMs({ cutPoint: WIPE_CUT_POINT_MS }, 2500, 'wipes/wipe_sjv')
/** Leave-weather look/WX-hide cut = air + lag + 2f overlap under cover. */
const LEAVE_WEATHER_HIDE_MS = WIPE_AIR_CUT_MS + LEAVE_WEATHER_WIPE_AIR_CUT_LAG_MS + LOOK_HARD_CUT_OVERLAP_MS

type ArmUpdate = { id: string; piece: { content?: { timelineObjects?: unknown[] } } }
type ArmPart = {
	part: { externalId: string; inTransition?: { previousPartKeepaliveDuration?: number } }
	pieces: IBlueprintPiece[]
	invalidReason?: { key: string }
}

function armObjects(
	update: ArmUpdate | undefined
): Array<{ layer?: unknown; enable?: unknown; priority?: unknown; content?: unknown }> {
	return (update?.piece.content?.timelineObjects ?? []) as Array<{
		layer?: unknown
		enable?: unknown
		priority?: unknown
		content?: unknown
	}>
}

/** Minimal IOnSetAsNextContext stand-in for armIdleLookPreviewForNext. */
function mockArmContext(current: ArmPart | undefined, next: ArmPart | undefined, updates: ArmUpdate[]): never {
	const toInstances = (part: ArmPart | undefined) =>
		(part?.pieces ?? []).map((piece, idx) => ({ _id: piece.externalId ?? `piece-${idx}`, piece }))
	return {
		getPartInstance: async (which: 'current' | 'next') => {
			const part = which === 'current' ? current : next
			return part ? { part: part.part, invalidReason: part.invalidReason } : undefined
		},
		getPieceInstances: async (which: 'current' | 'next') => toInstances(which === 'current' ? current : next),
		updatePieceInstance: async (id: string, piece: { content?: { timelineObjects?: unknown[] } }) => {
			updates.push({ id, piece })
			return {}
		},
	} as never
}

function fakeLookMediaPiece(layer: string, file: string): IBlueprintPiece {
	return {
		externalId: `fake-${file}-${layer}`,
		name: 'fake look media',
		sourceLayerId: SourceLayer.VO as string,
		outputLayerId: 'pgm',
		lifespan: PieceLifespan.WithinPart,
		enable: { start: 0 },
		content: {
			timelineObjects: [
				{
					id: '',
					enable: { start: 0 },
					layer,
					priority: 1,
					content: {
						deviceType: TSR.DeviceType.CASPARCG,
						type: TSR.TimelineContentTypeCasparCg.MEDIA,
						file,
					},
				},
			],
		},
	} as unknown as IBlueprintPiece
}

function pgmRouteChannel(
	pieces: ReadonlyArray<{
		content?: {
			timelineObjects?: ReadonlyArray<{
				layer?: unknown
				content?: unknown
				keyframes?: unknown
				enable?: unknown
			}>
		}
	}>
): number | undefined {
	const routeObj = findLivePgmRouteObj(pieces)
	const content = routeObj?.content as { channel?: number; file?: string } | undefined
	if (typeof content?.channel === 'number') return content.channel
	return parseRouteMediaChannel(content?.file)
}

function pgmRouteFile(
	pieces: ReadonlyArray<{
		content?: {
			timelineObjects?: ReadonlyArray<{
				layer?: unknown
				content?: unknown
				keyframes?: unknown
				enable?: unknown
			}>
		}
	}>
): string | undefined {
	const routeObj = findLivePgmRouteObj(pieces)
	return (routeObj?.content as { file?: string } | undefined)?.file
}

describe('pgmLook look-kind channels + route', () => {
	beforeEach(() => {
		resetLookSlotGenerationForTests()
	})

	it('maps preferred DoubleBox → A and Full → B (kind hint; Takes ping-pong idle)', () => {
		expect(lookSlotForKind('doublebox')).toBe('A')
		expect(lookSlotForKind('full')).toBe('B')
		expect(isDoubleBoxLook('DoubleBox', [])).toBe(true)
		expect(isDoubleBoxLook('Cam', [])).toBe(false)
		// ZAVER+AVIZO is Full — windowed avízo over cam, no db_loop frame.
		expect(isDoubleBoxLook('ILU-ZAVER', [])).toBe(false)
		expect(isDoubleBoxLook('Záver', [])).toBe(false)
		expect(
			isDoubleBoxLook('Cam', [
				{
					id: 'ilu',
					objectType: 'graphic',
					objectTime: 0,
					duration: 0,
					clipName: 'gfx/doublebox-ilu',
					attributes: {},
				} as never,
			])
		).toBe(true)
		expect(
			isDoubleBoxLook('Cam', [
				{
					id: 'zaver',
					objectType: 'graphic',
					objectTime: 0,
					duration: 0,
					clipName: 'gfx/ilu-zaver',
					attributes: {},
				} as never,
			])
		).toBe(false)
		expect(
			isDoubleBoxLook('Cam', [
				{
					id: 'zaver',
					objectType: 'graphic',
					objectTime: 0,
					duration: 0,
					clipName: 'gfx/ilu-zaver',
					attributes: {},
					isAdlib: true,
				} as never,
			])
		).toBe(false)
	})

	it('LookSlotSequence claimIdle ping-pongs; defaults peek to B', () => {
		const sequence = createLookSlotSequence()
		expect(sequence.peek()).toBe('B')
		expect(sequence.hasClaimed()).toBe(false)
		expect(sequence.claimIdle()).toBe('A')
		expect(sequence.hasClaimed()).toBe(true)
		expect(sequence.peek()).toBe('A')
		expect(sequence.claimIdle()).toBe('B')
		expect(sequence.peek()).toBe('B')
		expect(sequence.claim('A')).toBe('A')
		expect(sequence.peek()).toBe('A')
	})

	it('resolveLookSlotForPart claims idle; skips claim when floated or skipped', () => {
		const sequence = createLookSlotSequence()
		expect(resolveLookSlotForPart(PartType.Camera, [], sequence, 'DoubleBox')).toBe('A')
		expect(sequence.peek()).toBe('A')
		// Floated Full must not overwrite A — later Take still peeks A then claims idle B.
		expect(resolveLookSlotForPart(PartType.Camera, [], sequence, 'Cam', true)).toBe('A')
		expect(sequence.peek()).toBe('A')
		expect(resolveLookSlotForPart(PartType.Camera, [], sequence, 'DoubleBox')).toBe('B')
		expect(sequence.peek()).toBe('B')
	})

	it('resolveLookSlotForPart does not claim a slot for outro.mov parts (no weather flash)', () => {
		const sequence = createLookSlotSequence()
		expect(resolveLookSlotForPart(PartType.Camera, [], sequence, 'Zaver')).toBe('A')
		const outro = {
			objectType: ObjectType.Video,
			clipName: 'assets/outro',
			attributes: { playLayer: 'effects', fileName: 'assets/outro' },
		} as unknown as SomeObject
		expect(resolveLookSlotForPart(PartType.GFX, [outro], sequence, 'gfx')).toBe('A')
		expect(sequence.peek()).toBe('A')
	})

	it('maps look A to BG 3 and look B to BG 4', () => {
		expect(getLookCasparChannel(hybridCasparConfig, 'A')).toBe(3)
		expect(getLookCasparChannel(hybridCasparConfig, 'B')).toBe(4)
	})

	it('reserves a full default sting of postroll and keeps the 380 ms editorial cut point', () => {
		// Postroll reserves a full default sting so the *next* wipe's editorial cutPoint can hold.
		expect(LOOK_MEDIA_POSTROLL_MS).toBe(2500)
		expect(WIPE_CUT_POINT_MS).toBe(380)
	})

	it('raises previous look postroll when the next on-air wipe cutPoint exceeds 2500 ms', () => {
		const lookClipPiece = {
			postrollDuration: LOOK_MEDIA_POSTROLL_MS,
			content: {
				timelineObjects: [
					{
						layer: LOOK_B_LAYERS.clip,
						content: {
							type: TSR.TimelineContentTypeCasparCg.MEDIA,
							file: 'clips/syn.mp4',
						},
					},
				],
			},
		}
		const parts = [
			{
				part: { externalId: 'hard-cut', title: 'Hard cut' },
				pieces: [lookClipPiece as never],
			},
			{
				part: {
					externalId: 'wiped',
					title: 'Wiped',
					inTransition: {
						previousPartKeepaliveDuration: 3000,
						blockTakeDuration: 4000,
						partContentDelayDuration: 0,
					},
				},
				pieces: [],
			},
		]
		raiseLookMediaPostrollForNextKeepalive(parts, hybridCasparConfig)
		expect(lookClipPiece.postrollDuration).toBeGreaterThanOrEqual(3000)
	})

	it('extends hard-cut postroll for delayed idle preview only when the next look uses the other slot', () => {
		const lookClipPiece = {
			postrollDuration: LOOK_HARD_CUT_POSTROLL_MS,
			content: {
				timelineObjects: [
					{
						layer: LOOK_B_LAYERS.clip,
						content: { type: TSR.TimelineContentTypeCasparCg.MEDIA, file: 'clips/live.mp4' },
					},
				],
			},
		}
		const nextPiece = (layer: CasparCGLayers) => ({
			content: {
				timelineObjects: [
					{
						layer,
						content: { type: TSR.TimelineContentTypeCasparCg.MEDIA, file: 'clips/next.mp4' },
					},
				],
			},
		})
		const makeParts = (nextLayer: CasparCGLayers) => [
			{ part: { externalId: 'current', title: 'Current' }, pieces: [lookClipPiece as never] },
			{
				part: {
					externalId: 'next',
					title: 'Next',
					inTransition: {
						previousPartKeepaliveDuration: LOOK_HARD_CUT_KEEPALIVE_MS,
						blockTakeDuration: 0,
						partContentDelayDuration: 0,
					},
				},
				pieces: [nextPiece(nextLayer) as never],
			},
		]

		lookClipPiece.postrollDuration = LOOK_HARD_CUT_POSTROLL_MS
		raiseLookMediaPostrollForNextKeepalive(makeParts(LOOK_A_LAYERS.clip), hybridCasparConfig)
		expect(lookClipPiece.postrollDuration).toBeGreaterThanOrEqual(IDLE_LOOK_PREVIEW_REARM_DELAY_MS)

		lookClipPiece.postrollDuration = LOOK_HARD_CUT_POSTROLL_MS
		raiseLookMediaPostrollForNextKeepalive(makeParts(LOOK_B_LAYERS.clip), hybridCasparConfig)
		expect(lookClipPiece.postrollDuration).toBe(LOOK_HARD_CUT_POSTROLL_MS)
	})

	it('raises last on-air part postroll for cross-segment wipe keepalive', () => {
		const lookClipPiece = {
			postrollDuration: LOOK_HARD_CUT_POSTROLL_MS,
			content: {
				timelineObjects: [
					{
						layer: LOOK_B_LAYERS.clip,
						content: {
							type: TSR.TimelineContentTypeCasparCg.MEDIA,
							file: 'clips/syn.mp4',
						},
					},
				],
			},
		}
		const parts = [
			{
				part: { externalId: 'seg-end', title: 'Last hard-cut' },
				pieces: [lookClipPiece as never],
			},
		]
		raiseLookMediaPostrollForCrossSegmentWipe(parts)
		expect(lookClipPiece.postrollDuration).toBeGreaterThanOrEqual(LOOK_MEDIA_POSTROLL_MS)
	})

	it('205-overlay wipe expects only the straight-alpha wipe file', () => {
		const context = mockSegmentContext()
		const part = { externalId: 'overlay-wiped', title: 'overlay' }
		const pieces: IBlueprintPiece[] = []
		const objects = [
			{
				id: 'wipe',
				objectType: ObjectType.Video,
				clipName: 'wipes/wipe',
				objectTime: 0,
				duration: 2500,
				attributes: { fileName: 'wipes/wipe.mov', playLayer: 'wipe', cutPoint: 380 },
			},
		]
		finalizeHypercomposedPart(context, hybridCasparConfig, part, 'overlay-wiped', objects as never, pieces, 'A')
		const routePiece = pieces.find((p) => p.sourceLayerId === (SourceLayer.PgmWipe as string))
		expect(routePiece).toBeDefined()
		if (!routePiece) return
		const filePaths = routePiece.expectedPackages
			?.map((p) => (p.content as { filePath?: string })?.filePath)
			.filter(Boolean)
		expect(filePaths).toContain('wipes/wipe.mov')
		expect(filePaths).not.toContain('wipes/wipe_pm.mov')
		expect(filePaths).not.toContain('wipes/wipe_mask.mov')
	})

	it('remaps ad-lib L3Ds onto the active look slot', () => {
		const context = mockSegmentContext()
		const part = { externalId: 'adlib-l3d', title: 'adlib' }
		const pieces: IBlueprintPiece[] = []
		const adLibPieces = [
			{
				content: {
					timelineObjects: [{ layer: CasparCGLayers.CasparCGGraphicsPgmLowerThird, content: {} }],
				},
			},
		] as unknown as IBlueprintAdLibPiece[]
		finalizeHypercomposedPart(
			context,
			hybridCasparConfig,
			part,
			'adlib-l3d',
			[],
			pieces,
			'B',
			undefined,
			undefined,
			adLibPieces
		)
		expect(adLibPieces[0].content.timelineObjects?.[0]?.layer).toBe(CasparCGLayers.CasparCGGraphicsPgmLowerThirdB)
	})

	it('remaps inside-ILU source graphics onto the active look slot', () => {
		const context = mockSegmentContext()
		const part = { externalId: 'inside-ilu-src', title: 'inside ilu src' }
		const pieces = [
			{
				content: {
					timelineObjects: [{ layer: CasparCGLayers.CasparCGGraphicsInsideIlu, content: {} }],
				},
			},
		] as unknown as IBlueprintPiece[]
		finalizeHypercomposedPart(context, hybridCasparConfig, part, 'inside-ilu-src', [], pieces, 'B')
		expect(pieces[0].content.timelineObjects?.[0]?.layer).toBe(CasparCGLayers.CasparCGGraphicsInsideIluB)
	})

	it('ping-pongs smoke headlines across idle look channels (3→4→3)', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-headlines')
		const intermediate = convertIngestData(mockIngestContext, ingest)
		const generated = generateParts(mockSegmentContext(), intermediate, undefined, createLookSlotSequence())

		expect(generated.parts.map((part) => part.part.externalId)).toEqual([
			'part-headlines-1-headline1',
			'part-headlines-2-headline2',
			'part-headlines-3-headline3',
		])
		// Baseline peek B → first idle A (ch3); then B (ch4); then A (ch3).
		expect(pgmRouteChannel(generated.parts[0].pieces)).toBe(3)
		expect(pgmRouteChannel(generated.parts[1].pieces)).toBe(4)
		expect(pgmRouteChannel(generated.parts[2].pieces)).toBe(3)
		expect(pgmRouteFile(generated.parts[0].pieces)).toBe('route://3')
		expect(pgmRouteFile(generated.parts[1].pieces)).toBe('route://4')
		expect(pgmRouteFile(generated.parts[2].pieces)).toBe('route://3')

		const hl2Timeline = generated.parts[1].pieces.flatMap((piece) => piece.content.timelineObjects ?? [])
		expect(hl2Timeline.some((obj) => obj.layer === LOOK_B_LAYERS.lowerThird)).toBe(true)
		// No incoming template on the other slot — only the EMPTY that kills the
		// previous on-air L3D at Take (part 1 ping-ponged onto B; part 0 was on A).
		expect(
			hl2Timeline.some(
				(obj) =>
					obj.layer === LOOK_A_LAYERS.lowerThird &&
					(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
			)
		).toBe(false)
		expect(hl2Timeline.some((obj) => obj.layer === LOOK_B_LAYERS.camera)).toBe(true)

		expect(generated.parts[1].part.inTransition?.previousPartKeepaliveDuration ?? 0).toBe(
			LOOK_HARD_CUT_KEEPALIVE_MS
		)
		const hl2L3d = hl2Timeline.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGGraphicsHeadline &&
				(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
		)
		expect(!Array.isArray(hl2L3d?.enable) && hl2L3d?.enable.start).toBe(L3D_OUT_MS)
		expect((hl2L3d?.content as TSR.TimelineContentCCGTemplate).useStopCommand).toBe(true)
		const l3dClear = generated.parts[1].pieces.find((piece) => piece.externalId?.endsWith('_l3d_clear'))
		expect(l3dClear).toBeDefined()
		expect(l3dClear?.sourceLayerId).toBe(SourceLayer.PgmLayerClear)
		const l3dEmpty = l3dClear?.content.timelineObjects?.find(
			(obj) => (obj.content as { file?: string }).file === 'EMPTY'
		)
		expect(l3dEmpty?.layer).toBe(LOOK_B_LAYERS.lowerThird)
		expect(l3dEmpty?.enable).toEqual({
			start: 0,
			duration: LOOK_HARD_CUT_KEEPALIVE_MS + LOOK_HARD_CUT_OVERLAP_MS,
		})
		// No dedicated-channel EMPTY on a headline→headline Take: the outgoing
		// template's postroll bridges the boundary so the layer stays
		// TEMPLATE→TEMPLATE and the Take is a CG UPDATE (animated text swap), not a
		// fresh CEF ADD that replays the previous text.
		const headlineEmpty = l3dClear?.content.timelineObjects?.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGGraphicsHeadline &&
				(obj.content as { file?: string }).file === 'EMPTY'
		)
		expect(headlineEmpty).toBeUndefined()
		const outgoingHeadlinePiece = generated.parts[0].pieces.find((piece) =>
			(piece.content.timelineObjects ?? []).some(
				(obj) =>
					obj.layer === CasparCGLayers.CasparCGGraphicsHeadline &&
					(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
			)
		)
		expect(outgoingHeadlinePiece?.postrollDuration).toBeGreaterThanOrEqual(L3D_OUT_MS)
		// Previous part's L3D lived on look A — EMPTY it at keepalive end (the
		// outgoing picture still feeds PGM until then; clearing at Take would make
		// the strap vanish before the hard cut actually switches).
		const otherSlotL3dEmpty = l3dClear?.content.timelineObjects?.find(
			(obj) => obj.layer === LOOK_A_LAYERS.lowerThird && (obj.content as { file?: string }).file === 'EMPTY'
		)
		expect(otherSlotL3dEmpty?.enable).toEqual({ start: LOOK_HARD_CUT_KEEPALIVE_MS })
		// Look ILU CLEAR rides the same piece when the part has no bg_pocasie.
		expect(
			l3dClear?.content.timelineObjects?.some(
				(obj) => obj.layer === LOOK_B_LAYERS.ilu && (obj.content as { file?: string }).file === 'EMPTY'
			)
		).toBe(true)

		const liveCam = hl2Timeline.find((obj) => obj.layer === LOOK_B_LAYERS.camera)
		expect(liveCam?.content).toMatchObject({
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: 'route://5',
			noStarttime: true,
		})
		// Idle look must not open DeckLink — only route from ingest (or nothing).
		expect(
			hl2Timeline.some(
				(obj) =>
					obj.layer === LOOK_A_LAYERS.camera &&
					((obj.content as { file?: string }).file?.startsWith('dshow://') ||
						(obj.content as { inputType?: string }).inputType === 'decklink')
			)
		).toBe(false)
	})

	it('headlines carry a dormant hold piece; onSetAsNext arms it only when the next part is the intro', async () => {
		const exportData = loadSmokeRundownExport()
		const headline3 = exportData.pieces.find((piece) => piece.id === 'part-headlines-3-headline3-1-headline')
		if (headline3) {
			headline3.payload.sourceDuration = 8123
		}
		const context = mockSegmentContext()
		const lookSlots = createLookSlotSequence()
		const headlines = generateParts(
			context,
			convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, 'seg-headlines')),
			undefined,
			lookSlots
		)
		const intro = generateParts(
			context,
			convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, 'seg-intro')),
			undefined,
			lookSlots
		)

		// Every headline part ships a dormant hold — empty objects until armed.
		for (const part of headlines.parts) {
			const hold = part.pieces.find((piece) => piece.externalId?.endsWith('_headline_hold'))
			expect(hold).toBeDefined()
			expect(hold?.enable).toEqual({ start: 4100 })
			expect(hold?.postrollDuration).toBe(LAST_HEADLINE_HOLD_INTO_INTRO_MS)
			expect(hold?.lifespan).toBe(PieceLifespan.WithinPart)
			expect(hold?.sourceLayerId).toBe(SourceLayer.PgmLayerClear)
			expect(hold?.content.timelineObjects ?? []).toEqual([])
		}

		// The real clip piece carries no postroll — it dies at the boundary while
		// an armed hold survives, so nothing can RESUME the slide-out under the intro.
		const last = headlines.parts[headlines.parts.length - 1]
		const realIluPiece = last.pieces.find(
			(piece) =>
				!piece.externalId?.endsWith('_headline_hold') &&
				(piece.content.timelineObjects ?? []).some((obj) => obj.layer === CasparCGLayers.CasparCGIluPlayer)
		)
		expect(realIluPiece).toBeDefined()
		expect(realIluPiece?.postrollDuration ?? 0).toBe(0)

		// Next = intro → the hold arms with a keep-playing clone of the live
		// headline ILU: no seek/no PAUSE, the clip just plays out to its own
		// last frame under the intro.
		const updates: ArmUpdate[] = []
		await armLastHeadlineHoldForNext(
			mockArmContext(
				{ part: last.part, pieces: last.pieces },
				{ part: intro.parts[0].part, pieces: intro.parts[0].pieces },
				updates
			)
		)
		const armed = updates.find((update) => update.id.endsWith('_headline_hold'))
		const holdMedia = (armed?.piece?.content?.timelineObjects ?? [])[0] as
			{ layer?: unknown; priority?: number; content?: unknown } | undefined
		expect(holdMedia?.layer).toBe(CasparCGLayers.CasparCGIluPlayer)
		expect(holdMedia?.content).toMatchObject({
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: 'clips/HEADLINE3',
			playing: true,
			noStarttime: true,
			loop: false,
			length: 8123,
		})
		expect(holdMedia?.content).not.toHaveProperty('seek')
		expect(holdMedia?.priority).toBe(2)

		// Next = another headline → the hold stays dormant (baked slide-out plays).
		const midUpdates: ArmUpdate[] = []
		const first = headlines.parts[0]
		await armLastHeadlineHoldForNext(
			mockArmContext(
				{ part: first.part, pieces: first.pieces },
				{ part: headlines.parts[1].part, pieces: headlines.parts[1].pieces },
				midUpdates
			)
		)
		expect(midUpdates).toEqual([])

		// Next = intro but Take-blocked (incomplete repair) → a previously armed
		// hold must disarm rather than hold a headline for a part that cannot air.
		const prearmedPieces = last.pieces.map((piece) =>
			piece.externalId?.endsWith('_headline_hold')
				? {
						...piece,
						content: {
							...piece.content,
							timelineObjects: [
								{
									id: '',
									enable: { start: 0 },
									layer: CasparCGLayers.CasparCGIluPlayer,
									priority: 2,
									content: {
										deviceType: TSR.DeviceType.CASPARCG,
										type: TSR.TimelineContentTypeCasparCg.MEDIA,
										file: 'clips/HEADLINE3',
									},
								},
							],
						},
					}
				: piece
		) as unknown as IBlueprintPiece[]
		const invalidUpdates: ArmUpdate[] = []
		await armLastHeadlineHoldForNext(
			mockArmContext(
				{ part: last.part, pieces: prearmedPieces },
				{
					part: intro.parts[0].part,
					pieces: intro.parts[0].pieces,
					invalidReason: { key: 'vMix look-slot repair is incomplete; re-select this part before taking it' },
				},
				invalidUpdates
			)
		)
		const invalidArm = invalidUpdates.find((update) => update.id.endsWith('_headline_hold'))
		expect(invalidArm, 'a Take-blocked intro next must disarm the hold').toBeDefined()
		expect(armObjects(invalidArm)).toEqual([])

		// The intro part's dedicated-channel EMPTY lands ~1 s in (open-ended hard
		// cut — no CG STOP slide-out), keeping the postrolled L3D on screen until then.
		const introClear = intro.parts[0].pieces.find((piece) => piece.externalId?.endsWith('_l3d_clear'))
		const headlineEmpty = introClear?.content.timelineObjects?.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGGraphicsHeadline &&
				(obj.content as { file?: string }).file === 'EMPTY'
		)
		expect(headlineEmpty?.enable).toEqual({ start: LAST_HEADLINE_HOLD_INTO_INTRO_MS })
	})

	it('emits a dormant idle-look preview placeholder on every playable part', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-sjv')
		const intermediate = convertIngestData(mockIngestContext, ingest)
		const generated = generateParts(mockSegmentContext(), intermediate, undefined, createLookSlotSequence())

		for (const part of generated.parts) {
			if (part.part.invalid || part.part.floated) continue
			const preview = part.pieces.find((piece) => piece.externalId?.endsWith('_lookidlepreview'))
			expect(preview, `${part.part.externalId} preview placeholder`).toBeDefined()
			expect(preview?.sourceLayerId).toBe(SourceLayer.LookIdlePreview)
			expect(preview?.lifespan).toBe(PieceLifespan.WithinPart)
			// Dormant until onSetAsNext arms it with the actual next part's media.
			expect(preview?.content.timelineObjects).toEqual([])
		}
	})

	it('arms the idle-look preview from the actual next part — across segments', async () => {
		const exportData = loadSmokeRundownExport()
		const lookSlots = createLookSlotSequence()
		const segA = generateParts(
			mockSegmentContext(),
			convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, 'seg-tema-3')),
			undefined,
			lookSlots
		)
		const segB = generateParts(
			mockSegmentContext(),
			convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, 'seg-tema-4')),
			undefined,
			lookSlots
		)
		const current = segA.parts[segA.parts.length - 1]
		const next = segB.parts[0]
		// The next part lives in a *different* segment — the case segment-scoped
		// generation could never see.
		expect(current.part.externalId).not.toBe(next.part.externalId)

		const updates: ArmUpdate[] = []
		await armIdleLookPreviewForNext(mockArmContext(current, next, updates), hybridCasparConfig)

		const arm = updates.find((update) => update.id.endsWith('_lookidlepreview'))
		expect(arm).toBeDefined()
		const objects = armObjects(arm)
		expect(objects.length).toBeGreaterThan(0)

		// Every look-media object of the next part is cloned paused + muted at the
		// preview start — media-identical to the incoming part's own objects, so
		// the take diffs paused producers: no swap, just RESUME.
		const lookLayers = [
			LOOK_A_LAYERS.clip,
			LOOK_A_LAYERS.ilu,
			LOOK_A_LAYERS.doubleBoxLoop,
			LOOK_B_LAYERS.clip,
			LOOK_B_LAYERS.ilu,
			LOOK_B_LAYERS.doubleBoxLoop,
		] as string[]
		const nextMedia = next.pieces
			.flatMap((piece) => piece.content.timelineObjects ?? [])
			.filter((obj) => {
				const content = obj.content as TSR.TimelineContentCCGMedia
				return (
					content?.deviceType === TSR.DeviceType.CASPARCG &&
					content.type === TSR.TimelineContentTypeCasparCg.MEDIA &&
					!!content.file &&
					content.file !== 'EMPTY' &&
					lookLayers.includes(String(obj.layer))
				)
			})
		expect(nextMedia.length).toBeGreaterThan(0)
		const expectedStart =
			Math.max(0, Math.floor(current.part.inTransition?.previousPartKeepaliveDuration ?? 0)) +
			IDLE_LOOK_PREVIEW_REARM_DELAY_MS
		for (const source of nextMedia) {
			const clone = objects.find((obj) => obj.layer === source.layer)
			expect(clone, `preview clone on ${String(source.layer)}`).toBeDefined()
			const media = clone?.content as TSR.TimelineContentCCGMedia
			expect(media.file).toBe((source.content as TSR.TimelineContentCCGMedia).file)
			expect(media.playing).toBe(false)
			expect(media.mixer?.volume).toBe(0)
			expect(clone?.priority).toBe(3)
			expect(clone?.enable).toEqual({ start: expectedStart })
		}
	})

	it('leaves the preview placeholder dormant when the next part has no look media', async () => {
		const current = {
			part: { externalId: 'part-current' },
			pieces: [fakeLookMediaPiece(LOOK_A_LAYERS.clip, 'clips/live'), createIdleLookPreviewPiece('part-current')],
		}
		const next = { part: { externalId: 'part-next' }, pieces: [] as IBlueprintPiece[] }
		const updates: ArmUpdate[] = []
		await armIdleLookPreviewForNext(mockArmContext(current, next, updates), hybridCasparConfig)
		// Nothing to clone and nothing to clear — no mutation at all.
		expect(updates).toEqual([])
	})

	it('clears an armed preview when re-nexting to a part with no look media', async () => {
		const placeholder = createIdleLookPreviewPiece('part-current')
		// A previously-armed clone — must be cleared when the new next has no media.
		placeholder.content.timelineObjects = [
			{
				id: '',
				enable: { start: 0 },
				layer: LOOK_B_LAYERS.clip,
				priority: 3,
				content: {
					deviceType: TSR.DeviceType.CASPARCG,
					type: TSR.TimelineContentTypeCasparCg.MEDIA,
					file: 'clips/stale',
					playing: false,
				},
			},
		] as never
		const current = {
			part: { externalId: 'part-current' },
			pieces: [fakeLookMediaPiece(LOOK_A_LAYERS.clip, 'clips/live'), placeholder],
		}
		const next = { part: { externalId: 'part-next' }, pieces: [] as IBlueprintPiece[] }
		const updates: ArmUpdate[] = []
		await armIdleLookPreviewForNext(mockArmContext(current, next, updates), hybridCasparConfig)
		const clear = updates.find((update) => update.id.endsWith('_lookidlepreview'))
		expect(clear).toBeDefined()
		expect(armObjects(clear)).toEqual([])
	})

	it('disarms the idle preview when the next part is Take-blocked', async () => {
		const placeholder = createIdleLookPreviewPiece('part-current')
		// A previously-armed clone — must be cleared while the next part cannot air.
		placeholder.content.timelineObjects = [
			{
				id: '',
				enable: { start: 0 },
				layer: LOOK_B_LAYERS.clip,
				priority: 3,
				content: {
					deviceType: TSR.DeviceType.CASPARCG,
					type: TSR.TimelineContentTypeCasparCg.MEDIA,
					file: 'clips/stale',
					playing: false,
				},
			},
		] as never
		const current = {
			part: { externalId: 'part-current' },
			pieces: [fakeLookMediaPiece(LOOK_A_LAYERS.clip, 'clips/live'), placeholder],
		}
		const next = {
			part: { externalId: 'part-next' },
			pieces: [fakeLookMediaPiece(LOOK_B_LAYERS.clip, 'clips/next')],
			invalidReason: { key: 'vMix look-slot repair is incomplete; re-select this part before taking it' },
		}
		const updates: ArmUpdate[] = []
		await armIdleLookPreviewForNext(mockArmContext(current, next, updates), hybridCasparConfig)
		const arm = updates.find((update) => update.id.endsWith('_lookidlepreview'))
		expect(arm, 'a Take-blocked next must disarm, never arm').toBeDefined()
		expect(armObjects(arm)).toEqual([])
	})

	it("selects the next part's media slot, ignoring outgoing EMPTY clears", async () => {
		const current = {
			part: { externalId: 'part-current' },
			pieces: [fakeLookMediaPiece(LOOK_A_LAYERS.clip, 'clips/live'), createIdleLookPreviewPiece('part-current')],
		}
		const next = {
			part: { externalId: 'part-next' },
			// An EMPTY clear on the live A clip layer must not select slot A —
			// the real media on B is what the preview clones.
			pieces: [
				fakeLookMediaPiece(LOOK_A_LAYERS.clip, 'EMPTY'),
				fakeLookMediaPiece(LOOK_B_LAYERS.clip, 'clips/next'),
			],
		}
		const updates: ArmUpdate[] = []
		await armIdleLookPreviewForNext(mockArmContext(current, next, updates), hybridCasparConfig)
		const arm = updates.find((update) => update.id.endsWith('_lookidlepreview'))
		expect(
			armObjects(arm).some(
				(obj) => obj.layer === LOOK_B_LAYERS.clip && (obj.content as { file?: string }).file === 'clips/next'
			)
		).toBe(true)
	})

	it('moves uncovered off-air clears to the delayed preview start', async () => {
		const offAirMs = LOOK_HARD_CUT_KEEPALIVE_MS
		const emptyOnLayer = (layer: CasparCGLayers) => {
			const obj = fakeLookMediaPiece(layer, 'EMPTY').content.timelineObjects[0]
			if (!obj) throw new Error('missing fake EMPTY object')
			return { ...obj, enable: { start: offAirMs } }
		}
		const clearPiece: IBlueprintPiece = {
			...fakeLookMediaPiece(LOOK_B_LAYERS.clip, 'EMPTY'),
			externalId: 'clear-outgoing',
			sourceLayerId: SourceLayer.PgmLayerClear,
			content: {
				timelineObjects: [emptyOnLayer(LOOK_B_LAYERS.clip), emptyOnLayer(LOOK_B_LAYERS.camera)],
			},
		}
		const current = {
			part: {
				externalId: 'part-current',
				inTransition: { previousPartKeepaliveDuration: offAirMs },
			},
			pieces: [
				fakeLookMediaPiece(LOOK_A_LAYERS.clip, 'clips/live'),
				clearPiece,
				createIdleLookPreviewPiece('part-current'),
			],
		}
		const next = {
			part: { externalId: 'part-next' },
			pieces: [fakeLookMediaPiece(LOOK_B_LAYERS.clip, 'clips/next')],
		}
		const updates: ArmUpdate[] = []
		await armIdleLookPreviewForNext(mockArmContext(current, next, updates), hybridCasparConfig)

		const updatedClear = updates.find((update) => update.id === 'clear-outgoing')
		expect(updatedClear).toBeDefined()
		const objects = armObjects(updatedClear)
		expect(objects.some((obj) => obj.layer === LOOK_B_LAYERS.clip)).toBe(false)
		expect(objects.find((obj) => obj.layer === LOOK_B_LAYERS.camera)?.enable).toEqual({
			start: offAirMs + IDLE_LOOK_PREVIEW_REARM_DELAY_MS,
		})
	})

	it('clears a stale preview when the next part targets the live slot', async () => {
		const placeholder = createIdleLookPreviewPiece('part-current')
		// A previously-armed clone on slot B — must be cleared when re-nexting to
		// a same-slot (live A) part.
		placeholder.content.timelineObjects = [
			{
				id: '',
				enable: { start: 0 },
				layer: LOOK_B_LAYERS.clip,
				priority: 3,
				content: {
					deviceType: TSR.DeviceType.CASPARCG,
					type: TSR.TimelineContentTypeCasparCg.MEDIA,
					file: 'clips/stale',
					playing: false,
				},
			},
		] as never
		const current = {
			part: { externalId: 'part-current' },
			pieces: [fakeLookMediaPiece(LOOK_A_LAYERS.clip, 'clips/live'), placeholder],
		}
		const next = {
			part: { externalId: 'part-next' },
			pieces: [fakeLookMediaPiece(LOOK_A_LAYERS.clip, 'clips/next')],
		}
		const updates: ArmUpdate[] = []
		await armIdleLookPreviewForNext(mockArmContext(current, next, updates), hybridCasparConfig)
		const clear = updates.find((update) => update.id.endsWith('_lookidlepreview'))
		expect(clear).toBeDefined()
		expect(armObjects(clear)).toEqual([])
	})

	it('DoubleBox live CAM plays route://5 on look A (no DeckLink on look B)', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-tema-1')
		const intermediate = convertIngestData(mockIngestContext, ingest)
		const generated = generateParts(mockSegmentContext(), intermediate, undefined, createLookSlotSequence())
		const doubleBox = generated.parts.find((part) =>
			part.pieces.some((piece) =>
				(piece.content.timelineObjects ?? []).some((obj) => obj.layer === LOOK_A_LAYERS.doubleBoxLoop)
			)
		)
		expect(doubleBox).toBeDefined()
		if (!doubleBox) return

		const timeline = doubleBox.pieces.flatMap((piece) => piece.content.timelineObjects ?? [])
		const liveCam = timeline.find((obj) => obj.layer === LOOK_A_LAYERS.camera)
		expect(liveCam?.content).toMatchObject({
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: 'route://5',
		})
		expect(
			timeline.some(
				(obj) => obj.layer === LOOK_B_LAYERS.camera && (obj.content as { file?: string }).file === 'EMPTY'
			)
		).toBe(false)
	})

	it('hard-cut VO (Full) emits PGM MEDIA route://4 with no STING', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-tema-1')
		const segment = convertIngestData(mockIngestContext, ingest)
		const synPart = segment.parts.find((part) => part.type === PartType.VO)
		expect(synPart).toBeDefined()
		if (!synPart) return

		const partContext = new PartContext(mockSegmentContext(), synPart.payload.externalId)
		const result = generateVOPart(partContext, synPart as PartProps<VOProps>, 'B')
		const routePiece = result.pieces.find((piece) => piece.sourceLayerId === (SourceLayer.PgmRoute as string))
		const routeObj = findLivePgmRouteObj(result.pieces)

		expect(routePiece).toBeDefined()
		expect(routeObj?.content).toMatchObject({
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: 'route://4',
		})
		expect((routeObj?.content as TSR.TimelineContentCCGMedia).transitions).toBeUndefined()
		expect(routePiece?.postrollDuration).toBe(LOOK_HARD_CUT_POSTROLL_MS)
	})

	it('same-slot hard-cut keepalive covers Caspar cold-PLAY latency (no bg_loop seam)', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-tema-1')
		const segment = convertIngestData(mockIngestContext, ingest)
		const synPart = segment.parts.find((part) => part.type === PartType.VO)
		expect(synPart).toBeDefined()
		if (!synPart) return

		const partContext = new PartContext(mockSegmentContext(), synPart.payload.externalId)
		// Previous look was also Full (B) — SYN→SYN style same-slot hard cut.
		const result = generateVOPart(partContext, synPart as PartProps<VOProps>, 'B', 'B')
		expect(result.part.inTransition?.previousPartKeepaliveDuration).toBe(LOOK_HARD_CUT_KEEPALIVE_MS)

		const lookClip = result.pieces
			.flatMap((piece) => piece.content.timelineObjects ?? [])
			.find(
				(obj) =>
					obj.layer === LOOK_B_LAYERS.clip &&
					(obj.content as { type?: string; file?: string }).type === TSR.TimelineContentTypeCasparCg.MEDIA &&
					(obj.content as { file?: string }).file !== 'EMPTY'
			)
		expect(lookClip).toBeDefined()
		expect(!Array.isArray(lookClip?.enable) && lookClip?.enable.start).toBe(LOOK_HARD_CUT_INCOMING_DELAY_MS)
		expect(LOOK_HARD_CUT_KEEPALIVE_MS).toBeGreaterThan(LOOK_HARD_CUT_INCOMING_DELAY_MS)
		expect(LOOK_HARD_CUT_KEEPALIVE_MS).toBe(
			LOOK_HARD_CUT_INCOMING_DELAY_MS + LOOK_HARD_CUT_CASPAR_LATENCY_MS + LOOK_HARD_CUT_ROUTE_HEADROOM_MS
		)
		expect(LOOK_HARD_CUT_POSTROLL_MS).toBeGreaterThanOrEqual(LOOK_HARD_CUT_KEEPALIVE_MS)
		expect(LOOK_HARD_CUT_POSTROLL_MS).toBe(LOOK_ILU_HARD_CUT_CLEAR_MS + LOOK_HARD_CUT_KEEPALIVE_MS)
		expect(LOOK_HARD_CUT_OVERLAP_MS).toBe(LOOK_HARD_CUT_INCOMING_DELAY_MS)
	})

	it('hard-cut Full→DoubleBox cross-slot LOADBGs idle look CAM/ILU from Take', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-tema-1')
		const dbIngest = ingest.parts.find((part) => part.externalId === 'part-tema-1-1-ilu-fico-tarabu')
		expect(dbIngest).toBeDefined()
		if (!dbIngest) return
		const payload = dbIngest.payload as { pieces: Array<{ objectType: string }> }
		payload.pieces = payload.pieces.filter((piece) => piece.objectType.toLowerCase() !== 'wipe')

		const segment = convertIngestData(mockIngestContext, ingest)
		const dbPart = segment.parts.find((part) => part.payload.externalId === 'part-tema-1-1-ilu-fico-tarabu')
		expect(dbPart).toBeDefined()
		if (!dbPart) return

		const partContext = new PartContext(mockSegmentContext(), dbPart.payload.externalId)
		const result = generateCameraPart(
			partContext,
			dbPart as PartProps<CameraProps>,
			createCountupRevealClaim(),
			'A',
			'B'
		)
		expect(result.part.inTransition?.previousPartKeepaliveDuration).toBe(LOOK_HARD_CUT_KEEPALIVE_MS)
		const camPiece = result.pieces.find((piece) => piece.sourceLayerId === (SourceLayer.Camera as string))
		// No look preroll on hard cuts — Sofie toPartDelay would hold Camera/ILU past
		// keepalive (~1.5s black / bg_loop hole). Idle LOADBG is Take-relative.
		expect(camPiece?.prerollDuration ?? 0).toBeLessThan(DEFAULT_LOOK_PREROLL_MS)
		const iluObj = result.pieces
			.flatMap((piece) => piece.content.timelineObjects ?? [])
			.find((obj) => obj.layer === LOOK_A_LAYERS.ilu && (obj.content as { file?: string }).file !== 'EMPTY')
		expect(iluObj).toBeDefined()
		const iluHost = result.pieces.find((piece) =>
			(piece.content.timelineObjects ?? []).some((obj) => obj === iluObj)
		)
		expect(iluHost?.prerollDuration ?? 0).toBeLessThan(DEFAULT_LOOK_PREROLL_MS)
		// Idle look: LOAD from Take (enable 0), hot PLAY before route:// flips.
		expect(!Array.isArray(iluObj?.enable) && iluObj?.enable.start).toBe(0)
		expect((iluObj?.content as TSR.TimelineContentCCGMedia).playing).toBe(false)
		expect(
			(iluObj?.keyframes ?? []).some(
				(kf) =>
					!Array.isArray(kf.enable) &&
					kf.enable?.start === LOOK_HARD_CUT_INCOMING_DELAY_MS &&
					(kf.content as { playing?: boolean } | undefined)?.playing === true
			)
		).toBe(true)
		const route = findLivePgmRouteObj(result.pieces)
		// Dual-route opacity swap waits for keepalive so idle LOADBG→PLAY has Caspar latency headroom.
		expect(routeSwitchStartMs(route ?? {})).toBe(LOOK_HARD_CUT_KEEPALIVE_MS)
		expect(LOOK_HARD_CUT_KEEPALIVE_MS).toBeGreaterThan(LOOK_HARD_CUT_INCOMING_DELAY_MS)
		expect(
			result.pieces
				.flatMap((piece) => piece.content.timelineObjects ?? [])
				.filter((obj) => obj.layer === LOOK_A_LAYERS.doubleBoxLoop)
				.every((obj) => !Array.isArray(obj.enable) && (obj.enable?.start ?? 0) === 0)
		).toBe(true)
	})

	it('hard-cut DoubleBox→Full VO LOADBGs SYN so baseline bg_loop cannot flash on route://4', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-tema-1')
		const segment = convertIngestData(mockIngestContext, ingest)
		const synPart = segment.parts.find((part) => part.type === PartType.VO)
		expect(synPart).toBeDefined()
		if (!synPart) return

		const partContext = new PartContext(mockSegmentContext(), synPart.payload.externalId)
		const result = generateVOPart(partContext, synPart as PartProps<VOProps>, 'B', 'A')
		expect(result.part.inTransition?.previousPartKeepaliveDuration).toBe(LOOK_HARD_CUT_KEEPALIVE_MS)

		const lookClip = result.pieces
			.flatMap((piece) => piece.content.timelineObjects ?? [])
			.find(
				(obj) =>
					obj.layer === LOOK_B_LAYERS.clip &&
					(obj.content as { type?: string; file?: string }).type === TSR.TimelineContentTypeCasparCg.MEDIA &&
					(obj.content as { file?: string }).file !== 'EMPTY'
			)
		expect(lookClip).toBeDefined()
		expect(!Array.isArray(lookClip?.enable) && lookClip?.enable.start).toBe(0)
		expect((lookClip?.content as TSR.TimelineContentCCGMedia).playing).toBe(false)
		expect(
			(lookClip?.keyframes ?? []).some(
				(kf) =>
					!Array.isArray(kf.enable) &&
					kf.enable?.start === LOOK_HARD_CUT_INCOMING_DELAY_MS &&
					(kf.content as { playing?: boolean } | undefined)?.playing === true
			)
		).toBe(true)
		const route = findLivePgmRouteObj(result.pieces)
		expect(routeSwitchStartMs(route ?? {})).toBe(LOOK_HARD_CUT_KEEPALIVE_MS)
	})

	it('clears Full-look CAM (EMPTY) so SYN on 4-111 is not covered by baseline route://5', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-tema-1')
		const segment = convertIngestData(mockIngestContext, ingest)
		const synPart = segment.parts.find((part) => part.type === PartType.VO)
		expect(synPart).toBeDefined()
		if (!synPart) return

		const partContext = new PartContext(mockSegmentContext(), synPart.payload.externalId)
		const result = generateVOPart(partContext, synPart as PartProps<VOProps>, 'B')
		const timeline = result.pieces.flatMap((piece) => piece.content.timelineObjects ?? [])

		expect(timeline.some((obj) => obj.layer === LOOK_B_LAYERS.clip)).toBe(true)
		expect(
			timeline.some(
				(obj) => obj.layer === LOOK_B_LAYERS.camera && (obj.content as { file?: string }).file === 'EMPTY'
			)
		).toBe(true)
	})

	it('remaps Full clips onto channel-4 mappings and routes PGM from 4', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-tema-1')
		const segment = convertIngestData(mockIngestContext, ingest)
		const synPart = segment.parts.find((part) => part.type === PartType.VO)
		expect(synPart).toBeDefined()
		if (!synPart) return

		const partContext = new PartContext(mockSegmentContext(), synPart.payload.externalId)
		const result = generateVOPart(partContext, synPart as PartProps<VOProps>, 'B')
		const timeline = result.pieces.flatMap((piece) => piece.content.timelineObjects ?? [])

		expect(timeline.some((obj) => obj.layer === LOOK_B_LAYERS.clip)).toBe(true)
		expect(timeline.some((obj) => obj.layer === LOOK_A_LAYERS.clip)).toBe(false)

		const routeObj = findLivePgmRouteObj(result.pieces)
		expect(routeObj?.content).toMatchObject({
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: 'route://4',
		})
	})

	it('wiped DoubleBox → PGM overlay + delayed route://3; wiped SYN (Full) → overlay + delayed route://4', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-tema-1')
		const synIngest = ingest.parts.find((part) => part.externalId === 'part-tema-1-2-syn-cluster-taraba')
		const payload = synIngest?.payload as {
			pieces: Array<{ id: string; objectType: string; attributes: Record<string, unknown> }>
		}
		if (payload && !payload.pieces.some((piece) => piece.objectType.toLowerCase() === 'wipe')) {
			payload.pieces.push({
				id: 'part-tema-1-2-syn-cluster-taraba-wipe',
				objectType: 'wipe',
				attributes: { fileName: 'wipes/wipe', transition: 'ILU TO SYN' },
			})
		}

		const intermediate = convertIngestData(mockIngestContext, ingest)
		const generated = generateParts(mockSegmentContext(), intermediate, undefined, createLookSlotSequence())
		const dbPart = generated.parts.find((part) => part.part.externalId === 'part-tema-1-1-ilu-fico-tarabu')
		const synPart = generated.parts.find((part) => part.part.externalId === 'part-tema-1-2-syn-cluster-taraba')
		expect(dbPart).toBeDefined()
		expect(synPart).toBeDefined()
		if (!dbPart || !synPart) return

		expect(pgmRouteChannel(dbPart.pieces)).toBe(3)
		expect(pgmRouteChannel(synPart.pieces)).toBe(4)
		expect(pgmRouteFile(dbPart.pieces)).toBe('route://3')
		expect(pgmRouteFile(synPart.pieces)).toBe('route://4')

		const dbTimeline = dbPart.pieces.flatMap((piece) => piece.content.timelineObjects ?? [])
		const synTimeline = synPart.pieces.flatMap((piece) => piece.content.timelineObjects ?? [])

		expect(dbTimeline.some((obj) => obj.layer === LOOK_A_LAYERS.camera)).toBe(true)
		expect(dbTimeline.some((obj) => obj.layer === LOOK_A_LAYERS.lowerThird)).toBe(true)
		const dbCam = dbTimeline.find((obj) => obj.layer === LOOK_A_LAYERS.camera)
		expect(dbCam?.content).toMatchObject({
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: 'route://5',
		})
		expect(
			dbTimeline.some(
				(obj) =>
					obj.layer === LOOK_B_LAYERS.camera &&
					((obj.content as { file?: string }).file?.startsWith?.('dshow://') ||
						(obj.content as { inputType?: string }).inputType === 'decklink')
			)
		).toBe(false)

		const dbRoute = findLivePgmRouteObj([{ content: { timelineObjects: dbTimeline } }])
		expect(routeSwitchStartMs(dbRoute ?? {})).toBe(TEMA_WIPE_AIR_CUT_MS)
		expect(dbRoute?.content).toMatchObject({
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: 'route://3',
		})
		expect((dbRoute?.content as TSR.TimelineContentCCGMedia).transitions?.inTransition).toBeUndefined()
		expect(dbTimeline.some((obj) => obj.layer === CasparCGLayers.CasparCGPgmEffectsPlayer)).toBe(true)

		const synL3d = synTimeline.find(
			(obj) =>
				obj.layer === LOOK_B_LAYERS.lowerThird &&
				(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
		)
		expect(synL3d, 'SYN L3D must pre-build on Full (ch4), not on DoubleBox').toBeDefined()
		// No SYN content on the DoubleBox slot — only the EMPTY that kills the
		// previous L3D at the route cut under the wipe cover (same hold as db_loop).
		expect(
			synTimeline.every(
				(obj) => obj.layer !== LOOK_A_LAYERS.lowerThird || (obj.content as { file?: string }).file === 'EMPTY'
			)
		).toBe(true)

		const synRoute = findLivePgmRouteObj([{ content: { timelineObjects: synTimeline } }])
		expect(routeSwitchStartMs(synRoute ?? {})).toBe(WIPE_AIR_CUT_MS)
		expect(synRoute?.content).toMatchObject({
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: 'route://4',
		})
		expect((synRoute?.content as TSR.TimelineContentCCGMedia).transitions?.inTransition).toBeUndefined()
		expect(synTimeline.some((obj) => obj.layer === CasparCGLayers.CasparCGPgmEffectsPlayer)).toBe(true)

		// DB→Full: ch3 still on PGM until the route cut — hold db_loop until then.
		const synClear = synPart.pieces.find((piece) => piece.externalId?.endsWith('_l3d_clear'))
		const dbLoopEmpty = synClear?.content.timelineObjects?.find(
			(obj) => obj.layer === LOOK_A_LAYERS.doubleBoxLoop && (obj.content as { file?: string }).file === 'EMPTY'
		)
		expect(dbLoopEmpty?.enable).toEqual({ start: WIPE_AIR_CUT_MS })
		// Previous L3D on the DoubleBox channel dies at the route cut under cover —
		// not at keepalive end via CG STOP (which animated out under the new L3D).
		const prevL3dEmpty = synClear?.content.timelineObjects?.find(
			(obj) => obj.layer === LOOK_A_LAYERS.lowerThird && (obj.content as { file?: string }).file === 'EMPTY'
		)
		expect(prevL3dEmpty?.enable).toEqual({ start: WIPE_AIR_CUT_MS })
	})

	it('parseRouteMediaChannel reads full-channel MEDIA files', () => {
		expect(parseRouteMediaChannel('route://3')).toBe(3)
		expect(parseRouteMediaChannel('route://4')).toBe(4)
		expect(parseRouteMediaChannel('route://3-0')).toBe(3)
		expect(parseRouteMediaChannel('loops/bg_loop')).toBeUndefined()
	})

	it('ping-pongs look channels across segments (idle LOADBG every Take)', () => {
		const exportData = loadSmokeRundownExport()
		const lookSlots = createLookSlotSequence()

		const tema3 = generateParts(
			mockSegmentContext(),
			convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, 'seg-tema-3')),
			undefined,
			lookSlots
		)
		const tema4 = generateParts(
			mockSegmentContext(),
			convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, 'seg-tema-4')),
			undefined,
			lookSlots
		)

		const tema3Syn = tema3.parts.find((part) => part.part.externalId === 'part-tema-3-2-syn-feren')
		const tema3Db = tema3.parts.find((part) => part.part.externalId === 'part-tema-3-3-ilu-estok')
		const tema4Db = tema4.parts[0]
		expect(tema3Syn).toBeDefined()
		expect(tema3Db).toBeDefined()
		expect(tema4Db?.part.externalId).toBe('part-tema-4-1-ilu-cifare')
		if (!tema3Syn || !tema3Db || !tema4Db) return

		const chSyn = pgmRouteChannel(tema3Syn.pieces)
		const chDb = pgmRouteChannel(tema3Db.pieces)
		const chTema4 = pgmRouteChannel(tema4Db.pieces)
		expect(chSyn).toBeDefined()
		expect(chDb).toBeDefined()
		expect(chTema4).toBeDefined()
		// Consecutive look-bearing Takes always flip physical channel.
		expect(chSyn).not.toBe(chDb)
		expect(chDb).not.toBe(chTema4)
		expect([3, 4]).toContain(chSyn)
		expect([3, 4]).toContain(chDb)
		expect([3, 4]).toContain(chTema4)
	})

	it('fullscreen Camera / Remote peeks idle look; next Cam claims opposite', () => {
		const cameraPart = (externalId: string): PartProps<CameraProps> => ({
			type: PartType.Camera,
			rawType: 'Cam',
			rawTitle: externalId,
			payload: {
				externalId,
				name: externalId,
				script: '',
				input: { id: 1, type: SourceType.Camera },
				duration: 5000,
			},
			objects: [],
		})
		const remotePart: PartProps<RemoteProps> = {
			type: PartType.Remote,
			rawType: 'Remote',
			rawTitle: 'part-remote',
			payload: {
				externalId: 'part-remote',
				name: 'Remote 1',
				script: '',
				input: { id: 1, type: SourceType.Remote },
				duration: 5000,
			},
			objects: [],
		}

		const segment: SegmentProps = {
			type: SegmentType.STORY,
			payload: { name: 'remote-gap', externalId: 'seg-remote-gap' },
			parts: [cameraPart('part-cam-1'), remotePart, cameraPart('part-cam-2')],
		}

		const generated = generateParts(
			mockSegmentContext(),
			segment,
			createCountupRevealClaim(),
			createLookSlotSequence()
		)
		// Baseline peek B → cam-1 idle A (ch3); Remote peeks A; cam-2 claims idle B (ch4).
		expect(pgmRouteChannel(generated.parts[0].pieces)).toBe(3)
		expect(pgmRouteChannel(generated.parts[1].pieces)).toBe(3)
		expect(pgmRouteChannel(generated.parts[2].pieces)).toBe(4)
	})

	it('does not add LED bg zoom for Transport near-match segment names', () => {
		const segment: SegmentProps = {
			type: SegmentType.STORY,
			payload: { name: 'Transport', externalId: 'seg-transport' },
			parts: [
				{
					type: PartType.Camera,
					rawType: 'Cam',
					rawTitle: 'part-transport-cam',
					payload: {
						externalId: 'part-transport-cam',
						name: 'Transport cam',
						script: '',
						input: { id: 1, type: SourceType.Camera },
						duration: 5000,
					},
					objects: [],
				},
			],
		}

		const generated = generateParts(
			mockSegmentContext(),
			segment,
			createCountupRevealClaim(),
			createLookSlotSequence()
		)
		expect(generated.parts[0].pieces.some((piece) => piece.externalId.endsWith('_led_bg_zoom'))).toBe(false)
	})

	it('Intro holds Full underlay route://4 beneath the PGM overlay', () => {
		const exportData = loadSmokeRundownExport()
		const segment = convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, 'seg-intro'))
		const introPart = segment.parts.find((part) => part.type === PartType.Intro)
		expect(introPart).toBeDefined()
		if (!introPart) return

		const partContext = new PartContext(mockSegmentContext(), introPart.payload.externalId)
		const result = generateIntroPart(partContext, introPart as PartProps<IntroProps>, 'B')
		expect(pgmRouteChannel(result.pieces)).toBe(4)
		expect(pgmRouteFile(result.pieces)).toBe('route://4')
		expect(result.pieces.some((piece) => piece.name.startsWith('Intro |'))).toBe(true)
	})

	it('SYN L3D CLEAR uses pgm_layer_clear so VO is not exclusive-group pruned', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-tema-1')
		const intermediate = convertIngestData(mockIngestContext, ingest)
		const generated = generateParts(mockSegmentContext(), intermediate, undefined, createLookSlotSequence())
		// Pinned smoke SYN parts are part-tema-1-*-syn-*.
		const synWithL3d = generated.parts.find(
			(part) =>
				part.pieces.some((piece) => piece.sourceLayerId === (SourceLayer.VO as string)) &&
				part.pieces.some((piece) => piece.sourceLayerId === (SourceLayer.PgmLowerThird as string)) &&
				part.pieces.some((piece) => piece.externalId?.endsWith('_l3d_clear'))
		)
		expect(
			synWithL3d,
			`expected a tema-1 SYN with VO+L3D+CLEAR; got ${generated.parts.map((p) => p.part.externalId).join(',')}`
		).toBeDefined()
		if (!synWithL3d) return

		const vo = synWithL3d.pieces.find((piece) => piece.sourceLayerId === (SourceLayer.VO as string))
		const l3dClear = synWithL3d.pieces.find((piece) => piece.externalId?.endsWith('_l3d_clear'))
		const l3d = synWithL3d.pieces.find((piece) => piece.sourceLayerId === (SourceLayer.PgmLowerThird as string))
		expect(vo).toBeDefined()
		expect(l3d).toBeDefined()
		expect(l3dClear).toBeDefined()
		expect(l3dClear?.sourceLayerId).toBe(SourceLayer.PgmLayerClear)
		expect(l3dClear?.sourceLayerId).not.toBe(SourceLayer.GFX)
		expect(l3dClear?.sourceLayerId).not.toBe(SourceLayer.PgmLowerThird)
	})

	it('SJV / second ŠPORT keep VO beside L3D CLEAR on pgm_layer_clear', () => {
		const exportData = loadSmokeRundownExport()
		const lookSlots = createLookSlotSequence()
		for (const segmentId of ['seg-sjv', 'seg-sport'] as const) {
			const generated = generateParts(
				mockSegmentContext(),
				convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, segmentId)),
				undefined,
				lookSlots
			)
			// SYN VOs only — parts without a VO clip have no VO piece to check.
			const voParts = generated.parts.filter((part) =>
				part.pieces.some((piece) => piece.sourceLayerId === (SourceLayer.VO as string))
			)
			expect(voParts.length, `${segmentId} should have ≥2 SYN VOs`).toBeGreaterThanOrEqual(2)
			for (const part of voParts) {
				const l3dClear = part.pieces.find((piece) => piece.externalId?.endsWith('_l3d_clear'))
				expect(l3dClear, `${part.part.externalId} L3D CLEAR`).toBeDefined()
				expect(l3dClear?.sourceLayerId).toBe(SourceLayer.PgmLayerClear)
				expect(l3dClear?.sourceLayerId).not.toBe(SourceLayer.GFX)
			}
			// SJV/ŠPORT straps hold until the next manual Take — a finite enable.duration
			// hid them mid-part on overrun and showed a second piece countdown.
			const straps = generated.parts.flatMap((part) =>
				part.pieces.filter((piece) =>
					(piece.content.timelineObjects ?? []).some(
						(obj) =>
							(obj.content as TSR.TimelineContentCCGTemplate).type ===
								TSR.TimelineContentTypeCasparCg.TEMPLATE &&
							/gfx\/l3d-(sjv|sport)/.test(
								String((obj.content as TSR.TimelineContentCCGTemplate).name ?? '')
							)
					)
				)
			)
			expect(straps.length, `${segmentId} strap pieces`).toBeGreaterThanOrEqual(2)
			for (const strap of straps) {
				expect(Array.isArray(strap.enable) ? undefined : strap.enable?.duration).toBeUndefined()
			}
		}
	})

	it('ZAVER + AVIZO composes the Full look on idle look: no db_loop frame, windowed avízo ILU, fullscreen cam', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-outro')
		const intermediate = convertIngestData(mockIngestContext, ingest)
		// Segment history: leave-weather teardown needs Počasie as ranked predecessor.
		beginVmixBedGeneration(
			'spravy-v3-smoke',
			exportData.segments.map((segment) => ({ externalId: segment.id, rank: 0, name: segment.name }))
		)
		const generated = generateParts(
			mockSegmentContext(),
			intermediate,
			createCountupRevealClaim(),
			createLookSlotSequence()
		)
		const zaver = generated.parts.find((part) =>
			part.pieces.some((piece) =>
				(piece.content.timelineObjects ?? []).some(
					(obj) =>
						obj.layer === CasparCGLayers.CasparCGIluPlayer &&
						String((obj.content as { file?: string }).file || '').length > 0 &&
						(obj.content as { file?: string }).file !== 'EMPTY'
				)
			)
		)
		expect(zaver).toBeDefined()
		if (!zaver) return

		const zaverIngest = intermediate.parts.find((part) => part.payload.externalId === zaver.part.externalId)
		expect(zaverIngest).toBeDefined()
		if (!zaverIngest) return

		expect(isDoubleBoxLook(zaverIngest.rawType, zaverIngest.objects)).toBe(false)

		const timeline = zaver.pieces.flatMap((piece) => piece.content.timelineObjects ?? [])
		// Fresh sequence: first look-bearing claims idle A → route://3.
		expect(pgmRouteChannel(zaver.pieces)).toBe(3)
		expect(pgmRouteFile(zaver.pieces)).toBe('route://3')
		const liveDbLoop = (layer: CasparCGLayers) =>
			timeline.some(
				(obj) =>
					obj.layer === layer &&
					(obj.content as { type?: string; file?: string }).type === TSR.TimelineContentTypeCasparCg.MEDIA &&
					(obj.content as { file?: string }).file !== 'EMPTY' &&
					String((obj.content as { file?: string }).file || '').length > 0
			)
		// No shell: ZAVER is a Full look — db_loop frame stays off on both slots.
		expect(liveDbLoop(LOOK_A_LAYERS.doubleBoxLoop)).toBe(false)
		expect(liveDbLoop(LOOK_B_LAYERS.doubleBoxLoop)).toBe(false)
		// Look CAM is fullscreen (route://5) — the look is a plain Full cam.
		const lookACam = timeline.find(
			(obj) => obj.layer === LOOK_A_LAYERS.camera && (obj.content as { file?: string }).file !== 'EMPTY'
		)
		expect(lookACam?.content).toMatchObject({
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: 'route://5',
		})
		expect((lookACam?.content as { mixer?: { fill?: unknown } }).mixer?.fill).toEqual(PGM_FULLSCREEN_CAMERA_FILL)
		// Avízo is LED-only: no clip on the look ILU layer over the cam.
		const lookIlu = timeline.find(
			(obj) =>
				obj.layer === LOOK_A_LAYERS.ilu &&
				(obj.content as { file?: string }).file !== 'EMPTY' &&
				String((obj.content as { file?: string }).file || '').length > 0
		)
		expect(lookIlu, 'ZAVER avízo must not play on the look ILU layer').toBeUndefined()

		const clearPiece = zaver.pieces.find((piece) => piece.externalId?.endsWith('_l3d_clear'))
		expect(clearPiece?.sourceLayerId).toBe(SourceLayer.PgmLayerClear)
		// Other-slot ILU EMPTYed under the sting so bg_pocasie cannot linger into závěr.
		const iluEmpty = clearPiece?.content.timelineObjects?.find(
			(obj) => obj.layer === LOOK_B_LAYERS.ilu && (obj.content as { file?: string }).file === 'EMPTY'
		)
		expect(iluEmpty, 'ZAVER must EMPTY other-slot look ILU (leftover weather map)').toBeDefined()
		const ledZaver = timeline.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGIluPlayer &&
				(obj.content as { file?: string }).file !== 'EMPTY' &&
				String((obj.content as { file?: string }).file || '').length > 0
		)
		// Post-weather LED starts at Take — the fullscreen board keeps the wall
		// off-camera, and landing at the cut left the window ~4f after pull-out.
		expect(!Array.isArray(ledZaver?.enable) && ledZaver?.enable.start).toBe(0)
		const wipeOverlay = timeline.find(
			(obj) =>
				obj.layer === CasparCGLayers.CasparCGPgmEffectsPlayer &&
				String((obj.content as { file?: string }).file || '').includes('wipe')
		)
		expect(!Array.isArray(wipeOverlay?.enable) && wipeOverlay?.enable.start).toBe(0)
	})

	it('ad-lib-only gfx/ilu-zaver does not delay other LED ILU on wiped Takes', () => {
		const context = mockSegmentContext()
		const part = { externalId: 'gfx-wiped', title: 'GFX wipe shell' }
		const headlineIlu = {
			enable: { start: 0 },
			externalId: 'headline-ilu',
			name: 'gfx/l3d-headline | Tarabovo',
			lifespan: PieceLifespan.WithinPart,
			sourceLayerId: SourceLayer.IluMedia,
			outputLayerId: 'pgm',
			content: {
				fileName: 'clips/HEADLINE1.mov',
				timelineObjects: [
					{
						id: '',
						enable: { start: 0 },
						layer: CasparCGLayers.CasparCGIluPlayer,
						content: {
							deviceType: TSR.DeviceType.CASPARCG,
							type: TSR.TimelineContentTypeCasparCg.MEDIA,
							file: 'clips/HEADLINE1.mov',
						},
					},
				],
			},
		}
		const objects = [
			{
				id: 'wipe',
				objectType: ObjectType.Video,
				clipName: 'wipes/wipe',
				objectTime: 0,
				duration: 2500,
				attributes: { fileName: 'wipes/wipe.mov', playLayer: 'wipe', cutPoint: 380 },
			},
			{
				id: 'zaver-adlib',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/ilu-zaver',
				objectTime: 0,
				duration: 0,
				isAdlib: true,
				attributes: { iluFile: 'clips/ILU AVIZO.mp4' },
			},
		]
		const pieces = [headlineIlu] as never as Parameters<typeof finalizeHypercomposedPart>[5]
		finalizeHypercomposedPart(context, hybridCasparConfig, part, 'gfx-wiped', objects as never, pieces, 'B')
		const led = pieces[0].content.timelineObjects?.[0]
		// Headline ILU stays at Take — ad-lib zaver must not trigger LED delay.
		expect(!Array.isArray(led?.enable) && led?.enable.start).toBe(0)
	})

	it('active gfx/ilu-zaver LED MEDIA delays to wipe air cut', () => {
		const context = mockSegmentContext()
		const part = { externalId: 'zaver-wiped', title: 'ZAVER' }
		const zaverIlu = {
			enable: { start: 0 },
			externalId: 'zaver-ilu',
			// Leading space mirrors parseGraphic keeping raw clipName while isIluZaver trims.
			name: ' gfx/ilu-zaver | ILU AVIZO',
			lifespan: PieceLifespan.OutOnRundownEnd,
			sourceLayerId: SourceLayer.LowerThird,
			outputLayerId: 'pgm',
			content: {
				fileName: 'clips/ILU AVIZO.mp4',
				timelineObjects: [
					{
						id: '',
						enable: { start: 0 },
						layer: CasparCGLayers.CasparCGIluPlayer,
						content: {
							deviceType: TSR.DeviceType.CASPARCG,
							type: TSR.TimelineContentTypeCasparCg.MEDIA,
							file: 'clips/ILU AVIZO.mp4',
						},
					},
				],
			},
		}
		const objects = [
			{
				id: 'wipe',
				objectType: ObjectType.Video,
				clipName: 'wipes/wipe',
				objectTime: 0,
				duration: 2500,
				attributes: { fileName: 'wipes/wipe.mov', playLayer: 'wipe', cutPoint: 380 },
			},
			{
				id: 'zaver',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/ilu-zaver',
				objectTime: 0,
				duration: 19000,
				isAdlib: false,
				attributes: { iluFile: 'clips/ILU AVIZO.mp4' },
			},
		]
		const pieces = [zaverIlu] as never as Parameters<typeof finalizeHypercomposedPart>[5]
		finalizeHypercomposedPart(
			context,
			hybridCasparConfig,
			part,
			'zaver-wiped',
			objects as never,
			pieces,
			'B',
			undefined,
			undefined,
			undefined,
			false
		)
		const led = pieces[0].content.timelineObjects?.[0]
		expect(!Array.isArray(led?.enable) && led?.enable.start).toBe(WIPE_AIR_CUT_MS)
	})

	it('wipe into ZAVER with avízo already on LED keeps it playing (Cam/SYN interleave)', () => {
		const context = mockSegmentContext()
		const part = { externalId: 'zaver-wiped', title: 'ZAVER' }
		const zaverIlu = {
			enable: { start: 0 },
			externalId: 'zaver-ilu',
			name: ' gfx/ilu-zaver | ILU AVIZO',
			lifespan: PieceLifespan.OutOnRundownEnd,
			sourceLayerId: SourceLayer.LowerThird,
			outputLayerId: 'pgm',
			content: {
				fileName: 'clips/ILU AVIZO.mp4',
				timelineObjects: [
					{
						id: '',
						enable: { start: 0 },
						layer: CasparCGLayers.CasparCGIluPlayer,
						content: {
							deviceType: TSR.DeviceType.CASPARCG,
							type: TSR.TimelineContentTypeCasparCg.MEDIA,
							file: 'clips/ILU AVIZO.mp4',
						},
					},
				],
			},
		}
		const objects = [
			{
				id: 'wipe',
				objectType: ObjectType.Video,
				clipName: 'wipes/wipe',
				objectTime: 0,
				duration: 2500,
				attributes: { fileName: 'wipes/wipe.mov', playLayer: 'wipe', cutPoint: 380 },
			},
			{
				id: 'zaver',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/ilu-zaver',
				objectTime: 0,
				duration: 19000,
				isAdlib: false,
				attributes: { iluFile: 'clips/ILU AVIZO.mp4' },
			},
		]
		const pieces = [zaverIlu] as never as Parameters<typeof finalizeHypercomposedPart>[5]
		// iluZaverOnAir=true — a wipe between záver blocks must not EMPTY the
		// on-air LED clip: identical content at 0 diffs to a TSR no-op.
		finalizeHypercomposedPart(
			context,
			hybridCasparConfig,
			part,
			'zaver-wiped',
			objects as never,
			pieces,
			'B',
			undefined,
			undefined,
			undefined,
			false,
			true
		)
		const led = pieces[0].content.timelineObjects?.[0]
		expect(!Array.isArray(led?.enable) && led?.enable.start).toBe(0)
	})

	it('wipe into ZAVER without previous Počasie lands a fresh avízo at the air cut', () => {
		const context = mockSegmentContext()
		const part = { externalId: 'zaver-wiped', title: 'ZAVER' }
		const zaverIlu = {
			enable: { start: 0 },
			externalId: 'zaver-ilu',
			name: ' gfx/ilu-zaver | ILU AVIZO',
			lifespan: PieceLifespan.OutOnRundownEnd,
			sourceLayerId: SourceLayer.LowerThird,
			outputLayerId: 'pgm',
			content: {
				fileName: 'clips/ILU AVIZO.mp4',
				timelineObjects: [
					{
						id: '',
						enable: { start: 0 },
						layer: CasparCGLayers.CasparCGIluPlayer,
						content: {
							deviceType: TSR.DeviceType.CASPARCG,
							type: TSR.TimelineContentTypeCasparCg.MEDIA,
							file: 'clips/ILU AVIZO.mp4',
						},
					},
				],
			},
		}
		const objects = [
			{
				id: 'wipe',
				objectType: ObjectType.Video,
				clipName: 'wipes/wipe',
				objectTime: 0,
				duration: 2500,
				attributes: { fileName: 'wipes/wipe.mov', playLayer: 'wipe', cutPoint: 380 },
			},
			{
				id: 'zaver',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/ilu-zaver',
				objectTime: 0,
				duration: 19000,
				isAdlib: false,
				attributes: { iluFile: 'clips/ILU AVIZO.mp4' },
			},
		]
		const pieces = [zaverIlu] as never as Parameters<typeof finalizeHypercomposedPart>[5]
		// No leave-weather teardown, avízo not yet on the wall — it appears
		// with the picture cut, not at Take 0 mid-wipe.
		finalizeHypercomposedPart(
			context,
			hybridCasparConfig,
			part,
			'zaver-wiped',
			objects as never,
			pieces,
			'B',
			undefined,
			undefined,
			undefined,
			false,
			false
		)
		const led = pieces[0].content.timelineObjects?.[0]
		expect(!Array.isArray(led?.enable) && led?.enable.start).toBe(WIPE_AIR_CUT_MS)
	})

	for (const [previousSlot, otherLayers] of [
		['A', LOOK_A_LAYERS],
		['B', LOOK_B_LAYERS],
	] as const) {
		it(`wiped ZAVER after DoubleBox holds other-slot clears + route until cover (no early clear, prev=${previousSlot})`, () => {
			const exportData = loadSmokeRundownExport()
			const ingest = smokeExportToIngestSegment(exportData, 'seg-outro')
			const intermediate = convertIngestData(mockIngestContext, ingest)
			// Segment history: leave-weather teardown needs Počasie as ranked predecessor.
			beginVmixBedGeneration(
				'spravy-v3-smoke',
				exportData.segments.map((segment) => ({ externalId: segment.id, rank: 0, name: segment.name }))
			)
			// Previous look was DoubleBox (ch3 on PGM) — claim the slot before generating ZAVER.
			const lookSlots = createLookSlotSequence()
			lookSlots.claim(previousSlot)
			const generated = generateParts(mockSegmentContext(), intermediate, createCountupRevealClaim(), lookSlots)
			const zaver = generated.parts.find((part) =>
				part.pieces.some((piece) =>
					(piece.content.timelineObjects ?? []).some(
						(obj) =>
							obj.layer === CasparCGLayers.CasparCGIluPlayer &&
							String((obj.content as { file?: string }).file || '').length > 0 &&
							(obj.content as { file?: string }).file !== 'EMPTY'
					)
				)
			)
			expect(zaver).toBeDefined()
			if (!zaver) return
			expect(zaver.part.inTransition?.previousPartKeepaliveDuration).toBe(LEAVE_WEATHER_HIDE_MS)

			// Leave-weather ZAVER holds the outgoing (other-slot) picture under solid cover:
			// the PGM route switch and the other-slot clears both land at LEAVE_WEATHER_HIDE_MS,
			// not the bare air cut — otherwise the outgoing frame is cut a frame before the
			// wipe fully covers.
			const routeFlip = (
				findLivePgmRouteObj(zaver.pieces)?.keyframes?.[0]?.enable as { start?: number } | undefined
			)?.start
			expect(routeFlip).toBe(LEAVE_WEATHER_HIDE_MS)

			const clearPiece = zaver.pieces.find((piece) => piece.externalId?.endsWith('_l3d_clear'))
			const otherSlotLayers = [
				otherLayers.doubleBoxLoop,
				otherLayers.camera,
				otherLayers.ilu,
				otherLayers.lowerThird,
			]
			for (const layer of otherSlotLayers) {
				const empties = (clearPiece?.content.timelineObjects ?? []).filter(
					(obj) => obj.layer === layer && (obj.content as { file?: string }).file === 'EMPTY'
				)
				expect(empties.length, `${layer} EMPTY`).toBeGreaterThanOrEqual(1)
				for (const obj of empties) {
					const enable = obj.enable
					expect(Array.isArray(enable)).toBe(false)
					if (Array.isArray(enable) || !enable) continue
					expect(typeof enable.start).toBe('number')
					expect(enable.start, `no ${layer} EMPTY before cover cut`).toBeGreaterThanOrEqual(WIPE_AIR_CUT_MS)
				}
				// Held under solid cover with the route — none may still clear at the bare air cut.
				expect(empties.some((obj) => !Array.isArray(obj.enable) && obj.enable?.start === WIPE_AIR_CUT_MS)).toBe(
					false
				)
				expect(
					empties.length > 0 &&
						empties.every(
							(obj) => !Array.isArray(obj.enable) && obj.enable?.start === LEAVE_WEATHER_HIDE_MS
						)
				).toBe(true)
			}
		})
	}

	it('wiped L3D enable is Take-relative (wipe end); CLEAR EMPTY has no preroll', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-tema-1')
		const syn = ingest.parts.find((part) => {
			const payload = part.payload as { type?: string; pieces?: Array<{ objectType: string }> }
			return (
				payload.type === 'VO' ||
				(payload.pieces ?? []).some((piece) => piece.objectType.toLowerCase() === 'video')
			)
		})
		expect(syn, 'tema-1 should have a SYN/VO part').toBeDefined()
		if (!syn) return
		const payload = syn.payload as {
			pieces: Array<{
				id: string
				objectType: string
				objectTime?: number
				duration?: number
				clipName?: string
				attributes: Record<string, unknown>
			}>
		}
		if (!payload.pieces.some((piece) => piece.objectType.toLowerCase() === 'wipe')) {
			payload.pieces.push({
				id: `${syn.externalId}-wipe`,
				objectType: 'wipe',
				objectTime: 0,
				duration: 0,
				clipName: '',
				attributes: { fileName: 'wipes/wipe', transition: 'test' },
			})
		}
		const segment = convertIngestData(mockIngestContext, ingest)
		const synPart = segment.parts.find((part) => part.payload.externalId === syn.externalId)
		expect(synPart).toBeDefined()
		if (!synPart) return

		const partContext = new PartContext(mockSegmentContext(), synPart.payload.externalId)
		const result = generateVOPart(partContext, synPart as PartProps<VOProps>, 'B')
		expect(result.part.inTransition?.previousPartKeepaliveDuration).toBe(WIPE_AIR_CUT_MS)
		expect(result.part.autoNext).toBe(false)
		const l3d = result.pieces
			.flatMap((piece) => (piece.content.timelineObjects ?? []).map((obj) => ({ piece, obj })))
			.find(
				({ obj }) =>
					obj.layer === LOOK_B_LAYERS.lowerThird &&
					(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
			)
		expect(l3d).toBeDefined()
		if (!l3d) return
		// L3D templates must not inherit look preroll — Sofie held ADD until Take+preroll+enable.
		// casparcgLatency (~50) on the piece is fine; look preroll (~1500) is not.
		expect(l3d.piece.prerollDuration ?? 0).toBeLessThan(DEFAULT_LOOK_PREROLL_MS)
		const wipeDurationMs = 2500
		// Earliest L3D on this Take (multi-name SYN parts have later timed L3Ds).
		const earliestObjectTimeMs = result.pieces
			.filter((piece) =>
				(piece.content.timelineObjects ?? []).some(
					(obj) =>
						obj.layer === LOOK_B_LAYERS.lowerThird &&
						(obj.content as TSR.TimelineContentCCGTemplate).type ===
							TSR.TimelineContentTypeCasparCg.TEMPLATE
				)
			)
			.reduce((min, piece) => {
				const start = typeof piece.enable?.start === 'number' ? piece.enable.start : 0
				return Math.min(min, start)
			}, Number.POSITIVE_INFINITY)
		expect(earliestObjectTimeMs).toBeLessThan(Number.POSITIVE_INFINITY)
		const objectTimeMs = typeof l3d.piece.enable?.start === 'number' ? l3d.piece.enable.start : 0
		// start:0 → after wipe; start under sting → land at wipe end (object delay shrinks).
		const expectedObjStart =
			objectTimeMs === 0 ? wipeDurationMs : objectTimeMs < wipeDurationMs ? wipeDurationMs - objectTimeMs : 0
		expect(!Array.isArray(l3d.obj.enable) && l3d.obj.enable.start).toBe(expectedObjStart)

		const lookMedia = result.pieces
			.flatMap((piece) => piece.content.timelineObjects ?? [])
			.find(
				(obj) =>
					obj.layer === LOOK_B_LAYERS.clip &&
					(obj.content as TSR.TimelineContentCCGMedia).type === TSR.TimelineContentTypeCasparCg.MEDIA &&
					(obj.content as TSR.TimelineContentCCGMedia).file !== 'EMPTY'
			)
		expect(lookMedia).toBeDefined()
		// No previousLookSlot → idle Full channel: LOAD from Take, hot PLAY at air cut.
		expect(!Array.isArray(lookMedia?.enable) && lookMedia?.enable.start).toBe(0)
		expect((lookMedia?.content as TSR.TimelineContentCCGMedia).playing).toBe(false)
		expect(
			(lookMedia?.keyframes ?? []).some(
				(kf) =>
					!Array.isArray(kf.enable) &&
					kf.enable?.start === WIPE_AIR_CUT_MS &&
					(kf.content as { playing?: boolean } | undefined)?.playing === true
			)
		).toBe(true)

		const clearPiece = result.pieces.find((piece) => piece.externalId?.endsWith('_l3d_clear'))
		expect(clearPiece?.prerollDuration ?? 0).toBe(0)
		const l3dEmpty = clearPiece?.content.timelineObjects?.find(
			(obj) => obj.layer === LOOK_B_LAYERS.lowerThird && (obj.content as { file?: string }).file === 'EMPTY'
		)
		const clearUntil = Math.max(wipeDurationMs, earliestObjectTimeMs)
		expect(l3dEmpty?.enable).toEqual({ start: 0, duration: clearUntil })
	})

	it('non-weather Full parts pulse-clear ILU (finite) so keepalive cannot kill next bg_pocasie', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-sport')
		const intermediate = convertIngestData(mockIngestContext, ingest)
		const generated = generateParts(mockSegmentContext(), intermediate, undefined, createLookSlotSequence())
		const sportVo = generated.parts.find((part) =>
			part.pieces.some((piece) => piece.sourceLayerId === (SourceLayer.VO as string))
		)
		expect(sportVo).toBeDefined()
		if (!sportVo) return

		const clearPiece = sportVo.pieces.find((piece) => piece.externalId?.endsWith('_l3d_clear'))
		const iluEmpty = clearPiece?.content.timelineObjects?.find(
			(obj) =>
				(obj.layer === LOOK_A_LAYERS.ilu || obj.layer === LOOK_B_LAYERS.ilu) &&
				(obj.content as { file?: string }).file === 'EMPTY'
		)
		expect(iluEmpty).toBeDefined()
		const sportIluClearMs =
			!Array.isArray(iluEmpty?.enable) && typeof iluEmpty?.enable.duration === 'number'
				? iluEmpty.enable.duration
				: Number.POSITIVE_INFINITY
		expect(sportIluClearMs).toBeLessThan(60_000)
	})

	it('first sport L3D CLEAR covers objectTime so previous CG cannot gap-fill before ADD', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-sport')
		const intermediate = convertIngestData(mockIngestContext, ingest)
		const generated = generateParts(mockSegmentContext(), intermediate, undefined, createLookSlotSequence())
		const sportFirst = generated.parts.find((part) =>
			part.pieces.some((piece) => piece.name === 'BG music C' || piece.name === 'BG music C (Šport)')
		)
		expect(sportFirst).toBeDefined()
		if (!sportFirst) return

		expect(sportFirst.part.autoNext).toBe(false)
		// Ping-pong idle channel: keepalive at full air cut (not same-slot lead).
		expect(sportFirst.part.inTransition?.previousPartKeepaliveDuration).toBe(THEMED_WIPE_AIR_CUT_MS)

		// Full wipe: do not EMPTY the live clip (black blink under wipe). Kill stray db_loop on other slot.
		const clearPiece = sportFirst.pieces.find((piece) => piece.externalId?.endsWith('_l3d_clear'))
		const lookClipEmpty = clearPiece?.content.timelineObjects?.find(
			(obj) =>
				(obj.layer === LOOK_A_LAYERS.clip || obj.layer === LOOK_B_LAYERS.clip) &&
				(obj.content as { file?: string }).file === 'EMPTY'
		)
		expect(lookClipEmpty).toBeUndefined()
		const otherDbEmpty = clearPiece?.content.timelineObjects?.find(
			(obj) =>
				(obj.layer === LOOK_A_LAYERS.doubleBoxLoop || obj.layer === LOOK_B_LAYERS.doubleBoxLoop) &&
				(obj.content as { file?: string }).file === 'EMPTY'
		)
		expect(otherDbEmpty, 'wiped Full must EMPTY other-slot db_loop').toBeDefined()
		expect(otherDbEmpty?.enable).toEqual({ start: 0 })

		const voPiece = sportFirst.pieces.find((piece) => piece.sourceLayerId === (SourceLayer.VO as string))
		expect(voPiece).toBeDefined()
		// Hold last frame: no piece.enable.duration (loop:false alone is not enough).
		expect(voPiece?.enable).toEqual({ start: 0 })
		expect(
			(voPiece?.content.timelineObjects ?? []).some(
				(obj) => (obj.content as TSR.TimelineContentCCGMedia).loop === false
			)
		).toBe(true)

		const l3d = sportFirst.pieces
			.flatMap((piece) => (piece.content.timelineObjects ?? []).map((obj) => ({ piece, obj })))
			.find(
				({ obj }) =>
					(obj.layer === LOOK_A_LAYERS.lowerThird || obj.layer === LOOK_B_LAYERS.lowerThird) &&
					(obj.content as TSR.TimelineContentCCGTemplate).type === TSR.TimelineContentTypeCasparCg.TEMPLATE
			)
		expect(l3d).toBeDefined()
		if (!l3d) return
		const objectTimeMs = typeof l3d.piece.enable?.start === 'number' ? l3d.piece.enable.start : 0
		expect(objectTimeMs).toBeGreaterThanOrEqual(1000)
		const wipeDurationMs = resolveWipeDurationMs(2500, 'wipes/wipe_sport')
		// start:1s falls under sting → object delay lands ADD at wipe end (Take-relative).
		expect(!Array.isArray(l3d.obj.enable) && l3d.obj.enable.start).toBe(wipeDurationMs - objectTimeMs)

		const l3dEmpty = clearPiece?.content.timelineObjects?.find(
			(obj) =>
				(obj.layer === LOOK_A_LAYERS.lowerThird || obj.layer === LOOK_B_LAYERS.lowerThird) &&
				(obj.content as { file?: string }).file === 'EMPTY'
		)
		expect(l3dEmpty?.enable).toEqual({ start: 0, duration: Math.max(wipeDurationMs, objectTimeMs) })
	})

	it('smoke CSV contract: look ping-pong, tema wipe overlay, SJV themed EffectsPlayer', () => {
		const exportData = loadSmokeRundownExport()
		const lookSlots = createLookSlotSequence()
		const countup = createCountupRevealClaim()

		const gen = (segmentId: string) =>
			generateParts(
				mockSegmentContext(),
				convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, segmentId)),
				countup,
				lookSlots
			)

		const headlines = gen('seg-headlines')
		const hlChannels = headlines.parts.map((part) => pgmRouteChannel(part.pieces))
		expect(hlChannels).toEqual([3, 4, 3])
		for (const part of headlines.parts) {
			expect(part.pieces.some((piece) => piece.externalId.endsWith('_full_bg_loop'))).toBe(true)
		}

		const introSeg = gen('seg-intro')
		const intro = introSeg.parts.find((part) => part.part.externalId === 'part-intro-1-intro')
		const privitanie = introSeg.parts.find((part) => part.part.externalId === 'part-intro-2-gabriela-kajt-rov')
		// After headlines ended on A: Intro claims idle B; Privítanie claims idle A.
		expect(pgmRouteChannel(intro?.pieces ?? [])).toBe(4)
		expect(pgmRouteChannel(privitanie?.pieces ?? [])).toBe(3)
		expect(privitanie?.pieces.some((piece) => piece.externalId.endsWith('_full_bg_loop'))).toBe(true)

		const tema1 = gen('seg-tema-1')
		const db = tema1.parts.find((part) => part.part.externalId === 'part-tema-1-1-ilu-fico-tarabu')
		const syn = tema1.parts.find((part) => part.part.externalId === 'part-tema-1-2-syn-cluster-taraba')
		const dbCh = pgmRouteChannel(db?.pieces ?? [])
		const synCh = pgmRouteChannel(syn?.pieces ?? [])
		expect(dbCh).toBeDefined()
		expect(synCh).toBeDefined()
		expect(dbCh).not.toBe(synCh)
		const dbRoute = findLivePgmRouteObj(db?.pieces ?? [])
		expect(routeSwitchStartMs(dbRoute ?? {})).toBe(TEMA_WIPE_AIR_CUT_MS)
		expect((dbRoute?.content as TSR.TimelineContentCCGMedia).transitions?.inTransition).toBeUndefined()
		expect(
			(db?.pieces ?? [])
				.flatMap((piece) => piece.content.timelineObjects ?? [])
				.some((obj) => obj.layer === CasparCGLayers.CasparCGPgmEffectsPlayer)
		).toBe(true)
		expect(db?.pieces.some((piece) => piece.externalId.endsWith('_led_bg_zoom'))).toBe(true)
		expect(syn?.pieces.some((piece) => piece.externalId.endsWith('_led_bg_zoom'))).toBe(true)

		const sjv = gen('seg-sjv')
		const sjvSyn = sjv.parts.find((part) => part.part.externalId === 'part-sjv-1-litva')
		expect([3, 4]).toContain(pgmRouteChannel(sjvSyn?.pieces ?? []))
		const sjvTimeline = (sjvSyn?.pieces ?? []).flatMap((piece) => piece.content.timelineObjects ?? [])
		expect(sjvTimeline.some((obj) => obj.layer === CasparCGLayers.CasparCGPgmEffectsPlayerSjv)).toBe(true)
		expect(sjvTimeline.some((obj) => obj.layer === CasparCGLayers.CasparCGPgmEffectsPlayer)).toBe(false)
		const sjvRoute = findLivePgmRouteObj(sjvSyn?.pieces ?? [])
		expect(routeSwitchStartMs(sjvRoute ?? {})).toBe(THEMED_WIPE_AIR_CUT_MS)
		expect((sjvRoute?.content as TSR.TimelineContentCCGMedia).transitions?.inTransition).toBeUndefined()
	})
})
