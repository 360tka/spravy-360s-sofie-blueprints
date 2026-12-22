import { BlueprintResultPart, IBlueprintPiece } from '@sofie-automation/blueprints-integration'

import { PartContext } from '../../../common/context.js'
import { SourceLayer } from '../applyconfig/layers.js'
import { IntroProps, PartProps } from '../definitions/index.js'
import { autoNextForced, autoNextPublicData, FORCE_INTRO_AUTO_NEXT } from '../helpers/autoNext.js'
import { createIntroBackgroundMusicMutePiece } from '../helpers/backgroundMusic.js'
import {
	dedupeLayeredVideoObjects,
	getVideoPlayLayer,
	isOutroVideoObject,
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
 * The vMix program holds the camera input beneath the clean-GFX znelka.
 * DoubleBox frame (`db_loop`) starts on the first DoubleBox camera part — not here —
 * so post-intro MOD can keep fullscreen OBS under L3D.
 */
export function generateIntroPart(
	context: PartContext,
	part: PartProps<IntroProps>,
	lookSlot: LookSlot = 'B',
	previousLookSlot?: LookSlot,
	previousPartHadWeather: boolean = false,
	iluZaverOnAir: boolean = false,
	/** Overrides the Intro mic-ramp piece — the Outro adapter passes its bed fade + stop piece. */
	bgMusicPiece?: IBlueprintPiece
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
		// Only cues that actually generate a piece may shape the clock: the same
		// deduplicated survivor selection the parser uses, and a resolvable file —
		// a discarded placeholder's duration must not hold the part open. Cues
		// sharing a start time fight over one player, and the Outro wins that
		// picture — a same-start loser never airs, so its length must not hold
		// the part open either. (Same-type same-start copies are already deduped,
		// so a start group holds at most one intro and one outro.) The parser-
		// selected overlay needs no separate candidate: it is one of these
		// survivors and follows the same precedence.
		const playableByStart = new Map<number, { outro: number[]; intro: number[] }>()
		for (const object of dedupeLayeredVideoObjects(part.objects)) {
			if (getVideoPlayLayer(object) !== 'effects' || !resolveVideoFileName(object)) continue
			const duration = typeof object.duration === 'number' ? object.duration : 0
			if (duration <= 0) continue
			const start = object.objectTime ?? 0
			const group = playableByStart.get(start) ?? { outro: [], intro: [] }
			const typeBucket = isOutroVideoObject(object, resolveVideoFileName(object)) ? group.outro : group.intro
			typeBucket.push(start + duration)
			playableByStart.set(start, group)
		}
		// An outro holds its last frame on the shared player beyond its own end —
		// once it starts, no later-starting intro can ever win the picture, so a
		// hidden intro must not extend the clock either.
		const outroStarts = [...playableByStart.entries()]
			.filter(([, group]) => group.outro.length)
			.map(([start]) => start)
		const firstOutroStart = outroStarts.length ? Math.min(...outroStarts) : Number.POSITIVE_INFINITY
		const candidateEnds: number[] = []
		for (const [start, group] of playableByStart) {
			if (group.outro.length) candidateEnds.push(...group.outro)
			else if (start < firstOutroStart) candidateEnds.push(...group.intro)
		}
		return candidateEnds.length ? Math.max(...candidateEnds) : undefined
	})()
	const introDurationMs = part.payload.duration > 0 ? part.payload.duration : clipDerivedDurationMs
	pieces.push(bgMusicPiece ?? createIntroBackgroundMusicMutePiece(config, part.payload.externalId, introDurationMs))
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
