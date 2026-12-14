// Run after tests/android-native.mjs against the current debug APK.
import { _android } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const emulatorSerial = process.env.ANDROID_SERIAL;
assert(/^emulator-\d+$/.test(emulatorSerial || ''), 'Set ANDROID_SERIAL to an emulator; never run fixtures on a personal phone');
const adb = `${process.env.ANDROID_HOME || '/home/isaac-begue/Android/Sdk'}/platform-tools/adb`;
const shell = (...args) => execFileSync(adb, ['-s', emulatorSerial, 'shell', ...args], { encoding: 'utf8' }).trim();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const connectedDevices = await _android.devices();
let device = connectedDevices.find(candidate => candidate.serial() === emulatorSerial);
for (const other of connectedDevices) { if (other !== device) await other.close(); }
const output = process.env.MUSYNC_ANDROID_REPORT || '/tmp/musync-android-verification';
mkdirSync(output, { recursive: true });
let page;
let report;
try {
  shell('am', 'start', '-n', 'com.musync.desktop/.MainActivity');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=60', '-ac', '2', `${output}/lifecycle.wav`]);
  execFileSync(adb, ['-s', emulatorSerial, 'push', `${output}/lifecycle.wav`, '/data/local/tmp/musync-lifecycle.wav']);
  shell('run-as', 'com.musync.desktop', 'cp', '/data/local/tmp/musync-lifecycle.wav', 'files/test-audio/lifecycle.wav');
  page = await (await device.webView({ pkg: 'com.musync.desktop' })).page();
  await page.evaluate(async () => {
    const path = '/data/user/0/com.musync.desktop/files/test-audio';
    localStorage.setItem('musicDir', path);
    localStorage.setItem('volume', '0.41');
    localStorage.setItem('equalizer', JSON.stringify({ enabled: true, bands: [2, -3, 4, -2, 1], normalize: true, boost: true, preset: 'custom' }));
    await window.__TAURI_INTERNALS__.invoke('native_audio_command', { payload: { action: 'stop' } });
    await window.__TAURI_INTERNALS__.invoke('scan_music', { path });
  });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('.scan-status')?.textContent?.includes('canciones detectadas'), undefined, { timeout: 20000 });
  await pause(300);
  const closeQueue = page.getByRole('button', { name: 'Cerrar fila actual' });
  if (await closeQueue.isVisible()) await closeQueue.click();
  await page.getByText('lifecycle', { exact: true }).filter({ visible: true }).first().click();
  await pause(700);
  const snapshot = () => page.evaluate(() => window.__TAURI_INTERNALS__.invoke('native_audio_command', { payload: { action: 'snapshot' } }));
  let before = await snapshot();
  for (let retry = 0; before.position < .2 && retry < 50; retry++) {
    await pause(100); before = await snapshot();
  }
  assert(before.position >= .2, `Decoder advances before Activity destruction: ${JSON.stringify(before)}`);
  const startedAt = performance.now();
  assert.equal(before.playing, true);
  assert(before.queueEntryId && before.entries.length > 0);
  const initialPid = shell('pidof', 'com.musync.desktop:playback');
  const initialUiPid = shell('pidof', 'com.musync.desktop');
  assert.equal(before.settings.enabled, true);
  assert.deepEqual(before.settings.bands, [2, -3, 4, -2, 1]);
  assert(Math.abs(before.volume - .41) < .001);
  const beforeActivity = shell('dumpsys', 'activity', 'activities').match(/ActivityRecord\{[^\n]*com\.musync\.desktop\/\.MainActivity[^\n]*/)?.[0];
  // CLEAR_TASK destroys the app's current Activity and creates a new instance,
  // while Android leaves its foreground playback service running.
  shell('am', 'start', '-W', '-f', '0x10008000', '-n', 'com.musync.desktop/.MainActivity');
  await pause(800);
  assert.equal(shell('pidof', 'com.musync.desktop:playback'), initialPid, 'Service process survives Activity destruction');
  // Tauri may finish the UI process on destruction; its audio process is separate.
  shell('am', 'start', '-W', '-n', 'com.musync.desktop/.MainActivity');
  const afterUiPid = shell('pidof', 'com.musync.desktop');
  const afterActivity = shell('dumpsys', 'activity', 'activities').match(/ActivityRecord\{[^\n]*com\.musync\.desktop\/\.MainActivity[^\n]*/)?.[0];
  assert.notEqual(afterActivity, beforeActivity, 'Android created a new Activity record');
  // Playwright caches a WebView by process. Reconnect CDP after Android destroys
  // that view but keeps the service process alive.
  await device.close();
  device = (await _android.devices()).find(candidate => candidate.serial() === emulatorSerial);
  page = await (await device.webView({ pkg: 'com.musync.desktop' })).page();
  await pause(1000);
  const after = await snapshot();
  assert.equal(after.playing, true);
  assert.equal(after.queueEntryId, before.queueEntryId);
  const elapsed = (performance.now() - startedAt) / 1000;
  assert(after.position >= before.position);
  assert(Math.abs(after.position - before.position - elapsed) < 2, 'Playback clock continues during UI recreation');
  assert.equal(after.entries.length, before.entries.length);
  assert.deepEqual(after.settings, before.settings, 'DSP survives Activity destruction');
  assert.equal(after.volume, before.volume, 'Volume survives Activity destruction');
  assert(await page.getByRole('button', { name: 'Pausar', exact: true }).isVisible());
  await page.reload();
  await pause(700);
  const reloaded = await snapshot();
  assert.equal(reloaded.playing, true);
  assert.equal(reloaded.queueEntryId, after.queueEntryId);
  assert(reloaded.position >= after.position);
  assert.deepEqual(reloaded.settings, before.settings);
  assert.equal(reloaded.volume, before.volume);
  await page.screenshot({ path: `${output}/android-restored-ui.png` });
  report = { passed: true, before: { entry: before.queueEntryId, position: before.position },
    after: { entry: after.queueEntryId, position: after.position }, afterWebViewReload: { entry: reloaded.queueEntryId, position: reloaded.position },
    elapsed, sameServiceProcess: true, uiProcessRestarted: initialUiPid !== afterUiPid, settings: after.settings, volume: after.volume, queueLength: after.entries.length };
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report = { passed: false, error: String(error), stack: error.stack };
  throw error;
} finally {
  await page?.evaluate(() => window.__TAURI_INTERNALS__.invoke('native_audio_command', { payload: { action: 'stop' } })).catch(() => {});
  writeFileSync(`${output}/recreation.json`, JSON.stringify(report, null, 2));
  await device.close();
}
