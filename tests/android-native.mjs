// Integration test against a running Android emulator with the debug APK.
// Uses generated tones in app-private storage; never reads or edits user music.
import { _android } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const emulatorSerial = process.env.ANDROID_SERIAL;
assert(/^emulator-\d+$/.test(emulatorSerial || ''), 'Set ANDROID_SERIAL to an emulator; never run fixtures on a personal phone');
const adb = `${process.env.ANDROID_HOME || '/home/isaac-begue/Android/Sdk'}/platform-tools/adb`;
const shell = (...args) => execFileSync(adb, ['-s', emulatorSerial, 'shell', ...args], { encoding: 'utf8' });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = [];
const output = process.env.MUSYNC_ANDROID_REPORT || '/tmp/musync-android-verification';
mkdirSync(output, { recursive: true });
const connectedDevices = await _android.devices();
const device = connectedDevices.find(candidate => candidate.serial() === emulatorSerial);
for (const other of connectedDevices) { if (other !== device) await other.close(); }
assert(device, 'Start an Android emulator first');
shell('am', 'start', '-n', 'com.musync.desktop/.MainActivity');
shell('cmd', 'statusbar', 'collapse');
const page = await (await device.webView({ pkg: 'com.musync.desktop' })).page();
shell('run-as', 'com.musync.desktop', 'mkdir', '-p', 'files/test-audio');
for (const [name, seconds, hz] of [['continuous-a', 4, 440], ['continuous-b', 10, 440], ['third', 8, 880]]) {
  const count = seconds * 44100;
  const wav = Buffer.alloc(44 + count * 4);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(44100, 24); wav.writeUInt32LE(44100 * 4, 28); wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(count * 4, 40);
  for (let i = 0; i < count; i++) {
    const sample = Math.round(0.2 * 32767 * Math.sin(2 * Math.PI * hz * i / 44100));
    wav.writeInt16LE(sample, 44 + i * 4); wav.writeInt16LE(sample, 46 + i * 4);
  }
  const file = `${output}/${name}.wav`;
  writeFileSync(file, wav);
  execFileSync(adb, ['-s', emulatorSerial, 'push', file, `/data/local/tmp/musync-${name}.wav`]);
  shell('run-as', 'com.musync.desktop', 'cp', `/data/local/tmp/musync-${name}.wav`, `files/test-audio/${name}.wav`);
}
// Wait for initial native queue hydration and the automatic library scan before
// replacing React's subscriber; otherwise the app's startup restoration races
// this deliberately independent contract test.
await page.waitForFunction(() => document.querySelector('.scan-status')?.textContent?.includes('canciones detectadas'), undefined, { timeout: 20000 });
await sleep(300);
// Isolate the native contract from React's queue synchronization. A separate UI
// test scans these fixtures and exercises the normal music table.
await page.evaluate(() => {
  const id = window.__TAURI_INTERNALS__.transformCallback(message => { window.__nativeTestEvent = message; });
  return window.__TAURI_INTERNALS__.invoke('native_audio_subscribe', { onEvent: `__CHANNEL__:${id}` });
});
const command = payload => page.evaluate(payload => window.__TAURI_INTERNALS__.invoke('native_audio_command', { payload }), payload);
const state = () => command({ action: 'snapshot' });
const cdp = await page.context().newCDPSession(page);
const entries = [
  { path: '/data/user/0/com.musync.desktop/files/test-audio/continuous-a.wav', title: 'Musync prueba A', queueEntryId: 'a' },
  { path: '/data/user/0/com.musync.desktop/files/test-audio/continuous-b.wav', title: 'Musync prueba B', queueEntryId: 'b' },
  { path: '/data/user/0/com.musync.desktop/files/test-audio/third.wav', title: 'Musync prueba C', queueEntryId: 'c' },
];
const check = async (name, test) => {
  const detail = await test();
  report.push({ name, passed: true, detail });
  console.log('PASS', name, JSON.stringify(detail || {}));
};
try {
  await command({ action: 'stop' });
  await command({ action: 'queue', entries, currentEntryId: 'a', repeat: 'off' });
  await check('Local PCM playback and real spectrum', async () => {
    await command({ action: 'play', path: entries[0].path, currentEntryId: 'a' });
    await sleep(800);
    const result = await state();
    assert.equal(result.playing, true, JSON.stringify(result)); assert.equal(result.queueEntryId, 'a');
    assert(result.position > 0.1); assert(result.frequencyData.some(value => value > 80));
    return { entry: result.queueEntryId, position: result.position, spectrumPeak: Math.max(...result.frequencyData) };
  });
  await check('Automatic next with activity backgrounded and foreground notification', async () => {
    shell('input', 'keyevent', 'KEYCODE_HOME');
    await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
    await sleep(4500);
    const services = shell('dumpsys', 'activity', 'services', 'com.musync.desktop');
    assert(services.includes('MusyncPlaybackService')); assert(services.includes('isForeground=true'));
    const sessions = shell('dumpsys', 'media_session');
    writeFileSync(`${output}/background-media-session.txt`, sessions);
    assert(sessions.includes('Musync prueba B'));
    shell('cmd', 'statusbar', 'expand-notifications'); await sleep(400);
    writeFileSync(`${output}/android-notification.png`, execFileSync(adb, ['-s', emulatorSerial, 'exec-out', 'screencap', '-p'], { maxBuffer: 8 * 1024 * 1024 }));
    shell('cmd', 'statusbar', 'collapse');
    await cdp.send('Page.setWebLifecycleState', { state: 'active' });
    shell('am', 'start', '-n', 'com.musync.desktop/.MainActivity');
    await sleep(300);
    const result = await state();
    assert.equal(result.queueEntryId, 'b'); assert.equal(result.playing, true);
    return { entry: result.queueEntryId, position: result.position, foregroundService: true, javascriptFrozen: true };
  });
  await check('Headphone/system media pause, resume, next and previous', async () => {
    shell('input', 'keyevent', 'KEYCODE_MEDIA_PAUSE'); await sleep(250);
    assert.equal((await state()).playing, false);
    shell('input', 'keyevent', 'KEYCODE_MEDIA_PLAY'); await sleep(250);
    assert.equal((await state()).playing, true);
    shell('input', 'keyevent', 'KEYCODE_MEDIA_NEXT'); await sleep(250);
    assert.equal((await state()).queueEntryId, 'c');
    shell('input', 'keyevent', 'KEYCODE_MEDIA_PREVIOUS'); await sleep(250);
    assert.equal((await state()).queueEntryId, 'b');
  });
  await check('Queue reorder preserves current decoder position', async () => {
    await command({ action: 'seek', seconds: 3 });
    const before = await state();
    await command({ action: 'queue', entries: [entries[2], entries[1], entries[0]], currentEntryId: 'b', repeat: 'off' });
    const after = await state();
    assert.equal(after.queueEntryId, 'b'); assert(after.position >= before.position - 0.1);
    return { before: before.position, after: after.position };
  });
  await check('Duplicate occurrences, repeat-one and repeat-all', async () => {
    const duplicates = [{ ...entries[0], queueEntryId: 'first' }, { ...entries[0], queueEntryId: 'second' }];
    await command({ action: 'queue', entries: duplicates, currentEntryId: 'second', repeat: 'one' });
    await command({ action: 'play', path: entries[0].path, currentEntryId: 'second' });
    await command({ action: 'seek', seconds: 3.8 }); await sleep(600);
    let result = await state();
    assert.equal(result.queueEntryId, 'second'); assert(result.position < 2); assert.equal(result.playing, true);
    await command({ action: 'queue', entries: duplicates, currentEntryId: 'second', repeat: 'all' });
    await command({ action: 'seek', seconds: 3.8 }); await sleep(600);
    result = await state();
    assert.equal(result.queueEntryId, 'first'); assert.equal(result.playing, true);
  });
  await check('EQ, normalization, boost and volume commands apply during playback', async () => {
    await command({ action: 'settings', settings: { enabled: true, bands: [12, 12, 12, 12, 12], normalize: true, boost: true } });
    await command({ action: 'volume', volume: 0.4 });
    await sleep(400);
    const result = await state();
    assert.equal(result.playing, true); assert(!result.error);
    return { spectrumPeak: Math.max(...result.frequencyData), noDecoderError: true };
  });
  await check('Screen-off media session stays active', async () => {
    shell('input', 'keyevent', 'KEYCODE_SLEEP');
    await sleep(350);
    const sessions = shell('dumpsys', 'media_session');
    assert(sessions.includes('Musync prueba A')); assert(sessions.includes('state=PLAYING(3)'));
    shell('input', 'keyevent', 'KEYCODE_WAKEUP');
    await sleep(350);
    writeFileSync(`${output}/android-screen-restored.png`, execFileSync(adb, ['-s', emulatorSerial, 'exec-out', 'screencap', '-p'], { maxBuffer: 8 * 1024 * 1024 }));
    shell('wm', 'dismiss-keyguard');
  });
  await page.screenshot({ path: `${output}/android-app.png` });
} catch (error) {
  report.push({ passed: false, error: String(error), stack: error.stack });
  throw error;
} finally {
  await cdp.send('Page.setWebLifecycleState', { state: 'active' }).catch(() => {});
  await command({ action: 'stop' }).catch(() => {});
  writeFileSync(`${output}/results.json`, JSON.stringify({ device: device.model(), date: new Date().toISOString(), checks: report }, null, 2));
  await device.close();
}
