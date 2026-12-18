---
sidebar_position: 5
---

# Global Configurations

The Demo Blueprints come with a set of globally-configurable parameters, some of which are required.

## Studio Configuration

These are the config parameters for the Studio. They can be accessed from the [Studio Blueprint Configuration page](http://localhost:3000/settings/studio/studio0/blueprint-config).

### Vision Mixer

vMix is the only supported vision mixer. Set its host and TCP API port under `visionMixer`.

### vMix Sources

This is how the blueprints know which vMix inputs correspond to cameras, remotes, graphics, etc. Configuring these is required. See the [README](https://github.com/SuperFlyTV/sofie-demo-blueprints#readme) for more information.

### Sisyfos Sources

This is how the blueprints know which audio channels correspond to the host, guests, remotes, and VTs. Used by the blueprints to automatically mute/unmute these channels as-needed.

### Preview Renderer

For internal use at NRK only.

### CasparCG Latency

This is how the blueprints know how much to preroll certain pieces by to account for Caspar's inherent SDI latency. The delay should be provided in milliseconds, not frames.

### Hypercomposed output channels

LED / PGM / BG look channel numbers for the vMix program-switching topology (these are the defaults when `casparcg.hypercomposed` is omitted; studios that relied on the old implicit defaults PGM 2 / BG A 3 / BG B 4 must now set them explicitly or re-wire):

| Key | Default | Role |
|-----|--------:|------|
| `ledChannel` | 1 | LED wall (bg loop + headline ILU) |
| `pgmChannel` | 4 | Clean-GFX channel only (logo, countup, intro/outro, headline L3Ds) — NDI into the vMix clean-GFX input, keyed on Overlay 1 |
| `bgChannelA` | 2 | Look A render channel (NDI out "A") |
| `bgChannelB` | 3 | Look B render channel (NDI out "B") |
| `lookPrerollMs` | 1500 | Extra preroll on wiped Takes so CEF + clips can cue on the idle BG channel |

`caspar.config` must declare **at least 4 channels**. Four 1080p50 channels can be GPU-heavy — confirm headroom on the studio box if playback stutters.

Look channels ping-pong: each look-bearing Take claims the idle look slot (Caspar ch2 = look A, ch3 = look B, each fed over NDI into its vMix look input), and the off-air slot is dressed before the Take. vMix switches PROGRAM to that look input with the part's stinger (`Stinger1–4`, from the editorial `wipe` piece) or a `Cut`. Clean graphics (headline L3Ds, intro/outro, the Počítadlo countup) live on Caspar ch4, keyed on vMix Overlay 1. Each look slot **must** have a feed input (`vmixProgram.lookAFeedInput` / `lookBFeedInput`); the studio config validation reports an error otherwise.

Each look is a vMix **composite** input (`vmixProgram.lookAInput` / `lookBInput`): the camera (`cameraInput`) on layer 1 and that look's own raw Caspar NDI **feed** input (`lookAFeedInput` / `lookBFeedInput`) on layer 2, above the camera. The feed is **not** the composite — they must be different inputs. For the `studio360` preset: composites `lookAInput` 7 / `lookBInput` 8; feeds `lookAFeedInput` 2 (Caspar ch2 NDI) / `lookBFeedInput` 3 (Caspar ch3 NDI); `cleanGfxInput` 4 (Caspar ch4 NDI); `cameraInput` 1. Set `visionMixer.port` to the vMix TCP API port **8099**; the HTTP API port 8088 is used only by input media polling, not commands.

## Showstyle Configuration

These are the config parameters for the Showstyle. They can be accessed from the [Showstyle Blueprint Configuration page](http://localhost:3000/settings/showStyleBase/show0/blueprint-config).

### DVE Presets

This is where the DVE configuration for Split Pieces is defined. Default values are provided for a "two split" setup.
