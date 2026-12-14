// DSP limits are deliberately independent of the UI and browser for verification.
export const SAMPLE_CEILING = 0.98;
export const MAX_BUFFER_DURATION = 360;
export const MAX_ENCODED_BYTES = 24 * 1024 * 1024;
export const MAX_DECODED_BYTES = 128 * 1024 * 1024;

export function finiteClamp(value: number, min: number, max: number, fallback = min): number {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

// A final sample guard after EQ and boost. Linear at ordinary signal levels;
// gently bends the last 10% and bounds unexpected overloads below full scale.
export function safeSample(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  const magnitude = Math.abs(sample);
  if (magnitude <= 0.9) return sample;
  return Math.sign(sample) * (0.9 + (SAMPLE_CEILING - 0.9) *
    (1 - Math.exp(-(magnitude - 0.9) / (SAMPLE_CEILING - 0.9))));
}

export function createSafetyCurve(): Float32Array<ArrayBuffer> {
  return Float32Array.from({ length: 16385 }, (_, i) => safeSample((i / 16384) * 2 - 1));
}

export function normalizationGain(channels: readonly Float32Array[]): number {
  let squares = 0;
  let samples = 0;
  let peak = 0;
  for (const channel of channels) {
    for (const sample of channel) {
      if (!Number.isFinite(sample)) continue;
      squares += sample * sample;
      samples++;
      peak = Math.max(peak, Math.abs(sample));
    }
  }
  if (!samples || peak < 0.00001) return 1;
  const rms = Math.sqrt(squares / samples);
  // RMS normalization (not an EBU R128/LUFS or album ReplayGain analysis).
  // Analyze across the full adjustable range, retaining peak headroom.
  // User limits and intensity are applied separately so cached tracks update live.
  return Math.min(finiteClamp(Math.pow(10, -18 / 20) / rms, Math.pow(10, -24 / 20), Math.pow(10, 18 / 20), 1), 0.9 / peak);
}

export function boostGain(normalize: boolean, boost: boolean): number {
  return boost ? Math.pow(10, (normalize ? 2 : 4.5) / 20) : 1;
}

export function canBuffer(duration?: number | null): boolean {
  return typeof duration === 'number' && Number.isFinite(duration) && duration > 0 && duration <= MAX_BUFFER_DURATION;
}

export function normalizerControls(settings: { normalizationIntensity?: number; quietGainDb?: number; loudReductionDb?: number }) {
  return {
    normalizationIntensity: finiteClamp(settings.normalizationIntensity ?? 100, 0, 100, 100),
    quietGainDb: finiteClamp(settings.quietGainDb ?? 10, 0, 18, 10),
    loudReductionDb: finiteClamp(settings.loudReductionDb ?? 12, 0, 24, 12),
  };
}

export function adjustedNormalizationGain(baseGain: number, settings: Parameters<typeof normalizerControls>[0]): number {
  const controls = normalizerControls(settings);
  const db = finiteClamp(20 * Math.log10(baseGain), -controls.loudReductionDb, controls.quietGainDb, 0);
  return Math.pow(10, db * controls.normalizationIntensity / 100 / 20);
}
