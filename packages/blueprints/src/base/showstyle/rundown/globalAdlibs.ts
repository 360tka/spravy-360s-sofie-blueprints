import { IBlueprintAdLibPiece, IShowStyleUserContext, PieceLifespan } from '@sofie-automation/blueprints-integration'

import { VmixInputConfig } from '../../../$schemas/generated/main-studio-config.js'
import { literal } from '../../../common/util.js'
import { AudioSourceType, SourceType } from '../../studio/helpers/config.js'
import { SisyfosLayers } from '../../studio/layers.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { getAudioObjectOnLayer, getAudioPrimaryObject } from '../helpers/audio.js'
import { parseConfig } from '../helpers/config.js'
import { createVMixTimelineObjects } from '../helpers/visionMixer.js'

export function getGlobalAdlibs(context: IShowStyleUserContext): IBlueprintAdLibPiece[] {
	const config = parseConfig(context).studio

	context.logError('Global Adlib Studio Config: ' + JSON.stringify(config))

	context.logError('Making camera adlibs')
	const makeCameraAdlib = (id: number, input: number): IBlueprintAdLibPiece => ({
		_rank: 100 + id,
		externalId: 'cam' + id,
		name: `Camera ${id + 1}`,
		lifespan: PieceLifespan.WithinPart,
		sourceLayerId: SourceLayer.Camera,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.Camera),
		content: {
			timelineObjects: [
				...createVMixTimelineObjects(input, 0),
				getAudioPrimaryObject(config, [{ type: AudioSourceType.Host, index: 0 }]),
			],
		},
	})
	context.logError('Making remote adlibs')
	const makeRemoteAdlib = (id: number, input: number): IBlueprintAdLibPiece => ({
		_rank: 200 + id,
		externalId: 'rem' + id,
		name: `Remote ${id + 1}`,
		lifespan: PieceLifespan.WithinPart,
		sourceLayerId: SourceLayer.Remote,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.Camera),
		content: {
			timelineObjects: [
				...createVMixTimelineObjects(input, 0),
				getAudioPrimaryObject(config, [{ type: AudioSourceType.Remote, index: id }]),
			],
		},
	})

	context.logError('Making host mic overrides')
	const hostMicOverrides: IBlueprintAdLibPiece<unknown, unknown>[] = [
		literal<IBlueprintAdLibPiece>({
			_rank: 301,
			externalId: 'Host Mics Up',
			name: `Host Mics Up`,
			lifespan: PieceLifespan.WithinPart,
			sourceLayerId: SourceLayer.HostOverride,
			outputLayerId: getOutputLayerForSourceLayer(SourceLayer.HostOverride),
			content: {
				timelineObjects: [
					getAudioObjectOnLayer(config, SisyfosLayers.HostOverride, [
						{ type: AudioSourceType.Host, index: 0 },
					]),
				],
			},
		}),
		literal<IBlueprintAdLibPiece>({
			_rank: 301,
			externalId: 'Host Mics Down',
			name: `Host Mics Down`,
			lifespan: PieceLifespan.WithinPart,
			sourceLayerId: SourceLayer.HostOverride,
			outputLayerId: getOutputLayerForSourceLayer(SourceLayer.HostOverride),
			content: {
				timelineObjects: [
					getAudioObjectOnLayer(config, SisyfosLayers.HostOverride, [
						{ type: AudioSourceType.Host, index: 0, isOn: false },
					]),
				],
			},
		}),
	]

	return [
		...Object.values<VmixInputConfig>(config.vmixSources)
			.filter((source) => source.type === SourceType.Camera)
			.map((source, i) => makeCameraAdlib(i, source.input)),
		...Object.values<VmixInputConfig>(config.vmixSources)
			.filter((source) => source.type === SourceType.Remote)
			.map((source, i) => makeRemoteAdlib(i, source.input)),
		...hostMicOverrides,
	]
}
