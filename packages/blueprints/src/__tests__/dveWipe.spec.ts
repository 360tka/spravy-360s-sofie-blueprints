import { describe, expect, it, vi } from 'vitest'

import { SourceLayer } from '../base/showstyle/applyconfig/layers.js'
import { DVEProps, PartProps, PartType } from '../base/showstyle/definitions/index.js'
import { generateDVEPart } from '../base/showstyle/part-adapters/dve.js'
import { PartContext } from '../common/context.js'
import { ObjectType } from '../common/definitions/objects.js'
import { mockSegmentContext } from './helpers/smokeRundownIngest.js'

describe('DVE part wipes', () => {
	it('drops the wipe (and its ForceMute) and warns, since no stinger fires', () => {
		const segmentContext = mockSegmentContext()
		const notifyUserWarning = vi.fn()
		const context = new PartContext(
			{
				...segmentContext,
				notifyUserWarning,
				getShowStyleConfig: () => ({
					dvePresets: {
						test: {
							name: 'test',
							boxes: 0,
							preset: JSON.stringify({ boxes: [], properties: {}, border: {} }),
						},
					},
				}),
			},
			'part-dve-wipe'
		)
		const part: PartProps<DVEProps> = {
			type: PartType.DVE,
			rawType: 'DVE',
			rawTitle: 'DVE',
			payload: { externalId: 'dve', name: 'DVE', duration: 8000, layout: '', inputs: [] },
			objects: [
				{
					id: 'w1',
					objectType: ObjectType.Video,
					objectTime: 0,
					duration: 2000,
					clipName: 'wipes/wipe',
					attributes: { playLayer: 'wipe', fileName: 'wipes/wipe' },
				} as never,
			],
		}
		const result = generateDVEPart(context, part)
		expect(result.pieces.some((p) => p.sourceLayerId === (SourceLayer.PgmWipe as string))).toBe(false)
		const layers = result.pieces.flatMap((p) => p.content.timelineObjects.map((o) => String(o.layer)))
		expect(layers.some((l) => /ForceMute/i.test(l))).toBe(false)
		expect(notifyUserWarning.mock.calls[0]?.[0]).toContain('DVE')
	})
})
