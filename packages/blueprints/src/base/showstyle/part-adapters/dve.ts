import {
	BlueprintResultPart,
	IBlueprintPiece,
	IUserNotesContext,
	PieceLifespan,
	TSR,
} from '@sofie-automation/blueprints-integration'

import { VmixInputConfig } from '../../../$schemas/generated/main-studio-config.js'
import { PartContext } from '../../../common/context.js'
import { literal } from '../../../common/util.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { AudioSourceType, SourceType } from '../../studio/helpers/config.js'
import { VMixLayers } from '../../studio/layers.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { DVEProps, PartProps } from '../definitions/index.js'
import { getAudioPrimaryObject } from '../helpers/audio.js'
import { autoNextFromRe } from '../helpers/autoNext.js'
import { getClipPlayerInput, parseClipsFromObjects, parseLayeredVideosFromObjects } from '../helpers/clips.js'
import { parseConfig } from '../helpers/config.js'
import { dveLayoutToContent, parseSuperSourceLayout } from '../helpers/dve.js'
import { parseGraphicsFromObjects } from '../helpers/graphics.js'
import { createScriptPiece } from '../helpers/script.js'
import { getSourceInfoFromRaw } from '../helpers/sources.js'
import { createVMixTimelineObjects } from '../helpers/visionMixer.js'

const SUPER_SOURCE_LATENCY = 80

function createVMixMultiViewObject(boxes: TSR.SuperSourceBox[]): TimelineBlueprintExt<TSR.TimelineContentVMixInput> {
	return literal<TimelineBlueprintExt<TSR.TimelineContentVMixInput>>({
		id: '',
		enable: { start: 0 },
		priority: 1,
		layer: VMixLayers.VMixDVEMultiView,
		content: {
			deviceType: TSR.DeviceType.VMIX,
			type: TSR.TimelineContentTypeVMix.INPUT,
			overlays: {
				1: boxes[0]?.source ?? -1,
				2: boxes[1]?.source ?? -1,
			},
		},
	})
}

export function generateDVEPart(context: PartContext, part: PartProps<DVEProps>): BlueprintResultPart {
	const config = parseConfig(context).studio
	// const sourceInfo = getSourceInfoFromRaw(config, part.payload.input1)

	context.logDebug(JSON.stringify(part, null, 2))

	const layout = parseSuperSourceLayout(context, part.payload)
	const boxes: TSR.SuperSourceBox[] = part.payload.inputs.map((input, i) => {
		const source = 'fileName' in input ? getClipPlayerInput(config) : getSourceInfoFromRaw(config, input)
		return {
			...layout[i],
			source: source?.input || 0,
		}
	})

	const audioTlObj = getAudioPrimaryObject(
		config,
		part.payload.inputs
			.map((input) => {
				if ('fileName' in input) {
					return {
						type: AudioSourceType.Playback,
						index: 0, // whihc player?
					}
				} else if (input.type === SourceType.Camera) {
					return {
						type: AudioSourceType.Host, // all hosts?
						index: 0,
					}
				} else if (input.type === SourceType.Remote) {
					return {
						type: AudioSourceType.Remote,
						index: input.id - 1,
					}
				}
				return undefined
			})
			.filter<any>((p): p is any => p !== undefined)
	)

	const vmixDVEInput =
		Object.values<VmixInputConfig>(config.vmixSources).find((source) => source.type === SourceType.MultiView)
			?.input ?? -1
	const dvePieceTimelineObjects: TimelineBlueprintExt[] = [
		...createVMixTimelineObjects(vmixDVEInput, SUPER_SOURCE_LATENCY),
		audioTlObj,
		createVMixMultiViewObject(boxes),
	]

	const dvePiece: IBlueprintPiece = {
		enable: {
			start: 0,
		},
		externalId: part.payload.externalId,
		name: `DVE`, // TODO
		lifespan: PieceLifespan.WithinPart,
		sourceLayerId: SourceLayer.DVE,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.DVE),
		prerollDuration: SUPER_SOURCE_LATENCY,
		content: {
			...dveLayoutToContent(config, { boxes }, part.payload.inputs),
			timelineObjects: dvePieceTimelineObjects,
		},
	}

	const retainPieceTimelineObjects: TimelineBlueprintExt[] = [createVMixMultiViewObject(boxes)]

	/**
	 * this piece contains just the vMix Multiview layout and will
	 * stay on when you adlib a different primary to retain
	 * the layout
	 */
	const retainPiece: IBlueprintPiece = {
		enable: {
			start: 0,
		},
		externalId: part.payload.externalId,
		name: `DVE Retain`,
		lifespan: PieceLifespan.OutOnSegmentEnd,
		sourceLayerId: SourceLayer.DVE_RETAIN,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.DVE_RETAIN),
		prerollDuration: SUPER_SOURCE_LATENCY,
		content: {
			...dveLayoutToContent(config, { boxes }, part.payload.inputs),
			timelineObjects: retainPieceTimelineObjects,
		},
	}

	const pieces = [dvePiece, retainPiece]
	const scriptPiece = createScriptPiece(part.payload.script, part.payload.externalId)
	if (scriptPiece) pieces.push(scriptPiece)

	const graphics = parseGraphicsFromObjects(config, part.objects, context)
	if (graphics.pieces) pieces.push(...graphics.pieces)

	const layeredVideos = parseLayeredVideosFromObjects(context, config, part.objects)
	// The DVE part programs the multiview input directly (no look slot, no stinger), so a
	// wipe here would mute Host/Playback with no visual transition. Drop it (and its mutes).
	const nonWipeVideos = layeredVideos.filter((piece) => piece.sourceLayerId !== (SourceLayer.PgmWipe as string))
	if (nonWipeVideos.length !== layeredVideos.length) {
		;(context as Partial<IUserNotesContext>).notifyUserWarning?.(
			'Wipes on DVE parts are not supported under vMix (no stinger fires) — the wipe was ignored. Use a separate Take.'
		)
	}
	if (nonWipeVideos.length) pieces.push(...nonWipeVideos)

	const clips = parseClipsFromObjects(context, config, part.objects)
	const expectedDuration = part.payload.duration > 0 ? part.payload.duration : undefined

	return {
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
}
