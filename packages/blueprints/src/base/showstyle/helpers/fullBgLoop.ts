import { IBlueprintPiece, ICommonContext, PieceLifespan, TSR } from '@sofie-automation/blueprints-integration'

import { literal } from '../../../common/util.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { StudioConfig } from '../../studio/helpers/config.js'
import { CasparCGLayers } from '../../studio/layers.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { DEFAULT_BG_LOOP_FILE } from './clips.js'
import { createMediaFileExpectedPackage } from './mediaPackages.js'

/** Same media as the editorial LED `bg-loop` piece (`DEFAULT_BG_LOOP_FILE`). */
export const FULL_BG_LOOP_FILE = DEFAULT_BG_LOOP_FILE

/**
 * Look companion `loops/bg_loop` on the dedicated bg_loop layer (110), under SYN clips
 * (111) and CAM (115). Uses {@link CasparCGLayers.CasparCGLookBgLoop} so
 * {@link remapLookLayers} sends it to LookBgLoopB on Full.
 *
 * Not a standalone element: it is injected only for the weather look
 * (`wipe_pocasie`, see pgmLook.ts), i.e. driven by the editorial weather wipe
 * piece. It restores the weather map's bg_loop underlay that the look clear
 * EMPTY would otherwise remove; it never airs outside that look.
 * WithinPart, so it re-asserts under weather / headlines when a higher-priority EMPTY would otherwise win.
 */
export function createFullBgLoopPiece(
	context: ICommonContext,
	config: StudioConfig,
	partExternalId: string
): IBlueprintPiece {
	return literal<IBlueprintPiece>({
		enable: {
			start: 0,
		},
		externalId: `${partExternalId}_full_bg_loop`,
		name: 'Full bg_loop',
		lifespan: PieceLifespan.WithinPart,
		sourceLayerId: SourceLayer.FullBgLoop,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.FullBgLoop),
		content: {
			fileName: FULL_BG_LOOP_FILE,
			timelineObjects: [
				literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
					id: '',
					enable: { start: 0 },
					layer: CasparCGLayers.CasparCGLookBgLoop,
					priority: 1,
					content: {
						deviceType: TSR.DeviceType.CASPARCG,
						type: TSR.TimelineContentTypeCasparCg.MEDIA,
						file: FULL_BG_LOOP_FILE,
						loop: true,
					},
				}),
			],
		},
		expectedPackages: [
			createMediaFileExpectedPackage(context, FULL_BG_LOOP_FILE, [CasparCGLayers.CasparCGLookBgLoop], {
				includeSideEffects: true,
			}),
		],
		prerollDuration: config.casparcgLatency,
	})
}
