import { beforeAll, describe, expect, it } from 'vitest'

import { JSONSchema } from '@sofie-automation/blueprints-integration'

import { getVmixLookFeedInput } from '../base/showstyle/helpers/visionMixer.js'
import { Studio360Config } from '../main/studio/configs/studio360.js'

interface JsonSchemaObject {
	[key: string]: unknown
}

let schema: JsonSchemaObject

beforeAll(async () => {
	// The manifest is evaluated against rollup-injected globals; stub them for vitest.
	const globals = globalThis as Record<string, unknown>
	globals.__VERSION__ ??= 'test'
	globals.__VERSION_TSR__ ??= 'test'
	globals.__VERSION_INTEGRATION__ ??= 'test'
	globals.__TRANSLATION_BUNDLES__ ??= '{}'
	const { baseManifest } = await import('../base/studio/manifest.js')
	schema = JSON.parse(baseManifest.studioConfigSchema as unknown as string) as JsonSchemaObject
})

function* walkObjects(node: unknown): Generator<JsonSchemaObject> {
	if (Array.isArray(node)) {
		for (const item of node) yield* walkObjects(item)
		return
	}
	if (node === null || typeof node !== 'object') return
	const obj = node as JsonSchemaObject
	yield obj
	for (const value of Object.values<unknown>(obj)) yield* walkObjects(value)
}

const TABLE_PROPERTIES = ['vmixSources', 'sisyfosSources'] as const

describe('studioConfigSchema (dereferenced manifest schema)', () => {
	it('uses no object-valued additionalProperties anywhere (Sofie renders tables from patternProperties)', () => {
		for (const obj of walkObjects(schema)) {
			const additional = obj['additionalProperties']
			expect(typeof additional === 'object' && additional !== null).toBe(false)
		}
	})

	it.each(TABLE_PROPERTIES)('%s is a patternProperties table with a single "" row schema', (name) => {
		const table = (schema.properties as JsonSchemaObject)[name] as JsonSchemaObject
		expect(table.type).toBe('object')
		const pattern = table.patternProperties as JsonSchemaObject
		expect(Object.keys(pattern)).toEqual([''])
		expect((pattern[''] as JsonSchemaObject).type).toBe('object')
	})

	it.each(TABLE_PROPERTIES)('%s row columns all carry a string type ($refs dereferenced)', (name) => {
		const table = (schema.properties as JsonSchemaObject)[name] as JsonSchemaObject
		const row = (table.patternProperties as JsonSchemaObject)[''] as JsonSchemaObject
		const columns = row.properties as JsonSchemaObject
		expect(columns).toBeDefined()
		for (const column of Object.keys(columns)) {
			expect(typeof (columns[column] as JsonSchemaObject).type).toBe('string')
		}
	})

	it('is vMix-only: no ATEM tables, vision mixer type enum is Vmix', () => {
		const properties = schema.properties as JsonSchemaObject
		expect(properties.atemSources).toBeUndefined()
		expect(properties.atemOutputs).toBeUndefined()
		expect(schema.required).not.toContain('atemSources')
		expect(schema.required).not.toContain('atemOutputs')
		const visionMixer = properties.visionMixer as JsonSchemaObject
		const type = (visionMixer.properties as JsonSchemaObject).type as JsonSchemaObject
		expect(type.enum).toEqual(['Vmix'])
		expect(Studio360Config.visionMixer.type).toBe('Vmix')
	})

	it('hypercomposed is an optional settings bag without Caspar-switched options', () => {
		const properties = schema.properties as JsonSchemaObject
		const casparcg = properties.casparcg as JsonSchemaObject
		const hypercomposed = (casparcg.properties as JsonSchemaObject).hypercomposed as JsonSchemaObject
		expect(casparcg.required).not.toContain('hypercomposed')
		expect(hypercomposed.required).toEqual([])
		const keys = Object.keys(hypercomposed.properties as JsonSchemaObject)
		expect(keys).toEqual(
			expect.arrayContaining(['ledChannel', 'pgmChannel', 'bgChannelA', 'bgChannelB', 'lookPrerollMs'])
		)
		// Legacy Caspar-switched keys stay accepted (so existing studio configs still validate) but are ignored.
		for (const legacy of ['camIngestChannel', 'pgmCameraProducer', 'pgmCameraVideoFilter']) {
			const prop = (hypercomposed.properties as JsonSchemaObject)[legacy] as JsonSchemaObject
			expect(prop.description).toMatch(/^Deprecated: ignored/)
		}
	})

	it('exposes the six required vmixProgram integer inputs', () => {
		const properties = schema.properties as JsonSchemaObject
		const vmixProgram = properties.vmixProgram as JsonSchemaObject
		expect(vmixProgram).toBeDefined()
		expect(vmixProgram.type).toBe('object')
		const programProperties = vmixProgram.properties as JsonSchemaObject
		for (const field of ['cameraInput', 'lookAInput', 'lookBInput', 'cleanGfxInput', 'bedAInput', 'bedCInput']) {
			expect((programProperties[field] as JsonSchemaObject)?.type).toBe('integer')
		}
		// cameraInput may be 0 (disables the vMix look camera); every other input is 1-based.
		expect((programProperties.cameraInput as JsonSchemaObject)?.minimum).toBe(0)
		for (const field of ['lookAInput', 'lookBInput', 'cleanGfxInput', 'bedAInput', 'bedCInput']) {
			expect((programProperties[field] as JsonSchemaObject)?.minimum).toBe(1)
		}
		expect(vmixProgram.required).toEqual(
			expect.arrayContaining([
				'cameraInput',
				'lookAInput',
				'lookBInput',
				'cleanGfxInput',
				'bedAInput',
				'bedCInput',
			])
		)
		expect(schema.required).toEqual(expect.arrayContaining(['vmixProgram']))
	})

	it('Studio360Config carries the vmixProgram defaults', () => {
		expect(Studio360Config.vmixProgram).toEqual({
			cameraInput: 1,
			lookAInput: 7,
			lookBInput: 8,
			lookAFeedInput: 2,
			lookBFeedInput: 3,
			cleanGfxInput: 4,
			bedAInput: 5,
			bedCInput: 6,
			bedDInput: 9,
			micInput: 17,
		})
	})

	it('getVmixLookFeedInput resolves the feed layer for each look slot', () => {
		expect(getVmixLookFeedInput(Studio360Config, 'A')).toBe(2)
		expect(getVmixLookFeedInput(Studio360Config, 'B')).toBe(3)
		// A feed equal to its look input — or 0/unset — disables the overlay.
		const feedEqualsLook = {
			...Studio360Config,
			vmixProgram: { ...Studio360Config.vmixProgram, lookAFeedInput: 7, lookBFeedInput: 0 },
		}
		expect(getVmixLookFeedInput(feedEqualsLook, 'A')).toBe(0)
		expect(getVmixLookFeedInput(feedEqualsLook, 'B')).toBe(0)
	})

	it('keeps $defs-free schema shape (sanity: dereference produced a plain object tree)', () => {
		expect((schema as JSONSchema).type).toBe('object')
	})
})
