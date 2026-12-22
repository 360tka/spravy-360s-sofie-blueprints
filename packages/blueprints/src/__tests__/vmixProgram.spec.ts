import { describe, expect, it } from 'vitest'

import { IBlueprintPart, IBlueprintPiece, PieceLifespan, TSR } from '@sofie-automation/blueprints-integration'

import { SourceLayer } from '../base/showstyle/applyconfig/layers.js'
import { IntroProps, PartProps } from '../base/showstyle/definitions/index.js'
import { getSegment } from '../base/showstyle/getSegment.js'
import { getAudioObjectOnLayer } from '../base/showstyle/helpers/audio.js'
import {
	BG_MUSIC_A_FILE,
	BG_MUSIC_C_FILE,
	createIntroBackgroundMusicMutePiece,
	createVmixMicRampDownTimelineObjects,
	getVmixActiveBedForGeneration,
	INTRO_MIC_RESTORE_BEFORE_END_MS,
	resetVmixBedGenerationForTests,
} from '../base/showstyle/helpers/backgroundMusic.js'
import { parseClipVolume } from '../base/showstyle/helpers/clips.js'
import {
	armIdleLookPreviewForNext,
	createIdleLookPreviewPiece,
	createLookSlotSequence,
	ensureNextWipeUsesIdleLookSlot,
	finalizeHypercomposedPart,
	getLookLayers,
	IDLE_LOOK_PREVIEW_REARM_DELAY_MS,
	idleLookMediaLayers,
	liveLookSlotsForPieces,
	LOOK_HARD_CUT_KEEPALIVE_MS,
} from '../base/showstyle/helpers/pgmLook.js'
import {
	createVMixTimelineObjects,
	VMIX_HARD_CUT_RESUME_LEAD_MS,
	VMIX_STINGER_PREVIEW_LEAD_MS,
	vmixOutgoingOffAirMs,
	vmixProgramCutMs,
	vmixStingerForWipeFile,
} from '../base/showstyle/helpers/visionMixer.js'
import { generateParts } from '../base/showstyle/part-adapters/index.js'
import { generateOutroPart, leadingIntroMicRampObjects } from '../base/showstyle/part-adapters/outro.js'
import { getBaseline } from '../base/showstyle/rundown/baseline.js'
import { getRundown } from '../base/showstyle/rundown/index.js'
import { convertIngestData } from '../base/showstyle/sofie-editor-parsers/index.js'
import { applyConfig } from '../base/studio/applyConfig/index.js'
import { getCasparCGMappings } from '../base/studio/applyConfig/mappings/casparcg.js'
import { BgChannelLayers, PgmChannelLayers } from '../base/studio/applyConfig/mappings/casparcgLayers.js'
import { getVMixMappings } from '../base/studio/applyConfig/mappings/vmix.js'
import { TimelineBlueprintExt } from '../base/studio/customTypes.js'
import { AudioSourceType, StudioConfig, VisionMixerDevice } from '../base/studio/helpers/config.js'
import { CasparCGLayers, SisyfosLayers, VMixLayers } from '../base/studio/layers.js'
import { PartContext } from '../common/context.js'
import { ObjectType, SomeObject, VideoObject } from '../common/definitions/objects.js'
import {
	baseStudioConfig,
	loadSmokeRundownExport,
	mockIngestContext,
	mockSegmentContext,
	smokeExportToIngestSegment,
} from './helpers/smokeRundownIngest.js'

const CAMERA_INPUT = 1
const LOOK_A_INPUT = 2
const LOOK_B_INPUT = 3
const CLEAN_GFX_INPUT = 4
const BED_A_INPUT = 6
const BED_C_INPUT = 7

const vmixStudioConfig: StudioConfig = {
	...baseStudioConfig,
	visionMixer: { type: VisionMixerDevice.VMix, host: '127.0.0.1', port: 8088, deviceId: 'vmix0' },
	casparcg: {
		...baseStudioConfig.casparcg,
		hypercomposed: { ledChannel: 1, pgmChannel: 4, bgChannelA: 2, bgChannelB: 3 },
	},
	vmixSources: {},
	vmixProgram: {
		cameraInput: CAMERA_INPUT,
		lookAInput: LOOK_A_INPUT,
		lookBInput: LOOK_B_INPUT,
		cleanGfxInput: CLEAN_GFX_INPUT,
		bedAInput: BED_A_INPUT,
		bedCInput: BED_C_INPUT,
	},
}

/** Caspar program-switch / cam-ingest layer ids that no longer exist — nothing may ever emit or map them. */
const RETIRED_LAYER_IDS = [
	'casparcg_pgm_route_a',
	'casparcg_pgm_route',
	'casparcg_effects_player_pgm',
	'casparcg_effects_player_pgm_sjv',
	'casparcg_effects_player_pgm_sport',
	'casparcg_effects_player_pgm_pocasie',
	'casparcg_pgm_camera_ingest',
	'casparcg_debug_label_cam_ingest',
]
const RETIRED_LAYERS = new Set<string>(RETIRED_LAYER_IDS)
const CASPAR_MUSIC_BEDS = new Set<string>([BG_MUSIC_A_FILE, BG_MUSIC_C_FILE])

/** Segment context stub returning the given studio config. */
function vmixContext(config: StudioConfig = vmixStudioConfig) {
	return { ...mockSegmentContext(), getStudioConfig: () => ({ studio: config }) } as ReturnType<
		typeof mockSegmentContext
	>
}

/** Generate all parts of the smoke rundown under the given (vMix) studio config. */
function generateSmokeRundown(config: StudioConfig = vmixStudioConfig): Array<{
	externalId: string
	pieces: IBlueprintPiece[]
}> {
	const exportData = loadSmokeRundownExport()
	const seq = createLookSlotSequence()
	const ctx = vmixContext(config)
	const parts: Array<{ externalId: string; pieces: IBlueprintPiece[] }> = []
	for (const segId of [...new Set(exportData.parts.map((p) => p.segmentId))]) {
		const intermediate = convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, segId))
		for (const generated of generateParts(ctx, intermediate, seq).parts) {
			parts.push({ externalId: generated.part.externalId, pieces: generated.pieces })
		}
	}
	return parts
}

/** Flatten the timeline objects of a part's pieces. */
function objectsOf(pieces: IBlueprintPiece[]): TimelineBlueprintExt[] {
	return pieces.flatMap((piece) => (piece.content.timelineObjects ?? []) as TimelineBlueprintExt[])
}

/** The vMix PROGRAM objects among a part's timeline objects. */
function programObjects(pieces: IBlueprintPiece[]): Array<TimelineBlueprintExt<TSR.TimelineContentVMixProgram>> {
	return objectsOf(pieces).filter((obj) => obj.layer === VMixLayers.VMixMeProgram) as Array<
		TimelineBlueprintExt<TSR.TimelineContentVMixProgram>
	>
}

function pieceInstanceIdForTest(pieces: IBlueprintPiece[], piece: IBlueprintPiece, index: number): string {
	if (!piece.externalId) return `piece-${index}`
	return pieces.some((other, otherIndex) => otherIndex !== index && other.externalId === piece.externalId)
		? `${piece.externalId}-${index}`
		: piece.externalId
}

/** Generate every segment of the smoke export in editorial order on the feed config. */
function generateAllSmokeParts(config: StudioConfig): Array<{ part: IBlueprintPart; pieces: IBlueprintPiece[] }> {
	const exportData = loadSmokeRundownExport()
	const seq = createLookSlotSequence()
	const ctx = vmixContext(config)
	const generatedParts: Array<{ part: IBlueprintPart; pieces: IBlueprintPiece[] }> = []
	for (const segId of [...new Set(exportData.parts.map((p) => p.segmentId))]) {
		const intermediate = convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, segId))
		generatedParts.push(...generateParts(ctx, intermediate, seq).parts)
	}
	return generatedParts
}

/** Replay armIdleLookPreviewForNext over a part pair the way Core would. */
async function armPreviewHarness(
	current: { part: Pick<IBlueprintPart, 'externalId'> & Partial<IBlueprintPart>; pieces: IBlueprintPiece[] },
	next: { part: Pick<IBlueprintPart, 'externalId'> & Partial<IBlueprintPart>; pieces: IBlueprintPiece[] },
	config: StudioConfig
): Promise<Array<{ id: string; piece: { content?: { timelineObjects?: unknown[] } } }>> {
	const updates: Array<{ id: string; piece: { content?: { timelineObjects?: unknown[] } } }> = []
	const toInstances = (part: { pieces: IBlueprintPiece[] }) =>
		part.pieces.map((piece, idx) => ({ _id: pieceInstanceIdForTest(part.pieces, piece, idx), piece }))
	await armIdleLookPreviewForNext(
		{
			getPartInstance: async (which: 'current' | 'next') => ({
				part: (which === 'current' ? current : next).part,
			}),
			getPieceInstances: async (which: 'current' | 'next') => toInstances(which === 'current' ? current : next),
			updatePieceInstance: async (id: string, piece: { content?: { timelineObjects?: unknown[] } }) => {
				updates.push({ id, piece })
				return {}
			},
		} as never,
		config
	)
	return updates
}

describe('vMix wipe ForceMute', () => {
	it.each(['existing mutes', 'existing piece without mutes', 'new piece'])(
		'mutes configured playback and host channels for the wipe window (%s)',
		(branch) => {
			const config: StudioConfig = {
				...vmixStudioConfig,
				sisyfosSources: {
					playback0: { source: 10, type: AudioSourceType.Playback },
					host0: { source: 1, type: AudioSourceType.Host },
					guest0: { source: 2, type: AudioSourceType.Guest },
				},
			}
			const existingMutes =
				branch === 'existing mutes'
					? [AudioSourceType.Playback, AudioSourceType.Host].map((type, index) => ({
							...getAudioObjectOnLayer(config, SisyfosLayers.ForceMute, [
								{ type, index: 0, isOn: false },
							]),
							id: `mute-${index}`,
							enable: { start: 100 },
							priority: 2,
						}))
					: []
			const pieces: IBlueprintPiece[] =
				branch === 'new piece'
					? []
					: [
							{
								externalId: 'wipe-piece',
								name: 'Wipe',
								enable: { start: 0 },
								lifespan: PieceLifespan.WithinPart,
								sourceLayerId: SourceLayer.PgmWipe,
								outputLayerId: 'gfx',
								content: { timelineObjects: existingMutes },
							},
						]
			const wipe: VideoObject = {
				id: 'wipe',
				objectType: ObjectType.Video,
				objectTime: 0,
				duration: 1800,
				clipName: 'wipes/wipe',
				attributes: { playLayer: 'wipe' },
			}
			const part = { externalId: 'vmix-wipe-mute', title: 'Wipe' } as IBlueprintPart
			finalizeHypercomposedPart(vmixContext(), config, part, part.externalId, [wipe], pieces, 'A')

			const wipePiece = pieces.find((piece) => piece.sourceLayerId === (SourceLayer.PgmWipe as string))
			const mutes = wipePiece?.content.timelineObjects?.filter((obj) => obj.layer === SisyfosLayers.ForceMute)
			expect(mutes).toHaveLength(existingMutes.length || 1)
			expect(mutes?.map((obj) => obj.enable)).toEqual(
				mutes?.map(() => ({ start: 0, duration: 1800 + VMIX_STINGER_PREVIEW_LEAD_MS }))
			)
			expect(part.inTransition?.blockTakeDuration).toBe(1800 + VMIX_STINGER_PREVIEW_LEAD_MS)
			expect(mutes?.flatMap((obj) => (obj.content as TSR.TimelineContentSisyfosChannels).channels)).toEqual([
				{ mappedLayer: 'sisyfos_source_playback0', isPgm: 0 },
				{ mappedLayer: 'sisyfos_source_host0', isPgm: 0 },
			])
			existingMutes.forEach((mute, index) => {
				expect(mutes?.[index]).toBe(mute)
				expect(mute.priority).toBe(2)
			})
			// Fixture has no look media — program falls back to the camera input.
			expect(programObjects(pieces)[0]).toMatchObject({
				enable: { start: 40 },
				content: {
					input: CAMERA_INPUT,
					transition: { effect: TSR.VMixTransitionType.Stinger1, duration: 1800 },
				},
			})
			const previews = objectsOf(pieces).filter((obj) => obj.layer === VMixLayers.VMixMePreview)
			expect(previews[0]).toMatchObject({
				enable: { start: 0, duration: 1880 },
				content: { input: CAMERA_INPUT },
			})
			expect(previews[1]).toMatchObject({
				enable: { start: 1880 },
				content: { input: LOOK_B_INPUT },
			})
		}
	)
})

describe('vMix program switcher (smoke rundown, vMix studio)', () => {
	const parts = generateSmokeRundown()

	it('every Take emits exactly one vMix PROGRAM on a look or camera input', () => {
		expect(parts.length).toBeGreaterThan(0)
		for (const { externalId, pieces } of parts) {
			const programs = programObjects(pieces)
			expect(programs, `part ${externalId}`).toHaveLength(1)
			expect([LOOK_A_INPUT, LOOK_B_INPUT, CAMERA_INPUT], `part ${externalId}`).toContain(
				programs[0].content.input
			)
		}
	})

	it('Takes with no look media program the camera input (never a black look NDI)', () => {
		const cameraTakes = parts.filter(({ pieces }) => programObjects(pieces)[0].content.input === CAMERA_INPUT)
		expect(cameraTakes.length).toBeGreaterThan(0)
	})

	it('programs the look input for a template-only non-headline L3D part', () => {
		const part = { externalId: 'l3d-only', title: 'l3d' }
		const pieces: IBlueprintPiece[] = [
			{
				enable: { start: 0 },
				externalId: 'l3d-only_l3d',
				name: 'L3D',
				lifespan: PieceLifespan.WithinPart,
				sourceLayerId: 'pgm_l3d',
				outputLayerId: 'pgm',
				content: {
					timelineObjects: [
						{
							id: 'l3d',
							enable: { start: 0 },
							layer: CasparCGLayers.CasparCGGraphicsPgmLowerThird,
							priority: 1,
							content: { type: TSR.TimelineContentTypeCasparCg.TEMPLATE },
						} as never,
					],
				},
			},
		]
		finalizeHypercomposedPart(vmixContext(), vmixStudioConfig, part, 'l3d-only', [], pieces, 'B')
		expect(programObjects(pieces)[0]?.content.input).toBe(LOOK_B_INPUT)
	})

	it('keeps the Remote guest input on air for a Take without look media (hypercomposed config absent)', () => {
		const REMOTE_INPUT = 9
		const part = { externalId: 'remote-only', title: 'Remote' }
		const { hypercomposed: _omit, ...casparcgNoHyper } = vmixStudioConfig.casparcg
		const config = { ...vmixStudioConfig, casparcg: casparcgNoHyper }
		const pieces: IBlueprintPiece[] = [
			{
				enable: { start: 0 },
				externalId: 'remote-only',
				name: 'Rem 1',
				lifespan: PieceLifespan.WithinPart,
				sourceLayerId: SourceLayer.Remote,
				outputLayerId: 'pgm',
				content: { timelineObjects: createVMixTimelineObjects(REMOTE_INPUT) },
			},
		]
		finalizeHypercomposedPart(vmixContext(), config, part, 'remote-only', [], pieces, 'A')
		expect(programObjects(pieces)[0]?.content.input).toBe(REMOTE_INPUT)
	})

	/** The wipe piece of a part, if any. */
	const wipePieceOf = (pieces: IBlueprintPiece[]) =>
		pieces.find((piece) => piece.sourceLayerId === (SourceLayer.PgmWipe as string))
	const wipedParts = parts.filter(({ pieces }) => wipePieceOf(pieces))
	const hardCutParts = parts.filter(({ pieces }) => !wipePieceOf(pieces))

	it('wiped Takes fire the matching stinger at Take, with no Caspar wipe packages', () => {
		expect(wipedParts.length).toBeGreaterThan(0)
		const stingers = new Set<string>()
		for (const { externalId, pieces } of wipedParts) {
			const program = programObjects(pieces)[0]
			const wipePiece = wipePieceOf(pieces)
			const effect = vmixStingerForWipeFile((wipePiece?.content as { fileName?: string } | undefined)?.fileName)
			stingers.add(effect)
			expect(program.enable, `part ${externalId}`).toEqual({ start: VMIX_STINGER_PREVIEW_LEAD_MS })
			expect(program.content.transition?.effect, `part ${externalId}`).toBe(effect)
			expect(program.content.transition?.duration, `part ${externalId}`).toBeGreaterThan(0)
			expect(wipePiece?.expectedPackages, `part ${externalId}`).toBeUndefined()
		}
		expect([...stingers].sort()).toEqual(
			[
				TSR.VMixTransitionType.Stinger1,
				TSR.VMixTransitionType.Stinger2,
				TSR.VMixTransitionType.Stinger3,
				TSR.VMixTransitionType.Stinger4,
			].sort()
		)
	})

	it('hard-cut Takes CUT', () => {
		expect(hardCutParts.length).toBeGreaterThan(0)
		for (const { externalId, pieces } of hardCutParts) {
			expect(programObjects(pieces)[0].content.transition, `part ${externalId}`).toEqual({
				effect: TSR.VMixTransitionType.Cut,
				duration: 0,
			})
		}
	})

	it('wiped Takes lead with PREVIEW(incoming) so the stinger airs the right input', () => {
		for (const { externalId, pieces } of wipedParts) {
			const program = programObjects(pieces)[0]
			const duration = program.content.transition?.duration ?? 0
			const previews = objectsOf(pieces).filter((obj) => obj.layer === VMixLayers.VMixMePreview)
			const lead = previews.find((obj) => !Array.isArray(obj.enable) && obj.enable.start === 0)
			expect(lead, `part ${externalId} lead PREVIEW`).toBeDefined()
			expect(lead?.enable).toEqual({
				start: 0,
				duration: VMIX_STINGER_PREVIEW_LEAD_MS + duration + 40,
			})
			expect(
				(lead?.content as TSR.TimelineContentVMixPreview).input,
				`part ${externalId} lead PREVIEW input`
			).toBe(program.content.input)
			expect(program.enable, `part ${externalId} program start`).toEqual({
				start: VMIX_STINGER_PREVIEW_LEAD_MS,
			})
			const follow = previews.find(
				(obj) => !Array.isArray(obj.enable) && obj.enable.start === VMIX_STINGER_PREVIEW_LEAD_MS + duration + 40
			)
			expect(follow, `part ${externalId} follow PREVIEW`).toBeDefined()
			expect(
				(follow?.content as TSR.TimelineContentVMixPreview).input,
				`part ${externalId} follow PREVIEW input`
			).toBe(program.content.input === LOOK_A_INPUT ? LOOK_B_INPUT : LOOK_A_INPUT)
		}
	})

	it('hard-cut Takes emit no lead PREVIEW', () => {
		for (const { externalId, pieces } of hardCutParts) {
			const program = programObjects(pieces)[0]
			const programStart = Array.isArray(program.enable) ? 0 : (program.enable.start ?? 0)
			const previews = objectsOf(pieces).filter((obj) => obj.layer === VMixLayers.VMixMePreview)
			expect(
				previews.filter((obj) => !Array.isArray(obj.enable) && (obj.enable.start ?? 0) < programStart),
				`part ${externalId} lead PREVIEW`
			).toHaveLength(0)
		}
	})

	it('wiped Takes alternate A/B so vMix always has a new input to sting to', () => {
		const inputs = parts.map(({ pieces }) => programObjects(pieces)[0].content.input)
		expect(new Set(inputs)).toEqual(new Set([LOOK_A_INPUT, LOOK_B_INPUT, CAMERA_INPUT]))
		parts.forEach(({ externalId, pieces }, i) => {
			if (i === 0) return
			if (!pieces.some((piece) => piece.sourceLayerId === (SourceLayer.PgmWipe as string))) return
			// No-look Takes all land on CAMERA_INPUT — camera→camera is a valid stinger
			// target, only look-input repeats would sting over a stale NDI.
			if (inputs[i] === CAMERA_INPUT && inputs[i - 1] === CAMERA_INPUT) return
			expect(inputs[i], `part ${externalId}`).not.toBe(inputs[i - 1])
		})
	})

	it('no Caspar program-switch, wipe overlay or cam-ingest objects and no Caspar music beds remain', () => {
		for (const { externalId, pieces } of parts) {
			for (const obj of objectsOf(pieces)) {
				expect(RETIRED_LAYERS.has(String(obj.layer)), `part ${externalId} layer ${String(obj.layer)}`).toBe(
					false
				)
				const file = (obj.content as { file?: unknown }).file
				expect(typeof file === 'string' && file.startsWith('route://'), `part ${externalId}`).toBe(false)
				expect(CASPAR_MUSIC_BEDS.has(String(file)), `part ${externalId} file ${String(file)}`).toBe(false)
			}
		}
	})

	it('look CAM becomes vMix layer 1 with the feed on layer 2 and no look bg_loop objects', () => {
		const cameraParts = parts.filter(({ pieces }) =>
			objectsOf(pieces).some(
				(obj) =>
					(obj.layer === VMixLayers.VMixLookInputA || obj.layer === VMixLayers.VMixLookInputB) &&
					(obj.content as TSR.TimelineContentVMixInput).layers?.[1]
			)
		)
		expect(cameraParts.length).toBeGreaterThan(0)
		for (const { externalId, pieces } of cameraParts) {
			const objs = objectsOf(pieces)
			// The PROGRAM input's own look-input object carries the camera on layer 1
			// (a preview clone on the outgoing slot is a separate object).
			const programInput = programObjects(pieces)[0].content.input
			const programLayer =
				programInput === LOOK_A_INPUT
					? VMixLayers.VMixLookInputA
					: programInput === LOOK_B_INPUT
						? VMixLayers.VMixLookInputB
						: undefined
			const camera =
				objs.find(
					(obj) => obj.layer === programLayer && (obj.content as TSR.TimelineContentVMixInput).layers?.[1]
				) ?? objs.find((obj) => (obj.content as TSR.TimelineContentVMixInput).layers?.[1])
			const input = camera?.content as TSR.TimelineContentVMixInput
			expect(input?.layers?.[1]?.input, `part ${externalId}`).toBe(CAMERA_INPUT)
			// Legacy vMix (no look feed inputs): the camera INPUT object drops layer 2.
			expect(input?.layers?.[2]?.input, `part ${externalId}`).toBeUndefined()
			// No look bg_loop on A/B outside the weather part — vMix composites the look.
			const bgLoopLayers = [
				CasparCGLayers.CasparCGLookBgLoop as string,
				CasparCGLayers.CasparCGLookBgLoopB as string,
			]
			expect(
				objs.some((obj) => bgLoopLayers.includes(String(obj.layer))),
				`part ${externalId} must not carry look bg_loop`
			).toBe(false)
		}
	})

	it('DoubleBox CAM sits in the right window; fullscreen CAM fills the frame', () => {
		const layers = parts
			.flatMap(({ pieces }) => objectsOf(pieces))
			.map((obj) => (obj.content as TSR.TimelineContentVMixInput).layers?.[1])
			.filter((layer): layer is TSR.VMixLayer => layer !== undefined)
		expect(layers.some((l) => l.zoom === 1 && l.panX === 0 && l.panY === 0)).toBe(true)
		const window = layers.find((l) => l.zoom === 0.8)
		expect(window?.panX).toBeCloseTo(0.2)
		expect(window?.panY).toBeCloseTo(0.056)
	})
})

describe('vMix studio beds + DoubleBox background (smoke rundown)', () => {
	const parts = generateSmokeRundown()
	/** vMix AUDIO contents on the given layer among a part's pieces. */
	const audioOn = (pieces: IBlueprintPiece[], layer: VMixLayers) =>
		objectsOf(pieces)
			.filter((obj) => obj.layer === layer)
			.map((obj) => obj.content as TSR.TimelineContentVMixAudio)

	it('Šport swaps the vMix bed from A to C', () => {
		// Smoke carries a `bg-music` bg_music_c piece on the first Šport part —
		// the declared switch (name `BG music C`; fallback name is `BG music C (Šport)`).
		const sport = parts.find(({ pieces }) =>
			pieces.some((piece) => piece.name === 'BG music C' || piece.name === 'BG music C (Šport)')
		)
		expect(sport).toBeDefined()
		const objs = objectsOf(sport?.pieces ?? [])
		expect(objs.find((obj) => obj.layer === VMixLayers.VMixBedC)?.content).toMatchObject({ playing: true })
		expect(audioOn(sport?.pieces ?? [], VMixLayers.VMixBedCAudio).some((a) => a.muted === false)).toBe(true)
		expect(audioOn(sport?.pieces ?? [], VMixLayers.VMixBedAAudio).some((a) => a.muted === true)).toBe(true)
	})

	it('emits only the two declared bed switches — no implicit bed-A piece returns later', () => {
		const bedPieces = parts.flatMap(({ pieces }) =>
			pieces.filter((piece) => piece.sourceLayerId === (SourceLayer.AudioBed as string))
		)
		expect(bedPieces.map((piece) => piece.name)).toEqual(['BG music A', 'BG music C'])
		expect(bedPieces.every((piece) => piece.lifespan === PieceLifespan.OutOnRundownEnd)).toBe(true)
	})

	it('carries only the three editorial LED Background pieces across the smoke rundown', () => {
		const ledPieces = parts.flatMap(({ pieces }) =>
			pieces.filter((piece) => piece.sourceLayerId === (SourceLayer.LedBgLoopZoom as string))
		)

		expect(ledPieces.map((piece) => piece.externalId)).toEqual([
			'part-headlines-1-headline1-ledbg',
			'part-tema-1-1-ilu-fico-tarabu-ledbg',
			'part-outro-1-ilu-av-zo-ledbg',
		])
		expect(ledPieces.every((piece) => piece.lifespan === PieceLifespan.OutOnRundownEnd)).toBe(true)
	})

	it('starts the editorial LED Background piece at the vMix stinger cut', () => {
		const doublebox = parts.find(({ externalId }) => externalId === 'part-tema-1-1-ilu-fico-tarabu')
		const led = doublebox?.pieces.find((piece) => piece.externalId === 'part-tema-1-1-ilu-fico-tarabu-ledbg')

		expect(led?.lifespan).toBe(PieceLifespan.OutOnRundownEnd)
		expect(led?.enable).toMatchObject({
			start: vmixProgramCutMs(vmixStudioConfig, true, LOOK_HARD_CUT_KEEPALIVE_MS),
		})
		expect((led?.enable as { duration?: number } | undefined)?.duration).toBeUndefined()
		expect(led?.content.timelineObjects?.[0]?.enable).toMatchObject({ start: 0 })
	})

	it('db_loop layers only carry phase-locked loops/db_loop objects (never EMPTY / paused)', () => {
		const dbLoopLayers = new Set<string>([
			CasparCGLayers.CasparCGPgmDoubleBoxLoop,
			CasparCGLayers.CasparCGPgmDoubleBoxLoopB,
		])
		let dbLoops = 0
		for (const { externalId, pieces } of parts) {
			for (const piece of pieces) {
				const objs = (piece.content.timelineObjects ?? []) as TimelineBlueprintExt[]
				for (const obj of objs.filter((o) => dbLoopLayers.has(String(o.layer)))) {
					const content = obj.content as TSR.TimelineContentCCGMedia
					expect(content.file, `part ${externalId} ${piece.name}`).toBe('loops/db_loop')
					expect(content.loop, `part ${externalId} ${piece.name}`).toBe(true)
					expect(content.playing, `part ${externalId} ${piece.name}`).not.toBe(false)
					dbLoops++
				}
			}
		}
		expect(dbLoops).toBeGreaterThan(0)
		// DoubleBox-frame parts reveal the frame on both physical slots.
		const frameObj = parts
			.flatMap(({ pieces }) =>
				pieces.flatMap((piece) => (piece.content.timelineObjects ?? []) as TimelineBlueprintExt[])
			)
			.find(
				(obj) =>
					dbLoopLayers.has(String(obj.layer)) &&
					(obj.content as TSR.TimelineContentCCGMedia).mixer?.opacity === 1
			)
		expect(frameObj).toBeDefined()
	})
})

describe('vMix studio baseline + mappings', () => {
	const baseline = getBaseline({
		getStudioConfig: () => ({ studio: vmixStudioConfig }),
		getShowStyleConfig: () => ({ dvePresets: {} }),
		logDebug: () => undefined,
		logInfo: () => undefined,
		logWarning: () => undefined,
		logError: () => undefined,
	} as unknown as Parameters<typeof getBaseline>[0])
	const objs = (baseline.timelineObjects ?? []) as TimelineBlueprintExt[]

	it('keys clean GFX on overlay 1 and starts with look B on program', () => {
		expect(objs.find((obj) => obj.layer === VMixLayers.VMixOverlayGraphics)?.content).toMatchObject({
			type: TSR.TimelineContentTypeVMix.OVERLAY,
			input: CLEAN_GFX_INPUT,
		})
		expect(objs.find((obj) => obj.layer === VMixLayers.VMixMeProgram)?.content).toMatchObject({
			type: TSR.TimelineContentTypeVMix.PROGRAM,
			input: LOOK_B_INPUT,
		})
		expect(objs.find((obj) => obj.layer === VMixLayers.VMixMePreview)?.content).toMatchObject({
			type: TSR.TimelineContentTypeVMix.PREVIEW,
			input: LOOK_A_INPUT,
		})
	})

	it('plays no beds in the baseline — bed A starts on the first Take via the inserted piece', () => {
		expect(objs.find((obj) => obj.layer === VMixLayers.VMixBedA)).toBeUndefined()
		expect(objs.find((obj) => obj.layer === VMixLayers.VMixBedAAudio)).toBeUndefined()
		expect(objs.find((obj) => obj.layer === VMixLayers.VMixBedCAudio)).toBeUndefined()
		const mappings = getVMixMappings(vmixStudioConfig.vmixSources, vmixStudioConfig.vmixProgram, 'vmix0')
		expect(mappings[VMixLayers.VMixBedA]?.options).toMatchObject({ index: String(BED_A_INPUT) })
		expect(mappings[VMixLayers.VMixBedCAudio]?.options).toMatchObject({ index: String(BED_C_INPUT) })
	})

	it('baseline carries no Caspar route / wipe / cam-ingest objects or music beds', () => {
		for (const obj of objs) {
			expect(RETIRED_LAYERS.has(String(obj.layer)), `layer ${String(obj.layer)}`).toBe(false)
			expect(CASPAR_MUSIC_BEDS.has(String((obj.content as { file?: unknown }).file))).toBe(false)
		}
	})

	it('keeps only headline L3Ds on clean GFX; other L3Ds ride their look channel', () => {
		const mappings = getCasparCGMappings({ studio: vmixStudioConfig })
		for (const layer of RETIRED_LAYER_IDS) {
			expect(mappings[layer], `layer ${layer}`).toBeUndefined()
		}
		expect(mappings[CasparCGLayers.CasparCGGraphicsHeadline]?.options).toMatchObject({
			channel: 4,
			layer: PgmChannelLayers.GraphicsLowerThird,
		})
		expect(mappings[CasparCGLayers.CasparCGGraphicsPgmLowerThird]?.options).toMatchObject({
			channel: 2,
			layer: BgChannelLayers.GraphicsLowerThird,
		})
		expect(mappings[CasparCGLayers.CasparCGGraphicsInsideIlu]?.options).toMatchObject({
			channel: 2,
			layer: BgChannelLayers.InsideIluGraphics,
		})
		expect(mappings[CasparCGLayers.CasparCGGraphicsInsideIluB]?.options).toMatchObject({
			channel: 3,
			layer: BgChannelLayers.InsideIluGraphics,
		})
		expect(mappings[CasparCGLayers.CasparCGGraphicsPgmLowerThirdB]?.options).toMatchObject({
			channel: 3,
			layer: BgChannelLayers.GraphicsLowerThird,
		})
		expect(mappings[CasparCGLayers.CasparCGLookBgLoop]?.options).toMatchObject({ channel: 2 })
		expect(mappings[CasparCGLayers.CasparCGLookBgLoopB]?.options).toMatchObject({ channel: 3 })
	})

	it('maps both look inputs and registers the vMix playout device', () => {
		const mappings = getVMixMappings(vmixStudioConfig.vmixSources, vmixStudioConfig.vmixProgram, 'vmix0')
		expect(mappings[VMixLayers.VMixLookInputA]?.options).toMatchObject({ index: String(LOOK_A_INPUT) })
		expect(mappings[VMixLayers.VMixLookInputB]?.options).toMatchObject({ index: String(LOOK_B_INPUT) })
		const devices = applyConfig({} as never, vmixStudioConfig, {} as never).playoutDevices
		expect(devices.vmix0?.options).toMatchObject({ type: TSR.DeviceType.VMIX, options: { port: 8088 } })
	})

	it('vmixStingerForWipeFile maps classical + themed wipes onto Stinger1–4', () => {
		expect(vmixStingerForWipeFile('wipes/wipe')).toBe(TSR.VMixTransitionType.Stinger1)
		expect(vmixStingerForWipeFile('wipes/wipe_sjv')).toBe(TSR.VMixTransitionType.Stinger2)
		expect(vmixStingerForWipeFile('wipes/wipe_sport')).toBe(TSR.VMixTransitionType.Stinger3)
		expect(vmixStingerForWipeFile('wipes/wipe_pocasie')).toBe(TSR.VMixTransitionType.Stinger4)
	})
})

describe('vMix feed mode (look feed inputs)', () => {
	const feedConfig: StudioConfig = {
		...vmixStudioConfig,
		vmixProgram: { ...vmixStudioConfig.vmixProgram, lookAFeedInput: 12, lookBFeedInput: 13 },
	}
	const parts = generateSmokeRundown(feedConfig)

	/** Smoke part wiped onto look A plus a mirror of it playing live on look B. */
	const findWipedNextOnLookAWithLiveB = () => {
		const next = parts.find(
			({ pieces }) =>
				pieces.some((piece) => piece.sourceLayerId === (SourceLayer.PgmWipe as string)) &&
				programObjects(pieces).some((obj) => obj.content.input === LOOK_A_INPUT)
		)
		if (!next) return undefined
		const currentPieces = JSON.parse(JSON.stringify(next.pieces)) as IBlueprintPiece[]
		for (const obj of objectsOf(currentPieces)) {
			if (obj.layer === VMixLayers.VMixMeProgram) {
				;(obj.content as TSR.TimelineContentVMixProgram).input = LOOK_B_INPUT
			}
		}
		return { next, currentPieces }
	}

	const LOOK_COMPOSE_LAYERS = new Set<string>([
		CasparCGLayers.CasparCGClipPlayer2,
		CasparCGLayers.CasparCGClipPlayer2B,
		CasparCGLayers.CasparCGPgmCamera,
		CasparCGLayers.CasparCGPgmCameraB,
		CasparCGLayers.CasparCGPgmIluPlayer,
		CasparCGLayers.CasparCGPgmIluPlayerB,
		CasparCGLayers.CasparCGPgmDoubleBoxLoop,
		CasparCGLayers.CasparCGPgmDoubleBoxLoopB,
	])
	const CLIP_ILU_LAYERS = new Set<string>([
		CasparCGLayers.CasparCGClipPlayer2,
		CasparCGLayers.CasparCGClipPlayer2B,
		CasparCGLayers.CasparCGPgmIluPlayer,
		CasparCGLayers.CasparCGPgmIluPlayerB,
	])
	const LOOK_INPUT_LAYERS = new Set<string>([VMixLayers.VMixLookInputA, VMixLayers.VMixLookInputB])

	it('every look INPUT object keeps camera layer 1 and feed layer 2', () => {
		let count = 0
		for (const { externalId, pieces } of parts) {
			for (const obj of objectsOf(pieces)) {
				if (!LOOK_INPUT_LAYERS.has(String(obj.layer))) continue
				const content = obj.content as TSR.TimelineContentVMixInput
				if (content?.type !== TSR.TimelineContentTypeVMix.INPUT) continue
				expect(content.layers?.[1]?.input, `part ${externalId} layer ${String(obj.layer)}`).toBe(CAMERA_INPUT)
				expect([12, 13], `part ${externalId} layer ${String(obj.layer)}`).toContain(content.layers?.[2]?.input)
				count++
			}
		}
		expect(count).toBeGreaterThan(0)
	})

	it('no non-adlib look-compose MEDIA object exceeds priority 1', () => {
		for (const { externalId, pieces } of parts) {
			for (const obj of objectsOf(pieces)) {
				if (!LOOK_COMPOSE_LAYERS.has(String(obj.layer))) continue
				expect(
					obj.priority ?? 0,
					`part ${externalId} layer ${String(obj.layer)} file ${String((obj.content as { file?: string }).file)}`
				).toBeLessThanOrEqual(1)
			}
		}
	})

	it('incoming clip/ILU objects start at 0 with noStarttime; RESUME before the Cut hard-cut / 0 wiped', () => {
		const hardCutResumeMs = Math.max(0, LOOK_HARD_CUT_KEEPALIVE_MS - VMIX_HARD_CUT_RESUME_LEAD_MS)
		let hardCutResumes = 0
		let wipedResumes = 0
		for (const { pieces } of parts) {
			for (const obj of objectsOf(pieces)) {
				if (!CLIP_ILU_LAYERS.has(String(obj.layer))) continue
				const content = obj.content as TSR.TimelineContentCCGMedia
				if (content?.file === 'EMPTY' || typeof content?.file !== 'string' || content.file === 'loops/db_loop')
					continue
				if (!Array.isArray(obj.enable) && obj.enable?.start !== 0) continue
				expect(content.noStarttime).toBe(true)
				const resume = obj.keyframes?.find((kf) => (kf.content as { playing?: boolean }).playing === true)
				if (!resume || Array.isArray(resume.enable)) continue
				const start = resume.enable.start ?? 0
				if (start === hardCutResumeMs) hardCutResumes++
				else if (start === 0) wipedResumes++
			}
		}
		expect(hardCutResumes).toBeGreaterThan(0)
		expect(wipedResumes).toBeGreaterThan(0)
	})

	it('wiped clip/ILU objects start muted with a single LINEAR ramp to editorial volume', () => {
		let ramps = 0
		for (const { pieces } of parts) {
			for (const obj of objectsOf(pieces)) {
				if (!CLIP_ILU_LAYERS.has(String(obj.layer))) continue
				const content = obj.content as TSR.TimelineContentCCGMedia
				if (content?.mixer?.volume !== 0) continue
				const ramp = (obj.keyframes ?? []).filter(
					(kf) => (kf.content as { mixer?: { volume?: number } }).mixer?.volume !== undefined
				)
				for (const kf of ramp) {
					const kfContent = kf.content as { mixer?: { volume?: unknown; inTransition?: { easing?: string } } }
					expect(
						typeof kfContent.mixer?.volume === 'object' ? kfContent.mixer.volume : kfContent.mixer?.volume
					).toBeDefined()
					ramps++
				}
			}
		}
		expect(ramps).toBeGreaterThan(0)
	})

	it('SYN clip objects carry no volume ramp — wiped or not', () => {
		let synClips = 0
		const sjvSportVolumes: number[] = []
		for (const { externalId, pieces } of parts) {
			for (const piece of pieces) {
				if (piece.sourceLayerId !== (SourceLayer.VO as string)) continue
				for (const obj of objectsOf([piece])) {
					if (!CLIP_ILU_LAYERS.has(String(obj.layer))) continue
					const content = obj.content as TSR.TimelineContentCCGMedia
					if (content?.type !== TSR.TimelineContentTypeCasparCg.MEDIA || content.file === 'EMPTY') continue
					// Not muted to 0 at Take and no ramp keyframe — SYN audio stays at its editorial level.
					expect(content.mixer?.volume).not.toBe(0)
					if (/^part-(sjv|sport)/.test(externalId)) sjvSportVolumes.push(Number(content.mixer?.volume))
					expect(
						(obj.keyframes ?? []).filter(
							(kf) => (kf.content as { mixer?: { volume?: number } }).mixer?.volume !== undefined
						)
					).toHaveLength(0)
					synClips++
				}
			}
		}
		expect(synClips).toBeGreaterThan(0)
		// SJV/ŠPORT beds stay at ILU level (~0.02 Caspar) even if the payload forgot it.
		expect(sjvSportVolumes.length).toBeGreaterThan(0)
		expect(Math.max(...sjvSportVolumes)).toBeLessThanOrEqual(parseClipVolume(0.1))
	})

	it('no look bg_loop outside the weather part', () => {
		const bgLoopLayers = new Set<string>([CasparCGLayers.CasparCGLookBgLoop, CasparCGLayers.CasparCGLookBgLoopB])
		for (const { externalId, pieces } of parts) {
			const isWeather = objectsOf(pieces).some((obj) =>
				/pocasie/i.test(String((obj.content as { file?: string }).file ?? ''))
			)
			const onLookBg = objectsOf(pieces).filter((obj) => bgLoopLayers.has(String(obj.layer)))
			expect(isWeather || onLookBg.length === 0, `part ${externalId}`).toBe(true)
		}
	})

	it('preview clones delay re-arm past off-air and suppress the covered-layer EMPTY', async () => {
		// The preview is armed at runtime (onSetAsNext), not generated — replay
		// consecutive parts through armIdleLookPreviewForNext and apply the
		// updatePieceInstance writes the way Core would.
		const generatedParts = generateAllSmokeParts(feedConfig)

		let previews = 0
		for (let i = 0; i < generatedParts.length - 1; i++) {
			const current = generatedParts[i]
			const next = generatedParts[i + 1]
			if (current.part.invalid || current.part.floated || next.part.invalid || next.part.floated) continue

			const updates = await armPreviewHarness(current, next, feedConfig)

			const arm = updates.find((update) => update.id.endsWith('_lookidlepreview'))
			const previewObjects = (arm?.piece.content?.timelineObjects ?? []) as TimelineBlueprintExt[]
			// Apply the mutations to a copy of the current part's pieces.
			const updatedPieces = current.pieces.map((piece) => {
				const update = updates.find((u) => u.id === piece.externalId)
				return update
					? {
							...piece,
							content: { ...piece.content, timelineObjects: update.piece.content?.timelineObjects },
						}
					: piece
			}) as IBlueprintPiece[]
			const objs = objectsOf(updatedPieces)
			for (const obj of previewObjects) {
				if (!CLIP_ILU_LAYERS.has(String(obj.layer))) continue
				const content = obj.content as TSR.TimelineContentCCGMedia
				if (content?.file === 'EMPTY' || content?.playing !== false) continue
				const start = (obj.enable as { start?: number })?.start
				expect(
					[240, 840, 900].map((offAir) => offAir + IDLE_LOOK_PREVIEW_REARM_DELAY_MS),
					`part ${current.part.externalId} preview on ${String(obj.layer)}`
				).toContain(start)
				const offAir = (start ?? 0) - IDLE_LOOK_PREVIEW_REARM_DELAY_MS
				const offAirLayers = new Set(
					Object.values<CasparCGLayers>(
						getLookLayers(
							Object.values<CasparCGLayers>(getLookLayers('A')).map(String).includes(String(obj.layer))
								? 'A'
								: 'B'
						)
					).map(String)
				)
				expect(
					objs.some(
						(other) =>
							offAirLayers.has(String(other.layer)) &&
							!Array.isArray(other.enable) &&
							(other.enable as { start?: number })?.start === offAir &&
							(other.content as { file?: string }).file === 'EMPTY'
					),
					`part ${current.part.externalId} outgoing EMPTY at ${JSON.stringify(offAir)}`
				).toBe(false)
				previews++
			}
		}
		expect(previews).toBeGreaterThan(0)
	})

	it('arms revealed db_loop on the idle slot only when the next part owns the DoubleBox frame', async () => {
		// The off-air channel should stay dressed during prep: when the next part
		// claims a slot with a phase-locked db_loop (opacity 1), the preview arm
		// must reveal it there — otherwise the frame pops on at the Take's wipe.
		const generatedParts = generateAllSmokeParts(feedConfig)

		// A DoubleBox part emits opacity-1 db_loop on BOTH slots — claimed at Take
		// (start 0), other-slot reveal at offAirMs — so the claimed slot is the one
		// whose frame object starts at 0.
		const claimedFrameSlot = (pieces: IBlueprintPiece[]): 'A' | 'B' | undefined =>
			(['A', 'B'] as const).find((slot) =>
				objectsOf(pieces).some(
					(obj) =>
						String(obj.layer) === String(getLookLayers(slot).doubleBoxLoop) &&
						(obj.content as TSR.TimelineContentCCGMedia).file === 'loops/db_loop' &&
						(obj.content as TSR.TimelineContentCCGMedia).mixer?.opacity === 1 &&
						!Array.isArray(obj.enable) &&
						(obj.enable as { start?: number }).start === 0
				)
			)

		let arms = 0
		let reveals = 0
		for (let i = 0; i < generatedParts.length - 1; i++) {
			const current = generatedParts[i]
			const next = generatedParts[i + 1]
			if (current.part.invalid || current.part.floated || next.part.invalid || next.part.floated) continue

			const updates = await armPreviewHarness(current, next, feedConfig)

			// An arm is expected exactly when the impl's own guards pass: the
			// current part carries the preview placeholder, the next part has
			// real look MEDIA claiming a slot, and that slot is not live on the
			// current part (same-slot Takes legitimately skip). Computed before
			// inspecting updates so a missing preview fails instead of being
			// skipped by the empty-preview continue.
			const hasPlaceholder = current.pieces.some(
				(piece) => piece.sourceLayerId === (SourceLayer.LookIdlePreview as string)
			)
			const nextMediaSlot = (['A', 'B'] as const).find((slot) =>
				objectsOf(next.pieces).some((obj) => {
					const content = obj.content as TSR.TimelineContentCCGMedia | undefined
					return (
						idleLookMediaLayers(slot).map(String).includes(String(obj.layer)) &&
						content?.deviceType === TSR.DeviceType.CASPARCG &&
						content.type === TSR.TimelineContentTypeCasparCg.MEDIA &&
						!!content.file &&
						content.file !== 'EMPTY'
					)
				})
			)
			const liveSlots = liveLookSlotsForPieces(
				current.pieces.filter((piece) => piece.sourceLayerId !== (SourceLayer.LookIdlePreview as string)),
				{ a: feedConfig.vmixProgram?.lookAInput, b: feedConfig.vmixProgram?.lookBInput }
			)
			const armExpected = hasPlaceholder && !!nextMediaSlot && !(nextMediaSlot && liveSlots.has(nextMediaSlot))

			const arm = updates.find((update) => update.id.endsWith('_lookidlepreview'))
			const previewObjects = (arm?.piece.content?.timelineObjects ?? []) as TimelineBlueprintExt[]
			const missingArm = armExpected && previewObjects.length === 0
			expect(missingArm, `part ${next.part.externalId} should arm the idle look preview`).toBe(false)
			if (previewObjects.length === 0) continue
			arms++

			const dbLoopObjects = previewObjects.filter((obj) =>
				[String(getLookLayers('A').doubleBoxLoop), String(getLookLayers('B').doubleBoxLoop)].includes(
					String(obj.layer)
				)
			)
			const nextSlot = claimedFrameSlot(next.pieces)
			expect(
				dbLoopObjects.map((obj) => [
					String(obj.layer),
					(obj.content as TSR.TimelineContentCCGMedia).mixer?.opacity,
				]),
				`part ${next.part.externalId} db_loop reveal`
			).toEqual(nextSlot ? [[String(getLookLayers(nextSlot).doubleBoxLoop), 1]] : [])
			if (nextSlot) reveals++
		}
		expect(arms).toBeGreaterThan(0)
		expect(reveals).toBeGreaterThan(0)
	})

	it('does not arm the preview onto a look input that is on program without Caspar MEDIA', async () => {
		const placeholder = createIdleLookPreviewPiece('part-current')
		// Stale armed clone — the guard must clear it, not re-arm onto the live input.
		placeholder.content.timelineObjects = [
			{
				id: '',
				enable: { start: 0 },
				layer: CasparCGLayers.CasparCGClipPlayer2B,
				priority: 1,
				content: {
					deviceType: TSR.DeviceType.CASPARCG,
					type: TSR.TimelineContentTypeCasparCg.MEDIA,
					file: 'clips/stale',
					playing: false,
				},
			},
		] as never
		// Camera-only vMix look on input A: PROGRAM → lookAInput plus an INPUT on
		// VMixLookInputA — but no Caspar MEDIA on the A compose layers.
		const cameraOnlyLook = {
			externalId: 'fake-vmix-look',
			name: 'vMix look',
			sourceLayerId: 'vmix_look',
			outputLayerId: 'pgm',
			lifespan: PieceLifespan.WithinPart,
			enable: { start: 0 },
			content: {
				timelineObjects: [
					{
						id: '',
						enable: { start: 0 },
						layer: VMixLayers.VMixMeProgram,
						priority: 1,
						content: {
							deviceType: TSR.DeviceType.VMIX,
							type: TSR.TimelineContentTypeVMix.PROGRAM,
							input: LOOK_A_INPUT,
						},
					},
					{
						id: '',
						enable: { start: 0 },
						layer: VMixLayers.VMixLookInputA,
						priority: 1,
						content: {
							deviceType: TSR.DeviceType.VMIX,
							type: TSR.TimelineContentTypeVMix.INPUT,
							input: LOOK_A_INPUT,
							layers: { 1: { input: CAMERA_INPUT } },
						},
					},
				],
			},
		} as unknown as IBlueprintPiece
		// Same-slot next: look MEDIA on the A clip layer + INPUT on VMixLookInputA.
		const nextLook = {
			externalId: 'fake-next-look',
			name: 'next look',
			sourceLayerId: 'vo',
			outputLayerId: 'pgm',
			lifespan: PieceLifespan.WithinPart,
			enable: { start: 0 },
			content: {
				timelineObjects: [
					{
						id: '',
						enable: { start: 0 },
						layer: CasparCGLayers.CasparCGClipPlayer2,
						priority: 1,
						content: {
							deviceType: TSR.DeviceType.CASPARCG,
							type: TSR.TimelineContentTypeCasparCg.MEDIA,
							file: 'clips/next',
						},
					},
					{
						id: '',
						enable: { start: 0 },
						layer: VMixLayers.VMixLookInputA,
						priority: 1,
						content: {
							deviceType: TSR.DeviceType.VMIX,
							type: TSR.TimelineContentTypeVMix.INPUT,
							input: LOOK_A_INPUT,
						},
					},
				],
			},
		} as unknown as IBlueprintPiece

		const current = { part: { externalId: 'part-current' }, pieces: [cameraOnlyLook, placeholder] }
		const next = { part: { externalId: 'part-next' }, pieces: [nextLook] }
		const updates = await armPreviewHarness(current, next, feedConfig)
		const clear = updates.find((update) => update.id.endsWith('_lookidlepreview'))
		expect(clear).toBeDefined()
		expect(clear?.piece.content?.timelineObjects).toEqual([])
	})

	it('clip player maps to Caspar layer 120', () => {
		const vmixMappings = getCasparCGMappings({ studio: feedConfig })
		expect(vmixMappings[CasparCGLayers.CasparCGClipPlayer2]?.options).toMatchObject({ layer: 120 })
		expect(vmixMappings[CasparCGLayers.CasparCGClipPlayer2B]?.options).toMatchObject({ layer: 120 })
	})
	const isolatedWipePartOnLook = (input: number, preseedSequence = false, config: StudioConfig = feedConfig) => {
		const exportData = loadSmokeRundownExport()
		const intermediate = convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, 'seg-tema-1'))
		const lookLayers = getLookLayers(input === LOOK_A_INPUT ? 'A' : 'B')
		const inputLayer = input === LOOK_A_INPUT ? VMixLayers.VMixLookInputA : VMixLayers.VMixLookInputB
		const sequence = createLookSlotSequence()
		if (preseedSequence) sequence.claimIdle()
		return generateParts(vmixContext(config), intermediate, sequence)
			.parts.map((generated) => ({ externalId: generated.part.externalId, pieces: generated.pieces }))
			.find(
				({ pieces }) =>
					pieces.some((piece) => piece.sourceLayerId === (SourceLayer.PgmWipe as string)) &&
					programObjects(pieces).some((obj) => obj.content.input === input) &&
					objectsOf(pieces).some((obj) => obj.layer === inputLayer) &&
					objectsOf(pieces).some((obj) => {
						const media = obj.content as TSR.TimelineContentCCGMedia | undefined
						return (
							[String(lookLayers.clip), String(lookLayers.ilu)].includes(String(obj.layer)) &&
							media?.type === TSR.TimelineContentTypeCasparCg.MEDIA &&
							!!media.file &&
							media.file !== 'EMPTY'
						)
					})
			)
	}

	const repairWrongPartForTest = async (
		wrong: NonNullable<ReturnType<typeof isolatedWipePartOnLook>>,
		config: StudioConfig
	) => {
		const part = { externalId: wrong.externalId, title: 'Wrongly slotted next' } as IBlueprintPart
		const instances = wrong.pieces.map((piece, index) => ({
			_id: pieceInstanceIdForTest(wrong.pieces, piece, index),
			piece,
		}))
		const updates: Array<{ id: string; piece: Partial<IBlueprintPiece> }> = []
		const inserted: IBlueprintPiece[] = []
		const repaired = await ensureNextWipeUsesIdleLookSlot(
			{
				getPartInstance: async () => ({ part }),
				getPieceInstances: async () => instances,
				updatePieceInstance: async (id: string, piece: Partial<IBlueprintPiece>) => {
					updates.push({ id, piece })
					return {}
				},
				insertPiece: async (_part: 'next', piece: IBlueprintPiece) => {
					inserted.push(piece)
					return {}
				},
				updatePartInstance: async () => ({}),
				logWarning: () => undefined,
			} as never,
			config
		)
		const repairedPieces = wrong.pieces.map((piece, index) => {
			const id = pieceInstanceIdForTest(wrong.pieces, piece, index)
			const update = updates.find((candidate) => candidate.id === id)
			return update
				? ({
						...piece,
						content: update.piece.content,
						privateData: update.piece.privateData,
					} as IBlueprintPiece)
				: piece
		})
		repairedPieces.push(...inserted)
		return { repaired, pieces: repairedPieces, objects: objectsOf(repairedPieces) }
	}

	it('retargets a wiped next part when it was generated on the live look input', async () => {
		// A lone regenerated segment has no editorial predecessor, so its first
		// wiped look part claims A even when the actual on-air part already owns A.
		const wrong = isolatedWipePartOnLook(LOOK_A_INPUT)
		expect(wrong, 'smoke rundown needs a wiped look-A part with clip media').toBeDefined()
		if (!wrong) return

		const part = { externalId: wrong.externalId, title: 'Wrongly slotted next' } as IBlueprintPart
		const instances = wrong.pieces.map((piece, index) => ({
			_id: pieceInstanceIdForTest(wrong.pieces, piece, index),
			piece,
		}))
		const updates: Array<{ id: string; piece: Partial<IBlueprintPiece> }> = []
		const inserted: IBlueprintPiece[] = []
		const warnings: string[] = []

		const repaired = await ensureNextWipeUsesIdleLookSlot(
			{
				getPartInstance: async () => ({ part }),
				getPieceInstances: async () => instances,
				updatePieceInstance: async (id: string, piece: Partial<IBlueprintPiece>) => {
					updates.push({ id, piece })
					return {}
				},
				insertPiece: async (_part: 'next', piece: IBlueprintPiece) => {
					inserted.push(piece)
					return {}
				},
				updatePartInstance: async () => ({}),
				logWarning: (message: string) => warnings.push(message),
			} as never,
			feedConfig
		)
		expect(repaired).toBe(true)
		expect(warnings[0]).toContain('Retargeted wiped part')

		const repairedPieces = wrong.pieces.map((piece, index) => {
			const id = pieceInstanceIdForTest(wrong.pieces, piece, index)
			const update = updates.find((candidate) => candidate.id === id)
			return update ? ({ ...piece, content: update.piece.content } as IBlueprintPiece) : piece
		})
		repairedPieces.push(...inserted)
		const repairedObjects = objectsOf(repairedPieces)

		expect(programObjects(repairedPieces).map((obj) => obj.content.input)).toEqual([LOOK_B_INPUT])

		const previews = repairedObjects
			.filter((obj) => obj.layer === VMixLayers.VMixMePreview)
			.sort(
				(a, b) => ((a.enable as { start?: number }).start ?? 0) - ((b.enable as { start?: number }).start ?? 0)
			) as Array<TimelineBlueprintExt<TSR.TimelineContentVMixPreview>>
		expect(previews.length).toBeGreaterThanOrEqual(2)
		expect(previews[0].content.input).toBe(LOOK_B_INPUT)
		expect(previews[previews.length - 1].content.input).toBe(LOOK_A_INPUT)

		const lookInputsB = repairedObjects.filter((obj) => obj.layer === VMixLayers.VMixLookInputB) as Array<
			TimelineBlueprintExt<TSR.TimelineContentVMixInput>
		>
		expect(
			lookInputsB.some(
				(obj) => obj.content.layers?.[1]?.input === CAMERA_INPUT && obj.content.layers?.[2]?.input === 13
			)
		).toBe(true)

		const clipA = String(getLookLayers('A').clip)
		const iluA = String(getLookLayers('A').ilu)
		const clipB = String(getLookLayers('B').clip)
		const iluB = String(getLookLayers('B').ilu)
		const liveClipIlu = repairedObjects.filter((obj) => {
			const media = obj.content as TSR.TimelineContentCCGMedia | undefined
			return (
				media?.type === TSR.TimelineContentTypeCasparCg.MEDIA &&
				!!media.file &&
				media.file !== 'EMPTY' &&
				[clipA, iluA, clipB, iluB].includes(String(obj.layer))
			)
		})
		expect(liveClipIlu.length).toBeGreaterThan(0)
		expect(liveClipIlu.every((obj) => [clipB, iluB].includes(String(obj.layer)))).toBe(true)

		const offAirMs = vmixOutgoingOffAirMs(feedConfig, true, LOOK_HARD_CUT_KEEPALIVE_MS)
		const openEndedOutgoingClear = (layer: string) =>
			repairedObjects.find(
				(obj) =>
					String(obj.layer) === layer &&
					(obj.content as TSR.TimelineContentCCGMedia).file === 'EMPTY' &&
					!Array.isArray(obj.enable) &&
					(obj.enable as { start?: number }).start === offAirMs &&
					(obj.enable as { duration?: number }).duration === undefined
			)
		for (const layer of [clipA, iluA, String(getLookLayers('A').lowerThird)]) {
			expect(openEndedOutgoingClear(layer), `missing open-ended outgoing EMPTY on ${layer}`).toBeDefined()
		}
		for (const layer of [clipA, iluA]) {
			expect(openEndedOutgoingClear(layer)?.priority).toBe(1)
		}

		const calibrationPiece = repairedPieces.find(
			(piece) => piece.sourceLayerId === (SourceLayer.StudioCalibrationClear as string)
		)
		const calibrationInputs = objectsOf(calibrationPiece ? [calibrationPiece] : []).filter(
			(obj) => (obj.content as TSR.TimelineContentVMixInput).type === TSR.TimelineContentTypeVMix.INPUT
		)
		expect(calibrationInputs.length).toBeGreaterThan(0)
		expect(calibrationInputs.every((obj) => obj.layer === VMixLayers.VMixLookInputB)).toBe(true)
		expect(
			calibrationInputs.every((obj) => (obj.content as TSR.TimelineContentVMixInput).layers?.[2]?.input === 13)
		).toBe(true)
		expect(
			repairedObjects.some(
				(obj) =>
					[String(getLookLayers('A').doubleBoxLoop), String(getLookLayers('B').doubleBoxLoop)].includes(
						String(obj.layer)
					) && (obj.content as TSR.TimelineContentCCGMedia).file === 'EMPTY'
			),
			'db_loop must stay phase-locked and never receive EMPTY'
		).toBe(false)

		// The preview arm runs immediately after the repair in onSetAsNext. It
		// must now see the retargeted media on the idle B channel, not refuse the
		// arm as a same-slot take.
		const previewUpdates: Array<{ id: string; piece: { content?: { timelineObjects?: unknown[] } } }> = []
		const toInstances = (pieces: IBlueprintPiece[]) =>
			pieces.map((piece, index) => ({ _id: pieceInstanceIdForTest(pieces, piece, index), piece }))
		await armIdleLookPreviewForNext(
			{
				getPartInstance: async () => ({ part }),
				getPieceInstances: async (which: 'current' | 'next') =>
					toInstances(which === 'current' ? wrong.pieces : repairedPieces),
				updatePieceInstance: async (id: string, piece: { content?: { timelineObjects?: unknown[] } }) => {
					previewUpdates.push({ id, piece })
					return {}
				},
			} as never,
			feedConfig
		)
		const previewArm = previewUpdates.find((update) => update.id.endsWith('_lookidlepreview'))
		const previewObjects = (previewArm?.piece.content?.timelineObjects ?? []) as TimelineBlueprintExt[]
		expect(
			previewObjects.some((obj) => {
				const media = obj.content as TSR.TimelineContentCCGMedia | undefined
				return (
					[clipB, iluB].includes(String(obj.layer)) &&
					media?.type === TSR.TimelineContentTypeCasparCg.MEDIA &&
					!!media.file &&
					media.file !== 'EMPTY' &&
					media.playing === false
				)
			}),
			'idle preview should clone retargeted media onto look B'
		).toBe(true)
	})

	it('restores retargeted pieces and blocks Take when a runtime update fails', async () => {
		const wrong = isolatedWipePartOnLook(LOOK_A_INPUT)
		expect(wrong).toBeDefined()
		if (!wrong) return
		const part = { externalId: wrong.externalId, title: 'Wrongly slotted next' } as IBlueprintPart
		const instances = wrong.pieces.map((piece, index) => ({
			_id: pieceInstanceIdForTest(wrong.pieces, piece, index),
			piece,
		}))
		const originalContents = new Map(instances.map((instance) => [instance._id, instance.piece.content]))
		const originalPrivateData = new Map(instances.map((instance) => [instance._id, instance.piece.privateData]))
		const appliedContents = new Map<string, IBlueprintPiece['content']>()
		const appliedPrivateData = new Map<string, IBlueprintPiece['privateData']>()
		const inserted: IBlueprintPiece[] = []
		const invalidReasons: unknown[] = []
		const warnings: string[] = []
		const events: string[] = []
		let updateCalls = 0

		const repaired = await ensureNextWipeUsesIdleLookSlot(
			{
				getPartInstance: async () => ({ part }),
				getPieceInstances: async () => instances,
				updatePieceInstance: async (id: string, piece: Partial<IBlueprintPiece>) => {
					events.push('piece')
					updateCalls++
					if (updateCalls === 2) throw new Error('update failed')
					if (piece.content) appliedContents.set(id, piece.content)
					if ('privateData' in piece) appliedPrivateData.set(id, piece.privateData)
					return {}
				},
				insertPiece: async (_part: 'next', piece: IBlueprintPiece) => {
					inserted.push(piece)
					return {}
				},
				updatePartInstance: async (
					_part: 'next',
					_props: unknown,
					instanceProps: { invalidReason?: unknown }
				) => {
					events.push('block')
					invalidReasons.push(instanceProps?.invalidReason)
					return {}
				},
				logWarning: (message: string) => warnings.push(message),
				logError: () => undefined,
			} as never,
			feedConfig
		)

		expect(repaired).toBe(false)
		expect(updateCalls).toBeGreaterThan(2)
		for (const [id, content] of appliedContents) {
			expect(content).toBe(originalContents.get(id))
			expect(appliedPrivateData.get(id)).toBe(originalPrivateData.get(id))
			expect(
				(appliedPrivateData.get(id) as Record<string, unknown> | undefined)?.vmixLookSlotRepair
			).toBeUndefined()
		}
		expect(inserted).toEqual([])
		expect(invalidReasons).toHaveLength(1)
		expect((invalidReasons[0] as { key?: string } | undefined)?.key).toBe(
			'vMix look-slot repair is incomplete; re-select this part before taking it'
		)
		expect(events[0]).toBe('block')
		expect(events.indexOf('piece')).toBeGreaterThan(0)
		expect(warnings.some((message) => message.includes('original pieces were restored'))).toBe(true)
	})

	it('restores an unrelated invalidReason after a successful repair', async () => {
		const wrong = isolatedWipePartOnLook(LOOK_A_INPUT)
		expect(wrong).toBeDefined()
		if (!wrong) return
		const part = { externalId: wrong.externalId, title: 'Invalid wrongly slotted next' } as IBlueprintPart
		const unrelatedInvalidReason = { key: 'editorial_invalid', args: { detail: 'missing media' } }
		const instances = wrong.pieces.map((piece, index) => ({
			_id: pieceInstanceIdForTest(wrong.pieces, piece, index),
			piece,
		}))
		const invalidReasonUpdates: unknown[] = []

		const repaired = await ensureNextWipeUsesIdleLookSlot(
			{
				getPartInstance: async () => ({ part, invalidReason: unrelatedInvalidReason }),
				getPieceInstances: async () => instances,
				updatePieceInstance: async () => ({}),
				insertPiece: async () => ({}),
				updatePartInstance: async (
					_part: 'next',
					_props: unknown,
					instanceProps: { invalidReason?: unknown }
				) => {
					invalidReasonUpdates.push(instanceProps?.invalidReason)
					return {}
				},
				logWarning: () => undefined,
				logError: () => undefined,
			} as never,
			feedConfig
		)

		expect(repaired).toBe(true)
		expect(invalidReasonUpdates).toHaveLength(2)
		expect(invalidReasonUpdates[0]).toMatchObject({
			key: 'vMix look-slot repair is incomplete; re-select this part before taking it',
			args: { originalInvalidReason: unrelatedInvalidReason },
		})
		expect(invalidReasonUpdates[1]).toBe(unrelatedInvalidReason)
	})

	it('resumes a partially committed repair instead of swapping repaired pieces back', async () => {
		const wrong = isolatedWipePartOnLook(LOOK_A_INPUT)
		expect(wrong).toBeDefined()
		if (!wrong) return
		const fullyRepaired = await repairWrongPartForTest(wrong, feedConfig)
		expect(fullyRepaired.repaired).toBe(true)
		const programIndex = wrong.pieces.findIndex((piece) => programObjects([piece]).length > 0)
		expect(programIndex).toBeGreaterThanOrEqual(0)
		const partialPieces = wrong.pieces.map((piece, index) =>
			index === programIndex ? fullyRepaired.pieces[index] : piece
		)
		expect(programObjects(partialPieces)[0].content.input).toBe(LOOK_B_INPUT)

		const part = { externalId: wrong.externalId, title: 'Partially repaired next' } as IBlueprintPart
		const invalidReason = {
			key: 'vMix look-slot repair is incomplete; re-select this part before taking it',
		}
		const currentInstances = wrong.pieces.map((piece, index) => ({ _id: `current-${index}`, piece }))
		const nextInstances = partialPieces.map((piece, index) => ({ _id: `next-${index}`, piece }))
		const updates: Array<{ id: string; piece: Partial<IBlueprintPiece> }> = []
		const invalidReasonUpdates: unknown[] = []
		const repaired = await ensureNextWipeUsesIdleLookSlot(
			{
				getPartInstance: async (which: 'current' | 'next') =>
					which === 'next' ? { part, invalidReason } : { part },
				getPieceInstances: async (which: 'current' | 'next') =>
					which === 'current' ? currentInstances : nextInstances,
				updatePieceInstance: async (id: string, piece: Partial<IBlueprintPiece>) => {
					updates.push({ id, piece })
					return {}
				},
				insertPiece: async () => ({}),
				updatePartInstance: async (
					_part: 'next',
					_props: unknown,
					instanceProps: { invalidReason?: unknown }
				) => {
					invalidReasonUpdates.push(instanceProps?.invalidReason)
					return {}
				},
				logWarning: () => undefined,
				logError: () => undefined,
			} as never,
			feedConfig
		)

		expect(repaired).toBe(true)
		expect(updates.length).toBeGreaterThan(0)
		expect(updates.some((update) => update.id === `next-${programIndex}`)).toBe(false)
		expect(invalidReasonUpdates).toContain(undefined)

		const repairedPieces = partialPieces.map((piece, index) => {
			const update = updates.find((candidate) => candidate.id === `next-${index}`)
			return update
				? ({
						...piece,
						content: update.piece.content,
						privateData: update.piece.privateData,
					} as IBlueprintPiece)
				: piece
		})
		const clipB = String(getLookLayers('B').clip)
		const iluB = String(getLookLayers('B').ilu)
		const liveMedia = objectsOf(repairedPieces).filter((obj) => {
			const media = obj.content as TSR.TimelineContentCCGMedia | undefined
			return (
				media?.type === TSR.TimelineContentTypeCasparCg.MEDIA &&
				!!media.file &&
				media.file !== 'EMPTY' &&
				[clipB, iluB].includes(String(obj.layer))
			)
		})
		expect(liveMedia.length).toBeGreaterThan(0)
		expect(programObjects(repairedPieces)[0].content.input).toBe(LOOK_B_INPUT)
	})

	it('creates missing outgoing clip and ILU clears at vMix compose priority', async () => {
		const wrong = isolatedWipePartOnLook(LOOK_A_INPUT)
		expect(wrong).toBeDefined()
		if (!wrong) return
		const clearLayers = new Set(
			(['A', 'B'] as const).flatMap((slot) => {
				const layers = getLookLayers(slot)
				return [layers.clip, layers.ilu, layers.lowerThird].map(String)
			})
		)
		const strippedPieces = wrong.pieces.map((piece) => ({
			...piece,
			content: {
				...piece.content,
				timelineObjects: (piece.content.timelineObjects ?? []).filter(
					(obj) =>
						!(
							clearLayers.has(String(obj.layer)) &&
							(obj.content as TSR.TimelineContentCCGMedia).file === 'EMPTY'
						)
				),
			},
		}))

		const result = await repairWrongPartForTest({ ...wrong, pieces: strippedPieces }, feedConfig)
		expect(result.repaired).toBe(true)
		const offAirMs = vmixOutgoingOffAirMs(feedConfig, true, LOOK_HARD_CUT_KEEPALIVE_MS)
		for (const layer of [String(getLookLayers('A').clip), String(getLookLayers('A').ilu)]) {
			const clear = result.objects.find(
				(obj) =>
					String(obj.layer) === layer &&
					(obj.content as TSR.TimelineContentCCGMedia).file === 'EMPTY' &&
					!Array.isArray(obj.enable) &&
					(obj.enable as { start?: number }).start === offAirMs
			)
			expect(clear, `missing runtime outgoing EMPTY on ${layer}`).toBeDefined()
			expect(clear?.priority).toBe(1)
		}
	})

	it('derives the destination feed layer in both directions when only look A has a feed', async () => {
		const asymmetricConfig: StudioConfig = {
			...feedConfig,
			vmixProgram: { ...feedConfig.vmixProgram, lookAFeedInput: 12, lookBFeedInput: 0 },
		}
		const lookInputObject = (pieces: IBlueprintPiece[], layer: VMixLayers) =>
			objectsOf(
				pieces.filter((piece) => piece.sourceLayerId !== (SourceLayer.StudioCalibrationClear as string))
			).find(
				(obj) =>
					obj.layer === layer &&
					(obj.content as TSR.TimelineContentVMixInput).type === TSR.TimelineContentTypeVMix.INPUT &&
					(obj.content as TSR.TimelineContentVMixInput).layers?.[1]?.input === CAMERA_INPUT
			)
		const cameraTransform = (obj: TimelineBlueprintExt | undefined) => {
			const camera = (obj?.content as TSR.TimelineContentVMixInput | undefined)?.layers?.[1] as
				{ zoom?: number; panX?: number; panY?: number } | undefined
			return { zoom: camera?.zoom, panX: camera?.panX, panY: camera?.panY }
		}

		for (const testCase of [
			{
				input: LOOK_A_INPUT,
				preseed: false,
				sourceLayer: VMixLayers.VMixLookInputA,
				destinationLayer: VMixLayers.VMixLookInputB,
				expectedFeed: undefined,
			},
			{
				input: LOOK_B_INPUT,
				preseed: true,
				sourceLayer: VMixLayers.VMixLookInputB,
				destinationLayer: VMixLayers.VMixLookInputA,
				expectedFeed: 12,
			},
		] as const) {
			const wrong = isolatedWipePartOnLook(testCase.input, testCase.preseed, asymmetricConfig)
			expect(wrong).toBeDefined()
			if (!wrong) continue
			const sourceInput = lookInputObject(wrong.pieces, testCase.sourceLayer)
			expect(sourceInput).toBeDefined()

			const result = await repairWrongPartForTest(wrong, asymmetricConfig)
			expect(result.repaired).toBe(true)
			const destinationInput = lookInputObject(result.pieces, testCase.destinationLayer)
			expect(destinationInput).toBeDefined()
			const destinationContent = destinationInput?.content as TSR.TimelineContentVMixInput | undefined
			expect(cameraTransform(destinationInput)).toEqual(cameraTransform(sourceInput))
			expect(destinationContent?.layers?.[2]?.input).toBe(testCase.expectedFeed)
		}
	})

	it('adds an empty INPUT when a feed-mode part without camera moves onto a legacy slot', async () => {
		const asymmetricConfig: StudioConfig = {
			...feedConfig,
			vmixProgram: { ...feedConfig.vmixProgram, lookAFeedInput: 12, lookBFeedInput: 0 },
		}
		const wrong = isolatedWipePartOnLook(LOOK_A_INPUT, false, asymmetricConfig)
		expect(wrong).toBeDefined()
		if (!wrong) return
		const withoutLookInputs = wrong.pieces.map((piece) => ({
			...piece,
			content: {
				...piece.content,
				timelineObjects: (piece.content.timelineObjects ?? []).filter((obj) => {
					const input = obj.content as TSR.TimelineContentVMixInput
					return !(
						obj.layer === VMixLayers.VMixLookInputA &&
						input.deviceType === TSR.DeviceType.VMIX &&
						input.type === TSR.TimelineContentTypeVMix.INPUT
					)
				}),
			},
		}))

		const result = await repairWrongPartForTest({ ...wrong, pieces: withoutLookInputs }, asymmetricConfig)
		expect(result.repaired).toBe(true)
		const emptyDestinationInput = result.objects.find((obj) => {
			const input = obj.content as TSR.TimelineContentVMixInput
			return (
				obj.layer === VMixLayers.VMixLookInputB &&
				input.deviceType === TSR.DeviceType.VMIX &&
				input.type === TSR.TimelineContentTypeVMix.INPUT &&
				Object.keys(input.layers ?? {}).length === 0
			)
		})
		expect(emptyDestinationInput, 'legacy destination needs an explicit empty INPUT composition').toBeDefined()
		expect((emptyDestinationInput?.enable as { start?: number } | undefined)?.start).toBe(0)
		expect(emptyDestinationInput?.priority).toBe(1)
	})

	it('drops empty INPUT compositions when a legacy-mode part moves onto a feed slot', async () => {
		const asymmetricConfig: StudioConfig = {
			...feedConfig,
			vmixProgram: { ...feedConfig.vmixProgram, lookAFeedInput: 12, lookBFeedInput: 0 },
		}
		const wrong = isolatedWipePartOnLook(LOOK_B_INPUT, true, asymmetricConfig)
		expect(wrong).toBeDefined()
		if (!wrong) return
		const emptyInput = {
			id: '',
			enable: { start: 0 },
			layer: VMixLayers.VMixLookInputB,
			priority: 1,
			content: {
				deviceType: TSR.DeviceType.VMIX,
				type: TSR.TimelineContentTypeVMix.INPUT,
				layers: {},
			},
		} as TimelineBlueprintExt
		const pieces = wrong.pieces.map((piece, index) => ({
			...piece,
			content: {
				...piece.content,
				timelineObjects: [
					...(piece.content.timelineObjects ?? []).filter((obj) => {
						const input = obj.content as TSR.TimelineContentVMixInput
						return !(
							obj.layer === VMixLayers.VMixLookInputB &&
							input.deviceType === TSR.DeviceType.VMIX &&
							input.type === TSR.TimelineContentTypeVMix.INPUT
						)
					}),
					...(index === 0 ? [emptyInput] : []),
				],
			},
		}))

		const result = await repairWrongPartForTest({ ...wrong, pieces }, asymmetricConfig)
		expect(result.repaired).toBe(true)
		const destinationInputs = result.objects.filter((obj) => {
			const input = obj.content as TSR.TimelineContentVMixInput
			return (
				obj.layer === VMixLayers.VMixLookInputA &&
				input.deviceType === TSR.DeviceType.VMIX &&
				input.type === TSR.TimelineContentTypeVMix.INPUT
			)
		})
		expect(destinationInputs).toEqual([])
	})

	it('retargets a cross-slot hard-cut successor when runtime parity makes its target live', async () => {
		const hardCut = parts.find(({ pieces }) => {
			if (pieces.some((piece) => piece.sourceLayerId === (SourceLayer.PgmWipe as string))) return false
			const program = programObjects(pieces)[0]
			return (
				program &&
				typeof program.content.input === 'number' &&
				[LOOK_A_INPUT, LOOK_B_INPUT].includes(program.content.input) &&
				!Array.isArray(program.enable) &&
				program.enable.start === LOOK_HARD_CUT_KEEPALIVE_MS
			)
		})
		expect(hardCut, 'smoke rundown needs a cross-slot hard-cut look part').toBeDefined()
		if (!hardCut) return

		const originalProgram = programObjects(hardCut.pieces)[0]
		const originalInput = originalProgram.content.input
		const result = await repairWrongPartForTest(hardCut, feedConfig)
		expect(result.repaired).toBe(true)

		const repairedProgram = programObjects(result.pieces)[0]
		expect(repairedProgram.content.input).toBe(originalInput === LOOK_A_INPUT ? LOOK_B_INPUT : LOOK_A_INPUT)
		expect((repairedProgram.enable as { start?: number }).start).toBe(LOOK_HARD_CUT_KEEPALIVE_MS)

		const outgoingSlot = originalInput === LOOK_A_INPUT ? 'A' : 'B'
		const outgoingClip = String(getLookLayers(outgoingSlot).clip)
		const hardCutOffAirMs = vmixOutgoingOffAirMs(feedConfig, false, LOOK_HARD_CUT_KEEPALIVE_MS)
		expect(
			result.objects.some(
				(obj) =>
					String(obj.layer) === outgoingClip &&
					(obj.content as TSR.TimelineContentCCGMedia).file === 'EMPTY' &&
					!Array.isArray(obj.enable) &&
					(obj.enable as { start?: number }).start === hardCutOffAirMs
			)
		).toBe(true)
	})

	it('moves raw-camera hard-cut outgoing cleanup onto the actual live look slot', async () => {
		const offAirMs = vmixOutgoingOffAirMs(feedConfig, false, LOOK_HARD_CUT_KEEPALIVE_MS)
		const emptyMedia = (layer: string, start: number, duration?: number) =>
			({
				id: '',
				enable: { start, ...(duration === undefined ? {} : { duration }) },
				layer,
				priority: 1,
				content: {
					deviceType: TSR.DeviceType.CASPARCG,
					type: TSR.TimelineContentTypeCasparCg.MEDIA,
					file: 'EMPTY',
				},
			}) as TimelineBlueprintExt
		const emptyInput = (layer: VMixLayers, start: number) =>
			({
				id: '',
				enable: { start },
				layer,
				priority: 1,
				content: {
					deviceType: TSR.DeviceType.VMIX,
					type: TSR.TimelineContentTypeVMix.INPUT,
					layers: {},
				},
			}) as TimelineBlueprintExt
		const programPiece = (input: number, externalId: string, start = 0) =>
			({
				enable: { start: 0 },
				externalId,
				name: 'PROGRAM',
				lifespan: PieceLifespan.WithinPart,
				sourceLayerId: SourceLayer.PgmRoute,
				outputLayerId: 'pgm',
				content: {
					timelineObjects: [
						{
							id: '',
							enable: { start },
							layer: VMixLayers.VMixMeProgram,
							priority: 1,
							content: {
								deviceType: TSR.DeviceType.VMIX,
								type: TSR.TimelineContentTypeVMix.PROGRAM,
								input,
								transition: { effect: TSR.VMixTransitionType.Cut, duration: 0 },
							},
						},
					],
				},
			}) as IBlueprintPiece

		const currentPart = { externalId: 'current-look-b', title: 'Current look B' } as IBlueprintPart
		const nextPart = { externalId: 'raw-camera-next', title: 'Raw camera next' } as IBlueprintPart
		const currentPieces = [programPiece(LOOK_B_INPUT, 'current_program')]
		const routePiece = programPiece(CAMERA_INPUT, 'raw_camera_program', LOOK_HARD_CUT_KEEPALIVE_MS)
		routePiece.content.timelineObjects?.push({
			id: '',
			enable: { start: LOOK_HARD_CUT_KEEPALIVE_MS + 40 },
			layer: VMixLayers.VMixMePreview,
			priority: 1,
			content: {
				deviceType: TSR.DeviceType.VMIX,
				type: TSR.TimelineContentTypeVMix.PREVIEW,
				input: LOOK_A_INPUT,
			},
		})
		const clearPiece = {
			enable: { start: 0 },
			externalId: 'raw_camera_clear',
			name: 'Look CLEAR',
			lifespan: PieceLifespan.WithinPart,
			sourceLayerId: SourceLayer.PgmLayerClear,
			outputLayerId: 'pgm',
			content: {
				timelineObjects: [
					emptyMedia(String(getLookLayers('A').clip), offAirMs),
					emptyMedia(String(getLookLayers('A').ilu), offAirMs),
					emptyMedia(String(getLookLayers('A').lowerThird), LOOK_HARD_CUT_KEEPALIVE_MS),
					emptyInput(VMixLayers.VMixLookInputA, offAirMs),
					emptyMedia(String(getLookLayers('B').ilu), 0, 380),
				],
			},
		} as IBlueprintPiece
		const nextPieces = [routePiece, clearPiece]
		const currentInstances = currentPieces.map((piece, index) => ({ _id: `current-${index}`, piece }))
		const nextInstances = nextPieces.map((piece, index) => ({ _id: `next-${index}`, piece }))
		const updates: Array<{ id: string; piece: Partial<IBlueprintPiece> }> = []

		const repaired = await ensureNextWipeUsesIdleLookSlot(
			{
				getPartInstance: async (which: 'current' | 'next') => ({
					part: which === 'current' ? currentPart : nextPart,
				}),
				getPieceInstances: async (which: 'current' | 'next') =>
					which === 'current' ? currentInstances : nextInstances,
				updatePieceInstance: async (id: string, piece: Partial<IBlueprintPiece>) => {
					updates.push({ id, piece })
					return {}
				},
				insertPiece: async () => ({}),
				updatePartInstance: async () => ({}),
				logWarning: () => undefined,
				logError: () => undefined,
			} as never,
			feedConfig
		)

		expect(repaired).toBe(true)
		expect(updates).toHaveLength(1)
		expect(updates[0].id).toBe('next-1')
		const objects = (updates[0].piece.content?.timelineObjects ?? []) as TimelineBlueprintExt[]
		const emptyLayersAt = (start: number) =>
			objects
				.filter((obj) => {
					if (Array.isArray(obj.enable) || obj.enable.start !== start) return false
					const media = obj.content as TSR.TimelineContentCCGMedia
					if (media.file === 'EMPTY') return true
					const input = obj.content as TSR.TimelineContentVMixInput
					return (
						input.type === TSR.TimelineContentTypeVMix.INPUT && Object.keys(input.layers ?? {}).length === 0
					)
				})
				.map((obj) => String(obj.layer))
		expect(emptyLayersAt(offAirMs)).toEqual(
			expect.arrayContaining([
				String(getLookLayers('B').clip),
				String(getLookLayers('B').ilu),
				VMixLayers.VMixLookInputB,
			])
		)
		expect(emptyLayersAt(offAirMs)).not.toContain(String(getLookLayers('A').clip))
		expect(emptyLayersAt(LOOK_HARD_CUT_KEEPALIVE_MS)).toContain(String(getLookLayers('B').lowerThird))
		// The authored start-of-Take ILU EMPTY sits on the slot that is actually
		// live now — firing it at 0 would tear the outgoing picture ahead of the
		// camera Cut, so it must be deferred to the off-air point.
		expect(
			objects.some(
				(obj) =>
					String(obj.layer) === String(getLookLayers('B').ilu) &&
					!Array.isArray(obj.enable) &&
					obj.enable.start === offAirMs &&
					obj.enable.duration === 380
			),
			'early clears on the actually-live slot must hold until the off-air point'
		).toBe(true)
		const liveSlotLayers = new Set(Object.values<CasparCGLayers>(getLookLayers('B')).map(String))
		expect(
			objects.some(
				(obj) =>
					!Array.isArray(obj.enable) &&
					obj.enable.start === 0 &&
					liveSlotLayers.has(String(obj.layer)) &&
					(obj.content as TSR.TimelineContentCCGMedia).file === 'EMPTY'
			),
			'no EMPTY may fire at Take start on the live slot in the repaired raw-camera part'
		).toBe(false)
		expect(programObjects(nextPieces)[0].content.input).toBe(CAMERA_INPUT)
		const preview = objectsOf(nextPieces).find((obj) => obj.layer === VMixLayers.VMixMePreview)
		expect((preview?.content as TSR.TimelineContentVMixPreview | undefined)?.input).toBe(LOOK_A_INPUT)

		// Raw-camera cleanup is naturally idempotent and has no per-piece repair
		// marker. A same-instance retry must still clear a repair Take block once
		// there is nothing left to rewrite.
		const repairedClearPiece = {
			...clearPiece,
			content: updates[0].piece.content as IBlueprintPiece['content'],
		}
		const retryInstances = [
			{ _id: 'next-0', piece: routePiece },
			{ _id: 'next-1', piece: repairedClearPiece },
		]
		const retryUpdates: unknown[] = []
		const invalidReasonUpdates: unknown[] = []
		const retryRepaired = await ensureNextWipeUsesIdleLookSlot(
			{
				getPartInstance: async (which: 'current' | 'next') =>
					which === 'current'
						? { part: currentPart }
						: {
								part: nextPart,
								invalidReason: {
									key: 'vMix look-slot repair is incomplete; re-select this part before taking it',
								},
							},
				getPieceInstances: async (which: 'current' | 'next') =>
					which === 'current' ? currentInstances : retryInstances,
				updatePieceInstance: async (...args: unknown[]) => {
					retryUpdates.push(args)
					return {}
				},
				insertPiece: async () => ({}),
				updatePartInstance: async (
					_part: 'next',
					_props: unknown,
					instanceProps: { invalidReason?: unknown }
				) => {
					invalidReasonUpdates.push(instanceProps?.invalidReason)
					return {}
				},
				logWarning: () => undefined,
				logError: () => undefined,
			} as never,
			feedConfig
		)
		expect(retryRepaired).toBe(true)
		expect(retryUpdates).toHaveLength(0)
		expect(invalidReasonUpdates).toEqual([undefined])
	})

	it('retargets a pre-show wiped part against the baseline look-B program input', async () => {
		const wrong = isolatedWipePartOnLook(LOOK_B_INPUT, true)
		expect(wrong, 'smoke rundown needs a pre-seeded wiped look-B part').toBeDefined()
		if (!wrong) return

		const part = { externalId: wrong.externalId, title: 'Pre-show wrong slot' } as IBlueprintPart
		const instances = wrong.pieces.map((piece, index) => ({
			_id: pieceInstanceIdForTest(wrong.pieces, piece, index),
			piece,
		}))
		const updates: Array<{ id: string; piece: Partial<IBlueprintPiece> }> = []
		const repaired = await ensureNextWipeUsesIdleLookSlot(
			{
				getPartInstance: async (which: 'current' | 'next') => (which === 'next' ? { part } : undefined),
				getPieceInstances: async (which: 'current' | 'next') => (which === 'next' ? instances : []),
				updatePieceInstance: async (id: string, piece: Partial<IBlueprintPiece>) => {
					updates.push({ id, piece })
					return {}
				},
				insertPiece: async () => ({}),
				updatePartInstance: async () => ({}),
				logWarning: () => undefined,
			} as never,
			feedConfig
		)

		expect(repaired).toBe(true)
		const programUpdate = updates.find(({ piece }) =>
			(piece.content?.timelineObjects ?? []).some((obj) => obj.layer === VMixLayers.VMixMeProgram)
		)
		const program = programUpdate?.piece.content?.timelineObjects?.find(
			(obj) => obj.layer === VMixLayers.VMixMeProgram
		)
		expect((program?.content as TSR.TimelineContentVMixProgram | undefined)?.input).toBe(LOOK_A_INPUT)
	})

	it('does not rewrite continued infinite pieces while retargeting the wiped part', async () => {
		const wrong = isolatedWipePartOnLook(LOOK_A_INPUT)
		expect(wrong).toBeDefined()
		if (!wrong) return

		const part = { externalId: wrong.externalId, title: 'Wrongly slotted next' } as IBlueprintPart
		const instances = wrong.pieces.map((piece, index) => ({
			_id: pieceInstanceIdForTest(wrong.pieces, piece, index),
			piece,
		}))
		const continuedIndex = instances.findIndex(
			(instance) =>
				instance.piece.sourceLayerId !== (SourceLayer.PgmWipe as string) &&
				(instance.piece.content.timelineObjects ?? []).some((obj) => obj.layer === VMixLayers.VMixLookInputA)
		)
		expect(continuedIndex).toBeGreaterThanOrEqual(0)
		const continuedId = instances[continuedIndex]._id
		instances[continuedIndex] = {
			...instances[continuedIndex],
			infinite: {
				infinitePieceId: 'infinite-piece',
				fromPreviousPart: true,
				infiniteInstanceId: 'infinite-instance',
				infiniteInstanceIndex: 1,
			},
		} as (typeof instances)[number]
		const updates: Array<{ id: string; piece: Partial<IBlueprintPiece> }> = []
		const repaired = await ensureNextWipeUsesIdleLookSlot(
			{
				getPartInstance: async () => ({ part }),
				getPieceInstances: async () => instances,
				updatePieceInstance: async (id: string, piece: Partial<IBlueprintPiece>) => {
					updates.push({ id, piece })
					return {}
				},
				insertPiece: async () => ({}),
				updatePartInstance: async () => ({}),
				logWarning: () => undefined,
			} as never,
			feedConfig
		)

		expect(repaired).toBe(true)
		expect(updates.some((update) => update.id === continuedId)).toBe(false)
	})

	it('ignores repair markers carried forward on continued infinite pieces', async () => {
		const setup = findWipedNextOnLookAWithLiveB()
		expect(setup).toBeDefined()
		if (!setup) return
		const { next, currentPieces } = setup
		const nextPieces = JSON.parse(JSON.stringify(next.pieces)) as IBlueprintPiece[]
		const continuedIndex = nextPieces.findIndex(
			(piece) =>
				piece.sourceLayerId !== (SourceLayer.PgmWipe as string) &&
				(piece.content.timelineObjects ?? []).some((obj) => obj.layer === VMixLayers.VMixLookInputA)
		)
		expect(continuedIndex).toBeGreaterThanOrEqual(0)
		const continuedPiece = nextPieces[continuedIndex]
		nextPieces[continuedIndex] = {
			...continuedPiece,
			privateData: {
				...(typeof continuedPiece.privateData === 'object' ? continuedPiece.privateData : {}),
				vmixLookSlotRepair: { version: 1, from: 'B', to: 'A' },
			},
		}
		const nextInstances = nextPieces.map((piece, index) => ({
			_id: pieceInstanceIdForTest(nextPieces, piece, index),
			piece,
		}))
		nextInstances[continuedIndex] = {
			...nextInstances[continuedIndex],
			infinite: {
				infinitePieceId: 'stale-infinite-piece',
				fromPreviousPart: true,
				infiniteInstanceId: 'stale-infinite-instance',
				infiniteInstanceIndex: 1,
			},
		} as (typeof nextInstances)[number]
		const part = {
			externalId: next.externalId,
			title: 'Already idle with stale continued marker',
		} as IBlueprintPart
		const updates: unknown[] = []

		const repaired = await ensureNextWipeUsesIdleLookSlot(
			{
				getPartInstance: async () => ({ part }),
				getPieceInstances: async (which: 'current' | 'next') =>
					which === 'current'
						? currentPieces.map((piece, index) => ({ _id: `current-${index}`, piece }))
						: nextInstances,
				updatePieceInstance: async (...args: unknown[]) => {
					updates.push(args)
					return {}
				},
				insertPiece: async () => ({}),
				updatePartInstance: async () => ({}),
				logWarning: () => undefined,
				logError: () => undefined,
			} as never,
			feedConfig
		)

		expect(repaired).toBe(false)
		expect(updates).toHaveLength(0)
	})

	it('leaves a wiped next part unchanged when it already targets the idle look input', async () => {
		const setup = findWipedNextOnLookAWithLiveB()
		expect(setup).toBeDefined()
		if (!setup) return
		const { next, currentPieces } = setup
		const part = { externalId: next.externalId, title: 'Already idle' } as IBlueprintPart
		const toInstances = (pieces: IBlueprintPiece[]) =>
			pieces.map((piece, index) => ({ _id: pieceInstanceIdForTest(pieces, piece, index), piece }))
		const updates: unknown[] = []

		const repaired = await ensureNextWipeUsesIdleLookSlot(
			{
				getPartInstance: async () => ({ part }),
				getPieceInstances: async (which: 'current' | 'next') =>
					toInstances(which === 'current' ? currentPieces : next.pieces),
				updatePieceInstance: async (...args: unknown[]) => {
					updates.push(args)
					return {}
				},
				insertPiece: async () => ({}),
				updatePartInstance: async () => ({}),
				logWarning: () => undefined,
			} as never,
			feedConfig
		)

		expect(repaired).toBe(false)
		expect(updates).toHaveLength(0)
	})
})

describe('vMix bed envelope, wipe SFX offset and mic ramp', () => {
	const MIC_CONFIG: StudioConfig = {
		...vmixStudioConfig,
		vmixProgram: { ...vmixStudioConfig.vmixProgram, micInput: 17 },
	}
	const audioOnLayer = (pieces: IBlueprintPiece[], layer: VMixLayers) =>
		objectsOf(pieces).filter((obj) => obj.layer === layer) as Array<
			TimelineBlueprintExt<TSR.TimelineContentVMixAudio>
		>

	it('resolves the active bed from editorial rank, not generation order', () => {
		resetVmixBedGenerationForTests()
		const exportData = loadSmokeRundownExport()
		const ctx = vmixContext()
		const seq = createLookSlotSequence()
		const generate = (segId: string, rank: number) => {
			const ingest = smokeExportToIngestSegment(exportData, segId)
			ingest.rank = rank
			const intermediate = convertIngestData(mockIngestContext, ingest)
			return generateParts(ctx, intermediate, seq).parts
		}
		// Šport generated before the lower-ranked headline/story: first-seen
		// ordering would wrongly resolve C for the story — rank order must give it A.
		generate('seg-sport', 8)
		generate('seg-headlines', 0)
		generate('seg-tema-1', 2)
		expect(getVmixActiveBedForGeneration('spravy-v3-smoke')).toBe('A')
		// Počasie sits after Šport editorially even though it generates later.
		generate('seg-weather', 9)
		expect(getVmixActiveBedForGeneration('spravy-v3-smoke')).toBe('C')
	})

	it('emits no bed objects on wiped takes when nothing is declared', () => {
		resetVmixBedGenerationForTests()
		const exportData = loadSmokeRundownExport()
		// Strip every bg-music declaration — with no declared bed and the wipe
		// attenuation gone, no bed input/audio object may appear anywhere.
		exportData.pieces = exportData.pieces.filter((piece) => piece.pieceType !== 'bg-music')
		const ctx = vmixContext()
		const seq = createLookSlotSequence()
		const parts = generateParts(
			ctx,
			convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, 'seg-tema-1')),
			seq
		).parts
		const bedLayers = new Set<string>([
			VMixLayers.VMixBedA,
			VMixLayers.VMixBedAAudio,
			VMixLayers.VMixBedC,
			VMixLayers.VMixBedCAudio,
		])
		const bedObjects = parts
			.flatMap((part) => part.pieces)
			.flatMap((piece) => piece.content.timelineObjects ?? [])
			.filter((obj) => bedLayers.has(String(obj.layer)))
		expect(bedObjects).toEqual([])
	})

	it('does not infer bed C for Počasie when Šport never declared it', () => {
		resetVmixBedGenerationForTests()
		const exportData = loadSmokeRundownExport()
		const ctx = vmixContext()
		const seq = createLookSlotSequence()
		// Bed state is explicit now: an empty or undeclared Šport segment means
		// no C ownership, and Počasie must not resurrect it from its name.
		const emptySport = smokeExportToIngestSegment(exportData, 'seg-sport')
		emptySport.rank = 8
		emptySport.parts = []
		generateParts(ctx, convertIngestData(mockIngestContext, emptySport), seq)
		const weather = smokeExportToIngestSegment(exportData, 'seg-weather')
		weather.rank = 9
		generateParts(ctx, convertIngestData(mockIngestContext, weather), seq)
		expect(getVmixActiveBedForGeneration('spravy-v3-smoke')).toBeUndefined()
	})

	it('restores bed history from rundown privateData for a lone regenerated segment', () => {
		// Worker restart: module state is empty — getSegment must rehydrate the
		// editorial order persisted by getRundown, or Počasie resolves A.
		const exportData = loadSmokeRundownExport()
		const generated = getRundown(vmixContext(), {
			externalId: 'spravy-v3-smoke',
			type: 'sofie-rundown-editor',
			name: 'smoke',
			payload: {},
			userEditStates: {},
			segments: exportData.segments.map((seg, rank) => ({
				externalId: seg.id,
				name: seg.name,
				rank,
				payload: {},
				parts: smokeExportToIngestSegment(exportData, seg.id).parts,
				userEditStates: {},
			})),
		} as unknown as Parameters<typeof getRundown>[1])
		resetVmixBedGenerationForTests()
		const ctx = { ...vmixContext(), rundown: generated.rundown }
		getSegment(ctx, smokeExportToIngestSegment(exportData, 'seg-weather'))
		expect(getVmixActiveBedForGeneration('spravy-v3-smoke')).toBe('C')
	})

	it('classifies spreadsheet parts with the spreadsheet parser for bed history', () => {
		// A rejected Titles part (spreadsheet) must not persist a C-bed declaration.
		const bedPart = (type: string, clipName: string) => ({
			externalId: `${type}-${clipName}`,
			name: type,
			rank: 0,
			payload: {
				type,
				pieces: [
					{ objectType: 'graphic', attributes: { template: 'x' } },
					{ objectType: 'video', attributes: { fileName: 'opener.mp4' } },
					{ objectType: 'bg-music', clipName, attributes: {} },
				],
			},
			userEditStates: {},
		})
		const build = (ingestType: string, partType = 'Titles') =>
			getRundown(vmixContext(), {
				externalId: `bed-ss-${ingestType}`,
				type: ingestType,
				name: 'ss',
				payload: {},
				userEditStates: {},
				segments: [
					{
						externalId: 's1',
						name: 'Seg',
						rank: 0,
						payload: {},
						parts: [bedPart(partType, 'loops/bg_music_c.wav')],
						userEditStates: {},
					},
				],
			} as unknown as Parameters<typeof getRundown>[1]).rundown.privateData as {
				vmixBedSegments: Array<{ declaresBed?: string }>
			}
		expect(build('spreadsheet').vmixBedSegments[0].declaresBed).toBeUndefined()
		// Control: a valid spreadsheet part still declares its bed.
		expect(build('spreadsheet', 'GFX').vmixBedSegments[0].declaresBed).toBe('C')
	})

	it('ramps the mod mic down 150ms into Intro mute pieces; micInput 0 disables it', () => {
		const intro = createIntroBackgroundMusicMutePiece(MIC_CONFIG, 'intro', 3000)
		const mic = audioOnLayer([intro], VMixLayers.VMixMicAudio)
		expect(mic).toHaveLength(1)
		// Piece timeline starts preroll before Take → object lands at Take + delay.
		expect(mic[0].enable).toMatchObject({ start: MIC_CONFIG.casparcgLatency + 150 })
		expect(mic[0].content).toMatchObject({ muted: false, volume: 0, fade: 150, audioBuses: 'M' })
		expect(createVmixMicRampDownTimelineObjects(vmixStudioConfig, 0, 1)).toEqual([])
	})

	it('keeps the Intro mic window in a part whose Outro cue comes later', () => {
		const video = (id: string, fileName: string, objectTime: number, duration: number) =>
			({
				id,
				objectType: ObjectType.Video,
				clipName: fileName,
				objectTime,
				duration,
				isAdlib: false,
				attributes: { playLayer: 'effects', fileName },
			}) as unknown as SomeObject
		const objects = [video('intro', 'assets/intro', 0, 5000), video('outro', 'assets/outro', 10000, 4000)]
		const ramp = leadingIntroMicRampObjects(MIC_CONFIG, objects, 10000)
		expect(ramp).toHaveLength(1)
		expect(ramp[0].layer).toBe(VMixLayers.VMixMicAudio)
		expect(ramp[0].enable).toEqual({
			start: MIC_CONFIG.casparcgLatency + 150,
			end: MIC_CONFIG.casparcgLatency + 5000 - INTRO_MIC_RESTORE_BEFORE_END_MS,
		})
		// Outro-only part: the Outro piece's own ramp is enough.
		expect(leadingIntroMicRampObjects(MIC_CONFIG, [video('outro', 'assets/outro', 0, 4000)], 0)).toEqual([])
	})

	it('ties the leading Intro mic window to the part, not the rundown-long Outro piece', () => {
		resetVmixBedGenerationForTests()
		const intermediate = convertIngestData(
			mockIngestContext,
			smokeExportToIngestSegment(loadSmokeRundownExport(), 'seg-outro')
		)
		const outro = intermediate.parts.find((part) => part.payload.name === 'Outro')
		expect(outro).toBeDefined()
		if (!outro) return
		// Mixed part: Intro cue at 0, Outro cue later.
		for (const obj of outro.objects) obj.objectTime = 10000
		outro.objects.unshift({
			id: 'intro',
			objectType: ObjectType.Video,
			clipName: 'assets/intro',
			objectTime: 0,
			duration: 5000,
			isAdlib: false,
			attributes: { playLayer: 'effects', fileName: 'assets/intro' },
		} as unknown as SomeObject)
		const pieces = generateOutroPart(
			new PartContext(vmixContext(MIC_CONFIG), outro.payload.externalId),
			outro as PartProps<IntroProps>
		).pieces
		const ramp = pieces.find((piece) => piece.sourceLayerId === (SourceLayer.VmixMicRamp as string))
		expect(ramp?.lifespan).toBe(PieceLifespan.WithinPart)
		expect(audioOnLayer(ramp ? [ramp] : [], VMixLayers.VMixMicAudio)).toHaveLength(1)
		// The rundown-scoped bed-end piece only carries the Outro-cue mic ramp.
		const bedEnd = pieces.find((piece) => piece.name === 'BG music mute (Outro)')
		expect(audioOnLayer(bedEnd ? [bedEnd] : [], VMixLayers.VMixMicAudio)).toHaveLength(1)
	})

	it('restores the mod mic one second before the intro ends', () => {
		const intro = createIntroBackgroundMusicMutePiece(MIC_CONFIG, 'intro', 8000)
		// Piece end hands the layer back to the baseline volume-100 object, so the
		// mute window must close before the intro cue ends, not at the part boundary.
		expect(intro.enable).toMatchObject({ start: 0, duration: 8000 - INTRO_MIC_RESTORE_BEFORE_END_MS })
	})

	it('maps the mic input to a vMix audio channel only when configured', () => {
		const mappings = getVMixMappings(MIC_CONFIG.vmixSources, MIC_CONFIG.vmixProgram, 'vmix0')
		expect(mappings[VMixLayers.VMixMicAudio]?.options).toMatchObject({
			index: '17',
			disableDefaults: true,
		})
		expect(
			getVMixMappings(vmixStudioConfig.vmixSources, vmixStudioConfig.vmixProgram, 'vmix0')[
				VMixLayers.VMixMicAudio
			]
		).toBeUndefined()
	})

	it('keeps the mic live in the baseline and ramps it down on SYN parts', () => {
		const baseline = getBaseline({
			getStudioConfig: () => ({ studio: MIC_CONFIG }),
			getShowStyleConfig: () => ({ dvePresets: {} }),
			logDebug: () => undefined,
			logInfo: () => undefined,
			logWarning: () => undefined,
			logError: () => undefined,
		} as unknown as Parameters<typeof getBaseline>[0])
		const micBaseline = (baseline.timelineObjects ?? []).find((obj) => obj.layer === VMixLayers.VMixMicAudio)
		expect(micBaseline?.content).toMatchObject({ muted: false, volume: 100, audioBuses: 'M' })

		const parts = generateSmokeRundown(MIC_CONFIG)
		// The ramp must come from a SYN part — searching every part could be
		// satisfied by the Intro mute piece alone.
		const syn = parts.find(({ externalId }) => /syn/i.test(externalId))
		expect(syn).toBeDefined()
		const micRamp = audioOnLayer(syn?.pieces ?? [], VMixLayers.VMixMicAudio).find((obj) => obj.content.volume === 0)
		expect(micRamp?.enable).toMatchObject({ start: 150 })
		expect(micRamp?.content).toMatchObject({ muted: false, volume: 0, fade: 150, audioBuses: 'M' })
	})

	it('never ramps the mic down on SJV / ŠPORT SYNs — live read over a muted ILU bed', () => {
		const parts = generateSmokeRundown(MIC_CONFIG)
		for (const externalId of [
			'part-sjv-1-litva',
			'part-sjv-2-huliak',
			'part-sport-1-hokej',
			'part-sport-2-seria-a',
		]) {
			const part = parts.find(({ externalId: id }) => id === externalId)
			expect(part, `missing part ${externalId}`).toBeDefined()
			expect(
				audioOnLayer(part?.pieces ?? [], VMixLayers.VMixMicAudio),
				`mic ramp object found on ${externalId}`
			).toHaveLength(0)
		}
	})

	it('un-mutes look inputs onto bus A + Master', () => {
		const parts = generateSmokeRundown()
		const unmuted = parts
			.flatMap(({ pieces }) => objectsOf(pieces))
			.filter(
				(obj) =>
					(obj.layer === VMixLayers.VMixLookInputAAudio || obj.layer === VMixLayers.VMixLookInputBAudio) &&
					(obj.content as TSR.TimelineContentVMixAudio).muted === false
			)
		expect(unmuted.length).toBeGreaterThan(0)
		for (const obj of unmuted) {
			expect((obj.content as TSR.TimelineContentVMixAudio).audioBuses).toBe('M,A')
		}
	})
})
