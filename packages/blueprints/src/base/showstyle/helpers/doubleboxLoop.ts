import { IBlueprintPiece, ICommonContext, PieceLifespan, TSR } from '@sofie-automation/blueprints-integration'

import { literal } from '../../../common/util.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { StudioConfig } from '../../studio/helpers/config.js'
import { CasparCGLayers } from '../../studio/layers.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { createMediaFileExpectedPackage } from './mediaPackages.js'

/** Caspar PLAY path for the DoubleBox compositing frame (alpha loop; bg_loop baked in).
 * Production file may be named `dp_loop.mov` — place/rename as `loops/db_loop` under media-path
 * (or symlink). Studio override can be added later if hosts keep both names.
 */
export const DOUBLEBOX_LOOP_FILE = 'loops/db_loop'

/**
 * Create a piece that plays the DoubleBox compositing frame on BG A layer 118.
 * OutOnSegmentEnd keeps `loops/db_loop` up for DB→SYN→DB inside a tema, then drops it
 * when the segment ends — so SJV / ŠPORT / Počasie / ZAVER+AVIZO never keep a stray
 * DoubleBox frame on the look channel (OutOnRundownEnd left it alive under Full looks for the rest
 * of the rundown). Next DoubleBox Take PLAYs a fresh piece; preroll LOADBGs the frame.
 * Headlines / post-intro MOD are fullscreen cam — they never call this helper.
 *
 * Not a standalone editorial element: the frame is intentionally part of the DoubleBox
 * part type (injected by the Camera / GFX adapters whenever the part is a DoubleBox),
 * so it appears and disappears with that part type, not with a Rundown Editor piece.
 */
export function createDoubleBoxLoopPiece(
	context: ICommonContext,
	config: StudioConfig,
	partExternalId: string
): IBlueprintPiece {
	return literal<IBlueprintPiece>({
		enable: {
			start: 0,
		},
		externalId: `${partExternalId}_db_loop`,
		name: 'DoubleBox frame',
		lifespan: PieceLifespan.OutOnSegmentEnd,
		sourceLayerId: SourceLayer.PgmDoubleBoxLoop,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.PgmDoubleBoxLoop),
		content: {
			fileName: DOUBLEBOX_LOOP_FILE,
			timelineObjects: [
				literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
					id: '',
					enable: { start: 0 },
					layer: CasparCGLayers.CasparCGPgmDoubleBoxLoop,
					priority: 1,
					content: {
						deviceType: TSR.DeviceType.CASPARCG,
						type: TSR.TimelineContentTypeCasparCg.MEDIA,
						file: DOUBLEBOX_LOOP_FILE,
						loop: true,
					},
				}),
			],
		},
		expectedPackages: [
			createMediaFileExpectedPackage(context, DOUBLEBOX_LOOP_FILE, [CasparCGLayers.CasparCGPgmDoubleBoxLoop], {
				includeSideEffects: true,
			}),
		],
		prerollDuration: config.casparcgLatency,
	})
}

/**
 * vMix: hidden opacity-0 `loops/db_loop` on the part's own slot at start 0.
 * Emitted by generateParts on every look-bearing part of a segment with no
 * DoubleBox-frame piece so the phase-locked baseline loop is never revealed
 * (and a keepalive'd opacity-1 object from an earlier segment cannot win).
 */
export function createVmixDbLoopOpacityZeroObject(
	dbLoopLayer: CasparCGLayers
): TimelineBlueprintExt<TSR.TimelineContentCCGMedia> {
	return literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
		id: '',
		enable: { start: 0 },
		layer: dbLoopLayer,
		priority: 1,
		content: {
			deviceType: TSR.DeviceType.CASPARCG,
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: DOUBLEBOX_LOOP_FILE,
			loop: true,
			mixer: { opacity: 0 },
		},
	})
}
