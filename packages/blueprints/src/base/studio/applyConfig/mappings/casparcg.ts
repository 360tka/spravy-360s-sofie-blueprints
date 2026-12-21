import { BlueprintMapping, BlueprintMappings, LookaheadMode, TSR } from '@sofie-automation/blueprints-integration'

import { literal } from '../../../../common/util.js'
import { BlueprintConfig } from '../../helpers/config.js'
import { CasparCGLayers } from '../../layers.js'
import { BgChannelLayers, DEBUG_CHANNEL_LABEL_LAYER, LedChannelLayers, PgmChannelLayers } from './casparcgLayers.js'

export interface HypercomposedChannelMap {
	ledChannel: number
	pgmChannel: number
	bgChannelA: number
	bgChannelB: number
}

/** Pick `preferred` channel or the next free one above it; marks the choice used. */
function nextFreeChannel(preferred: number, used: Set<number>): number {
	let channel = Number.isFinite(preferred) && preferred >= 1 ? Math.floor(preferred) : 1
	while (used.has(channel)) {
		channel++
	}
	used.add(channel)
	return channel
}

/** Resolve the four Caspar channel numbers (LED / clean-GFX PGM / BG A / BG B), de-conflicting clashes. */
export function getHypercomposedChannels(config: BlueprintConfig): HypercomposedChannelMap {
	const hypercomposed = config.studio.casparcg.hypercomposed
	const used = new Set<number>()

	// vMix layout defaults: LED 1, look A 2, look B 3, clean-GFX (pgm) 4.
	// Allocation order keeps the historical priority (LED, PGM, A, B) for de-confliction.
	const ledChannel = nextFreeChannel(hypercomposed?.ledChannel ?? 1, used)
	const pgmChannel = nextFreeChannel(hypercomposed?.pgmChannel ?? 4, used)
	const bgChannelA = nextFreeChannel(hypercomposed?.bgChannelA ?? 2, used)
	const bgChannelB = nextFreeChannel(hypercomposed?.bgChannelB ?? 3, used)
	return { ledChannel, pgmChannel, bgChannelA, bgChannelB }
}

/** Plain Caspar layer mapping (channel/layer + lookahead mode). */
function casparLayerMapping(
	channel: number,
	layer: number,
	lookahead: LookaheadMode = LookaheadMode.NONE
): BlueprintMapping<TSR.MappingCasparCGLayer> {
	return literal<BlueprintMapping<TSR.MappingCasparCGLayer>>({
		device: TSR.DeviceType.CASPARCG,
		deviceId: 'casparcg0',
		lookahead,
		options: {
			mappingType: TSR.MappingCasparCGType.Layer,
			channel,
			layer,
		},
	})
}

/**
 * Paused LOADBG while the part is Next (Sofie PRELOAD). `lookaheadDepth` 1 +
 * `lookaheadMaxSearchDistance` **1** scopes the search to the *immediate* next
 * PartInstance only — a deeper same-channel part can never arm the live layer's
 * background (the pre-#126 failure: PRELOAD LOADBG'd a one-or-more-takes-ahead
 * clip and `PLAY` promoted the wrong/still-loading producer under the wipe).
 * Lookahead media objects are always emitted paused (`auto:false`, keyframes
 * stripped) so the off-air channel holds a cue'd first frame; the Take's
 * `playing:true` keyframe is then a bare `PLAY` promote (no cold decode → no
 * `bg_loop` blink on ILU→SYN hard cuts), and even an early vMix cut lands on the
 * loaded frame instead of a still-loading layer.
 */
function casparPreloadMapping(channel: number, layer: number): BlueprintMapping<TSR.MappingCasparCGLayer> {
	return literal<BlueprintMapping<TSR.MappingCasparCGLayer>>({
		device: TSR.DeviceType.CASPARCG,
		deviceId: 'casparcg0',
		lookahead: LookaheadMode.PRELOAD,
		lookaheadDepth: 1,
		lookaheadMaxSearchDistance: 1,
		options: {
			mappingType: TSR.MappingCasparCGType.Layer,
			channel,
			layer,
		},
	})
}

/**
 * WHEN_CLEAR (distance 1): while the layer is empty — i.e. before the first Take —
 * the Next part's own editorial piece (headline `bg-loop` / `pod-headline`) is
 * LOADed paused on the live layer, so the LED is dressed from activation instead
 * of black. `bg-loop` is OutOnRundownEnd, so after the first Take 110 never clears.
 */
function casparWhenClearMapping(channel: number, layer: number): BlueprintMapping<TSR.MappingCasparCGLayer> {
	return { ...casparPreloadMapping(channel, layer), lookahead: LookaheadMode.WHEN_CLEAR }
}

/**
 * db_loop is phase-locked from baseline and only changes opacity — lookahead
 * NONE so a LOADBG'd copy can never be promoted (`PLAY x-118` restarts the loop).
 */
function lookDoubleBoxLoopMapping(channel: number): BlueprintMapping<TSR.MappingCasparCGLayer> {
	return casparLayerMapping(channel, BgChannelLayers.DoubleBoxLoop, LookaheadMode.NONE)
}

/** Slot-A look-channel layer mappings (bg_loop, clip, ILU, cam, db_loop, L3D). */
function lookStackMappings(
	channel: number,
	lowerThird: { channel: number; layer: number } = { channel, layer: BgChannelLayers.GraphicsLowerThird }
): Pick<
	BlueprintMappings,
	| CasparCGLayers.CasparCGLookBgLoop
	| CasparCGLayers.CasparCGClipPlayer2
	| CasparCGLayers.CasparCGPgmIluPlayer
	| CasparCGLayers.CasparCGPgmCamera
	| CasparCGLayers.CasparCGPgmDoubleBoxLoop
	| CasparCGLayers.CasparCGGraphicsInsideIlu
	| CasparCGLayers.CasparCGGraphicsPgmLowerThird
	| CasparCGLayers.CasparCGGraphicsPgmSource
> {
	// PRELOAD (distance 1) on compose media layers: the immediate next part LOADBGs
	// paused onto the idle look channel while Next, so a hard cut / stinger cut
	// promotes an armed frame instead of cold-decoding (bg_loop blink). bgLoop +
	// L3D stay NONE (sticky loop never hot-cues; template PRELOAD becomes CG UPDATE).
	return {
		[CasparCGLayers.CasparCGLookBgLoop]: casparLayerMapping(channel, BgChannelLayers.BgLoop, LookaheadMode.NONE),
		[CasparCGLayers.CasparCGClipPlayer2]: casparPreloadMapping(channel, BgChannelLayers.ClipPlayer),
		[CasparCGLayers.CasparCGPgmIluPlayer]: casparPreloadMapping(channel, BgChannelLayers.IluPlayer),
		[CasparCGLayers.CasparCGPgmCamera]: casparPreloadMapping(channel, BgChannelLayers.Camera),
		[CasparCGLayers.CasparCGPgmDoubleBoxLoop]: lookDoubleBoxLoopMapping(channel),
		[CasparCGLayers.CasparCGGraphicsInsideIlu]: casparLayerMapping(
			channel,
			BgChannelLayers.InsideIluGraphics,
			LookaheadMode.NONE
		),
		// NONE: PRELOAD of the next L3D on the same CEF layer becomes CG UPDATE
		// (text swap, no in/out animation). Takes must STOP then ADD instead.
		[CasparCGLayers.CasparCGGraphicsPgmLowerThird]: casparLayerMapping(
			lowerThird.channel,
			lowerThird.layer,
			LookaheadMode.NONE
		),
		[CasparCGLayers.CasparCGGraphicsPgmSource]: casparLayerMapping(
			channel,
			BgChannelLayers.GraphicsSource,
			LookaheadMode.NONE
		),
	}
}

/** Slot-B look-channel layer mappings — same stack as {@link lookStackMappings} on the B ids. */
function lookStackMappingsB(
	channel: number,
	lowerThird: { channel: number; layer: number } = { channel, layer: BgChannelLayers.GraphicsLowerThird }
): Pick<
	BlueprintMappings,
	| CasparCGLayers.CasparCGLookBgLoopB
	| CasparCGLayers.CasparCGClipPlayer2B
	| CasparCGLayers.CasparCGPgmIluPlayerB
	| CasparCGLayers.CasparCGPgmCameraB
	| CasparCGLayers.CasparCGPgmDoubleBoxLoopB
	| CasparCGLayers.CasparCGGraphicsInsideIluB
	| CasparCGLayers.CasparCGLookCalibFrame
	| CasparCGLayers.CasparCGGraphicsPgmLowerThirdB
	| CasparCGLayers.CasparCGGraphicsPgmSourceB
> {
	return {
		[CasparCGLayers.CasparCGLookBgLoopB]: casparLayerMapping(channel, BgChannelLayers.BgLoop, LookaheadMode.NONE),
		[CasparCGLayers.CasparCGClipPlayer2B]: casparPreloadMapping(channel, BgChannelLayers.ClipPlayer),
		[CasparCGLayers.CasparCGPgmIluPlayerB]: casparPreloadMapping(channel, BgChannelLayers.IluPlayer),
		[CasparCGLayers.CasparCGPgmCameraB]: casparPreloadMapping(channel, BgChannelLayers.Camera),
		[CasparCGLayers.CasparCGPgmDoubleBoxLoopB]: lookDoubleBoxLoopMapping(channel),
		[CasparCGLayers.CasparCGGraphicsInsideIluB]: casparLayerMapping(
			channel,
			BgChannelLayers.InsideIluGraphics,
			LookaheadMode.NONE
		),
		// Pre-first-Take calibration frame on BG B — spare layer so the per-part
		// OutOnRundownEnd EMPTY never fights show pieces on 118.
		[CasparCGLayers.CasparCGLookCalibFrame]: casparLayerMapping(
			channel,
			BgChannelLayers.CalibrationFrame,
			LookaheadMode.NONE
		),
		[CasparCGLayers.CasparCGGraphicsPgmLowerThirdB]: casparLayerMapping(
			lowerThird.channel,
			lowerThird.layer,
			LookaheadMode.NONE
		),
		[CasparCGLayers.CasparCGGraphicsPgmSourceB]: casparLayerMapping(
			channel,
			BgChannelLayers.GraphicsSource,
			LookaheadMode.NONE
		),
	}
}

/** All Caspar layer mappings for the studio (LED, clean-GFX PGM, look A/B). */
export function getCasparCGMappings(config: BlueprintConfig): BlueprintMappings {
	const { ledChannel, pgmChannel, bgChannelA, bgChannelB } = getHypercomposedChannels(config)
	// vMix switches program: the PGM channel carries clean GFX. Headline L3Ds stay
	// there; all other L3Ds ride their look feed so transitions remove them atomically.

	const mappings: BlueprintMappings = {
		[CasparCGLayers.CasparCGClipPlayer1]: casparWhenClearMapping(ledChannel, LedChannelLayers.ClipPlayer),
		[CasparCGLayers.CasparCGLedPodHeadline]: casparWhenClearMapping(ledChannel, LedChannelLayers.PodHeadline),
		[CasparCGLayers.CasparCGLedTestframe]: casparLayerMapping(ledChannel, LedChannelLayers.TestFrame),
		// PRELOAD (distance 1): while ZAVER+AVIZO is Next — i.e. from the moment the
		// weather GFX starts — `LOADBG 1-115` arms `gfx/ilu-zaver`'s media paused, so
		// the PLAY at the leave-weather cover cut is a hot promote (it previously
		// cold-started and landed after the wipe had already ended). Also pre-cues
		// headline ILUs on the same layer.
		[CasparCGLayers.CasparCGIluPlayer]: casparPreloadMapping(ledChannel, LedChannelLayers.IluPlayer),
		[CasparCGLayers.CasparCGGraphicsTicker]: casparLayerMapping(ledChannel, LedChannelLayers.GraphicsTicker),
		[CasparCGLayers.CasparCGGraphicsLowerThird]: casparLayerMapping(
			ledChannel,
			LedChannelLayers.GraphicsLowerThird
		),
		[CasparCGLayers.CasparCGGraphicsStrap]: casparLayerMapping(ledChannel, LedChannelLayers.GraphicsStrap),
		[CasparCGLayers.CasparCGAudioBed]: casparLayerMapping(ledChannel, LedChannelLayers.AudioBed),
		[CasparCGLayers.CasparCGAudioTick]: casparLayerMapping(ledChannel, LedChannelLayers.AudioTick),

		[CasparCGLayers.CasparCGPgmIntroPlayer]: casparLayerMapping(pgmChannel, PgmChannelLayers.IntroOverlay),
		[CasparCGLayers.CasparCGGraphicsLogo]: casparLayerMapping(pgmChannel, PgmChannelLayers.GraphicsLogo),
		[CasparCGLayers.CasparCGAudioBedPgm]: casparLayerMapping(pgmChannel, PgmChannelLayers.AudioBed),
		[CasparCGLayers.CasparCGAudioTickPgm]: casparLayerMapping(pgmChannel, PgmChannelLayers.AudioTick),

		...lookStackMappings(bgChannelA),
		...lookStackMappingsB(bgChannelB),
		[CasparCGLayers.CasparCGGraphicsHeadline]: casparLayerMapping(
			pgmChannel,
			PgmChannelLayers.GraphicsLowerThird,
			LookaheadMode.NONE
		),

		[CasparCGLayers.CasparCGDebugLabelLed]: casparLayerMapping(ledChannel, DEBUG_CHANNEL_LABEL_LAYER),
		[CasparCGLayers.CasparCGDebugLabelPgm]: casparLayerMapping(pgmChannel, DEBUG_CHANNEL_LABEL_LAYER),
		[CasparCGLayers.CasparCGDebugLabelDoubleBox]: casparLayerMapping(bgChannelA, DEBUG_CHANNEL_LABEL_LAYER),
		[CasparCGLayers.CasparCGDebugLabelFull]: casparLayerMapping(bgChannelB, DEBUG_CHANNEL_LABEL_LAYER),
	}

	return mappings
}
