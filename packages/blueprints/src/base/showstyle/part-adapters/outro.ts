import { BlueprintResultPart } from '@sofie-automation/blueprints-integration'

import { PartContext } from '../../../common/context.js'
import { IntroProps, PartProps } from '../definitions/index.js'
import { createOutroBackgroundMusicMutePiece, getVmixActiveBedForGeneration } from '../helpers/backgroundMusic.js'
import { earliestOutroOffsetMs } from '../helpers/clips.js'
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
	const bedEndPiece = createOutroBackgroundMusicMutePiece(
		config,
		part.payload.externalId,
		undefined,
		getVmixActiveBedForGeneration(context.rundownId),
		earliestOutroOffsetMs(part.objects) ?? 0
	)
	return generateIntroPart(
		context,
		part,
		lookSlot,
		previousLookSlot,
		previousPartHadWeather,
		iluZaverOnAir,
		bedEndPiece
	)
}
