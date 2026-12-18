import { BlueprintResultPart, IBlueprintPiece, PieceLifespan, TSR } from '@sofie-automation/blueprints-integration'

import { PartContext } from '../../../common/context.js'
import { literal, stripExtension } from '../../../common/util.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { SisyfosLayers } from '../../studio/layers.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { PartProps, VOProps } from '../definitions/index.js'
import { getAudioObjectOnLayer } from '../helpers/audio.js'
import { autoNextFromRe } from '../helpers/autoNext.js'
import { createVmixMicRampDownTimelineObjects, getHostForceMuteChannels } from '../helpers/backgroundMusic.js'
import {
	getClipPlayerInput,
	getEditorialClipCasparLayer,
	parseClipVolume,
	parseLayeredVideosFromObjects,
	resolveClipPlayback,
} from '../helpers/clips.js'
import { parseConfig } from '../helpers/config.js'
import { parseGraphicsFromObjects } from '../helpers/graphics.js'
import { createMediaFileExpectedPackage } from '../helpers/mediaPackages.js'
import { finalizeHypercomposedPart, LookSlot } from '../helpers/pgmLook.js'
import { createScriptPiece } from '../helpers/script.js'
import { createVMixTimelineObjects } from '../helpers/visionMixer.js'

/** SJV/ŠPORT SYN bed level — ILU-style quiet (RE 10% loudness → tapered Caspar amplitude). */
const SJV_SPORT_BED_VOLUME = parseClipVolume(0.1)

/** Generate a VO part — voice-over clip on the look clip layer with muted camera audio. */
export function generateVOPart(
	context: PartContext,
	part: PartProps<VOProps>,
	lookSlot: LookSlot = 'B',
	previousLookSlot?: LookSlot,
	previousPartHadWeather: boolean = false,
	iluZaverOnAir: boolean = false,
	/** SJV/ŠPORT: the SYN is a muted video bed under a live moderator read — never duck the mic. */
	micStaysLive: boolean = false
): BlueprintResultPart {
	const config = parseConfig(context).studio
	const visionMixerInput = getClipPlayerInput(config)
	const playback = resolveClipPlayback(part.payload.clipProps)

	const timelineObjects: TimelineBlueprintExt[] = [
		...createVMixTimelineObjects(visionMixerInput?.input || 0, config.casparcgLatency),

		literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
			id: '',
			enable: { start: 0 },
			layer: getEditorialClipCasparLayer(config),
			content: {
				deviceType: TSR.DeviceType.CASPARCG,
				type: TSR.TimelineContentTypeCasparCg.MEDIA,

				file: stripExtension(part.payload.clipProps.fileName),
				...(playback.seekMs > 0 ? { seek: playback.seekMs } : {}),
				// Hold last frame if the clip is shorter than the part — never blank.
				loop: false,
				mixer: {
					// SJV/ŠPORT: the clip is a quiet ILU-style bed under the live read —
					// never louder than the bed level, quieter payload values still win.
					volume: micStaysLive ? Math.min(playback.volume, SJV_SPORT_BED_VOLUME) : playback.volume,
				},
			},
			priority: 1,
		}),
	]

	// Mic is an input under SYN — keep Host ForceMuted for the Take (Guest stays open).
	// SJV/ŠPORT SYNs ride a muted ILU bed under a live read — the mic must stay up.
	const hostMutes = micStaysLive ? [] : getHostForceMuteChannels(config)
	if (hostMutes.length > 0) {
		timelineObjects.push(getAudioObjectOnLayer(config, SisyfosLayers.ForceMute, hostMutes))
	}
	// Mic ramp lives on its own piece below — the clip piece earns look-media
	// postroll, which would hold the mic at 0 past the SYN part boundary.

	const cameraPiece: IBlueprintPiece = {
		// No piece.enable.duration — ending the piece CLEARs Caspar even with loop:false.
		// Hold last frame through the part (ILU-style); sourceDuration stays on content for UI.
		enable: {
			start: 0,
		},
		externalId: part.payload.externalId,
		name: part.payload.clipProps.fileName,
		lifespan: PieceLifespan.WithinPart,
		sourceLayerId: SourceLayer.VO,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.VO),

		content: {
			fileName: part.payload.clipProps.fileName,

			timelineObjects,

			sourceDuration: playback.sourceDurationMs,
			seek: playback.seekMs > 0 ? playback.seekMs : undefined,
		},

		expectedPackages: [
			createMediaFileExpectedPackage(context, part.payload.clipProps.fileName, [
				getEditorialClipCasparLayer(config),
			]),
		],
	}

	const pieces = [cameraPiece]
	if (!micStaysLive) {
		// vMix mic ramps down micRampDelayMs into the SYN — never an abrupt mute.
		// WithinPart with no look-compose media → no postroll; the baseline
		// volume-100 object restores the mic exactly at the part boundary.
		pieces.push(
			literal<IBlueprintPiece>({
				enable: { start: 0 },
				externalId: `${part.payload.externalId}_vmix_mic_ramp`,
				name: 'VMix mic ramp (SYN)',
				lifespan: PieceLifespan.WithinPart,
				sourceLayerId: SourceLayer.VmixMicRamp,
				outputLayerId: getOutputLayerForSourceLayer(SourceLayer.VmixMicRamp),
				content: {
					timelineObjects: createVmixMicRampDownTimelineObjects(config, 0, 1),
				},
				expectedPackages: [],
			})
		)
	}
	const scriptPiece = createScriptPiece(part.payload.script, part.payload.externalId)
	if (scriptPiece) pieces.push(scriptPiece)

	const graphics = parseGraphicsFromObjects(config, part.objects, context)
	if (graphics.pieces) pieces.push(...graphics.pieces)

	const layeredVideos = parseLayeredVideosFromObjects(context, config, part.objects, micStaysLive)
	if (layeredVideos.length) pieces.push(...layeredVideos)

	const expectedDuration = part.payload.duration > 0 ? part.payload.duration : playback.durationMs
	const result: BlueprintResultPart = {
		part: {
			externalId: part.payload.externalId,
			title: part.payload.name,

			expectedDuration,
			autoNext: autoNextFromRe(part.payload, expectedDuration),
		},
		pieces,
		adLibPieces: [...graphics.adLibPieces],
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
