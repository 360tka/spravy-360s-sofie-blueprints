import { BlueprintResultPart, IBlueprintPiece, PieceLifespan } from '@sofie-automation/blueprints-integration'

import { PartContext } from '../../../common/context.js'
import { ObjectType, StudioGuestObject } from '../../../common/definitions/objects.js'
import { literal } from '../../../common/util.js'
import {
	PGM_DOUBLEBOX_CAMERA_FILL,
	PGM_FULLSCREEN_CAMERA_FILL,
} from '../../studio/applyConfig/mappings/casparcgLayers.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { AudioSourceType, StudioConfig } from '../../studio/helpers/config.js'
import { CasparCGLayers, SisyfosLayers } from '../../studio/layers.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { CameraProps, PartProps } from '../definitions/index.js'
import { getAudioObjectOnLayer, getAudioPrimaryObject } from '../helpers/audio.js'
import { autoNextFromRe } from '../helpers/autoNext.js'
import { parseClipsFromObjects, parseLayeredVideosFromObjects } from '../helpers/clips.js'
import { parseConfig } from '../helpers/config.js'
import { CountupRevealClaim, createCountupRevealPiece } from '../helpers/countupReveal.js'
import { createDoubleBoxLoopPiece } from '../helpers/doubleboxLoop.js'
import { createFullBgLoopPiece } from '../helpers/fullBgLoop.js'
import { parseGraphicsFromObjects, partHasHeadlineIlu } from '../helpers/graphics.js'
import { createHeadlineSfxPiece } from '../helpers/headlineSfx.js'
import { createLedPodHeadlineClearPiece } from '../helpers/ledPodHeadline.js'
import {
	createLookCameraTimelineContent,
	createVMixLookCameraTimelineObjects,
	getPgmCameraProducer,
	PgmCameraTimelineContent,
} from '../helpers/pgmCamera.js'
import { finalizeHypercomposedPart, isDoubleBoxLook, LookSlot } from '../helpers/pgmLook.js'
import { createScriptPiece } from '../helpers/script.js'
import { getSourceInfoFromRaw } from '../helpers/sources.js'
import { createVisionMixerObjects, usesVmixProgram } from '../helpers/visionMixer.js'

/** True when this camera part should compose under the DoubleBox frame (not fullscreen). */
export function partUsesDoubleBoxCamera(part: PartProps<CameraProps>): boolean {
	return isDoubleBoxLook(part.rawType, part.objects)
}

/**
 * Look-CAM objects for a Camera part: on vMix studios this is the look-input camera
 * layer (plus the NDI feed layer) on `lookSlot`; on ATEM/Caspar it is the
 * `pgmCameraProducer` route with the mode's FILL.
 */
export function createPgmCameraTimelineObjects(
	config: StudioConfig,
	mode: 'fullscreen' | 'doublebox',
	lookSlot: LookSlot = 'A'
): TimelineBlueprintExt[] {
	const mixer =
		mode === 'fullscreen'
			? { fill: { ...PGM_FULLSCREEN_CAMERA_FILL }, opacity: 1 }
			: {
					// Cam sits under ILU (z-order) + db_loop cutouts; opacity restores the hidden rehearsal prewarm.
					fill: { ...PGM_DOUBLEBOX_CAMERA_FILL },
					opacity: 1,
				}
	if (usesVmixProgram(config)) return createVMixLookCameraTimelineObjects(config, mixer.fill, undefined, lookSlot)

	const producer = getPgmCameraProducer(config)
	if (!producer) return []

	return [
		literal<TimelineBlueprintExt<PgmCameraTimelineContent>>({
			id: '',
			enable: { start: 0 },
			layer: CasparCGLayers.CasparCGPgmCamera,
			priority: 1,
			content: createLookCameraTimelineContent(config, producer, mixer),
		}),
	]
}

/** Generate a CAM part — fullscreen or DoubleBox look camera (+guest overlay) on the claimed slot. */
export function generateCameraPart(
	context: PartContext,
	part: PartProps<CameraProps>,
	countupRevealClaim: CountupRevealClaim,
	lookSlot: LookSlot = 'A',
	previousLookSlot?: LookSlot,
	previousPartHadWeather: boolean = false,
	iluZaverOnAir: boolean = false,
	headlineSfxDelayMs?: number
): BlueprintResultPart {
	const config = parseConfig(context).studio
	const sourceInfo = getSourceInfoFromRaw(config, part.payload.input)
	const doubleBox = partUsesDoubleBoxCamera(part)

	const audioTlObj = getAudioPrimaryObject(config, [{ type: AudioSourceType.Host, index: 0 }]) // todo: all hosts?

	const cameraPiece: IBlueprintPiece = {
		enable: {
			start: 0,
		},
		externalId: part.payload.externalId,
		name: `Cam ${sourceInfo.id}`,
		lifespan: PieceLifespan.WithinPart,
		sourceLayerId: SourceLayer.Camera,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.Camera),
		content: {
			timelineObjects: [
				...createVisionMixerObjects(config, sourceInfo.input),
				...createPgmCameraTimelineObjects(config, doubleBox ? 'doublebox' : 'fullscreen', lookSlot),
				audioTlObj,
			],
		},
	}

	const pieces = [cameraPiece]
	const scriptPiece = createScriptPiece(part.payload.script, part.payload.externalId)
	if (scriptPiece) pieces.push(scriptPiece)

	const graphics = parseGraphicsFromObjects(config, part.objects, context)
	if (graphics.pieces) pieces.push(...graphics.pieces)

	const layeredVideos = parseLayeredVideosFromObjects(context, config, part.objects)
	if (layeredVideos.length) pieces.push(...layeredVideos)

	const clips = parseClipsFromObjects(context, config, part.objects)

	// Start the DoubleBox frame on first DoubleBox Take (not Intro) so headlines/MOD stay fullscreen.
	// Fullscreen cam gets companion bg_loop on the Full look clip layer (CSV: headlines / Privítanie).
	if (doubleBox) {
		pieces.push(createDoubleBoxLoopPiece(context, config, part.payload.externalId))
		if (!part.payload.float && !part.payload.skip && countupRevealClaim.claim(context.rundownId)) {
			pieces.push(createCountupRevealPiece(context, config, part.payload.externalId))
			// Drop baseline LED pod — headlines are over; countup owns PGM chrome now.
			pieces.push(createLedPodHeadlineClearPiece(part.payload.externalId))
		}
	} else if (config.casparcg.hypercomposed && !usesVmixProgram(config)) {
		// vMix look channels carry no bg_loop (weather keeps its own via wipe_pocasie).
		pieces.push(createFullBgLoopPiece(context, config, part.payload.externalId))
	}

	if (partHasHeadlineIlu(part.objects)) {
		pieces.push(createHeadlineSfxPiece(context, config, part.payload.externalId, headlineSfxDelayMs))
	}

	const guestObj = part.objects.find((p): p is StudioGuestObject => p.objectType === ObjectType.StudioGuest)
	if (guestObj) {
		pieces.push(addGuest(config, guestObj.attributes.count))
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

function addGuest(config: StudioConfig, count: number): IBlueprintPiece {
	const guests: { type: AudioSourceType.Guest; index: number }[] = []
	for (let i = 0; i < count; i++) guests.push({ type: AudioSourceType.Guest, index: i })
	const audioTlObj = getAudioObjectOnLayer(config, SisyfosLayers.Guests, guests)

	return literal<IBlueprintPiece>({
		enable: {
			start: 0,
		},
		externalId: '-',
		name: `Guest ${count}`,
		lifespan: PieceLifespan.OutOnSegmentEnd,
		sourceLayerId: SourceLayer.StudioGuests,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.StudioGuests),
		content: {
			timelineObjects: [audioTlObj],
		},
	})
}
