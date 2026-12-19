import {
	BlueprintResultRundown,
	ExtendedIngestRundown,
	IBlueprintRundown,
	IShowStyleUserContext,
	PlaylistTimingForwardTime,
	PlaylistTimingType,
} from '@sofie-automation/blueprints-integration'

import { EditorIngestPart } from '../../../code-copy/rundown-editor/index.js'
import { SpreadsheetIngestPart, SpreadsheetIngestRundown } from '../../../code-copy/spreadsheet-gateway/index.js'
import { resolveSegmentType } from '../../../common/definitions/rundownEditorTypes.js'
import { literal } from '../../../common/util.js'
import { PartType } from '../definitions/index.js'
import { beginVmixBedGeneration, declaredVmixBedForIngestSegment } from '../helpers/backgroundMusic.js'
import { RundownMetadata } from '../helpers/metadata.js'
import { beginLookSlotGeneration } from '../helpers/pgmLook.js'
import { normalizeEditorIngestPart, parseEditorPart } from '../sofie-editor-parsers/index.js'
import { parseSpreadsheetPart } from '../spreadsheet-parsers/index.js'
import { getBaseline } from './baseline.js'
import { getGlobalActions } from './globalActions.js'
import { getGlobalAdlibs } from './globalAdlibs.js'

export function getRundown(
	context: IShowStyleUserContext,
	ingestRundown: ExtendedIngestRundown
): BlueprintResultRundown {
	context.logDebug(
		'------------------------------- getRundown ----------------------------------------------------------------'
	)
	const isEditorIngest = ingestRundown.type === 'sofie-rundown-editor'
	const bedSegments = ingestRundown.segments.map((segment) => {
		const segmentType = segment.payload
			? resolveSegmentType(segment.payload)
			: resolveSegmentType({ name: segment.name })
		// Invalid parts cannot declare a bed — same classification the
		// converted part gets in generateParts. Payloads without a pieces
		// array are non-editor ingest; they carry no declarations anyway.
		const declarableParts = segment.parts?.filter((part) => {
			const partPayload = part.payload as EditorIngestPart | undefined
			if (!Array.isArray(partPayload?.pieces)) return true
			// getSegment picks the parser by ingest type: spreadsheet parts (e.g.
			// a rejected Titles part) must be classified by the spreadsheet parser.
			if (!isEditorIngest) {
				return parseSpreadsheetPart(partPayload).type !== PartType.Invalid
			}
			// parseEditorPart needs the internal objectTypes convertIngestData
			// produces; classify a clone — the normalization mutates pieces.
			const cloned: EditorIngestPart = {
				...partPayload,
				pieces: partPayload.pieces.map((piece) => ({ ...piece, attributes: { ...piece.attributes } })),
			}
			normalizeEditorIngestPart(cloned, part.name, segmentType)
			return parseEditorPart(cloned).type !== PartType.Invalid
		})
		return {
			externalId: segment.externalId,
			rank: segment.rank,
			name: segment.name,
			// Only explicit `bg-music` pieces own bed state — no sport/name fallback.
			declaresBed: declaredVmixBedForIngestSegment({ parts: declarableParts }),
		}
	})
	beginLookSlotGeneration(ingestRundown.externalId)
	beginVmixBedGeneration(ingestRundown.externalId, bedSegments)
	const rundownMetadata: RundownMetadata = {
		ingestType: ingestRundown.type,
		// Persists on the rundown document — getSegment rehydrates it for
		// lone segment regenerations after a worker restart.
		vmixBedSegments: bedSegments,
	}

	const timing: PlaylistTimingForwardTime = {
		type: PlaylistTimingType.ForwardTime,
		expectedStart: 0,
		expectedDuration: 0,
	}
	const rundown = literal<IBlueprintRundown>({
		// playlistExternalId: 'test-playlist', // Uncomment to test simple playlist grouping. See 'packages/blueprints/src/base/studio/manifest.ts' for more advanced grouping

		externalId: ingestRundown.externalId,
		name: ingestRundown.name,
		privateData: rundownMetadata,
		timing,
	})
	context.logDebug('rundown' + JSON.stringify(rundown))

	const res: BlueprintResultRundown = {
		rundown,
		globalAdLibPieces: getGlobalAdlibs(context),
		globalActions: getGlobalActions(context, ingestRundown),
		baseline: getBaseline(context),
	}

	if (ingestRundown.payload) {
		const payload = ingestRundown.payload as SpreadsheetIngestRundown
		// Guard against missing or faulty payload:
		if ((payload.externalId, payload.name, payload.expectedStart, payload.expectedEnd)) {
			timing.expectedStart = payload.expectedStart
			timing.expectedDuration = payload.expectedEnd - payload.expectedStart
		}
	}

	context.logDebug('res' + JSON.stringify(res))

	return res
}
