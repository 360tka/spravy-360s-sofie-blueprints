import { BlueprintResultPart } from '@sofie-automation/blueprints-integration'

import { PartContext } from '../../../common/context.js'
import { SourceLayer } from '../applyconfig/layers.js'
import { IntroProps, PartProps } from '../definitions/index.js'
import { autoNextForced, autoNextPublicData, FORCE_INTRO_AUTO_NEXT } from '../helpers/autoNext.js'
import { createIntroBackgroundMusicMutePiece } from '../helpers/backgroundMusic.js'
import {
	dedupeLayeredVideoObjects,
	getVideoPlayLayer,
	parseClipsFromObjects,
	parseLayeredVideosFromObjects,
	resolveVideoFileName,
} from '../helpers/clips.js'
import { parseConfig } from '../helpers/config.js'
import { parseGraphicsFromObjects } from '../helpers/graphics.js'
import { finalizeHypercomposedPart, LookSlot } from '../helpers/pgmLook.js'
import { createScriptPiece } from '../helpers/script.js'

/**
 * Intro part: overlay video on PGM IntroOverlay (layer 210) — above wipe / compose.
 * Never on LED (LED = headlines + loop only). Optional `bg-loop` stays on ClipPlayer1 (110).
 * Hypercomposed studios also hold Full underlay (`route://4`) beneath the overlay.
 * DoubleBox frame (`db_loop`) starts on the first DoubleBox camera part — not here —
 * so post-intro MOD can keep fullscreen OBS under L3D.
 */
export function generateIntroPart(
	context: PartContext,
	part: PartProps<IntroProps>,
	lookSlot: LookSlot = 'B',
	previousLookSlot?: LookSlot,
	previousPartHadWeather: boolean = false,
	iluZaverOnAir: boolean = false
): BlueprintResultPart {
	const config = parseConfig(context).studio

	const layeredVideos = parseLayeredVideosFromObjects(context, config, part.objects)
	const hasOverlay = layeredVideos.some((piece) => piece.sourceLayerId === (SourceLayer.PgmIntro as string))
	if (!hasOverlay) {
		context.notifyUserError('Missing intro overlay video on timeline')
	}

	const pieces = [...layeredVideos]
	const scriptPiece = createScriptPiece(part.payload.script, part.payload.externalId)
	if (scriptPiece) pieces.push(scriptPiece)

	const graphics = parseGraphicsFromObjects(config, part.objects, context)
	if (graphics.pieces) pieces.push(...graphics.pieces)

	// A clip-derived duration must reach the END of the cue: the overlay piece
	// keeps its start offset on the timeline, so bare clip length would let an
	// automatic Take fire mid-cue when the cue starts late. With overlapping cues
	// on the shared effects player the Outro wins the picture (and owns the audio
	// side already) — the clock must cover the effective cue, so derive from the
	// latest-finishing playable effects clip, not just the parser-selected one.
	const clipDerivedDurationMs = (() => {
		const candidateEnds: number[] = []
		if (part.payload.clipProps.duration && part.payload.clipProps.duration > 0) {
			candidateEnds.push((part.payload.clipProps.objectTimeMs ?? 0) + part.payload.clipProps.duration)
		}
		// Only cues that actually generate a piece may shape the clock: the same
		// deduplicated survivor selection the parser uses, and a resolvable file —
		// a discarded placeholder's duration must not hold the part open.
		for (const object of dedupeLayeredVideoObjects(part.objects)) {
			if (getVideoPlayLayer(object) !== 'effects' || !resolveVideoFileName(object)) continue
			const duration = typeof object.duration === 'number' ? object.duration : 0
			if (duration > 0) candidateEnds.push((object.objectTime ?? 0) + duration)
		}
		return candidateEnds.length ? Math.max(...candidateEnds) : undefined
	})()
	const introDurationMs = part.payload.duration > 0 ? part.payload.duration : clipDerivedDurationMs
	pieces.push(createIntroBackgroundMusicMutePiece(config, part.payload.externalId, introDurationMs))
	// Do not PLAY countup here. Reveal is opacity 0 until the first wipe into DoubleBox
	// after MOD; a mute piece would start PLAY at opacity 1 under the intro overlay.
	// The visual-only HTML countup needs no Intro mute copy.

	const clips = parseClipsFromObjects(context, config, part.objects)

	const expectedDuration = part.payload.duration > 0 ? part.payload.duration : clipDerivedDurationMs
	const autoNext = FORCE_INTRO_AUTO_NEXT ? autoNextForced(expectedDuration) : false
	const result: BlueprintResultPart = {
		part: {
			externalId: part.payload.externalId,
			title: part.payload.name,

			expectedDuration,
			autoNext,
			publicData: autoNextPublicData(part.payload, autoNext),
		},
		pieces,
		adLibPieces: [...graphics.adLibPieces, ...clips],
		actions: [],
	}
	finalizeHypercomposedPart(
		context,
		config,
		result.part,
		part.payload.externalId,
		part.objects,
		result.pieces,
		lookSlot,
		previousLookSlot,
		part.rawType,
		result.adLibPieces,
		previousPartHadWeather,
		iluZaverOnAir
	)
	return result
}
