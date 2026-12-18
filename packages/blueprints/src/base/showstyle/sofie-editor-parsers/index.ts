import { IRundownUserContext, SofieIngestSegment } from '@sofie-automation/blueprints-integration'

import { EditorIngestPart, EditorIngestSegment } from '../../../code-copy/rundown-editor/index.js'
import { ObjectType, VideoObject } from '../../../common/definitions/objects.js'
import {
	DEFAULT_WIPE_FILE,
	isRundownEditorGraphicPieceType,
	normalizeRundownEditorLayeredVideoPieceType,
	playLayerForVideoPieceType,
	resolveSegmentType,
} from '../../../common/definitions/rundownEditorTypes.js'
import { t } from '../../../common/util.js'
import { AllProps, PartProps, SegmentProps, SegmentType } from '../definitions/index.js'
import { DEFAULT_BG_LOOP_FILE, isLayeredVideoObject, normalizeLayeredVideoFileName } from '../helpers/clips.js'
import { DEFAULT_OUTRO_FILE } from '../helpers/graphics.js'
import { LED_POD_HEADLINE_FILE } from '../helpers/ledPodHeadline.js'
import { getDemoClipPath } from '../helpers/mediaPackages.js'
import { createInvalidProps } from '../spreadsheet-parsers/invalid.js'
import { parseCamera } from './camera.js'
import { parseDVE } from './dve.js'
import { parseGfx } from './gfx.js'
import { parseGuest } from './guest.js'
import { parseIntro } from './intro.js'
import { parseLayeredVideo } from './layeredVideo.js'
import { parseRemote } from './remote.js'
import { parseOpener } from './titles.js'
import { parseVO } from './vo.js'
import { parseVT } from './vt.js'

function normalizeGenericGraphicTemplate(template: unknown): string {
	const clipName = typeof template === 'string' ? template.trim() : ''
	if (!clipName) return ''
	const lower = clipName.toLowerCase()
	const withoutPrefix = lower.startsWith('gfx/') ? lower.slice(4) : lower
	// Retired RE piece — still accept legacy template attrs, play as l3d-syn.
	if (withoutPrefix === 'l3d-predstavovak') {
		return 'gfx/l3d-syn'
	}
	if (lower.startsWith('gfx/')) return clipName
	if (isRundownEditorGraphicPieceType(clipName)) return 'gfx/' + withoutPrefix
	return clipName
}

function hasCameraPiece(part: EditorIngestPart): boolean {
	return part.pieces.some((piece) => (piece.objectType as ObjectType) === ObjectType.Camera)
}

/** True when the part has a take-over VT/VO clip (not intro / bg-loop / wipe). */
function hasMainVideoPiece(part: EditorIngestPart): boolean {
	return part.pieces.some((piece) => {
		if ((piece.objectType as ObjectType) !== ObjectType.Video) return false
		return !isLayeredVideoObject(piece as VideoObject)
	})
}

/** True when the part has at least one wipe / bg-loop / intro overlay video. */
function hasLayeredVideoPiece(part: EditorIngestPart): boolean {
	return part.pieces.some((piece) => {
		if ((piece.objectType as ObjectType) !== ObjectType.Video) return false
		return isLayeredVideoObject(piece as VideoObject)
	})
}

function hasGraphicPiece(part: EditorIngestPart): boolean {
	return part.pieces.some(
		(piece) =>
			(piece.objectType as ObjectType) === ObjectType.Graphic ||
			(piece.objectType as ObjectType) === ObjectType.SteppedGraphic
	)
}

export function parseEditorPart(partPayload: EditorIngestPart): PartProps<AllProps> {
	const partType = partPayload.type ?? ''

	if (partType.match(/doublebox|double-box/i)) {
		return hasCameraPiece(partPayload) ? parseCamera(partPayload) : parseGfx(partPayload)
	}
	if (partType.match(/ilu/i)) {
		return hasCameraPiece(partPayload) ? parseCamera(partPayload) : parseGfx(partPayload)
	}
	if (partType.match(/syn/i)) {
		return parseVO(partPayload)
	}
	if (partType.match(/cam/i)) {
		return parseCamera(partPayload)
	}
	if (partType.match(/dve/i)) {
		return parseDVE(partPayload)
	}
	if (partType.match(/gfx/i)) {
		if (hasGraphicPiece(partPayload)) {
			return parseGfx(partPayload)
		}
		// Operator recovery: GFX + plain video-only was used for overlay intros → Intro.
		if (hasMainVideoPiece(partPayload)) {
			return parseIntro(partPayload)
		}
		// Wipe / bg-loop only — not GFX (no graphic) and not Intro (no overlay clip).
		if (hasLayeredVideoPiece(partPayload)) {
			return parseLayeredVideo(partPayload)
		}
		return parseGfx(partPayload)
	}
	if (partType.match(/outro/i)) {
		if (hasMainVideoPiece(partPayload) || hasLayeredVideoPiece(partPayload)) {
			return parseIntro(partPayload)
		}
		return createInvalidProps(t('Outro part requires an outro overlay video piece.'), partPayload)
	}
	if (partType.match(/intro/i)) {
		return parseIntro(partPayload)
	}
	if (/^(remi|remote)$/i.test(partType)) {
		return parseRemote(partPayload)
	}
	if (partType.match(/guest/i)) {
		return parseGuest(partPayload)
	}
	if (partType.match(/titles/i)) {
		return parseOpener(partPayload)
	}
	if (partType.match(/vo/i)) {
		return parseVO(partPayload)
	}
	// VID / SOT / clip / video are sometimes used as part labels; VT / FULL / PACKAGE are standard.
	if (/^(vt|full|package|vid|sot|clip|video)$/i.test(partType)) {
		return parseVT(partPayload)
	}

	// Content fallback: a part whose only (or primary) object is a take-over video file.
	if (hasMainVideoPiece(partPayload)) {
		return parseVT(partPayload)
	}
	// Wipe / bg-loop alone on an unknown part type.
	if (hasLayeredVideoPiece(partPayload)) {
		return parseLayeredVideo(partPayload)
	}

	return createInvalidProps(t('Unknown part type'), partPayload)
}

/**
 * Rewrites raw Rundown Editor pieces into internal form in place — objectType
 * → Video/Graphic, clipName resolution, ms durations — the mapping
 * {@link convertIngestData} applies before {@link parseEditorPart}. Callers
 * classifying shared ingest data must pass a clone: this mutates the payload
 * and its pieces.
 */
export function normalizeEditorIngestPart(
	partPayload: EditorIngestPart,
	partName: string | undefined,
	segmentType: SegmentType
): void {
	// Logo + countup: first DoubleBox Take reveals `gfx/logo-counter` (not baseline / not per-part gfx/logo-bug).
	partPayload.pieces = partPayload.pieces.filter((piece) => piece.objectType.trim().toLowerCase() !== 'logo-bug')

	partPayload.pieces.forEach((piece) => {
		if ((piece.objectType as ObjectType) === ObjectType.Graphic) {
			piece.clipName = normalizeGenericGraphicTemplate(piece.attributes.template)
		} else if ((piece.objectType as ObjectType) === ObjectType.Video) {
			piece.clipName = piece.attributes.fileName as string
		}

		piece.duration = (piece.duration ?? 0) * 1000
		if (piece.objectTime === undefined || piece.objectTime === null || Number.isNaN(piece.objectTime)) {
			piece.objectTime = 0
		} else {
			piece.objectTime = piece.objectTime * 1000
		}

		const layeredType = normalizeRundownEditorLayeredVideoPieceType(piece.objectType)
		if (layeredType) {
			const playLayer = playLayerForVideoPieceType(layeredType)
			const hasExplicitFileName =
				typeof piece.attributes.fileName === 'string' && Boolean(piece.attributes.fileName.trim())
			const rawFileName =
				playLayer === 'led-pod'
					? LED_POD_HEADLINE_FILE
					: (typeof piece.attributes.fileName === 'string' && piece.attributes.fileName.trim()) ||
						(playLayer === 'background' ? DEFAULT_BG_LOOP_FILE : '') ||
						(playLayer === 'wipe' ? DEFAULT_WIPE_FILE : '') ||
						(playLayer === 'effects' && layeredType === 'outro' ? DEFAULT_OUTRO_FILE : '')
			const fileName = rawFileName ? normalizeLayeredVideoFileName(playLayer, rawFileName) : ''

			piece.objectType = ObjectType.Video
			piece.clipName = fileName
			piece.attributes = {
				...piece.attributes,
				fileName: fileName || piece.attributes.fileName,
				playLayer,
				// Provenance for duplicate resolution: a default-filled blank copy must never
				// win over an editorially filled duplicate, even when both end up with a fileName.
				videoPieceType: layeredType,
				...(fileName && !hasExplicitFileName ? { fileNameDefaulted: true } : {}),
				...(playLayer === 'background' && piece.attributes.loop === undefined ? { loop: true } : {}),
			}
		} else if (isRundownEditorGraphicPieceType(piece.objectType)) {
			let graphicPieceType = piece.objectType.trim().toLowerCase()
			// Opening/intro presenter L3D must be `l3d-mod`.
			// Retired guest/topic `l3d-predstavovak` → `l3d-syn` (RE no longer ships it).
			if (graphicPieceType === 'l3d-predstavovak') {
				graphicPieceType = segmentType === SegmentType.OPENING ? 'l3d-mod' : 'l3d-syn'
			}
			piece.clipName = graphicPieceType === 'weather' ? 'gfx/pocasie' : 'gfx/' + graphicPieceType
			piece.objectType = ObjectType.Graphic

			// Pass piece name to template as an attribute if it exists
			if (piece.name) {
				piece.attributes.pieceName = piece.name
			}

			// Legacy spravy/<rundownId>/clips/… → flat clips/<file>
			const iluFile = piece.attributes.iluFile
			if (typeof iluFile === 'string' && iluFile.trim()) {
				piece.attributes.iluFile = getDemoClipPath(undefined, iluFile)
			}
		}

		// Stale závěr/avízo pieces can arrive either as RE `headline` pieces or as
		// already-generic `gfx/headline` graphics. On a DoubleBox part, coerce both
		// forms so ILU gets PGM window FILL instead of the retired fullscreen path.
		if (
			(piece.objectType as ObjectType) === ObjectType.Graphic &&
			/doublebox|double-box/i.test(String(partPayload.type || partName || '')) &&
			typeof piece.clipName === 'string' &&
			piece.clipName.trim().toLowerCase() === 'gfx/headline' &&
			typeof piece.attributes.iluFile === 'string' &&
			piece.attributes.iluFile.trim()
		) {
			piece.clipName = 'gfx/doublebox-ilu'
			delete piece.attributes.iluPrerendered
			delete piece.attributes.bypass
		}
	})
}

/**
 * This function converts from raw ingest segments to parsed segments, we
 * make sure to parse to the data structure originally used by the
 * Editor
 * @param context
 * @param ingestSegment The segment from the rundown editor
 * @returns Intermediate data type used to generate parts
 */
export function convertIngestData(context: IRundownUserContext, ingestSegment: SofieIngestSegment): SegmentProps {
	const parts: PartProps<AllProps>[] = []
	let type = resolveSegmentType({ name: ingestSegment.name })

	if (ingestSegment.payload) {
		const payload = ingestSegment.payload as EditorIngestSegment
		type = resolveSegmentType(payload)

		ingestSegment.parts.forEach((part) => {
			const partPayload = part.payload as EditorIngestPart
			normalizeEditorIngestPart(partPayload, part.name, type)
			parts.push(parseEditorPart(partPayload))
		})
	} else {
		context.logError('Missing segment payload')
	}

	// Adlib is driven only by explicit attributes.adlib; missing objectTime defaults to 0 above.
	parts.forEach((part) => {
		part.objects.forEach((piece) => {
			const adlibAttr = (piece.attributes as { adlib?: string | boolean }).adlib
			if (adlibAttr === true || adlibAttr === 'true') {
				piece.isAdlib = true
			} else if (adlibAttr === false || adlibAttr === 'false') {
				piece.isAdlib = false
			}
		})
	})

	return {
		parts,
		type,
		payload: {
			name: ingestSegment.name,
			externalId: ingestSegment.externalId,
			rank: ingestSegment.rank,
		},
	}
}
