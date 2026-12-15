import { TimelineObjClassesCore, TSR } from '@sofie-automation/blueprints-integration'

import { literal } from '../../../common/util.js'
import { getHypercomposedChannels } from '../../studio/applyConfig/mappings/casparcg.js'
import {
	PGM_DOUBLEBOX_CAMERA_FILL,
	PGM_FULLSCREEN_CAMERA_FILL,
} from '../../studio/applyConfig/mappings/casparcgLayers.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { StudioConfig } from '../../studio/helpers/config.js'
import { CasparCGLayers, VMixLayers } from '../../studio/layers.js'
import { getVmixCameraInput, getVmixLookFeedInput } from './visionMixer.js'

/** Caspar MEDIA or DeckLink INPUT — always derived from studio `pgmCameraProducer`. */
export type PgmCameraTimelineContent = TSR.TimelineContentCCGMedia | TSR.TimelineContentCCGInput

const DECKLINK_PRODUCER_RE = /^DECKLINK(?:\s+DEVICE)?\s+(\d+)(?:\s+FORMAT\s+(\S+))?$/i

/** True when the producer string is an ffmpeg capture URI (dshow / v4l2 / iec61883). */
function isLiveFfmpegProducer(producer: string): boolean {
	return /^dshow:\/\//i.test(producer) || /^v4l2:\/\//i.test(producer) || /^iec61883:\/\//i.test(producer)
}

/**
 * Parse studio config when it is Caspar DeckLink AMCP text.
 * Returns undefined for dshow:// and every other producer — never invents DeckLink.
 *
 * Accepts both `DECKLINK DEVICE N …` (Caspar docs) and `DECKLINK N …` (what
 * casparcg-connection's PlayDecklink serializer emits). Caspar's producer parser
 * treats them equivalently (`get_param(DEVICE)` or `params[1]`).
 */
export function parseDecklinkProducer(producer: string): { device: number; format?: string } | undefined {
	const match = DECKLINK_PRODUCER_RE.exec(producer.trim())
	if (!match) return undefined
	return {
		device: Number(match[1]),
		format: match[2],
	}
}

/** Map Caspar FORMAT tokens (e.g. 1080p5000) to TSR {@link TSR.ChannelFormat}. */
export function casparFormatToChannelFormat(format: string): TSR.ChannelFormat {
	const normalized = format.trim().toUpperCase()
	for (const value of Object.values<TSR.ChannelFormat>(TSR.ChannelFormat)) {
		if (typeof value === 'string' && value.toUpperCase() === normalized) {
			return value
		}
	}
	return TSR.ChannelFormat.INVALID
}

/** Prefer a known ChannelFormat; never emit FORMAT INVALID on air. */
export function resolveDecklinkDeviceFormat(format: string | undefined): TSR.ChannelFormat {
	if (!format) return TSR.ChannelFormat.HD_1080P5000
	const mapped = casparFormatToChannelFormat(format)
	return mapped === TSR.ChannelFormat.INVALID ? TSR.ChannelFormat.HD_1080P5000 : mapped
}

/** Exact studio `pgmCameraProducer` string (trimmed), or undefined if unset. */
export function getPgmCameraProducer(config: StudioConfig): string | undefined {
	const producer = config.casparcg.hypercomposed?.pgmCameraProducer?.trim()
	return producer || undefined
}

/** Optional libavfilter string forwarded to Caspar as VF (e.g. scale=1280:720). */
export function getPgmCameraVideoFilter(config: StudioConfig): string | undefined {
	const filter = config.casparcg.hypercomposed?.pgmCameraVideoFilter?.trim()
	return filter || undefined
}

/** True when the configured producer is a live capture (ffmpeg URI or DeckLink AMCP). */
export function isLivePgmCameraProducer(producer: string): boolean {
	return isLiveFfmpegProducer(producer) || parseDecklinkProducer(producer) !== undefined
}

/** Caspar channel that permanently holds live CAM (default **5**). */
export function getCamIngestChannel(config: StudioConfig): number {
	return getHypercomposedChannels({ studio: config }).camIngestChannel
}

/** MEDIA-only options (dshow/v4l2/etc.) — noStarttime avoids spurious SEEK on live URIs. */
export function getPgmCameraMediaContentOptions(
	config: StudioConfig,
	producer: string
): Pick<TSR.TimelineContentCCGMedia, 'noStarttime' | 'videoFilter'> {
	const options: Pick<TSR.TimelineContentCCGMedia, 'noStarttime' | 'videoFilter'> = {}

	if (isLiveFfmpegProducer(producer)) {
		options.noStarttime = true
	}

	const videoFilter = getPgmCameraVideoFilter(config)
	if (videoFilter) {
		options.videoFilter = videoFilter
	}

	return options
}

/**
 * Native producer content for the **ingest** channel only (channel 5 by default).
 * This is the sole timeline object allowed to open DeckLink / dshow.
 *
 * - `DECKLINK DEVICE N FORMAT …` → INPUT (PlayDecklink, unquoted).
 * - `dshow://…` / files → MEDIA with `file` = that exact string.
 */
export function createPgmCameraTimelineContent(
	config: StudioConfig,
	producer: string,
	mixer?: TSR.Mixer
): PgmCameraTimelineContent {
	const decklink = parseDecklinkProducer(producer)
	const videoFilter = getPgmCameraVideoFilter(config)

	if (decklink) {
		return {
			deviceType: TSR.DeviceType.CASPARCG,
			type: TSR.TimelineContentTypeCasparCg.INPUT,
			inputType: 'decklink',
			device: decklink.device,
			deviceFormat: resolveDecklinkDeviceFormat(decklink.format),
			...(mixer ? { mixer } : {}),
			...(videoFilter ? { videoFilter } : {}),
		}
	}

	return {
		deviceType: TSR.DeviceType.CASPARCG,
		type: TSR.TimelineContentTypeCasparCg.MEDIA,
		file: producer,
		...(mixer ? { mixer } : {}),
		...getPgmCameraMediaContentOptions(config, producer),
	}
}

/**
 * Look A/B camera layer content (BG 3/4 layer 115).
 *
 * Live producers → MEDIA `route://{camIngestChannel}` with the look FILL (DeckLink stays
 * open only on the ingest helper). File/still producers → play the file on the look layer.
 */
export function createLookCameraTimelineContent(
	config: StudioConfig,
	producer: string,
	mixer: TSR.Mixer
): PgmCameraTimelineContent {
	if (isLivePgmCameraProducer(producer)) {
		const channel = getCamIngestChannel(config)
		return {
			deviceType: TSR.DeviceType.CASPARCG,
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: `route://${channel}`,
			noStarttime: true,
			mixer,
		}
	}
	return createPgmCameraTimelineContent(config, producer, mixer)
}

/**
 * Keep live CAM open for the whole rundown on the ingest helper channel (default ch5).
 * Look pieces never PLAY DeckLink/dshow — they route from here. Change config, then Reset Rundown.
 */
export function createCameraIngestBaselineTimeline(
	config: StudioConfig
): TimelineBlueprintExt<PgmCameraTimelineContent> | undefined {
	if (!config.casparcg.hypercomposed) return undefined
	const producer = getPgmCameraProducer(config)
	if (!producer || !isLivePgmCameraProducer(producer)) return undefined

	return literal<TimelineBlueprintExt<PgmCameraTimelineContent>>({
		id: '',
		enable: { while: 1 },
		priority: 0,
		layer: CasparCGLayers.CasparCGPgmCameraIngest,
		content: createPgmCameraTimelineContent(config, producer),
	})
}

/**
 * Live CAM1 on DoubleBox look A (BG A / ch3 layer 115) from Activate — pre-warms
 * `route://5` so the first DoubleBox Take only RESUMEs. Full look uses
 * {@link createFullLookBaselineCameraTimeline}.
 */
export function createDoubleBoxBaselineCameraTimeline(
	config: StudioConfig
): TimelineBlueprintExt<PgmCameraTimelineContent> | undefined {
	if (!config.casparcg.hypercomposed) return undefined
	const producer = getPgmCameraProducer(config)
	if (!producer) return undefined

	// Live: route://ingest with DoubleBox FILL. File/still: play on look A directly.
	return literal<TimelineBlueprintExt<PgmCameraTimelineContent>>({
		id: '',
		enable: { while: 1 },
		priority: 0,
		layer: CasparCGLayers.CasparCGPgmCamera,
		content: createLookCameraTimelineContent(config, producer, {
			fill: { ...PGM_DOUBLEBOX_CAMERA_FILL },
		}),
	})
}

/**
 * Live CAM1 fullscreen on Full look (BG B / ch4 layer 115) for the whole rundown.
 * During rehearsal calibration it stays prewarmed at opacity 0 so the framed
 * calibration camera on layer 114 is visible; editorial cameras restore opacity 1.
 */
export function createFullLookBaselineCameraTimeline(
	config: StudioConfig
): TimelineBlueprintExt<PgmCameraTimelineContent>[] {
	if (!config.casparcg.hypercomposed) return []
	const producer = getPgmCameraProducer(config)
	if (!producer || !isLivePgmCameraProducer(producer)) return []

	return (
		[
			{ enable: { while: `.${TimelineObjClassesCore.RundownRehearsal}` }, opacity: 0 },
			{ enable: { while: `.${TimelineObjClassesCore.RundownActive}` }, opacity: 1 },
		] as const
	).map(({ enable, opacity }) =>
		literal<TimelineBlueprintExt<PgmCameraTimelineContent>>({
			id: '',
			enable,
			priority: 0,
			layer: CasparCGLayers.CasparCGPgmCameraB,
			content: createLookCameraTimelineContent(config, producer, {
				fill: { ...PGM_FULLSCREEN_CAMERA_FILL },
				opacity,
			}),
		})
	)
}

/**
 * Clear the look camera layer (115) so fullscreen editorial (SYN/VT) / weather underlay
 * on layer 110/116 is not covered by baseline `route://5` CAM (often black → audio-only).
 * Uses Caspar EMPTY; layer id is Look A (`CasparCGPgmCamera`) so {@link remapLookLayers}
 * sends it to Look B when needed.
 */
export function createLookCameraClearTimelineObject(): TimelineBlueprintExt<TSR.TimelineContentCCGMedia> {
	return literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
		id: '',
		enable: { start: 0 },
		layer: CasparCGLayers.CasparCGPgmCamera,
		priority: 1,
		content: {
			deviceType: TSR.DeviceType.CASPARCG,
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: 'EMPTY',
		},
	})
}

/** Caspar FILL (top-left origin, 0–1) → vMix layer zoom / pan (centre origin, ±2 = one screen). */
export function vmixLayerTransformFromFill(fill: TSR.Mixer['fill']): Pick<TSR.VMixLayer, 'zoom' | 'panX' | 'panY'> {
	const { x, y, xScale } = fill && 'xScale' in fill ? fill : { x: 0, y: 0, xScale: 1 }
	return {
		zoom: xScale,
		panX: 2 * (x + xScale / 2 - 0.5),
		panY: 2 * (0.5 - (y + xScale / 2)),
	}
}

/**
 * vMix studios: vMix owns the live camera. Look CAM is layer 1 of the look's vMix input,
 * placed from the Caspar FILL. The look bg_loop layers are unused on vMix (the Caspar
 * look channels carry no bg_loop baseline).
 * With `lookAFeedInput`/`lookBFeedInput` set, the NDI look feed goes on layer 2 ABOVE the
 * camera (the look input is a composite/virtual input in vMix) — graphics key over the
 * camera through the transparent cutout. Without it the camera layers on top of the feed
 * (legacy mode). Emits on the slot's layer directly (remap-safe: B ids are not in A→B).
 * `vmixProgram.cameraInput <= 0` disables the look camera entirely (empty objects, panes
 * keep `bg_loop` — see {@link hideLookBgLoopUnderDoubleBox}).
 */
export function createVMixLookCameraTimelineObjects(
	config: StudioConfig,
	fill: TSR.Mixer['fill'],
	base: Pick<TimelineBlueprintExt, 'enable' | 'priority'> = { enable: { start: 0 }, priority: 1 },
	slot: 'A' | 'B' = 'A'
): TimelineBlueprintExt[] {
	const cameraInput = getVmixCameraInput(config)
	if (cameraInput <= 0) return []
	const feedInput = getVmixLookFeedInput(config, slot)
	const layers: TSR.VMixLayers = { 1: { input: cameraInput, ...vmixLayerTransformFromFill(fill) } }
	if (feedInput > 0) layers[2] = { input: feedInput }
	return [
		literal<TimelineBlueprintExt<TSR.TimelineContentVMixInput>>({
			id: '',
			...base,
			layer: slot === 'A' ? VMixLayers.VMixLookInputA : VMixLayers.VMixLookInputB,
			content: {
				deviceType: TSR.DeviceType.VMIX,
				type: TSR.TimelineContentTypeVMix.INPUT,
				layers,
			},
		}),
	]
}
