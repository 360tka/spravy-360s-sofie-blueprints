export enum SourceLayer {
	/** Intro / znelka overlay — PGM video clip. */
	PgmIntro = 'pgm_intro',
	Camera = 'cam',
	Remote = 'remote',
	VT = 'vt',
	VO = 'vo',
	DVE = 'dve',
	DVE_RETAIN = 'dveRetain',
	GFX = 'gfx',

	AudioBed = 'audioBed',
	StudioGuests = 'guest',
	HostOverride = 'hostOverride',

	LowerThird = 'lower_third',
	/** LED headline ILU media only — not PGM L3D chrome or headline-fallback HTML. */
	IluMedia = 'ilu_media',
	/**
	 * PGM L3D chrome (l3d-headline / tema / syn / mod / …).
	 * Must stay off `LowerThird`: Sofie prunes to one WithinPart piece per source
	 * layer at the same start, so ILU + L3D on LowerThird made one of them silent.
	 * Output layer is still GFX (PGM track is isFlattened) — Caspar channel is PGM.
	 */
	PgmLowerThird = 'lower_third_pgm',
	/** SRC pill — own source layer so it is not pruned against the L3D on {@link SourceLayer.PgmLowerThird}. */
	PgmSource = 'source_pgm',
	/**
	 * PGM DoubleBox compositing frame (db_loop). Separate from VT so editorial VT
	 * parts do not fight an OutOnRundownEnd piece on the exclusive VT source layer.
	 */
	PgmDoubleBoxLoop = 'pgm_doublebox_loop',
	/**
	 * Full-look companion `loops/bg_loop` on BG B clip layer (headlines / Privítanie).
	 * Separate from VT so SYN can own the same Caspar clip layer later.
	 */
	FullBgLoop = 'full_bg_loop',
	/**
	 * Editorial LED background loop on ClipPlayer1 — sticky until the next LED Background piece.
	 */
	LedBgLoopZoom = 'led_bg_loop_zoom',
	/**
	 * LED `assets/pod_headline` underlay (layer 112) during headlines — above bg_loop, under ILU.
	 */
	LedPodHeadline = 'led_pod_headline',
	/**
	 * PGM story-block wipe — EffectsPlayer overlay + delayed MEDIA route cut (DoubleBox + Full)
	 * with route hard-cut at the wipe cut point.
	 * Dedicated graphics source layer so wipe never shares VT with intro and is not
	 * pruned against Camera/VT on the exclusive `pgm` group.
	 */
	PgmWipe = 'pgm_wipe',
	/**
	 * Hidden look-cut marker (look CUT). Wiped Takes use {@link SourceLayer.PgmWipe} for the same
	 * layer so operators still see the wipe label.
	 */
	PgmRoute = 'pgm_route',
	/**
	 * Hidden Caspar EMPTY helper (L3D auto-hide, wipe_pocasie look CLEAR, leave-weather ILU).
	 * Must not use {@link SourceLayer.GFX}: GFX is in exclusiveGroup `pgm` and would prune SYN VO.
	 * Must not share {@link SourceLayer.PgmLowerThird} with the incoming L3D (same-start prune).
	 */
	PgmLayerClear = 'pgm_layer_clear',
	/**
	 * Hidden OutOnRundownEnd EMPTYs that kill the pre-first-Take studio
	 * calibration (LED testframe + look-B db_loop/cam) at the first Take.
	 * Dedicated layer so it never prunes the WithinPart {@link SourceLayer.PgmLayerClear} pieces.
	 */
	StudioCalibrationClear = 'studio_calibration_clear',
	/**
	 * Hidden vMix `RECORDING` piece — inserted into the taken part by `onTake`
	 * on the first on-air Take; OutOnRundownEnd so show end stops it.
	 */
	VmixRecording = 'vmix_recording_source',
	/**
	 * Hidden countup hold piece — inserted into nexted parts by `onSetAsNext`/`onTake`
	 * after out-of-order navigation. Dedicated layer so Core pruning can never drop it
	 * against the per-part countup sustain/mute pieces on {@link SourceLayer.Logo}.
	 */
	CountupHold = 'countup_hold',
	/**
	 * Hidden idle-look preview: clones the *next* part's clip/ILU MEDIA into the
	 * current part as a paused foreground producer on the off-air channel, so the
	 * vMix input shows a frozen frame instead of `bg_loop` and the Take is a pure
	 * unpause. Dedicated layer so Core pruning can never drop it against clear or
	 * sustain pieces.
	 */
	LookIdlePreview = 'look_idle_preview',
	/**
	 * Hidden vMix look-input audio reset — unmutes the claimed look input at
	 * Take so a take/cancel inside the idle-preview mute window can never
	 * leave the on-air input's audio dead. Dedicated layer so Core pruning
	 * can never drop it against other pieces.
	 */
	LookAudioReset = 'look_audio_reset',
	/**
	 * Hidden one-shot bed transients (headline SFX, intro/wipe/outro mutes) —
	 * dedicated layer so the `AudioBed` bed-state infinites can never prune
	 * them at the same start.
	 */
	BgMusicFx = 'bg_music_fx',
	/**
	 * Hidden vMix mic ramp-down (SYN VO) — dedicated layer so it never shares
	 * `AudioBed` with bed pieces Core could prune it against.
	 */
	VmixMicRamp = 'vmix_mic_ramp',
	Strap = 'strap',
	Ticker = 'ticker',
	Logo = 'logo',

	Script = 'script',
}

export enum OutputLayer {
	Gfx = 'gfx',
	Pgm = 'pgm',
	Aux = 'aux',
	Script = 'script',
}

/** Output layer a piece on `layer` should land on when not set explicitly. */
export function getOutputLayerForSourceLayer(layer: SourceLayer): OutputLayer {
	switch (layer) {
		case SourceLayer.Script:
			return OutputLayer.Script
		case SourceLayer.LowerThird:
		case SourceLayer.IluMedia:
		case SourceLayer.PgmLowerThird:
		case SourceLayer.PgmSource:
		case SourceLayer.PgmDoubleBoxLoop:
		case SourceLayer.FullBgLoop:
		case SourceLayer.LedBgLoopZoom:
		case SourceLayer.LedPodHeadline:
		case SourceLayer.PgmWipe:
		case SourceLayer.PgmRoute:
		case SourceLayer.PgmLayerClear:
		case SourceLayer.StudioCalibrationClear:
		case SourceLayer.Strap:
		case SourceLayer.Ticker:
		case SourceLayer.Logo:
			// Keep PGM L3Ds / wipes on GFX output (not flattened isPGM PGM track). Separate
			// sourceLayerId still avoids LowerThird processAndPrune; Caspar mapping
			// remains channel-2 PGM layers.
			return OutputLayer.Gfx
		case SourceLayer.StudioGuests:
		case SourceLayer.HostOverride:
		case SourceLayer.AudioBed:
		case SourceLayer.DVE_RETAIN:
		case SourceLayer.VmixRecording:
		case SourceLayer.CountupHold:
		case SourceLayer.LookIdlePreview:
		case SourceLayer.LookAudioReset:
		case SourceLayer.BgMusicFx:
		case SourceLayer.VmixMicRamp:
			return OutputLayer.Aux
		default:
			return OutputLayer.Pgm
	}
}
