import { describe, expect, it } from 'vitest'

import { TSR } from '@sofie-automation/blueprints-integration'

import { CameraProps, PartProps, PartType, SegmentType } from '../base/showstyle/definitions/index.js'
import {
	createCountupRevealPiece,
	delayCountupRevealToWipeEnd,
	retimeCountupRevealPieceForShowClock,
} from '../base/showstyle/helpers/countupReveal.js'
import { getHeadlineSfxVolume } from '../base/showstyle/helpers/headlineSfx.js'
import { createLookSlotSequence } from '../base/showstyle/helpers/pgmLook.js'
import { generateParts } from '../base/showstyle/part-adapters/index.js'
import { convertIngestData } from '../base/showstyle/sofie-editor-parsers/index.js'
import { SourceType, VisionMixerDevice } from '../base/studio/helpers/config.js'
import { CasparCGLayers } from '../base/studio/layers.js'
import { PartContext } from '../common/context.js'
import { ObjectType } from '../common/definitions/objects.js'
import {
	hybridCasparConfig,
	loadSmokeRundownExport,
	mockIngestContext,
	mockSegmentContext,
	smokeExportToIngestSegment,
} from './helpers/smokeRundownIngest.js'

function doubleBoxPart(externalId: string, withPocitadlo: boolean): PartProps<CameraProps> {
	return {
		type: PartType.Camera,
		rawType: 'DoubleBox',
		rawTitle: externalId,
		payload: {
			externalId,
			name: externalId,
			script: '',
			input: { id: 1, type: SourceType.Camera },
			duration: 8000,
		},
		objects: [
			{
				id: `ilu-${externalId}`,
				objectType: ObjectType.Graphic,
				clipName: 'gfx/doublebox-ilu',
				objectTime: 0,
				duration: 8000,
				isAdlib: false,
				attributes: { iluFile: 'clips/test.mp4' },
			},
			...(withPocitadlo
				? [
						{
							id: `pocitadlo-${externalId}`,
							objectType: ObjectType.Graphic as const,
							clipName: 'gfx/logo-bug',
							objectTime: 0,
							duration: 0,
							isAdlib: false,
							attributes: {},
						},
					]
				: []),
		],
	}
}

function storySegment(segmentId: string, parts: PartProps<CameraProps>[]) {
	return {
		type: SegmentType.STORY,
		payload: { name: segmentId, externalId: segmentId, rank: 0 },
		parts,
	}
}

const revealPieces = <T extends { externalId: string }>(pieces: T[]): T[] =>
	pieces.filter((piece) => piece.externalId.endsWith('_countup_reveal'))

describe('countup reveal — editorial Počítadlo piece', () => {
	it('generates the reveal piece only on the part carrying the logo-bug object', () => {
		const generated = generateParts(
			mockSegmentContext(),
			storySegment('seg-tema', [doubleBoxPart('part-db-1', true), doubleBoxPart('part-db-2', false)]),
			createLookSlotSequence()
		)

		expect(revealPieces(generated.parts[0].pieces)).toHaveLength(1)
		expect(revealPieces(generated.parts[1].pieces)).toHaveLength(0)
	})

	it('never auto-injects the countup on DoubleBox parts without the editorial piece', () => {
		const generated = generateParts(
			mockSegmentContext(),
			storySegment('seg-tema', [doubleBoxPart('part-db-1', false), doubleBoxPart('part-db-2', false)]),
			createLookSlotSequence()
		)

		expect(generated.parts.flatMap((part) => revealPieces(part.pieces))).toHaveLength(0)
	})

	it('does not emit a plain gfx/logo-bug template piece alongside the countup', () => {
		const generated = generateParts(
			mockSegmentContext(),
			storySegment('seg-tema', [doubleBoxPart('part-db-1', true)]),
			createLookSlotSequence()
		)

		const plainTemplate = generated.parts[0].pieces.filter((piece) =>
			(piece.content.timelineObjects ?? []).some((obj) => {
				const content = obj.content as TSR.TimelineContentCCGTemplate
				return content.type === TSR.TimelineContentTypeCasparCg.TEMPLATE && content.name === 'gfx/logo-bug'
			})
		)
		expect(plainTemplate).toHaveLength(0)
	})

	it('ingests the smoke rundown Počítadlo piece onto the first téma DoubleBox', () => {
		const exportData = loadSmokeRundownExport()
		const intermediate = convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, 'seg-tema-1'))
		const generated = generateParts(mockSegmentContext(), intermediate, createLookSlotSequence())

		const first = generated.parts.find((part) => part.part.externalId === 'part-tema-1-1-ilu-fico-tarabu')
		const reveals = revealPieces(first?.pieces ?? [])
		expect(reveals).toHaveLength(1)
		expect(reveals[0].enable).toEqual({ start: 0 })
		expect(
			generated.parts
				.filter((part) => part.part.externalId !== 'part-tema-1-1-ilu-fico-tarabu')
				.flatMap((part) => revealPieces(part.pieces))
		).toHaveLength(0)
	})

	it('delayCountupRevealToWipeCut preloads hidden and reveals the HTML template at the cover cut', () => {
		const ctx = new PartContext(mockSegmentContext(), 'part-db-1')
		const reveal = createCountupRevealPiece(ctx, hybridCasparConfig, 'part-db-1')
		expect(reveal.enable).toEqual({ start: 0 })
		delayCountupRevealToWipeEnd([reveal], 380, hybridCasparConfig)
		expect(reveal.enable).toEqual({ start: 0 })
		const tl = reveal.content.timelineObjects?.[0]
		const content = tl?.content as TSR.TimelineContentCCGTemplate
		expect(content.type).toBe(TSR.TimelineContentTypeCasparCg.TEMPLATE)
		expect(content.name).toBe('gfx/logo-counter')
		expect(content.data).toMatchObject({ hidden: true, showCounter: false })
		expect(tl?.keyframes?.[0]?.enable).toEqual({ start: 380 })
		expect(tl?.keyframes?.[0]?.content).toMatchObject({ data: { hidden: false, showCounter: false } })
		expect(tl?.keyframes?.[1]?.enable).toEqual({ start: 100380 })
		expect(tl?.keyframes?.[1]?.content).toMatchObject({ data: { seconds: 100, showCounter: true } })
	})

	it('honors a nonzero authored start as an exact editorial override, even on wiped Takes', () => {
		const ctx = new PartContext(mockSegmentContext(), 'part-db-1')
		const reveal = createCountupRevealPiece(ctx, hybridCasparConfig, 'part-db-1', { startMs: 2500 })
		// The piece itself stays at the part start so the hidden CG ADD exists before any UPDATE.
		expect(reveal.enable).toEqual({ start: 0 })
		const tl = reveal.content.timelineObjects?.[0]
		expect(tl?.keyframes?.[0]?.enable).toEqual({ start: 2500 })
		expect(tl?.keyframes?.[1]?.enable).toEqual({ start: 102500 })

		delayCountupRevealToWipeEnd([reveal], 380, hybridCasparConfig)
		expect(reveal.content.timelineObjects?.[0]?.keyframes?.[0]?.enable).toEqual({ start: 2500 })
		expect(reveal.content.timelineObjects?.[0]?.keyframes?.[1]?.enable).toEqual({ start: 102500 })
	})

	it('retimes milestone keyframes and counting ticks around the first-Take show clock', () => {
		const ctx = new PartContext(mockSegmentContext(), 'part-db-1')
		const reveal = createCountupRevealPiece(ctx, hybridCasparConfig, 'part-db-1')
		delayCountupRevealToWipeEnd([reveal], 2500, hybridCasparConfig)

		const retimed = retimeCountupRevealPieceForShowClock(reveal, hybridCasparConfig, 38770)
		const tl = retimed.content.timelineObjects?.find((obj) => obj.layer === CasparCGLayers.CasparCGGraphicsLogo)
		const starts = (tl?.keyframes ?? []).map((keyframe) => (keyframe.enable as { start: number }).start)
		expect(starts).toEqual([2500, 61230, 161230, 261230])
		expect(tl?.keyframes?.[1]?.content).toMatchObject({ data: { seconds: 100, showCounter: true } })

		const tickStarts = (retimed.content.timelineObjects ?? [])
			.filter((obj) => obj.layer === CasparCGLayers.CasparCGAudioTickPgm)
			.map((obj) => (obj.enable as { start: number }).start)
		expect(tickStarts).toEqual([61230, 161230, 261230])
		expect(
			(reveal.content.timelineObjects?.[0]?.keyframes ?? []).map((kf) => (kf.enable as { start: number }).start)
		).toEqual([2500, 102500, 202500, 302500])
	})

	it('omits milestones already missed before the logo reveal instead of showing them late', () => {
		const ctx = new PartContext(mockSegmentContext(), 'part-db-1')
		const reveal = createCountupRevealPiece(ctx, hybridCasparConfig, 'part-db-1')
		delayCountupRevealToWipeEnd([reveal], 2500, hybridCasparConfig)

		const retimed = retimeCountupRevealPieceForShowClock(reveal, hybridCasparConfig, 99000)
		const tl = retimed.content.timelineObjects?.find((obj) => obj.layer === CasparCGLayers.CasparCGGraphicsLogo)
		const milestoneKeyframes = (tl?.keyframes ?? []).filter((keyframe) =>
			Number.isFinite((keyframe.content as TSR.TimelineContentCCGTemplate).data?.seconds)
		)
		expect(milestoneKeyframes.map((keyframe) => (keyframe.enable as { start: number }).start)).toEqual([
			101000, 201000,
		])
		expect(
			milestoneKeyframes.map((keyframe) => (keyframe.content as TSR.TimelineContentCCGTemplate).data?.seconds)
		).toEqual([200, 300])
		const tickCount = (retimed.content.timelineObjects ?? []).filter(
			(obj) => obj.layer === CasparCGLayers.CasparCGAudioTickPgm
		).length
		expect(tickCount).toBe(2)
	})

	it('keeps the counter hidden at a 150 s reveal until the first future milestone', () => {
		const ctx = new PartContext(mockSegmentContext(), 'part-db-1')
		const reveal = createCountupRevealPiece(ctx, hybridCasparConfig, 'part-db-1')
		delayCountupRevealToWipeEnd([reveal], 2500, hybridCasparConfig)

		const retimed = retimeCountupRevealPieceForShowClock(reveal, hybridCasparConfig, 150000)
		const tl = retimed.content.timelineObjects?.find((obj) => obj.layer === CasparCGLayers.CasparCGGraphicsLogo)
		const keyframes = tl?.keyframes ?? []
		const revealData = keyframes[0]?.content as TSR.TimelineContentCCGTemplate
		expect(revealData.data).toMatchObject({ hidden: false, showCounter: false })
		expect(revealData.data?.seconds).toBeUndefined()
		expect(keyframes.map((keyframe) => (keyframe.enable as { start: number }).start)).toEqual([2500, 50000, 150000])
		expect(
			keyframes.slice(1).map((keyframe) => (keyframe.content as TSR.TimelineContentCCGTemplate).data?.seconds)
		).toEqual([200, 300])
		const tickStarts = (retimed.content.timelineObjects ?? [])
			.filter((obj) => obj.layer === CasparCGLayers.CasparCGAudioTickPgm)
			.map((obj) => (obj.enable as { start: number }).start)
		expect(tickStarts).toEqual([50000, 150000])
	})

	it('preserves an already-fired milestone while correcting future milestones on air', () => {
		const ctx = new PartContext(mockSegmentContext(), 'part-db-1')
		const reveal = createCountupRevealPiece(ctx, hybridCasparConfig, 'part-db-1')
		const predicted = retimeCountupRevealPieceForShowClock(reveal, hybridCasparConfig, 99800)
		const corrected = retimeCountupRevealPieceForShowClock(predicted, hybridCasparConfig, 99700, {
			preserveScheduledThroughMs: 350,
			changeDeadbandMs: 40,
		})

		const tl = corrected.content.timelineObjects?.find((obj) => obj.layer === CasparCGLayers.CasparCGGraphicsLogo)
		const milestones = (tl?.keyframes ?? [])
			.map((keyframe) => ({
				start: (keyframe.enable as { start: number }).start,
				seconds: (keyframe.content as TSR.TimelineContentCCGTemplate).data?.seconds,
			}))
			.filter((keyframe) => keyframe.seconds !== undefined)
		expect(milestones).toEqual([
			{ seconds: 100, start: 200 },
			{ seconds: 200, start: 100300 },
			{ seconds: 300, start: 200300 },
		])

		const tickStarts = (corrected.content.timelineObjects ?? [])
			.filter((obj) => obj.layer === CasparCGLayers.CasparCGAudioTickPgm)
			.map((obj) => (obj.enable as { start: number }).start)
		expect(tickStarts).toEqual([200, 100300, 200300])
	})

	it('is idempotent and skips corrections inside the one-frame deadband', () => {
		const ctx = new PartContext(mockSegmentContext(), 'part-db-1')
		const reveal = createCountupRevealPiece(ctx, hybridCasparConfig, 'part-db-1')
		const predicted = retimeCountupRevealPieceForShowClock(reveal, hybridCasparConfig, 38770)

		const withinDeadband = retimeCountupRevealPieceForShowClock(predicted, hybridCasparConfig, 38740, {
			preserveScheduledThroughMs: 100,
			changeDeadbandMs: 40,
		})
		expect(withinDeadband).toBe(predicted)

		const exact = retimeCountupRevealPieceForShowClock(predicted, hybridCasparConfig, 38670, {
			preserveScheduledThroughMs: 100,
			changeDeadbandMs: 40,
		})
		expect(exact).not.toBe(predicted)
		const exactAgain = retimeCountupRevealPieceForShowClock(exact, hybridCasparConfig, 38670, {
			preserveScheduledThroughMs: 100,
			changeDeadbandMs: 40,
		})
		expect(exactAgain).toBe(exact)
	})

	it('keeps headline SFX volume defaults independent of the visual-only countup', () => {
		const vmixConfig = {
			...hybridCasparConfig,
			visionMixer: { type: VisionMixerDevice.VMix, host: '127.0.0.1', port: 8088, deviceId: 'vmix0' },
		}
		expect(getHeadlineSfxVolume(hybridCasparConfig)).toBe(1)
		expect(getHeadlineSfxVolume(vmixConfig)).toBe(0.5)
		expect(getHeadlineSfxVolume({ ...vmixConfig, audioLevels: { headlineSfxVolume: 0.8 } })).toBe(0.8)
	})
})
