import { test, expect, type Page } from '@playwright/test';

// IPC is a fixture; audio decoding/DSP and all React controls run for real.
async function setup(page: Page, count = 200, seconds = 60, lyrics: string | null = null, coverPath: string | null = null) {
  await page.addInitScript(({count,seconds,lyrics,coverPath}) => {
    localStorage.setItem('uiSounds','false');
    let callbackId=0;
    const callbacks = new Map(); const listeners = new Map();
    const library = Array.from({length:count}, (_,i)=>({ id:i+1,path:`/fixtures/${i+1}.wav`,title:`Canción ${String(i+1).padStart(3,'0')}`,artist:i%2 ? 'Artista B':'Artista A',album:i%2?'Álbum B':'Álbum A',year:2020+i%3,genre:i%2?'Rock':'Pop',duration:seconds,lyrics,cover_path:coverPath,synced:false }));
    (window as any).__qa = { library, commands: [], deleteMode: 'success' };
    (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
    (window as any).__TAURI_INTERNALS__={
      transformCallback(cb:unknown){callbacks.set(++callbackId,cb);return callbackId;},
      convertFileSrc(path:string){return `http://127.0.0.1:4040/api/stream?path=${encodeURIComponent(path)}`;},
      async invoke(command:string,args:any={}) {
        (window as any).__qa.commands.push({command,args});
        if(command==='plugin:event|listen'){listeners.set(args.event,args.handler); return args.handler;}
        if(command==='plugin:event|emit'){callbacks.get(listeners.get(args.event))?.({payload:args.payload});return;}
        if(command==='get_library')return library;
        if(command==='get_playlists')return [{id:1,name:'Favoritas',created_at:null,track_count:0}];
        if(command==='get_playlist_tracks')return library.slice(0,3);
        if(command==='get_connected_devices')return [];
        if(command==='scan_music')return {scanned:count,imported:count,metadata_errors:0,warnings:[]};
        if(command==='save_track_metadata'){const index=library.findIndex(t=>t.id===args.trackId);Object.assign(library[index],args.metadata);return library[index];}
        if(command==='metadata_storage_access')return {granted:true};
        if(command==='fetch_track_lyrics') { const track=library.find(t=>t.id===args.trackId)!; if(track.lyrics)return false; track.lyrics='[00:00.00]Letra recién encontrada'; return true; }
        if(command==='fetch_missing_lyrics') { let found=0; for(const track of library)if(!track.lyrics){track.lyrics='[00:00.00]Letra recién encontrada';found++;}return found; }
        if(command==='delete_local_track'||command==='delete_local_tracks') {
          const ids=command==='delete_local_track'?[args.trackId]:args.tracks.map((track:any)=>track[0]);
          const mode=(window as any).__qa.deleteMode;
          if(mode==='failure')throw new Error('Android canceló la eliminación solicitada');
          const removed=mode==='partial'?ids.slice(0,1):ids;
          for(let i=library.length-1;i>=0;i--)if(removed.includes(library[i].id))library.splice(i,1);
          if(mode==='partial')throw new Error('Se eliminó un archivo; Android no autorizó los restantes');
          return;
        }
        if(command==='get_download_capabilities')return {supported:false,yt_dlp_version:null,ffmpeg_available:false,message:'Motor no disponible en este entorno de prueba'};
        if(command==='list_download_jobs')return [];
        return null;
      },
    };
  }, {count,seconds,lyrics,coverPath});
  const rate=44100, samples=Math.ceil(seconds*rate), wav=Buffer.alloc(44+samples*2);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(samples*2,40);
  for(let i=0;i<samples;i++)wav.writeInt16LE(Math.round(Math.sin(i/rate*Math.PI*880)*2000),44+i*2);
  await page.route('http://127.0.0.1:4040/api/stream?*', route=>route.fulfill({status:200,contentType:'audio/wav',body:wav,headers:{'Access-Control-Allow-Origin':'*'}}));
  await page.route('http://127.0.0.1:4040/api/cover?*', route=>route.fulfill({status:200,contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400"><rect width="400" height="400" fill="#24244a"/><circle cx="200" cy="160" r="96" fill="#05dccc"/><path d="M104 250 200 90 296 250Z" fill="#8644e9"/><text x="200" y="330" text-anchor="middle" font-family="sans-serif" font-size="32" fill="white">MUSYNC</text></svg>',headers:{'Access-Control-Allow-Origin':'*'}}));
  await page.goto('/');
  await expect(page.getByLabel('Buscar en biblioteca')).toBeVisible();
}

async function expectTouchable(page: Page, locator: ReturnType<Page['locator']>) {
  await expect(locator).toBeVisible();
  expect(await locator.evaluate(element => {
    const box = element.getBoundingClientRect();
    const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return box.x >= 0 && box.right <= innerWidth && box.y >= 0 && box.bottom <= innerHeight && (target === element || element.contains(target));
  })).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

for (const size of [{width:320,height:568}, {width:390,height:844}, {width:423,height:844}]) {
  test(`móvil ${size.width}x${size.height}: ajustes completos y menú de canción actual`, async ({page}) => {
    await page.setViewportSize(size); await setup(page, 12);
    await page.locator('.mobile-song-item').first().click();
    await page.getByRole('button', {name:'Cerrar fila actual'}).click();
    await expect(page.locator('.queue-panel')).toHaveCount(0);
    await page.locator('.mobile-bottom-nav').getByText('Ajustes',{exact:true}).click();
    const settings = page.getByRole('region', {name:'Ajustes de Musync'});
    const lastAction = settings.getByRole('button', {name:'Buscar Letras Faltantes'});
    await lastAction.scrollIntoViewIfNeeded();
    await expectTouchable(page,lastAction);
    expect(await settings.evaluate(element => element.scrollTop > 0)).toBe(true);
    const bounds = await lastAction.boundingBox();
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual((await page.locator('.player-bar').boundingBox())!.y);
    await page.screenshot({path:`docs/qa-mobile-settings-bottom-${size.width}.png`});

    const menuButton = page.getByRole('button',{name:'Opciones de la canción actual',exact:true});
    await expectTouchable(page,menuButton);
    await menuButton.click();
    let menu = page.getByRole('dialog',{name:'Opciones de canción',exact:true});
    await expect(menu).toContainText('Canción 001');
    await menu.getByRole('button',{name:'Editar información / buscar datos'}).click();
    await page.getByLabel('Título',{exact:true}).fill('Título desde canción actual');
    await page.getByRole('button',{name:'Guardar cambios',exact:true}).click();
    await expect(page.locator('.player-info h3')).toHaveText('Título desde canción actual');
    await menuButton.click();
    await menu.getByRole('button',{name:'Buscar letra de esta canción'}).click();
    await expect.poll(()=>page.evaluate(()=>(window as any).__qa.commands.filter((command:any)=>command.command==='fetch_track_lyrics').length)).toBe(1);
    await expect(page.locator('.app-notice')).toContainText('Letra encontrada');
    await menuButton.click();
    await menu.getByRole('button',{name:'Buscar letra de esta canción'}).click();
    await expect(page.locator('.app-notice')).toContainText('Esta canción ya tiene letra');
    expect(await page.evaluate(()=>(window as any).__qa.commands.filter((command:any)=>command.command==='fetch_track_lyrics').length)).toBe(1);

    await menuButton.click();
    menu = page.getByRole('dialog',{name:'Opciones de canción',exact:true});
    const deleteAction = menu.getByRole('button',{name:'Eliminar archivo del dispositivo'});
    await deleteAction.scrollIntoViewIfNeeded();
    await expectTouchable(page,deleteAction);
    await expectTouchable(page,menu.getByRole('button',{name:'Cerrar opciones de canción'}));
    await deleteAction.click();
    await expect(page.locator('.delete-track-preview-title')).toContainText('Título desde canción actual');
    await page.locator('.delete-confirm-card').getByRole('button',{name:'Cancelar',exact:true}).click();
    expect(await page.evaluate(()=>(window as any).__qa.commands.some((command:any)=>command.command==='delete_local_track'))).toBe(false);
  });

  test(`móvil ${size.width}x${size.height}: buscar letras y seleccionar varias sin reproducirlas`, async ({page}) => {
    await page.setViewportSize(size); await setup(page, 12);
    const lyrics = page.locator('.mobile-library-actions').getByRole('button',{name:'Buscar letras',exact:true});
    await expectTouchable(page,lyrics);
    await lyrics.click();
    await expect.poll(()=>page.evaluate(()=>(window as any).__qa.commands.filter((command:any)=>command.command==='fetch_missing_lyrics').length)).toBe(1);
    await page.getByRole('button',{name:'Seleccionar canciones',exact:true}).click();
    const cards=page.locator('.mobile-song-item');
    await cards.nth(0).getByRole('checkbox').check();
    await cards.nth(1).click();
    await expect(cards.nth(0).getByRole('checkbox')).toBeChecked();
    await expect(cards.nth(1).getByRole('checkbox')).toBeChecked();
    await expect(page.getByRole('button',{name:'Terminar selección',exact:true})).toContainText('(2)');
    await expect(page.locator('.player-info h3')).toHaveText('No hay pista');
    await cards.nth(0).getByRole('checkbox').uncheck();
    await expect(page.getByRole('button',{name:'Terminar selección',exact:true})).toContainText('(1)');
    await page.getByRole('button',{name:'Seleccionar toda la vista',exact:true}).click();
    await expect(page.getByRole('button',{name:'Terminar selección',exact:true})).toContainText('(12)');
    await page.locator('.mass-action-bar').getByRole('button',{name:'Eliminar archivos',exact:true}).click();
    await expect(page.locator('.delete-confirm-card')).toContainText('¿Eliminar 12 archivos de audio?');
    await page.locator('.delete-confirm-card').getByRole('button',{name:'Cancelar',exact:true}).click();
    await page.getByRole('button',{name:'Terminar selección',exact:true}).click();
    await expect(page.locator('.mobile-song-checkbox')).toHaveCount(0);
    await expect(page.locator('.mass-action-bar')).toHaveCount(0);
    await expect(page.locator('.player-info h3')).toHaveText('No hay pista');
  });

  test(`móvil ${size.width}x${size.height}: portada nítida y letras ocupan espacios separados`, async ({page}) => {
    await page.setViewportSize(size); await setup(page,2,60,'[00:00.00]Una línea larga y legible\n[00:30.00]La música continúa','/fixtures/cover.svg');
    await page.locator('.mobile-song-item').first().click();
    await page.getByRole('button',{name:'Cerrar fila actual'}).click();
    await page.getByRole('button',{name:'Visualizador y letras',exact:true}).click();
    const visualizer=page.getByRole('dialog',{name:'Visualizador y letras',exact:true});
    await visualizer.getByRole('button',{name:'Opciones de portada',exact:true}).click();
    await visualizer.getByRole('button',{name:'Portada frontal nítida',exact:true}).click();
    const cover=visualizer.locator('.visualizer-foreground-cover img');
    await expect(cover).toBeVisible();
    await expect.poll(()=>cover.evaluate((image:HTMLImageElement)=>image.complete && image.naturalWidth)).toBe(400);
    const firstLine=visualizer.getByText('Una línea larga y legible',{exact:true});
    await expect(firstLine).toBeInViewport({ratio:1});
    expect(await visualizer.evaluate(element=>{
      const cover=element.querySelector('.visualizer-foreground-cover img')!.getBoundingClientRect();
      const lyrics=element.querySelector('.lyrics-scroll-box')!.getBoundingClientRect();
      const line=element.querySelector('.lyrics-scroll-box p')!.getBoundingClientRect();
      return cover.bottom <= lyrics.top && cover.bottom <= line.top && line.bottom <= lyrics.bottom && lyrics.bottom <= element.querySelector('.visualizer-playback-controls')!.getBoundingClientRect().top;
    })).toBe(true);
    await expectTouchable(page,visualizer.getByRole('button',{name:'Cerrar visualizador'}));
    await expectTouchable(page,visualizer.getByRole('button',{name:'Pausar',exact:true}));
    await page.screenshot({path:`docs/qa-mobile-cover-lyrics-${size.width}.png`});
    await visualizer.getByRole('button',{name:'Cerrar visualizador'}).click();
  });
}

test('borrado cancelado muestra error inline y permite reintentar; lote parcial conserva pendientes',async({page})=>{
  await page.setViewportSize({width:390,height:844}); await setup(page,4);
  const alerts:string[]=[];page.on('dialog',async dialog=>{alerts.push(dialog.message());await dialog.dismiss();});
  await page.locator('.mobile-song-item').first().click();
  await page.getByRole('button',{name:'Cerrar fila actual'}).click();
  await page.evaluate(()=>(window as any).__qa.deleteMode='failure');
  await page.getByRole('button',{name:'Opciones de la canción actual'}).click();
  await page.getByRole('button',{name:'Eliminar archivo del dispositivo'}).click();
  await page.getByRole('button',{name:'Eliminar definitivamente',exact:true}).click();
  await expect(page.locator('.delete-confirm-card').getByRole('alert')).toContainText('Android canceló');
  await expect(page.locator('.player-info h3')).toHaveText('Canción 001');
  await expectTouchable(page,page.getByRole('button',{name:'Reintentar eliminación',exact:true}));
  await page.evaluate(()=>(window as any).__qa.deleteMode='success');
  await page.getByRole('button',{name:'Reintentar eliminación',exact:true}).click();
  await expect(page.locator('.delete-confirm-card')).toHaveCount(0);
  await expect(page.locator('.player-info h3')).toHaveText('Canción 002');
  await expect(page.locator('.mobile-song-item')).toHaveCount(3);

  await page.getByRole('button',{name:'Seleccionar canciones',exact:true}).click();
  await page.getByRole('button',{name:'Seleccionar toda la vista',exact:true}).click();
  await page.evaluate(()=>(window as any).__qa.deleteMode='partial');
  await page.locator('.mass-action-bar').getByRole('button',{name:'Eliminar archivos',exact:true}).click();
  await page.getByRole('button',{name:'Eliminar 3 archivos',exact:true}).click();
  await expect(page.locator('.delete-confirm-card').getByRole('alert')).toContainText('no autorizó los restantes');
  await expect(page.locator('.delete-confirm-card')).toContainText('¿Eliminar 2 archivos de audio?');
  await expect(page.locator('.player-info h3')).toHaveText('Canción 003');
  await page.evaluate(()=>(window as any).__qa.deleteMode='success');
  await page.getByRole('button',{name:'Reintentar eliminación',exact:true}).click();
  await expect(page.locator('.delete-confirm-card')).toHaveCount(0);
  await expect(page.locator('.player-info h3')).toHaveText('No hay pista');
  await expect(page.locator('.mobile-song-item')).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).__qa.commands.filter((command:any)=>command.command==='delete_local_tracks').map((command:any)=>command.args.tracks.map((track:any)=>track[0])))).toEqual([[2,3,4],[3,4]]);
  expect(alerts).toEqual([]);
});
