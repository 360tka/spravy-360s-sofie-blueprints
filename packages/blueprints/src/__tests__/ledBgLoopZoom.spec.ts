import { describe, expect, it } from 'vitest'

import { ICommonContext, PieceLifespan, TSR } from '@sofie-automation/blueprints-integration'

import { SourceLayer } from '../base/showstyle/applyconfig/layers.js'
import {
	createLedPodHeadlinePiece,
	LED_POD_HEADLINE_FADE_OUT_MS,
	LED_POD_HEADLINE_FILE,
} from '../base/showstyle/helpers/ledPodHeadline.js'
import { createLookSlotSequence, LOOK_HARD_CUT_KEEPALIVE_MS } from '../base/showstyle/helpers/pgmLook.js'
import { vmixProgramCutMs } from '../base/showstyle/helpers/visionMixer.js'
import { generateParts } from '../base/showstyle/part-adapters/index.js'
import { convertIngestData } from '../base/showstyle/sofie-editor-parsers/index.js'
import { CasparCGLayers } from '../base/studio/layers.js'
import {
	baseStudioConfig,
	loadSmokeRundownExport,
	mockIngestContext,
	mockSegmentContext,
	smokeExportToIngestSegment,
} from './helpers/smokeRundownIngest.js'

function generateSmokeSegment(segmentId: string, stripLedPieces = false) {
	const exportData = loadSmokeRundownExport()
	if (stripLedPieces) {
		exportData.pieces = exportData.pieces.filter((piece) => piece.pieceType !== 'bg-loop')
	}
	const ingest = smokeExportToIngestSegment(exportData, segmentId)
	const intermediate = convertIngestData(mockIngestContext, ingest)
	return generateParts(mockSegmentContext(), intermediate, createLookSlotSequence())
}

describe('editorial LED Background pieces', () => {
	it('plays the explicit DoubleBox LED loop as a sticky infinite on LED ClipPlayer1', () => {
		const generated = generateSmokeSegment('seg-tema-1')
		const doublebox = generated.parts.find((part) => part.part.externalId === 'part-tema-1-1-ilu-fico-tarabu')
		const led = doublebox?.pieces.find((piece) => piece.externalId === 'part-tema-1-1-ilu-fico-tarabu-ledbg')

		expect(led).toBeDefined()
		expect(led?.sourceLayerId).toBe(SourceLayer.LedBgLoopZoom)
		expect(led?.lifespan).toBe(PieceLifespan.OutOnRundownEnd)
		expect(led?.enable).toMatchObject({
			// vMix program cut: stinger cover cut + preview lead (Take-relative route flip).
			start: vmixProgramCutMs(baseStudioConfig, true, LOOK_HARD_CUT_KEEPALIVE_MS),
		})
		expect((led?.enable as { duration?: number } | undefined)?.duration).toBeUndefined()
		expect(led?.postrollDuration ?? 0).toBe(0)
		expect(led?.content.timelineObjects?.[0]).toMatchObject({
			enable: { start: 0 },
			layer: CasparCGLayers.CasparCGClipPlayer1,
			content: {
				file: 'loops/under_db_loop',
				loop: true,
			},
		})
		expect(led?.expectedPackages?.[0]?.content).toMatchObject({
			filePath: 'loops/under_db_loop.mov',
		})
	})

	it('does not repeat the LED piece inside the following SYN part', () => {
		const generated = generateSmokeSegment('seg-tema-1')
		const syn = generated.parts.find((part) => part.part.externalId === 'part-tema-1-2-syn-cluster-taraba')

		expect(syn).toBeDefined()
		expect(syn?.pieces.some((piece) => piece.sourceLayerId === (SourceLayer.LedBgLoopZoom as string))).toBe(false)
	})

	it('plays the explicit zaver LED loop at the closing part', () => {
		const generated = generateSmokeSegment('seg-outro')
		const zaver = generated.parts.find((part) => part.part.externalId === 'part-outro-1-ilu-av-zo')
		const led = zaver?.pieces.find((piece) => piece.externalId === 'part-outro-1-ilu-av-zo-ledbg')

		expect(led).toBeDefined()
		expect(led?.lifespan).toBe(PieceLifespan.OutOnRundownEnd)
		expect(led?.content.timelineObjects?.[0]?.content).toMatchObject({
			file: 'loops/zaver_loop',
			loop: true,
		})
		// Alpha loop framing the ilu-zaver avízo (LED 115) — must draw above it.
		expect(led?.content.timelineObjects?.[0]?.layer).toBe(CasparCGLayers.CasparCGLedLoopOverIlu)
	})

	it('emits no LED Background pieces from segment names or look types when none are editorially present', () => {
		for (const segmentId of ['seg-tema-1', 'seg-outro']) {
			const generated = generateSmokeSegment(segmentId, true)
			expect(
				generated.parts.some((part) =>
					part.pieces.some((piece) => piece.sourceLayerId === (SourceLayer.LedBgLoopZoom as string))
				)
			).toBe(false)
		}
	})
})

describe('LED pod headline', () => {
	it('plays assets/pod_headline as a segment-scoped editorial piece that mixes out into the intro', () => {
		const context = {
			getHashId: (s: string) => s,
		} as unknown as ICommonContext
		const piece = createLedPodHeadlinePiece(context, baseStudioConfig, 'part-hl-1-podhead')
		expect(piece.lifespan).toBe(PieceLifespan.OutOnSegmentEnd)
		expect(piece.enable).toEqual({ start: 0 })
		expect(piece.content.timelineObjects?.[0]?.layer).toBe(CasparCGLayers.CasparCGLedPodHeadline)
		expect(piece.content.timelineObjects?.[0]?.content).toMatchObject({
			file: LED_POD_HEADLINE_FILE,
			loop: true,
			transitions: {
				outTransition: {
					type: TSR.Transition.MIX,
					duration: LED_POD_HEADLINE_FADE_OUT_MS,
				},
			},
		})
		// Package Manager needs the real PNG path (extensionless → toPackageManagerPath would append .mov).
		expect(piece.expectedPackages?.[0]?.content).toMatchObject({
			filePath: 'assets/pod_headline.png',
		})
	})

	it('generates the smoke rundown pod piece on every headline Take', () => {
		const generated = generateSmokeSegment('seg-headlines')
		for (const partExternalId of [
			'part-headlines-1-headline1',
			'part-headlines-2-headline2',
			'part-headlines-3-headline3',
		]) {
			const part = generated.parts.find((candidate) => candidate.part.externalId === partExternalId)
			const pod = part?.pieces.find((piece) => piece.sourceLayerId === (SourceLayer.LedPodHeadline as string))
			expect(pod, `${partExternalId} missing pod-headline`).toBeDefined()
			expect(pod?.externalId).toBe(`${partExternalId}-podhead`)
			expect(pod?.lifespan).toBe(PieceLifespan.OutOnSegmentEnd)
		}
	})

	it('emits no pod automation when no editorial pod-headline piece is present', () => {
		const exportData = loadSmokeRundownExport()
		exportData.pieces = exportData.pieces.filter((piece) => piece.pieceType !== 'pod-headline')
		for (const segmentId of ['seg-headlines', 'seg-sjv']) {
			const ingest = smokeExportToIngestSegment(exportData, segmentId)
			const intermediate = convertIngestData(mockIngestContext, ingest)
			const generated = generateParts(mockSegmentContext(), intermediate, createLookSlotSequence())
			expect(
				generated.parts.some((part) =>
					part.pieces.some((piece) => piece.sourceLayerId === (SourceLayer.LedPodHeadline as string))
				)
			).toBe(false)
		}
	})
})
