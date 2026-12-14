// Run after android-native.mjs; transcodes its synthetic WAV, never user music.
import { _android } from 'playwright';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const emulatorSerial = process.env.ANDROID_SERIAL;
assert(/^emulator-\d+$/.test(emulatorSerial || ''), 'Set ANDROID_SERIAL to an emulator; never run fixtures on a personal phone');
const adb = `${process.env.ANDROID_HOME || '/home/isaac-begue/Android/Sdk'}/platform-tools/adb`;
const output = process.env.MUSYNC_ANDROID_REPORT || '/tmp/musync-android-verification';
const shell = (...args) => execFileSync(adb, ['-s', emulatorSerial, 'shell', ...args], { encoding: 'utf8' });
const connectedDevices = await _android.devices();
const device = connectedDevices.find(candidate => candidate.serial() === emulatorSerial);
for (const other of connectedDevices) { if (other !== device) await other.close(); }
shell('am', 'start', '-n', 'com.musync.desktop/.MainActivity');
const page = await (await device.webView({ pkg: 'com.musync.desktop' })).page();
await page.evaluate(() => {
  const id = window.__TAURI_INTERNALS__.transformCallback(() => {});
  return window.__TAURI_INTERNALS__.invoke('native_audio_subscribe', { onEvent: `__CHANNEL__:${id}` });
});
const command = payload => page.evaluate(payload => window.__TAURI_INTERNALS__.invoke('native_audio_command', { payload }), payload);
const results = [];
try {
  for (const [extension, codec] of [['mp3', 'libmp3lame'], ['flac', 'flac'], ['ogg', 'libvorbis'], ['opus', 'libopus'], ['m4a', 'aac']]) {
    const file = `format.${extension}`;
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', `${output}/continuous-b.wav`, '-c:a', codec, `${output}/${file}`]);
    execFileSync(adb, ['-s', emulatorSerial, 'push', `${output}/${file}`, `/data/local/tmp/${file}`]);
    shell('run-as', 'com.musync.desktop', 'cp', `/data/local/tmp/${file}`, `files/test-audio/${file}`);
    const path = `/data/user/0/com.musync.desktop/files/test-audio/${file}`;
    await command({ action: 'queue', entries: [{ path, title: file, queueEntryId: extension }], currentEntryId: extension, repeat: 'off' });
    await command({ action: 'play', path, currentEntryId: extension });
    await new Promise(resolve => setTimeout(resolve, 700));
    const state = await command({ action: 'snapshot' });
    assert.equal(state.playing, true, `${extension}: ${state.error}`);
    assert(state.position > 0.1, `${extension} advances`);
    results.push({ extension, codec, passed: true, duration: state.duration, position: state.position });
    console.log('PASS', extension, state.position, state.duration);
  }
} finally {
  await command({ action: 'stop' });
  writeFileSync(`${output}/formats.json`, JSON.stringify(results, null, 2));
  await device.close();
}
