import { describe, expect, it } from 'vitest'

import { IBlueprintPiece, PieceLifespan, TSR } from '@sofie-automation/blueprints-integration'

import { SourceLayer } from '../base/showstyle/applyconfig/layers.js'
import { syncWipeMutesForTransition } from '../base/showstyle/helpers/pgmLook.js'
import { getVmixCameraInput, getVmixLookInput } from '../base/showstyle/helpers/visionMixer.js'
import { SisyfosLayers, VMixLayers } from '../base/studio/layers.js'
import { baseStudioConfig } from './helpers/smokeRundownIngest.js'

const CAMERA = getVmixCameraInput(baseStudioConfig)
const LOOK_A = getVmixLookInput(baseStudioConfig, 'A')

function programPiece(input: number): IBlueprintPiece {
	return {
		externalId: `prog-${input}`,
		name: 'prog',
		enable: { start: 0 },
		lifespan: PieceLifespan.WithinPart,
		sourceLayerId: SourceLayer.VO as string,
		outputLayerId: 'pgm',
		content: {
			timelineObjects: [
				{
					id: '',
					enable: { start: 0 },
					layer: VMixLayers.VMixMeProgram,
					content: { deviceType: TSR.DeviceType.VMIX, type: TSR.TimelineContentTypeVMix.PROGRAM, input },
				},
			],
		},
	} as unknown as IBlueprintPiece
}

const mute = (id: string) => ({ id, enable: { start: 0, duration: 1000 }, layer: SisyfosLayers.ForceMute, content: {} })

function wipePiece(): IBlueprintPiece {
	return {
		externalId: 'wipe',
		name: 'wipe',
		enable: { start: 0 },
		lifespan: PieceLifespan.WithinPart,
		sourceLayerId: SourceLayer.PgmWipe as string,
		outputLayerId: 'pgm',
		content: {
			timelineObjects: [{ id: 'w', layer: 'other', enable: { start: 0 }, content: {} }, mute('m1'), mute('m2')],
		},
	} as unknown as IBlueprintPiece
}

type Inst = { _id: string; piece: IBlueprintPiece }

/** Stateful mock: updatePieceInstance mutates the stored instance like Core would. */
function setup(currentInput: number | undefined, nextInput: number) {
	const next: Inst[] = [
		{ _id: 'np', piece: programPiece(nextInput) },
		{ _id: 'nw', piece: wipePiece() },
	]
	let current: Inst[] | undefined =
		currentInput === undefined ? undefined : [{ _id: 'cp', piece: programPiece(currentInput) }]
	const context = {
		getPartInstance: async (which: 'current' | 'next') =>
			which === 'current' ? (current ? { part: {} } : undefined) : { part: {} },
		getPieceInstances: async (which: 'current' | 'next') => (which === 'current' ? (current ?? []) : next),
		updatePieceInstance: async (id: string, update: { content?: IBlueprintPiece['content'] }) => {
			const inst = next.find((i) => i._id === id) ?? next[0]
			inst.piece = { ...inst.piece, content: update.content as IBlueprintPiece['content'] }
			return {}
		},
	} as never
	return {
		context,
		setCurrent: (input: number) => (current = [{ _id: 'cp', piece: programPiece(input) }]),
		muteIds: () =>
			(next[1].piece.content.timelineObjects ?? [])
				.filter((o) => String(o.layer) === (SisyfosLayers.ForceMute as string))
				.map((o) => o.id),
		otherCount: () =>
			(next[1].piece.content.timelineObjects ?? []).filter((o) => String(o.layer) === 'other').length,
	}
}

describe('syncWipeMutesForTransition', () => {
	it('suppresses wipe mutes when current and next share a non-look input', async () => {
		const s = setup(CAMERA, CAMERA)
		await syncWipeMutesForTransition(s.context, baseStudioConfig)
		expect(s.muteIds()).toEqual([])
		expect(s.otherCount()).toBe(1)
	})

	it('keeps mutes when jumping from a look-input part to the same part', async () => {
		const s = setup(LOOK_A, CAMERA)
		await syncWipeMutesForTransition(s.context, baseStudioConfig)
		expect(s.muteIds()).toEqual(['m1', 'm2'])
	})

	it('keeps mutes on the first Take (no current part)', async () => {
		const s = setup(undefined, CAMERA)
		await syncWipeMutesForTransition(s.context, baseStudioConfig)
		expect(s.muteIds()).toEqual(['m1', 'm2'])
	})

	it('restores mutes on re-next and is idempotent', async () => {
		const s = setup(CAMERA, CAMERA)
		await syncWipeMutesForTransition(s.context, baseStudioConfig)
		await syncWipeMutesForTransition(s.context, baseStudioConfig)
		expect(s.muteIds()).toEqual([])
		s.setCurrent(LOOK_A)
		await syncWipeMutesForTransition(s.context, baseStudioConfig)
		expect(s.muteIds()).toEqual(['m1', 'm2'])
		await syncWipeMutesForTransition(s.context, baseStudioConfig)
		expect(s.muteIds()).toEqual(['m1', 'm2'])
		expect(s.otherCount()).toBe(1)
	})
})
