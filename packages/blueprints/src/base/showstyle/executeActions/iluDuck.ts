import {
	ExtendedIngestRundown,
	IActionExecutionContext,
	IBlueprintActionManifest,
	IBlueprintPiece,
	TSR,
} from '@sofie-automation/blueprints-integration'

import { literal, t } from '../../../common/util.js'
import { CasparCGLayers } from '../../studio/layers.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { LOOK_AUDIO_HANDOFF_PRIVATE_DATA_KEY } from '../helpers/pgmLook.js'
import { ActionId } from './actionDefinitions.js'

export enum IluDuckTriggerMode {
	DUCK = 'duck',
	RESET = 'reset',
}

/** Fractions of the editorial ILU level, stepped per press (like the old vMix "ZVUK - MINUS"). */
export const ILU_DUCK_STEPS = [1, 0.8, 0.6, 0.3] as const
const ILU_DUCK_FADE: TSR.CasparCGTransitionInner = { duration: 200, easing: TSR.Ease.LINEAR }

const LOOK_ILU_LAYERS = new Set<string>([CasparCGLayers.CasparCGPgmIluPlayer, CasparCGLayers.CasparCGPgmIluPlayerB])

interface IluDuckState {
	/** Editorial mixer volume captured on the first press. */
	editorial: number
	step: number
}

export const iluDuckAdlibAction = (ingestRundown: ExtendedIngestRundown): IBlueprintActionManifest =>
	literal<IBlueprintActionManifest>({
		actionId: ActionId.IluDuck,
		userData: {},
		userDataManifest: {},
		display: {
			label: t('ILU volume duck'),
			sourceLayerId: SourceLayer.LookAudioReset,
			outputLayerId: getOutputLayerForSourceLayer(SourceLayer.LookAudioReset),
		},
		triggerModes: [
			{ data: IluDuckTriggerMode.DUCK, display: { _rank: 0, label: t('Quieter') } },
			{ data: IluDuckTriggerMode.RESET, display: { _rank: 1, label: t('Reset') } },
		],
		externalId: ingestRundown.externalId,
	})

/**
 * Steps the on-air story ILU (look layer 116 / 116 B) down 100 → 80 → 60 → 30 %
 * of its editorial level, or back to it on `reset`. The duck lives on the piece
 * instance, so the next ILU starts at its editorial level again.
 */
export async function executeIluDuck(context: IActionExecutionContext, triggerMode?: string): Promise<void> {
	const reset = triggerMode === IluDuckTriggerMode.RESET
	// Until the vMix program cut, the previous part's ILU still carries program audio
	// (cross-slot Take) — decline rather than duck the incoming ILU nobody hears yet.
	const part = await context.getPartInstance('current')
	const startedAt = part?.timings?.reportedStartedPlayback ?? part?.timings?.plannedStartedPlayback
	const storedHandoffMs = (part?.part.privateData as Record<string, unknown> | undefined)?.[
		LOOK_AUDIO_HANDOFF_PRIVATE_DATA_KEY
	]
	// Fallback for parts ingested before the handoff point was stored.
	const handoffMs =
		typeof storedHandoffMs === 'number'
			? storedHandoffMs
			: (part?.part.inTransition?.previousPartKeepaliveDuration ?? 0)
	if (startedAt === undefined || context.getCurrentTime() < startedAt + handoffMs) {
		context.notifyUserWarning('Take in progress — ILU volume not changed')
		return
	}
	let found = 0
	for (const instance of await context.getPieceInstances('current')) {
		// The idle preview clones the next ILU onto the off-air slot — never touch it.
		if (instance.piece.sourceLayerId === (SourceLayer.LookIdlePreview as string)) continue
		const objects = instance.piece.content.timelineObjects ?? []
		if (!objects.some(isLookIluMedia)) continue

		const privateData = (instance.piece.privateData ?? {}) as { iluDuck?: IluDuckState }
		const editorial = privateData.iluDuck?.editorial ?? editorialVolume(objects)
		if (editorial === undefined) continue
		found++
		const current = privateData.iluDuck?.step ?? 0
		const step = reset ? 0 : Math.min(current + 1, ILU_DUCK_STEPS.length - 1)
		const volume = editorial * ILU_DUCK_STEPS[step]

		const timelineObjects = objects.map((obj) => (isLookIluMedia(obj) ? withAudibleVolume(obj, volume) : obj))
		try {
			await context.updatePieceInstance(instance._id, {
				content: { ...instance.piece.content, timelineObjects },
				privateData: { ...privateData, iluDuck: { editorial, step } },
			})
			context.notifyUserInfo(`ILU ${Math.round(ILU_DUCK_STEPS[step] * 100)} %`)
		} catch (e) {
			// e.g. an infinite continued from a previous part — Core refuses to edit it.
			context.notifyUserWarning(`ILU volume not changed: ${e instanceof Error ? e.message : String(e)}`)
		}
	}
	if (found === 0) context.notifyUserWarning('No ILU on air')
}

type TimelineObject = NonNullable<IBlueprintPiece['content']['timelineObjects']>[number]
type Mixer = { volume?: number; changeTransition?: TSR.CasparCGTransitionInner }

function isLookIluMedia(obj: TimelineObject): boolean {
	const content = obj.content as TSR.TimelineContentCCGMedia | undefined
	return (
		LOOK_ILU_LAYERS.has(String(obj.layer)) &&
		content?.type === TSR.TimelineContentTypeCasparCg.MEDIA &&
		content.file !== 'EMPTY'
	)
}

/** Highest audible volume on the object or its keyframes (wiped Takes hold 0 and ramp up in a keyframe). */
function editorialVolume(objects: TimelineObject[]): number | undefined {
	const volumes = objects
		.filter(isLookIluMedia)
		.flatMap((obj) => [obj.content, ...(obj.keyframes ?? []).map((kf) => kf.content)])
		.map((content) => (content as { mixer?: Mixer }).mixer?.volume ?? undefined)
	const audible = volumes.filter((v): v is number => typeof v === 'number' && v > 0)
	if (audible.length) return Math.max(...audible)
	// No explicit volume anywhere means Caspar's default 1.
	return volumes.every((v) => v === undefined) ? 1 : undefined
}

/**
 * Rewrite every audible volume (base + keyframes) — keyframe content deep-merges,
 * so an open-ended ramp keyframe would otherwise keep the editorial level on air.
 * Silent values (sting hold, cue mutes) stay 0.
 */
function withAudibleVolume(obj: TimelineObject, volume: number): TimelineObject {
	const duck = (content: unknown) => {
		const mixer = (content as { mixer?: Mixer }).mixer
		if (mixer?.volume === 0) return content
		return { ...(content as object), mixer: { ...mixer, volume, changeTransition: ILU_DUCK_FADE } }
	}
	return {
		...obj,
		content: duck(obj.content) as TimelineObject['content'],
		keyframes: obj.keyframes?.map((kf) =>
			(kf.content as { mixer?: Mixer }).mixer?.volume
				? { ...kf, content: duck(kf.content) as typeof kf.content }
				: kf
		),
	}
}
