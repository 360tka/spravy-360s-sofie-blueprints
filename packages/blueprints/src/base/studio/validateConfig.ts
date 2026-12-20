import { ICommonContext, IConfigMessage, NoteSeverity } from '@sofie-automation/blueprints-integration'

import { t } from '../../common/util.js'
import { getVmixLookFeedInput } from '../showstyle/helpers/visionMixer.js'
import { StudioConfig } from './helpers/config.js'

export function validateConfig(_context: ICommonContext, config: StudioConfig): Array<IConfigMessage> {
	const messages: IConfigMessage[] = []

	// A look slot without a feed input has no Caspar look channel on air: the baseline
	// no longer injects a bg_loop, so the look would be camera-only / black.
	for (const slot of ['A', 'B'] as const) {
		if (config.vmixProgram && getVmixLookFeedInput(config, slot) <= 0) {
			messages.push({
				level: NoteSeverity.ERROR,
				message: t(
					`vMix look ${slot} has no feed input (vmixProgram.look${slot}FeedInput must be set to a vMix input other than look${slot}Input) — look ${slot} will air without its Caspar look feed.`
				),
			})
		}
	}

	return messages
}
