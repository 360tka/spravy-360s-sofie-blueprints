import { BlueprintMappings, ICommonContext, LookaheadMode, TSR } from '@sofie-automation/blueprints-integration'

import { BlueprintConfig } from '../../helpers/config.js'
import { AbstractLayers } from '../../layers.js'
import { getCasparCGMappings } from './casparcg.js'
import { getSisyfosMappings } from './sisyfos.js'
import { getVMixMappings } from './vmix.js'

export function getMappingsDefaults(_context: ICommonContext, config: BlueprintConfig): BlueprintMappings {
	const mappings: BlueprintMappings = {
		[AbstractLayers.CoreAbstract]: {
			device: TSR.DeviceType.ABSTRACT,
			deviceId: 'abstract0',
			lookahead: LookaheadMode.NONE,
			options: {},
		},
		...getSisyfosMappings(config),
		...getCasparCGMappings(config),
	}

	Object.assign(
		mappings,
		getVMixMappings(config.studio.vmixSources, config.studio.vmixProgram, config.studio.visionMixer.deviceId)
	)

	return mappings
}
