import {
	BlueprintPlayoutPersistentStore,
	BlueprintSyncIngestNewData,
	BlueprintSyncIngestPartInstance,
	IBlueprintMutatablePart,
	ISyncIngestUpdateToPartInstanceContext,
} from '@sofie-automation/blueprints-integration'

import { SourceLayer } from './applyconfig/layers.js'
import { pieceInstancesHaveOutro, planVmixRecordingDeadlineReconcile } from './helpers/studioCalibration.js'

/**
 * Without this hook Core leaves current/next PartInstances on the last generated
 * `autoNext` / `expectedDuration` (job-worker `syncChangesToPartInstance.ts`:
 * if the blueprint omits the hook, ingest updates are not applied to instances).
 *
 * Copy the already-generated Part fields — do not re-derive AUTO here.
 */
export function syncIngestUpdateToPartInstance(
	context: ISyncIngestUpdateToPartInstanceContext,
	_existingPartInstance: BlueprintSyncIngestPartInstance,
	newData: BlueprintSyncIngestNewData,
	_playoutStatus: 'previous' | 'current' | 'next',
	_playoutPersistentState: BlueprintPlayoutPersistentStore<unknown>
): void {
	if (!newData.part) return

	const props: Partial<IBlueprintMutatablePart> = {
		autoNext: Boolean(newData.part.autoNext),
		// Core keeps the old duration when undefined is passed; 0 explicitly removes
		// timed auto-take behavior for an updated current/next PartInstance.
		expectedDuration: newData.part.expectedDuration ?? 0,
	}
	const updatedPartInstance = context.updatePartInstance(props)

	// The clock is not the whole instruction: an armed vMix recording end keyed to
	// the old timing must move with it — or be withdrawn when the duration is
	// removed — even when this instance is never re-armed. Only instances already
	// carrying recording pieces are touched; arming fresh stays with the
	// onSetAsNext/onTake hooks. vMix is stateful, so a stale stop would still fire
	// at the old deadline otherwise.
	// A previous instance is history: its recording pieces either already fired or
	// left the timeline with the part, and editing either way can only rewrite the
	// past — including reactivating a completed recording. Reconciliation belongs
	// to the live and upcoming parts only.
	if (_playoutStatus === 'previous') return

	const recordingPieces = (_existingPartInstance.pieceInstances ?? []).filter(
		(instance) => instance.piece.sourceLayerId === (SourceLayer.VmixRecording as string)
	)
	if (!recordingPieces.length) return

	// A completed stop is history, not an editable deadline. On the part currently
	// on air, once the armed deadline has passed vMix has already stopped — any
	// correction would reactivate the recording-ON (splitting one recording into
	// two with a gap) or shuffle an already-spent OFF. Restarting is a playout
	// decision, never an ingest edit.
	if (_playoutStatus === 'current') {
		const startedPlayback =
			_existingPartInstance.partInstance.timings?.reportedStartedPlayback ??
			_existingPartInstance.partInstance.timings?.plannedStartedPlayback
		if (typeof startedPlayback === 'number' && startedPlayback > 0) {
			const elapsedMs = Date.now() - startedPlayback
			const armedDeadlines = recordingPieces.flatMap((instance) => {
				if (instance.piece.externalId === 'outro_vmix_recording_stop') {
					// The boundary is the stop piece's own start: once it activates, the
					// stop is executing — editing anything now can reactivate the ON
					// underneath it and split the recording.
					const start = (instance.piece.enable as { start?: number })?.start
					return typeof start === 'number' ? [start] : []
				}
				const duration = (instance.piece.enable as { duration?: number })?.duration
				return typeof duration === 'number' ? [duration] : []
			})
			if (armedDeadlines.length && elapsedMs > Math.min(...armedDeadlines)) return
		}
	}
	// Use the duration Core actually accepted — updatePartInstance clamps the
	// request for parts already on air, and the recording deadline must match the
	// clock the part will really follow.
	const expectedDuration = updatedPartInstance.part?.expectedDuration ?? 0
	const durationMs =
		expectedDuration > 0 && pieceInstancesHaveOutro(_existingPartInstance.pieceInstances ?? [])
			? expectedDuration
			: undefined
	// The hook is synchronous and so are the context mutations — the pure plan
	// executes in order with no interleaving risk.
	const plan = planVmixRecordingDeadlineReconcile(_existingPartInstance.pieceInstances ?? [], durationMs)
	if (plan.removeIds.length) context.removePieceInstances(...plan.removeIds)
	for (const update of plan.updatePieces) context.updatePieceInstance(update.id, { enable: update.enable })
	for (const piece of plan.insertPieces) context.insertPieceInstance(piece)
}
