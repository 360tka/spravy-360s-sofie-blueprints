import { describe, expect, it } from 'vitest'

import { SourceLayer } from '../base/showstyle/applyconfig/layers.js'
import { PartType } from '../base/showstyle/definitions/index.js'
import { createLookSlotSequence } from '../base/showstyle/helpers/pgmLook.js'
import { generateCameraPart } from '../base/showstyle/part-adapters/camera.js'
import { generateParts } from '../base/showstyle/part-adapters/index.js'
import { convertIngestData } from '../base/showstyle/sofie-editor-parsers/index.js'
import { CasparCGLayers } from '../base/studio/layers.js'
import { PartContext } from '../common/context.js'
import { ObjectType } from '../common/definitions/objects.js'
import {
	loadSmokeRundownExport,
	mockIngestContext,
	mockSegmentContext,
	smokeExportToIngestSegment,
} from './helpers/smokeRundownIngest.js'

describe('HEADLINES 1–3 timeline parity', () => {
	const exportData = loadSmokeRundownExport()
	const segment = convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, 'seg-headlines'))
	const segmentContext = mockSegmentContext()

	it('each headline part keeps both LED ILU and PGM L3D (separate Sofie source layers)', () => {
		const headlines = segment.parts.filter((p) => /^HEADLINE\d$/.test(p.payload.name))
		expect(headlines).toHaveLength(3)

		for (const part of headlines) {
			expect(part.type).toBe(PartType.Camera)
			const graphics = part.objects.filter((o) => o.objectType === ObjectType.Graphic)
			const clipNames = graphics.map((g) => g.clipName).sort()
			expect(clipNames).toEqual(expect.arrayContaining(['gfx/headline', 'gfx/l3d-headline']))
			expect(clipNames.filter((n) => n === 'gfx/headline' || n === 'gfx/l3d-headline')).toEqual([
				'gfx/headline',
				'gfx/l3d-headline',
			])

			const partContext = new PartContext(segmentContext, part.payload.externalId)
			const result = generateCameraPart(partContext, part as never)

			const iluPiece = result.pieces.find((p) => p.sourceLayerId === String(SourceLayer.IluMedia))
			const l3dPiece = result.pieces.find((p) => p.sourceLayerId === String(SourceLayer.PgmLowerThird))
			expect(iluPiece, `${part.payload.name} missing ILU media piece`).toBeTruthy()
			expect(l3dPiece, `${part.payload.name} missing PgmLowerThird L3D piece`).toBeTruthy()
			// GFX output (not flattened PGM) — Caspar mapping is still PGM channel 2.
			expect(iluPiece?.outputLayerId).toBe('gfx')
			expect(l3dPiece?.outputLayerId).toBe('gfx')
			expect(iluPiece?.content.ignoreMediaObjectStatus).toBe(true)
			expect((iluPiece?.content as { fileName?: string }).fileName).toMatch(/clips\/HEADLINE\d\.mov/i)
			expect(iluPiece?.expectedPackages?.[0]?.sideEffect).toEqual({})

			const tl = result.pieces.flatMap((p) => p.content?.timelineObjects ?? [])
			const ilu = tl.find(
				(t) => t.layer === CasparCGLayers.CasparCGIluPlayer && (t.content as { file?: string }).file
			)
			const l3d = tl.find(
				(t) =>
					t.layer === CasparCGLayers.CasparCGGraphicsHeadline &&
					(t.content as { name?: string }).name === 'gfx/l3d-headline'
			)
			const fallback = tl.find(
				(t) =>
					t.layer === CasparCGLayers.CasparCGGraphicsLowerThird &&
					(t.content as { name?: string }).name === 'gfx/headline-fallback'
			)

			expect(ilu, `${part.payload.name} missing LED ILU PLAY`).toBeTruthy()
			expect((ilu?.content as { file: string }).file).toMatch(/clips\/HEADLINE\d/)
			// Hold last frame when the clip is shorter than the part — never CLEAR to blank.
			expect((ilu?.content as { loop?: boolean }).loop).toBe(false)
			expect((ilu?.content as { mixer?: { fill?: { xScale: number } } }).mixer?.fill).toEqual({
				x: 0,
				y: 0,
				xScale: 1,
				yScale: 1,
			})
			expect(l3d, `${part.payload.name} missing PGM l3d-headline`).toBeTruthy()
			expect(fallback, `${part.payload.name} should not use headline-fallback chrome`).toBeUndefined()

			const sfx = result.pieces.find((p) => p.externalId === `${part.payload.externalId}_headline_sfx`)
			expect(sfx, `${part.payload.name} missing headline SFX`).toBeTruthy()
			expect(sfx?.sourceLayerId).toBe(String(SourceLayer.BgMusicFx))
			expect(sfx?.enable).toEqual({ start: 0, duration: 300 + 2500 })
			expect((sfx?.content as { fileName?: string }).fileName).toBe('assets/headline_sfx')
			const sfxFiles = (sfx?.content.timelineObjects ?? []).map((obj) => (obj.content as { file?: string }).file)
			expect(sfxFiles).toEqual(['assets/headline_sfx', 'assets/headline_sfx'])
			expect(sfx?.content.timelineObjects?.[0]?.enable).toEqual({ start: 300, duration: 2500 })

			expect(iluPiece?.enable?.duration).toBeUndefined()
		}
	})

	it('delays headline SFX +400 ms on a segment first eligible headline, +300 ms on later ones', () => {
		const sfxStarts = (segId: string) =>
			generateParts(
				segmentContext,
				convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, segId)),
				createLookSlotSequence()
			).parts.flatMap((generated) =>
				generated.pieces
					.filter((p) => p.externalId === `${generated.part.externalId}_headline_sfx`)
					.map((p) => (p.content.timelineObjects?.[0]?.enable as { start?: number } | undefined)?.start)
			)

		let headlineSegments = 0
		for (const segId of [...new Set(exportData.parts.map((p) => p.segmentId))]) {
			const starts = sfxStarts(segId)
			if (!starts.length) continue
			headlineSegments++
			expect(starts, `segment ${segId}`).toEqual([400, ...starts.slice(1).map(() => 300)])
		}
		expect(headlineSegments).toBeGreaterThan(0)

		// The flag is per segment generation — a fresh segment starts at 400 again.
		expect(sfxStarts('seg-headlines')[0]).toBe(400)
	})
})
