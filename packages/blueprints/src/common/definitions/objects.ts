import { SpreadsheetIngestPiece } from '../../code-copy/spreadsheet-gateway/index.js'

export type SomeObject =
	| CameraObject
	| VideoObject
	| GraphicObject
	| SplitObject
	| RemoteObject
	| StudioGuestObject
	| GraphicObjectBase
	| SteppedGraphicObject

export type SomeAdlibPiece = VideoObject | GraphicObject

export enum ObjectType {
	Camera = 'camera',
	Video = 'video',
	Graphic = 'graphic',
	SteppedGraphic = 'stepped-graphic',
	Split = 'split',
	Remote = 'remote',
	StudioGuest = 'guest',
}

export interface BaseObject extends SpreadsheetIngestPiece {
	isAdlib?: boolean
	isStudioMon?: boolean
}

export interface CameraObject extends BaseObject {
	objectType: ObjectType.Camera
	attributes: {
		name: string
	}
}
export interface VideoObject extends BaseObject {
	objectType: ObjectType.Video
	adlibVariant?: string
	attributes: VideoObjectAttributes
}

/** Caspar play routing for layered video pieces from the Rundown Editor. */
export type VideoPlayLayer = 'effects' | 'background' | 'wipe' | 'led-pod'

export type VideoObjectAttributes = {
	fileName?: string
	sourceDuration?: number
	/** Seconds trimmed from the start of the clip (Caspar SEEK). */
	trimIn?: number
	/** Seconds trimmed from the end of the clip. */
	trimOut?: number
	/** Caspar mixer volume 0–1 normalized; values greater than 1 (up to 100) are interpreted as percent. Exactly 1 is full volume. */
	volume?: number
	/**
	 * `effects` = intro overlay (PGM layer 210);
	 * `background` = LED bg loop (layer 110);
	 * `wipe` = PGM EffectsPlayer overlay + delayed MEDIA route cut (look transition).
	 */
	playLayer?: VideoPlayLayer | string
	loop?: boolean | string
	/** Operator-facing wipe direction label (does not change the media file). */
	transition?: string
	/**
	 * Wipe cover-frame cut point in **milliseconds into the wipe file** (RE `cutPoint`).
	 * Resolve’s full cover on `wipe.mov` is source frames 19–20 @25fps (timeline
	 * 760–840 ms @50fps). Sofie schedules the on-air hard-cut at cutPoint + playout
	 * latency + ½-frame cover bias (`resolveWipeAirCutMs`; studio Setting
	 * `wipePlayoutLatencyMs` overrides the latency) so the default 380+380+10 snaps
	 * to ~780 ms — the cover centre — under PRELOAD. Do not treat 380 as “frame 19
	 * @50fps” of the mov; that label was a historical open-loop calibration split.
	 */
	cutPoint?: number
	/**
	 * Ingest provenance marker: the fileName was default-filled by normalization
	 * (blank editorial copy), not explicitly set. Duplicate resolution must never
	 * let a default-filled copy win over an editorially explicit duplicate.
	 */
	fileNameDefaulted?: boolean
	/**
	 * Original Rundown Editor layered piece type (`intro`/`bg-loop`/`wipe`/`outro`),
	 * preserved at ingest. `intro` and `outro` share the `effects` playLayer but are
	 * editorially distinct pieces on different Caspar layers — dedupe must never
	 * collapse them into each other.
	 */
	videoPieceType?: string
}
export interface GraphicObjectBase extends Omit<BaseObject, 'attributes'> {
	objectType: ObjectType.Graphic | ObjectType.SteppedGraphic
	adlibVariant?: string
	attributes: GraphicObjectAttributes
}
export interface GraphicObject extends GraphicObjectBase {
	objectType: ObjectType.Graphic
	attributes: GraphicObjectAttributes
}
export type GraphicObjectAttributes = {
	name?: string
	description?: string
	location?: string
	text?: string
	/** gfx/subtitles: RE-exported JSON `[{start,end,text}]` (ms from the piece start) — parsed in graphics.ts. */
	cues?: string
	title?: string
	subtitle?: string
	headline?: string
	subline?: string
	role?: string
	source?: string
	sourceEnabled?: boolean | string
	/** gfx/source: prepend "Zdroj: " (default on; only an explicit false reaches the template). */
	sourcePrefix?: boolean | string
	/** Render standalone gfx/source inside the DoubleBox ILU window bounds. */
	insideIlu?: boolean | string
	iluFile?: string
	/**
	 * @deprecated Ignored. Headline ILUs are always prerendered fullscreen
	 * alpha clips when `iluFile` is present; the HTML headline path is retired.
	 */
	iluPrerendered?: boolean | string
	/** @deprecated Ignored legacy alias kept for older rundown payloads. */
	iluFallback?: boolean | string
	url?: string
	pieceName?: string
	/**
	 * Weather city rows for gfx/weather.
	 * Prefer a JSON string from the editor; arrays are accepted from smoke fixtures.
	 */
	cities?: string
	/** SJV / Sport kicker label (e.g. SPRÁVY JEDNOU VETOU, ŠPORT). */
	kicker?: string
	rubrika?: string
	/**
	 * Weather bypass (default ON when absent): play premade animation instead of HTML.
	 */
	bypass?: boolean | string
	/** Media path for weather bypass / outro jingle (e.g. assets/weather, assets/outro). */
	fileName?: string
	/** Caspar mixer volume 0–1 for ILU MEDIA (default 0.5 in blueprints). */
	volume?: number
	sourceDuration?: number
}
/*
Note that we are not using the interfaces defined in Sofie,
because we would need to be able to have object attributes ingested
from the rundown editor which is currently not possible.

Ideally we'd have a step attribute as a `NoraContentSteps` interface.

*/
export interface SteppedGraphicObject extends GraphicObjectBase {
	objectType: ObjectType.SteppedGraphic
	attributes: SteppedGraphicObjectAttributes
}
export interface SteppedGraphicObjectAttributes extends GraphicObjectAttributes {
	stepCount: number
	[key: string]: string | number | boolean | undefined
}
export interface SplitObject extends BaseObject {
	objectType: ObjectType.Split
	attributes: {
		layout: string
		input1: string
		input2: string
	}
}
export interface RemoteObject extends BaseObject {
	objectType: ObjectType.Remote
	attributes: {
		source: string
	}
}

export interface StudioGuestObject extends BaseObject {
	objectType: ObjectType.StudioGuest
	attributes: {
		count: number
	}
}
