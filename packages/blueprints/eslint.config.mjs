import { generateEslintConfig } from '@sofie-automation/code-standard-preset/eslint/main.mjs'

const config = await generateEslintConfig({
	testRunner: 'vitest',
})

export default [
	...config,
	{
		files: ['src/**/*.ts'],
		ignores: ['src/**/__tests__/**', 'src/**/__mocks__/**'],
		rules: {
			// Core runs bundles in a VM sandbox without this global: it throws at playout.
			'no-restricted-globals': [
				'error',
				{ name: 'structuredClone', message: 'Not in Core blueprint sandbox; use JSON clone.' },
			],
		},
	},
]
