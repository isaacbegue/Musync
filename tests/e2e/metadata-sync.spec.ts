import { test, expect, type Page } from '@playwright/test';
async function setup(page: Page, android = false, denied = false) {
  await page.addInitScript(({ android, denied }) => {
    if (android) Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Musync QA Android' });
    localStorage.setItem('uiSounds', 'false'); localStorage.setItem('animations', 'false');
    let callback = 0;
    const library = [{id: 1,path: '/fixtures/song.mp3',title: 'Canción de prueba',artist: 'Artista',album: 'Álbum',year: 2000,genre: 'Pop',duration: 60,lyrics: null,cover_path: null,synced: true}];
    const local = {title: 'Título en PC',artist: 'Artista',album: 'Álbum',year: 2000,genre: 'Pop',lyrics: 'Letra local',cover: null};
    const conflict = {track_id: 1,key: 'fixture-key',title: 'Canción de prueba',fields: ['título','letra'],local,remote: {...local,title: 'Título en móvil',lyrics: 'Letra recibida'},local_token: 'local-version',remote_token: 'remote-version'};
    const qa = {commands: [] as any[], resolved: false, denied}; (window as any).__syncQA = qa;
    const report = () => ({updated: qa.resolved ? 1 : 0,covers: 0,conflicts: qa.resolved ? [] : [conflict],warnings: []});
    (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener() {}};
    (window as any).__TAURI_INTERNALS__ = {transformCallback: () => ++callback, async invoke(command: string,args: any = {}) {
      qa.commands.push({command,args});
      if (command === 'get_library') return library;
      if (command === 'get_playlists') return [];
      if (command === 'get_connected_devices') return android ? [] : [{name: 'Móvil de prueba',path: '/fixtures/device'}];
      if (command === 'plugin:event|listen') return args.handler;
      if (command === 'metadata_storage_access') return {granted: !qa.denied};
      if (command === 'synchronize_local_metadata') return report();
      if (command === 'resolve_local_metadata_conflict') {qa.resolved = true; return;}
      if (command === 'synchronize_device_metadata') {if (args.resolutions?.length) qa.resolved = true; return {track_ids:[1],metadata:report()};}
      if (command === 'sync_tracks_to_device') return {track_ids:[1],metadata:{updated:1,covers:1,conflicts:[],warnings:[]}};
      return null;
    }};
  }, {android,denied});
  await page.goto('/');
}

test('intercambio en PC revisa conflictos, envía decisión explícita y transfiere portadas', async ({page}) => {
  await setup(page); await page.locator('thead th').first().click();
  await page.getByRole('button',{name:'Sincronizar Móvil',exact:true}).click();
  const dialog = page.getByRole('dialog',{name:'Sincronización Móvil'});
  await dialog.getByRole('button',{name:'Sincronizar datos y portadas',exact:true}).click();
  await expect(dialog.getByRole('region',{name:'Conflicto: Canción de prueba'})).toBeVisible();
  await expect(dialog.getByText('Título en PC',{exact:true})).toBeVisible();
  await expect(dialog.getByText('Título en móvil',{exact:true})).toBeVisible();
  await dialog.getByRole('button',{name:'Conservar dispositivo',exact:true}).click();
  await expect(dialog.getByRole('region',{name:'Conflicto: Canción de prueba'})).toHaveCount(0);
  const resolution = await page.evaluate(()=>(window as any).__syncQA.commands.filter((call:any)=>call.command==='synchronize_device_metadata').at(-1));
  expect(resolution.args).toMatchObject({trackIds:[1],resolutions:[{key:'fixture-key',choice:'remote',local_token:'local-version',remote_token:'remote-version'}]});
  await dialog.getByRole('button',{name:'Pasar Seleccionadas al Dispositivo',exact:true}).click();
  await expect(dialog.getByText('1 canciones con datos actualizados · 1 portadas transferidas · 0 conflictos pendientes',{exact:true})).toBeVisible();
});

test('Android 320px: conflictos y versiones se pueden leer y resolver sin desbordarse', async ({page}) => {
  await page.setViewportSize({width:320,height:740}); await setup(page,true);
  await page.getByRole('button',{name:'Ajustes',exact:true}).click();
  await page.getByRole('button',{name:'Revisar y sincronizar datos',exact:true}).click();
  const conflict=page.getByRole('region',{name:'Conflicto: Canción de prueba'});
  await expect(conflict).toBeVisible();
  expect(await conflict.evaluate(e=>e.scrollWidth<=e.clientWidth)).toBe(true);
  const choice=conflict.getByRole('button',{name:'Conservar Este dispositivo',exact:true});
  await choice.scrollIntoViewIfNeeded(); await expect(choice).toBeInViewport(); await choice.click();
  await expect(conflict).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).__syncQA.commands.find((call:any)=>call.command==='resolve_local_metadata_conflict').args.resolution.choice)).toBe('local');
});

test('Android explica el permiso de intercambio y solo abre ajustes al pedirlo', async ({page}) => {
  await page.setViewportSize({width:390,height:844}); await setup(page,true,true);
  await page.getByRole('button',{name:'Ajustes',exact:true}).click();
  await expect(page.getByRole('button',{name:'Revisar y sincronizar datos',exact:true})).toBeDisabled();
  expect(await page.evaluate(()=>(window as any).__syncQA.commands.filter((call:any)=>call.command==='metadata_storage_access'&&call.args.request))).toHaveLength(0);
  await page.getByRole('button',{name:'Configurar acceso a archivos',exact:true}).click();
  expect(await page.evaluate(()=>(window as any).__syncQA.commands.filter((call:any)=>call.command==='metadata_storage_access'&&call.args.request))).toHaveLength(1);
  await page.evaluate(()=>{(window as any).__syncQA.denied=false;window.dispatchEvent(new Event('focus'));});
  await expect(page.getByRole('button',{name:'Revisar y sincronizar datos',exact:true})).toBeEnabled();
});


test('transferencia informa canciones omitidas sin tratarlas como fallo', async ({page}) => {
  await setup(page);
  await page.evaluate(() => {
    const ipc = (window as any).__TAURI_INTERNALS__;
    const original = ipc.invoke;
    ipc.invoke = (command: string, args: any) => command === 'sync_tracks_to_device'
      ? Promise.resolve({track_ids: [1], copied: 0, skipped: 1, metadata: {updated: 0, covers: 0, conflicts: [], warnings: []}})
      : original(command, args);
  });
  await page.locator('thead th').first().click();
  await page.getByRole('button', {name: 'Sincronizar Móvil', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Sincronización Móvil'});
  await dialog.getByRole('button', {name: 'Pasar Seleccionadas al Dispositivo'}).click();
  await expect(dialog.getByText('0 canciones copiadas; 1 omitidas por estar ya sincronizadas con Móvil de prueba.')).toBeVisible();
});
