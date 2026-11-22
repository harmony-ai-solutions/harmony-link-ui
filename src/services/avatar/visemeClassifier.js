/**
 * Pure RMS/band → canonical viseme classifier (avatar 4-3).
 *
 * **Moved to the shared package (avatar-stage `src/lipsync.ts`, phase 5-3):**
 * both hosts must consume ONE classifier implementation ("export it from the
 * package, do not fork" — 5-3 spec). This module is now a re-export of
 * `@soulbitsai/avatar-stage`; behavior parity was proven mechanically at port
 * time (170,404 comparisons vs this implementation, 0 mismatches).
 *
 * The engine's TTS is whole-utterance audio with no phoneme or viseme timings,
 * so the only mouth-timing source is the waveform the host is already playing.
 * The classifier turns the analyzer's coarse features
 * (`rms` + `bands {low, midMid, midHigh, high}`) into one of the canonical
 * visemes (`sil, aa, E, I, O, U, MB, FV, …`).
 *
 * It remains deliberately PURE — no DOM, no clock, no state outside the
 * returned hysteresis helper — so the mapping stays table-testable under
 * `node --test`. The local table tests now run against the shared
 * implementation through this re-export (the wiring is what they pin).
 *
 * Tunables live in the frozen `VISEME_CLASSIFIER_TUNING` (shared defaults;
 * calibration is on-device, conservative defaults ship). Amplitude envelope
 * composition: the package exports `envelopeStep` (time-based attack/release);
 * the gain half is a host one-liner — see `lipSync.js`.
 */

export {
    SILENCE_VISEME,
    VISEME_CLASSIFIER_TUNING,
    classifyViseme,
    createVisemeClassifier,
} from '@soulbitsai/avatar-stage';
