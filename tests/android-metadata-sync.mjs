// Real APK integration, restricted to an explicitly selected emulator. Synthetic
// audio/lyrics/artwork only; never writes a personal phone or the user's library.
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const serial=process.env.ANDROID_SERIAL;
assert(/^emulator-\d+$/.test(serial||''),'Set ANDROID_SERIAL to an emulator; physical devices are forbidden');
const adb=`${process.env.ANDROID_HOME||'/home/isaac-begue/Android/Sdk'}/platform-tools/adb`;
const command=(...args)=>execFileSync(adb,['-s',serial,...args],{encoding:'utf8'}).trim();
const shell=(...args)=>command('shell',...args);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const directory=mkdtempSync(`${tmpdir()}/musync-metadata-android-`);
const suffix=directory.split('/').at(-1); const remote=`/storage/emulated/0/Music/${suffix}`;
const output=process.env.MUSYNC_ANDROID_REPORT||'docs/android/metadata-sync-0.3.1.json';
const hash=bytes=>createHash('md5').update(bytes).digest('hex');
const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==','base64');
const art=`${hash(image)}.png`; mkdirSync(`${directory}/.musync-covers`); writeFileSync(`${directory}/.musync-covers/${art}`,image);
const wav=Buffer.alloc(44+44100*2); wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(44100,24);wav.writeUInt32LE(88200,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
writeFileSync(`${directory}/fixture.wav`,wav);
const envelope={musync_metadata:1,key:hash(Buffer.from(suffix)),audio_size:wav.length,audio_hash:hash(wav),metadata:{title:'Datos desde PC',artist:'Musync QA',album:'Álbum inicial',year:2026,genre:'Fixture',lyrics:'[00:00.00] Letra de prueba',cover:art}};
const pushEnvelope=()=>{writeFileSync(`${directory}/fixture.wav.musync.json`,JSON.stringify(envelope));command('push',`${directory}/fixture.wav.musync.json`,`${remote}/fixture.wav.musync.json`);};
const checks=[];let browser;
try {
  shell('mkdir','-p',`${remote}/.musync-covers`);
  command('push',`${directory}/fixture.wav`,`${remote}/fixture.wav`);
  command('push',`${directory}/.musync-covers/${art}`,`${remote}/.musync-covers/${art}`);pushEnvelope();
  shell('pm','grant','com.musync.desktop','android.permission.READ_MEDIA_AUDIO');
  shell('appops','set','--uid','com.musync.desktop','MANAGE_EXTERNAL_STORAGE','deny');
  shell('am','start','-W','-n','com.musync.desktop/.MainActivity');
  const pid=shell('pidof','com.musync.desktop');command('forward','tcp:9229',`localabstract:webview_devtools_remote_${pid}`);
  for(let i=0;i<60;i++){try{browser=await chromium.connectOverCDP('http://127.0.0.1:9229');break;}catch{await sleep(250);}}
  assert(browser,'WebView did not become available');
  const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('http://tauri.localhost'));
  assert(page,'Missing Musync WebView');
  await page.waitForFunction(()=>window.__TAURI_INTERNALS__?.invoke);
  const invoke=(name,args={})=>page.evaluate(({name,args})=>window.__TAURI_INTERNALS__.invoke(name,args),{name,args});
  assert.equal((await invoke('metadata_storage_access',{request:false})).granted,false);
  checks.push({name:'Android reports missing non-media file access without opening settings',passed:true});
  shell('appops','set','--uid','com.musync.desktop','MANAGE_EXTERNAL_STORAGE','allow');
  assert.equal((await invoke('metadata_storage_access',{request:false})).granted,true);
  const scan=await invoke('scan_music',{path:remote});assert.equal(scan.imported,1);assert.deepEqual(scan.warnings,[]);
  let track=(await invoke('get_library')).find(t=>t.path===`${remote}/fixture.wav`);assert(track);assert.equal(track.title,envelope.metadata.title);assert.equal(track.lyrics,envelope.metadata.lyrics);
  const artwork=await page.evaluate(async path=>{const response=await fetch(`http://127.0.0.1:4040/api/cover?path=${encodeURIComponent(path)}`);return{status:response.status,mime:response.headers.get('content-type'),size:(await response.arrayBuffer()).byteLength};},track.cover_path);
  assert.equal(artwork.status,200);assert.equal(artwork.mime,'image/png');assert.equal(artwork.size,image.length);
  checks.push({name:'Real APK imports portable metadata, LRC and artwork into canonical private cache',passed:true,cover:artwork});
  const edit=async title=>invoke('save_track_metadata',{trackId:track.id,candidateId:null,writeToFile:false,metadata:{title,artist:track.artist,album:track.album,year:track.year,genre:track.genre,lyrics:'[00:00.00] Editada en Android'}});
  track=await edit('Editada en móvil');
  let outgoing=JSON.parse(shell('cat',`${remote}/fixture.wav.musync.json`));assert.equal(outgoing.metadata.title,'Editada en móvil');assert.equal(outgoing.metadata.lyrics,'[00:00.00] Editada en Android');
  assert.equal(shell('md5sum',`${remote}/fixture.wav`).split(/\s+/)[0],hash(wav));
  checks.push({name:'Android publishes edited title and lyrics while keeping audio bytes intact',passed:true});
  Object.assign(envelope,outgoing);envelope.metadata.album='Álbum corregido en PC';pushEnvelope();
  await invoke('synchronize_local_metadata');track=(await invoke('get_library')).find(t=>t.id===track.id);assert.equal(track.album,'Álbum corregido en PC');assert.equal(track.title,'Editada en móvil');
  checks.push({name:'Returning PC changes merge into Android without losing mobile edits',passed:true});
  envelope.metadata.title='Título remoto en conflicto';pushEnvelope();track=await edit('Título local en conflicto');
  const report=await invoke('synchronize_local_metadata');const conflict=report.conflicts.find(c=>c.track_id===track.id);assert(conflict);assert.equal(conflict.local.title,'Título local en conflicto');assert.equal(conflict.remote.title,'Título remoto en conflicto');
  await invoke('resolve_local_metadata_conflict',{trackId:track.id,resolution:{key:conflict.key,choice:'remote',local_token:conflict.local_token,remote_token:conflict.remote_token}});
  track=(await invoke('get_library')).find(t=>t.id===track.id);assert.equal(track.title,'Título remoto en conflicto');
  checks.push({name:'Conflicting edits stay separate until explicit resolution',passed:true});
  writeFileSync(output,JSON.stringify({version:shell('dumpsys','package','com.musync.desktop').match(/versionName=(\S+)/)?.[1]||'unknown',date:new Date().toISOString(),serial,checks},null,2)+'\n');console.log(JSON.stringify(checks,null,2));
} finally {
  if(browser)await browser.close();
  try{command('forward','--remove','tcp:9229');}catch{}
  shell('rm','-r',remote);rmSync(directory,{recursive:true,force:true});
}
