/**
 * Phase 4-3 — the pure viseme table and its hysteresis.
 *
 * Synthetic band vectors only: the mapping is a heuristic, so the contract is
 * "this shape reads as this viseme" plus "a blip never moves the mouth". On-
 * device calibration edits `VISEME_CLASSIFIER_TUNING`, not the tests' shapes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { CANONICAL_VISEMES } from '@soulbitsai/avatar-stage';
import {
    classifyViseme,
    createVisemeClassifier,
    SILENCE_VISEME,
    VISEME_CLASSIFIER_TUNING,
} from './visemeClassifier.js';

/** Bands whose shares are easy to reason about (they are normalised by sum). */
const bands = (low, midMid, midHigh, high) => ({ low, midMid, midHigh, high });

/** A speech-level RMS well above the silence and quiet gates. */
const LOUD = 0.2;

const VOWEL_TABLE = [
    ['aa — low band dominant (open jaw)', bands(0.5, 0.2, 0.15, 0.1), 'aa'],
    ['O — low-mid band dominant (rounded)', bands(0.2, 0.5, 0.2, 0.1), 'O'],
    ['U — mid-high dominant with almost no low energy', bands(0.05, 0.1, 0.6, 0.25), 'U'],
    ['E — mid-high dominant but low energy is present', bands(0.3, 0.2, 0.35, 0.15), 'E'],
    ['I — high band dominant (front vowel)', bands(0.1, 0.15, 0.3, 0.45), 'I'],
];

for (const [name, vector, expected] of VOWEL_TABLE) {
    test(`vowel table: ${name}`, () => {
        assert.equal(classifyViseme(LOUD, vector), expected);
    });
}

test('consonant table: quiet frames split on where the energy sits', () => {
    // A bilabial is a closed-lip burst: mid energy, nothing high.
    assert.equal(classifyViseme(0.05, bands(0.1, 0.6, 0.2, 0.1)), 'MB');
    // A fricative is hiss: most of it in mid-high/high.
    assert.equal(classifyViseme(0.05, bands(0.05, 0.2, 0.5, 0.25)), 'FV');
});

test('the same mid-heavy shape at speech level is a vowel, not a consonant', () => {
    // The consonant branch is gated on LOW rms only.
    assert.notEqual(classifyViseme(LOUD, bands(0.1, 0.6, 0.2, 0.1)), 'MB');
});

test('silence gate: rms at or below the threshold is always sil', () => {
    assert.equal(classifyViseme(0, bands(1, 1, 1, 1)), 'sil');
    assert.equal(classifyViseme(VISEME_CLASSIFIER_TUNING.silenceRms, bands(1, 1, 1, 1)), 'sil');
    assert.equal(classifyViseme(0.001, { low: 0, midMid: 0, midHigh: 0, high: 0 }), 'sil');
});

test('degenerate input degrades to sil instead of throwing', () => {
    assert.equal(classifyViseme(NaN, bands(1, 1, 1, 1)), 'sil');
    assert.equal(classifyViseme(Infinity, bands(1, 1, 1, 1)), 'sil');
    assert.equal(classifyViseme(LOUD, null), 'sil');
    assert.equal(classifyViseme(LOUD, undefined), 'sil');
    assert.equal(classifyViseme(LOUD, { low: -5, midMid: NaN, midHigh: 0, high: 0 }), 'sil');
});

test('every output is a canonical viseme', () => {
    const samples = [0, 0.01, 0.05, 0.15, 0.5, 1];
    const vectors = [
        bands(0, 0, 0, 0),
        bands(1, 0, 0, 0),
        bands(0, 1, 0, 0),
        bands(0, 0, 1, 0),
        bands(0, 0, 0, 1),
        bands(0.25, 0.25, 0.25, 0.25),
        bands(0.9, 0.05, 0.03, 0.02),
    ];
    for (const rms of samples) {
        for (const vector of vectors) {
            assert.ok(
                CANONICAL_VISEMES.includes(classifyViseme(rms, vector)),
                `non-canonical output for rms=${rms}`,
            );
        }
    }
});

test('tunables: one frozen object, every value finite and in a sane range', () => {
    assert.ok(Object.isFrozen(VISEME_CLASSIFIER_TUNING));
    const numericKeys = [
        'confirmFrames',
        'silenceRms',
        'quietRmsMax',
        'quietMidShare',
        'fricativeShare',
        'uMaxLowShare',
        'minBandEnergy',
    ];
    for (const key of numericKeys) {
        const value = VISEME_CLASSIFIER_TUNING[key];
        assert.equal(typeof value, 'number', `${key} must be a number`);
        assert.ok(Number.isFinite(value), `${key} must be finite`);
        assert.ok(value >= 0, `${key} must be non-negative`);
    }
    assert.ok(VISEME_CLASSIFIER_TUNING.confirmFrames >= 2, 'hysteresis needs at least two frames');
    assert.ok(VISEME_CLASSIFIER_TUNING.silenceRms < VISEME_CLASSIFIER_TUNING.quietRmsMax);
    assert.ok(VISEME_CLASSIFIER_TUNING.quietMidShare > 0 && VISEME_CLASSIFIER_TUNING.quietMidShare <= 1);
    assert.ok(VISEME_CLASSIFIER_TUNING.fricativeShare > 0 && VISEME_CLASSIFIER_TUNING.fricativeShare <= 1);
});

test('tunables actually drive the table (no hard-coded thresholds)', () => {
    const low = bands(0.5, 0.2, 0.15, 0.1);
    assert.equal(classifyViseme(LOUD, low), 'aa');
    // Raising the silence gate above this frame silences it.
    assert.equal(classifyViseme(LOUD, low, { silenceRms: 0.5 }), 'sil');
    // A band shape that is a vowel at speech level can be a consonant when the
    // quiet ceiling is raised over it.
    const midHeavy = bands(0.1, 0.6, 0.2, 0.1);
    assert.equal(classifyViseme(0.2, midHeavy, { quietRmsMax: 0.5 }), 'MB');
});

test('hysteresis confirms on the second identical frame', () => {
    const classifier = createVisemeClassifier();
    assert.equal(classifier.current(), SILENCE_VISEME);

    const first = classifier.classify(LOUD, bands(0.5, 0.2, 0.15, 0.1));
    assert.deepEqual(first, { viseme: 'sil', changed: false });
    assert.equal(classifier.pending(), 'aa');

    const second = classifier.classify(LOUD, bands(0.5, 0.2, 0.15, 0.1));
    assert.deepEqual(second, { viseme: 'aa', changed: true });
    assert.equal(classifier.pending(), null);

    const steady = classifier.classify(LOUD, bands(0.5, 0.2, 0.15, 0.1));
    assert.deepEqual(steady, { viseme: 'aa', changed: false });
});

test('hysteresis rejects a one-frame blip', () => {
    const classifier = createVisemeClassifier();
    const aa = bands(0.5, 0.2, 0.15, 0.1);
    const o = bands(0.2, 0.5, 0.2, 0.1);
    classifier.classify(LOUD, aa);
    classifier.classify(LOUD, aa);

    // One frame of O, then back to aa: the mouth never moved.
    assert.deepEqual(classifier.classify(LOUD, o), { viseme: 'aa', changed: false });
    assert.deepEqual(classifier.classify(LOUD, aa), { viseme: 'aa', changed: false });
    assert.equal(classifier.pending(), null);
    assert.equal(classifier.current(), 'aa');
});

test('hysteresis accepts two consecutive frames of the new shape', () => {
    const classifier = createVisemeClassifier();
    const aa = bands(0.5, 0.2, 0.15, 0.1);
    const o = bands(0.2, 0.5, 0.2, 0.1);
    classifier.classify(LOUD, aa);
    classifier.classify(LOUD, aa);

    assert.deepEqual(classifier.classify(LOUD, o), { viseme: 'aa', changed: false });
    assert.deepEqual(classifier.classify(LOUD, o), { viseme: 'O', changed: true });
});

test('silence returns to sil through the same confirmation path', () => {
    const classifier = createVisemeClassifier();
    classifier.classify(LOUD, bands(0.5, 0.2, 0.15, 0.1));
    classifier.classify(LOUD, bands(0.5, 0.2, 0.15, 0.1));
    assert.equal(classifier.current(), 'aa');

    assert.deepEqual(classifier.classify(0, bands(0, 0, 0, 0)), { viseme: 'aa', changed: false });
    assert.deepEqual(classifier.classify(0, bands(0, 0, 0, 0)), { viseme: 'sil', changed: true });
});

test('reset forgets the pending candidate and snaps to sil', () => {
    const classifier = createVisemeClassifier();
    classifier.classify(LOUD, bands(0.5, 0.2, 0.15, 0.1));
    assert.equal(classifier.pending(), 'aa');

    classifier.reset();
    assert.equal(classifier.current(), 'sil');
    assert.equal(classifier.pending(), null);

    // The next single frame starts counting from one again.
    assert.deepEqual(
        classifier.classify(LOUD, bands(0.5, 0.2, 0.15, 0.1)),
        { viseme: 'sil', changed: false },
    );
});

test('reset accepts a canonical viseme and ignores junk', () => {
    const classifier = createVisemeClassifier();
    classifier.reset('O');
    assert.equal(classifier.current(), 'O');
    classifier.reset('not-a-viseme');
    assert.equal(classifier.current(), SILENCE_VISEME);
});

test('confirmFrames is tunable (1 restores instant switching)', () => {
    const classifier = createVisemeClassifier({ confirmFrames: 1 });
    assert.deepEqual(
        classifier.classify(LOUD, bands(0.5, 0.2, 0.15, 0.1)),
        { viseme: 'aa', changed: true },
    );
    assert.deepEqual(
        classifier.classify(LOUD, bands(0.2, 0.5, 0.2, 0.1)),
        { viseme: 'O', changed: true },
    );
});
