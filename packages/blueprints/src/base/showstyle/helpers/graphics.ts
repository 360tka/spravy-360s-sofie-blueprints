import {
	IBlueprintAdLibPiece,
	IBlueprintPiece,
	ICommonContext,
	PieceLifespan,
	TSR,
} from '@sofie-automation/blueprints-integration'

import {
	GraphicObject,
	GraphicObjectAttributes,
	GraphicObjectBase,
	ObjectType,
	SomeObject,
	SteppedGraphicObject,
} from '../../../common/definitions/objects.js'
import { literal } from '../../../common/util.js'
import { PGM_DOUBLEBOX_ILU_CROP, PGM_DOUBLEBOX_ILU_FILL } from '../../studio/applyConfig/mappings/casparcgLayers.js'
import { TimelineBlueprintExt } from '../../studio/customTypes.js'
import { StudioConfig } from '../../studio/helpers/config.js'
import { CasparCGLayers } from '../../studio/layers.js'
import { getOutputLayerForSourceLayer, SourceLayer } from '../applyconfig/layers.js'
import { getClipPlayerInput, parseClipVolume } from './clips.js'
import { createCountupRevealAdLib, createCountupRevealPiece } from './countupReveal.js'
import { createMediaFileExpectedPackage, toCasparPlayPath } from './mediaPackages.js'
import { createVMixTimelineObjects } from './visionMixer.js'

export interface GraphicsResult {
	pieces: IBlueprintPiece[]
	adLibPieces: IBlueprintAdLibPiece[]
}

function isFullscreenGraphic(clipName: string): boolean {
	return !!clipName.match(/fullscreen|pocasie|weather/i)
}

function isTruthyAttribute(value: boolean | string | undefined): boolean {
	return value === true || (typeof value === 'string' && value.toLowerCase() === 'true')
}

function normalizeGraphicClipName(clipName: string): string {
	return clipName.trim().toLowerCase()
}

/** Map Sofie clipNames to on-disk Caspar template paths from demo-assets `template/gfx/`. */
function resolveCasparTemplateName(clipName: string): string {
	const normalized = normalizeGraphicClipName(clipName)
	// Retired RE type: guest/topic nameplate is l3d-syn only (opening MOD stays l3d-mod upstream).
	if (normalized === 'gfx/l3d-predstavovak') {
		return 'gfx/l3d-syn'
	}
	// l3d-odporucanie ships as its own HTML (jednou-vetou shell, no kicker).
	// Older deploys only had gfx/outro — keep that as a documented fallback in docs only.
	return normalized
}

function isPocasieGraphic(object: GraphicObjectBase): boolean {
	const clip = normalizeGraphicClipName(object.clipName)
	return clip === 'gfx/pocasie' || clip === 'gfx/weather'
}

/**
 * Editorial Počítadlo object (RE `logo-bug` piece / legacy template attr). Never
 * parsed as a plain graphic — part generation turns it into the countup reveal
 * piece (`gfx/logo-counter` with milestones/ticks), so the counter only airs
 * when the piece is editorially present.
 */
export function isLogoBugObject(object: SomeObject): boolean {
	return (
		object.objectType === ObjectType.Graphic &&
		typeof object.clipName === 'string' &&
		/logo-bug/i.test(normalizeGraphicClipName(object.clipName))
	)
}

/**
 * True when this part's ingest objects carry an *active* (non-adlib)
 * `gfx/ilu-zaver` — the LED avízo is OutOnRundownEnd, so one scheduled
 * ilu-zaver object means the avízo keeps playing until rundown end.
 */
export function partHasIluZaverObject(objects: SomeObject[]): boolean {
	return objects.some(
		(object) =>
			object.objectType === ObjectType.Graphic &&
			!object.isAdlib &&
			typeof object.clipName === 'string' &&
			normalizeGraphicClipName(object.clipName) === 'gfx/ilu-zaver' &&
			Boolean((object.attributes as { iluFile?: unknown } | undefined)?.iluFile)
	)
}

/**
 * True when this part's ingest objects carry weather media (`gfx/pocasie` or a
 * `bg_pocasie` clip) — used to know whether a wiped ilu-zaver Take actually
 * leaves Počasie on the outgoing look, not just that ZAVER follows a wipe.
 */
export function partHasPocasieMedia(objects: SomeObject[]): boolean {
	return objects.some((object) => {
		if (object.isAdlib) return false // ad-libbed weather on a non-Počasie part must not gate the teardown
		const clipName = typeof object.clipName === 'string' ? normalizeGraphicClipName(object.clipName) : ''
		if (clipName === 'gfx/pocasie' || clipName === 'gfx/weather') return true
		const fileName = (object.attributes as { fileName?: unknown } | undefined)?.fileName
		return typeof fileName === 'string' && /bg_pocasie/i.test(fileName)
	})
}

function isDoubleboxIlu(object: GraphicObjectBase): boolean {
	return normalizeGraphicClipName(object.clipName) === 'gfx/doublebox-ilu' && !!object.attributes.iluFile
}

/**
 * Závěr avízo ILU — windowed (~60–68%) alpha on LED 115 over the editorial `bg_loop`.
 * CAM1 and `l3d-odporucanie` stay on the Full look (PGM). Never routed onto LED
 * (that put CAM1 on the wall).
 */
function isIluZaver(object: GraphicObjectBase): boolean {
	return normalizeGraphicClipName(object.clipName) === 'gfx/ilu-zaver' && !!object.attributes.iluFile
}

type SubtitleCue = { start: number; end: number; text: string }

/** Trust boundary: ingest JSON from the RE — keep only well-formed cues. */
function parseSubtitleCues(raw: unknown): SubtitleCue[] {
	let value: unknown = raw
	if (typeof raw === 'string') {
		try {
			value = JSON.parse(raw)
		} catch {
			return []
		}
	}
	if (!Array.isArray(value)) return []
	return value.filter(
		(cue): cue is SubtitleCue =>
			!!cue &&
			Number.isFinite(cue.start) &&
			Number.isFinite(cue.end) &&
			cue.end > cue.start &&
			typeof cue.text === 'string' &&
			cue.text.trim() !== ''
	)
}

function getTemplateAttributes(
	clipName: string,
	attributes: GraphicObjectAttributes,
	options?: { omitIluFile?: boolean }
): GraphicObjectAttributes {
	const normalizedClip = clipName.trim().toLowerCase()
	const { pieceName: _pieceName, ...templateAttributes } = attributes
	delete templateAttributes.iluFallback
	delete templateAttributes.iluPrerendered
	delete templateAttributes.bypass
	delete templateAttributes.volume

	if (normalizedClip === 'gfx/subtitles') {
		// RE exports `cues` (JSON: translated clip lines, ms from the piece start); `text` is a manual fallback.
		const text = typeof templateAttributes.text === 'string' ? templateAttributes.text.trim() : ''
		const cues = parseSubtitleCues(templateAttributes.cues)
		return { ...(cues.length ? { cues: JSON.stringify(cues) } : {}), ...(text ? { text } : {}) }
	}

	if (normalizedClip === 'gfx/source') {
		const source = typeof templateAttributes.source === 'string' ? templateAttributes.source.trim() : ''
		if (!source) return {}
		return {
			source,
			// Default on: only an explicit false turns the prefix off (matches the template).
			...(templateAttributes.sourcePrefix === false || templateAttributes.sourcePrefix === 'false'
				? { sourcePrefix: false }
				: {}),
			...(isTruthyAttribute(templateAttributes.insideIlu) ? { insideIlu: true } : {}),
		}
	}

	const rawSourceEnabled = templateAttributes.sourceEnabled
	delete templateAttributes.sourceEnabled

	const trimmedSource = typeof templateAttributes.source === 'string' ? templateAttributes.source.trim() : undefined
	const sourceEnabled =
		rawSourceEnabled === undefined
			? !!trimmedSource // legacy: keep non-empty source when toggle is absent
			: isTruthyAttribute(rawSourceEnabled)
	if (!sourceEnabled || !trimmedSource) {
		delete templateAttributes.source
	} else {
		templateAttributes.source = trimmedSource
	}

	if (options?.omitIluFile) {
		delete templateAttributes.iluFile
	}

	if (normalizedClip === 'gfx/l3d-headline') {
		const mapped: GraphicObjectAttributes = { ...templateAttributes }
		// Stock demo blueprints + v2 templates expect headline/subline on Caspar (not title/subtitle).
		if (mapped.headline === undefined && mapped.title !== undefined) {
			mapped.headline = mapped.title
		}
		if (mapped.subline === undefined && mapped.subtitle !== undefined) {
			mapped.subline = mapped.subtitle
		}
		delete mapped.title
		delete mapped.subtitle
		return mapped
	}

	if (
		normalizedClip === 'gfx/l3d-tema' ||
		normalizedClip === 'gfx/l3d-odporucanie' ||
		normalizedClip === 'gfx/outro'
	) {
		const mapped: GraphicObjectAttributes = { ...templateAttributes }
		if (mapped.headline === undefined && mapped.title !== undefined) {
			mapped.headline = mapped.title
		}
		delete mapped.title
		return mapped
	}

	if (normalizedClip === 'gfx/l3d-mod') {
		const mapped: GraphicObjectAttributes = { ...templateAttributes }
		if (mapped.name === undefined && mapped.headline !== undefined) {
			mapped.name = mapped.headline
		}
		if (mapped.title === undefined && mapped.subline !== undefined) {
			mapped.title = mapped.subline
		}
		// Empty subline leaves the previous Caspar field value — send whitespace to clear.
		if (typeof mapped.title === 'string' && mapped.title.trim() === '') {
			mapped.title = '\u00a0'
		}
		// Drop aliases so templates only see the canonical name/title contract.
		delete mapped.headline
		delete mapped.subline
		return mapped
	}

	if (normalizedClip === 'gfx/l3d-syn' || normalizedClip === 'gfx/l3d-predstavovak') {
		const mapped: GraphicObjectAttributes = { ...templateAttributes }
		if (mapped.name === undefined && mapped.headline !== undefined) {
			mapped.name = mapped.headline
		}
		if (mapped.title === undefined && mapped.subline !== undefined) {
			mapped.title = mapped.subline
		}
		// Rundown Editor field is `role`; l3d-syn.html binds the second line from `title`.
		if (mapped.title === undefined && mapped.role !== undefined) {
			mapped.title = mapped.role
		}
		// Empty title leaves the previous Caspar field value — send whitespace to clear.
		if (typeof mapped.title === 'string' && mapped.title.trim() === '') {
			mapped.title = '\u00a0'
		}
		delete mapped.headline
		delete mapped.subline
		delete mapped.role
		return mapped
	}

	if (normalizedClip === 'gfx/l3d-sjv' || normalizedClip === 'gfx/l3d-sport') {
		const mapped: GraphicObjectAttributes = { ...templateAttributes }
		if (mapped.headline === undefined && mapped.title !== undefined) {
			mapped.headline = mapped.title
		}
		if (mapped.kicker === undefined && mapped.rubrika !== undefined) {
			mapped.kicker = mapped.rubrika
		}
		if (normalizedClip === 'gfx/l3d-sport') {
			const kicker = typeof mapped.kicker === 'string' ? mapped.kicker.trim() : ''
			if (!kicker) {
				mapped.kicker = 'ŠPORT'
			}
		}
		delete mapped.title
		delete mapped.rubrika
		return mapped
	}

	if (normalizedClip === 'gfx/weather' || normalizedClip === 'gfx/pocasie') {
		const mapped: Record<string, unknown> = { ...templateAttributes }
		let cities: unknown = mapped.cities

		if (typeof cities === 'string' && cities.trim()) {
			try {
				cities = JSON.parse(cities) as unknown
			} catch {
				cities = undefined
			}
		}

		const hasFlatTemps = Object.keys(mapped).some((key) => /_(temp|temperature)$/i.test(key))
		// Prefer cities JSON; if RE/Caspar already sent flat BA_temp… keys, keep them.
		// Only fall back to sample defaults when neither is present.
		const cityRows: unknown[] =
			Array.isArray(cities) && cities.length > 0 ? cities : hasFlatTemps ? [] : [...DEFAULT_POCASIE_CITIES]

		for (const row of cityRows) {
			if (!row || typeof row !== 'object') continue
			const entry = row as Record<string, unknown>
			let region = typeof entry.region === 'string' ? entry.region.trim().toUpperCase() : ''
			// gfx/pocasie cards use BB for Banská Bystrica (briefly mis-labeled MM — alias back).
			if (region === 'MM') region = 'BB'
			if (!region) continue
			if (entry.temp !== undefined) mapped[`${region}_temp`] = entry.temp
			if (entry.name !== undefined) mapped[`${region}_name`] = entry.name
			if (entry.delay !== undefined) mapped[`${region}_delay`] = entry.delay
			const image =
				entry.image !== undefined
					? entry.image
					: typeof entry.condition === 'string'
						? entry.condition
						: undefined
			if (image !== undefined) mapped[`${region}_img`] = image
		}

		// Alias mistaken MM_* → BB_* so mid-flight payloads still light Banská Bystrica.
		for (const suffix of ['_temp', '_name', '_delay', '_img', '_image', '_temperature'] as const) {
			const legacy = mapped[`MM${suffix}`]
			if (legacy !== undefined && mapped[`BB${suffix}`] === undefined) {
				mapped[`BB${suffix}`] = legacy
			}
			delete mapped[`MM${suffix}`]
		}

		delete mapped.cities
		delete mapped.bypass
		delete mapped.fileName
		return mapped
	}

	if (normalizedClip === 'gfx/headline') {
		const mapped: GraphicObjectAttributes = { ...templateAttributes }
		delete mapped.text
		return mapped
	}

	return templateAttributes
}

/**
 * Headline ILUs are always prerendered fullscreen alpha clips. Legacy
 * `iluPrerendered` / `bypass` payload flags are ignored; the HTML headline
 * chrome path is retired.
 *
 * Thematic DoubleBox avízo must use piece type `doublebox-ilu` (PGM window FILL).
 * Závěr / odporúčanie uses `ilu-zaver` on LED + Full-look CAM (not DoubleBox).
 */
function hasHeadlineIluFile(object: GraphicObjectBase): boolean {
	return (
		normalizeGraphicClipName(object.clipName) === 'gfx/headline' &&
		typeof object.attributes.iluFile === 'string' &&
		object.attributes.iluFile.trim().length > 0
	)
}

/** True when any object is a headline ILU clip (for per-Take SFX, etc.). */
export function partHasHeadlineIlu(objects: SomeObject[]): boolean {
	return objects.some((obj) => obj.objectType === ObjectType.Graphic && hasHeadlineIluFile(obj))
}

/** Full-screen FILL for prerendered alpha .mov headlines. */
const HEADLINE_ILU_FULLSCREEN_FILL = {
	x: 0,
	y: 0,
	xScale: 1,
	yScale: 1,
}

/**
 * Underlay under transparent gfx/pocasie HTML on the Full look clip layer.
 * Production map/loop: `assets/bg_pocasie` (see demo-assets MEDIA_LAYOUT).
 */
export const DEFAULT_POCASIE_BG_FILE = 'assets/bg_pocasie'

/** Default Caspar mixer volume for ILU MEDIA when RE leaves volume unset. */
export const DEFAULT_ILU_VOLUME = 0.1

/** Default city rows when RE weather piece has no `cities` JSON (matches gfx/pocasie.html). */
export const DEFAULT_POCASIE_CITIES = [
	{ region: 'BA', name: 'BRATISLAVA', temp: '4', delay: 200 },
	{ region: 'TT', name: 'TRNAVA', temp: '3', delay: 400 },
	{ region: 'NR', name: 'NITRA', temp: '2', delay: 600 },
	{ region: 'TN', name: 'TRENČÍN', temp: '1', delay: 800 },
	{ region: 'ZA', name: 'ŽILINA', temp: '-1', delay: 1000 },
	{ region: 'BB', name: 'B. BYSTRICA', temp: '0', delay: 1200 },
	{ region: 'KE', name: 'KOŠICE', temp: '2', delay: 1400 },
	{ region: 'PO', name: 'PREŠOV', temp: '1', delay: 1600 },
] as const

/** Default Caspar path for outro jingle overlay (on top of everything). */
export const DEFAULT_OUTRO_FILE = 'assets/outro'

function resolveIluVolume(object: GraphicObjectBase): number {
	const raw = object.attributes?.volume
	if (raw === undefined || raw === null) {
		return DEFAULT_ILU_VOLUME
	}
	return parseClipVolume(typeof raw === 'number' ? raw : Number(raw))
}

/**
 * The clip has only an IN-anim; the slide-out-left on TAKE comes from this
 * PUSH — the piece ends at the boundary and casparcg-state replays the layer
 * as `PLAY … "empty" PUSH <dur> LEFT`. The next headline's object starts
 * after this window so the old clip is gone when it rolls in (baked in-anim).
 */
export const HEADLINE_ILU_SLIDE_OUT_MS = 600

function positiveDurationMs(value: unknown): number | undefined {
	const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
	return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined
}

/**
 * Hold this far before EOF: ILU exports can end on an opaque black frame, and
 * Caspar's held last frame then covers bg_loop/pod under LED 115.
 * shortcut: one frame at 25 fps (two at 50p) since the source fps is unknown here; pass fps from RE if a clip ever needs the exact last frame.
 */
export const ILU_HOLD_BEFORE_EOF_MS = 40

export function resolveIluMediaLengthMs(object: GraphicObjectBase): number | undefined {
	const sourceMs = positiveDurationMs(object.attributes.sourceDuration)
	return sourceMs !== undefined && sourceMs > ILU_HOLD_BEFORE_EOF_MS ? sourceMs - ILU_HOLD_BEFORE_EOF_MS : sourceMs
}

function createHeadlineIluMediaTimelineObject(
	iluFile: string,
	isAdlib?: boolean,
	volume: number = DEFAULT_ILU_VOLUME,
	lengthMs?: number
): TimelineBlueprintExt<TSR.TimelineContentCCGMedia> {
	return literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
		id: '',
		enable: {
			start: isAdlib ? 0 : HEADLINE_ILU_SLIDE_OUT_MS,
		},
		// Dedicated ILU layer (115) — never ClipPlayer1 (110), so FILL does not affect the bg loop.
		layer: CasparCGLayers.CasparCGIluPlayer,
		priority: 1 + (isAdlib ? 10 : 0),
		content: {
			deviceType: TSR.DeviceType.CASPARCG,
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: toCasparPlayPath(iluFile),
			// No baked out-anim in the clip — the slide-out-left comes from this
			// PUSH on removal (casparcg-state plays "empty" over it).
			transitions: {
				outTransition: {
					type: TSR.Transition.PUSH,
					direction: TSR.Direction.LEFT,
					duration: HEADLINE_ILU_SLIDE_OUT_MS,
				},
			},
			// Hold last frame when the clip is shorter than the part — never CLEAR to blank.
			loop: false,
			...(lengthMs !== undefined ? { length: lengthMs } : {}),
			mixer: {
				fill: HEADLINE_ILU_FULLSCREEN_FILL,
				volume,
				// Explicit reveal: a stale MIXER OPACITY 0 on LED 115 (e.g. from a
				// previous rundown) otherwise leaves the playing clip invisible.
				opacity: 1,
			},
		},
	})
}

function getHeadlineIluMediaObject(
	object: GraphicObjectBase,
	isAdlib?: boolean
): TimelineBlueprintExt<TSR.TimelineContentCCGMedia>[] {
	const iluFile = typeof object.attributes.iluFile === 'string' ? object.attributes.iluFile : undefined
	if (!iluFile || !hasHeadlineIluFile(object)) {
		return []
	}

	return [
		createHeadlineIluMediaTimelineObject(
			iluFile,
			isAdlib,
			resolveIluVolume(object),
			resolveIluMediaLengthMs(object)
		),
	]
}

/**
 * Normal headline TAKEs slide the clip out left via its PUSH outTransition
 * (see {@link HEADLINE_ILU_SLIDE_OUT_MS}). The headline before the intro must
 * instead stay on screen — keep the clip PLAYING past its end so Caspar holds
 * the clip's natural last frame, no forced freeze-frame, no slide, no cut.
 * The armed clone is `playing:true` + `noStarttime` (`playTime` null is
 * skipped in the media diff), so swapping it in emits zero commands and the
 * live clip just runs to EOF; it carries no `transitions`, so the postroll-end
 * layer removal hard-clears instead of PUSHing the held frame off.
 *
 * Which headline is "last" is only knowable at runtime (segment-scoped
 * generation cannot see the next segment's intro), so every headline part ships
 * this piece DORMANT — empty timelineObjects, no-op until `onSetAsNext` arms it
 * via `updatePieceInstance` when the actual next part is the intro (same
 * pattern as {@link createIdleLookPreviewPiece}).
 */
export const LAST_HEADLINE_HOLD_INTO_INTRO_MS = 1000

// Part-time when the hold piece enables — after the clip's in-anim, so the
// no-op clone is in place well before the intro Take would clear the layer.
export const HEADLINE_HOLD_CLIP_FRAME_MS = 3500

export const LAST_HEADLINE_HOLD_PIECE_SUFFIX = '_headline_hold'

export function createLastHeadlineHoldPiece(partExternalId: string, freezeAtMs: number): IBlueprintPiece {
	return literal<IBlueprintPiece>({
		enable: { start: freezeAtMs },
		externalId: `${partExternalId}${LAST_HEADLINE_HOLD_PIECE_SUFFIX}`,
		name: 'Last headline hold',
		lifespan: PieceLifespan.WithinPart,
		// Carry across the segment boundary: the next part is the intro.
		postrollDuration: LAST_HEADLINE_HOLD_INTO_INTRO_MS,
		sourceLayerId: SourceLayer.PgmLayerClear,
		outputLayerId: getOutputLayerForSourceLayer(SourceLayer.PgmLayerClear),
		content: {
			timelineObjects: [] as TimelineBlueprintExt[],
		},
	})
}

/**
 * The keep-playing object `onSetAsNext` writes into the dormant hold piece —
 * same file and mixer as the live headline ILU, `noStarttime` so the swap
 * emits zero commands and the clip just plays out to its last frame.
 */
export function createLastHeadlineHoldMediaObject(
	casparFile: string,
	mixer?: object,
	lengthMs?: number
): TimelineBlueprintExt<TSR.TimelineContentCCGMedia> {
	return literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
		id: '',
		enable: { start: 0 },
		layer: CasparCGLayers.CasparCGIluPlayer,
		priority: 2,
		content: {
			deviceType: TSR.DeviceType.CASPARCG,
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: casparFile,
			playing: true,
			noStarttime: true,
			loop: false,
			...(lengthMs !== undefined ? { length: lengthMs } : {}),
			...(mixer ? { mixer } : {}),
		},
	})
}

function createDoubleboxIluMediaTimelineObject(
	iluFile: string,
	isAdlib?: boolean,
	volume: number = DEFAULT_ILU_VOLUME,
	lengthMs?: number
): TimelineBlueprintExt<TSR.TimelineContentCCGMedia> {
	return literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
		id: '',
		enable: {
			start: 0,
		},
		layer: CasparCGLayers.CasparCGPgmIluPlayer,
		priority: 1 + (isAdlib ? 10 : 0),
		content: {
			deviceType: TSR.DeviceType.CASPARCG,
			type: TSR.TimelineContentTypeCasparCg.MEDIA,
			file: toCasparPlayPath(iluFile),
			// Hold last frame when the clip is shorter than the part — never CLEAR to blank.
			loop: false,
			...(lengthMs !== undefined ? { length: lengthMs } : {}),
			mixer: {
				crop: { ...PGM_DOUBLEBOX_ILU_CROP },
				fill: { ...PGM_DOUBLEBOX_ILU_FILL },
				volume,
			},
		},
	})
}

function getDoubleboxIluMediaObject(
	object: GraphicObjectBase,
	isAdlib?: boolean
): TimelineBlueprintExt<TSR.TimelineContentCCGMedia>[] {
	const iluFile = typeof object.attributes.iluFile === 'string' ? object.attributes.iluFile : undefined
	if (!iluFile || !isDoubleboxIlu(object)) {
		return []
	}
	return [
		createDoubleboxIluMediaTimelineObject(
			iluFile,
			isAdlib,
			resolveIluVolume(object),
			resolveIluMediaLengthMs(object)
		),
	]
}

function getIluZaverTimelineObjects(
	_config: StudioConfig,
	object: GraphicObjectBase,
	isAdlib?: boolean
): TimelineBlueprintExt[] {
	const iluFile = typeof object.attributes.iluFile === 'string' ? object.attributes.iluFile : undefined
	if (!iluFile || !isIluZaver(object)) {
		return []
	}

	// LED 115 with the pre-#100 DoubleBox window geometry (~68% ≈ “60%”), not
	// fullscreen. LED-only — the look is a plain fullscreen CAM + odporúčanie
	// L3D; a copy on the look ILU layer was the DoubleBox shell's left cutout
	// and floated over the cam once the frame left.
	const iluMixer = {
		crop: { ...PGM_DOUBLEBOX_ILU_CROP },
		fill: { ...PGM_DOUBLEBOX_ILU_FILL },
		volume: resolveIluVolume(object),
		opacity: 1,
	}
	const iluLengthMs = resolveIluMediaLengthMs(object)
	return [
		literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
			id: '',
			enable: { start: 0 },
			layer: CasparCGLayers.CasparCGIluPlayer,
			priority: 1 + (isAdlib ? 10 : 0),
			content: {
				deviceType: TSR.DeviceType.CASPARCG,
				type: TSR.TimelineContentTypeCasparCg.MEDIA,
				file: toCasparPlayPath(iluFile),
				loop: false,
				...(iluLengthMs !== undefined ? { length: iluLengthMs } : {}),
				mixer: { ...iluMixer },
			},
		}),
	]
}

/** PGM L3D HTML templates — LED allow-list is headline ILU + bg_loop only. */
const PGM_L3D_CLIP_NAMES = new Set([
	'gfx/l3d-headline',
	'gfx/l3d-tema',
	'gfx/l3d-syn',
	'gfx/l3d-mod',
	'gfx/l3d-predstavovak',
	'gfx/l3d-sjv',
	'gfx/l3d-sport',
	'gfx/l3d-odporucanie',
	'gfx/source',
])

function isPgmL3dGraphic(object: GraphicObjectBase): boolean {
	return PGM_L3D_CLIP_NAMES.has(normalizeGraphicClipName(object.clipName))
}

/** SJV/ŠPORT straps ride the whole manual part — the next Take's EMPTY clears them. */
const HOLD_L3D_CLIP_NAMES = new Set(['gfx/l3d-sjv', 'gfx/l3d-sport'])

/** Postroll that lets the outgoing headline template reach the next part's ADD as CG UPDATE. */
const HEADLINE_L3D_POSTROLL_MS = 3000

function getGraphicSourceLayer(object: GraphicObjectBase): SourceLayer {
	if (isDoubleboxIlu(object) || isIluZaver(object)) {
		// Media-only piece (no HTML); keep off the exclusive pgm group used by Camera/VT.
		return SourceLayer.LowerThird
	} else if (hasHeadlineIluFile(object)) {
		return SourceLayer.IluMedia
	} else if (object.clipName.match(/logo-bug/i)) {
		return SourceLayer.Logo
	} else if (isPocasieGraphic(object) || object.clipName.match(/fullscreen/i)) {
		return SourceLayer.GFX
	} else if (normalizeGraphicClipName(object.clipName) === 'gfx/subtitles') {
		return SourceLayer.PgmSubtitles
	} else if (normalizeGraphicClipName(object.clipName) === 'gfx/source') {
		// Own source layer: sharing PgmLowerThird made SRC and L3D-T prune each other.
		return SourceLayer.PgmSource
	} else if (isPgmL3dGraphic(object)) {
		// Separate Sofie source layer from LED headline ILU — otherwise processAndPrune
		// keeps only one WithinPart piece on LowerThird at start=0 (H3 dropped ILU PLAY).
		return SourceLayer.PgmLowerThird
	} else {
		return SourceLayer.LowerThird
	}
}
function getGraphicTlLayer(object: GraphicObjectBase): CasparCGLayers {
	if (object.clipName.match(/logo-bug/i)) {
		return CasparCGLayers.CasparCGGraphicsLogo
	} else if (isPocasieGraphic(object) || object.clipName.match(/fullscreen/i)) {
		// Fullscreen story GFX on PGM clip player — never displace LED bg loop.
		return CasparCGLayers.CasparCGClipPlayer2
	} else if (
		normalizeGraphicClipName(object.clipName) === 'gfx/l3d-headline' ||
		normalizeGraphicClipName(object.clipName) === 'gfx/l3d-mod'
	) {
		// Headline L3D and the opening MOD nameplate ride the dedicated clean-GFX
		// channel — unused during the opening, so the nameplate survives the look
		// A↔B swaps instead of being EMPTYed with the outgoing look's L3D layer.
		return CasparCGLayers.CasparCGGraphicsHeadline
	} else if (normalizeGraphicClipName(object.clipName) === 'gfx/subtitles') {
		// Clean-GFX channel: subtitles keep running across look A/B swaps during the clip.
		return CasparCGLayers.CasparCGGraphicsSubtitles
	} else if (
		normalizeGraphicClipName(object.clipName) === 'gfx/source' &&
		isTruthyAttribute(object.attributes.insideIlu)
	) {
		// Inside-ILU SRC must slide below db_loop: layer 117 sits between ILU 116 and db_loop 118.
		return CasparCGLayers.CasparCGGraphicsInsideIlu
	} else if (normalizeGraphicClipName(object.clipName) === 'gfx/source') {
		// Own CG layer (122, above L3D 121) so SRC and L3D-T can be on screen together.
		return CasparCGLayers.CasparCGGraphicsPgmSource
	} else if (isPgmL3dGraphic(object)) {
		// Non-headline L3Ds ride the active look feed so transitions remove them atomically.
		return CasparCGLayers.CasparCGGraphicsPgmLowerThird
	} else {
		return CasparCGLayers.CasparCGGraphicsLowerThird
	}
}

function getGraphicTlObject(
	config: StudioConfig,
	object: GraphicObjectBase,
	isAdlib?: boolean
): TimelineBlueprintExt[] {
	// DoubleBox story ILU: MEDIA only on PGM 115 — never headline-fallback chrome.
	if (isDoubleboxIlu(object)) {
		return getDoubleboxIluMediaObject(object, isAdlib)
	}

	// Závěr ILU: windowed MEDIA on LED 115 over bg_loop. CAM + L3DO stay on PGM.
	if (isIluZaver(object)) {
		return getIluZaverTimelineObjects(config, object, isAdlib)
	}

	// Počasie: transparent HTML over Full-look stack:
	// bg_loop stays on ClipPlayer2 (editorial bg-loop / fullBgLoop); bg_pocasie on ILU layer above it;
	// city-card HTML on PGM L3D.
	if (isPocasieGraphic(object)) {
		const fullscreenVisionMixerInput = getClipPlayerInput(config)
		const templateName = resolveCasparTemplateName('gfx/pocasie')
		const templateData = getTemplateAttributes(templateName, object.attributes)
		return [
			literal<TimelineBlueprintExt<TSR.TimelineContentCCGMedia>>({
				id: '',
				enable: { start: 0 },
				layer: CasparCGLayers.CasparCGPgmIluPlayer,
				priority: 0 + (isAdlib ? 10 : 0),
				content: {
					deviceType: TSR.DeviceType.CASPARCG,
					type: TSR.TimelineContentTypeCasparCg.MEDIA,
					file: toCasparPlayPath(DEFAULT_POCASIE_BG_FILE),
					loop: true,
					// bg_pocasie is a visual bed — pin 0 so rampVmixLookClipAudio
					// ramps to 0 (unset volume would ramp the .mov's audio to 1
					// and play it under the beds for the whole weather part).
					mixer: { volume: 0 },
				},
			}),
			literal<TimelineBlueprintExt<TSR.TimelineContentCCGTemplate>>({
				id: '',
				enable: { start: 0 },
				layer: CasparCGLayers.CasparCGGraphicsPgmLowerThird,
				priority: 1 + (isAdlib ? 10 : 0),
				content: {
					deviceType: TSR.DeviceType.CASPARCG,
					type: TSR.TimelineContentTypeCasparCg.TEMPLATE,
					templateType: 'html',
					name: templateName,
					data: { ...templateData },
					useStopCommand: true,
				},
			}),
			...createVMixTimelineObjects(fullscreenVisionMixerInput?.input || 0, config.casparcgLatency),
		]
	}

	const hasIlu = hasHeadlineIluFile(object)
	// Prerendered ILU: alpha .mov fullscreen on LED ILU layer — no HTML chrome.
	const headlineIluMediaObject = getHeadlineIluMediaObject(object, isAdlib)

	if (hasIlu) {
		return headlineIluMediaObject
	}

	// Headline is media-only now: without a prerendered clip there is no
	// Caspar HTML fallback to draw.
	if (normalizeGraphicClipName(object.clipName) === 'gfx/headline') {
		return []
	}

	const clipName = resolveCasparTemplateName(object.clipName)
	const fullscreenVisionMixerInput = getClipPlayerInput(config)
	const isFullscreen = isFullscreenGraphic(clipName)

	return [
		literal<TimelineBlueprintExt<TSR.TimelineContentCCGTemplate>>({
			id: '',
			enable: {
				start: 0, // piece.enable carries objectTime/duration
			},
			layer: getGraphicTlLayer(object),
			priority: 1 + (isAdlib ? 10 : 0),
			content: {
				deviceType: TSR.DeviceType.CASPARCG,
				type: TSR.TimelineContentTypeCasparCg.TEMPLATE,

				templateType: 'html',
				name: clipName,
				data: {
					...getTemplateAttributes(clipName, object.attributes),
				},
				useStopCommand: true,
			},
		}),
		...(isFullscreen
			? createVMixTimelineObjects(fullscreenVisionMixerInput?.input || 0, config.casparcgLatency)
			: []),
	]
}
function isHeadlineWithIlu(object: GraphicObjectBase): boolean {
	return hasHeadlineIluFile(object)
}

function getIluMediaFileName(object: GraphicObjectBase): string | undefined {
	if (isDoubleboxIlu(object) || isIluZaver(object) || isHeadlineWithIlu(object)) {
		const iluFile = object.attributes.iluFile
		return typeof iluFile === 'string' && iluFile.trim() ? iluFile : undefined
	}
	if (isPocasieGraphic(object)) {
		return DEFAULT_POCASIE_BG_FILE
	}
	return undefined
}

function getIluExpectedPackages(context: ICommonContext | undefined, object: GraphicObjectBase) {
	if (!context) {
		return undefined
	}

	if (isDoubleboxIlu(object) || isIluZaver(object)) {
		return [
			// No preview/thumbnail side effects — alpha .mov ILUs often crash PM workers
			// ("Restarting due to an error" → Sofie "ILU exists, but is not yet ready").
			createMediaFileExpectedPackage(
				context,
				object.attributes.iluFile as string,
				isIluZaver(object) ? [CasparCGLayers.CasparCGIluPlayer] : [CasparCGLayers.CasparCGPgmIluPlayer],
				{ includeSideEffects: false }
			),
		]
	}

	if (isPocasieGraphic(object)) {
		return [createMediaFileExpectedPackage(context, DEFAULT_POCASIE_BG_FILE, [CasparCGLayers.CasparCGPgmIluPlayer])]
	}

	if (!isHeadlineWithIlu(object)) {
		return undefined
	}

	return [
		createMediaFileExpectedPackage(
			context,
			object.attributes.iluFile as string,
			[CasparCGLayers.CasparCGIluPlayer],
			{
				includeSideEffects: false,
			}
		),
	]
}

function getGraphicTemplateData(object: GraphicObjectBase): GraphicObjectAttributes {
	if (isDoubleboxIlu(object) || isIluZaver(object)) {
		return getTemplateAttributes(object.clipName, object.attributes, { omitIluFile: true })
	}

	if (isPocasieGraphic(object)) {
		return getTemplateAttributes(resolveCasparTemplateName('gfx/pocasie'), object.attributes)
	}

	if (hasHeadlineIluFile(object)) {
		return getTemplateAttributes(object.clipName, object.attributes, { omitIluFile: true })
	}

	return getTemplateAttributes(resolveCasparTemplateName(object.clipName), object.attributes)
}

function parseGraphic(
	config: StudioConfig,
	object: GraphicObject | SteppedGraphicObject,
	context?: ICommonContext
): IBlueprintPiece {
	const sourceLayer = getGraphicSourceLayer(object)
	const lifespan = getGraphicLifespan(sourceLayer, object)
	const templateData = getGraphicTemplateData(object)
	const iluFileName = getIluMediaFileName(object)
	// Caspar PLAY does not need Package Manager READY. Transient PM worker failures
	// ("Restarting due to an error") otherwise band the timeline as NR.
	const ignoreIluMediaStatus = isHeadlineWithIlu(object) || isDoubleboxIlu(object) || isIluZaver(object)

	// ILU MEDIA must stay on the timeline until Take: RE duration is often the clip
	// length, which is shorter than the part. Ending the piece early CLEARs Caspar
	// even with loop:false (hold-last-frame only applies while the object is active).
	const holdIluUntilTake = isHeadlineWithIlu(object) || isDoubleboxIlu(object) || isIluZaver(object)

	// SJV/ŠPORT straps: a finite RE duration hides the L3D mid-part on overrun and
	// adds a second piece countdown in the UI. The part is manual — hold to Take.
	const holdL3dUntilTake = HOLD_L3D_CLIP_NAMES.has(normalizeGraphicClipName(object.clipName))

	// Pure l3d-headline template piece (not the headline ILU media piece).
	const headlineL3d = !hasHeadlineIluFile(object) && normalizeGraphicClipName(object.clipName) === 'gfx/l3d-headline'

	return {
		externalId: object.id,
		name: `${object.clipName} | ${Object.values<any>(object.attributes)
			.filter((v) => v !== 'true' && v !== 'false')
			.join(', ')}`, // todo - add info
		lifespan,
		sourceLayerId: sourceLayer,
		outputLayerId: getOutputLayerForSourceLayer(sourceLayer),
		content: {
			...(iluFileName ? { fileName: iluFileName } : {}),
			...(ignoreIluMediaStatus ? { ignoreMediaObjectStatus: true } : {}),
			timelineObjects: getGraphicTlObject(config, object, false),

			// Be careful the numbering of the current step is 1-based
			// so it should start from 1 for `NoraContent` (stepped graphics) !
			step: 'stepCount' in object.attributes ? { current: 1, count: object.attributes.stepCount } : undefined,
			templateData,
			// ToDo: This was the old way of doing it, but it doesn't work in R53:
			// payload: {
			// 	content: {
			// 		...object.attributes,
			// 		adlib: undefined,
			// 	},
			// 	manifest: '',
			// 	template: {
			// 		event: '',
			// 		layer: '',
			// 		name: object.clipName,
			// 	},
			// },
			previewRenderer: config.previewRenderer,
		},
		enable: {
			// Počasie fills the wipe cover — RE sends start:2 to outlive the sting,
			// which lands the map ~2s late and the CG ~2.8s after Take. The wipe
			// already covers the transition, so anchor the piece at Take instead;
			// applyL3dTakeOffsets lands the template at the cover cut.
			start: isPocasieGraphic(object) ? 0 : object.objectTime,
			duration:
				holdIluUntilTake || holdL3dUntilTake ? undefined : object.duration > 0 ? object.duration : undefined,
		},
		// Bridge the part boundary so a headline part following a headline part sends
		// CG UPDATE (animated text swap) instead of re-ADDing the template — a fresh
		// CEF instance briefly replays the previous text.
		postrollDuration: headlineL3d ? HEADLINE_L3D_POSTROLL_MS : undefined,
		prerollDuration: config.casparcgLatency,
		expectedPackages: getIluExpectedPackages(context, object),
	}
}
export function parseAdlibGraphic(
	config: StudioConfig,
	object: GraphicObjectBase,
	index: number,
	context?: ICommonContext
): IBlueprintAdLibPiece {
	const sourceLayer = getGraphicSourceLayer(object)
	const lifespan = getGraphicLifespan(sourceLayer, object)
	const isFullscreen = isFullscreenGraphic(object.clipName) || hasHeadlineIluFile(object)
	const templateData = getGraphicTemplateData(object)
	const iluFileName = getIluMediaFileName(object)
	const ignoreIluMediaStatus = isHeadlineWithIlu(object) || isDoubleboxIlu(object) || isIluZaver(object)

	return {
		externalId: object.id,
		name: `${object.clipName} | ${Object.values<string | number | boolean | undefined>(object.attributes)
			.map((v) => (typeof v === 'string' ? v : v?.toString()))
			.filter((v) => v !== 'true' && v !== 'false' && v !== undefined)
			.join(', ')}`, // todo - add info
		lifespan,
		sourceLayerId: sourceLayer,
		outputLayerId: getOutputLayerForSourceLayer(sourceLayer),
		prerollDuration: isFullscreen ? config.casparcgLatency : 0,
		content: {
			...(iluFileName ? { fileName: iluFileName } : {}),
			...(ignoreIluMediaStatus ? { ignoreMediaObjectStatus: true } : {}),
			timelineObjects: getGraphicTlObject(config, object, true),

			templateData,
			// payload: {
			// 	content: {
			// 		...object.attributes,
			// 		adlib: undefined,
			// 	},
			// 	manifest: '',
			// 	template: {
			// 		event: '',
			// 		layer: '',
			// 		name: object.clipName,
			// 	},
			// },
		},
		_rank: index, // todo - probably some offset for ordering
		expectedDuration: object.duration,
		expectedPackages: getIluExpectedPackages(context, object),
	}
}

export function parseGraphicsFromObjects(
	config: StudioConfig,
	objects: SomeObject[],
	context?: ICommonContext
): GraphicsResult {
	const graphicsObjects = objects.filter((o): o is GraphicObject => o.objectType === ObjectType.Graphic)
	// ZAVER+AVIZO veto: an active ilu-zaver marks the closing avízo (Full look) —
	// a leftover doublebox-ilu object must not draw the shell's left window on PGM.
	const hasIluZaver = partHasIluZaverObject(objects)

	// Editorial Počítadlo: not a plain graphic — it becomes the countup reveal
	// piece here (inside the adapter pipeline, so the wipe-end retime in
	// finalizeHypercomposedPart sees it), and only when the piece is in the rundown.
	const logoBug = graphicsObjects.find((o) => isLogoBugObject(o) && !o.isAdlib)
	const countupPieces =
		logoBug && context
			? [
					createCountupRevealPiece(context, config, logoBug.id, {
						startMs: logoBug.objectTime ?? 0,
						durationMs: logoBug.duration,
					}),
				]
			: []

	return {
		pieces: [
			...countupPieces,
			...graphicsObjects
				.filter((o) => !o.isAdlib && !isLogoBugObject(o) && !(hasIluZaver && isDoubleboxIlu(o)))
				.map((o) => parseGraphic(config, o, context)),
		],
		adLibPieces: graphicsObjects
			.filter((o) => !!o.isAdlib)
			.flatMap((o, i) => {
				if (!isLogoBugObject(o)) return [parseAdlibGraphic(config, o, i, context)]
				// Manual Počítadlo; without a context it cannot be built, and the retired plain template is never used.
				return context ? [createCountupRevealAdLib(context, config, o.id, i)] : []
			}),
	}
}
function getGraphicLifespan(sourceLayer: SourceLayer, object: GraphicObjectBase): PieceLifespan {
	if (sourceLayer === SourceLayer.Ticker) {
		return PieceLifespan.OutOnRundownEnd
	}

	if (sourceLayer === SourceLayer.Logo) {
		return PieceLifespan.OutOnRundownEnd
	}

	// LED závěr ILU: hang through Outro (outro.mov has a wipe-like IN — clearing LED
	// at Take to Outro flashes empty wall before the sting covers). Holds until rundown end.
	if (isIluZaver(object)) {
		return PieceLifespan.OutOnRundownEnd
	}

	if (
		sourceLayer === SourceLayer.Strap &&
		(!object.attributes['text'] ||
			(typeof object.attributes['text'] === 'string' && object.attributes['text'].match(/live/i)))
	) {
		return PieceLifespan.OutOnSegmentEnd
	}

	return PieceLifespan.WithinPart
}
