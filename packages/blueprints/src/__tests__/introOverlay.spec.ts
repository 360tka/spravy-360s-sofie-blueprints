import { describe, expect, it, vi } from 'vitest'

import { PieceLifespan } from '@sofie-automation/blueprints-integration'

import { SourceLayer } from '../base/showstyle/applyconfig/layers.js'
import { IntroProps, PartProps, PartType } from '../base/showstyle/definitions/index.js'
import { parseLayeredVideosFromObjects } from '../base/showstyle/helpers/clips.js'
import { generateParts } from '../base/showstyle/part-adapters/index.js'
import { generateIntroPart } from '../base/showstyle/part-adapters/intro.js'
import { generateOutroPart } from '../base/showstyle/part-adapters/outro.js'
import { convertIngestData } from '../base/showstyle/sofie-editor-parsers/index.js'
import { findIntroOverlayVideo, parseIntro } from '../base/showstyle/sofie-editor-parsers/intro.js'
import { CasparCGLayers } from '../base/studio/layers.js'
import { PartContext } from '../common/context.js'
import { ObjectType } from '../common/definitions/objects.js'
import {
	baseStudioConfig,
	loadSmokeRundownExport,
	mockIngestContext,
	mockSegmentContext,
	smokeExportToIngestSegment,
} from './helpers/smokeRundownIngest.js'
import type { EditorIngestPart } from '../code-copy/rundown-editor/index.js'

describe('intro overlay + bg-loop layered videos', () => {
	const exportData = loadSmokeRundownExport()

	it('parses Intro part with overlay on PGM IntroOverlay (not LED)', () => {
		const segment = convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, 'seg-intro'))
		const introPart = segment.parts.find((part) => part.payload.name === 'Intro')

		expect(introPart?.type).toBe(PartType.Intro)

		const overlay = introPart?.objects.find(
			(obj) =>
				obj.objectType === ObjectType.Video &&
				(obj.attributes as { playLayer?: string }).playLayer === 'effects'
		)
		const bgLoop = introPart?.objects.find(
			(obj) =>
				obj.objectType === ObjectType.Video &&
				(obj.attributes as { playLayer?: string }).playLayer === 'background'
		)

		expect(overlay?.clipName).toContain('assets/intro_michal')
		// Smoke Intro relies on baseline LED loop — no explicit bg-loop piece.
		expect(bgLoop).toBeUndefined()
		expect(introPart).toBeDefined()
		if (!introPart) return

		const partContext = new PartContext(mockSegmentContext(), introPart.payload.externalId)
		const result = generateIntroPart(partContext, introPart as PartProps<IntroProps>)

		const introPiece = result.pieces.find((p) => p.name.startsWith('Intro |'))
		const bgPiece = result.pieces.find((p) => p.name.startsWith('BG loop |'))

		expect(introPiece?.lifespan).toBe(PieceLifespan.WithinPart)
		expect(bgPiece).toBeUndefined()

		const introTl = introPiece?.content.timelineObjects?.[0]

		expect(introTl?.layer).toBe(CasparCGLayers.CasparCGPgmIntroPlayer)
		expect(introPiece?.sourceLayerId).toBe(SourceLayer.PgmIntro)
		expect(introPiece?.content.ignoreMediaObjectStatus).toBe(true)

		// Caspar PLAY omits extension; Package Manager must look up the real .mov on disk.
		const introMedia = introTl?.content as { file?: string } | undefined
		expect(introMedia?.file).toBe('assets/intro_michal')
		expect(introPiece?.expectedPackages?.[0]).toMatchObject({
			content: { filePath: 'assets/intro_michal.mov' },
		})

		// Countup stays off until first wipe→DoubleBox after MOD — Intro must not PLAY it.
		expect(result.pieces.some((piece) => piece.externalId?.includes('_countup_'))).toBe(false)
	})

	it('keeps an Outro part playable when a blank intro placeholder shadows the outro', () => {
		// Post-normalization shape: the outro copy was default-filled by ingest
		// (fileNameDefaulted) and a blank typed-intro placeholder sits next to it.
		// The blank candidate must not veto the playable outro.
		const part = {
			segmentId: 'seg',
			externalId: 'outro-part',
			rank: 0,
			name: 'Outro',
			type: 'outro',
			float: false,
			script: '',
			pieces: [
				{
					id: 'blank-intro',
					objectType: ObjectType.Video,
					objectTime: 0,
					duration: 0,
					clipName: '',
					attributes: { playLayer: 'effects', videoPieceType: 'intro' },
				},
				{
					id: 'outro-clip',
					objectType: ObjectType.Video,
					objectTime: 0,
					duration: 5000,
					clipName: 'assets/outro',
					attributes: {
						playLayer: 'effects',
						videoPieceType: 'outro',
						fileName: 'assets/outro',
						fileNameDefaulted: true,
					},
				},
			],
		} as unknown as EditorIngestPart

		expect(findIntroOverlayVideo(part)?.id).toBe('outro-clip')
		const parsed = parseIntro(part)
		expect(parsed.type).toBe(PartType.Intro)
	})

	it('accepts the outro overlay without a missing-intro warning', () => {
		const ingest = smokeExportToIngestSegment(exportData, 'seg-outro')
		const rawOutro = ingest.parts.find((part) => part.name === 'Outro')
		expect(rawOutro).toBeDefined()
		if (!rawOutro) return
		const rawPayload = rawOutro.payload as { type: string }
		rawPayload.type = 'Outro'

		const segment = convertIngestData(mockIngestContext, ingest)
		const outroPart = segment.parts.find((part) => part.payload.name === 'Outro')
		expect(outroPart?.type).toBe(PartType.Intro)
		if (!outroPart) return

		const notifyUserError = vi.fn()
		const baseContext = mockSegmentContext()
		baseContext.notifyUserError = notifyUserError
		const result = generateOutroPart(
			new PartContext(baseContext, outroPart.payload.externalId),
			outroPart as PartProps<IntroProps>
		)

		expect(result.pieces.some((piece) => piece.name.startsWith('Outro |'))).toBe(true)
		// The Outro adapter must end the beds (fade + stop), not only ramp the mic.
		const bedEnd = result.pieces.find((piece) => piece.name === 'BG music mute (Outro)')
		expect(bedEnd?.lifespan).toBe(PieceLifespan.OutOnRundownEnd)
		expect(
			bedEnd?.content.timelineObjects?.some((obj) => (obj.content as { playing?: boolean }).playing === false)
		).toBe(true)
		expect(result.pieces.some((piece) => piece.name === 'BG music mute (Intro)')).toBe(false)
		// Segment generation routes the RE Outro part to the Outro adapter.
		const routed = generateParts(mockSegmentContext(), segment).parts.find(
			(generated) => generated.part.externalId === outroPart.payload.externalId
		)
		expect(routed?.pieces.some((piece) => piece.name === 'BG music mute (Outro)')).toBe(true)
		expect(notifyUserError.mock.calls.map(([message]) => message)).not.toContain(
			'Missing intro overlay video on timeline'
		)
	})

	it('recovers GFX parts that only have a video as Intro overlay', () => {
		const ingest = smokeExportToIngestSegment(exportData, 'seg-intro')
		ingest.parts.push({
			externalId: 'part-gfx-intro-mistake',
			name: 'Intro mistake',
			payload: {
				segmentId: 'seg-intro',
				externalId: 'part-gfx-intro-mistake',
				rank: 9,
				name: 'Intro mistake',
				type: 'GFX',
				float: false,
				script: '',
				duration: 0,
				pieces: [
					{
						id: 'piece-gfx-video-only',
						objectType: 'video',
						objectTime: 0,
						duration: 0,
						clipName: '',
						attributes: { fileName: 'clips/introMichal.mov' },
					},
				],
			},
		} as (typeof ingest.parts)[number])

		const segment = convertIngestData(mockIngestContext, ingest)
		const recovered = segment.parts.find((part) => part.payload.name === 'Intro mistake')
		expect(recovered?.type).toBe(PartType.Intro)
		expect(
			recovered?.objects.some(
				(obj) =>
					obj.objectType === ObjectType.Video &&
					(obj.attributes as { playLayer?: string }).playLayer === 'effects'
			)
		).toBe(true)
	})

	it('keeps the Intro recovery when subtitles are the only graphic', () => {
		const ingest = smokeExportToIngestSegment(exportData, 'seg-intro')
		ingest.parts.push({
			externalId: 'part-gfx-intro-subs',
			name: 'Intro with subtitles',
			payload: {
				segmentId: 'seg-intro',
				externalId: 'part-gfx-intro-subs',
				rank: 9,
				name: 'Intro with subtitles',
				type: 'GFX',
				float: false,
				script: '',
				duration: 0,
				pieces: [
					{
						id: 'piece-gfx-subs-video',
						objectType: 'video',
						objectTime: 0,
						duration: 0,
						clipName: '',
						attributes: { fileName: 'clips/introMichal.mov' },
					},
					{
						id: 'piece-gfx-subs',
						objectType: 'subtitles',
						objectTime: 0,
						duration: 0,
						clipName: '',
						attributes: {},
					},
				],
			},
		} as (typeof ingest.parts)[number])

		const segment = convertIngestData(mockIngestContext, ingest)
		const recovered = segment.parts.find((part) => part.payload.name === 'Intro with subtitles')
		expect(recovered?.type).toBe(PartType.Intro)
		expect(recovered?.objects.some((obj) => obj.clipName === 'gfx/subtitles')).toBe(true)
	})

	it('does not turn layered videos into adlibs', () => {
		const segment = convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, 'seg-intro'))
		const introPart = segment.parts.find((part) => part.payload.name === 'Intro')
		const layered = parseLayeredVideosFromObjects(
			{ getHashId: (s: string) => s } as never,
			baseStudioConfig,
			introPart?.objects ?? []
		)
		// Smoke Intro: overlay only (no bg-loop / wipe on this part).
		expect(layered.length).toBe(1)
		expect(layered.map((piece) => piece.name)).toEqual([expect.stringMatching(/^Intro \|/)])
	})
})
