// Real APK deletion against an explicitly selected emulator. All media is
// synthetic and created by adb (outside Musync), with all-files access denied.
// Never run this test on a personal phone or reuse a user music directory.
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const serial = process.env.ANDROID_SERIAL;
assert(/^emulator-\d+$/.test(serial || ''), 'ANDROID_SERIAL must name an emulator; physical devices are forbidden');
const adb = `${process.env.ANDROID_HOME || '/home/isaac-begue/Android/Sdk'}/platform-tools/adb`;
const command = (...args) => execFileSync(adb, ['-s', serial, ...args], { encoding: 'utf8', timeout: 20_000 }).trim();
const shell = (...args) => command('shell', ...args);
assert.equal(shell('getprop', 'ro.kernel.qemu'), '1', 'The selected device must be an emulator');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const directory = mkdtempSync(`${tmpdir()}/musync-delete-qa-`);
const suffix = directory.split('/').at(-1);
const remote = `/storage/emulated/0/Music/${suffix}`;
const output = process.env.MUSYNC_ANDROID_REPORT || 'docs/android/delete-verification.json';
const port = process.env.MUSYNC_DELETE_CDP_PORT || '9230';
assert(/^\d{4,5}$/.test(port), 'Invalid local CDP port');
mkdirSync(dirname(output), { recursive: true });
const md5 = bytes => createHash('md5').update(bytes).digest('hex');
const wav = Buffer.alloc(44 + 44100 * 2);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(44100, 24); wav.writeUInt32LE(88200, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
for (let i = 0; i < 44100; i++) wav.writeInt16LE(Math.round(Math.sin(i * Math.PI * 880 / 44100) * 3000), 44 + i * 2);
writeFileSync(`${directory}/fixture.wav`, wav);
const fixtureNames = ['single.wav', 'batch-a.wav', 'batch-b.wav', 'sentinel/single.wav', 'missing.wav'];
const checks = [];
let browser; let page; let forwardCreated = false;
const record = (name, detail = {}) => { checks.push({ name, passed: true, ...detail }); console.log('PASS', name); };
const exists = path => shell('test', '-f', path, '&&', 'echo', 'present', '||', 'echo', 'absent') === 'present';
const assertOriginal = path => { assert(exists(path), `Original missing: ${path}`); assert.equal(shell('md5sum', path).split(/\s+/)[0], md5(wav)); };
const dbRows = paths => {
  // APK uses SQLite without WAL. Read after IPC commits, then open the snapshot
  // read-only so presence tests cannot be fooled by get_library hiding files.
  const bytes = execFileSync(adb, ['-s', serial, 'exec-out', 'run-as', 'com.musync.desktop', 'cat', 'musync.db'], { timeout: 20_000 });
  const snapshot = `${directory}/library-snapshot.db`; writeFileSync(snapshot, bytes);
  const code = 'import json, sqlite3, sys; db=sqlite3.connect("file:"+sys.argv[1]+"?mode=ro", uri=True); paths=json.loads(sys.argv[2]); print(json.dumps({p:db.execute("select count(*) from tracks where path=?",(p,)).fetchone()[0] for p in paths}))';
  return JSON.parse(execFileSync('python3', ['-c', code, snapshot, JSON.stringify(paths)], { encoding: 'utf8', timeout: 20_000 }));
};
const invoke = (name, args = {}) => page.evaluate(({ name, args }) => window.__TAURI_INTERNALS__.invoke(name, args), { name, args });
const beginDelete = async (name, args) => {
  await page.evaluate(({ name, args }) => {
    window.__deleteQARun = { status: 'pending' };
    window.__TAURI_INTERNALS__.invoke(name, args).then(value => { window.__deleteQARun = { status: 'fulfilled', value }; }, error => { window.__deleteQARun = { status: 'rejected', error: String(error) }; });
  }, { name, args });
};
const finishDelete = async () => {
  await page.waitForFunction(() => window.__deleteQARun?.status !== 'pending', undefined, { timeout: 25_000 });
  return page.evaluate(() => window.__deleteQARun);
};
const nativePrompt = async (choice) => {
  const deadline = Date.now() + 25_000;
  let lastXml = '';
  while (Date.now() < deadline) {
    try {
      shell('uiautomator', 'dump', `/data/local/tmp/${suffix}.xml`);
      lastXml = shell('cat', `/data/local/tmp/${suffix}.xml`);
      const nodes = lastXml.match(/<node\b[^>]*>/g) || [];
      const wantedId = choice === 'approve' ? 'android:id/button1' : 'android:id/button2';
      const button = nodes.find(node => node.includes(`resource-id="${wantedId}"`) && /package="[^"]*(?:providers\.media|permissioncontroller)[^"]*"/.test(node));
      if (button) {
        assert.equal((await page.evaluate(() => window.__deleteQARun)).status, 'pending', 'Deletion must wait for Android consent');
        const bounds = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(button);
        assert(bounds, 'Consent button has no bounds');
        const [, left, top, right, bottom] = bounds.map(Number);
        shell('input', 'tap', String(Math.round((left + right) / 2)), String(Math.round((top + bottom) / 2)));
        return;
      }
    } catch (error) {
      if (error instanceof assert.AssertionError) throw error;
    }
    const state = await page.evaluate(() => window.__deleteQARun);
    assert.equal(state.status, 'pending', `Native consent never appeared: ${JSON.stringify(state)}`);
    await sleep(200);
  }
  writeFileSync(`${directory}/last-ui.xml`, lastXml);
  throw new Error(`Android consent did not appear; UI dump saved in ${directory}/last-ui.xml`);
};
try {
  shell('mkdir', '-p', `${remote}/sentinel`);
  for (const name of fixtureNames) command('push', `${directory}/fixture.wav`, `${remote}/${name}`);
  shell('pm', 'grant', 'com.musync.desktop', 'android.permission.READ_MEDIA_AUDIO');
  shell('appops', 'set', '--uid', 'com.musync.desktop', 'MANAGE_EXTERNAL_STORAGE', 'deny');
  shell('am', 'start', '-W', '-n', 'com.musync.desktop/.MainActivity');
  shell('cmd', 'statusbar', 'collapse');
  const pid = shell('pidof', 'com.musync.desktop'); assert(/^\d+$/.test(pid), 'Musync did not start');
  command('forward', `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`); forwardCreated = true;
  for (let i = 0; i < 60; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); break; } catch { await sleep(250); } }
  assert(browser, 'Musync WebView is unavailable');
  page = browser.contexts()[0].pages().find(candidate => candidate.url().startsWith('http://tauri.localhost'));
  assert(page, 'Missing app-owned WebView');
  await page.waitForFunction(() => window.__TAURI_INTERNALS__?.invoke);
  assert.equal((await invoke('metadata_storage_access', { request: false })).granted, false);
  const scan = await invoke('scan_music', { path: remote }); assert.equal(scan.imported, fixtureNames.length);
  const all = (await invoke('get_library')).filter(track => track.path.startsWith(`${remote}/`));
  assert.equal(all.length, fixtureNames.length);
  const track = name => { const value = all.find(candidate => candidate.path === `${remote}/${name}`); assert(value, name); return value; };
  const single = track('single.wav');
  const batch = [track('batch-a.wav'), track('batch-b.wav')];
  const sentinel = track('sentinel/single.wav'); const missing = track('missing.wav');
  const readable = await page.evaluate(async path => {
    const response = await fetch(`http://127.0.0.1:4040/api/stream?path=${encodeURIComponent(path)}`, { headers: { Range: 'bytes=0-43' } });
    return { status: response.status, length: (await response.arrayBuffer()).byteLength };
  }, single.path);
  assert.equal(readable.status, 206); assert.equal(readable.length, 44);
  record('External synthetic music is readable with READ_MEDIA_AUDIO and all-files access denied');

  await beginDelete('delete_local_track', { trackId: single.id, trackPath: sentinel.path });
  let result = await finishDelete(); assert.equal(result.status, 'rejected');
  assertOriginal(single.path); assertOriginal(sentinel.path);
  assert.deepEqual(dbRows([single.path, sentinel.path]), { [single.path]: 1, [sentinel.path]: 1 });
  record('Mismatched database identity cannot delete a namesake in another directory');

  await beginDelete('delete_local_track', { trackId: single.id, trackPath: single.path });
  // Wait until the plugin owns the pending request before submitting a second.
  await sleep(700);
  const concurrent = await page.evaluate(async args => {
    return Promise.race([
      window.__TAURI_INTERNALS__.invoke('delete_local_track', args).then(() => ({ accepted: true }), error => ({ error: String(error) })),
      new Promise(resolve => setTimeout(() => resolve({ timeout: true }), 5000)),
    ]);
  }, { trackId: sentinel.id, trackPath: sentinel.path });
  assert.match(concurrent.error || '', /solicitud|abierta|continuar|progreso/i, JSON.stringify(concurrent));
  assertOriginal(sentinel.path);
  record('A concurrent deletion is rejected without replacing the pending system callback');
  await nativePrompt('cancel'); result = await finishDelete(); assert.equal(result.status, 'rejected');
  assert.match(result.error, /cancel|conservar/i);
  assertOriginal(single.path); assert.equal(dbRows([single.path])[single.path], 1);
  record('Cancelling Android consent preserves the original bytes and database row');

  await beginDelete('delete_local_track', { trackId: single.id, trackPath: single.path });
  await nativePrompt('approve'); result = await finishDelete(); assert.equal(result.status, 'fulfilled', JSON.stringify(result));
  assert.equal(exists(single.path), false); assert.equal(dbRows([single.path])[single.path], 0);
  assertOriginal(sentinel.path); assert.equal(dbRows([sentinel.path])[sentinel.path], 1);
  record('Approved system deletion removes the exact file and its database row, preserving namesakes');

  const payload = batch.map(value => [value.id, value.path]);
  await beginDelete('delete_local_tracks', { tracks: payload });
  await nativePrompt('cancel'); result = await finishDelete(); assert.equal(result.status, 'rejected');
  for (const value of batch) { assertOriginal(value.path); assert.equal(dbRows([value.path])[value.path], 1); }
  record('Cancelling a batch keeps every selected file and database row');

  await beginDelete('delete_local_tracks', { tracks: payload });
  await nativePrompt('approve'); result = await finishDelete(); assert.equal(result.status, 'fulfilled', JSON.stringify(result)); assert.equal(result.value, 2);
  for (const value of batch) { assert.equal(exists(value.path), false); assert.equal(dbRows([value.path])[value.path], 0); }
  assertOriginal(sentinel.path);
  record('One approved MediaStore batch deletes exactly two tracks and reports the verified count');

  // Simulate a file becoming inaccessible/missing before deletion. Neither case
  // is evidence that this deletion operation removed it; retain its DB record.
  shell('rm', missing.path);
  await beginDelete('delete_local_tracks', { tracks: [[sentinel.id, sentinel.path], [missing.id, missing.path]] });
  result = await finishDelete(); assert.equal(result.status, 'rejected');
  assertOriginal(sentinel.path); assert.equal(dbRows([sentinel.path])[sentinel.path], 1); assert.equal(dbRows([missing.path])[missing.path], 1);
  record('Preflight failure preserves all remaining files and never treats ENOENT as a successful deletion');
  const version = /versionName=([^\s]+)/.exec(shell('dumpsys', 'package', 'com.musync.desktop'))?.[1];
  assert(version, 'Installed APK version could not be verified');
  writeFileSync(output, JSON.stringify({ version, date: new Date().toISOString(), serial, checks }, null, 2) + '\n');
} catch (error) {
  writeFileSync(output, JSON.stringify({ date: new Date().toISOString(), serial, checks, failure: String(error) }, null, 2) + '\n');
  throw error;
} finally {
  if (browser) await browser.close();
  if (forwardCreated) { try { command('forward', '--remove', `tcp:${port}`); } catch {} }
  // Only the generated emulator fixture tree and local staging are removed.
  try { shell('rm', '-rf', remote); shell('rm', '-f', `/data/local/tmp/${suffix}.xml`); } catch {}
  rmSync(directory, { recursive: true, force: true });
}
