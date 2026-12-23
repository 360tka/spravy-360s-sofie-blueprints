export enum VMixLayers {
	VMixMeProgram = 'vmix_me_program',
	VMixMePreview = 'vmix_me_preview',
	VMixOverlayGraphics = 'vmix_overlay_graphics',
	VMixDVEMultiView = 'vmix_dve_multiview',
	/** Look A feed input — camera layer composited under the Caspar look. */
	VMixLookInputA = 'vmix_look_input_a',
	/** Look B feed input — camera layer composited under the Caspar look. */
	VMixLookInputB = 'vmix_look_input_b',
	/** Look A input audio channel — mute window while the off-air channel re-arms. */
	VMixLookInputAAudio = 'vmix_look_input_a_audio',
	/** Look B input audio channel — mute window while the off-air channel re-arms. */
	VMixLookInputBAudio = 'vmix_look_input_b_audio',
	/** Kolíska A bed (`bg_music_a`) input playback. */
	VMixBedA = 'vmix_bed_a',
	/** Kolíska C bed (`bg_music_c`, Šport onward) input playback. */
	VMixBedC = 'vmix_bed_c',
	/** Kolíska D bed (`bg_music_d`) input playback. */
	VMixBedD = 'vmix_bed_d',
	VMixBedAAudio = 'vmix_bed_a_audio',
	VMixBedCAudio = 'vmix_bed_c_audio',
	VMixBedDAudio = 'vmix_bed_d_audio',
	/** Moderator mic (`vmixProgram.micInput`) — ramped down under SYN / Intro / Outro. */
	VMixMicAudio = 'vmix_mic_audio',
	/**
	 * vMix recording toggle — `RECORDING { on: true }` piece inserted on the
	 * first on-air Take; leaving the timeline at rundown end stops it
	 * (one show = one recording).
	 */
	VMixRecording = 'vmix_recording',
}

export enum CasparCGLayers {
	CasparCGClipPlayer1 = 'casparcg_clip_player1',
	/** Look A (BG channel A) sticky `loops/bg_loop` underlay (layer 110) — never CLEAR. */
	CasparCGLookBgLoop = 'casparcg_look_bg_loop',
	/** Look B (BG channel B) sticky `loops/bg_loop` underlay (layer 110). */
	CasparCGLookBgLoopB = 'casparcg_look_bg_loop_b',
	/** Look A (BG channel A) fullscreen clip / SYN / weather (layer 111, above bg_loop). */
	CasparCGClipPlayer2 = 'casparcg_clip_player2',
	/** Look B (BG channel B) fullscreen clip / SYN / weather (layer 111). */
	CasparCGClipPlayer2B = 'casparcg_clip_player2_b',
	/** Headline ILU media framed with MIXER FILL — must not share ClipPlayer1 with the bg loop. */
	CasparCGIluPlayer = 'casparcg_ilu_player',
	/** LED `loops/zaver_loop` (layer 116) — alpha loop drawn over the ilu-zaver avízo. */
	CasparCGLedLoopOverIlu = 'casparcg_led_loop_over_ilu',
	/** LED pod underlay under headline ILU movs (`assets/pod_headline`, layer 112). */
	CasparCGLedPodHeadline = 'casparcg_led_pod_headline',
	/**
	 * LED calibration test frame (`assets/testframe`, layer 114) — baseline only,
	 * until the first Take (per-part OutOnRundownEnd EMPTY).
	 */
	CasparCGLedTestframe = 'casparcg_led_testframe',
	/** PGM intro / znelka overlay (clean-GFX channel layer 210) — never LED. */
	CasparCGPgmIntroPlayer = 'casparcg_intro_player_pgm',
	/** Look A DoubleBox story ILU (BG A layer 116) — left window; not headline chrome. */
	CasparCGPgmIluPlayer = 'casparcg_pgm_ilu_player',
	/** Look B DoubleBox story ILU (BG B layer 116). */
	CasparCGPgmIluPlayerB = 'casparcg_pgm_ilu_player_b',
	/** Look A CAM framed into the DoubleBox right window (layer 115 under ILU) — vMix studios emit no Caspar CAM content. */
	CasparCGPgmCamera = 'casparcg_pgm_camera',
	/** Look B CAM (BG B layer 115) — vMix studios emit no Caspar CAM content. */
	CasparCGPgmCameraB = 'casparcg_pgm_camera_b',
	/** Look A DoubleBox compositing frame (alpha loop) — above ILU/CAM, below L3D. */
	CasparCGPgmDoubleBoxLoop = 'casparcg_pgm_doublebox_loop',
	/** Look B DoubleBox compositing frame (BG B layer 118). */
	CasparCGPgmDoubleBoxLoopB = 'casparcg_pgm_doublebox_loop_b',
	/**
	 * Look B pre-first-Take calibration `loops/db_loop` (BG B layer 119, spare —
	 * above the show db_loop on 118, below L3D on 121).
	 */
	CasparCGLookCalibFrame = 'casparcg_look_calib_frame',

	CasparCGGraphicsLowerThird = 'casparcg_graphics_l3d',
	/** Look A SRC inside the DoubleBox ILU window (layer 117 — above ILU, under db_loop). */
	CasparCGGraphicsInsideIlu = 'casparcg_graphics_inside_ilu',
	/** Look B SRC inside the DoubleBox ILU window (layer 117). */
	CasparCGGraphicsInsideIluB = 'casparcg_graphics_inside_ilu_b',
	/** Headline L3D on the dedicated clean-GFX PGM channel (layer 121). */
	CasparCGGraphicsHeadline = 'casparcg_graphics_headline',
	/** Look A topic L3Ds that belong inside the wiped scene (BG A layer 121). */
	CasparCGGraphicsPgmLowerThird = 'casparcg_graphics_pgm_l3d',
	/** Look B topic / SYN L3Ds (BG B layer 121). */
	CasparCGGraphicsPgmLowerThirdB = 'casparcg_graphics_pgm_l3d_b',
	/** Look A SRC outside the ILU window (BG A layer 122) — own CG layer so it coexists with L3Ds. */
	CasparCGGraphicsPgmSource = 'casparcg_graphics_pgm_source',
	/** Look B SRC outside the ILU window (BG B layer 122). */
	CasparCGGraphicsPgmSourceB = 'casparcg_graphics_pgm_source_b',
	/** Translation subtitles on the clean-GFX channel (layer 124) — survives look swaps. */
	CasparCGGraphicsSubtitles = 'casparcg_graphics_subtitles',
	CasparCGGraphicsTicker = 'casparcg_graphics_ticker',
	CasparCGGraphicsStrap = 'casparcg_graphics_strap',
	/** 360° sekúnd logo-bug — mapped to PGM channel (not LED). */
	CasparCGGraphicsLogo = 'casparcg_graphics_logo',
	CasparCGAudioBed = 'casparcg_audio_bed',
	/** Background music bed on PGM — mirrors LED audio bed so PGM consumers hear kolíska. */
	CasparCGAudioBedPgm = 'casparcg_audio_bed_pgm',
	/** Countup milestone ticks — dedicated so they never displace the continuous underscore. */
	CasparCGAudioTick = 'casparcg_audio_tick',
	/** Countup milestone ticks on PGM — mirrors the LED tick layer. */
	CasparCGAudioTickPgm = 'casparcg_audio_tick_pgm',

	/** Debug burn-in labels (layer 990) — one mapping per hypercomposed channel. */
	CasparCGDebugLabelLed = 'casparcg_debug_label_led',
	CasparCGDebugLabelPgm = 'casparcg_debug_label_pgm',
	CasparCGDebugLabelDoubleBox = 'casparcg_debug_label_doublebox',
	CasparCGDebugLabelFull = 'casparcg_debug_label_full',
}

export enum AbstractLayers {
	CoreAbstract = 'core_abstract',
}

export enum SisyfosLayers {
	Baseline = 'sisyfos_baseline',
	Primary = 'sisyfos_primary',
	Guests = 'sisyfos_guests',
	HostOverride = 'sisyfos_host_override',
	ForceMute = 'sisyfos_forceMute',
}
