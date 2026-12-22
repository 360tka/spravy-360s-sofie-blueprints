import { BlueprintResultPart, IBlueprintPiece, PieceLifespan, TSR } from '@sofie-automation/blueprints-integration'

import { PartContext } from '../../../common/context.js'
import { SomeObject } from '../../../common/definitions/objects.js'
import { literal } from '../../../common/util.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { StudioConfig } from '../../studio/helpers/config.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { IntroProps, PartProps } from '../definitions/index.js'
import {
	createOutroBackgroundMusicMutePiece,
	createVmixMicRampDownTimelineObjects,
	getVmixActiveBedForGeneration,
	getVmixMicRampDelayMs,
	INTRO_MIC_RESTORE_BEFORE_END_MS,
} from '../helpers/backgroundMusic.js'
import {
	dedupeLayeredVideoObjects,
	earliestOutroOffsetMs,
	getVideoPlayLayer,
	isOutroVideoObject,
	resolveVideoFileName,
} from '../helpers/clips.js'
import { parseConfig } from '../helpers/config.js'
import { LookSlot } from '../helpers/pgmLook.js'
import { generateIntroPart } from './intro.js'

/**
 * Outro part (`assets/outro` on PGM 210). Parsed as an Intro overlay and shares its
 * picture/clock logic, but ends the show audio: fades the active kolíska bed and
 * stops all bed inputs at the outro cue, for the rest of the rundown.
 */
export function generateOutroPart(
	context: PartContext,
	part: PartProps<IntroProps>,
	lookSlot: LookSlot = 'B',
	previousLookSlot?: LookSlot,
	previousPartHadWeather: boolean = false,
	iluZaverOnAir: boolean = false
): BlueprintResultPart {
	const config = parseConfig(context).studio
	const outroOffsetMs = earliestOutroOffsetMs(part.objects) ?? 0
	const bedEndPiece = createOutroBackgroundMusicMutePiece(
		config,
		part.payload.externalId,
		undefined,
		getVmixActiveBedForGeneration(context.rundownId),
		outroOffsetMs
	)
	const result = generateIntroPart(
		context,
		part,
		lookSlot,
		previousLookSlot,
		previousPartHadWeather,
		iluZaverOnAir,
		bedEndPiece
	)
	// The Intro mic window belongs to this part, not to the rundown-long bed-end piece:
	// a Take away must hand the mic back to the baseline immediately.
	const introMicRamp = leadingIntroMicRampObjects(config, part.objects, outroOffsetMs)
	if (introMicRamp.length) {
		result.pieces.push(
			literal<IBlueprintPiece>({
				enable: { start: 0 },
				externalId: `${part.payload.externalId}_vmix_mic_ramp`,
				name: 'VMix mic ramp (Intro before Outro)',
				lifespan: PieceLifespan.WithinPart,
				sourceLayerId: SourceLayer.VmixMicRamp,
				outputLayerId: getOutputLayerForSourceLayer(SourceLayer.VmixMicRamp),
				content: { timelineObjects: introMicRamp },
				expectedPackages: [],
				prerollDuration: config.casparcgLatency,
			})
		)
	}
	return result
}

/**
 * Mic ramp-down for Intro cues that play before the Outro cue in the same part.
 * The Outro piece ramps the mic only at its own cue, so without this the Intro would
 * air over a live mic. Same window as the Intro mute piece: from the first Intro cue
 * until 1 s before the last one ends (capped at the Outro cue).
 */
export function leadingIntroMicRampObjects(
	config: StudioConfig,
	objects: SomeObject[],
	outroOffsetMs: number
): TimelineBlueprintExt<TSR.TimelineContentVMixAudio>[] {
	const introCues = dedupeLayeredVideoObjects(objects).filter((object) => {
		const fileName = resolveVideoFileName(object)
		return (
			getVideoPlayLayer(object) === 'effects' &&
			fileName !== undefined &&
			!isOutroVideoObject(object, fileName) &&
			(object.objectTime ?? 0) < outroOffsetMs
		)
	})
	if (!introCues.length) return []
	const startMs = Math.min(...introCues.map((cue) => cue.objectTime ?? 0))
	const endMs =
		Math.max(
			...introCues.map((cue) => {
				const start = cue.objectTime ?? 0
				const duration = typeof cue.duration === 'number' && cue.duration > 0 ? cue.duration : Infinity
				return Math.min(outroOffsetMs, start + duration)
			})
		) - INTRO_MIC_RESTORE_BEFORE_END_MS
	const prerollMs = config.casparcgLatency
	const rampStartMs = prerollMs + startMs + getVmixMicRampDelayMs(config)
	const rampEndMs = prerollMs + endMs
	if (rampEndMs <= rampStartMs) return []
	return createVmixMicRampDownTimelineObjects(config, prerollMs + startMs, 2).map((obj) => ({
		...obj,
		enable: { start: rampStartMs, end: rampEndMs },
	}))
}
