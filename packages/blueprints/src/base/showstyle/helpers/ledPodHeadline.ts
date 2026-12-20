import { IBlueprintPiece, ICommonContext, PieceLifespan, TSR } from '@sofie-automation/blueprints-integration'

import { literal } from '../../../common/util.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { StudioConfig } from '../../studio/helpers/config.js'
import { CasparCGLayers } from '../../studio/layers.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { createMediaFileExpectedPackage, toCasparPlayPath } from './mediaPackages.js'

/** Caspar PLAY path for the LED headline pod underlay (PNG under ILU movs). */
export const LED_POD_HEADLINE_FILE = 'assets/pod_headline'

/** On-disk path for Package Manager (extension required; PLAY stays extensionless). */
export const LED_POD_HEADLINE_PACKAGE_FILE = 'assets/pod_headline.png'

/** The pod mixes out into the intro when the headlines segment ends. */
export const LED_POD_HEADLINE_FADE_OUT_MS = 1000

/**
 * Editorial `pod-headline` piece on LED layer 112 — above bg_loop (110), under ILU (115).
 * OutOnSegmentEnd carries it across the headline Takes; at the segment boundary Caspar
 * plays the MIX outTransition, so the pod disappears during the intro instead of
 * waiting for the first post-intro look.
 */
export function createLedPodHeadlinePiece(
	context: ICommonContext,
	config: StudioConfig,
	pieceExternalId: string,
	startMs: number = 0
): IBlueprintPiece {
	return literal<IBlueprintPiece>({
		enable: {
			start: startMs,
		},
		externalId: pieceExternalId,
		name: 'LED pod headline',
		lifespan: PieceLifespan.OutOnSegmentEnd,
		sourceLayerId: SourceLayer.LedPodHeadline,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.LedPodHeadline),
		content: {
			fileName: LED_POD_HEADLINE_FILE,
			ignoreMediaObjectStatus: true,
			timelineObjects: [
				literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
					id: '',
					enable: { start: 0 },
					layer: CasparCGLayers.CasparCGLedPodHeadline,
					priority: 1,
					content: {
						deviceType: TSR.DeviceType.CASPARCG,
						type: TSR.TimelineContentTypeCasparCg.MEDIA,
						file: toCasparPlayPath(LED_POD_HEADLINE_FILE),
						loop: true,
						transitions: {
							outTransition: {
								type: TSR.Transition.MIX,
								duration: LED_POD_HEADLINE_FADE_OUT_MS,
							},
						},
					},
				}),
			],
		},
		prerollDuration: config.casparcgLatency,
		expectedPackages: [
			createMediaFileExpectedPackage(context, LED_POD_HEADLINE_PACKAGE_FILE, [
				CasparCGLayers.CasparCGLedPodHeadline,
			]),
		],
	})
}
