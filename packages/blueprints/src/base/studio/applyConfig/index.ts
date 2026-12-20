import {
	Accessor,
	BlueprintConfigCoreConfig,
	BlueprintParentDeviceSettings,
	BlueprintResultApplyStudioConfig,
	ICommonContext,
	TSR,
} from '@sofie-automation/blueprints-integration'
// eslint-disable-next-line n/no-missing-import
import { StudioPackageContainer } from '@sofie-automation/shared-lib/dist/core/model/PackageContainer.js'
// eslint-disable-next-line n/no-missing-import
import { ShelfButtonSize } from '@sofie-automation/shared-lib/dist/core/model/StudioSettings.js'

import { literal } from '../../../common/util.js'
import {
	CASPARCG_PACKAGE_CONTAINER_ID,
	getMediaPackagesConfig,
	HTTP_PROXY_PACKAGE_CONTAINER_ID,
	INGEST_PACKAGE_CONTAINER_ID,
} from '../../showstyle/helpers/mediaPackages.js'
import { BlueprintConfig, StudioConfig } from '../helpers/config.js'
import { preprocessConfig } from '../preprocessConfig.js'
import { getMappingsDefaults } from './mappings/index.js'

export function applyConfig(
	context: ICommonContext,
	config: StudioConfig,
	coreConfig: BlueprintConfigCoreConfig
): BlueprintResultApplyStudioConfig {
	const parsedConfig = preprocessConfig(context, config, coreConfig)

	return {
		mappings: getMappingsDefaults(context, parsedConfig),
		playoutDevices: generatePlayoutDevices(parsedConfig),
		parentDevices: generateParentDevices(),
		inputDevices: {},
		ingestDevices: generateIngestDevices(),

		packageContainers: generatePackageContainers(parsedConfig),

		studioSettings: {
			frameRate: 25,
			mediaPreviewsUrl: '',
			forceMultiGatewayMode: true,
			supportedMediaFormats: '1280x720p5000',
			minimumTakeSpan: 1000,

			allowHold: false,
			allowPieceDirectPlay: false,
			enableBuckets: false,
			enableEvaluationForm: true,
			shelfAdlibButtonSize: ShelfButtonSize.COMPACT,
		},
	}
}

export function generateParentDevices(): Record<string, BlueprintParentDeviceSettings> {
	const parentDevices: BlueprintResultApplyStudioConfig['parentDevices'] = {
		playoutgateway: literal<BlueprintParentDeviceSettings>({
			name: 'playoutgateway',
			options: {},
		}),
	}

	return parentDevices
}

function generatePlayoutDevices(config: BlueprintConfig): BlueprintResultApplyStudioConfig['playoutDevices'] {
	const playoutDevices: BlueprintResultApplyStudioConfig['playoutDevices'] = {
		abstract: {
			parentConfigId: 'playoutgateway',
			options: literal<TSR.DeviceOptionsAbstract>({
				type: TSR.DeviceType.ABSTRACT,
			}),
		},
		graphics: {
			parentConfigId: 'playoutgateway',
			options: literal<TSR.DeviceOptionsHttpSend>({
				type: TSR.DeviceType.HTTPSEND,
				options: {},
			}),
		},
		casparcg0: {
			parentConfigId: 'playoutgateway',
			options: literal<TSR.DeviceOptionsCasparCG>({
				type: TSR.DeviceType.CASPARCG,
				options: {
					host: config.studio.casparcg.host,
					port: config.studio.casparcg.port || 5250,
					// 1080p5000: TSR / casparcg-state convert ms→frames via `initOptions.fps
					// || 25`, so without this every `time2Frames` (seek, keyframes) counts
					// frames at 25fps on a 50fps channel. Keep it on the device so both
					// A/B looks and every layer share one frame grid.
					fps: 50,
				},
			}),
		},
	}

	playoutDevices[config.studio.visionMixer.deviceId] = {
		parentConfigId: 'playoutgateway',
		options: literal<TSR.DeviceOptionsVmix>({
			type: TSR.DeviceType.VMIX,
			options: {
				host: config.studio.visionMixer.host,
				port: config.studio.visionMixer.port,
			},
		}),
	}

	playoutDevices[config.studio.audioMixer.deviceId] = {
		parentConfigId: 'playoutgateway',
		options: literal<TSR.DeviceOptionsSisyfos>({
			type: TSR.DeviceType.SISYFOS,
			options: {
				host: config.studio.audioMixer.host,
				port: config.studio.audioMixer.port || 1176,
			},
		}),
	}
	return playoutDevices
}

function generateIngestDevices(): BlueprintResultApplyStudioConfig['ingestDevices'] {
	const ingestDevices: BlueprintResultApplyStudioConfig['ingestDevices'] = {}

	return ingestDevices
}

function generatePackageContainers(config: BlueprintConfig): Record<string, StudioPackageContainer> {
	const mediaPackages = getMediaPackagesConfig(config.studio)

	return {
		[HTTP_PROXY_PACKAGE_CONTAINER_ID]: {
			deviceIds: [],
			container: {
				label: 'Proxy for thumbnails & preview',
				accessors: {
					http0: {
						type: Accessor.AccessType.HTTP_PROXY,
						label: 'HTTP',
						allowRead: true,
						allowWrite: true,
						baseUrl: mediaPackages.httpProxyBaseUrl,
					},
				},
			},
		},
		[INGEST_PACKAGE_CONTAINER_ID]: {
			deviceIds: [],
			container: {
				label: 'Ingest media folder',
				accessors: {
					ingest0: {
						type: Accessor.AccessType.LOCAL_FOLDER,
						label: 'Local',
						allowRead: true,
						// Verify-only. Package Manager `putPackageStream` unlinks the target
						// before copy, and `removePackage` / cleanup cron delete files that are
						// no longer ExpectedPackages. Operators place clips on the NAS themselves;
						// write access would delete those originals on rundown/blueprint updates.
						allowWrite: false,
						folderPath: mediaPackages.ingestMediaFolder,
					},
				},
			},
		},
		[CASPARCG_PACKAGE_CONTAINER_ID]: {
			deviceIds: ['casparcg0'],
			container: {
				label: 'CasparCG Media folder',
				accessors: {
					casparcg0: {
						type: Accessor.AccessType.LOCAL_FOLDER,
						label: 'Local',
						allowRead: true,
						allowWrite: false,
						folderPath: mediaPackages.casparcgMediaFolder,
					},
				},
			},
		},
	}
}
