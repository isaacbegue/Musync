import { test, expect, type Page } from '@playwright/test';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aH0cAAAAASUVORK5CYII=', 'base64');
async function setup(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('uiSounds', 'false');
    const library = [{ id: 1, path: '/fixtures/mistagged.mp3', title: 'Incorrect title', artist: 'Unknown artist', album: '', year: null, genre: null, duration: 373, lyrics: null, cover_path: null, synced: false }];
    const commands: any[] = [];
    (window as any).__guidedQA = { commands, library, rejectCover: false };
    (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    let callback = 0;
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return ++callback; },
      async invoke(command: string, args: any = {}) {
        commands.push({ command, args });
        if (command === 'get_library') return library;
        if (command === 'get_playlists' || command === 'get_connected_devices') return [];
        if (command === 'scan_music') return { scanned: 1, imported: 1, metadata_errors: 0, warnings: [] };
        if (command === 'search_track_metadata') return [{ id: 42, title: 'Closer', artist: 'Nine Inch Nails', album: 'Compilation edition', year: 2017, genre: 'Rock', artwork_url: null, source_url: null, country: args.country, duration: 373 }];
        if (command === 'preview_track_lyrics') return { status: 'not_found', lyrics: null };
        if (command === 'prepare_cover_art') { if ((window as any).__guidedQA.rejectCover) throw new Error('La imagen está dañada o incompleta'); return '/cache/covers/fixture.png'; }
        if (command === 'save_track_metadata') { Object.assign(library[0], args.metadata); if (args.coverPath) library[0].cover_path = args.coverPath; return library[0]; }
        return null;
      },
    };
  });
  await page.goto('/');
  if ((page.viewportSize()?.width ?? 1280) < 768) await page.locator('.mobile-song-item').first().locator('button').click();
  else await page.getByRole('button', { name: 'Opciones de Incorrect title', exact: true }).click();
  await page.getByRole('button', { name: 'Editar información / buscar datos', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Información de la canción' })).toBeVisible();
}
const commands = (page: Page, command: string) => page.evaluate(command => (window as any).__guidedQA.commands.filter((entry: any) => entry.command === command).map((entry: any) => entry.args), command);
async function correctFields(page: Page) {
  await page.getByLabel('Título', { exact: true }).fill('Closer');
  await page.getByLabel('Artista', { exact: true }).fill('Nine Inch Nails');
  await page.getByLabel('Álbum', { exact: true }).fill('The Downward Spiral');
}

test('los campos corregidos alimentan la búsqueda y el ranking con la duración real', async ({ page }) => {
  await setup(page);
  await correctFields(page);
  await expect(page.getByLabel('Buscar metadatos')).toHaveValue('Nine Inch Nails Closer');
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  expect((await commands(page, 'search_track_metadata')).at(-1)).toEqual({ query: 'Nine Inch Nails Closer', title: 'Closer', artist: 'Nine Inch Nails', album: 'The Downward Spiral', duration: 373, country: 'MX' });
  expect((await commands(page, 'preview_track_lyrics')).at(-1)).toMatchObject({ title: 'Closer', artist: 'Nine Inch Nails', album: 'The Downward Spiral', duration: 373 });
  expect(await commands(page, 'save_track_metadata')).toEqual([]);
});

test('búsqueda personalizada es explícita y puede recuperar los campos actuales', async ({ page }) => {
  await setup(page); await correctFields(page);
  await page.getByLabel('Buscar metadatos').fill('NIN alternative edition');
  await expect(page.getByRole('button', { name: 'Usar los campos actuales' })).toBeVisible();
  await page.getByLabel('Catálogo de metadatos').selectOption('GB');
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  expect((await commands(page, 'search_track_metadata')).at(-1)).toMatchObject({ query: 'NIN alternative edition', title: null, artist: null, album: null, country: 'GB' });
  await page.getByRole('button', { name: 'Usar los campos actuales' }).click();
  await expect(page.getByLabel('Buscar metadatos')).toHaveValue('Nine Inch Nails Closer');
  await page.getByLabel('Buscar metadatos').fill('obsolete query');
  await page.getByLabel('Título', { exact: true }).fill('Hurt');
  await expect(page.getByLabel('Buscar metadatos')).toHaveValue('Nine Inch Nails Hurt');
});

test('portada manual se prepara sin guardar y prevalece sobre portada del candidato en móvil', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page); await correctFields(page);
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await page.getByRole('button', { name: 'Revisar datos, portada y letra' }).click();
  await page.getByLabel('Archivo de portada').setInputFiles({ name: 'album-correcto.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByText('Portada preparada. Se aplicará únicamente al guardar los cambios.')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Portada de la canción' })).toHaveAttribute('src', /^data:image\/png;base64,/);
  expect(await commands(page, 'save_track_metadata')).toEqual([]);
  expect(await commands(page, 'prepare_cover_art')).toEqual([{ dataBase64: png.toString('base64') }]);
  await page.getByLabel('Álbum', { exact: true }).fill('The Downward Spiral');
  expect(await page.locator('.metadata-dialog').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  expect((await commands(page, 'save_track_metadata')).at(-1)).toMatchObject({ candidateId: 42, candidateCountry: 'MX', coverPath: '/cache/covers/fixture.png', writeToFile: false, metadata: { album: 'The Downward Spiral' } });
});

test('portada inválida no reemplaza selección previa y cerrar descarta cambios de la canción', async ({ page }) => {
  await setup(page);
  await page.getByLabel('Archivo de portada').setInputFiles({ name: 'correcta.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByText('Portada preparada. Se aplicará únicamente al guardar los cambios.')).toBeVisible();
  await page.evaluate(() => (window as any).__guidedQA.rejectCover = true);
  await page.getByLabel('Archivo de portada').setInputFiles({ name: 'corrupta.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
  await expect(page.getByText('Error: La imagen está dañada o incompleta', { exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Portada de la canción' })).toHaveAttribute('src', `data:image/png;base64,${png.toString('base64')}`);
  await page.getByRole('button', { name: 'Cerrar editor' }).click();
  expect(await commands(page, 'save_track_metadata')).toEqual([]);
  expect(await page.evaluate(() => (window as any).__guidedQA.library[0].cover_path)).toBeNull();
});
