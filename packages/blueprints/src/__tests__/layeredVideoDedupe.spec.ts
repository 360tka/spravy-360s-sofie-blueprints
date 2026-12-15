import { describe, expect, it } from 'vitest'

import { IBlueprintPieceType } from '@sofie-automation/blueprints-integration'

import { SourceLayer } from '../base/showstyle/applyconfig/layers.js'
import { CameraProps, PartProps } from '../base/showstyle/definitions/index.js'
import { parseLayeredVideosFromObjects } from '../base/showstyle/helpers/clips.js'
import { findWipeVideoObject } from '../base/showstyle/helpers/pgmLook.js'
import { generateCameraPart } from '../base/showstyle/part-adapters/camera.js'
import { convertIngestData } from '../base/showstyle/sofie-editor-parsers/index.js'
import { PartContext } from '../common/context.js'
import { ObjectType, SomeObject, VideoObject } from '../common/definitions/objects.js'
import {
	hybridCasparConfig,
	loadSmokeRundownExport,
	mockIngestContext,
	mockSegmentContext,
	smokeExportToIngestSegment,
} from './helpers/smokeRundownIngest.js'

function wipeObject(id: string, fileName?: string): VideoObject {
	return {
		id,
		objectType: ObjectType.Video,
		objectTime: 0,
		duration: 2500,
		clipName: '',
		attributes: { playLayer: 'wipe', ...(fileName ? { fileName } : {}) },
	}
}

function effectsObject(id: string, fileName?: string): VideoObject {
	return {
		id,
		objectType: ObjectType.Video,
		objectTime: 0,
		duration: 5000,
		clipName: '',
		attributes: { playLayer: 'effects', ...(fileName ? { fileName } : {}) },
	}
}

const context = mockSegmentContext() as never

describe('duplicated layered videos from the preset-copy bug', () => {
	it('collapses duplicated wipes to one piece, preferring the editorially filled copy', () => {
		// Copy-bug shape: blank preset-seeded copy first, filled clone second.
		const pieces = parseLayeredVideosFromObjects(context, hybridCasparConfig, [
			wipeObject('seeded-blank'),
			wipeObject('cloned-filled', 'wipes/wipe_sjv'),
		])

		const wipePieces = pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmWipe as string))
		expect(wipePieces).toHaveLength(1)
		expect(wipePieces[0].name).toContain('wipe_sjv')
	})

	it('still emits exactly one wipe piece when every copy is blank (default file)', () => {
		const pieces = parseLayeredVideosFromObjects(context, hybridCasparConfig, [wipeObject('a'), wipeObject('b')])

		expect(pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmWipe as string))).toHaveLength(1)
	})

	it('collapses duplicated intro overlays, preferring the filled copy', () => {
		const pieces = parseLayeredVideosFromObjects(context, hybridCasparConfig, [
			effectsObject('seeded-blank'),
			effectsObject('cloned-filled', 'assets/intro_michal.mov'),
		])

		const introPieces = pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmIntro as string))
		expect(introPieces).toHaveLength(1)
		expect(introPieces[0].name).toContain('intro_michal')
	})

	it('keeps distinct playLayers independent', () => {
		const pieces = parseLayeredVideosFromObjects(context, hybridCasparConfig, [
			wipeObject('wipe', 'wipes/wipe'),
			effectsObject('intro', 'assets/intro_michal.mov'),
		])

		expect(pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmWipe as string))).toHaveLength(1)
		expect(pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmIntro as string))).toHaveLength(1)
	})

	it('prefers the themed clone over a blank copy already defaulted by ingest normalization', () => {
		// Post-normalization shape: blank copies carry the default file — presence of a
		// fileName cannot tell them apart, but a non-default file can only be editorial.
		const pieces = parseLayeredVideosFromObjects(context, hybridCasparConfig, [
			wipeObject('seeded-defaulted', 'wipes/wipe'),
			wipeObject('cloned-themed', 'wipes/wipe_sjv'),
		])

		const wipePieces = pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmWipe as string))
		expect(wipePieces).toHaveLength(1)
		expect(wipePieces[0].name).toContain('wipe_sjv')
	})

	it('keeps sequential clips on the same layer at different times', () => {
		const first = effectsObject('early', 'assets/intro_michal.mov')
		const late = { ...effectsObject('late', 'assets/outro.mov'), objectTime: 20000 }
		const pieces = parseLayeredVideosFromObjects(context, hybridCasparConfig, [first, late])

		expect(pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmIntro as string))).toHaveLength(2)
	})

	it('collapses simultaneous copies even when both carry non-default files', () => {
		const pieces = parseLayeredVideosFromObjects(context, hybridCasparConfig, [
			wipeObject('a', 'wipes/wipe_sjv'),
			wipeObject('b', 'wipes/wipe_sport'),
		])

		expect(pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmWipe as string))).toHaveLength(1)
	})

	it('findWipeVideoObject prefers the copy with an explicit fileName', () => {
		const wipe = findWipeVideoObject([
			wipeObject('seeded-blank'),
			wipeObject('cloned-filled', 'wipes/wipe_sjv'),
		] as SomeObject[])

		expect(wipe?.id).toBe('cloned-filled')
	})

	it('end-to-end: duplicated MOD part produces a single in-transition wipe piece', () => {
		const exportData = loadSmokeRundownExport()
		const ingest = smokeExportToIngestSegment(exportData, 'seg-intro')
		const mod = ingest.parts.find((part) => part.name === 'Gabriela Kajtárová')
		if (!mod) throw new Error('missing MOD part')
		const payload = mod.payload as {
			pieces: Array<{
				id: string
				objectType: string
				objectTime?: number
				duration?: number
				attributes: Record<string, unknown>
			}>
		}
		payload.pieces.push({
			id: 'mod-wipe',
			objectType: 'wipe',
			objectTime: 0,
			duration: 2.5,
			attributes: { fileName: 'wipes/wipe' },
		})
		// Copy-bug shape: every piece duplicated, seeded copy first.
		const originals = payload.pieces.map((p) => ({ ...p }))
		payload.pieces = [
			...originals.map((p) => ({ ...p, id: p.id + '-seeded' })),
			...originals.map((p) => ({ ...p, id: p.id + '-clone' })),
		]

		const segment = convertIngestData(mockIngestContext, ingest)
		const parsed = segment.parts.find((part) => part.payload.name === 'Gabriela Kajtárová')
		if (!parsed) throw new Error('mod part did not parse')
		const partContext = new PartContext(mockSegmentContext(), parsed.payload.externalId)
		const result = generateCameraPart(partContext, parsed as PartProps<CameraProps>, undefined as never)

		const wipePieces = result.pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmWipe as string))
		expect(wipePieces).toHaveLength(1)
		expect(wipePieces[0].pieceType).toBe(IBlueprintPieceType.InTransition)
	})
})
