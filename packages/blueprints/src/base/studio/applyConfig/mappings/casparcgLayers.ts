/**
 * Caspar layer numbers on the LED channel.
 * Clip preview (100) and clip player (110) hold background/fullscreen media;
 * ILU (115) sits above the bg loop so MIXER FILL does not transform layer 110;
 * gfx layers use 120+ to avoid collisions.
 * Logo/bug lives on PGM (see PgmChannelLayers.GraphicsLogo) — LED stays loop-only for DoubleBox.
 */
export const LedChannelLayers = {
	AudioBed: 80,
	/** Countup milestone ticks — beside the bed, never replacing it. */
	AudioTick: 81,
	ClipPreview: 100,
	ClipPlayer: 110,
	/**
	 * Static pod underlay during headlines — above `bg_loop`, under ILU movs.
	 * Disk: `assets/pod_headline.png` (Caspar PLAY `assets/pod_headline`).
	 */
	PodHeadline: 112,
	/**
	 * Pre-first-Take studio calibration frame (`assets/testframe`) — above
	 * pod_headline, under ILU. Killed at first Take by the per-part
	 * calibration-clear piece.
	 */
	TestFrame: 114,
	IluPlayer: 115,
	GraphicsTicker: 120,
	GraphicsLowerThird: 121,
	GraphicsStrap: 122,
	/** @deprecated Prefer PGM logo; retained so layer numbers stay stable if remapped. */
	GraphicsLogo: 123,
	EffectsPlayer: 200,
} as const

/**
 * Relative Caspar layer numbers for a story look (BG A and BG B use the same stack).
 * `bg_loop` (110) is sticky underlay — never CLEAR/replace it. SYN/VT clips sit on
 * ClipPlayer (111) above it so clearing a clip cannot darken the CAM pane. Camera
 * (115) sits under ILU (116) so the left ILU window covers CAM overhang without
 * needing a left cover-crop. Graphics clipped to the ILU window sit on 117 —
 * above ILU, under DoubleBoxLoop (118); L3D (121).
 */
export const BgChannelLayers = {
	/** Sticky `loops/bg_loop` — shows through transparent CAM when the pane is empty. */
	BgLoop: 110,
	/** SYN / VT / weather clip (above bg_loop, below CAM). */
	ClipPlayer: 111,
	/**
	 * vMix studios only: clip layer moved to **120** so SYN/VT sits above the
	 * phase-locked db_loop (118) — the DoubleBox frame keys over clip content.
	 * ILU (116) stays under db_loop.
	 */
	VmixClipPlayer: 120,
	Camera: 115,
	IluPlayer: 116,
	/** DoubleBox compositing frame (alpha loop) — above ILU/CAM, below L3D. */
	DoubleBoxLoop: 118,
	/** SRC / source pill clipped inside the DoubleBox ILU window. */
	InsideIluGraphics: 117,
	/**
	 * Pre-first-Take calibration CAM in the DoubleBox window (spare layer —
	 * below show CAM/ILU while idle, so 117 stays free for inside-ILU graphics).
	 * Emptied at first Take.
	 */
	CalibrationCamera: 114,
	/**
	 * Pre-first-Take calibration `loops/db_loop` frame — spare layer so the
	 * per-part EMPTY cannot stomp real DoubleBox pieces on 118.
	 */
	CalibrationFrame: 119,
	GraphicsLowerThird: 121,
} as const

/**
 * Render-only helper channel that holds the single live CAM producer (DeckLink / dshow).
 * Looks sample it via MEDIA `route://N` on BG layer 115 — never open DEVICE 1 twice.
 */
export const CamIngestChannelLayers = {
	/** Fullscreen live capture — only DeckLink/dshow PLAY in the studio. */
	Camera: 10,
} as const

/**
 * Caspar layer numbers on the PGM channel (route bus + persistent overlays).
 * Story looks compose on BG A/B; PGM keeps **both** look routes live and cuts by
 * opacity/volume so a Take never recreates a `route://` producer (black-frame race).
 * DoubleBox and Full-section wipes PLAY on EffectsPlayer (205–208) while
 * the route hard-cuts at {@link WIPE_CUT_POINT_MS} under the cover.
 */
export const PgmChannelLayers = {
	/** Mirrors LED L80 — same kolíska bed on the PGM channel output. */
	AudioBed: 80,
	/** Mirrors LED L81 — countup milestone ticks. */
	AudioTick: 81,
	/** Always-live full-channel route from BG A (`route://3`). Cut via opacity/volume. */
	RouteA: 110,
	/** Always-live full-channel route from BG B (`route://4`). Cut via opacity/volume. */
	RouteB: 111,
	/**
	 * @deprecated Use {@link RouteA} / {@link RouteB}. Kept as alias of RouteA so older
	 * docs that say “PGM 110” still point at a real layer.
	 */
	Route: 110,
	/** Stack numbers shared with {@link BgChannelLayers} (look compose, not PGM mappings). */
	Camera: BgChannelLayers.Camera,
	IluPlayer: BgChannelLayers.IluPlayer,
	DoubleBoxLoop: BgChannelLayers.DoubleBoxLoop,
	GraphicsLowerThird: BgChannelLayers.GraphicsLowerThird,
	GraphicsLogo: 123,
	/** vMix studios: look B L3D on the clean-GFX channel (look A keeps {@link GraphicsLowerThird}). */
	GraphicsLowerThirdB: 122,
	/**
	 * Classical story wipe overlay (`wipes/wipe`). Layer **205** (not 200): older
	 * bundles left `MIXER 2-200 KEYER 1` sticky on 200, so remastered `wipe.mov`
	 * still looked luma-keyed while `outro.mov` on 210 (never keyed) was fine.
	 * Themed wipes use 206–208 — one Sofie mapping / physical layer per file so
	 * PRELOAD of e.g. `wipe_sjv` cannot destroy a LOADBG'd `wipe.mov` (cold PLAY).
	 */
	EffectsPlayer: 205,
	/** Themed SJV wipe (`wipes/wipe_sjv`). */
	EffectsPlayerSjv: 206,
	/** Themed ŠPORT wipe (`wipes/wipe_sport`). */
	EffectsPlayerSport: 207,
	/** Themed Počasie wipe (`wipes/wipe_pocasie`). */
	EffectsPlayerPocasie: 208,
	/** Intro / znelka / outro — above the routed look; PGM only (never LED). */
	IntroOverlay: 210,
	/** Debug channel name burn-in (top-right). */
	DebugLabel: 990,
} as const

/** Shared debug label layer on LED / BG look channels. */
export const DEBUG_CHANNEL_LABEL_LAYER = PgmChannelLayers.DebugLabel

/**
 * DoubleBox CAM under the frame: ~80% of the frame, right edge stuck to the screen
 * right edge. ILU (higher layer) covers the left overhang — no CAM crop required.
 * The alpha `db_loop`/`dp_loop` cutouts reveal the right window; left is ILU.
 * y is ~30px above the previous 0.1 so CAM meets the right cutout top (1080p).
 */
export const PGM_DOUBLEBOX_CAMERA_FILL = {
	x: 0.2,
	y: 0.072,
	xScale: 0.8,
	yScale: 0.8,
} as const

/**
 * Starting FILL for DoubleBox story ILU window (left — measured from db_loop.mov).
 * Slightly oversized on top/right: the db_loop frame (higher layer) hides the
 * overshoot, so the clip never lets bg_loop seep through the cutout edges.
 */
export const PGM_DOUBLEBOX_ILU_FILL = {
	x: 0.0219,
	y: 0.062,
	xScale: 0.686,
	yScale: 0.7,
} as const

/** Fullscreen PGM camera (headlines / MOD after intro — no DoubleBox frame yet). */
export const PGM_FULLSCREEN_CAMERA_FILL = {
	x: 0,
	y: 0,
	xScale: 1,
	yScale: 1,
} as const

/**
 * LED `bg_loop` during tema / SJV / ŠPORT (DoubleBox window on LED).
 * Shifted half a screen right at native size: the left half of the LED is black and
 * the right half shows the LEFT half of bg_loop (the right half hangs off-screen).
 * Returns to fullscreen for Počasie onward so the weather map / ZAVER frame normally.
 */
export const LED_BG_LOOP_TEMA_FILL = {
	x: 0.5,
	y: 0,
	xScale: 1,
	yScale: 1,
} as const

export type MixerFillRect = {
	x: number
	y: number
	xScale: number
	yScale: number
}

export type MixerCropRect = {
	left: number
	top: number
	right: number
	bottom: number
}

/**
 * Cover-crop a 16:9 source into a MIXER FILL rect on a 16:9 output (no squish).
 * `from-left` removes from the left edge (keeps the right portion of the frame).
 */
export function coverCropForFill(
	fill: Pick<MixerFillRect, 'xScale' | 'yScale'>,
	align: 'center' | 'from-left' = 'center',
	sourceAspect = 16 / 9,
	outputAspect = 16 / 9
): MixerCropRect {
	const boxAspect = (fill.xScale / fill.yScale) * outputAspect

	if (sourceAspect >= boxAspect) {
		const visibleWidth = boxAspect / sourceAspect
		const cropped = Math.max(0, 1 - visibleWidth)
		if (align === 'from-left') {
			return { left: cropped, top: 0, right: 0, bottom: 0 }
		}
		const side = cropped / 2
		return { left: side, top: 0, right: side, bottom: 0 }
	}

	const visibleHeight = sourceAspect / boxAspect
	const cropped = Math.max(0, 1 - visibleHeight)
	const side = cropped / 2
	return { left: 0, top: side, right: 0, bottom: side }
}

/** Keep CAM aspect ratio under the ~80% right-aligned box (near-16:9 → little/no crop). */
export const PGM_DOUBLEBOX_CAMERA_CROP = coverCropForFill(PGM_DOUBLEBOX_CAMERA_FILL, 'from-left')

/** Center cover-crop for DoubleBox left ILU window. */
export const PGM_DOUBLEBOX_ILU_CROP = coverCropForFill(PGM_DOUBLEBOX_ILU_FILL, 'center')

/** Cover-crop paired with {@link LED_BG_LOOP_TEMA_FILL} (right-biased pan). */
export const LED_BG_LOOP_TEMA_CROP = coverCropForFill(LED_BG_LOOP_TEMA_FILL, 'from-left')
