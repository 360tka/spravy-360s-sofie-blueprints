import { describe, expect, it } from 'vitest'

import { IBlueprintPieceType, PieceLifespan, TSR } from '@sofie-automation/blueprints-integration'

import { SourceLayer } from '../base/showstyle/applyconfig/layers.js'
import { CameraProps, PartProps } from '../base/showstyle/definitions/index.js'
import { parseLayeredVideosFromObjects } from '../base/showstyle/helpers/clips.js'
import { findWipeVideoObject } from '../base/showstyle/helpers/pgmLook.js'
import { generateCameraPart } from '../base/showstyle/part-adapters/camera.js'
import { convertIngestData } from '../base/showstyle/sofie-editor-parsers/index.js'
import { PartContext } from '../common/context.js'
import { ObjectType, SomeObject, VideoObject } from '../common/definitions/objects.js'
import {
	baseStudioConfig,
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
		const pieces = parseLayeredVideosFromObjects(context, baseStudioConfig, [
			wipeObject('seeded-blank'),
			wipeObject('cloned-filled', 'wipes/wipe_sjv'),
		])

		const wipePieces = pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmWipe as string))
		expect(wipePieces).toHaveLength(1)
		expect(wipePieces[0].name).toContain('wipe_sjv')
	})

	it('still emits exactly one wipe piece when every copy is blank (default file)', () => {
		const pieces = parseLayeredVideosFromObjects(context, baseStudioConfig, [wipeObject('a'), wipeObject('b')])

		expect(pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmWipe as string))).toHaveLength(1)
	})

	it('collapses duplicated intro overlays, preferring the filled copy', () => {
		const pieces = parseLayeredVideosFromObjects(context, baseStudioConfig, [
			effectsObject('seeded-blank'),
			effectsObject('cloned-filled', 'assets/intro_michal.mov'),
		])

		const introPieces = pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmIntro as string))
		expect(introPieces).toHaveLength(1)
		expect(introPieces[0].name).toContain('intro_michal')
	})

	it('keeps distinct playLayers independent', () => {
		const pieces = parseLayeredVideosFromObjects(context, baseStudioConfig, [
			wipeObject('wipe', 'wipes/wipe'),
			effectsObject('intro', 'assets/intro_michal.mov'),
		])

		expect(pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmWipe as string))).toHaveLength(1)
		expect(pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmIntro as string))).toHaveLength(1)
	})

	it('prefers the themed clone over a blank copy already defaulted by ingest normalization', () => {
		// Post-normalization shape: blank copies carry the default file AND a provenance
		// flag — the explicit editorial duplicate must win regardless of array order.
		const defaulted = wipeObject('seeded-defaulted', 'wipes/wipe')
		defaulted.attributes.fileNameDefaulted = true
		const pieces = parseLayeredVideosFromObjects(context, baseStudioConfig, [
			defaulted,
			wipeObject('cloned-themed', 'wipes/wipe_sjv'),
		])

		const wipePieces = pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmWipe as string))
		expect(wipePieces).toHaveLength(1)
		expect(wipePieces[0].name).toContain('wipe_sjv')
	})

	it('explicit copy wins even when its file equals the default (provenance, not value)', () => {
		// Editorial file can legitimately equal the fallback — only provenance tells the
		// copies apart, and the clone may carry different cutPoint/timing attributes.
		const defaulted = wipeObject('seeded-defaulted', 'wipes/wipe')
		defaulted.attributes.fileNameDefaulted = true
		const explicit = wipeObject('cloned-explicit', 'wipes/wipe')
		const pieces = parseLayeredVideosFromObjects(context, baseStudioConfig, [defaulted, explicit])

		const wipePieces = pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmWipe as string))
		expect(wipePieces).toHaveLength(1)
		expect(wipePieces[0].externalId).toBe('cloned-explicit')
	})

	it('keeps an intro overlay and an outro at the same start time — distinct piece types are not duplicates', () => {
		// Both normalize onto the `effects` playLayer but are editorially distinct
		// pieces; copy-bug dedupe must never merge them. (They share one Caspar
		// layer physically, so simultaneous scheduling is still editorial nonsense
		// — but the blueprint must not silently drop one while its input-object
		// consumers still see it.)
		const intro = effectsObject('intro-overlay', 'assets/intro_michal')
		intro.attributes.videoPieceType = 'intro'
		const outro = effectsObject('outro-clip', 'assets/outro')
		outro.attributes.videoPieceType = 'outro'
		const pieces = parseLayeredVideosFromObjects(context, baseStudioConfig, [intro, outro])

		expect(pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmIntro as string))).toHaveLength(2)
	})

	it('still collapses same-type copies when the piece type is preserved', () => {
		const seeded = effectsObject('seeded-blank', 'assets/outro')
		seeded.attributes.videoPieceType = 'outro'
		seeded.attributes.fileNameDefaulted = true
		const clone = effectsObject('clone-filled', 'assets/outro_custom')
		clone.attributes.videoPieceType = 'outro'
		const pieces = parseLayeredVideosFromObjects(context, baseStudioConfig, [seeded, clone])

		const outroPieces = pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmIntro as string))
		expect(outroPieces).toHaveLength(1)
		expect(outroPieces[0].name).toContain('outro_custom')
		// A custom-named outro is still an outro: frozen last frame for the rest of
		// the rundown, no finite piece duration.
		expect(outroPieces[0].name).toMatch(/^Outro \|/)
		expect(outroPieces[0].lifespan).toBe(PieceLifespan.OutOnRundownEnd)
		expect((outroPieces[0].enable as { duration?: number }).duration).toBeUndefined()
	})

	it('prefers a playable default-filled copy over a blank first copy', () => {
		// Neither copy is editorially explicit, but the blank one generates nothing —
		// first-copy ordering must never shadow a copy that can actually play.
		const blank = effectsObject('blank-first')
		blank.attributes.videoPieceType = 'intro'
		const defaulted = effectsObject('defaulted-second', 'assets/intro_michal')
		defaulted.attributes.videoPieceType = 'intro'
		defaulted.attributes.fileNameDefaulted = true
		const pieces = parseLayeredVideosFromObjects(context, baseStudioConfig, [blank, defaulted])

		const introPieces = pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmIntro as string))
		expect(introPieces).toHaveLength(1)
		expect(introPieces[0].name).toContain('intro_michal')
	})

	it('keeps legacy untyped intro and outro objects separate, deriving type from filename', () => {
		// Objects normalized before videoPieceType existed (kept in Core ingest data
		// and regenerated after a blueprint update) must not collapse into each other.
		const pieces = parseLayeredVideosFromObjects(context, baseStudioConfig, [
			effectsObject('legacy-intro', 'assets/intro_michal'),
			effectsObject('legacy-outro', 'assets/outro'),
		])

		expect(pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmIntro as string))).toHaveLength(2)
	})

	it('keeps sequential clips on the same layer at different times', () => {
		const first = effectsObject('early', 'assets/intro_michal.mov')
		const late = { ...effectsObject('late', 'assets/outro.mov'), objectTime: 20000 }
		const pieces = parseLayeredVideosFromObjects(context, baseStudioConfig, [first, late])

		expect(pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmIntro as string))).toHaveLength(2)
	})

	it('collapses simultaneous copies even when both carry non-default files', () => {
		const pieces = parseLayeredVideosFromObjects(context, baseStudioConfig, [
			wipeObject('a', 'wipes/wipe_sjv'),
			wipeObject('b', 'wipes/wipe_sport'),
		])

		expect(pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmWipe as string))).toHaveLength(1)
	})

	it('drops later-offset wipes entirely in hypercomposed studios — no mute without an effect', () => {
		// vMix owns transitions; only the earliest wipe becomes the part-start Take.
		// A later wipe can never play a visual effect, so it must not emit the
		// ForceMute audio objects that would duck playback/host audio mid-part.
		const early = wipeObject('early-wipe', 'wipes/wipe_sjv')
		const late = { ...wipeObject('late-wipe', 'wipes/wipe_sport'), objectTime: 20000 }
		const pieces = parseLayeredVideosFromObjects(context, baseStudioConfig, [late, early])

		const wipePieces = pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmWipe as string))
		expect(wipePieces).toHaveLength(1)
		expect(wipePieces[0].name).toContain('wipe_sjv')
	})

	it('findWipeVideoObject prefers the copy with an explicit fileName', () => {
		const wipe = findWipeVideoObject([
			wipeObject('seeded-blank'),
			wipeObject('cloned-filled', 'wipes/wipe_sjv'),
		] as SomeObject[])

		expect(wipe?.id).toBe('cloned-filled')
	})

	it('findWipeVideoObject uses the earliest-scheduled wipe for the transition, not a later explicit one', () => {
		const early = wipeObject('early-defaulted', 'wipes/wipe')
		early.attributes.fileNameDefaulted = true
		early.attributes.cutPoint = 380
		const late = { ...wipeObject('late-themed', 'wipes/wipe_sjv'), objectTime: 20000 }
		late.attributes.cutPoint = 900

		const wipe = findWipeVideoObject([early, late] as SomeObject[])

		expect(wipe?.id).toBe('early-defaulted')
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
			attributes: { fileName: 'wipes/wipe_sjv' },
		})
		// Copy-bug shape: every piece duplicated, blank preset-seeded copy first —
		// the seeded wipe loses its editorial fileName, the clone keeps it.
		const originals = payload.pieces.map((p) => ({ ...p }))
		payload.pieces = [
			...originals.map((p) => ({
				...p,
				id: p.id + '-seeded',
				attributes: p.objectType.toLowerCase() === 'wipe' ? {} : p.attributes,
			})),
			...originals.map((p) => ({ ...p, id: p.id + '-clone' })),
		]

		const segment = convertIngestData(mockIngestContext, ingest)
		const parsed = segment.parts.find((part) => part.payload.name === 'Gabriela Kajtárová')
		if (!parsed) throw new Error('mod part did not parse')
		const partContext = new PartContext(mockSegmentContext(), parsed.payload.externalId)
		const result = generateCameraPart(partContext, parsed as PartProps<CameraProps>, undefined)

		const wipePieces = result.pieces.filter((p) => p.sourceLayerId === (SourceLayer.PgmWipe as string))
		expect(wipePieces).toHaveLength(1)
		expect(wipePieces[0].pieceType).toBe(IBlueprintPieceType.InTransition)
		// Provenance flow end-to-end: the seeded copy was blanked above and ingest
		// default-fills it — the editorially explicit themed clone must survive.
		// vMix plays the stinger: the themed clone's wipe_sjv maps to Stinger2 (a blank
		// seeded default would have fired Stinger1).
		const stingers = (wipePieces[0].content.timelineObjects ?? [])
			.map((obj) => obj.content as TSR.TimelineContentVMixProgram)
			.filter((content) => content.type === TSR.TimelineContentTypeVMix.PROGRAM)
			.map((content) => content.transition?.effect)
		expect(stingers).toEqual([TSR.VMixTransitionType.Stinger2])
	})
})
