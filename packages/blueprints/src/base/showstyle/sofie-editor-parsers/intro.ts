import { EditorIngestPart } from '../../../code-copy/rundown-editor/index.js'
import { ObjectType, SomeObject, VideoObject } from '../../../common/definitions/objects.js'
import { t } from '../../../common/util.js'
import { IntroProps, InvalidProps, PartProps, PartType } from '../definitions/index.js'
import {
	hasEditorialLayeredFileName,
	isLayeredVideoObject,
	isOutroVideoObject,
	parseClipEditorProps,
} from '../helpers/clips.js'
import { parseBaseProps } from './base.js'
import { createInvalidProps } from './invalid.js'

function isEffectsOverlayVideo(piece: VideoObject): boolean {
	return piece.attributes?.playLayer === 'effects'
}

/**
 * Find the intro overlay video for an Intro (or recovered GFX) part.
 * Prefers an explicit `playLayer: effects` piece; falls back to a plain (non-layered)
 * video so a GFX part that only has a clip still becomes an overlay intro.
 * Never treats wipe / bg-loop as the intro overlay.
 */
function preferFilledCopy(videos: VideoObject[]): VideoObject | undefined {
	// Copied preset parts can carry a blank seeded duplicate before the filled copy.
	// Editorial copies first on the same provenance rule as the layered dedupe —
	// a blank outro copy default-filled by ingest still resolves, so resolution
	// order alone would feed the seeded copy's timing into the part. Only a
	// resolvable copy may win: an unusable candidate must never veto the fallback
	// groups (a blank intro placeholder must not invalidate a playable outro).
	return (
		videos.find((video) => hasEditorialLayeredFileName(video) && parseClipEditorProps(video) !== undefined) ??
		videos.find((video) => parseClipEditorProps(video) !== undefined)
	)
}

export function findIntroOverlayVideo(ingestPart: EditorIngestPart): VideoObject | undefined {
	const videos = ingestPart.pieces.filter((p): p is VideoObject => (p.objectType as ObjectType) === ObjectType.Video)
	// Classification matches the rest of the pipeline: preserved piece type first,
	// filename fallback for legacy untyped objects — an untyped `assets/outro`
	// must not end up in the intro group.
	const nonOutroEffects = videos.filter((video) => isEffectsOverlayVideo(video) && !isOutroVideoObject(video))
	const outroEffects = videos.filter((video) => isEffectsOverlayVideo(video) && isOutroVideoObject(video))
	const plain = videos.filter((video) => !isLayeredVideoObject(video))
	// Outro parts route through this same parser by design — their own cue leads.
	// For Intro parts the outro is never the overlay, but stays as a fallback.
	// (Same routing order as the part-type dispatch: /outro/ before /intro/.)
	const effectsGroups = /outro/i.test(ingestPart.type ?? '')
		? [outroEffects, nonOutroEffects]
		: [nonOutroEffects, outroEffects]
	for (const group of [...effectsGroups, plain]) {
		const copy = preferFilledCopy(group)
		if (copy) return copy
	}
	// Nothing resolvable — hand the parser the first candidate so it can report
	// the missing file name against a real object.
	return nonOutroEffects[0] ?? outroEffects[0] ?? plain[0]
}

export function parseIntro(ingestPart: EditorIngestPart): PartProps<IntroProps | InvalidProps> {
	const introVideo = findIntroOverlayVideo(ingestPart)
	if (!introVideo) {
		return createInvalidProps(
			t('No intro overlay video. Add an Intro piece (plays on top of everything).'),
			ingestPart
		)
	}

	// Ensure timeline routing when recovering a plain video on a GFX part.
	// Do not overwrite wipe / bg-loop playLayer (those are never selected above).
	if (!isEffectsOverlayVideo(introVideo)) {
		introVideo.attributes = {
			...introVideo.attributes,
			playLayer: 'effects',
		}
	}

	const clipProps = parseClipEditorProps(introVideo)
	if (!clipProps) {
		return createInvalidProps(t('Intro overlay video is missing file name'), ingestPart)
	}

	return {
		type: PartType.Intro,
		rawType: ingestPart.type,
		rawTitle: ingestPart.name,
		objects: ingestPart.pieces as SomeObject[],
		payload: {
			...parseBaseProps(ingestPart),
			clipProps,
		},
	}
}
