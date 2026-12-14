import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boostGain, canBuffer, createSafetyCurve, finiteClamp, normalizationGain, safeSample, SAMPLE_CEILING } from '../src/services/audioDsp.ts';
import { MusyncMediaSession } from '../src/services/mediaSession.ts';

test('guard bounds both polarities and overloads while preserving ordinary samples', () => {
  for (let sample = -20; sample <= 20; sample += 0.001) {
    assert.ok(Math.abs(safeSample(sample)) <= SAMPLE_CEILING);
    assert.ok(Math.abs(safeSample(sample) + safeSample(-sample)) < 1e-10);
    if (Math.abs(sample) <= 0.9) assert.equal(safeSample(sample), sample);
  }
  const curve = createSafetyCurve();
  assert.equal(curve[8192], 0);
  assert.ok([...curve].every(Number.isFinite));
  assert.equal(safeSample(NaN), 0);
});

test('RMS normalization converges quiet and loud signals while preserving peak headroom', () => {
  const quiet = new Float32Array(4096).fill(0.05);
  const loud = new Float32Array(4096).fill(0.4);
  const quietGain = normalizationGain([quiet]);
  const loudGain = normalizationGain([loud]);
  assert.ok(Math.abs(quietGain * 0.05 - loudGain * 0.4) < 1e-6);
  const impulsive = new Float32Array(4096).fill(0.01);
  impulsive[100] = 0.99;
  assert.ok(normalizationGain([impulsive]) * 0.99 <= 0.900001);
  assert.equal(normalizationGain([new Float32Array(400)]), 1);
  assert.equal(normalizationGain([new Float32Array([NaN, Infinity])]), 1);
});

test('combined normalize+boost is smaller than boost alone', () => {
  assert.equal(boostGain(false, false), 1);
  assert.equal(boostGain(true, false), 1);
  assert.ok(boostGain(true, true) > 1);
  assert.ok(boostGain(true, true) < boostGain(false, true));
});

test('buffering excludes unknown, nonfinite and overlong tracks', () => {
  for (const duration of [null, undefined, 0, -1, NaN, Infinity, 361]) assert.equal(canBuffer(duration), false);
  for (const duration of [0.1, 180, 360]) assert.equal(canBuffer(duration), true);
  assert.equal(finiteClamp(NaN, 0, 1, 0.5), 0.5);
  assert.equal(finiteClamp(-3, 0, 1), 0);
});

test('media session exposes headphone transports, clamps seeks and clears handlers', () => {
  const handlers = new Map();
  const positionStates = [];
  const platformSession = { setActionHandler: (name, handler) => handlers.set(name, handler), setPositionState: state => positionStates.push(state) };
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalMetadata = globalThis.MediaMetadata;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaSession: platformSession } });
  globalThis.MediaMetadata = class { constructor(data) { Object.assign(this, data); } };
  try {
    const events = [];
    const session = new MusyncMediaSession();
    session.setHandlers({ play: () => events.push('play'), pause: () => events.push('pause'), next: () => events.push('next'), previous: () => events.push('previous'), seek: pos => events.push(pos) });
    session.setTrack({ title: 'Prueba', artist: 'Musync', album: 'Test' });
    session.setPlaybackState(true);
    session.setPosition(25, 30);
    handlers.get('play')({}); handlers.get('pause')({}); handlers.get('nexttrack')({}); handlers.get('previoustrack')({});
    handlers.get('seekto')({ seekTime: 90 });
    handlers.get('seekbackward')({ seekOffset: 90 });
    assert.deepEqual(events, ['play', 'pause', 'next', 'previous', 30, 0]);
    assert.equal(platformSession.metadata.title, 'Prueba');
    assert.equal(platformSession.playbackState, 'playing');
    assert.deepEqual(positionStates.at(-1), { duration: 30, position: 25, playbackRate: 1 });
    session.setPosition(Infinity, NaN);
    assert.equal(positionStates.at(-1), undefined);
    session.clear();
    assert.ok([...handlers.values()].every(handler => handler === null));
    assert.equal(platformSession.playbackState, 'none');
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else delete globalThis.navigator;
    globalThis.MediaMetadata = originalMetadata;
  }
});

class FakeParam {
  value = 1;
  events = [];
  setValueAtTime(value, time) { this.value = value; this.events.push([value, time]); }
  setTargetAtTime(value) { this.value = value; }
  cancelScheduledValues() {}
  exponentialRampToValueAtTime(value) { this.value = value; }
}
class FakeNode {
  gain = new FakeParam(); frequency = new FakeParam(); Q = new FakeParam();
  threshold = new FakeParam(); knee = new FakeParam(); ratio = new FakeParam(); attack = new FakeParam(); release = new FakeParam();
  connect() {} disconnect() {} stop() { this.stopped = true; }
  start(time, offset) { this.started = { time, offset }; }
}
class FakeAudio extends EventTarget {
  src = ''; currentTime = 0; duration = 10; volume = 1;
  playError = null; playCount = 0;
  async play() { this.playCount++; if (this.playError) throw this.playError; }
  pause() {} load() {}
  getAttribute() { return this.src; }
  removeAttribute() { this.src = ''; }
}
class FakeContext {
  static instances = [];
  state = 'running'; currentTime = 0; destination = new FakeNode(); sources = [];
  constructor() { FakeContext.instances.push(this); }
  createGain() { return new FakeNode(); }
  createDynamicsCompressor() { return new FakeNode(); }
  createBiquadFilter() { return new FakeNode(); }
  createWaveShaper() { return new FakeNode(); }
  createAnalyser() { return new FakeNode(); }
  createMediaElementSource() { return new FakeNode(); }
  createOscillator() { return new FakeNode(); }
  createBufferSource() { const node = new FakeNode(); this.sources.push(node); return node; }
  async decodeAudioData() { return { duration: 10, length: 10, numberOfChannels: 1, getChannelData: () => new Float32Array(10).fill(0.1) }; }
  async resume() { this.state = 'running'; }
  async close() {}
}
globalThis.Audio = FakeAudio;
globalThis.window = { AudioContext: FakeContext };
const { AudioEngine } = await import('../src/services/audioEngine.ts');

function withEngine(run) {
  return async () => {
    const fetchBefore = globalThis.fetch;
    globalThis.fetch = async () => new Response(new Uint8Array(8));
    const engine = new AudioEngine();
    try { await run(engine); }
    finally { engine.dispose(); globalThis.fetch = fetchBefore; }
  };
}

test('schedules the next source on the exact audio boundary and promotes without replaying', withEngine(async engine => {
  const changed = [];
  let ended = 0;
  engine.onTrackChange(path => changed.push(path));
  engine.onEnded(() => ended++);
  await engine.play('/first.flac', 10);
  await engine.preload('/second.flac', 10);
  const ctx = FakeContext.instances.at(-1);
  assert.equal(ctx.sources.length, 2);
  assert.deepEqual(ctx.sources[0].started, { time: 0, offset: 0 });
  assert.deepEqual(ctx.sources[1].started, { time: 10, offset: 0 });
  ctx.currentTime = 10;
  ctx.sources[0].onended();
  assert.deepEqual(changed, ['/second.flac']);
  assert.equal(ended, 0);
  assert.equal(engine.getPosition(), 0);
  ctx.currentTime = 20;
  ctx.sources[1].onended();
  assert.equal(ended, 1);
}));

test('repeat-one shares buffer but still reports each occurrence', withEngine(async engine => {
  const changes = [];
  engine.onTrackChange(path => changes.push(path));
  await engine.play('/repeat.flac', 10);
  await engine.preload('/repeat.flac', 10);
  const ctx = FakeContext.instances.at(-1);
  assert.equal(ctx.sources[0].buffer, ctx.sources[1].buffer);
  ctx.currentTime = 10;
  ctx.sources[0].onended();
  assert.deepEqual(changes, ['/repeat.flac']);
}));

test('pause cancels scheduled audio; resume and seek reschedule from the preserved position', withEngine(async engine => {
  await engine.play('/one.flac', 10);
  await engine.preload('/two.flac', 10);
  const ctx = FakeContext.instances.at(-1);
  ctx.currentTime = 3;
  engine.pause();
  assert.equal(engine.getPosition(), 3);
  assert.equal(ctx.sources[1].stopped, true);
  assert.equal(ctx.sources[1].onended, null);
  ctx.currentTime = 20;
  await engine.resume();
  assert.deepEqual(ctx.sources[2].started, { time: 20, offset: 3 });
  assert.equal(ctx.sources[3].started.time, 27);
  engine.seek(8);
  assert.equal(ctx.sources.at(-1).started.time, 22);
  engine.seek(-5);
  assert.equal(engine.getPosition(), 0);
}));

test('changing the queued next song cancels its source and prevents an unwanted transition', withEngine(async engine => {
  await engine.play('/one.flac', 10);
  await engine.preload('/removed.flac', 10);
  const ctx = FakeContext.instances.at(-1);
  await engine.preload('/replacement.flac', 10);
  assert.equal(ctx.sources[1].stopped, true);
  assert.equal(ctx.sources[2].started.time, 10);
  await engine.preload(null);
  assert.equal(ctx.sources[2].stopped, true);
}));

test('stream completion calls next handler and playback failures remain visible', withEngine(async engine => {
  let ended = 0;
  engine.onEnded(() => ended++);
  await engine.play('/long.flac', 900);
  assert.equal(engine.getPlaybackMode(), 'stream');
  engine.audioElement.dispatchEvent(new Event('ended'));
  assert.equal(ended, 1);
  engine.audioElement.playError = new DOMException('Denied', 'NotAllowedError');
  await assert.rejects(engine.play('/denied.flac', 900), { name: 'NotAllowedError' });
  assert.equal(engine.audioElement.playCount, 2);
}));

test('pause during decoding aborts playback instead of starting late', withEngine(async engine => {
  let release;
  globalThis.fetch = async () => { await new Promise(resolve => { release = resolve; }); return new Response(new Uint8Array(8)); };
  const play = engine.play('/pending.flac', 10);
  engine.pause();
  release();
  await assert.rejects(play, { name: 'AbortError' });
  assert.equal(FakeContext.instances.at(-1).sources.length, 0);
}));

test('saved volume is applied once and EQ settings do not create audio before user action', withEngine(async engine => {
  const count = FakeContext.instances.length;
  engine.setVolume(0.4);
  engine.setVolume(NaN);
  engine.setEqualizerSettings({ enabled: true, bands: [100, -100, NaN], normalize: true, boost: true, preset: 'custom' });
  assert.equal(FakeContext.instances.length, count);
  await engine.play('/one.flac', 10);
  assert.equal(engine.audioElement.volume, 1);
  assert.equal(engine.masterGainNode.gain.value, 0.4);
  assert.deepEqual(engine.filterNodes.map(node => node.gain.value), [12, -12, 0, 0, 0]);
}));
