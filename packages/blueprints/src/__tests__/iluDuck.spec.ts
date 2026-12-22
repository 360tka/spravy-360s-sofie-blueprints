import { describe, expect, it } from 'vitest'

import { IBlueprintPiece, TSR } from '@sofie-automation/blueprints-integration'

import { SourceLayer } from '../base/showstyle/applyconfig/layers.js'
import { executeIluDuck, IluDuckTriggerMode } from '../base/showstyle/executeActions/iluDuck.js'
import { LOOK_AUDIO_HANDOFF_PRIVATE_DATA_KEY } from '../base/showstyle/helpers/pgmLook.js'
import { CasparCGLayers } from '../base/studio/layers.js'

type Instance = { _id: string; piece: IBlueprintPiece }

function iluPiece(layer: string, sourceLayerId: string, mixer: object, keyframes?: unknown[]): IBlueprintPiece {
	return {
		externalId: layer,
		sourceLayerId,
		content: {
			timelineObjects: [
				{
					id: '',
					enable: { start: 0 },
					layer,
					content: {
						deviceType: TSR.DeviceType.CASPARCG,
						type: TSR.TimelineContentTypeCasparCg.MEDIA,
						file: 'clips/x',
						mixer,
					},
					...(keyframes ? { keyframes } : {}),
				},
			],
		},
	} as unknown as IBlueprintPiece
}

/** Minimal IActionExecutionContext: applies updatePieceInstance in place so presses accumulate. */
function mockContext(
	instances: Instance[],
	opts: { now?: number; keepaliveMs?: number; handoffMs?: number; reject?: boolean } = {}
) {
	const notes: string[] = []
	const context = {
		getCurrentTime: () => opts.now ?? 10_000,
		getPartInstance: async () => ({
			timings: { reportedStartedPlayback: 1_000 },
			part: {
				inTransition: { previousPartKeepaliveDuration: opts.keepaliveMs ?? 840 },
				privateData:
					opts.handoffMs === undefined ? {} : { [LOOK_AUDIO_HANDOFF_PRIVATE_DATA_KEY]: opts.handoffMs },
			},
		}),
		getPieceInstances: async () => instances,
		updatePieceInstance: async (id: string, piece: Partial<IBlueprintPiece>) => {
			if (opts.reject) throw new Error('Cannot update an infinite piece that is continued from a previous part')
			const inst = instances.find((i) => i._id === id)
			if (!inst) throw new Error(`no piece instance ${id}`)
			inst.piece = { ...inst.piece, ...piece }
			return inst
		},
		notifyUserInfo: (m: string) => notes.push(m),
		notifyUserWarning: (m: string) => notes.push(`WARN ${m}`),
	}
	return { context: context as never, notes }
}

const volumes = (piece: IBlueprintPiece) => {
	const obj = piece.content.timelineObjects[0] as { content: { mixer: { volume?: number } }; keyframes?: any[] }
	return [obj.content.mixer.volume, ...(obj.keyframes ?? []).map((kf) => kf.content.mixer.volume)]
}

describe('ILU duck action', () => {
	it('steps a wiped ILU ramp keyframe 100 → 80 → 60 → 30 % and keeps the sting hold at 0', async () => {
		const ramp = { id: '', enable: { start: 40 }, content: { mixer: { volume: 0.5 } } }
		const instances = [
			{
				_id: 'ilu',
				piece: iluPiece(CasparCGLayers.CasparCGPgmIluPlayerB, 'doublebox-ilu', { volume: 0 }, [ramp]),
			},
		]
		const { context, notes } = mockContext(instances)

		for (let i = 0; i < 4; i++) await executeIluDuck(context)
		expect(volumes(instances[0].piece)).toEqual([0, 0.15])
		expect(notes).toEqual(['ILU 80 %', 'ILU 60 %', 'ILU 30 %', 'ILU 30 %'])

		await executeIluDuck(context, IluDuckTriggerMode.RESET)
		expect(volumes(instances[0].piece)).toEqual([0, 0.5])
	})

	it('ducks a hard-cut ILU base volume and leaves the idle preview clone alone', async () => {
		const instances = [
			{ _id: 'ilu', piece: iluPiece(CasparCGLayers.CasparCGPgmIluPlayer, 'doublebox-ilu', { volume: 1 }) },
			{
				_id: 'preview',
				piece: iluPiece(CasparCGLayers.CasparCGPgmIluPlayerB, SourceLayer.LookIdlePreview, { volume: 1 }),
			},
		]
		const { context } = mockContext(instances)

		await executeIluDuck(context)
		expect(volumes(instances[0].piece)).toEqual([0.8])
		expect(volumes(instances[1].piece)).toEqual([1])
	})

	it('declines while the previous part still carries program audio', async () => {
		const instances = [
			{ _id: 'ilu', piece: iluPiece(CasparCGLayers.CasparCGPgmIluPlayer, 'doublebox-ilu', { volume: 1 }) },
		]
		const { context, notes } = mockContext(instances, { now: 1_500, keepaliveMs: 840 })

		await executeIluDuck(context)
		expect(volumes(instances[0].piece)).toEqual([1])
		expect(notes).toEqual(['WARN Take in progress — ILU volume not changed'])
	})

	it('declines between the outgoing off-air point and the vMix program cut', async () => {
		const instances = [
			{ _id: 'ilu', piece: iluPiece(CasparCGLayers.CasparCGPgmIluPlayer, 'doublebox-ilu', { volume: 1 }) },
		]
		// Take at 1000, keepalive 840, program cut 1000 → 1900 is past keepalive but before the cut.
		const { context, notes } = mockContext(instances, { now: 1_900, keepaliveMs: 840, handoffMs: 1_000 })

		await executeIluDuck(context)
		expect(volumes(instances[0].piece)).toEqual([1])
		expect(notes).toEqual(['WARN Take in progress — ILU volume not changed'])
	})

	it('reports a rejected update without claiming no ILU is on air', async () => {
		const instances = [
			{ _id: 'ilu', piece: iluPiece(CasparCGLayers.CasparCGPgmIluPlayer, 'doublebox-ilu', { volume: 1 }) },
		]
		const { context, notes } = mockContext(instances, { reject: true })

		await executeIluDuck(context)
		expect(notes).toEqual([
			'WARN ILU volume not changed: Cannot update an infinite piece that is continued from a previous part',
		])
	})

	it('warns when no ILU is on air', async () => {
		const { context, notes } = mockContext([])
		await executeIluDuck(context)
		expect(notes).toEqual(['WARN No ILU on air'])
	})
})
