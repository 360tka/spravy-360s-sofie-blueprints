import { describe, expect, it } from 'vitest'

import { NoteSeverity } from '@sofie-automation/blueprints-integration'

import { validateConfig } from '../base/studio/validateConfig.js'
import { Studio360Config } from '../main/studio/configs/studio360.js'

const config = (vmixProgram: Partial<typeof Studio360Config.vmixProgram>) =>
	({ ...Studio360Config, vmixProgram: { ...Studio360Config.vmixProgram, ...vmixProgram } }) as never

describe('studio validateConfig', () => {
	it('accepts a config with both look feed inputs set', () => {
		expect(validateConfig({} as never, config({ lookAFeedInput: 12, lookBFeedInput: 13 }))).toEqual([])
	})

	it('errors for each look slot without a feed input (0 or equal to the look input)', () => {
		const messages = validateConfig(
			{} as never,
			config({ lookAInput: 2, lookAFeedInput: 0, lookBInput: 3, lookBFeedInput: 3 })
		)
		expect(messages).toHaveLength(2)
		expect(messages.every((m) => m.level === NoteSeverity.ERROR)).toBe(true)
		expect(messages.map((m) => String(m.message.key ?? m.message))).toEqual([
			expect.stringContaining('look A'),
			expect.stringContaining('look B'),
		])
	})
})
