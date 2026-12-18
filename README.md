# Sofie: The Modern TV News Studio Automation System

This is **not** the NRK-specific blueprints for the [Sofie News Studio Automation System](https://github.com/Sofie-Automation/Sofie-TV-automation/).

These blueprints work with the [Rundown Editor](https://github.com/SuperFlyTV/sofie-automation-rundown-editor) or the [Spreadsheet Gateway](https://github.com/SuperFlyTV/spreadsheet-gateway).

## Prerequisites

### Essential

- A [Sofie Core](https://github.com/Sofie-Automation/sofie-core) release 53 setup.
- [Node.js](https://nodejs.org) 22 or later and Yarn 4.18.1 — needed to build the blueprint bundles below. Corepack fetches the pinned Yarn automatically once enabled (`corepack enable`); on Node.js 25 or later, Corepack is no longer bundled — install it first with `npm install -g corepack`.

### Recommended

- [A CasparCG setup](https://sofie-automation.github.io/sofie-core/docs/user-guide/installation/installing-connections-and-additional-hardware/casparcg-server-installation) with the [Sofie Demo Assets](https://superfly.tv/sofie/demo/assets/sofie-demo-assets_v1.1.1.zip) installed.

  - This demo expects two channels to be configured in CasparCG: the first is used for media/VT playout and the second is used for graphics playout. Open `casparcg.config` in your text editor of choice and scroll down for more information on how to configure CasparCG. Your `<paths>` section should look like this:

  ```xml
  <paths>
  	<media-path>sofie-demo-media/</media-path>
  	<log-path>log/</log-path>
  	<data-path>data/</data-path>
  	<template-path>sofie-demo-template/</template-path>
  	<thumbnail-path>thumbnail/</thumbnail-path>
  	<font-path>font/</font-path>
  </paths>
  ```

### Optional (for full demo experience)

- [vMix](https://www.vmix.com/) as the vision mixer
- A [Sisyfos Audio Controller](https://github.com/tv2/sisyfos-audio-controller) setup

> 💡 If you don't have a supported vision mixer, CasparCG setup, or Sisyfos setup, that's okay. You can still proceed with the demo setup and skip the steps for the pieces you don't have.

## Installation

1. In the Sofie UI, ensure that all migrations have been run.
   - Navigate to `http://[YOUR SOFIE CORE IP]:3000/settings/tools/migration?admin=1`.
     - If you're on the machine where Sofie Core is running, this will be http://localhost:3000/settings/tools/migration?admin=1
   - Fill out all the fields and then click "Run automatic migration procedure".
   - If you don't wish to demo the Slack integration, enter `http://localhost:3000` for the Slack webhook URL.
   - For this demo, we'll be using a media format of `1280x720p5000`.
1. Ensure that [`playout-gateway`](https://github.com/Sofie-Automation/sofie-core/tree/main/packages/playout-gateway) is running and attached to the studio.
   - Under the Studios heading, expand your studio and click Attached Devices.
   - Click the plus icon (`+`) and attach the Playout gateway.
1. Build the blueprint bundles from this repository (no published release contains the `studio360`/`spravy360s` bundles yet) — follow [Installation (for developers)](#installation-for-developers) and come back here.
1. Upload each blueprint from `packages/blueprints/dist/` via the Sofie UI:
   - Back on the Sofie settings page, click the plus icon (`+`) to the right of the Blueprints heading.
   - Select the new blueprint and then click "Upload Blueprints".
   - Select `system-bundle.js` from `packages/blueprints/dist/`.
   - Name this blueprint `system`.
   - Click the plus icon again to add another blueprint.
   - This time, upload `studio360-bundle.js`, naming it `studio360`.
   - Repeat for `spravy360s-bundle.js`, naming it `spravy360s`.
1. Assign the blueprints:
   - Select the `system` blueprint and click the "Assign" button.
   - Under the Studios heading, expand your studio and click Generic Properties.
   - In the Blueprint dropdown, select `studio360`.
   - Under the Show Styles heading, expand your showstyle and click Generic Properties.
   - In the Blueprint dropdown, select `spravy360s`.
   - If you are upgrading an existing database, re-select the config preset on the studio and the show style after changing their blueprint (the previous preset no longer exists) before continuing to the migrations below.
1. Run the blueprint migrations
   - Under the Tools heading, click "Upgrade Database".
   - Fill out any fields and run the migrations.
     - If there's a device you don't have, enter `127.0.0.1` for the IP address.
1. Add your vision mixer device to the Playout Gateway
   - Under the Devices heading, select Playout Gateway
   - In the Sub Devices section, click the plus button (`+`) to add a new device.
   - Click the edit button (pencil icon) to the right of the newly added device.
   - Give it a Device ID of `vmix0`.
   - Select the vMix Device Type from the dropdown.
   - Fill out the Host and Port fields.
     - Use the vMix **TCP API** port, `8099` by default (the HTTP Web Controller port `8088` is only used for media polling). Blueprint configuration (`visionMixer.port`) may replace this manual setting.
1. Go back to your studio's Blueprint Configuration page (Settings → Studios → your studio → Blueprint Configuration; `studio360` is the blueprint id, not your Studio document id).
   - Create and fill out the configuration for the devices you have.
     - Ensure that you have the following vMix inputs configured: 2 `camera`, 1 `remote`, 1 `mediaplayer`, 1 `graphics` and 1 `multiview` (used for DVEs).
     - The `studio360` preset expects vMix **composite** look inputs: `lookAInput` 7 and `lookBInput` 8, each containing the camera (input 1) on layer 1 and that look's own Caspar NDI feed on layer 2 (above the camera). Create the NDI feed inputs yourself — `lookAFeedInput` 2 (Caspar ch2), `lookBFeedInput` 3 (Caspar ch3) — plus `cleanGfxInput` 4 (Caspar ch4, Overlay 1), and add each feed to its composite. Feeds must differ from the composites. Config validation only checks that feed inputs are set and distinct; it does not confirm the inputs exist in vMix.
     - Checklist: camera 1, NDI feeds 2/3, clean GFX 4, beds 5/6, composites 7/8; Caspar needs 4 channels with an NDI consumer on 2/3/4.
   - After filling out this configuration, you may need to run migrations again. On the "[Upgrade Database](http://localhost:3000/settings/tools/migration)" page, click "Reset All Versions" then click "Run automatic migration procedure".
   - Click "Reload Baseline" (just above the "Attached Devices" section in the Studio settings).
1. Restart the Playout Gateway.
1. Use the [Rundown Editor](https://github.com/SuperFlyTV/sofie-automation-rundown-editor) or the [Spreadsheet Gateway](https://github.com/SuperFlyTV/spreadsheet-gateway) to add a demo rundown to Sofie.
1. Go to the Rundowns page (http://localhost:3000/rundowns) and click on the rundown you added in the previous step.
1. (Optional) If you wish to have accurate media/VT statuses in the Rundown view, as well as hoverscrub media previews, set up [Package Manager](https://sofie-automation.github.io/sofie-core/docs/user-guide/installation/installing-package-manager).
1. Right-click the blue header bar and click Activate (Rehearsal).
1. Hit F12 to Take.

## Documentation

In-depth documentation can be found here: https://superflytv.github.io/sofie-demo-blueprints/

## Installation (for developers)

For developers, the installation steps are as follows:

```sh
git clone -b chore/rename-360 https://github.com/tojemoc/sofie-demo-blueprints.git
cd sofie-demo-blueprints
yarn
yarn build:blueprints
```

The `packages/blueprints/dist/*-bundle.js` files can then be uploaded, assigned, and configured in the Sofie UI.

## Development

This project builds with Rollup (via [sofie-blueprint-tools](https://github.com/SuperFlyTV/sofie-blueprint-tools)) and can auto-upload on successful compilation.

### Quick Start for Development

```sh
yarn build-sync-local --development  # Build and upload to local Sofie
yarn watch-sync-local                # Watch mode with auto-upload
```

**Tip**: Use the `--development` flag when uploading blueprints during development. Without it, you will need to manaully "Validate and Apply Config" from the "Apply blueprint upgrades" section of "Ugrade database" in settings.

### Alternative Commands

```sh
yarn watch:blueprints # alias to upload to a local instance
# yarn watch --server="http://localhost:3000" # can be used to upload to a remote sofie instance
```

The `--bundle=show` option can be used with watch or build to only build a specific bundle. Currently, `show` is the only bundle defined in these demo blueprints (see [blueprint-map.mjs](packages/blueprints/blueprint-map.mjs)). Warning: using this parameter with `yarn dist` will cause mismatched versions in the outputs.

For more information on defining blueprint bundles, see the [sofie-blueprint-tools documentation](https://github.com/SuperFlyTV/sofie-blueprint-tools#blueprint-build).

There are some unit tests for the project, currently just to validate that the blueprints do not crash while executing.
These can be run with:

```sh
yarn test:blueprints
```

When adding code that uses new fields on the MosExternalMetadata, make sure to add a new rundown to the tests, to ensure that code is covered by the few tests that have been added.

## Acknowledgements

sofie-demo-blueprints uses many open source libraries, some of which include:

- [`caniuse-lite`](https://github.com/browserslist/caniuse-lite) with data sourced from [caniuse.com](https://caniuse.com)
