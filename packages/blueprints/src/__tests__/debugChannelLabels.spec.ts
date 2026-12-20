import { describe, expect, it } from 'vitest'

import { TSR } from '@sofie-automation/blueprints-integration'

import { createDebugChannelLabelTimeline } from '../base/showstyle/helpers/debugChannelLabels.js'
import { CasparCGLayers } from '../base/studio/layers.js'
import { baseStudioConfig } from './helpers/smokeRundownIngest.js'

function templateLabels(config = baseStudioConfig) {
	return createDebugChannelLabelTimeline(config).map((obj) => {
		const content = obj.content as TSR.TimelineContentCCGTemplate
		return {
			layer: obj.layer,
			label: (content.data as { label?: string }).label,
		}
	})
}

describe('createDebugChannelLabelTimeline', () => {
	it('emits nothing when debugChannelLabels is unset', () => {
		expect(createDebugChannelLabelTimeline(baseStudioConfig)).toEqual([])
	})

	it('uses the configured hypercomposed channel numbers in burn-in text', () => {
		const hypercomposed = baseStudioConfig.casparcg.hypercomposed
		expect(
			templateLabels({
				...baseStudioConfig,
				casparcg: {
					...baseStudioConfig.casparcg,
					hypercomposed: {
						...hypercomposed,
						debugChannelLabels: true,
					},
				},
			})
		).toEqual([
			{ layer: CasparCGLayers.CasparCGDebugLabelLed, label: '1. LED' },
			{ layer: CasparCGLayers.CasparCGDebugLabelPgm, label: '4. PGM' },
			{ layer: CasparCGLayers.CasparCGDebugLabelDoubleBox, label: '2. DoubleBox' },
			{ layer: CasparCGLayers.CasparCGDebugLabelFull, label: '3. Full' },
		])
	})

	it('uses remapped CasparCG channels in burn-in text', () => {
		expect(
			templateLabels({
				...baseStudioConfig,
				casparcg: {
					...baseStudioConfig.casparcg,
					hypercomposed: {
						ledChannel: 4,
						pgmChannel: 5,
						bgChannelA: 6,
						bgChannelB: 7,
						debugChannelLabels: true,
					},
				},
			})
		).toEqual([
			{ layer: CasparCGLayers.CasparCGDebugLabelLed, label: '4. LED' },
			{ layer: CasparCGLayers.CasparCGDebugLabelPgm, label: '5. PGM' },
			{ layer: CasparCGLayers.CasparCGDebugLabelDoubleBox, label: '6. DoubleBox' },
			{ layer: CasparCGLayers.CasparCGDebugLabelFull, label: '7. Full' },
		])
	})
})
