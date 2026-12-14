import { expect, test, type Page } from '@playwright/test';

// Simulates Media3 IPC only. No Android service, browser cookies or user files are read.
async function setupNativeQueue(page: Page, staleMetadata = false) {
  await page.addInitScript((staleMetadata) => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Musync QA Android' });
    localStorage.setItem('uiSounds', 'false');
    localStorage.setItem('animations', 'false');
    let callbackId = 0;
    const callbacks = new Map();
    const library = Array.from({ length: 4 }, (_, index) => ({ id: index + 1, path: `/music/${index + 1}.wav`, title: `Nativa ${index + 1}`, artist: 'QA', album: 'Test', year: null, genre: null, duration: 60, lyrics: null, cover_path: null, synced: false }));
    if (staleMetadata) Object.assign(library[0], { artist: 'Artista corregido', cover_path: '/data/data/com.musync.desktop/covers/fixed.png' });
    const entry = (id: number) => ({ ...library[id - 1], ...(staleMetadata && id === 1 ? { title: 'Título antiguo', artist: 'Artista antiguo', cover_path: '/data/user/0/com.musync.desktop/covers/fixed.png' } : {}), queueEntryId: `track:${id}` });
    const state: any = { entries: [entry(1), entry(2), entry(3)], queueEntryId: 'track:1', path: '/music/1.wav', repeat: 'off', playing: true, position: 12, duration: 60, ended: false, queueRevision: 1 };
    const qa: any = { commands: [], state, holdNext: false, channel: null };
    const snapshot = (full = false) => {
      const result = structuredClone(state);
      if (!full) { delete result.entries; delete result.repeat; }
      return result;
    };
    qa.replace = (ids: number[], current: number | null, emit = true) => {
      state.entries = ids.map(entry); state.queueEntryId = current === null ? null : `track:${current}`;
      state.path = current === null ? null : `/music/${current}.wav`;
      state.playing = current !== null; state.position = 7; state.queueRevision++;
      if (emit) qa.channel?.onmessage(snapshot());
    };
    qa.advance = (id: number) => {
      state.queueEntryId = `track:${id}`; state.path = `/music/${id}.wav`; state.position = 0;
      qa.channel?.onmessage(snapshot());
    };
    (window as any).__nativeQa = qa;
    (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback(callback: unknown) { callbacks.set(++callbackId, callback); return callbackId; },
      unregisterCallback() {}, convertFileSrc(path: string) { return path; },
      async invoke(command: string, args: any = {}) {
        qa.commands.push({ command, args });
        if (command === 'plugin:event|listen') return args.handler;
        if (command === 'get_library') return library;
        if (command === 'get_playlists' || command === 'get_connected_devices') return [];
        if (command === 'scan_music') return { scanned: 4, imported: 4, metadata_errors: 0, warnings: [] };
        if (command === 'native_audio_subscribe') { qa.channel = args.onEvent; return; }
        if (command === 'native_audio_command') {
          const payload = args.payload;
          if (payload.action === 'snapshot') {
            if (qa.snapshotError) { qa.snapshotError = false; throw new Error('Snapshot temporalmente no disponible'); }
            const captured = snapshot(true);
            if (qa.holdNext) {
              qa.holdNext = false;
              return new Promise(resolve => { qa.release = () => { qa.release = null; resolve(captured); }; });
            }
            return captured;
          }
          if (payload.action === 'queue') {
            const before = JSON.stringify(state.entries.map((item: any) => [item.queueEntryId, item.path]));
            state.entries = structuredClone(payload.entries); state.repeat = payload.repeat;
            if (before !== JSON.stringify(state.entries.map((item: any) => [item.queueEntryId, item.path]))) state.queueRevision++;
            if (!state.entries.some((item: any) => item.queueEntryId === state.queueEntryId)) state.queueEntryId = payload.currentEntryId;
            state.path = state.entries.find((item: any) => item.queueEntryId === state.queueEntryId)?.path || null;
            qa.channel?.onmessage(snapshot());
          }
          if (payload.action === 'play') { state.path = payload.path; state.queueEntryId = payload.currentEntryId; state.playing = true; state.position = 0; }
          if (payload.action === 'pause') state.playing = false;
          if (payload.action === 'resume') state.playing = true;
          if (payload.action === 'seek') state.position = payload.seconds;
          return snapshot();
        }
        return null;
      },
    };
  }, staleMetadata);
  await page.goto('/');
  await expect(page.locator('.player-info h3')).toHaveText('Nativa 1');
  await page.getByTitle('Ver / ocultar fila actual').click();
  await expect(page.locator('.queue-item-title')).toHaveText(['Nativa 1', 'Nativa 2', 'Nativa 3']);
}

async function queueWrites(page: Page) {
  return page.evaluate(() => (window as any).__nativeQa.commands.filter((call: any) => call.command === 'native_audio_command' && call.args.payload.action === 'queue').map((call: any) => call.args.payload));
}

test('Android: cola externa cambia futuro o identidad y se recupera al volver sin reenviar cola anterior', async ({ page }) => {
  await setupNativeQueue(page);
  await page.evaluate(() => (window as any).__nativeQa.replace([1, 4], 1));
  await expect(page.locator('.queue-item-title')).toHaveText(['Nativa 1', 'Nativa 4']);
  await expect(page.locator('.player-info h3')).toHaveText('Nativa 1');
  await page.evaluate(() => (window as any).__nativeQa.replace([4, 2], 4));
  await expect(page.locator('.queue-item-title')).toHaveText(['Nativa 4', 'Nativa 2']);
  await expect(page.locator('.player-info h3')).toHaveText('Nativa 4');
  await page.evaluate(() => { (window as any).__nativeQa.replace([2, 3], 2, false); window.dispatchEvent(new Event('focus')); });
  await expect(page.locator('.queue-item-title')).toHaveText(['Nativa 2', 'Nativa 3']);
  await expect(page.locator('.player-info h3')).toHaveText('Nativa 2');
  await page.evaluate(() => { (window as any).__nativeQa.replace([], null, false); document.dispatchEvent(new Event('visibilitychange')); });
  await expect(page.locator('.queue-item')).toHaveCount(0);
  await expect(page.locator('.player-info h3')).toHaveText('No hay pista');
  await page.waitForTimeout(200);
  expect(await queueWrites(page)).toEqual([]);
  expect(await page.evaluate(() => (window as any).__nativeQa.commands.filter((call: any) => call.command === 'native_audio_command' && ['play', 'resume'].includes(call.args.payload.action)))).toEqual([]);
});

test('Android: una nueva revisión durante snapshot pendiente se relee sin aplicar la cola vieja', async ({ page }) => {
  await setupNativeQueue(page);
  await page.evaluate(() => { const qa = (window as any).__nativeQa; qa.holdNext = true; qa.replace([1, 4], 1); });
  await expect.poll(() => page.evaluate(() => typeof (window as any).__nativeQa.release)).toBe('function');
  await page.evaluate(() => { const qa = (window as any).__nativeQa; qa.replace([3, 2], 3); qa.release(); });
  await expect(page.locator('.queue-item-title')).toHaveText(['Nativa 3', 'Nativa 2']);
  await expect(page.locator('.player-info h3')).toHaveText('Nativa 3');
  await page.waitForTimeout(200);
  expect(await queueWrites(page)).toEqual([]);
});

test('Android: una edición explícita durante snapshot pendiente conserva la intención del usuario', async ({ page }) => {
  await setupNativeQueue(page);
  await page.evaluate(() => { const qa = (window as any).__nativeQa; qa.holdNext = true; qa.replace([1, 4], 1); });
  await expect.poll(() => page.evaluate(() => typeof (window as any).__nativeQa.release)).toBe('function');
  await page.locator('.queue-item').nth(1).getByTitle('Mover hacia abajo').click();
  await expect(page.locator('.queue-item-title')).toHaveText(['Nativa 1', 'Nativa 3', 'Nativa 2']);
  await page.evaluate(() => (window as any).__nativeQa.release());
  await expect.poll(() => page.evaluate(() => (window as any).__nativeQa.state.entries.map((item: any) => item.queueEntryId))).toEqual(['track:1', 'track:3', 'track:2']);
  await page.waitForTimeout(200);
  await expect(page.locator('.queue-item-title')).toHaveText(['Nativa 1', 'Nativa 3', 'Nativa 2']);
  const writes = await queueWrites(page);
  expect(writes).toHaveLength(1);
  expect(writes[0].entries.map((item: any) => item.queueEntryId)).toEqual(['track:1', 'track:3', 'track:2']);
});

test('Android: fallar al leer una cola externa nunca la reemplaza por la cola antigua', async ({ page }) => {
  await setupNativeQueue(page);
  await page.evaluate(() => { const qa = (window as any).__nativeQa; qa.snapshotError = true; qa.replace([4, 2], 4); });
  await expect(page.locator('.app-notice')).toContainText('Snapshot temporalmente no disponible');
  await page.waitForTimeout(200);
  expect(await queueWrites(page)).toEqual([]);
  expect(await page.evaluate(() => (window as any).__nativeQa.state.entries.map((item: any) => item.queueEntryId))).toEqual(['track:4', 'track:2']);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('.queue-item-title')).toHaveText(['Nativa 4', 'Nativa 2']);
  await expect(page.locator('.player-info h3')).toHaveText('Nativa 4');
  expect(await queueWrites(page)).toEqual([]);
});

test('Android: avanzar por auriculares durante snapshot pendiente recupera la selección sin cambiar revisión', async ({ page }) => {
  await setupNativeQueue(page);
  await page.evaluate(() => { (window as any).__nativeQa.holdNext = true; window.dispatchEvent(new Event('focus')); });
  await expect.poll(() => page.evaluate(() => typeof (window as any).__nativeQa.release)).toBe('function');
  await page.evaluate(() => { const qa = (window as any).__nativeQa; qa.advance(2); qa.release(); });
  await expect(page.locator('.player-info h3')).toHaveText('Nativa 2');
  await expect(page.locator('.queue-item.playing')).toHaveAttribute('data-rfd-draggable-id', 'track:2');
  expect(await queueWrites(page)).toEqual([]);
});


test('Android: restaurar cola conserva metadatos y ruta de portada actualizados en biblioteca', async ({ page }) => {
  await page.route('http://127.0.0.1:4040/api/cover**', route => route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==', 'base64') }));
  await setupNativeQueue(page, true);
  await expect(page.locator('.player-info p')).toContainText('Artista corregido');
  await expect(page.locator('.player-info img')).toHaveAttribute('src', 'http://127.0.0.1:4040/api/cover?path=%2Fdata%2Fdata%2Fcom.musync.desktop%2Fcovers%2Ffixed.png');
  await expect.poll(() => page.evaluate(() => (window as any).__nativeQa.state.entries[0].title)).toBe('Nativa 1');
  const writes = await queueWrites(page);
  expect(writes.length).toBeGreaterThan(0);
  for (const write of writes) expect(write.entries.map((entry: any) => entry.queueEntryId)).toEqual(['track:1', 'track:2', 'track:3']);
  expect(await page.evaluate(() => (window as any).__nativeQa.commands.filter((call: any) => call.command === 'native_audio_command' && ['play', 'resume', 'seek'].includes(call.args.payload.action)))).toEqual([]);
});
