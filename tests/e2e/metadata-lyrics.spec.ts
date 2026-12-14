import { test, expect, type Page } from '@playwright/test';

async function setup(page: Page, { existing = '', failure = false, delay = 0 } = {}) {
  await page.addInitScript(({ existing, failure, delay }) => {
    localStorage.setItem('uiSounds', 'false');
    const library = [{ id: 1, path: '/fixtures/song.mp3', title: 'Original Song', artist: 'Original Artist', album: 'Original Album', duration: 180, year: 2020, genre: 'Pop', lyrics: existing || null, cover_path: null, synced: false }];
    const candidate = { id: 42, title: 'Selected Song', artist: 'Selected Artist', album: 'Selected Album', year: 2024, genre: 'Rock', artwork_url: null, source_url: null };
    const commands: any[] = [];
    (window as any).__metadataQA = { commands, library };
    (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    let callback = 0;
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return ++callback; },
      async invoke(command: string, args: any = {}) {
        commands.push({ command, args });
        if (command === 'get_library') return library;
        if (command === 'get_playlists' || command === 'get_connected_devices') return [];
        if (command === 'scan_music') return { scanned: 1, imported: 1, metadata_errors: 0, warnings: [] };
        if (command === 'search_track_metadata') return [candidate];
        if (command === 'preview_track_lyrics') {
          if (delay) await new Promise(resolve => setTimeout(resolve, delay));
          return failure ? { status: 'unavailable', lyrics: null } : { status: 'found', lyrics: `[00:01.00] Fixture lyric for ${args.title}` };
        }
        if (command === 'save_track_metadata') { Object.assign(library[0], args.metadata); return library[0]; }
        return null;
      },
    };
  }, { existing, failure, delay });
  await page.goto('/');
  if ((page.viewportSize()?.width ?? 1280) < 768) await page.locator('.mobile-song-item').first().locator('button').click();
  else await page.getByRole('button', { name: 'Opciones de Original Song', exact: true }).click();
  await page.getByRole('button', { name: 'Editar información / buscar datos', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Información de la canción' })).toBeVisible();
}
const searches = (page: Page) => page.evaluate(() => (window as any).__metadataQA.commands.filter((entry: any) => entry.command === 'preview_track_lyrics').map((entry: any) => entry.args));
const saves = (page: Page) => page.evaluate(() => (window as any).__metadataQA.commands.filter((entry: any) => entry.command === 'save_track_metadata' || entry.command === 'apply_metadata_candidate'));

test('buscar datos incluye letra como borrador y descartar no modifica biblioteca', async ({ page }) => {
  await setup(page);
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await expect(page.getByLabel('Letra (texto o LRC)')).toHaveValue('[00:01.00] Fixture lyric for Original Song');
  expect(await searches(page)).toEqual([{ artist: 'Original Artist', title: 'Original Song', album: 'Original Album', duration: 180 }]);
  expect(await saves(page)).toEqual([]);
  await page.getByRole('button', { name: 'Cerrar editor' }).click();
  expect(await page.evaluate(() => (window as any).__metadataQA.library[0].lyrics)).toBeNull();
});

test('selección de candidato vuelve a buscar su letra y solo guarda al confirmar', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page);
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await page.getByRole('button', { name: 'Revisar datos, portada y letra' }).click();
  await expect(page.getByLabel('Título', { exact: true })).toHaveValue('Selected Song');
  await expect(page.getByLabel('Letra (texto o LRC)')).toHaveValue('[00:01.00] Fixture lyric for Selected Song');
  expect((await searches(page)).at(-1)).toEqual({ artist: 'Selected Artist', title: 'Selected Song', album: 'Selected Album', duration: 180 });
  expect(await saves(page)).toEqual([]);
  expect(await page.locator('.metadata-dialog').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByRole('dialog', { name: 'Información de la canción' })).toHaveCount(0);
  expect((await saves(page))[0].args).toMatchObject({ candidateId: 42, writeToFile: false, metadata: { title: 'Selected Song', lyrics: '[00:01.00] Fixture lyric for Selected Song' } });
});

test('letra existente se conserva al buscar y seleccionar candidato', async ({ page }) => {
  await setup(page, { existing: 'Mi letra guardada' });
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await page.getByRole('button', { name: 'Revisar datos, portada y letra' }).click();
  await expect(page.getByLabel('Letra (texto o LRC)')).toHaveValue('Mi letra guardada');
  expect(await searches(page)).toEqual([]);
});

test('fallo de letras conserva los candidatos y permite guardar sus datos', async ({ page }) => {
  await setup(page, { failure: true });
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await expect(page.getByText('No se pudo consultar LRCLib. Puedes revisar y guardar los demás datos.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Revisar datos, portada y letra' }).click();
  await expect(page.getByRole('button', { name: 'Guardar cambios' })).toBeEnabled();
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  expect((await saves(page))[0].args.metadata).toMatchObject({ title: 'Selected Song', lyrics: null });
});

test('respuesta tardía no pisa letra escrita ni adjunta letra a identidad corregida', async ({ page }) => {
  await setup(page, { delay: 700 });
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await page.getByLabel('Letra (texto o LRC)').fill('Escrita mientras busca');
  await expect(page.getByRole('button', { name: 'Buscar', exact: true })).toBeEnabled();
  await expect(page.getByLabel('Letra (texto o LRC)')).toHaveValue('Escrita mientras busca');
  await page.getByLabel('Letra (texto o LRC)').fill('');
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await page.getByLabel('Título', { exact: true }).fill('Título corregido');
  await expect(page.getByRole('button', { name: 'Buscar', exact: true })).toBeEnabled();
  await expect(page.getByLabel('Letra (texto o LRC)')).toHaveValue('');
  await expect(page.getByText('Cambiaste la identificación de la canción. Busca otra vez para consultar su letra.')).toBeVisible();
});
