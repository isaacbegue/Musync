// Run after AssistantIntegrationTest on an emulator with the current APK.
// Exercises real Android intent resolution and cold service resumption.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const adb = `${process.env.ANDROID_HOME || '/home/isaac-begue/Android/Sdk'}/platform-tools/adb`;
const serial = process.env.MUSYNC_ANDROID_SERIAL || process.env.ANDROID_SERIAL || '';
assert(/^emulator-\d+$/.test(serial), 'Set ANDROID_SERIAL to an explicit emulator serial; physical devices are never test targets');
const device = ['-s', serial];
const output = process.env.MUSYNC_ANDROID_REPORT || '/tmp/musync-android-assistant';
mkdirSync(output, { recursive: true });
const quote = value => `'${String(value).replaceAll("'", "'\\''")}'`;
const sh = (...args) => execFileSync(adb, [...device, 'shell', args.map(quote).join(' ')], { encoding: 'utf8' }).trim();
const pid = name => spawnSync(adb, [...device, 'shell', 'pidof', name], { encoding: 'utf8' }).stdout.trim();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = async condition => {
  for (let count = 0; count < 100; count++) { if (await condition()) return; await wait(100); }
  assert(await condition(), 'Android state did not settle within 10 seconds');
};
const state = () => {
  const raw = sh('dumpsys', 'media_session');
  const section = raw.slice(raw.indexOf('package=com.musync.desktop'));
  return { raw, playing: section.includes('state=PLAYING(3)'), paused: section.includes('state=PAUSED(2)'),
    title: section.match(/description=([^,\n]+)/)?.[1], position: Number(section.match(/state=PlaybackState \{state=\w+\(\d+\), position=(\d+)/)?.[1]),
    queueLength: Number(section.match(/queueTitle=.*size=(\d+)/)?.[1]) };
};
const launch = (extras = []) => sh('am', 'start', '-W', '-a', 'android.media.action.MEDIA_PLAY_FROM_SEARCH', '-p', 'com.musync.desktop', ...extras);
const report = { googleAssistantAccountTested: false, checks: [] };
const passed = (name, detail) => { report.checks.push({ name, passed: true, detail }); console.log('PASS', name, JSON.stringify(detail || {})); };
let emulatorValidated = false;
try {
  assert(/sdk|emulator/i.test(sh('getprop', 'ro.product.model')), 'Only emulator fixtures are permitted');
  emulatorValidated = true;
  const instrumentation = JSON.parse(sh('run-as', 'com.musync.desktop', 'cat', 'files/assistant-verification.json'));
  assert(instrumentation.checks.length >= 7 && instrumentation.checks.every(check => check.passed));
  writeFileSync(`${output}/instrumentation.json`, JSON.stringify(instrumentation, null, 2));
  const saved = JSON.parse(sh('run-as', 'com.musync.desktop', 'cat', 'files/native-playback.json'));
  assert.equal(saved.entries.length, 161);
  assert(saved.position >= 4500);
  const resolution = sh('cmd', 'package', 'resolve-activity', '--brief', '-a', 'android.media.action.MEDIA_PLAY_FROM_SEARCH', '-p', 'com.musync.desktop');
  assert(resolution.includes('VoicePlaybackActivity'));
  passed('System resolves MEDIA_PLAY_FROM_SEARCH to Musync', { activity: 'VoicePlaybackActivity' });

  sh('am', 'force-stop', 'com.musync.desktop');
  launch();
  await check(() => state().playing && state().title === 'Canción Vocal Uno');
  let current = state();
  assert.equal(current.queueLength, 161);
  assert(current.position >= saved.position);
  assert.equal(pid('com.musync.desktop'), '', 'Cold voice action never starts the Tauri/UI process');
  assert(pid('com.musync.desktop:playback'));
  assert(sh('dumpsys', 'activity', 'services', 'com.musync.desktop').includes('isForeground=true'));
  passed('Cold empty voice intent resumes position and all 161 queue entries without UI', { position: current.position, queueLength: current.queueLength });

  sh('am', 'force-stop', 'com.musync.desktop');
  launch(['--es', 'query', 'cancion vocal dos']);
  await check(() => state().playing && state().title === 'Canción Vocal Dos');
  current = state();
  assert.equal(current.queueLength, 1);
  assert.equal(pid('com.musync.desktop'), '');
  passed('Cold named song search starts in the playback process only', { title: current.title });

  launch(['--es', 'android.intent.extra.title', 'Vocal Uno']);
  await check(() => state().playing && state().title === 'Canción Vocal Uno');
  passed('Intent with blank query and structured title replaces old song', { title: state().title });
  launch(['--es', 'query', 'Lista Voz QA']);
  await check(() => state().playing && state().title === 'Canción Vocal Dos' && state().queueLength === 2);
  passed('Raw playlist name preserves its saved order', { title: state().title, queueLength: state().queueLength });
  sh('input', 'keyevent', 'KEYCODE_MEDIA_NEXT');
  await check(() => state().title === 'Canción Vocal Uno');
  sh('input', 'keyevent', 'KEYCODE_MEDIA_PAUSE');
  await check(() => state().paused);
  sh('input', 'keyevent', 'KEYCODE_MEDIA_PLAY');
  await check(() => state().playing);
  sh('input', 'keyevent', 'KEYCODE_MEDIA_PREVIOUS');
  await check(() => state().title === 'Canción Vocal Dos');
  passed('System media keys control the cold-started session');
  sh('cmd', 'statusbar', 'expand-settings'); await wait(400);
  writeFileSync(`${output}/assistant-cold-controls.png`, execFileSync(adb, [...device, 'exec-out', 'screencap', '-p'], { maxBuffer: 8 * 1024 * 1024 }));
  sh('cmd', 'statusbar', 'collapse');
  writeFileSync(`${output}/cold-media-session.txt`, state().raw);
} catch (error) {
  report.checks.push({ passed: false, error: String(error), stack: error.stack });
  throw error;
} finally {
  if (emulatorValidated) sh('input', 'keyevent', 'KEYCODE_MEDIA_PAUSE');
  writeFileSync(`${output}/intents.json`, JSON.stringify(report, null, 2));
}
