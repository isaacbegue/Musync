// Reproducible browser DSP/gapless verification; needs Playwright and Chromium.
// PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs node tests/audio-browser.mjs
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
const playwright = process.env.PLAYWRIGHT_MODULE || 'playwright';
const { chromium } = await import(playwright.startsWith('/') ? pathToFileURL(playwright).href : playwright);
const { outputFiles } = await build({ entryPoints: ['src/services/audioEngine.ts'], bundle: true, format: 'iife', globalName: 'MusyncAudio', write: false });
const server = createServer((_, response) => response.end('<!doctype html><title>Musync audio verification</title>'));
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.addScriptTag({ content: outputFiles[0].text });
  const result = await page.evaluate(async () => {
    const sampleRate = 44100;
    const frames = 4410;
    const wav = (amplitude, count = frames) => {
      const bytes = new ArrayBuffer(44 + count * 2);
      const view = new DataView(bytes);
      const chars = (at, text) => [...text].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)));
      chars(0, 'RIFF'); view.setUint32(4, bytes.byteLength - 8, true); chars(8, 'WAVE'); chars(12, 'fmt ');
      view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
      view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
      chars(36, 'data'); view.setUint32(40, count * 2, true);
      // Two pieces of a continuous wave, with integral cycles at the boundary.
      for (let i = 0; i < count; i++) view.setInt16(44 + i * 2, Math.round(amplitude * 32767 * Math.sin(2 * Math.PI * 1000 * i / sampleRate)), true);
      return bytes;
    };
    const originalAudioContext = window.AudioContext;
    const originalFetch = window.fetch;
    async function render(settings, amplitude, split = true) {
      const context = new OfflineAudioContext(1, frames * 2 + 4096, sampleRate);
      Object.defineProperty(context, 'state', { get: () => 'running' });
      context.createMediaElementSource = () => context.createGain();
      window.AudioContext = class { constructor() { return context; } };
      window.fetch = async () => new Response(wav(amplitude, split ? frames : frames * 2));
      const engine = new MusyncAudio.AudioEngine();
      engine.setEqualizerSettings(settings);
      await engine.play('/fixture-one.wav', 0.1);
      if (split) await engine.preload('/fixture-two.wav', 0.1);
      const sourceStarts = [engine.currentSource.buffer.duration, engine.scheduledNext?.startsAt];
      const output = await context.startRendering();
      // dispose normally closes a realtime context; offline contexts cannot close.
      context.close = async () => {};
      engine.dispose();
      return { samples: [...output.getChannelData(0)], sourceStarts };
    }
    try {
      const plain = await render({ enabled: false, bands: [0, 0, 0, 0, 0], normalize: false, boost: false }, 0.1);
      const continuous = await render({ enabled: false, bands: [0, 0, 0, 0, 0], normalize: false, boost: false }, 0.1, false);
      const heavy = await render({ enabled: true, bands: [12, 12, 12, 12, 12], normalize: true, boost: true }, 0.99);
      const peak = Math.max(...heavy.samples.map(Math.abs));
      // Adjacent windows must retain the same RMS, including the scheduled join.
      const rms = (start, end) => Math.sqrt(plain.samples.slice(start, end).reduce((sum, value) => sum + value * value, 0) / (end - start));
      const windows = [rms(3000, 4000), rms(4000, 5000), rms(5000, 6000)];
      const differenceFromContinuous = Math.max(...plain.samples.map((value, index) => Math.abs(value - continuous.samples[index])));
      const nonFinite = heavy.samples.filter(value => !Number.isFinite(value)).length;
      return { sampleRate, sourceStarts: plain.sourceStarts, peak, nonFinite, windows, differenceFromContinuous, boundaryRmsRatio: Math.min(...windows) / Math.max(...windows) };
    } finally { window.AudioContext = originalAudioContext; window.fetch = originalFetch; }
  });
  console.log(JSON.stringify(result, null, 2));
  assert.equal(result.sourceStarts[0], result.sourceStarts[1], 'Next buffer must start on the exact end frame');
  assert.ok(result.peak > 0.05, 'DSP must still produce audible signal');
  assert.ok(result.peak <= 0.98001, 'Combined EQ/normalize/boost must stay under sample ceiling');
  assert.equal(result.nonFinite, 0);
  assert.ok(result.differenceFromContinuous < 0.00001, 'Split waveform must render identically to one continuous source');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
