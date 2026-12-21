import { beforeAll, describe, expect, it, vi } from 'vitest'

import {
	BlueprintPlayoutPersistentStore,
	IBlueprintPiece,
	IOnSetAsNextContext,
	IOnTakeContext,
	ITimelineEventContext,
	PieceLifespan,
	TSR,
} from '@sofie-automation/blueprints-integration'

import { SourceLayer } from '../base/showstyle/applyconfig/layers.js'
import {
	createCountupRevealPiece,
	delayCountupRevealToWipeEnd,
	retimeCountupRevealPieceForShowClock,
} from '../base/showstyle/helpers/countupReveal.js'
import {
	CALIBRATION_FRAME_FILE,
	createStudioCalibrationClearPiece,
	createVmixRecordingPiece,
	LED_TEST_FRAME_FILE,
} from '../base/showstyle/helpers/studioCalibration.js'
import { generateParts } from '../base/showstyle/part-adapters/index.js'
import { bridgeLedPreShowIntoFirstPart, getBaseline } from '../base/showstyle/rundown/baseline.js'
import { convertIngestData } from '../base/showstyle/sofie-editor-parsers/index.js'
import { getCasparCGMappings } from '../base/studio/applyConfig/mappings/casparcg.js'
import { getVMixMappings } from '../base/studio/applyConfig/mappings/vmix.js'
import { TimelineBlueprintExt } from '../base/studio/customTypes.js'
import { StudioConfig, VisionMixerDevice } from '../base/studio/helpers/config.js'
import { CasparCGLayers, VMixLayers } from '../base/studio/layers.js'
import {
	baseStudioConfig,
	loadSmokeRundownExport,
	mockIngestContext,
	mockSegmentContext,
	smokeExportToIngestSegment,
} from './helpers/smokeRundownIngest.js'

const vmixStudioConfig: StudioConfig = {
	...baseStudioConfig,
	visionMixer: { type: VisionMixerDevice.VMix, host: '127.0.0.1', port: 8088, deviceId: 'vmix0' },
	casparcg: {
		...baseStudioConfig.casparcg,
		hypercomposed: { ledChannel: 1, pgmChannel: 4, bgChannelA: 2, bgChannelB: 3 },
	},
	vmixSources: {},
	vmixProgram: {
		cameraInput: 1,
		lookAInput: 2,
		lookBInput: 3,
		lookAFeedInput: 5,
		lookBFeedInput: 6,
		cleanGfxInput: 4,
		bedAInput: 7,
		bedCInput: 8,
	},
}

let baseManifest: typeof import('../base/showstyle/manifest.js').baseManifest

beforeAll(async () => {
	// The manifest is evaluated against rollup-injected globals; stub them for vitest.
	const globals = globalThis as Record<string, unknown>
	globals.__VERSION__ ??= 'test'
	globals.__VERSION_TSR__ ??= 'test'
	globals.__VERSION_INTEGRATION__ ??= 'test'
	baseManifest = (await import('../base/showstyle/manifest.js')).baseManifest
})

/** Baseline timeline objects for the given studio config. */
function baselineObjects(config: StudioConfig): TimelineBlueprintExt[] {
	const baseline = getBaseline({
		getStudioConfig: () => ({ studio: config }),
		getShowStyleConfig: () => ({ dvePresets: {} }),
		logDebug: () => undefined,
		logInfo: () => undefined,
		logWarning: () => undefined,
		logError: () => undefined,
	} as unknown as Parameters<typeof getBaseline>[0])
	return (baseline.timelineObjects ?? []) as TimelineBlueprintExt[]
}

describe('studio calibration baseline', () => {
	it('LED + look-B carry the calibration frame on hypercomposed Caspar studios', () => {
		const objs = baselineObjects(baseStudioConfig)
		expect(objs.find((obj) => obj.layer === CasparCGLayers.CasparCGLedTestframe)?.content).toMatchObject({
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: LED_TEST_FRAME_FILE,
		})
		expect(objs.find((obj) => obj.layer === CasparCGLayers.CasparCGLookCalibFrame)?.content).toMatchObject({
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: CALIBRATION_FRAME_FILE,
			loop: true,
		})
	})

	it('vMix studios keep the calibration frame but move the camera onto look input B', () => {
		const objs = baselineObjects(vmixStudioConfig)
		expect(objs.find((obj) => obj.layer === CasparCGLayers.CasparCGLookCalibFrame)?.content).toMatchObject({
			file: CALIBRATION_FRAME_FILE,
		})
		// The camera is a vMix input, never a Caspar layer.
		// Look B carries rehearsal + on-air variants; both keep the camera UNDER
		// the feed on layer 2 — the db_loop frame inside the feed keys Cam1 into
		// the DoubleBox window (never a cam-over-feed layer).
		const lookBObjs = objs.filter((obj) => obj.layer === VMixLayers.VMixLookInputB)
		expect(lookBObjs).toHaveLength(2)
		for (const lookB of lookBObjs) {
			const layers = (lookB.content as TSR.TimelineContentVMixInput).layers
			expect(layers?.[1]?.input).toBe(vmixStudioConfig.vmixProgram.cameraInput)
			expect(layers?.[2]?.input).toBe(vmixStudioConfig.vmixProgram.lookBFeedInput)
			expect(layers?.[3]).toBeUndefined()
		}
		const lookA = objs.find((obj) => obj.layer === VMixLayers.VMixLookInputA)
		const layersA = (lookA?.content as TSR.TimelineContentVMixInput)?.layers
		expect(layersA?.[1]?.input).toBe(vmixStudioConfig.vmixProgram.cameraInput)
		expect(layersA?.[2]?.input).toBe(vmixStudioConfig.vmixProgram.lookAFeedInput)
		expect(layersA?.[3]).toBeUndefined()
	})

	it('calibration layers are mapped on LED 114 and BG B (channel 3) 119', () => {
		const mappings = getCasparCGMappings({ studio: baseStudioConfig })
		expect(mappings[CasparCGLayers.CasparCGLedTestframe]?.options).toMatchObject({ channel: 1, layer: 114 })
		expect(mappings[CasparCGLayers.CasparCGLookCalibFrame]?.options).toMatchObject({ channel: 3, layer: 119 })
	})
})

describe('rehearsal calibration config', () => {
	const withCalibration = (rehearsalCalibration: StudioConfig['rehearsalCalibration']): StudioConfig => ({
		...vmixStudioConfig,
		rehearsalCalibration,
	})
	const rehearsalLookB = (objs: TimelineBlueprintExt[]) =>
		objs.filter((obj) => obj.layer === VMixLayers.VMixLookInputB)

	it('defaults reproduce the historical frames and camera', () => {
		for (const config of [vmixStudioConfig, withCalibration({})]) {
			const objs = baselineObjects(config)
			expect((objs.find((o) => o.layer === CasparCGLayers.CasparCGLedTestframe)?.content as any).file).toBe(
				'assets/testframe'
			)
			expect((objs.find((o) => o.layer === CasparCGLayers.CasparCGLookCalibFrame)?.content as any).file).toBe(
				'loops/db_loop'
			)
			expect(rehearsalLookB(objs)).toHaveLength(2)
			expect(createStudioCalibrationClearPiece('p', config)?.content.timelineObjects).toHaveLength(3)
		}
	})

	it('uses custom files', () => {
		const objs = baselineObjects(withCalibration({ ledTestFrameFile: 'x/led', lookFrameFile: 'x/look' }))
		expect(
			(objs.find((o) => o.layer === CasparCGLayers.CasparCGLedTestframe)?.content as TSR.TimelineContentCCGMedia)
				.file
		).toBe('x/led')
		expect(
			(
				objs.find((o) => o.layer === CasparCGLayers.CasparCGLookCalibFrame)
					?.content as TSR.TimelineContentCCGMedia
			).file
		).toBe('x/look')
	})

	it('an empty file drops just that layer, in baseline and clear piece', () => {
		const config = withCalibration({ ledTestFrameFile: '' })
		const objs = baselineObjects(config)
		expect(objs.find((o) => o.layer === CasparCGLayers.CasparCGLedTestframe)).toBeUndefined()
		expect(objs.find((o) => o.layer === CasparCGLayers.CasparCGLookCalibFrame)).toBeDefined()
		const layers = (createStudioCalibrationClearPiece('p', config)?.content.timelineObjects ?? []).map((o) =>
			String(o.layer)
		)
		expect(layers).not.toContain(CasparCGLayers.CasparCGLedTestframe)
		expect(layers).toContain(CasparCGLayers.CasparCGLookCalibFrame)
	})

	it('cameraOnLookB:false drops the rehearsal camera variant', () => {
		const config = withCalibration({ cameraOnLookB: false })
		expect(rehearsalLookB(baselineObjects(config))).toHaveLength(1)
		const layers = (createStudioCalibrationClearPiece('p', config)?.content.timelineObjects ?? []).map((o) =>
			String(o.layer)
		)
		expect(layers).not.toContain(VMixLayers.VMixLookInputB)
	})

	it('enabled:false emits no calibration objects and no clear piece', () => {
		const config = withCalibration({ enabled: false })
		const objs = baselineObjects(config)
		expect(objs.find((o) => o.layer === CasparCGLayers.CasparCGLedTestframe)).toBeUndefined()
		expect(objs.find((o) => o.layer === CasparCGLayers.CasparCGLookCalibFrame)).toBeUndefined()
		expect(rehearsalLookB(objs)).toHaveLength(1)
		expect(createStudioCalibrationClearPiece('p', config)).toBeUndefined()
	})
})

describe('studio calibration clear piece', () => {
	it('EMPTYs all calibration layers, lasting until rundown end', () => {
		const piece = createStudioCalibrationClearPiece('part1')
		if (!piece) throw new Error('expected a clear piece')
		expect(piece.lifespan).toBe(PieceLifespan.OutOnRundownEnd)
		const layers = (piece.content.timelineObjects ?? []).map((obj) => String(obj.layer))
		expect(layers.sort()).toEqual(
			[CasparCGLayers.CasparCGLedTestframe, CasparCGLayers.CasparCGLookCalibFrame].sort()
		)
		for (const obj of piece.content.timelineObjects ?? []) {
			expect((obj.content as TSR.TimelineContentCCGMedia).file).toBe('EMPTY')
		}
	})

	it('every generated part carries the clear piece (any part may be the first Take)', () => {
		const exportData = loadSmokeRundownExport()
		const ctx = {
			...mockSegmentContext(),
			getStudioConfig: () => ({ studio: vmixStudioConfig }),
		} as ReturnType<typeof mockSegmentContext>
		for (const segId of [...new Set(exportData.parts.map((p) => p.segmentId))]) {
			const intermediate = convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, segId))
			for (const generated of generateParts(ctx, intermediate).parts) {
				const clears = generated.pieces.filter(
					(piece) => piece.sourceLayerId === (SourceLayer.StudioCalibrationClear as string)
				)
				expect(clears, `part ${generated.part.externalId}`).toHaveLength(1)
				expect(clears[0].lifespan).toBe(PieceLifespan.OutOnRundownEnd)
			}
		}
	})
})

describe('vMix recording', () => {
	it('recording piece is RECORDING on:true until rundown end', () => {
		const piece = createVmixRecordingPiece()
		expect(piece.lifespan).toBe(PieceLifespan.OutOnRundownEnd)
		expect(piece.extendOnHold).not.toBe(true)
		expect(piece.sourceLayerId).not.toBe(VMixLayers.VMixRecording)
		const obj = (piece.content.timelineObjects ?? [])[0] as TimelineBlueprintExt<TSR.TimelineContentVMixRecording>
		expect(obj.layer).toBe(VMixLayers.VMixRecording)
		expect(obj.enable).toEqual({ while: 1 })
		expect(obj.content).toMatchObject({ type: TSR.TimelineContentTypeVMix.RECORDING, on: true })
	})

	it('maps the recording layer onto the vMix device', () => {
		const mappings = getVMixMappings(vmixStudioConfig.vmixSources, vmixStudioConfig.vmixProgram, 'vmix0')
		expect(mappings[VMixLayers.VMixRecording]?.options).toMatchObject({
			mappingType: TSR.MappingVmixType.Recording,
		})
	})

	/** Persistent-state store stub preloaded with `initial`. */
	const makePersistentState = (initial: Record<string, unknown> = {}) => {
		const store = { ...initial }
		return {
			getKey: (key: string) => store[key],
			setKey: (key: string, value: unknown) => {
				store[key] = value
			},
		} as unknown as BlueprintPlayoutPersistentStore<{ vmixRecordingStarted?: boolean }>
	}

	/** onTake context stub: records inserted pieces and reports next-part source layers. */
	const makeTakeContext = (config: StudioConfig, isRehearsal: boolean, nextSourceLayerIds: string[] = []) => {
		const inserted: IBlueprintPiece[] = []
		const context = {
			getStudioConfig: () => ({ studio: config }),
			getShowStyleConfig: () => ({ dvePresets: {} }),
			getHashId: (origin: string) => `hash_${origin}`,
			getCurrentTime: () => Date.now(),
			isRehearsal,
			getPartInstance: async (_part: 'current' | 'next') => ({ rehearsal: isRehearsal, part: {} }),
			getPieceInstances: async (_part: 'current' | 'next') =>
				nextSourceLayerIds.map((sourceLayerId) => ({
					_id: sourceLayerId,
					piece: { sourceLayerId, content: {} },
				})),
			insertPiece: async (_part: 'current' | 'next', piece: IBlueprintPiece) => {
				inserted.push(piece)
				return {}
			},
			updatePieceInstance: async () => ({}),
		}
		return { context: context as unknown as IOnTakeContext, inserted }
	}

	it('onTake inserts the recording piece on the first on-air Take and flags the show as recording', async () => {
		// First on-air take on a vMix studio → recording piece is inserted and
		// the persistent flag is set so onSetAsNext keeps arming parts.
		const playoutPersistentState = makePersistentState()
		const onAir = makeTakeContext(vmixStudioConfig, false)
		await baseManifest.onTake?.(onAir.context, playoutPersistentState)
		// First Take also inserts the bed-A start piece — count only recording.
		expect(onAir.inserted.filter((p) => p.externalId === 'first_take_vmix_recording')).toHaveLength(1)
		expect(playoutPersistentState.getKey('vmixRecordingStarted')).toBe(true)

		// Next take: still inserts if the taken part lacks one (auto-next can
		// land on a part that was nexted before the flag existed).
		const secondTake = makeTakeContext(vmixStudioConfig, false)
		await baseManifest.onTake?.(secondTake.context, makePersistentState({ vmixRecordingStarted: true }))
		expect(secondTake.inserted.filter((p) => p.externalId === 'first_take_vmix_recording')).toHaveLength(1)

		// If the taken part already carries a recording piece (e.g. armed by
		// onSetAsNext or continued as an infinite), nothing is inserted — but
		// the flag still refreshes.
		const freshState = makePersistentState()
		const continued = makeTakeContext(vmixStudioConfig, false, [SourceLayer.VmixRecording])
		await baseManifest.onTake?.(continued.context, freshState)
		expect(continued.inserted.filter((p) => p.name === 'vMix recording')).toHaveLength(0)
		expect(freshState.getKey('vmixRecordingStarted')).toBe(true)

		// Rehearsal take → no recording, no flag (the bed-A start piece may still land).
		const rehearsal = makeTakeContext(vmixStudioConfig, true)
		const rehearsalState = makePersistentState()
		await baseManifest.onTake?.(rehearsal.context, rehearsalState)
		expect(rehearsal.inserted.filter((p) => p.name === 'vMix recording')).toHaveLength(0)
		expect(rehearsalState.getKey('vmixRecordingStarted')).toBeUndefined()
	})

	it('onSetAsNext arms nexted parts with the recording piece once the show is on air', async () => {
		/**
		 * onSetAsNext context for a nexted part; `nextSourceLayerIds` / `nextPieces`
		 * pre-seed its piece instances, `inserted`/`removed` capture mutations.
		 */
		const makeContext = (
			config: StudioConfig,
			nextSourceLayerIds: string[] = [],
			nextRehearsal = false,
			nextExpectedDuration?: number,
			nextPieces: Array<Record<string, unknown>> = []
		) => {
			const inserted: IBlueprintPiece[] = []
			const removed: string[] = []
			const context = {
				getStudioConfig: () => ({ studio: config }),
				getShowStyleConfig: () => ({ dvePresets: {} }),
				getPartInstance: async (_part: 'current' | 'next') => ({
					rehearsal: nextRehearsal,
					part: { expectedDuration: nextExpectedDuration },
				}),
				getPieceInstances: async (_part: 'current' | 'next') => [
					...nextSourceLayerIds.map((sourceLayerId) => ({
						_id: sourceLayerId,
						piece: { sourceLayerId, content: {} },
					})),
					...nextPieces,
				],
				insertPiece: async (_part: 'next', piece: IBlueprintPiece) => {
					inserted.push(piece)
					return {}
				},
				removePieceInstances: async (_part: 'current' | 'next', ids: string[]) => {
					removed.push(...ids)
					return ids
				},
			}
			return { context: context as unknown as IOnSetAsNextContext, inserted, removed }
		}

		// Auto-next lands on a part armed while it was next → its own recording
		// piece starts at the boundary, so the intro's dying copy cannot stop it.
		const armed = makeContext(vmixStudioConfig)
		await baseManifest.onSetAsNext?.(armed.context, makePersistentState({ vmixRecordingStarted: true }))
		expect(armed.inserted).toHaveLength(1)

		// Before the first on-air take (flag unset — e.g. activation, or a
		// rehearsal activation) → nothing is armed.
		const beforeFirstTake = makeContext(vmixStudioConfig)
		await baseManifest.onSetAsNext?.(beforeFirstTake.context, makePersistentState())
		expect(beforeFirstTake.inserted).toHaveLength(0)

		// Already armed (or continued as an infinite) → no duplicate.
		const already = makeContext(vmixStudioConfig, [SourceLayer.VmixRecording])
		await baseManifest.onSetAsNext?.(already.context, makePersistentState({ vmixRecordingStarted: true }))
		expect(already.inserted).toHaveLength(0)

		// Legacy `vmix_recording` source layer (part nexted before the layer
		// rename) → removed (its control object shadows the TSR layer) and a
		// fresh copy is inserted.
		const legacy = makeContext(vmixStudioConfig, [VMixLayers.VMixRecording])
		await baseManifest.onSetAsNext?.(legacy.context, makePersistentState({ vmixRecordingStarted: true }))
		expect(legacy.removed).toEqual([VMixLayers.VMixRecording])
		expect(legacy.inserted).toHaveLength(1)

		// Playlist flipped to rehearsal while active (persistent flag left set)
		// → part instances created in rehearsal are not armed.
		const rehearsalPart = makeContext(vmixStudioConfig, [], true)
		await baseManifest.onSetAsNext?.(rehearsalPart.context, makePersistentState({ vmixRecordingStarted: true }))
		expect(rehearsalPart.inserted).toHaveLength(0)
	})

	it('caps the outro recording copy at the timed part duration', async () => {
		const outroPiece = {
			_id: 'outro-piece',
			piece: {
				sourceLayerId: SourceLayer.PgmIntro,
				content: {
					timelineObjects: [
						{
							layer: CasparCGLayers.CasparCGPgmIntroPlayer,
							content: { file: 'assets/outro' },
						},
					],
				},
			},
		}
		/**
		 * Context for the timed outro part (expectedDuration 6500); inserted pieces
		 * are appended to `nextPieces` so repeated onTake/onSetAsNext calls see the
		 * armed state, removed ids are spliced back out.
		 */
		const contextFactory = (
			sourceLayerIds: string[] = [],
			pieces: Array<{ _id: string; piece: { name?: string; sourceLayerId: string; content: object } }> = [
				outroPiece,
			]
		) => {
			const inserted: IBlueprintPiece[] = []
			const removed: string[] = []
			const nextPieces: Array<Record<string, unknown>> = [
				...sourceLayerIds.map((sourceLayerId) => ({
					_id: sourceLayerId,
					piece: { sourceLayerId, content: {} },
				})),
				...pieces,
			]
			const context = {
				getStudioConfig: () => ({ studio: vmixStudioConfig }),
				getShowStyleConfig: () => ({ dvePresets: {} }),
				getCurrentTime: () => Date.now(),
				getPartInstance: async () => ({ rehearsal: false, part: { expectedDuration: 6500 } }),
				getPieceInstances: async () => nextPieces,
				/** Records the piece and reflects it in `nextPieces` for later calls. */
				insertPiece: async (_part: 'next', piece: IBlueprintPiece) => {
					nextPieces.push({ _id: piece.externalId ?? `inserted_${nextPieces.length}`, piece })
					inserted.push(piece)
					return {}
				},
				/** Records the removed ids and splices them out of `nextPieces`. */
				removePieceInstances: async (_part: 'current' | 'next', ids: string[]) => {
					removed.push(...ids)
					for (const id of ids) {
						const index = nextPieces.findIndex((instance) => instance._id === id)
						if (index >= 0) nextPieces.splice(index, 1)
					}
					return ids
				},
			}
			return { context: context as unknown as IOnSetAsNextContext, inserted, removed }
		}

		const fresh = contextFactory()
		await baseManifest.onSetAsNext?.(fresh.context, makePersistentState({ vmixRecordingStarted: true }))
		expect(fresh.inserted[0]?.enable).toEqual({ start: 0, duration: 6500 })

		// An existing copy may be a Core-continued infinite that updatePieceInstance
		// cannot touch → capped with a dedicated OFF object at the expected end.
		const continued = contextFactory([SourceLayer.VmixRecording])
		await baseManifest.onSetAsNext?.(continued.context, makePersistentState({ vmixRecordingStarted: true }))
		expect(continued.inserted).toHaveLength(1)
		expect(continued.inserted[0]?.enable).toEqual({ start: 6460 })
		expect((continued.inserted[0]?.content.timelineObjects?.[0]?.content as { on?: boolean } | undefined)?.on).toBe(
			false
		)

		// A repeat ensure on the same part must not stack a second OFF piece —
		// the stop piece shares the recording source layer, so the presence
		// check alone cannot tell it apart from an unbounded copy.
		await baseManifest.onSetAsNext?.(continued.context, makePersistentState({ vmixRecordingStarted: true }))
		expect(continued.inserted).toHaveLength(1)

		// Manual Take after onSetAsNext armed a bounded copy → that copy already
		// ends the recording at the expected duration, so the take must not add
		// a redundant OFF piece.
		const takeAfterArm = contextFactory()
		await baseManifest.onSetAsNext?.(takeAfterArm.context, makePersistentState({ vmixRecordingStarted: true }))
		expect(takeAfterArm.inserted).toHaveLength(1)
		await baseManifest.onTake?.(
			takeAfterArm.context as unknown as IOnTakeContext,
			makePersistentState({ vmixRecordingStarted: true })
		)
		// onTake may add the bed-A start piece; assert no extra recording copy.
		expect(takeAfterArm.inserted.filter((p) => p.name === 'vMix recording')).toHaveLength(1)

		// Explicit outro identity survives normalization on the piece name — caps
		// even when the file no longer matches the outro regex.
		const namedOutro = contextFactory(
			[],
			[
				{
					_id: 'named-outro',
					piece: {
						name: 'Outro | assets/custom_close',
						sourceLayerId: SourceLayer.PgmIntro,
						content: { timelineObjects: [] },
					},
				},
			]
		)
		await baseManifest.onSetAsNext?.(namedOutro.context, makePersistentState({ vmixRecordingStarted: true }))
		expect(namedOutro.inserted[0]?.enable).toEqual({ start: 0, duration: 6500 })
	})
})

describe('countup show clock', () => {
	const makePersistentState = (initial: Record<string, unknown> = {}) => {
		const store = { ...initial }
		return {
			store,
			state: {
				getKey: (key: string) => store[key],
				setKey: (key: string, value: unknown) => {
					store[key] = value
				},
			} as unknown as BlueprintPlayoutPersistentStore<unknown> & { getKey: (key: string) => unknown },
		}
	}

	const makeRevealInstance = () => {
		const piece = createCountupRevealPiece(mockSegmentContext(), baseStudioConfig, 'part-db-1')
		delayCountupRevealToWipeEnd([piece], 2500, baseStudioConfig)
		return {
			_id: 'countup-piece-instance',
			partInstanceId: 'part-instance',
			infinite: { infiniteInstanceIndex: 0, fromPreviousPart: false },
			piece: { ...piece, _id: 'countup-piece' },
		}
	}

	const keyframeStarts = (content: IBlueprintPiece['content'] | undefined) => {
		const templateObject = content?.timelineObjects?.find(
			(obj) => obj.layer === CasparCGLayers.CasparCGGraphicsLogo
		)
		return (templateObject?.keyframes ?? []).map((keyframe) => (keyframe.enable as { start: number }).start)
	}

	it('onTake retimes the reveal piece to the first-Take zero point', async () => {
		vi.useFakeTimers()
		try {
			const firstTakeAt = 1_700_000_000_000
			vi.setSystemTime(firstTakeAt + 38770)
			const { state } = makePersistentState({ countupStartedAt: firstTakeAt })
			const instance = makeRevealInstance()
			const continuation = {
				...makeRevealInstance(),
				_id: 'continued-countup-piece-instance',
				infinite: { infiniteInstanceIndex: 1, fromPreviousPart: true },
			}
			const updates: Array<{ id: string; piece: Partial<IBlueprintPiece> }> = []
			const context = {
				getStudioConfig: () => ({ studio: baseStudioConfig }),
				getShowStyleConfig: () => ({ dvePresets: {} }),
				getHashId: (origin: string) => `hash_${origin}`,
				getCurrentTime: () => Date.now(),
				isRehearsal: false,
				getPartInstance: async () => ({ _id: 'taken-part-instance', rehearsal: false, part: {} }),
				getPieceInstances: async () => [continuation, instance],
				updatePieceInstance: async (id: string, piece: Partial<IBlueprintPiece>) => {
					updates.push({ id, piece })
					return {}
				},
				insertPiece: async () => ({}),
			} as unknown as IOnTakeContext

			await baseManifest.onTake?.(context, state)

			expect(updates).toHaveLength(1)
			expect(updates[0].id).toBe('countup-piece-instance')
			expect(keyframeStarts(updates[0].piece.content)).toEqual([2500, 61230, 161230, 261230])
		} finally {
			vi.useRealTimers()
		}
	})

	it('onSetAsNext pre-retimes an auto-nexted reveal before Core writes the first part start time', async () => {
		const { hypercomposed: _hypercomposed, ...casparcgWithoutHypercomposed } = baseStudioConfig.casparcg
		const config: StudioConfig = { ...baseStudioConfig, casparcg: casparcgWithoutHypercomposed }
		const firstTakeAt = 1_700_000_000_000
		const { state } = makePersistentState({
			countupStartedAt: firstTakeAt,
			countupLastTakeAt: firstTakeAt,
			countupLastTakePartInstanceId: 'current-part-instance',
		})
		const instance = makeRevealInstance()
		const updates: Array<{ id: string; piece: Partial<IBlueprintPiece> }> = []
		const currentPartInstance = {
			_id: 'current-part-instance',
			rehearsal: false,
			part: { _id: 'current-part', autoNext: true, expectedDuration: 5000 },
		}
		const context = {
			manuallySelected: false,
			getStudioConfig: () => ({ studio: config }),
			getShowStyleConfig: () => ({ dvePresets: {} }),
			getHashId: (origin: string) => `hash_${origin}`,
			getPartInstance: async (part: 'current' | 'next') =>
				part === 'current'
					? currentPartInstance
					: { _id: 'next-part-instance', rehearsal: false, part: { _id: 'next-part' } },
			getPieceInstances: async () => [instance],
			updatePieceInstance: async (id: string, piece: Partial<IBlueprintPiece>) => {
				updates.push({ id, piece })
				return {}
			},
			insertPiece: async () => ({}),
		} as unknown as IOnSetAsNextContext

		await baseManifest.onSetAsNext?.(context, state)

		expect(updates).toHaveLength(1)
		expect(keyframeStarts(updates[0].piece.content)).toEqual([2500, 95000, 195000, 295000])
	})

	it('refines the countup zero point from the first Take part report', async () => {
		const callbackTimeZero = 1_700_000_000_000
		const reportedFirstStart = callbackTimeZero - 650
		const { state } = makePersistentState({
			countupStartedAt: callbackTimeZero,
			countupFirstTakePartInstanceId: 'first-take-instance',
		})
		const timeline = [{ id: 'sentinel' }] as never[]
		const context = {
			currentPartInstance: {
				_id: 'first-take-instance',
				timings: { reportedStartedPlayback: reportedFirstStart },
			},
		} as unknown as ITimelineEventContext

		const result = await baseManifest.onTimelineGenerate?.(context, timeline, state, undefined, [])

		expect(state.getKey('countupStartedAt')).toBe(reportedFirstStart)
		expect(result?.timeline).toBe(timeline)

		const otherPartContext = {
			currentPartInstance: {
				_id: 'other-instance',
				timings: { reportedStartedPlayback: reportedFirstStart + 10000 },
			},
		} as unknown as ITimelineEventContext
		await baseManifest.onTimelineGenerate?.(otherPartContext, timeline, state, undefined, [])
		expect(state.getKey('countupStartedAt')).toBe(reportedFirstStart)
	})

	it('exactly corrects the auto-nexted reveal from the reported part start, preserving fired milestones', async () => {
		const { hypercomposed: _hypercomposed, ...casparcgWithoutHypercomposed } = baseStudioConfig.casparcg
		const config: StudioConfig = { ...baseStudioConfig, casparcg: casparcgWithoutHypercomposed }
		const firstTakeReportedAt = 1_700_000_000_000
		const reportedCurrentStart = firstTakeReportedAt + 99700
		const plannedCurrentStart = reportedCurrentStart - 100
		const now = reportedCurrentStart + 250
		const { state } = makePersistentState({ countupStartedAt: firstTakeReportedAt })

		// Hard-cut reveal: the wrongly predicted 100 s milestone has already fired
		// at 300 ms, so the exact 400 ms position must not replace it and replay the tick.
		const hardCutPiece = createCountupRevealPiece(mockSegmentContext(), config, 'part-db-1')
		const predictedPiece = retimeCountupRevealPieceForShowClock(hardCutPiece, config, 99700)
		const instance = {
			...makeRevealInstance(),
			piece: { ...predictedPiece, _id: 'countup-piece' },
		}
		const updates: Array<{ id: string; piece: Partial<IBlueprintPiece> }> = []
		const context = {
			manuallySelected: false,
			getStudioConfig: () => ({ studio: config }),
			getShowStyleConfig: () => ({ dvePresets: {} }),
			getHashId: (origin: string) => `hash_${origin}`,
			getCurrentTime: () => now,
			getPartInstance: async (part: 'current' | 'next') =>
				part === 'current'
					? {
							_id: 'db-part-instance',
							rehearsal: false,
							part: { _id: 'db-part' },
							timings: {
								reportedStartedPlayback: reportedCurrentStart,
								plannedStartedPlayback: plannedCurrentStart,
							},
						}
					: { _id: 'next-part-instance', rehearsal: false, part: { _id: 'next-part' } },
			getPieceInstances: async (part: 'current' | 'next') => (part === 'current' ? [instance] : []),
			updatePieceInstance: async (id: string, piece: Partial<IBlueprintPiece>) => {
				updates.push({ id, piece })
				return {}
			},
			insertPiece: async () => ({}),
		} as unknown as IOnSetAsNextContext

		await baseManifest.onSetAsNext?.(context, state)

		expect(updates).toHaveLength(1)
		expect(updates[0].id).toBe('countup-piece-instance')
		expect(keyframeStarts(updates[0].piece.content)).toEqual([0, 300, 100400, 200400])
		const templateObject = updates[0].piece.content?.timelineObjects?.find(
			(obj) => obj.layer === CasparCGLayers.CasparCGGraphicsLogo
		)
		expect(templateObject?.content).toMatchObject({
			type: TSR.TimelineContentTypeCasparCg.TEMPLATE,
			templateType: 'html',
			name: 'gfx/logo-counter',
			useStopCommand: true,
		})
		expect(state.getKey('countupExactCorrectedPartInstanceId')).toBe('db-part-instance')

		await baseManifest.onSetAsNext?.(context, state)
		expect(updates).toHaveLength(1)
	})

	it('skips the on-air piece rewrite when the exact correction is within one frame', async () => {
		const { hypercomposed: _hypercomposed, ...casparcgWithoutHypercomposed } = baseStudioConfig.casparcg
		const config: StudioConfig = { ...baseStudioConfig, casparcg: casparcgWithoutHypercomposed }
		const firstTakeReportedAt = 1_700_000_000_000
		const reportedCurrentStart = firstTakeReportedAt + 38750
		const { state } = makePersistentState({ countupStartedAt: firstTakeReportedAt })
		const predictedPiece = retimeCountupRevealPieceForShowClock(makeRevealInstance().piece, config, 38770)
		const instance = {
			...makeRevealInstance(),
			piece: { ...predictedPiece, _id: 'countup-piece' },
		}
		const updates: Array<{ id: string; piece: Partial<IBlueprintPiece> }> = []
		const context = {
			manuallySelected: false,
			getStudioConfig: () => ({ studio: config }),
			getShowStyleConfig: () => ({ dvePresets: {} }),
			getHashId: (origin: string) => `hash_${origin}`,
			getCurrentTime: () => reportedCurrentStart + 100,
			getPartInstance: async (part: 'current' | 'next') =>
				part === 'current'
					? {
							_id: 'db-part-instance',
							rehearsal: false,
							part: { _id: 'db-part' },
							timings: { reportedStartedPlayback: reportedCurrentStart },
						}
					: { _id: 'next-part-instance', rehearsal: false, part: { _id: 'next-part' } },
			getPieceInstances: async (part: 'current' | 'next') => (part === 'current' ? [instance] : []),
			updatePieceInstance: async (id: string, piece: Partial<IBlueprintPiece>) => {
				updates.push({ id, piece })
				return {}
			},
			insertPiece: async () => ({}),
		} as unknown as IOnSetAsNextContext

		await baseManifest.onSetAsNext?.(context, state)

		expect(updates).toHaveLength(0)
		expect(state.getKey('countupExactCorrectedPartInstanceId')).toBe('db-part-instance')
	})
	const makeTakeContext = (opts: {
		now: number
		isRehearsal: boolean
		hasCurrent: boolean
		updates: Array<{ id: string; piece: Partial<IBlueprintPiece> }>
	}) =>
		({
			getStudioConfig: () => ({ studio: baseStudioConfig }),
			getShowStyleConfig: () => ({ dvePresets: {} }),
			getHashId: (origin: string) => `hash_${origin}`,
			getCurrentTime: () => opts.now,
			isRehearsal: opts.isRehearsal,
			getPartInstance: async (part: 'current' | 'next') =>
				part === 'current' && !opts.hasCurrent
					? undefined
					: { _id: `${part}-part-instance`, rehearsal: opts.isRehearsal, part: {} },
			getPieceInstances: async () => [makeRevealInstance()],
			updatePieceInstance: async (id: string, piece: Partial<IBlueprintPiece>) => {
				opts.updates.push({ id, piece })
				return {}
			},
			insertPiece: async () => ({}),
		}) as unknown as IOnTakeContext

	it('rehearsal Takes run the record clock too', async () => {
		const updates: Array<{ id: string; piece: Partial<IBlueprintPiece> }> = []
		const { state } = makePersistentState()
		const t0 = 1_700_000_000_000
		await baseManifest.onTake?.(makeTakeContext({ now: t0, isRehearsal: true, hasCurrent: false, updates }), state)
		await baseManifest.onTake?.(
			makeTakeContext({ now: t0 + 35000, isRehearsal: true, hasCurrent: true, updates }),
			state
		)
		expect(state.getKey('countupStartedAt')).toBe(t0)
		// Počítadlo part taken 35 s into the show: 100 s lands 65 s into that part, not 100 s.
		expect(keyframeStarts(updates[1].piece.content)).toEqual([2500, 65000, 165000, 265000])
	})

	it('restarts the clock on a fresh activation and on the first on-air Take after rehearsal', async () => {
		const t0 = 1_700_000_000_000
		const stale = makePersistentState({ countupStartedAt: t0 - 3_600_000 })
		await baseManifest.onTake?.(
			makeTakeContext({ now: t0, isRehearsal: false, hasCurrent: false, updates: [] }),
			stale.state
		)
		expect(stale.state.getKey('countupStartedAt')).toBe(t0)

		const rehearsed = makePersistentState({ countupStartedAt: t0, countupClockRehearsal: true })
		await baseManifest.onTake?.(
			makeTakeContext({ now: t0 + 50000, isRehearsal: false, hasCurrent: true, updates: [] }),
			rehearsed.state
		)
		expect(rehearsed.state.getKey('countupStartedAt')).toBe(t0 + 50000)
		expect(rehearsed.state.getKey('countupClockRehearsal')).toBe(false)
	})

	describe('segment-boundary resync', () => {
		const continued = (privateData?: unknown) => ({
			...makeRevealInstance(),
			_id: 'continued-countup',
			infinite: { infiniteInstanceIndex: 3, fromPreviousPart: true },
			piece: { ...makeRevealInstance().piece, privateData },
		})
		const runSetAsNext = async (nextSegmentId: string, nextPieces: unknown[], blockTakeDuration = 0) => {
			const inserted: IBlueprintPiece[] = []
			const context = {
				manuallySelected: true,
				getStudioConfig: () => ({ studio: baseStudioConfig }),
				getShowStyleConfig: () => ({ dvePresets: {} }),
				getHashId: (origin: string) => `hash_${origin}`,
				getCurrentTime: () => 1_700_000_100_000,
				getPartInstance: async (part: 'current' | 'next') =>
					part === 'current'
						? { _id: 'cur', rehearsal: false, segmentId: 'seg-1', part: { _id: 'cur-part' } }
						: {
								_id: 'nxt',
								rehearsal: false,
								segmentId: nextSegmentId,
								part: { _id: 'nxt-part', externalId: 'nxt-part', inTransition: { blockTakeDuration } },
							},
				getPieceInstances: async (part: 'current' | 'next') => (part === 'next' ? nextPieces : []),
				updatePieceInstance: async () => ({}),
				insertPiece: async (_part: 'next', piece: IBlueprintPiece) => {
					inserted.push(piece)
					return {}
				},
			} as unknown as IOnSetAsNextContext
			await baseManifest.onSetAsNext?.(
				context,
				makePersistentState({ countupStartedAt: 1_700_000_000_000 }).state
			)
			return inserted.filter((piece) => piece.externalId?.endsWith('_countup_reveal'))
		}

		it('inserts a fresh counter in the first part of a new segment', async () => {
			const inserted = await runSetAsNext('seg-2', [continued()])
			expect(inserted).toHaveLength(1)
			expect(inserted[0].externalId).toBe('nxt-part_countup_reveal')
			expect(inserted[0].lifespan).toBe(PieceLifespan.OutOnRundownEnd)
		})

		it('reveals the fresh counter at sting end on wiped parts, at Take on hard cuts', async () => {
			expect(keyframeStarts((await runSetAsNext('seg-2', [continued()]))[0].content)[0]).toBe(0)
			const wiped = await runSetAsNext('seg-2', [continued()], 2700)
			expect(keyframeStarts(wiped[0].content)[0]).toBe(2700)
		})

		it('never resyncs at part boundaries, over an own copy, or a fixed-schedule counter', async () => {
			expect(await runSetAsNext('seg-1', [continued()])).toHaveLength(0)
			expect(await runSetAsNext('seg-2', [continued(), makeRevealInstance()])).toHaveLength(0)
			expect(await runSetAsNext('seg-2', [continued({ countupFixedSchedule: true })])).toHaveLength(0)
		})

		it('leaves pre-marker bounded and AdLib counters alone (no privateData)', async () => {
			const legacyBounded = {
				...continued(),
				piece: { ...continued().piece, enable: { start: 0, duration: 60000 } },
			}
			const legacyAdLib = { ...continued(), adLibSourceId: 'adlib-countup' }
			expect(await runSetAsNext('seg-2', [legacyBounded])).toHaveLength(0)
			expect(await runSetAsNext('seg-2', [legacyAdLib])).toHaveLength(0)
		})
	})
})

describe('LED pre-show bridge into the first part', () => {
	const preShow = (layer: string) => ({ id: layer, layer, enable: { while: '.before_first_part' }, priority: 0 })
	const pieceObj = (layer: string) => ({ id: `p_${layer}`, layer, enable: { start: 0 }, pieceInstanceId: 'pi1' })
	const pieces = [{ _id: 'pi1', partInstanceId: 'first' }]

	it('keeps pre-show LED objects alive during the first part when the part covers the layer', () => {
		const timeline = [
			preShow(CasparCGLayers.CasparCGClipPlayer1),
			preShow(CasparCGLayers.CasparCGLedPodHeadline),
			pieceObj(CasparCGLayers.CasparCGClipPlayer1),
		] as never[]
		bridgeLedPreShowIntoFirstPart(timeline, pieces, 'first', undefined)
		const enables = (timeline as { enable: unknown }[]).map((o) => o.enable)
		expect(enables[0]).toEqual({ while: 1 })
		// No pod piece in the first part → the pod pre-show still ends at the Take.
		expect(enables[1]).toEqual({ while: '.before_first_part' })
	})

	it('does nothing before the first Take or after the second', () => {
		for (const [current, previous] of [
			[undefined, undefined],
			['second', 'first'],
		] as const) {
			const timeline = [
				preShow(CasparCGLayers.CasparCGClipPlayer1),
				pieceObj(CasparCGLayers.CasparCGClipPlayer1),
			] as never[]
			bridgeLedPreShowIntoFirstPart(timeline, pieces, current, previous)
			expect((timeline[0] as { enable: unknown }).enable).toEqual({ while: '.before_first_part' })
		}
	})
})
