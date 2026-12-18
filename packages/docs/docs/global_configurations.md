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

LED / PGM / BG look channel numbers for the Caspar hypercomposed topology:

| Key | Default | Role |
|-----|--------:|------|
| `ledChannel` | 1 | LED wall (bg loop + headline ILU) |
| `pgmChannel` | 2 | Route bus + persistent overlays (logo-bug, intro) |
| `bgChannelA` | 3 | **DoubleBox** look (cam + ILU + `db_loop` + L3D; render-only) |
| `bgChannelB` | 4 | **Full** look (headlines / SYN / weather / fullscreen cam; render-only) |
| `lookPrerollMs` | 1500 | Extra preroll on wiped Takes so CEF + clips can cue on the idle BG channel |

`caspar.config` must declare **at least 4 channels**. Four 1080p50 channels can be GPU-heavy — confirm headroom on the studio box if playback stutters.

Look channels ping-pong: each look-bearing Take claims the idle look slot (Caspar ch2 = look A, ch3 = look B, each fed over NDI into its vMix look input), and the off-air slot is dressed before the Take. vMix switches PROGRAM to that look input with the part's stinger (`Stinger1–4`, from the editorial `wipe` piece) or a `Cut`. Clean graphics (headline L3Ds, intro/outro, the Počítadlo countup) live on Caspar ch4, keyed on vMix Overlay 1. Each look slot **must** have a feed input (`vmixProgram.lookAFeedInput` / `lookBFeedInput`); the studio config validation reports an error otherwise.

**vMix studios** (`visionMixer.type: Vmix`) rewire the same Caspar outputs differently — vMix owns the program bus, so there is no route bus and the looks must land on the channels vMix reads as inputs:

| Key | vMix value | Role |
|-----|-----------:|------|
| `pgmChannel` | **4** | Clean-GFX channel only (logo, countup, intro/outro, look L3Ds) — keyed over the vMix program, no routes or wipes |
| `bgChannelA` | **2** | Look A render channel (NDI out "A") |
| `bgChannelB` | **3** | Look B render channel (NDI out "B") |

`vmixProgram` input numbers then name the vMix inputs fed by those channels (e.g. `lookAInput` 2 = NDI A, `lookBInput` 3 = NDI B, `cleanGfxInput` 4 = NDI GFX). Leaving the legacy defaults (`pgmChannel` 2, BG 3/4) makes look content — including `bg_loop` — appear on the clean-GFX input while PGM graphics and L3Ds land on the look-A input. Set `visionMixer.port` to the vMix TCP API port **8099**; the HTTP API port 8088 is used only by input media polling, not commands.

## Showstyle Configuration

These are the config parameters for the Showstyle. They can be accessed from the [Showstyle Blueprint Configuration page](http://localhost:3000/settings/showStyleBase/show0/blueprint-config).

### DVE Presets

This is where the DVE configuration for Split Pieces is defined. Default values are provided for a "two split" setup.
