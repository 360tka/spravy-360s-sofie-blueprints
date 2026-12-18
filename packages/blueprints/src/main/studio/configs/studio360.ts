import { StudioConfig, VisionMixerDevice } from '../../../base/studio/helpers/config.js'

export const Studio360Config: StudioConfig = {
	previewRenderer: 'sofie',
	casparcgLatency: 0,
	casparcgMediaFolder: 'y:/360-ingest/sofie-demo-media',
	ingestMediaFolder: 'y:/360-ingest/sofie-demo-media',
	// Ops: Package Manager must read the SAME tree Caspar plays (e.g. Y:/360-ingest/sofie-demo-media).
	// If these stay on c:/casparcg/... while Caspar media-path is Y:, Sofie shows false
	// "Voice Over / ILU / Lower Third can't be found" while AMCP PLAY still succeeds.
	httpProxyBaseUrl: 'http://localhost:8080/package',
	visionMixer: {
		type: VisionMixerDevice.VMix,
		host: '127.0.0.1',
		port: 8099,
		deviceId: 'vmix0',
	},
	audioMixer: {
		host: 'localhost',
		port: 1176,
		deviceId: 'sisyfos0',
	},
	casparcg: {
		host: 'localhost',
		port: 5250,
		// vMix program switching: the LED output, the clean-GFX channel (keyed over the
		// vMix program) and the two look channels (NDI A / NDI B into vMix look inputs).
		hypercomposed: {
			ledChannel: 1,
			bgChannelA: 2,
			bgChannelB: 3,
			pgmChannel: 4,
			// Burn-in "1. LED" … "4. Full" on layer 990 (needs gfx/debug-channel-label).
			debugChannelLabels: false,
		},
	},
	sisyfosSources: {},
	vmixSources: {},
	vmixProgram: {
		cameraInput: 1,
		// lookAInput/lookBInput are the composite Virtual inputs in the vMix preset:
		// blueprints place the camera on layer 1 and the NDI look feed on layer 2.
		lookAInput: 7,
		lookBInput: 8,
		// Raw NDI feeds of the Caspar look channels, keyed over the camera through the
		// transparent cutout. Must differ from lookAInput/lookBInput or the overlay is off.
		lookAFeedInput: 2,
		lookBFeedInput: 3,
		cleanGfxInput: 4,
		bedAInput: 5,
		bedCInput: 6,
		bedDInput: 9,
		// Audio Channel 31 In (preset input 17) — ramps down under SYN / Intro / Outro.
		micInput: 17,
	},
}
