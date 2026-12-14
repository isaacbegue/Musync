import { describe, it, expect } from 'vitest';
import { adjustedNormalizationGain, normalizerControls } from '../src/services/audioDsp';
describe('normalizer controls', () => {
  it('bypasses correction at zero intensity for quiet and loud songs', () => {
    for (const gain of [0.25, 1, 4]) expect(adjustedNormalizationGain(gain, {normalizationIntensity: 0})).toBe(1);
  });
  it('adjusts quiet and loud correction independently', () => {
    expect(adjustedNormalizationGain(4, {quietGainDb: 0})).toBe(1);
    expect(adjustedNormalizationGain(0.25, {loudReductionDb: 0})).toBe(1);
    expect(adjustedNormalizationGain(4, {quietGainDb: 6})).toBeCloseTo(1.995, 2);
    expect(adjustedNormalizationGain(0.25, {loudReductionDb: 6})).toBeCloseTo(0.501, 2);
    expect(adjustedNormalizationGain(4, {quietGainDb: 6, normalizationIntensity: 50})).toBeCloseTo(1.413, 2);
  });
  it('migrates old preferences and bounds invalid settings', () => {
    expect(normalizerControls({})).toEqual({normalizationIntensity: 100, quietGainDb: 10, loudReductionDb: 12});
    expect(normalizerControls({normalizationIntensity: NaN, quietGainDb: 200, loudReductionDb: -3})).toEqual({normalizationIntensity: 100, quietGainDb: 18, loudReductionDb: 0});
  });
});
