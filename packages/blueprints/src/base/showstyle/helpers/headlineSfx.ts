import { IBlueprintPiece, ICommonContext, PieceLifespan, TSR } from '@sofie-automation/blueprints-integration'

import { literal } from '../../../common/util.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { StudioConfig } from '../../studio/helpers/config.js'
import { CasparCGLayers } from '../../studio/layers.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { createMediaFileExpectedPackage, toCasparPlayPath } from './mediaPackages.js'

/** Caspar PLAY path (no extension) — disk: `sofie-demo-media/assets/headline_sfx.wav`. */
export const HEADLINE_SFX_FILE = 'assets/headline_sfx'
/** Package Manager path must include the real `.wav` (extensionless assets/* default to `.mov`). */
const HEADLINE_SFX_PACKAGE_FILE = 'assets/headline_sfx.wav'

/**
 * How long the sting occupies the audio-bed layers.
 * Must end so baseline `loops/bg_music_*` can resume — a WithinPart object with
 * `loop:false` and no duration keeps the layer silent after the wav ends and
 * blocks the kolíska bed until the next Take.
 */
export const HEADLINE_SFX_DURATION_MS = 2500

/** Take-relative delay for the first headline Take's sting (the show is still settling). */
export const HEADLINE_SFX_FIRST_DELAY_MS = 400
/** Take-relative delay for every later headline Take's sting. */
export const HEADLINE_SFX_NEXT_DELAY_MS = 300

/**
 * Studio `audioLevels.headlineSfxVolume` (0–1 Caspar mixer). Defaults to 0.5
 * (the sting rides the clean-GFX feed into vMix and reads loud).
 */
export function getHeadlineSfxVolume(config: StudioConfig): number {
	const raw = config.audioLevels?.headlineSfxVolume
	if (typeof raw === 'number' && Number.isFinite(raw)) {
		return Math.min(1, Math.max(0, raw))
	}
	return 0.5
}

/**
 * One-shot SFX under each headline Take (PGM + LED audio beds).
 * WithinPart so each of the three HEADLINE parts fires a fresh PLAY.
 * Timeline enable is short so the bed layers fall back to baseline after the sting.
 */
export function createHeadlineSfxPiece(
	context: ICommonContext,
	config: StudioConfig,
	partExternalId: string,
	delayMs: number = HEADLINE_SFX_NEXT_DELAY_MS
): IBlueprintPiece {
	const file = toCasparPlayPath(HEADLINE_SFX_FILE)
	const timelineObjects: TimelineBlueprintExt<TSR.TimelineContentCCGMedia>[] = [
		CasparCGLayers.CasparCGAudioBedPgm,
		CasparCGLayers.CasparCGAudioBed,
	].map((layer) =>
		literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
			id: '',
			enable: { start: delayMs, duration: HEADLINE_SFX_DURATION_MS },
			layer,
			priority: 2,
			content: {
				deviceType: TSR.DeviceType.CASPARCG,
				type: TSR.TimelineContentTypeCasparCg.MEDIA,
				file,
				loop: false,
				mixer: { volume: getHeadlineSfxVolume(config) },
			},
		})
	)

	return literal<IBlueprintPiece>({
		enable: { start: 0, duration: delayMs + HEADLINE_SFX_DURATION_MS },
		externalId: `${partExternalId}_headline_sfx`,
		name: 'Headline SFX',
		lifespan: PieceLifespan.WithinPart,
		sourceLayerId: SourceLayer.BgMusicFx,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.BgMusicFx),
		content: {
			fileName: HEADLINE_SFX_FILE,
			ignoreMediaObjectStatus: true,
			timelineObjects,
		},
		expectedPackages: [
			createMediaFileExpectedPackage(
				context,
				HEADLINE_SFX_PACKAGE_FILE,
				[CasparCGLayers.CasparCGAudioBedPgm, CasparCGLayers.CasparCGAudioBed],
				{ includeSideEffects: false }
			),
		],
		prerollDuration: config.casparcgLatency,
	})
}
