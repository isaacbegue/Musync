// Native Android file-picker QA, restricted to the dedicated 5556 emulator.
// Uses synthetic local images/audio only. Never accepts a physical-device serial.
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const serial = process.env.ANDROID_SERIAL;
assert.equal(serial, 'emulator-5556', 'Only the dedicated emulator-5556 is permitted; never run on a personal phone');
const adb = `${process.env.ANDROID_HOME || '/home/isaac-begue/Android/Sdk'}/platform-tools/adb`;
const command = (...args) => execFileSync(adb, ['-s', serial, ...args], { encoding: 'utf8', timeout: 20_000, maxBuffer: 8 * 1024 * 1024 }).trim();
const shell = (...args) => command('shell', ...args);
assert.equal(shell('getprop', 'ro.kernel.qemu'), '1', 'The selected device must be an emulator');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const directory = mkdtempSync(`${tmpdir()}/musync-cover-picker-`);
const suffix = directory.split('/').at(-1);
const remoteAudio = `/storage/emulated/0/Music/${suffix}`;
const remoteImages = `/storage/emulated/0/Download/${suffix}`;
const imageNames = [`${suffix}-original.png`, `${suffix}-replacement.jpg`];
const output = process.env.MUSYNC_ANDROID_REPORT || 'docs/android/cover-picker-verification.json';
const port = process.env.MUSYNC_COVER_CDP_PORT || '9234';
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
// PNG fixture generated from a unique RGB pattern, without external artwork.
execFileSync('python3', ['-c', 'import struct,zlib,sys,hashlib; seed=hashlib.sha256(sys.argv[2].encode()).digest(); chunk=lambda k,d:struct.pack(">I",len(d))+k+d+struct.pack(">I",zlib.crc32(k+d)&0xffffffff); rows=b"".join(b"\\0"+bytes(((x*7+seed[0])%256,(y*7+seed[1])%256,seed[2]))*32 for y in range(32) for x in [y]); data=b"\\x89PNG\\r\\n\\x1a\\n"+chunk(b"IHDR",struct.pack(">IIBBBBB",32,32,8,2,0,0,0))+chunk(b"IDAT",zlib.compress(rows))+chunk(b"IEND",b""); open(sys.argv[1],"wb").write(data)', `${directory}/${imageNames[0]}`, suffix]);
execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', `${directory}/${imageNames[0]}`, `${directory}/${imageNames[1]}`], { timeout: 20_000 });
const checks = [];
const record = (name, detail = {}) => { checks.push({ name, passed: true, ...detail }); console.log('PASS', name); };
let browser; let page; let forwardCreated = false; let lastXml = '';
const invoke = (name, args = {}) => page.evaluate(({ name, args }) => window.__TAURI_INTERNALS__.invoke(name, args), { name, args });
const getTrack = async () => (await invoke('get_library')).find(track => track.path === `${remoteAudio}/${suffix}.wav`);
const nativeNodes = () => {
  shell('uiautomator', 'dump', `/data/local/tmp/${suffix}.xml`);
  lastXml = shell('cat', `/data/local/tmp/${suffix}.xml`);
  return lastXml.match(/<node\b[^>]*>/g) || [];
};
const clickNode = node => {
  const bounds = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node);
  assert(bounds, 'Native picker item has no bounds');
  const [, left, top, right, bottom] = bounds.map(Number);
  shell('input', 'tap', String(Math.round((left + right) / 2)), String(Math.round((top + bottom) / 2)));
};
const documentsNode = node => /package="[^"]*documentsui[^"]*"/.test(node);
const waitNativePicker = async () => {
  for (let attempt = 0; attempt < 20; attempt++) {
    const nodes = nativeNodes();
    if (nodes.some(node => documentsNode(node) || /package="[^"]*photopicker[^"]*"/.test(node))) return nodes;
    await sleep(150);
  }
  throw new Error('The real Android photo/file picker never appeared');
};
const chooseNativeFile = async name => {
  await waitNativePicker();
  let openedRoots = false; let selectedDownloads = false; let openedFolder = false;
  for (let attempt = 0; attempt < 20; attempt++) {
    const allNodes = nativeNodes();
    const photoNodes = allNodes.filter(node => /package="[^"]*photopicker[^"]*"/.test(node));
    if (photoNodes.length) {
      const browse = photoNodes.find(node => /text="(?:Browse…|Browse\.\.\.|Explorar…|Examinar…)"/.test(node));
      const more = photoNodes.find(node => /content-desc="(?:More|Más|M[aá]s opciones)"/.test(node));
      if (browse) clickNode(browse); else if (more) clickNode(more);
      await sleep(200); continue;
    }
    const nodes = allNodes.filter(documentsNode);
    const file = nodes.find(node => node.includes(`text="${name}"`) || node.includes(`content-desc="${name},`));
    if (file) { clickNode(file); return; }
    if (!selectedDownloads) {
      const download = nodes.find(node => /text="(?:Downloads|Descargas|Download)"/.test(node) && !/resource-id="[^"]*toolbar/.test(node));
      if (download && openedRoots) { clickNode(download); selectedDownloads = true; await sleep(200); continue; }
      const roots = nodes.find(node => /content-desc="(?:Show roots|Mostrar raíces|Mostrar ra[ií]ces|Mostrar ubicaciones|Abrir el panel de navegaci[oó]n|Open navigation drawer)"/.test(node));
      if (roots && !openedRoots) { clickNode(roots); openedRoots = true; await sleep(200); continue; }
    }
    const folder = nodes.find(node => node.includes(`text="${suffix}"`));
    if (folder && !openedFolder) { clickNode(folder); openedFolder = true; await sleep(200); continue; }
    // The filename may already be listed by Recents, or the picker may have
    // retained the fixture folder from the preceding selection.
    await sleep(200);
  }
  throw new Error(`Could not locate the synthetic image ${name} in DocumentsUI`);
};
const openEditor = async () => {
  const closeQueue = page.getByRole('button', { name: 'Cerrar fila actual' });
  if (await closeQueue.isVisible().catch(() => false)) await closeQueue.click();
  const libraryTab = page.locator('.mobile-bottom-nav').getByText('Biblioteca', { exact: true });
  if (await libraryTab.isVisible().catch(() => false)) await libraryTab.click();
  await page.getByLabel('Buscar en biblioteca').fill(suffix);
  const mobile = page.locator('.mobile-song-item').first();
  if (await mobile.isVisible().catch(() => false)) await mobile.locator('button').click();
  else await page.getByRole('button', { name: `Opciones de ${(await getTrack()).title}`, exact: true }).click();
  await page.getByRole('button', { name: 'Editar información / buscar datos', exact: true }).click();
  await page.getByRole('dialog', { name: 'Información de la canción' }).waitFor();
  // Android may keep the title keyboard open; dismiss it before testing a
  // native file-picker button, just as a user would with the Back key.
  if (/mInputShown=true|mIsInputViewShown=true/.test(shell('dumpsys input_method | grep -E \"mInputShown|mIsInputViewShown\"'))) shell('input', 'keyevent', 'KEYCODE_BACK');
  await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
  await sleep(500);
};
const chooseImage = async name => {
  await page.getByRole('button', { name: 'Elegir portada', exact: true }).click();
  await chooseNativeFile(name);
  await page.getByText('Portada preparada. Se aplicará únicamente al guardar los cambios.', { exact: true }).waitFor({ timeout: 25_000 });
  const preview = page.getByRole('img', { name: 'Portada de la canción', exact: true });
  await preview.waitFor();
  assert.match(await preview.getAttribute('src'), /^data:image\/(?:png|jpeg);base64,/);
  await page.waitForFunction(() => { const image = document.querySelector('.metadata-artwork-preview img'); return image instanceof HTMLImageElement && image.complete && image.naturalWidth === 32; });
  assert.equal(await page.locator('.metadata-dialog').count(), 1, 'The real page has one metadata dialog');
  writeFileSync(`${dirname(output)}/cover-picker-native-editor.png`, execFileSync(adb, ['-s', serial, 'exec-out', 'screencap', '-p'], { maxBuffer: 8 * 1024 * 1024 }));
};
const checkCover = async (track, localFile) => {
  assert(track.cover_path && track.cover_path.startsWith('/data/data/com.musync.desktop/covers/'), 'Artwork path must use the canonical private cache');
  const body = await page.evaluate(async path => {
    const response = await fetch(`http://127.0.0.1:4040/api/cover?path=${encodeURIComponent(path)}`);
    return { status: response.status, type: response.headers.get('content-type'), bytes: Array.from(new Uint8Array(await response.arrayBuffer())) };
  }, track.cover_path);
  assert.equal(body.status, 200); assert.match(body.type, /^image\/(?:png|jpeg)/);
  assert.equal(md5(Buffer.from(body.bytes)), md5(readFileSync(localFile)));
  await page.waitForFunction(path => Array.from(document.querySelectorAll('img')).some(image => image.src.includes(encodeURIComponent(path)) && image.complete && image.naturalWidth === 32), track.cover_path);
  return { path: track.cover_path, status: body.status, type: body.type, dimensions: '32×32', md5: md5(Buffer.from(body.bytes)) };
};
try {
  shell('mkdir', '-p', remoteAudio, remoteImages);
  command('push', `${directory}/fixture.wav`, `${remoteAudio}/${suffix}.wav`);
  for (const name of imageNames) {
    command('push', `${directory}/${name}`, `${remoteImages}/${name}`);
    shell('am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', `file://${remoteImages}/${name}`);
  }
  shell('pm', 'grant', 'com.musync.desktop', 'android.permission.READ_MEDIA_AUDIO');
  shell('am', 'force-stop', 'com.musync.desktop');
  shell('am', 'start', '-W', '-n', 'com.musync.desktop/.MainActivity');
  shell('cmd', 'statusbar', 'collapse');
  const pid = shell('pidof', 'com.musync.desktop'); assert(/^\d+$/.test(pid), 'Musync did not start');
  command('forward', `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`); forwardCreated = true;
  for (let attempt = 0; attempt < 60; attempt++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); break; } catch { await sleep(250); } }
  assert(browser, 'Musync WebView is unavailable');
  page = browser.contexts()[0].pages().find(candidate => candidate.url().startsWith('http://tauri.localhost'));
  assert(page, 'Missing app-owned WebView');
  await page.waitForFunction(() => window.__TAURI_INTERNALS__?.invoke);
  await invoke('scan_music', { path: remoteAudio });
  let track = await getTrack(); assert(track); assert.equal(track.cover_path, null);
  await openEditor();
  await page.getByRole('button', { name: 'Elegir portada', exact: true }).click();
  await waitNativePicker();
  assert.equal((await getTrack()).cover_path, null);
  shell('input', 'keyevent', 'KEYCODE_BACK');
  await page.getByRole('button', { name: 'Elegir portada', exact: true }).waitFor();
  assert.equal((await getTrack()).cover_path, null);
  record('The real system photo/file picker opens from the APK, and cancelling the system picker preserves the song');

  await chooseImage(imageNames[0]);
  assert.equal((await getTrack()).cover_path, null);
  await page.getByRole('button', { name: 'Cerrar editor', exact: true }).click();
  assert.equal((await getTrack()).cover_path, null);
  record('Native PNG selection renders a decoded preview, while cancelling the editor leaves the database unchanged');

  await openEditor(); await chooseImage(imageNames[0]);
  await page.getByRole('button', { name: 'Guardar cambios', exact: true }).click();
  await page.getByRole('dialog', { name: 'Información de la canción' }).waitFor({ state: 'detached' });
  track = await getTrack(); const pngCover = await checkCover(track, `${directory}/${imageNames[0]}`);
  record('Saving the native PNG selection publishes a canonical HTTP 200 image and a real library thumbnail', pngCover);

  await openEditor(); await chooseImage(imageNames[1]);
  assert.equal((await getTrack()).cover_path, pngCover.path, 'Replacement must remain a draft');
  await page.getByRole('button', { name: 'Guardar cambios', exact: true }).click();
  await page.getByRole('dialog', { name: 'Información de la canción' }).waitFor({ state: 'detached' });
  track = await getTrack(); const jpegCover = await checkCover(track, `${directory}/${imageNames[1]}`);
  assert.notEqual(jpegCover.path, pngCover.path);
  record('A JPEG selected through DocumentsUI replaces the previous cover only after Save', jpegCover);

  await invoke('scan_music', { path: remoteAudio }); track = await getTrack();
  assert.equal(track.cover_path, jpegCover.path); await checkCover(track, `${directory}/${imageNames[1]}`);
  assert.equal(shell('md5sum', `${remoteAudio}/${suffix}.wav`).split(/\s+/)[0], md5(wav));
  record('Rescanning preserves the manually selected cover and the audio file remains byte-identical', { audioMd5: md5(wav) });
  await page.screenshot({ path: `${dirname(output)}/cover-picker-library.png` });
  const version = /versionName=([^\s]+)/.exec(shell('dumpsys', 'package', 'com.musync.desktop'))?.[1]; assert(version);
  const assets = await page.evaluate(() => Array.from(document.scripts).map(script => script.src).filter(Boolean));
  writeFileSync(output, JSON.stringify({ version, assets, date: new Date().toISOString(), serial, checks }, null, 2) + '\n');
} catch (error) {
  writeFileSync(output, JSON.stringify({ date: new Date().toISOString(), serial, checks, failure: String(error) }, null, 2) + '\n');
  if (lastXml) writeFileSync(`${dirname(output)}/cover-picker-failure-ui.xml`, lastXml);
  if (page) await page.screenshot({ path: `${dirname(output)}/cover-picker-failure.png` }).catch(() => {});
  throw error;
} finally {
  if (browser) await browser.close();
  if (forwardCreated) { try { command('forward', '--remove', `tcp:${port}`); } catch {} }
  try { shell('rm', '-rf', remoteAudio, remoteImages); shell('rm', '-f', `/data/local/tmp/${suffix}.xml`); } catch {}
  rmSync(directory, { recursive: true, force: true });
}
