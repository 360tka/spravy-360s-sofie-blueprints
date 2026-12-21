import { describe, expect, it } from 'vitest'

import { ExpectedPackage, ICommonContext, TSR } from '@sofie-automation/blueprints-integration'

import { PartType } from '../base/showstyle/definitions/index.js'
import { normalizeLayeredVideoFileName, parseLayeredVideosFromObjects } from '../base/showstyle/helpers/clips.js'
import { ILU_HOLD_BEFORE_EOF_MS, parseGraphicsFromObjects } from '../base/showstyle/helpers/graphics.js'
import {
	CASPARCG_PACKAGE_CONTAINER_ID,
	getMediaPackagesConfig,
	getSpravyClipPath,
	INGEST_PACKAGE_CONTAINER_ID,
	isDemoMediaPath,
	isSpravyClipPath,
	toCasparPlayPath,
	toPackageManagerPath,
} from '../base/showstyle/helpers/mediaPackages.js'
import { generateCameraPart } from '../base/showstyle/part-adapters/camera.js'
import { generateVOPart } from '../base/showstyle/part-adapters/vo.js'
import { convertIngestData } from '../base/showstyle/sofie-editor-parsers/index.js'
import { applyConfig } from '../base/studio/applyConfig/index.js'
import { SourceType, StudioConfig, VisionMixerDevice } from '../base/studio/helpers/config.js'
import { CasparCGLayers } from '../base/studio/layers.js'
import { PartContext } from '../common/context.js'
import { ObjectType } from '../common/definitions/objects.js'
import {
	loadSmokeRundownExport,
	mockIngestContext,
	mockSegmentContext,
	smokeExportToIngestSegment,
} from './helpers/smokeRundownIngest.js'

const baseStudioConfig: StudioConfig = {
	previewRenderer: '',
	casparcgLatency: 50,
	casparcgMediaFolder: 'c:/casparcg/sofie-demo-media',
	ingestMediaFolder: 'c:/casparcg/sofie-demo-media',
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
	},
	sisyfosSources: {},
	vmixSources: {
		camera1: { input: 1, type: SourceType.Camera },
	},
	vmixProgram: { cameraInput: 1, lookAInput: 2, lookBInput: 3, cleanGfxInput: 4, bedAInput: 5, bedCInput: 6 },
}

describe('demo media paths', () => {
	it('builds flat clips/ paths but preserves valid daily NAS paths', () => {
		const dailyPath = '26_PROJEKTY/016_Spravy_360s/1203/HEADLINE2.mov'
		expect(getSpravyClipPath('my-rundown', 'foo.mp4')).toBe('clips/foo.mp4')
		expect(getSpravyClipPath('my-rundown', 'nested/foo.mp4')).toBe('clips/foo.mp4')
		expect(getSpravyClipPath('my-rundown', dailyPath)).toBe(dailyPath)
		expect(getSpravyClipPath('my-rundown', dailyPath.replace(/\//g, '\\'))).toBe(dailyPath)
	})

	it('recognises flat demo media paths', () => {
		expect(isDemoMediaPath('clips/foo.mp4')).toBe(true)
		expect(isDemoMediaPath('loops/bg_loop.mov')).toBe(true)
		expect(isDemoMediaPath('wipes/360_wipe.mov')).toBe(true)
		expect(isDemoMediaPath('assets/foo.mp4')).toBe(true)
		expect(isDemoMediaPath('26_PROJEKTY/016_Spravy_360s/1203/HEADLINE2.mov')).toBe(true)
		expect(isDemoMediaPath('26_PROJEKTY/016_Spravy_360s/1203/nested/HEADLINE2.mov')).toBe(false)
		expect(isDemoMediaPath('clips/foo/extra.mp4')).toBe(false)
		expect(isDemoMediaPath('nested/too/deep.mp4')).toBe(false)
		expect(isSpravyClipPath('clips/foo.mp4')).toBe(true)
		expect(isSpravyClipPath('spravy/rundown-1/clips/foo.mp4')).toBe(true) // legacy
	})

	it('strips extensions for Caspar PLAY paths', () => {
		expect(toCasparPlayPath('clips/foo.mp4')).toBe('clips/foo')
		expect(toCasparPlayPath('26_PROJEKTY/016_Spravy_360s/1203/HEADLINE2.mov')).toBe(
			'26_PROJEKTY/016_Spravy_360s/1203/HEADLINE2'
		)
		expect(toCasparPlayPath('assets/intro_michal')).toBe('assets/intro_michal')
	})

	it('maps extensionless loops/wipes/assets paths for Package Manager disk lookup', () => {
		expect(toPackageManagerPath('assets/intro_michal')).toBe('assets/intro_michal.mov')
		expect(toPackageManagerPath('wipes/wipe')).toBe('wipes/wipe.mov')
		expect(toPackageManagerPath('loops/bg_loop')).toBe('loops/bg_loop.mov')
		expect(toPackageManagerPath('assets/intro_michal.mov')).toBe('assets/intro_michal.mov')
		expect(toPackageManagerPath('clips/HEADLINE1.mov')).toBe('clips/HEADLINE1.mov')
		expect(toPackageManagerPath('clips/foo.mp4')).toBe('clips/foo.mp4')
		expect(toPackageManagerPath('26_PROJEKTY/016_Spravy_360s/1203/HEADLINE2.mov')).toBe(
			'26_PROJEKTY/016_Spravy_360s/1203/HEADLINE2.mov'
		)
		// Preserve any explicit extension, including non-Caspar types
		expect(toPackageManagerPath('assets/legacy.avi')).toBe('assets/legacy.avi')
		expect(toPackageManagerPath('clips/foo.avi')).toBe('clips/foo.avi')
		// Do not invent an extension for extensionless clips/
		expect(toPackageManagerPath('clips/HEADLINE1')).toBe('clips/HEADLINE1')
	})
})

describe('layered video media paths', () => {
	const context: ICommonContext = {
		getHashId: (origin) => `hash_${origin}`,
		unhashId: (hash) => hash,
		logDebug: () => undefined,
		logInfo: () => undefined,
		logWarning: () => undefined,
		logError: () => undefined,
	}

	it('normalizes separators and keeps daily extensions for package lookup', () => {
		const dailyPath = '26_PROJEKTY/016_Spravy_360s/1203/INTRO.mov'
		expect(normalizeLayeredVideoFileName('effects', dailyPath.replace(/\//g, '\\'))).toBe(dailyPath)
		expect(normalizeLayeredVideoFileName('wipe', 'wipes\\wipe.mov')).toBe('wipes/wipe')
	})

	it('uses the extensionful daily path for effects packages and extensionless path for Caspar PLAY', () => {
		const dailyPath = '26_PROJEKTY/016_Spravy_360s/1203/INTRO.mov'
		const pieces = parseLayeredVideosFromObjects(context, baseStudioConfig, [
			{
				id: 'intro1',
				objectType: ObjectType.Video,
				clipName: '',
				objectTime: 0,
				duration: 5000,
				isAdlib: false,
				attributes: {
					fileName: dailyPath.replace(/\//g, '\\'),
					playLayer: 'effects',
				},
			},
		])

		const piece = pieces[0]
		expect((piece?.content as { fileName?: string }).fileName).toBe(dailyPath)
		const packageContent = piece?.expectedPackages?.[0]?.content
		expect(packageContent && 'filePath' in packageContent ? packageContent.filePath : undefined).toBe(dailyPath)
		expect(piece?.content.timelineObjects?.[0]?.content).toMatchObject({
			file: '26_PROJEKTY/016_Spravy_360s/1203/INTRO',
		})
	})

	it('wipe pieces keep the extensionful daily path but emit no Caspar packages or media (vMix plays the stinger)', () => {
		const dailyPath = '26_PROJEKTY/016_Spravy_360s/1203/INTRO.mov'
		const pieces = parseLayeredVideosFromObjects(context, baseStudioConfig, [
			{
				id: 'wipe1',
				objectType: ObjectType.Video,
				clipName: '',
				objectTime: 0,
				duration: 2500,
				isAdlib: false,
				attributes: {
					fileName: dailyPath.replace(/\//g, '\\'),
					playLayer: 'wipe',
				},
			},
		])

		const piece = pieces[0]
		expect((piece?.content as { fileName?: string }).fileName).toBe(dailyPath)
		expect(piece?.expectedPackages).toEqual([])
		expect(piece?.content.timelineObjects).toEqual([])
	})
})

describe('gfx/headline ILU expectedPackages', () => {
	const context: ICommonContext = {
		getHashId: (origin) => `hash_${origin}`,
		unhashId: (hash) => hash,
		logDebug: () => undefined,
		logInfo: () => undefined,
		logWarning: () => undefined,
		logError: () => undefined,
	}

	it('emits a MEDIA_FILE expected package when iluFile is set', () => {
		const iluFile = 'clips/foo.mp4'

		const result = parseGraphicsFromObjects(
			baseStudioConfig,
			[
				{
					id: 'headline1',
					objectType: ObjectType.Graphic,
					clipName: 'gfx/headline',
					objectTime: 0,
					duration: 5000,
					isAdlib: false,
					attributes: {
						iluFile,
						source: 'Reuters',
					},
				},
			],
			context
		)

		const piece = result.pieces[0]
		expect(piece?.expectedPackages).toHaveLength(1)
		expect((piece?.content as { fileName?: string }).fileName).toBe(iluFile)
		// Caspar can PLAY without PM READY; suppress NR from transient worker restarts.
		expect(piece?.content.ignoreMediaObjectStatus).toBe(true)

		const expectedPackage = piece?.expectedPackages?.[0]
		expect(expectedPackage?.type).toBe(ExpectedPackage.PackageType.MEDIA_FILE)
		expect(expectedPackage?.content).toEqual({ filePath: iluFile })
		expect(expectedPackage?.layers).toEqual([CasparCGLayers.CasparCGIluPlayer])
		expect(expectedPackage?.sources).toEqual([
			{
				containerId: INGEST_PACKAGE_CONTAINER_ID,
				accessors: {
					ingest0: {
						type: 'local_folder',
						filePath: iluFile,
					},
				},
			},
		])
		// No preview/thumbnail side effects — those crash PM workers on alpha .mov ILUs.
		expect(expectedPackage?.sideEffect).toEqual({})
	})

	it('recognizes non-canonical headline clip names as ILU media', () => {
		const result = parseGraphicsFromObjects(
			baseStudioConfig,
			[
				{
					id: 'headline-normalized',
					objectType: ObjectType.Graphic,
					clipName: ' GFX/HEADLINE ',
					objectTime: 0,
					duration: 5000,
					isAdlib: false,
					attributes: { iluFile: 'clips/foo.mp4' },
				},
			],
			context
		)

		expect(
			result.pieces[0]?.content.timelineObjects?.some((obj) => obj.layer === CasparCGLayers.CasparCGIluPlayer)
		).toBe(true)
	})

	it('rejects whitespace-only iluFile values', () => {
		const result = parseGraphicsFromObjects(
			baseStudioConfig,
			[
				{
					id: 'headline-whitespace-ilu',
					objectType: ObjectType.Graphic,
					clipName: 'gfx/headline',
					objectTime: 0,
					duration: 5000,
					isAdlib: false,
					attributes: { iluFile: '   ' },
				},
			],
			context
		)

		expect(result.pieces[0]?.content.timelineObjects).toEqual([])
		expect(result.pieces[0]?.expectedPackages).toBeUndefined()
	})

	it('does not emit expectedPackages without iluFile', () => {
		const result = parseGraphicsFromObjects(
			baseStudioConfig,
			[
				{
					id: 'headline1',
					objectType: ObjectType.Graphic,
					clipName: 'gfx/headline',
					objectTime: 0,
					duration: 5000,
					isAdlib: false,
					attributes: {
						source: 'Reuters',
					},
				},
			],
			context
		)

		expect(result.pieces[0]?.expectedPackages).toBeUndefined()
	})

	it('does not emit expectedPackages when context is missing', () => {
		const result = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'headline1',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/headline',
				objectTime: 0,
				duration: 5000,
				isAdlib: false,
				attributes: {
					iluFile: 'clips/foo.mp4',
				},
			},
		])

		expect(result.pieces[0]?.expectedPackages).toBeUndefined()
	})

	it('plays prerendered alpha ILU fullscreen (FILL 0 0 1 1) with no HTML chrome', () => {
		const iluFile = 'clips/foo.mp4'

		const result = parseGraphicsFromObjects(
			baseStudioConfig,
			[
				{
					id: 'headline1',
					objectType: ObjectType.Graphic,
					clipName: 'gfx/headline',
					objectTime: 0,
					duration: 5000,
					isAdlib: false,
					attributes: {
						iluFile,
						iluPrerendered: true,
						source: 'Reuters',
						sourceDuration: 4321,
					},
				},
			],
			context
		)

		const piece = result.pieces[0]
		expect(piece?.content.timelineObjects).toHaveLength(1)

		const template = piece?.content.timelineObjects?.find(
			(obj) => obj.layer === CasparCGLayers.CasparCGGraphicsLowerThird
		)
		expect(template).toBeUndefined()

		const media = piece?.content.timelineObjects?.find((obj) => obj.layer === CasparCGLayers.CasparCGIluPlayer)
		expect(media?.content).toMatchObject({
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: 'clips/foo',
			// Hold last frame when the clip is shorter than the part — never CLEAR to blank.
			loop: false,
			length: 4321 - ILU_HOLD_BEFORE_EOF_MS,
			mixer: {
				fill: { x: 0, y: 0, xScale: 1, yScale: 1 },
			},
		})
		expect(piece?.expectedPackages?.[0]?.layers).toEqual([CasparCGLayers.CasparCGIluPlayer])
	})

	it('does not use editorial ILU duration as media length without a source probe', () => {
		const result = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'headline-no-probe',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/headline',
				objectTime: 0,
				duration: 5000,
				isAdlib: false,
				attributes: { iluFile: 'clips/foo.mp4' },
			},
		])

		const media = result.pieces[0]?.content.timelineObjects?.find(
			(obj) => obj.layer === CasparCGLayers.CasparCGIluPlayer
		)
		expect(media?.content).not.toHaveProperty('length')
	})

	it('ignores stale iluPrerendered/bypass false and plays fullscreen', () => {
		const iluFile = 'clips/foo.mp4'

		const result = parseGraphicsFromObjects(
			baseStudioConfig,
			[
				{
					id: 'headline-slot',
					objectType: ObjectType.Graphic,
					clipName: 'gfx/headline',
					objectTime: 0,
					duration: 5000,
					isAdlib: false,
					attributes: {
						iluFile,
						iluPrerendered: false,
					},
				},
			],
			context
		)

		const media = result.pieces[0]?.content.timelineObjects?.find(
			(obj) => obj.layer === CasparCGLayers.CasparCGIluPlayer
		)
		const mixer = (media?.content as TSR.TimelineContentCCGMedia).mixer
		expect(mixer?.fill).toEqual({ x: 0, y: 0, xScale: 1, yScale: 1 })
		expect(mixer?.crop).toBeUndefined()
	})

	it('ignores legacy iluFallback and still plays fullscreen', () => {
		const iluFile = 'clips/foo.mov'

		const result = parseGraphicsFromObjects(
			baseStudioConfig,
			[
				{
					id: 'headline1',
					objectType: ObjectType.Graphic,
					clipName: 'gfx/headline',
					objectTime: 0,
					duration: 5000,
					isAdlib: false,
					attributes: {
						iluFile,
						iluFallback: true,
					},
				},
			],
			context
		)

		const piece = result.pieces[0]
		expect(piece?.content.timelineObjects).toHaveLength(1)
		const media = piece?.content.timelineObjects?.find((obj) => obj.layer === CasparCGLayers.CasparCGIluPlayer)
		expect(media?.content).toMatchObject({
			mixer: {
				fill: { x: 0, y: 0, xScale: 1, yScale: 1 },
			},
		})
	})

	it('does not emit the retired Caspar HTML headline template without iluFile', () => {
		const result = parseGraphicsFromObjects(baseStudioConfig, [
			{
				id: 'headline-no-clip',
				objectType: ObjectType.Graphic,
				clipName: 'gfx/headline',
				objectTime: 0,
				duration: 5000,
				isAdlib: false,
				attributes: {
					text: 'Hello',
					sourceEnabled: true,
					source: 'Reuters',
				},
			},
		])

		expect(result.pieces[0]?.content.timelineObjects).toEqual([])
	})
})

describe('applyConfig package containers', () => {
	it('uses sofie-demo-media paths by default', () => {
		const defaults = getMediaPackagesConfig(baseStudioConfig)

		expect(defaults.casparcgMediaFolder).toBe('c:/casparcg/sofie-demo-media')
		expect(defaults.ingestMediaFolder).toBe('c:/casparcg/sofie-demo-media')
	})

	it('normalizes Windows backslashes to forward slashes', () => {
		const config: StudioConfig = {
			...baseStudioConfig,
			casparcgMediaFolder: 'c:\\casparcg\\sofie-demo-media',
			ingestMediaFolder: 'c:\\casparcg\\sofie-demo-media',
		}

		expect(getMediaPackagesConfig(config)).toMatchObject({
			casparcgMediaFolder: 'c:/casparcg/sofie-demo-media',
			ingestMediaFolder: 'c:/casparcg/sofie-demo-media',
		})
	})

	it('reads legacy nested mediaPackages when flat fields are absent', () => {
		const {
			casparcgMediaFolder: _c,
			ingestMediaFolder: _i,
			httpProxyBaseUrl: _h,
			...withoutFlat
		} = baseStudioConfig
		const config = {
			...withoutFlat,
			mediaPackages: {
				casparcgMediaFolder: 'e:/legacy/media',
				ingestMediaFolder: 'e:/legacy/ingest',
				httpProxyBaseUrl: 'http://legacy/package',
			},
		} as unknown as StudioConfig

		expect(getMediaPackagesConfig(config)).toEqual({
			casparcgMediaFolder: 'e:/legacy/media',
			ingestMediaFolder: 'e:/legacy/ingest',
			httpProxyBaseUrl: 'http://legacy/package',
		})
	})

	it('generates read-only ingest and caspar containers so Package Manager cannot delete NAS files', () => {
		const config: StudioConfig = {
			...baseStudioConfig,
			casparcgMediaFolder: 'd:/playout/media',
			ingestMediaFolder: 'd:/playout/ingest',
			httpProxyBaseUrl: 'http://pm.example/package',
		}

		const result = applyConfig({} as never, config, {} as never)
		const containers = result.packageContainers

		expect(containers?.[INGEST_PACKAGE_CONTAINER_ID]?.container.accessors.ingest0).toMatchObject({
			allowRead: true,
			allowWrite: false,
			folderPath: 'd:/playout/ingest',
		})
		expect(containers?.[CASPARCG_PACKAGE_CONTAINER_ID]?.container.accessors.casparcg0).toMatchObject({
			allowRead: true,
			allowWrite: false,
			folderPath: 'd:/playout/media',
		})
		expect(containers?.httpProxy0?.container.accessors.http0).toMatchObject({
			baseUrl: 'http://pm.example/package',
		})
	})
})

describe('spravy-v3-smoke expectedPackages', () => {
	const exportData = loadSmokeRundownExport()

	it('emits ILU expectedPackages for all three headline clips', () => {
		const segment = convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, 'seg-headlines'))
		const segmentContext = mockSegmentContext()

		const mediaPaths = segment.parts
			.filter((part) => part.type === PartType.Camera)
			.flatMap((part) => {
				const partContext = new PartContext(segmentContext, part.payload.externalId)
				const result = generateCameraPart(partContext, part as never)
				return result.pieces.flatMap(
					(piece) =>
						piece.expectedPackages?.map((pkg) =>
							'filePath' in pkg.content ? pkg.content.filePath : undefined
						) ?? []
				)
			})
			.filter((path): path is string => typeof path === 'string')

		// Headlines carry ILU media only (no wipe pieces on HEADLINE parts in smoke).
		expect(mediaPaths.filter((path) => /HEADLINE\d/i.test(path))).toEqual([
			'clips/HEADLINE1.mov',
			'clips/HEADLINE2.mov',
			'clips/HEADLINE3.mov',
		])
		expect(mediaPaths.filter((path) => path.includes('wipes/'))).toEqual([])
	})

	it('emits expectedPackages for SYN video pieces in tema-1', () => {
		const segment = convertIngestData(mockIngestContext, smokeExportToIngestSegment(exportData, 'seg-tema-1'))
		const segmentContext = mockSegmentContext()

		const voParts = segment.parts.filter((part) => part.type === PartType.VO)
		const mediaPaths = voParts.flatMap((part) => {
			const partContext = new PartContext(segmentContext, part.payload.externalId)
			const result = generateVOPart(partContext, part as never)
			return result.pieces.flatMap(
				(piece) =>
					piece.expectedPackages?.map((pkg) =>
						'filePath' in pkg.content ? pkg.content.filePath : undefined
					) ?? []
			)
		})
		const synPaths = mediaPaths.filter((path): path is string => typeof path === 'string' && /\/SYN\b/i.test(path))

		expect(synPaths.length).toBeGreaterThanOrEqual(2)
		expect(synPaths.every((path) => /\/SYN\b/i.test(path))).toBe(true)
		// ILU→SYN / SYN→SYN are hard cuts in the smoke — no wipe packages on VO parts.
		expect(mediaPaths.some((path) => typeof path === 'string' && path.includes('wipes/'))).toBe(false)
	})
})
