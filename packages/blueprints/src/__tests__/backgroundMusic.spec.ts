import { describe, expect, it } from 'vitest'

import { PieceLifespan } from '@sofie-automation/blueprints-integration'

import {
	bgMusicBedForFileName,
	bgMusicDeclarationForObjects,
	createBackgroundMusicBedPiece,
	createOutroBackgroundMusicMutePiece,
	declaredVmixBedForIngestSegment,
	getVmixActiveBedForGeneration,
	isSjvSegmentName,
	isSportSegmentName,
	isZaverSegmentName,
	resetVmixBedGenerationForTests,
	setVmixActiveBedForGeneration,
	setVmixBedForPartGeneration,
} from '../base/showstyle/helpers/backgroundMusic.js'
import { StudioConfig, VisionMixerDevice } from '../base/studio/helpers/config.js'
import { VMixLayers } from '../base/studio/layers.js'
import { SomeObject } from '../common/definitions/objects.js'
import { baseStudioConfig } from './helpers/smokeRundownIngest.js'

function createRequiredBedPiece(...args: Parameters<typeof createBackgroundMusicBedPiece>) {
	const piece = createBackgroundMusicBedPiece(...args)
	expect(piece).toBeDefined()
	if (!piece) throw new Error('expected bg-music bed piece')
	return piece
}

describe('isSjvSegmentName', () => {
	it('matches the full name and the RE preset name "SJV"', () => {
		expect(isSjvSegmentName('SPRÁVY JEDNOU VETOU')).toBe(true)
		expect(isSjvSegmentName('SJV')).toBe(true)
		expect(isSjvSegmentName('sjv 2')).toBe(true)
	})

	it('does not match names that merely start with sjv letters', () => {
		expect(isSjvSegmentName('SJVx')).toBe(false)
		expect(isSjvSegmentName('SJVł')).toBe(false)
		expect(isSjvSegmentName('Správy')).toBe(false)
	})
})

describe('isSportSegmentName', () => {
	it('matches Šport segment names', () => {
		expect(isSportSegmentName('Šport')).toBe(true)
		expect(isSportSegmentName('Sport NEXT')).toBe(true)
	})

	it('does not match unrelated names containing sport as a substring', () => {
		expect(isSportSegmentName('Transport')).toBe(false)
		expect(isSportSegmentName('Motorsport')).toBe(false)
	})
})

describe('koliska bed envelope', () => {
	it('detects ZAVER+AVIZO segment names', () => {
		expect(isZaverSegmentName('ZÁVER + AVIZO')).toBe(true)
		expect(isZaverSegmentName('Zaver')).toBe(true)
		expect(isZaverSegmentName('POČASIE')).toBe(false)
		expect(isZaverSegmentName('Headlines')).toBe(false)
	})
})

describe('bg-music piece declarations', () => {
	const vmixStudioConfig: StudioConfig = {
		...baseStudioConfig,
		visionMixer: { type: VisionMixerDevice.VMix, host: '127.0.0.1', port: 8088, deviceId: 'vmix0' },
		casparcg: {
			...baseStudioConfig.casparcg,
			hypercomposed: { ledChannel: 1, pgmChannel: 4, bgChannelA: 2, bgChannelB: 3 },
		},
		vmixSources: {},
		vmixProgram: {
			cameraInput: 1,
			lookAInput: 2,
			lookBInput: 3,
			cleanGfxInput: 4,
			bedAInput: 6,
			bedCInput: 7,
		},
	}

	it('maps bg-music file names to vMix beds', () => {
		expect(bgMusicBedForFileName('loops/bg_music_a.wav')).toBe('A')
		expect(bgMusicBedForFileName('loops/bg_music_c.wav')).toBe('C')
		expect(bgMusicBedForFileName('loops/bg_music_c')).toBe('C')
		expect(bgMusicBedForFileName('loops/bg_music_d.wav')).toBe('D')
		expect(bgMusicBedForFileName('loops/bg_music_d')).toBe('D')
		expect(bgMusicBedForFileName('loops/other_song.wav')).toBeUndefined()
	})

	it('reads the declaration from a part bg-music object (last wins)', () => {
		const objects = [
			{ objectType: 'bg-music', attributes: { fileName: 'loops/bg_music_a.wav' } },
			{ objectType: 'camera', attributes: {} },
			{ objectType: 'bg-music', attributes: { fileName: 'loops/bg_music_c.wav' } },
		] as unknown as SomeObject[]
		expect(bgMusicDeclarationForObjects(objects)).toEqual({ fileName: 'loops/bg_music_c.wav', bed: 'C' })
		expect(bgMusicDeclarationForObjects([])).toBeUndefined()
	})

	it('trims raw ingest names, falls back to clipName, and ignores blank declarations', () => {
		const segmentWithPieces = (pieces: Array<Record<string, unknown>>) => ({ parts: [{ payload: { pieces } }] })
		expect(
			declaredVmixBedForIngestSegment(
				segmentWithPieces([
					{ objectType: 'bg-music', attributes: { fileName: '  ' }, clipName: ' loops/bg_music_c.wav ' },
				])
			)
		).toBe('C')
		expect(
			declaredVmixBedForIngestSegment(
				segmentWithPieces([
					{ objectType: 'bg-music', attributes: { fileName: 'loops/bg_music_c.wav' } },
					{ objectType: 'bg-music', attributes: { fileName: '  ' }, clipName: '  ' },
				])
			)
		).toBe('C')
	})

	it('emits a vMix switch piece: declared bed plays flat, other bed is muted', () => {
		const piece = createRequiredBedPiece(vmixStudioConfig, 'loops/bg_music_c.wav', 'BG music C', 'part-x_bg_music')
		const layers = (piece?.content.timelineObjects ?? []).map((tl) => String(tl.layer))
		expect(layers).toContain(VMixLayers.VMixBedC)
		expect(layers).toContain(VMixLayers.VMixBedCAudio)
		expect(layers).toContain(VMixLayers.VMixBedAAudio)
		expect(layers).toContain(VMixLayers.VMixBedDAudio)
		expect(piece?.lifespan).toBe(PieceLifespan.OutOnRundownEnd)
		const muteA = piece?.content.timelineObjects.find(
			(tl) => String(tl.layer) === (VMixLayers.VMixBedAAudio as string)
		)
		expect((muteA?.content as { muted?: boolean }).muted).toBe(true)
		const bedInputs = (piece?.content.timelineObjects ?? []).filter(
			(tl) => String(tl.layer) === (VMixLayers.VMixBedC as string)
		)
		expect(bedInputs).toHaveLength(1)
		expect(bedInputs[0].enable).toEqual({ start: 0 })
		// Every bg-music element rewinds the bed: RESTART_INPUT fires when this key changes.
		expect((bedInputs[0].content as { restart?: string }).restart).toBe('part-x_bg_music')
		const other = createRequiredBedPiece(vmixStudioConfig, 'loops/bg_music_c.wav', 'BG music C', 'part-y_bg_music')
		const otherInput = other.content.timelineObjects.find(
			(tl) => String(tl.layer) === (VMixLayers.VMixBedC as string)
		)
		expect((otherInput?.content as { restart?: string }).restart).toBe('part-y_bg_music')
		// Flat volume — no hit envelope, no fade.
		const audioC = piece?.content.timelineObjects.find(
			(tl) => String(tl.layer) === (VMixLayers.VMixBedCAudio as string)
		)
		expect((audioC?.content as { muted?: boolean }).muted).toBe(false)
		expect((audioC?.content as { fade?: number }).fade).toBeUndefined()
		const muteD = piece?.content.timelineObjects.find(
			(tl) => String(tl.layer) === (VMixLayers.VMixBedDAudio as string)
		)
		expect((muteD?.content as { muted?: boolean }).muted).toBe(true)

		// A file that maps to no bed input cannot switch vMix inputs — no piece.
		expect(createBackgroundMusicBedPiece(vmixStudioConfig, 'loops/other.wav', 'x', 'x_bg_music')).toBeUndefined()
	})

	it('declared beds persist by editorial rank and later declarations can switch back', () => {
		resetVmixBedGenerationForTests()
		setVmixActiveBedForGeneration('rd-decl', 'seg-headlines', 'HEADLINES', 0)
		expect(getVmixActiveBedForGeneration('rd-decl')).toBeUndefined()
		setVmixActiveBedForGeneration('rd-decl', 'seg-sport', 'ŠPORT', 1, 'C')
		// The declaration belongs to a part inside Šport, so the segment starts
		// undeclared; part generation performs the switch.
		expect(getVmixActiveBedForGeneration('rd-decl')).toBeUndefined()
		setVmixBedForPartGeneration('rd-decl', 'C')
		expect(getVmixActiveBedForGeneration('rd-decl')).toBe('C')
		setVmixActiveBedForGeneration('rd-decl', 'seg-late', 'ZÁVER + AVIZO', 2, 'A')
		// ZÁVER starts with the inherited C even though its own later part declares A.
		expect(getVmixActiveBedForGeneration('rd-decl')).toBe('C')
		setVmixActiveBedForGeneration('rd-decl', 'seg-after', 'Extra story', 3)
		expect(getVmixActiveBedForGeneration('rd-decl')).toBe('A')
		resetVmixBedGenerationForTests()
	})

	it('a Šport or weather segment name alone never activates bed C', () => {
		resetVmixBedGenerationForTests()
		setVmixActiveBedForGeneration('rd-no-fallback', 'seg-story', 'STORY', 0)
		expect(getVmixActiveBedForGeneration('rd-no-fallback')).toBeUndefined()
		setVmixActiveBedForGeneration('rd-no-fallback', 'seg-sport', 'ŠPORT', 1)
		expect(getVmixActiveBedForGeneration('rd-no-fallback')).toBeUndefined()
		setVmixActiveBedForGeneration('rd-no-fallback', 'seg-weather', 'POČASIE', 2)
		expect(getVmixActiveBedForGeneration('rd-no-fallback')).toBeUndefined()
		resetVmixBedGenerationForTests()
	})
})

describe('Outro background music ending', () => {
	it('fades the active vMix bed, keeps inactive beds muted, and then stops inputs', () => {
		const vmixStudioConfig: StudioConfig = {
			...baseStudioConfig,
			visionMixer: { type: VisionMixerDevice.VMix, host: '127.0.0.1', port: 8088, deviceId: 'vmix0' },
			casparcg: {
				...baseStudioConfig.casparcg,
				hypercomposed: { ledChannel: 1, pgmChannel: 4, bgChannelA: 2, bgChannelB: 3 },
			},
			vmixSources: {},
			vmixProgram: {
				cameraInput: 1,
				lookAInput: 2,
				lookBInput: 3,
				cleanGfxInput: 4,
				bedAInput: 5,
				bedCInput: 6,
				bedDInput: 9,
			},
		}
		const piece = createOutroBackgroundMusicMutePiece(vmixStudioConfig, 'part-outro', undefined, 'C')
		const timelines = piece.content.timelineObjects ?? []
		const prerollMs = vmixStudioConfig.casparcgLatency
		const activeFade = timelines.find((tl) => tl.layer === VMixLayers.VMixBedCAudio && 'volume' in tl.content)
		expect(activeFade?.enable).toEqual({ start: prerollMs, duration: 1000 })
		expect(activeFade?.content).toMatchObject({ volume: 0, fade: 1000, muted: false })
		// After the fade the active bed's vMix Audio button goes off.
		const activeOff = timelines.filter((tl) => tl.layer === VMixLayers.VMixBedCAudio)[1]
		expect(activeOff?.enable).toEqual({ start: prerollMs + 1000 })
		expect(activeOff?.content).toMatchObject({ volume: 0, muted: true })
		for (const audioLayer of [VMixLayers.VMixBedAAudio, VMixLayers.VMixBedDAudio]) {
			const inactive = timelines.find((tl) => tl.layer === audioLayer && 'volume' in tl.content)
			expect(inactive?.enable).toEqual({ start: prerollMs })
			expect(inactive?.content).toMatchObject({ volume: 0, muted: true })
			expect((inactive?.content as { fade?: number }).fade).toBeUndefined()
		}
		for (const inputLayer of [VMixLayers.VMixBedA, VMixLayers.VMixBedC, VMixLayers.VMixBedD]) {
			const stop = timelines.find((tl) => tl.layer === inputLayer)
			expect(stop?.enable).toEqual({ start: prerollMs + 1000 })
			expect(stop?.content).toMatchObject({ playing: false })
		}

		const delayedPiece = createOutroBackgroundMusicMutePiece(vmixStudioConfig, 'part-outro', undefined, 'C', 2500)
		const delayedTimelines = delayedPiece.content.timelineObjects ?? []
		const delayedFade = delayedTimelines.find(
			(tl) => tl.layer === VMixLayers.VMixBedCAudio && 'volume' in tl.content
		)
		expect(delayedFade?.enable).toEqual({ start: prerollMs + 2500, duration: 1000 })
		const delayedStop = delayedTimelines.find((tl) => tl.layer === VMixLayers.VMixBedC)
		expect(delayedStop?.enable).toEqual({ start: prerollMs + 3500 })
	})
})
