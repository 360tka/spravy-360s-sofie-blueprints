import { BlueprintResultPart, IBlueprintPiece, PieceLifespan } from '@sofie-automation/blueprints-integration'

import { PartContext } from '../../../common/context.js'
import { ObjectType } from '../../../common/definitions/objects.js'
import { AudioSourceType } from '../../studio/helpers/config.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { PartProps, RemoteProps } from '../definitions/index.js'
import { getAudioPrimaryObject } from '../helpers/audio.js'
import { autoNextFromRe } from '../helpers/autoNext.js'
import { parseClipsFromObjects, parseLayeredVideosFromObjects } from '../helpers/clips.js'
import { parseConfig } from '../helpers/config.js'
import { parseGraphicsFromObjects } from '../helpers/graphics.js'
import { finalizeHypercomposedPart, LookSlot, partHasLookMedia } from '../helpers/pgmLook.js'
import { createScriptPiece } from '../helpers/script.js'
import { getSourceInfoFromRaw } from '../helpers/sources.js'
import { createVMixTimelineObjects } from '../helpers/visionMixer.js'
import { createPgmCameraTimelineObjects } from './camera.js'

/** Generate a REMOTE part — remote guest input peeked on the last claimed look slot. */
export function generateRemotePart(
	context: PartContext,
	part: PartProps<RemoteProps>,
	lookSlot: LookSlot = 'A',
	previousLookSlot?: LookSlot,
	previousPartHadWeather: boolean = false,
	iluZaverOnAir: boolean = false
): BlueprintResultPart {
	const config = parseConfig(context).studio
	const sourceInfo = getSourceInfoFromRaw(config, part.payload.input)

	const audioTlObj = getAudioPrimaryObject(config, [
		{ type: AudioSourceType.Remote, index: part.payload.input.id - 1 },
	]) // todo: all hosts?

	const cameraPiece: IBlueprintPiece = {
		enable: {
			start: 0,
		},
		externalId: part.payload.externalId,
		name: `Rem ${sourceInfo.id}`,
		lifespan: PieceLifespan.WithinPart,
		sourceLayerId: SourceLayer.Remote,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.Remote),
		content: {
			timelineObjects: [...createVMixTimelineObjects(sourceInfo.input), audioTlObj],
		},
	}

	const pieces = [cameraPiece]
	const scriptPiece = createScriptPiece(part.payload.script, part.payload.externalId)
	if (scriptPiece) pieces.push(scriptPiece)

	context.logDebug(
		'objects ' +
			JSON.stringify(
				part.objects.filter((o) => o.objectType === ObjectType.Graphic),
				undefined,
				4
			)
	)

	const graphics = parseGraphicsFromObjects(config, part.objects, context)
	if (graphics.pieces) pieces.push(...graphics.pieces)

	const layeredVideos = parseLayeredVideosFromObjects(context, config, part.objects)
	if (layeredVideos.length) pieces.push(...layeredVideos)

	const clips = parseClipsFromObjects(context, config, part.objects)

	// Look graphics (L3D / clip / ILU on the look channel) need the look input on PGM:
	// compose the guest input beneath them as look-input layer 1 instead of cutting
	// straight to the guest. Without look graphics the direct guest cut stays.
	if (sourceInfo.input > 0 && partHasLookMedia(pieces, lookSlot)) {
		cameraPiece.content.timelineObjects = [
			...(cameraPiece.content.timelineObjects ?? []),
			...createPgmCameraTimelineObjects(config, 'fullscreen', lookSlot, sourceInfo.input),
		]
	}

	const expectedDuration = part.payload.duration > 0 ? part.payload.duration : undefined
	const result: BlueprintResultPart = {
		part: {
			externalId: part.payload.externalId,
			title: part.payload.name,

			expectedDuration,
			autoNext: autoNextFromRe(part.payload, expectedDuration),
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
