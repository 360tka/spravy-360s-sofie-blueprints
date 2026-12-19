---
sidebar_position: 8
---

# Rundown Baseline

The Rundown Baseline tells Sofie how the hardware in the studio should be configured when "at rest" (for example, when the Rundown in question is active but not yet playing). The Demo Blueprints' Rundown Baseline:

- Sets vMix PROGRAM and PREVIEW (preview is seeded with look A so the first stinger has a source), and the look A/B inputs' layers (Caspar look feed over the camera)
- Keeps vMix Overlay 1 on the clean-GFX input (Caspar ch4, transparent unless an editorial graphic is on air)
- Runs the opacity-0, phase-locked `db_loop` on both look slots so DoubleBox Takes reveal the frame instead of restarting it (invisible)
- Configures the Sisyfos audio channels
- In **rehearsal only**, until the first Take: the calibration frames (LED test frame, look-B frame, camera on look input B) — see `rehearsalCalibration` in the studio config

Activating the rundown does not start the LED background loop, the headline pod or the countup, and no graphics are played from the baseline: those come only from editorial Rundown Editor pieces and appear only while their piece is in the rundown. Activation does select look B on PROGRAM with the live camera beneath the feed; in rehearsal the calibration frames are visible until the first Take.
