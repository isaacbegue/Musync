import { test, expect, type Page } from '@playwright/test';

// IPC is a fixture; audio decoding/DSP and all React controls run for real.
async function setup(page: Page, count = 200, seconds = 60, lyrics: string | null = null, coverPath: string | null = null) {
  await page.addInitScript(({count,seconds,lyrics,coverPath}) => {
    localStorage.setItem('uiSounds','false');
    let callbackId=0;
    const callbacks = new Map(); const listeners = new Map();
    const library = Array.from({length:count}, (_,i)=>({ id:i+1,path:`/fixtures/${i+1}.wav`,title:`Canción ${String(i+1).padStart(3,'0')}`,artist:i%2 ? 'Artista B':'Artista A',album:i%2?'Álbum B':'Álbum A',year:2020+i%3,genre:i%2?'Rock':'Pop',duration:seconds,lyrics,cover_path:coverPath,synced:false }));
    (window as any).__qa = { library, commands: [] };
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

test('selección crea fila de 150 desde pista elegida; siguiente, pausa, buscar y mix', async({page})=>{
  await setup(page);
  await page.locator('tbody tr').nth(10).click();
  await expect(page.locator('.queue-panel-header')).toContainText('(150)');
  await expect(page.locator('.queue-item-title').first()).toHaveText('Canción 011');
  await expect(page.getByRole('button',{name:'Pausar',exact:true})).toBeVisible();
  await page.locator('.player-bar').getByRole('button',{name:'Siguiente',exact:true}).click();
  await expect(page.locator('.player-info h3')).toHaveText('Canción 012');
  await page.getByRole('button',{name:'Pausar',exact:true}).click();
  await expect(page.getByRole('button',{name:'Reproducir',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Cerrar fila actual'}).click();
  await page.getByLabel('Buscar en biblioteca').fill('Artista B');
  await page.locator('.library-toolbar .btn-quickmix').click();
  await expect(page.locator('.queue-item')).toHaveCount(100);
  await expect(page.locator('.queue-item-artist').first()).toHaveText('Artista B');
});

test('inserción al final no se pierde tras 150, reordenamiento y duplicados',async({page})=>{
  await setup(page);
  await page.locator('tbody tr').first().click();
  await page.getByRole('button',{name:'Cerrar fila actual'}).click();
  await page.locator('tbody tr').nth(5).locator('td').last().locator('div').first().click();
  await page.getByText('Agregar al final de la fila',{exact:true}).click();
  await expect(page.locator('.queue-item')).toHaveCount(151);
  await expect(page.locator('.queue-item-title').last()).toHaveText('Canción 006');
  await page.locator('.queue-item').nth(1).getByTitle('Mover hacia abajo').click();
  await expect(page.locator('.queue-item-title').nth(1)).toHaveText('Canción 003');
  await page.locator('.queue-item').nth(1).getByTitle('Quitar de la fila').click();
  await expect(page.locator('.queue-item')).toHaveCount(150);
});

test('recarga restaura orden, duplicados y modos sin reproducir hasta solicitarlo',async({page})=>{
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  // Observe both real playback paths, including autoplay that a paused UI could hide.
  await page.addInitScript(()=>{
    (window as any).__qaPlaybackStarts=0;
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(this:AudioBufferSourceNode,...args:Parameters<typeof start>){
      (window as any).__qaPlaybackStarts++;
      return start.apply(this,args);
    };
    const play=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function(this:HTMLMediaElement){
      (window as any).__qaPlaybackStarts++;
      return play.call(this);
    };
  });
  await setup(page,6);
  await page.locator('tbody tr').nth(1).click();
  await page.getByRole('button',{name:'Cerrar fila actual'}).click();
  await page.getByRole('button',{name:'Opciones de Canción 003',exact:true}).click();
  await page.getByText('Agregar al final de la fila',{exact:true}).click();
  await expect(page.locator('.queue-item')).toHaveCount(6);
  await page.locator('.queue-item').last().getByTitle('Mover hacia arriba').click();
  await page.locator('.queue-item').nth(4).getByTitle('Mover hacia arriba').click();
  // Select the second occurrence, so a restore by track ID would be caught.
  await page.locator('.queue-item').nth(3).click();
  await page.getByTitle('Aleatorio (Shuffle)',{exact:true}).click();
  await page.getByTitle('Repetir: Desactivado').click();
  await expect(page.getByRole('button',{name:'Pausar',exact:true})).toBeVisible();
  const titles=await page.locator('.queue-item-title').allTextContents();
  const identities=await page.locator('.queue-item').evaluateAll(items=>items.map(item=>item.getAttribute('data-rfd-draggable-id')));
  const selected=await page.locator('.queue-item.playing').getAttribute('data-rfd-draggable-id');
  expect(titles.filter(title=>title==='Canción 003')).toHaveLength(2);
  expect(new Set(identities).size).toBe(6);
  const saved=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('musync:queue:v1')||'null'));
  await expect.poll(async()=>{
    const value=await saved();
    return value && {ids:value.entries.map((entry:any)=>entry.queueId),current:value.currentQueueId,repeat:value.repeatMode,shuffle:value.shuffleEnabled};
  }).toEqual({ids:identities,current:selected,repeat:'all',shuffle:true});

  await page.reload();
  await expect(page.locator('.player-info h3')).toHaveText('Canción 003');
  await expect(page.getByRole('button',{name:'Reproducir',exact:true})).toBeVisible();
  await expect(page.getByTitle('Aleatorio (Shuffle)',{exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(page.getByTitle('Repetir: Todo')).toBeVisible();
  await page.getByTitle('Ver / ocultar fila actual').click();
  await expect(page.locator('.queue-item-title')).toHaveText(titles);
  expect(await page.locator('.queue-item').evaluateAll(items=>items.map(item=>item.getAttribute('data-rfd-draggable-id')))).toEqual(identities);
  await expect(page.locator('.queue-item.playing')).toHaveAttribute('data-rfd-draggable-id',selected!);
  // Allow decoding/preload to settle; neither may start music after restoration.
  await page.waitForTimeout(800);
  expect(await page.evaluate(()=>(window as any).__qaPlaybackStarts)).toBe(0);
  await expect(page.getByLabel('Posición de reproducción',{exact:true})).toHaveValue('0');
  await page.getByRole('button',{name:'Reproducir',exact:true}).click();
  await expect(page.getByRole('button',{name:'Pausar',exact:true})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>(window as any).__qaPlaybackStarts)).toBeGreaterThan(0);
  await expect.poll(async()=>Number(await page.getByLabel('Posición de reproducción',{exact:true}).inputValue())).toBeGreaterThan(0);
  await expect(page.locator('.queue-item.playing')).toHaveAttribute('data-rfd-draggable-id',selected!);
  expect(errors).toEqual([]);
});

test('avance automático y parada al final usan estado actualizado',async({page})=>{
  await setup(page,2,1.25);
  await page.locator('tbody tr').first().click();
  await expect(page.locator('.player-info h3')).toHaveText('Canción 002',{timeout:10000});
  await expect(page.getByRole('button',{name:'Reproducir',exact:true})).toBeVisible({timeout:10000});
});

test('controles remotos usan la canción y cola actuales',async({page})=>{
  await setup(page,4);
  await page.locator('tbody tr').nth(1).click();
  await page.evaluate(()=> (window as any).__TAURI_INTERNALS__.invoke('plugin:event|emit',{event:'remote_command',payload:{action:'next'}}));
  await expect(page.locator('.player-info h3')).toHaveText('Canción 003');
  await page.evaluate(()=> (window as any).__TAURI_INTERNALS__.invoke('plugin:event|emit',{event:'remote_command',payload:{action:'volume',value:0}}));
  await expect(page.getByLabel('Volumen',{exact:true})).toHaveValue('0');
});

test('móvil 390: cola desde selección, controles completos, metadatos y pestañas',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await setup(page,10);
  await page.locator('.mobile-song-item').nth(5).click();
  await expect(page.locator('.queue-item')).toHaveCount(5);
  await expect(page.locator('.queue-item-title').first()).toHaveText('Canción 006');
  await page.screenshot({path:'docs/qa-mobile-queue.png'});
  await page.getByRole('button',{name:'Cerrar fila actual'}).click();
  for(const label of ['Posición de reproducción','Volumen'])await expect(page.getByLabel(label,{exact:true})).toBeVisible();
  await expect(page.getByTitle('Aleatorio (Shuffle)',{exact:true})).toBeVisible();
  await page.getByTitle('Ecualizador, Normalizador y Boost').click();
  await expect(page.getByRole('dialog',{name:'Ecualizador',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Cerrar ecualizador'}).click();
  await page.locator('.mobile-song-item').first().locator('button').click();
  await page.getByRole('button',{name:'Editar información / buscar datos'}).click();
  await page.getByLabel('Título',{exact:true}).fill('Título editado');
  await page.getByRole('button',{name:'Guardar cambios'}).click();
  await expect(page.locator('.mobile-song-title').first()).toHaveText('Título editado');
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);
  expect(overflow).toBe(false);
  await page.screenshot({path:'docs/qa-mobile.png'});
  await page.locator('.mobile-bottom-nav').getByText('Explorar',{exact:true}).click();
  await expect(page.getByText('Explora y guarda música')).toBeVisible();
});

test('biblioteca vacía permite elegir carpeta y ajustar ruta una vez',async({page})=>{
  await setup(page,0);
  await expect(page.getByRole('button',{name:'Elegir Directorio de Música'})).toBeVisible();
  await page.locator('.sidebar').getByText('Ajustes',{exact:true}).click();
  await page.getByPlaceholder('Ej: /storage/emulated/0/Music o /mnt/datos/Música').fill('/tmp/mi-musica');
  await page.getByRole('button',{name:'Guardar y Escanear'}).click();
  await expect.poll(()=>page.evaluate(()=>(window as any).__qa.commands.filter((c:any)=>c.command==='scan_music'&&c.args.path==='/tmp/mi-musica').length)).toBe(1);
});

test('vista artista respeta búsqueda y navega sin desbordar escritorio',async({page})=>{
  await page.setViewportSize({width:1440,height:900}); await setup(page,12);
  await page.getByLabel('Buscar en biblioteca').fill('Artista A');
  await page.locator('.view-pill').filter({hasText:'artistas'}).click();
  await expect(page.locator('.group-card')).toHaveCount(1);
  await page.locator('.group-card').click();
  await expect(page.locator('tbody tr')).toHaveCount(6);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
  await page.screenshot({path:'docs/qa-desktop.png'});
});

test('repetir una mantiene varias transiciones y selección Shift tras filtrar es segura',async({page})=>{
  await setup(page,12,1.5);
  const errors:string[]=[]; page.on('pageerror',error=>errors.push(error.message));
  await page.locator('tbody tr').nth(10).click();
  await page.getByRole('button',{name:'Cerrar fila actual'}).click();
  await page.getByLabel('Buscar en biblioteca').fill('Canción 001');
  await page.locator('tbody tr').first().click({modifiers:['Shift']});
  await page.getByTitle('Repetir: Desactivado').click();
  await page.getByTitle('Repetir: Todo').click();
  await expect(page.locator('.player-info h3')).toHaveText('Canción 001');
  await page.waitForTimeout(6500);
  await expect(page.locator('.player-info h3')).toHaveText('Canción 001');
  await expect(page.getByRole('button',{name:'Pausar',exact:true})).toBeVisible();
  expect(errors).toEqual([]);
});

test('320 px: búsqueda, navegación y controles caben en pantalla',async({page})=>{
  await page.setViewportSize({width:320,height:740}); await setup(page,4);
  for(const label of ['Volumen','Posición de reproducción'])await expect(page.getByLabel(label,{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
  await page.locator('.mobile-bottom-nav').getByText('Ajustes',{exact:true}).click();
  await page.getByRole('button',{name:'Animaciones activadas'}).click();
  await expect(page.getByRole('button',{name:'Animaciones desactivadas'})).toBeVisible();
  expect(await page.evaluate(()=>localStorage.getItem('animations'))).toBe('false');
});

test('voz externa: no activa reconocimiento ni micrófono y conserva órdenes del sistema',async({page})=>{
  await page.addInitScript(()=>{
    (window as any).__microphoneCalls=0;
    class ForbiddenRecognition { constructor(){ (window as any).__microphoneCalls++; throw new Error('Musync no debe iniciar reconocimiento propio'); } }
    Object.defineProperty(window,'SpeechRecognition',{value:ForbiddenRecognition,configurable:true});
    Object.defineProperty(window,'webkitSpeechRecognition',{value:ForbiddenRecognition,configurable:true});
  });
  await page.setViewportSize({width:390,height:844});
  await setup(page,4);
  await expect(page.getByRole('button',{name:/Comando por voz|Reconocimiento de voz/})).toHaveCount(0);
  await page.locator('.mobile-song-item').first().click();
  await page.evaluate(()=> (window as any).__TAURI_INTERNALS__.invoke('plugin:event|emit',{event:'remote_command',payload:{action:'next'}}));
  await expect(page.locator('.player-info h3')).toHaveText('Canción 002');
  await page.getByRole('button',{name:'Cerrar fila actual'}).click();
  await page.locator('.mobile-bottom-nav').getByText('Ajustes',{exact:true}).click();
  await expect(page.getByRole('heading',{name:'Tu asistente, tu música'})).toBeVisible();
  await expect(page.getByText(/Musync no escucha el micrófono/)).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>(window as any).__microphoneCalls)).toBe(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
});

for (const width of [320, 390, 423, 1440]) {
  test(`visualizador ${width} px: acceso visible, letras y cierre sin perder controles`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    await setup(page, 4, 60, '[00:00.00]Primera línea de prueba\n[00:30.00]Segunda línea de prueba');
    await page.locator(width < 768 ? '.mobile-song-item' : 'tbody tr').first().click();
    await page.getByRole('button', { name: 'Cerrar fila actual' }).click();
    await expect(page.locator('.queue-panel')).toHaveCount(0);
    const launcher = page.getByRole('button', { name: 'Visualizador y letras', exact: true });
    await expect(launcher).toBeVisible();
    await expect(launcher.locator('svg')).toHaveClass(/lucide-audio-lines/);
    if (width < 768) await expect(launcher.locator('span')).toBeVisible();
    // A visible control may still overlap another; verify its center can receive a tap.
    for (const control of [launcher, page.getByLabel('Volumen', { exact: true }), page.getByLabel('Posición de reproducción', { exact: true }), page.getByTitle('Ecualizador, Normalizador y Boost'), page.getByTitle('Ver / ocultar fila actual')]) {
      await expect(control).toBeVisible();
      expect(await control.evaluate(element => {
        const box = element.getBoundingClientRect();
        const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return box.x >= 0 && box.right <= innerWidth && box.y >= 0 && box.bottom <= innerHeight && (target === element || element.contains(target));
      })).toBe(true);
    }
    await page.screenshot({ path: `docs/qa-visualizer-access-${width}.png` });
    await launcher.click();
    const visualizer = page.getByRole('dialog', { name: 'Visualizador y letras', exact: true });
    await expect(visualizer).toBeVisible();
    await expect(visualizer.locator('canvas')).toBeVisible();
    await expect(visualizer.getByText('Primera línea de prueba', { exact: true })).toBeVisible();
    await expect(visualizer.getByRole('button', { name: 'Cerrar visualizador' })).toBeFocused();
    expect(await visualizer.evaluate(element => element.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `docs/qa-visualizer-open-${width}.png` });
    await visualizer.getByRole('button', { name: 'Cerrar visualizador' }).click();
    await expect(visualizer).toHaveCount(0);
    await expect(launcher).toBeFocused();
    await expect(page.locator('.player-info h3')).toHaveText('Canción 001');
    if (width >= 768) {
      await launcher.click();
      await page.keyboard.press('Escape');
      await expect(visualizer).toHaveCount(0);
      await expect(launcher).toBeFocused();
    }
    expect(errors).toEqual([]);
  });
}

for (const width of [320, 423, 1440]) {
  test(`portada frontal ${width} px: nítida, opcional y persistente sin tapar letras`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 768 ? 740 : 900 });
    await setup(page, 2, 60, '[00:00.00]La letra permanece visible\n[00:30.00]La música continúa', '/fixtures/cover.svg');
    await page.locator(width < 768 ? '.mobile-song-item' : 'tbody tr').first().click();
    await page.getByRole('button', { name: 'Cerrar fila actual' }).click();
    await expect(page.locator('.queue-panel')).toHaveCount(0);
    // Keep the original shortcut of tapping the current song as well as the explicit button.
    await page.locator('.player-info').click();
    const visualizer = page.getByRole('dialog', { name: 'Visualizador y letras', exact: true });
    await visualizer.getByRole('button', { name: 'Opciones de portada' }).click();
    const option = visualizer.getByRole('button', { name: 'Portada frontal nítida', exact: true });
    expect(await option.evaluate(element => {
      const box = element.getBoundingClientRect();
      return box.x >= 0 && box.right <= innerWidth && box.y >= 0 && box.bottom <= innerHeight;
    })).toBe(true);
    await option.click();
    const artwork = visualizer.locator('.visualizer-foreground-cover img');
    await expect(artwork).toBeVisible();
    await expect.poll(() => artwork.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth)).toBe(400);
    expect(await artwork.evaluate(image => getComputedStyle(image).filter)).toBe('none');
    await expect(visualizer.getByText('La letra permanece visible', { exact: true })).toBeVisible();
    await expect(visualizer.locator('canvas')).toBeVisible();
    expect(await visualizer.evaluate(element => {
      const cover = element.querySelector('.visualizer-foreground-cover')!.getBoundingClientRect();
      const lyrics = element.querySelector('.lyrics-scroll-box')!.getBoundingClientRect();
      return cover.x >= 0 && cover.right <= innerWidth && cover.bottom <= innerHeight && (cover.right <= lyrics.left || cover.bottom <= lyrics.top) && element.scrollWidth <= innerWidth;
    })).toBe(true);
    await page.screenshot({ path: `docs/qa-visualizer-foreground-${width}.png` });
    expect(await page.evaluate(() => localStorage.getItem('musync_visualizer_cover_mode'))).toBe('foreground');
    await visualizer.getByRole('button', { name: 'Cerrar visualizador' }).click();
    await page.reload();
    await page.getByRole('button', { name: 'Visualizador y letras', exact: true }).click();
    await expect(artwork).toBeVisible();
    await visualizer.getByRole('button', { name: 'Opciones de portada' }).click();
    await visualizer.getByRole('button', { name: 'Ocultar portada', exact: true }).click();
    await expect(artwork).toHaveCount(0);
    await expect(visualizer.getByText('La letra permanece visible', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('musync_visualizer_cover_mode'))).toBe('none');
    await visualizer.getByRole('button', { name: 'Cerrar visualizador' }).click();
  });
}

test('normalizador conserva intensidad y controles independientes en móvil', async ({page}) => {
  await page.setViewportSize({width: 320, height: 568});
  await setup(page, 1, 1);
  await page.getByTitle('Ecualizador, Normalizador y Boost').click();
  const dialog = page.getByRole('dialog', {name: 'Ecualizador', exact: true});
  await expect(dialog.getByRole('slider', {name: 'Intensidad', exact: true})).toBeDisabled();
  await dialog.getByRole('switch').filter({hasText: 'Normalizar Audio'}).click();
  for (const [name, value] of [['Intensidad', '40'], ['Realce de sonidos suaves', '6'], ['Reducción de sonidos fuertes', '18']]) {
    await dialog.getByRole('slider', {name, exact: true}).fill(value);
  }
  await page.reload();
  await page.getByTitle('Ecualizador, Normalizador y Boost').click();
  for (const [name, value] of [['Intensidad', '40'], ['Realce de sonidos suaves', '6'], ['Reducción de sonidos fuertes', '18']]) {
    await expect(dialog.getByRole('slider', {name, exact: true})).toHaveValue(value);
  }
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.screenshot({path: '/tmp/musync-normalizer-0.3.3.png'});
});
