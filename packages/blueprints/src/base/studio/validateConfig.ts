import { ICommonContext, IConfigMessage } from '@sofie-automation/blueprints-integration'

import { StudioConfig } from './helpers/config.js'

export function validateConfig(_context: ICommonContext, _config: StudioConfig): Array<IConfigMessage> {
	return []
}
