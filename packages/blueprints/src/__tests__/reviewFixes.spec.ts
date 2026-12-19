import { describe, expect, it } from 'vitest'

import { PieceLifespan, TSR } from '@sofie-automation/blueprints-integration'

import { SourceLayer } from '../base/showstyle/applyconfig/layers.js'
import { CameraProps, PartProps, PartType, RemoteProps } from '../base/showstyle/definitions/index.js'
import { parseGraphicsFromObjects } from '../base/showstyle/helpers/graphics.js'
import { isKnownWipeFile } from '../base/showstyle/helpers/visionMixer.js'
import { generateCameraPart } from '../base/showstyle/part-adapters/camera.js'
import { generateRemotePart } from '../base/showstyle/part-adapters/remote.js'
import { convertIngestData } from '../base/showstyle/spreadsheet-parsers/index.js'
import { SourceType } from '../base/studio/helpers/config.js'
import { VMixLayers } from '../base/studio/layers.js'
import { PartContext } from '../common/context.js'
import { ObjectType } from '../common/definitions/objects.js'
import { baseStudioConfig, mockIngestContext, mockSegmentContext } from './helpers/smokeRundownIngest.js'

const logoBug = (isAdlib: boolean) => ({
	id: 'pocitadlo-1',
	objectType: ObjectType.Graphic as const,
	clipName: 'gfx/logo-bug',
	objectTime: 0,
	duration: 0,
	isAdlib,
	attributes: {},
})

function lookInputLayers(
	pieces: Array<{ content: { timelineObjects?: Array<{ layer: unknown; content: unknown }> } }>,
	layer: VMixLayers
) {
	return pieces
		.flatMap((p) => p.content.timelineObjects ?? [])
		.filter((o) => String(o.layer) === (layer as string))
		.map((o) => (o.content as TSR.TimelineContentVMixInput).layers)
}

describe('review fixes', () => {
	it('an ad-lib logo-bug becomes a manual countup ad-lib, not the retired template', () => {
		const ctx = new PartContext(mockSegmentContext(), 'p')
		const result = parseGraphicsFromObjects(baseStudioConfig, [logoBug(true)], ctx)
		expect(result.pieces).toHaveLength(0)
		expect(result.adLibPieces).toHaveLength(1)
		const [adlib] = result.adLibPieces
		expect(adlib.sourceLayerId).toBe(SourceLayer.Logo)
		expect(adlib.name).toBe('360 countup')
		expect(adlib.lifespan).toBe(PieceLifespan.OutOnRundownEnd)
		// Scheduled copy stays on the scheduled path.
		const scheduled = parseGraphicsFromObjects(baseStudioConfig, [logoBug(false)], ctx)
		expect(scheduled.pieces).toHaveLength(1)
		expect(scheduled.adLibPieces).toHaveLength(0)
	})

	it('a bounded countup survives Takes (rundown-lifetime piece, bounded enable)', () => {
		const ctx = new PartContext(mockSegmentContext(), 'p')
		const [piece] = parseGraphicsFromObjects(
			baseStudioConfig,
			[{ ...logoBug(false), duration: 20_000 }],
			ctx
		).pieces
		expect(piece.lifespan).toBe(PieceLifespan.OutOnRundownEnd)
		expect(piece.enable).toEqual({ start: 0, duration: 20_000 })
	})

	it('Camera look layer 1 uses the part-authored camera input', () => {
		const sources = Object.values<{ input: number; type: SourceType }>(baseStudioConfig.vmixSources).filter(
			(s) => s.type === SourceType.Camera
		)
		expect(sources.length).toBeGreaterThan(1)
		const authored = sources[1].input
		expect(authored).not.toBe(baseStudioConfig.vmixProgram.cameraInput)
		const part: PartProps<CameraProps> = {
			type: PartType.Camera,
			rawType: 'Full',
			rawTitle: 'cam',
			payload: {
				externalId: 'cam-1',
				name: 'cam',
				script: '',
				input: { id: 2, type: SourceType.Camera },
				duration: 5000,
			},
			objects: [],
		}
		const result = generateCameraPart(new PartContext(mockSegmentContext(), 'cam-1'), part, 'A')
		const layers = lookInputLayers(result.pieces, VMixLayers.VMixLookInputA)
		expect(layers.some((l) => l?.[1]?.input === authored)).toBe(true)
	})

	function remotePart(withL3d: boolean): PartProps<RemoteProps> {
		return {
			type: PartType.Remote,
			rawType: 'Remote',
			rawTitle: 'rem',
			payload: {
				externalId: 'rem-1',
				name: 'rem',
				script: '',
				input: { id: 1, type: SourceType.Remote },
				duration: 5000,
			},
			objects: withL3d
				? [
						{
							id: 'l3d-1',
							objectType: ObjectType.Graphic,
							clipName: 'gfx/l3d-sjv',
							objectTime: 0,
							duration: 0,
							isAdlib: false,
							attributes: {},
						},
					]
				: [],
		}
	}

	it('Remote with look graphics composes the guest beneath them as look-input layer 1', () => {
		const guest = 5
		const base = mockSegmentContext()
		const segmentContext = {
			...base,
			getStudioConfig: () => ({
				studio: {
					...baseStudioConfig,
					vmixSources: {
						...baseStudioConfig.vmixSources,
						remote1: { input: guest, type: SourceType.Remote },
					},
				},
			}),
		} as unknown as typeof base
		const withGfx = generateRemotePart(new PartContext(segmentContext, 'rem-1'), remotePart(true), 'A')
		expect(lookInputLayers(withGfx.pieces, VMixLayers.VMixLookInputA).some((l) => l?.[1]?.input === guest)).toBe(
			true
		)
		const without = generateRemotePart(new PartContext(segmentContext, 'rem-1'), remotePart(false), 'A')
		expect(lookInputLayers(without.pieces, VMixLayers.VMixLookInputA)).toHaveLength(0)
	})

	it('flags only unknown nonempty wipe files', () => {
		expect(isKnownWipeFile('wipes/wipe')).toBe(true)
		expect(isKnownWipeFile('wipes/wipe_sjv')).toBe(true)
		expect(isKnownWipeFile('')).toBe(true)
		expect(isKnownWipeFile('wipes/wipe_typo')).toBe(false)
	})

	it('Titles ingest rows are invalid with a clear reason', () => {
		const segment = convertIngestData(mockIngestContext, {
			externalId: 's',
			name: 'seg',
			rank: 0,
			payload: { name: 'seg', externalId: 's', rank: 0 },
			parts: [
				{
					externalId: 'p1',
					name: 'Titles',
					rank: 0,
					payload: { type: 'Titles', externalId: 'p1', name: 'Titles', pieces: [], script: '' },
				},
			],
		})
		expect(segment.parts[0].type).toBe(PartType.Invalid)
		expect(JSON.stringify(segment.parts[0].payload)).toContain('Titles parts are no longer supported')
	})

	it('only the exact Titles/Title type is invalid; "VT subtitles" still parses as VT', () => {
		const partOf = (type: string) =>
			convertIngestData(mockIngestContext, {
				externalId: 's',
				name: 'seg',
				rank: 0,
				payload: { name: 'seg', externalId: 's', rank: 0 },
				parts: [
					{
						externalId: 'p1',
						name: type,
						rank: 0,
						payload: { type, externalId: 'p1', name: type, pieces: [], script: '', duration: 0 },
					},
				],
			}).parts[0]
		const typeOf = (type: string) => partOf(type).type
		expect(typeOf('Titles')).toBe(PartType.Invalid)
		expect(typeOf('title')).toBe(PartType.Invalid)
		expect(typeOf(' Titles ')).toBe(PartType.Invalid)
		// Reaches the VT parser (fails there for lack of a clip, not as a Titles part).
		expect(JSON.stringify(partOf('VT subtitles').payload)).toContain('No video object')
	})
})
