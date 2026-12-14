import { expect, test, type Page } from '@playwright/test';

// Real React controls with deterministic IPC. The Rust integration test runs
// actual yt-dlp and FFmpeg against generated audio on a local HTTP fixture.
async function setupDownloads(page: Page, mobile = false, staleSnapshot = false, compactDesktop = false) {
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  if (compactDesktop) await page.setViewportSize({ width: 320, height: 740 });
  await page.addInitScript(({ mobile, staleSnapshot }) => {
    localStorage.setItem('uiSounds', 'false');
    localStorage.setItem('musicDir', '/tmp/biblioteca-musical');
    (window as any).isTauri = true;
    localStorage.setItem('musync-download-directory', '/tmp/musync-qa');
    let callbackId = 0;
    const callbacks = new Map<number, (event: unknown) => void>();
    const listeners = new Map<string, number>();
    const jobs: any[] = [];
    const playlistRuns: any[] = [];
    const qa: any = { commands: [], emit: (name: string, payload: unknown) => callbacks.get(listeners.get(name)!)?.({ payload }) };
    qa.updatePlaylist = (id: string, values: any) => {
      const run = playlistRuns.find(item => item.id === id);
      Object.assign(run, values);
      qa.emit('playlist-download-progress', { ...run });
    };
    qa.finish = (id: string) => {
      const job = jobs.find(item => item.id === id);
      Object.assign(job, { status: 'completed', progress: 100, message: 'Guardado.', file_path: `/tmp/qa/${id}.wav` });
      qa.emit('download-progress', { ...job });
      const next = jobs.find(item => item.status === 'queued');
      if (next) { next.status = 'downloading'; next.progress = 15; qa.emit('download-progress', { ...next }); }
    };
    (window as any).__downloadsQa = qa;
    (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback(callback: (event: unknown) => void) { callbacks.set(++callbackId, callback); return callbackId; },
      convertFileSrc(path: string) { return path; },
      async invoke(command: string, args: any = {}) {
        qa.commands.push({ command, args });
        if (command === 'plugin:event|listen') { listeners.set(args.event, args.handler); return args.handler; }
        if (command === 'get_library' || command === 'get_playlists' || command === 'get_connected_devices') return [];
        if (command === 'get_download_capabilities') return qa.capabilities || { desktop: !mobile, yt_dlp_version: mobile ? null : 'fixture', ffmpeg_available: !mobile, message: mobile ? 'La descarga con yt-dlp todavía no está integrada en Android/iOS.' : 'Motor de prueba disponible.' };
        if (command === 'import_cookie_uri') return '/data/user/0/com.musync.desktop/cache/musync-imported-cookies.txt';
        if (command === 'list_download_jobs') {
          if (staleSnapshot && !qa.resolveSnapshot) return new Promise(resolve => { qa.resolveSnapshot = resolve; });
          return [...jobs];
        }
        if (command === 'list_playlist_downloads') {
          if (staleSnapshot && !qa.resolvePlaylistSnapshot) return new Promise(resolve => { qa.resolvePlaylistSnapshot = resolve; });
          return playlistRuns.map(run => ({ ...run }));
        }
        if (command === 'search_media') {
          if (qa.searchError) throw new Error(qa.searchError);
          return [{ id: 'tone', title: 'Tono sintético', artist: 'Musync QA', url: 'https://example.org/tone.wav', duration: 63, thumbnail: null }];
        }
        if (command === 'list_media_playlist') {
          const start = args.cursor || 1;
          const total = qa.playlistTotal || 152;
          const items = Array.from({ length: Math.min(150, total + 1 - start) }, (_, index) => {
            const id = index + start;
            return { id: String(id), title: `Lista ${String(id).padStart(3, '0')}`, artist: 'Cuenta QA', url: `https://example.org/list/${id}.wav`, duration: 120, thumbnail: null };
          });
          return { title: 'Mi lista de cuenta', url: args.url, items, next_cursor: start + items.length <= total ? start + items.length : null, total, start, page_size: 150, skipped: 0 };
        }
        if (command === 'get_media_browser_playlist') {
          if (qa.browserPlaylistError) throw new Error(qa.browserPlaylistError);
          return qa.browserPlaylist || { current_url: 'https://music.youtube.com/watch?v=QA_SONG&list=QA_PRIVATE&index=23', playlist_url: 'https://music.youtube.com/playlist?list=QA_PRIVATE', kind: 'playlist' };
        }
        if (command === 'start_playlist_download') {
          const run = { id: 'playlist-001', title: 'Mi lista de cuenta', url: args.url, status: 'discovering', discovered: 0, total: null, completed: 0, failed: 0, cancelled: 0, skipped: 0, message: 'Preparando la lista…' };
          playlistRuns.push(run);
          if (qa.progressBeforeStart) {
            const original = { ...run };
            qa.updatePlaylist(run.id, { status: 'downloading', discovered: 451, total: 451, completed: 301, message: 'Descarga avanzada.' });
            return original;
          }
          return { ...run };
        }
        if (command === 'cancel_playlist_download') {
          qa.updatePlaylist(args.runId, { status: 'cancelled', cancelled: 148, message: 'Lista cancelada. Los archivos terminados se conservan.' });
          return null;
        }
        if (command === 'start_download_batch') {
          const created = args.urls.map((url: string, index: number) => ({ id: String(index + 1).padStart(4, '0'), title: `Descarga ${index + 1}`, url, destination: args.destination, format: args.format, status: index < 3 ? 'preparing' : 'queued', progress: null, message: index < 3 ? 'Preparando…' : 'Esperando turno…', file_path: null }));
          jobs.push(...created);
          return created;
        }
        if (command === 'start_download') {
          const job = { id: '001', title: 'Tono sintético', url: args.url, destination: args.destination, format: args.format, status: 'preparing', progress: null, message: 'Preparando descarga…', file_path: null };
          jobs.push(job);
          return job;
        }
        if (command === 'cancel_download') {
          const job = jobs.find(job => job.id === args.jobId);
          job.status = 'cancelled'; job.message = 'Descarga cancelada.';
          qa.emit('download-progress', job);
          return null;
        }
        if (command === 'open_media_browser') return 'Explorador abierto.';
        if (command === 'plugin:dialog|open') return qa.dialogOpenPath || '/tmp/qa-cookies-netscape.txt';
        if (command === 'scan_music') return { scanned: 1, imported: 1, metadata_errors: 0, warnings: [] };
        return null;
      },
    };
  }, { mobile, staleSnapshot });
  await page.goto('/');
  await page.locator(mobile || compactDesktop ? '.mobile-bottom-nav' : '.sidebar').getByText('Explorar', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Explora y guarda música' })).toBeVisible();
}

test('buscar, inspeccionar selección, formato, destino y cancelar descarga', async ({ page }) => {
  await setupDownloads(page);
  await page.getByLabel('Buscar música o pegar enlace').fill('tono de prueba');
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await expect(page.getByText('1:03', { exact: true })).toBeVisible();
  await page.getByRole('radio', { name: 'Seleccionar Tono sintético de Musync QA' }).check();
  await page.getByLabel('Formato de descarga', { exact: true }).selectOption('mp3');
  await page.getByLabel('Carpeta de destino').fill('/tmp/elegida');
  await page.getByRole('button', { name: 'Descargar selección' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__downloadsQa.commands.find((entry: any) => entry.command === 'start_download')?.args)).toEqual({ url: 'https://example.org/tone.wav', format: 'mp3', destination: '/tmp/elegida', auth: { source: 'none' } });
  await expect(page.locator('.downloads-job')).toHaveCount(1);
  await page.getByRole('button', { name: 'Cancelar descarga Tono sintético' }).click();
  await expect(page.locator('.downloads-job')).toContainText('Cancelada');
  await expect(page.getByRole('button', { name: 'Cancelar descarga Tono sintético' })).toHaveCount(0);
});

test('una respuesta antigua de refresco no borra progreso ni resultados posteriores', async ({ page }) => {
  await setupDownloads(page, false, true);
  await expect.poll(() => page.evaluate(() => typeof (window as any).__downloadsQa.resolveSnapshot)).toBe('function');
  await page.evaluate(() => {
    const qa = (window as any).__downloadsQa;
    qa.emit('download-progress', { id: '002', title: 'Descarga en curso', url: 'https://example.org/tone.wav', destination: '/tmp/musync-qa', format: 'original', status: 'downloading', progress: 48, message: 'Descargando…', file_path: null });
    qa.resolveSnapshot([]);
  });
  await expect(page.locator('.downloads-job')).toHaveCount(1);
  await expect(page.locator('.downloads-job')).toContainText('48%');
  await page.evaluate(() => (window as any).__downloadsQa.emit('download-progress', { id: '002', title: 'Descarga en curso', url: 'https://example.org/tone.wav', destination: '/tmp/musync-qa', format: 'original', status: 'completed', progress: 100, message: 'Guardado.', file_path: '/tmp/musync-qa/tone.wav' }));
  await expect(page.getByRole('button', { name: 'Mostrar archivo' })).toBeVisible();
  await page.getByRole('button', { name: 'Añadir carpeta a la biblioteca' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__downloadsQa.commands.some((entry: any) => entry.command === 'scan_music' && entry.args.path === '/tmp/musync-qa'))).toBe(true);
});

test('móvil deja claras capacidades reales y mantiene acciones accesibles sin desbordar', async ({ page }) => {
  await setupDownloads(page, true);
  await expect(page.getByText('La descarga con yt-dlp todavía no está integrada en Android/iOS.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Buscar', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'YouTube Music', exact: true }).click();
  await expect(page.getByText('Explorador abierto.', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  const target = await page.getByRole('button', { name: 'YouTube Music', exact: true }).boundingBox();
  expect(target?.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: 'docs/qa-downloads-mobile.png' });
});

test('enlaces inseguros se rechazan antes de abrir el navegador', async ({ page }) => {
  await setupDownloads(page);
  await page.getByLabel('Dirección del explorador').fill('https://user:secret@example.org/');
  await page.getByRole('button', { name: 'Abrir', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('sin credenciales');
  expect(await page.evaluate(() => (window as any).__downloadsQa.commands.some((entry: any) => entry.command === 'open_media_browser'))).toBe(false);
});

test('sesión externa exige consentimiento y recuerda sólo el navegador sin leer cookies reales', async ({ page }) => {
  await setupDownloads(page);
  await expect(page.getByLabel('Fuente de sesión')).toHaveValue('none');
  await page.getByRole('button', { name: 'Abrir YouTube Music en navegador externo' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__downloadsQa.commands.some((entry: any) => entry.command === 'plugin:opener|open_url' && entry.args.url === 'https://music.youtube.com/'))).toBe(true);
  await page.getByLabel('Fuente de sesión').selectOption('browser');
  await page.getByLabel('Navegador de la sesión').selectOption('firefox');
  await page.getByLabel('Recordar sólo el nombre del navegador').check();
  await page.getByLabel('Buscar música o pegar enlace').fill('mi canción');
  await expect(page.getByRole('button', { name: 'Buscar', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => (window as any).__downloadsQa.commands.some((entry: any) => ['search_media', 'list_media_playlist', 'start_download'].includes(entry.command)))).toBe(false);
  await page.getByRole('checkbox', { name: /Autorizo a yt-dlp/ }).check();
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__downloadsQa.commands.find((entry: any) => entry.command === 'search_media')?.args.auth)).toEqual({ source: 'browser', browser: 'firefox' });
  await page.getByLabel('Fuente de sesión').selectOption('file');
  await expect(page.getByRole('checkbox', { name: /Autorizo a yt-dlp/ })).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: /Autorizo a yt-dlp/ })).toBeDisabled();
  await page.getByRole('button', { name: 'Elegir archivo de cookies', exact: true }).click();
  await expect(page.getByText('/tmp/qa-cookies-netscape.txt', { exact: true })).toBeVisible();
  await page.getByRole('checkbox', { name: /Autorizo a yt-dlp/ }).check();
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__downloadsQa.commands.filter((entry: any) => entry.command === 'search_media').at(-1)?.args.auth)).toEqual({ source: 'file', cookiesPath: '/tmp/qa-cookies-netscape.txt' });
  const stored = await page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith('musync-download'))));
  expect(stored).toEqual({ 'musync-download-directory': '/tmp/musync-qa', 'musync-download-browser': 'firefox' });
  await page.locator('.sidebar').getByText('Biblioteca', { exact: true }).click();
  await page.locator('.sidebar').getByText('Explorar', { exact: true }).click();
  await expect(page.getByLabel('Fuente de sesión')).toHaveValue('none');
  await page.getByLabel('Fuente de sesión').selectOption('browser');
  await expect(page.getByLabel('Navegador de la sesión')).toHaveValue('firefox');
  await expect(page.getByRole('checkbox', { name: /Autorizo a yt-dlp/ })).not.toBeChecked();
});

test('lista paginada conserva selección y envía un lote limitado con cancelación y progreso', async ({ page }) => {
  test.setTimeout(60000);
  await setupDownloads(page);
  await page.getByLabel('Fuente de sesión').selectOption('browser');
  await page.getByRole('checkbox', { name: /Autorizo a yt-dlp/ }).check();
  await page.getByLabel('Buscar música o pegar enlace').fill('https://music.youtube.com/playlist?list=QA_PRIVATE');
  await page.getByRole('button', { name: 'Cargar lista', exact: true }).click();
  await expect(page.locator('.downloads-result')).toHaveCount(150);
  await page.getByRole('checkbox', { name: 'Seleccionar todas las visibles', exact: true }).check();
  await page.getByRole('checkbox', { name: 'Seleccionar Lista 002 de Cuenta QA', exact: true }).uncheck();
  await page.getByRole('checkbox', { name: 'Seleccionar Lista 003 de Cuenta QA', exact: true }).uncheck();
  await page.getByRole('button', { name: 'Página siguiente', exact: true }).click();
  await expect(page.locator('.downloads-result')).toHaveCount(2);
  await expect(page.getByText('148 seleccionadas · máximo 300', { exact: true })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Seleccionar Lista 152 de Cuenta QA', exact: true }).check();
  await page.getByRole('button', { name: 'Descargar selección', exact: true }).click();
  await expect(page.locator('.downloads-jobs').getByText('3 en curso · 146 en espera', { exact: true })).toBeVisible();
  const commands = await page.evaluate(() => (window as any).__downloadsQa.commands);
  const batches = commands.filter((entry: any) => entry.command === 'start_download_batch');
  expect(batches).toHaveLength(1);
  expect(commands.filter((entry: any) => entry.command === 'start_download')).toHaveLength(0);
  expect(batches[0].args.urls).toHaveLength(149);
  expect(batches[0].args.urls).not.toContain('https://example.org/list/2.wav');
  expect(batches[0].args.urls).not.toContain('https://example.org/list/3.wav');
  expect(batches[0].args.urls.at(-1)).toBe('https://example.org/list/152.wav');
  expect(batches[0].args.auth).toEqual({ source: 'browser', browser: 'chrome' });
  expect(commands.filter((entry: any) => entry.command === 'list_media_playlist').map((entry: any) => [entry.args.cursor, entry.args.pageSize])).toEqual([[1, 150], [151, 150]]);
  await page.getByRole('button', { name: 'Cancelar descarga Descarga 4', exact: true }).click();
  await expect(page.locator('.downloads-jobs').getByText('3 en curso · 145 en espera', { exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).__downloadsQa.finish('0001'));
  await expect(page.getByLabel('Progreso de Descarga 5', { exact: true })).toHaveAttribute('value', '15');
  await expect(page.locator('.downloads-jobs').getByText('3 en curso · 144 en espera', { exact: true })).toBeVisible();
  await page.locator('.sidebar').getByText('Biblioteca', { exact: true }).click();
  await page.locator('.sidebar').getByText('Explorar', { exact: true }).click();
  await expect(page.locator('.downloads-jobs').getByText('3 en curso · 144 en espera', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Mostrar más descargas/ })).toBeVisible();
  await expect(page.getByLabel('Fuente de sesión')).toHaveValue('none');
});

test('cookies caducadas muestran recuperación y los controles autenticados caben a 320 px', async ({ page }) => {
  await setupDownloads(page, false, false, true);
  await page.getByLabel('Fuente de sesión').selectOption('browser');
  await page.getByLabel('Navegador de la sesión').selectOption('firefox');
  await page.getByRole('checkbox', { name: /Autorizo a yt-dlp/ }).check();
  await page.getByLabel('Buscar música o pegar enlace').fill('mi canción');
  await page.evaluate(() => { (window as any).__downloadsQa.searchError = 'Cookies de sesión caducadas'; });
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Inicia sesión de nuevo en el navegador elegido');
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  for (const label of ['Fuente de sesión', 'Navegador de la sesión']) {
    const box = await page.getByLabel(label, { exact: true }).boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
  }
  await page.evaluate(() => { (window as any).__downloadsQa.searchError = null; });
  await page.getByLabel('Buscar música o pegar enlace').fill('https://music.youtube.com/playlist?list=QA');
  await page.getByRole('button', { name: 'Cargar lista', exact: true }).click();
  await page.getByRole('button', { name: 'Página siguiente', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Seleccionar todas las visibles', exact: true }).check();
  await page.getByRole('button', { name: 'Descargar selección', exact: true }).click();
  await expect(page.locator('.downloads-job')).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await page.screenshot({ path: 'docs/qa-downloads-auth-320.png' });
});

test('captura la lista en reproducción y descarga más de 300 canciones sin recorrer páginas', async ({ page }) => {
  await setupDownloads(page, false, false, true);
  await page.evaluate(() => { const qa = (window as any).__downloadsQa; qa.playlistTotal = 451; qa.progressBeforeStart = true; });
  await page.getByLabel('Fuente de sesión').selectOption('browser');
  await expect(page.getByRole('button', { name: 'Cargar lista en reproducción', exact: true })).toBeDisabled();
  await page.getByRole('checkbox', { name: /Autorizo a yt-dlp/ }).check();
  await page.getByRole('button', { name: 'Cargar lista en reproducción', exact: true }).click();
  await expect(page.getByLabel('Buscar música o pegar enlace')).toHaveValue('https://music.youtube.com/playlist?list=QA_PRIVATE');
  await expect(page.getByLabel('Dirección del explorador')).toHaveValue('https://music.youtube.com/watch?v=QA_SONG&list=QA_PRIVATE&index=23');
  await expect(page.locator('.downloads-result')).toHaveCount(150);
  await expect(page.getByText('0 seleccionadas · máximo 300', { exact: true })).toBeVisible();
  await page.getByLabel('Formato de descarga', { exact: true }).selectOption('mp3');
  await page.getByLabel('Carpeta de destino', { exact: true }).fill('/tmp/mi-lista-completa');
  const fullButton = page.getByRole('button', { name: 'Descargar lista completa', exact: true });
  await fullButton.scrollIntoViewIfNeeded();
  const button = await fullButton.boundingBox();
  expect(button!.height).toBeGreaterThanOrEqual(44);
  expect(button!.x).toBeGreaterThanOrEqual(0);
  expect(button!.x + button!.width).toBeLessThanOrEqual(320);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await fullButton.click();
  await expect.poll(() => page.evaluate(() => (window as any).__downloadsQa.commands.filter((entry: any) => entry.command === 'start_playlist_download').map((entry: any) => entry.args))).toEqual([
    { url: 'https://music.youtube.com/playlist?list=QA_PRIVATE', destination: '/tmp/mi-lista-completa', format: 'mp3', auth: { source: 'browser', browser: 'chrome' } },
  ]);
  await expect(page.locator('.downloads-playlist-run')).toContainText('301 descargadas de 451');
  await expect(page.getByLabel('Progreso de la lista Mi lista de cuenta')).toHaveAttribute('max', '451');
  await expect(page.getByLabel('Progreso de la lista Mi lista de cuenta')).toHaveAttribute('value', '301');
  // Only the first preview page was fetched. Complete-list work belongs to the
  // backend producer and is not limited by the UI's 300-selection batch.
  expect(await page.evaluate(() => (window as any).__downloadsQa.commands.filter((entry: any) => entry.command === 'list_media_playlist').length)).toBe(1);
  expect(await page.evaluate(() => (window as any).__downloadsQa.commands.filter((entry: any) => ['start_download_batch', 'start_download'].includes(entry.command)).length)).toBe(0);
  await page.locator('.mobile-bottom-nav').getByText('Biblioteca', { exact: true }).click();
  await page.locator('.mobile-bottom-nav').getByText('Explorar', { exact: true }).click();
  await expect(page.locator('.downloads-playlist-run')).toContainText('301 descargadas de 451');
  await expect(page.getByLabel('Fuente de sesión')).toHaveValue('none');
  await page.getByRole('button', { name: 'Cancelar lista Mi lista de cuenta', exact: true }).click();
  await expect(page.locator('.downloads-playlist-run')).toContainText('Lista cancelada');
  await expect(page.locator('.downloads-playlist-run')).toContainText('148 canceladas');
  await expect(page.getByRole('button', { name: 'Cancelar lista Mi lista de cuenta', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__downloadsQa.commands.filter((entry: any) => entry.command === 'cancel_playlist_download').map((entry: any) => entry.args))).toEqual([{ runId: 'playlist-001' }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await page.locator('.downloads-playlist-runs').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'docs/qa-downloads-playlist-320.png' });
});

test('radios dinámicas y navegador sin lista indican cómo obtener una lista estable', async ({ page }) => {
  await setupDownloads(page);
  await page.evaluate(() => { (window as any).__downloadsQa.browserPlaylistError = 'Abre una lista en el mini navegador de Musync.'; });
  await page.getByRole('button', { name: 'Cargar lista en reproducción', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Abre una lista');
  await page.evaluate(() => {
    const qa = (window as any).__downloadsQa;
    qa.browserPlaylistError = null;
    qa.browserPlaylist = { current_url: 'https://music.youtube.com/watch?v=QA&list=RDQA', playlist_url: 'https://music.youtube.com/playlist?list=RDQA', kind: 'radio' };
  });
  await page.getByRole('button', { name: 'Cargar lista en reproducción', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('radio dinámica');
  await expect(page.getByRole('status')).toContainText('Guárdala como una lista de reproducción');
  await expect(page.getByRole('button', { name: 'Descargar lista completa', exact: true })).toHaveCount(0);
  // Pasting the same radio URL manually cannot bypass the complete-list guard.
  await page.getByRole('button', { name: 'Cargar lista', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Descargar lista completa', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => (window as any).__downloadsQa.commands.filter((entry: any) => entry.command === 'start_playlist_download').length)).toBe(0);
});

test('un refresco antiguo no elimina el progreso de una lista completa', async ({ page }) => {
  await setupDownloads(page, false, true);
  await expect.poll(() => page.evaluate(() => typeof (window as any).__downloadsQa.resolvePlaylistSnapshot)).toBe('function');
  await page.evaluate(() => {
    const qa = (window as any).__downloadsQa;
    qa.emit('playlist-download-progress', { id: 'playlist-race', title: 'Lista grande', url: 'https://example.org/playlist/qa', status: 'downloading', discovered: 900, total: 900, completed: 450, failed: 1, cancelled: 0, skipped: 2, message: 'Procesando lista…' });
    qa.resolvePlaylistSnapshot([]);
  });
  await expect(page.locator('.downloads-playlist-run')).toContainText('450 descargadas de 900');
  await expect(page.locator('.downloads-playlist-run')).toContainText('1 con error');
  await expect(page.locator('.downloads-playlist-run')).toContainText('2 no disponibles');
});

test('resumen muestra progreso y libera capacidad para la selección al terminar', async ({ page }) => {
  await setupDownloads(page, false, false, true);
  await page.getByLabel('Buscar música o pegar enlace').fill('tono');
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await page.getByRole('radio', { name: 'Seleccionar Tono sintético de Musync QA' }).check();
  await page.evaluate(() => {
    const qa = (window as any).__downloadsQa;
    for (let index = 0; index < 300; index++) {
      qa.emit('download-progress', { id: String(index), title: `Canción ${index}`, url: 'https://example.org/tone.wav', destination: '/tmp', format: 'original', status: index === 0 ? 'downloading' : 'queued', progress: index === 0 ? 48 : null, message: 'En curso', file_path: null });
    }
  });
  const summary = page.getByRole('region', { name: 'Resumen de la cola' });
  await expect(summary).toContainText('1 en curso · 299 en espera');
  await expect(summary).toContainText('0 de 300 espacios disponibles');
  await expect(summary).toContainText('Espera a que terminen o cancela 1 descarga');
  await expect(summary.getByLabel('Avance de Canción 0', { exact: true })).toHaveAttribute('value', '48');
  await expect(page.getByRole('button', { name: 'Descargar selección' })).toBeDisabled();
  await page.evaluate(() => (window as any).__downloadsQa.emit('download-progress', { id: '0', title: 'Canción 0', url: 'https://example.org/tone.wav', destination: '/tmp', format: 'original', status: 'completed', progress: 100, message: 'Guardado', file_path: '/tmp/tone.wav' }));
  await expect(summary).toContainText('Puedes añadir 1 canción más');
  await expect(page.getByRole('button', { name: 'Descargar selección' })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

test('el resumen distingue guardado, cola libre y listas todavía en curso', async ({ page }) => {
  await setupDownloads(page);
  const summary = page.getByRole('region', { name: 'Resumen de la cola' });
  await expect(summary).toContainText('Cola libre');
  await page.evaluate(() => {
    (window as any).__downloadsQa.emit('download-progress', { id: 'save', title: 'Guardando audio', url: 'https://example.org/tone.wav', destination: '/tmp', format: 'original', status: 'finalizing', progress: 100, message: 'Guardando', file_path: null });
  });
  await expect(summary).toContainText('299 de 300 espacios disponibles');
  await expect(summary.getByLabel('Avance de Guardando audio')).not.toHaveAttribute('value');
  await page.evaluate(() => {
    const qa = (window as any).__downloadsQa;
    qa.emit('download-progress', { id: 'save', title: 'Guardando audio', url: 'https://example.org/tone.wav', destination: '/tmp', format: 'original', status: 'failed', progress: null, message: 'Error', file_path: null });
    qa.emit('playlist-download-progress', { id: 'list', title: 'Lista', url: 'https://example.org/playlist', status: 'discovering', discovered: 0, total: null, completed: 0, failed: 0, cancelled: 0, skipped: 0, message: 'Buscando' });
  });
  await expect(summary).not.toContainText('Cola libre');
  await expect(summary).toContainText('Hay listas completas en curso');
  await expect(summary).toContainText('300 de 300 espacios disponibles');
});


test('usa la carpeta de biblioteca e indica la organización y la ruta final', async ({ page }) => {
  await setupDownloads(page);
  const summary = page.getByRole('region', { name: 'Resumen de la cola' });
  await expect(summary).toContainText('/tmp/biblioteca-musical');
  await expect(summary).not.toContainText('/tmp/musync-qa');
  await expect(summary).toContainText('Artista / Álbum / Canción');
  await page.getByLabel('Buscar música o pegar enlace').fill('tono');
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await page.getByRole('radio', { name: 'Seleccionar Tono sintético de Musync QA' }).check();
  await expect(page.getByLabel('Carpeta de destino', { exact: true })).toHaveValue('/tmp/biblioteca-musical');
  await page.getByLabel('Carpeta de destino', { exact: true }).fill('/tmp/otra');
  await page.getByRole('button', { name: 'Usar carpeta de la biblioteca' }).click();
  await expect(page.getByLabel('Carpeta de destino', { exact: true })).toHaveValue('/tmp/biblioteca-musical');
  await page.getByRole('button', { name: 'Descargar selección' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__downloadsQa.commands.find((entry: any) => entry.command === 'start_download')?.args.destination)).toBe('/tmp/biblioteca-musical');
  await page.evaluate(() => (window as any).__downloadsQa.emit('download-progress', { id: '001', title: 'Tono sintético', url: 'https://example.org/tone.wav', destination: '/tmp/biblioteca-musical', format: 'original', status: 'completed', progress: 100, message: 'Guardado', file_path: '/tmp/biblioteca-musical/Artista/Álbum/Tono.wav' }));
  await expect(page.locator('.downloads-job-path')).toHaveText('Archivo: /tmp/biblioteca-musical/Artista/Álbum/Tono.wav');
  await page.getByRole('button', { name: 'Mostrar archivo', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__downloadsQa.commands.some((entry: any) => entry.command === 'plugin:opener|reveal_item_in_dir'))).toBe(true);
});

test('móvil Android con contenedor embebido permite buscar, importar cookies content:// y descargar audio', async ({ page }) => {
  await setupDownloads(page, true);
  await page.evaluate(() => {
    const qa = (window as any).__downloadsQa;
    qa.capabilities = {
      desktop: false,
      yt_dlp_version: '2026.07.04',
      yt_dlp_path: '/data/user/0/com.musync.desktop/no_backup/youtubedl-android/yt-dlp/yt-dlp',
      ffmpeg_available: true,
      message: 'Contenedor de descargas listo en Android. Puedes buscar y guardar audio o vídeo directamente en tu biblioteca.',
    };
    qa.dialogOpenPath = 'content://com.android.externalstorage.documents/document/primary%3ADownload%2Fcookies.txt';
  });
  await page.locator('.mobile-bottom-nav').getByText('Biblioteca', { exact: true }).click();
  await page.locator('.mobile-bottom-nav').getByText('Explorar', { exact: true }).click();
  await expect(page.getByText('yt-dlp 2026.07.04', { exact: true })).toBeVisible();
  await expect(page.getByText('· FFmpeg disponible', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Comprobar dependencias' })).toBeVisible();

  await page.getByLabel('Fuente de sesión').selectOption('file');
  await page.getByRole('button', { name: 'Elegir archivo de cookies' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__downloadsQa.commands.some((entry: any) => entry.command === 'import_cookie_uri'))).toBe(true);
  await expect(page.getByText('/data/user/0/com.musync.desktop/cache/musync-imported-cookies.txt')).toBeVisible();
  await page.getByRole('checkbox', { name: /Autorizo a yt-dlp/ }).check();

  await page.getByLabel('Buscar música o pegar enlace').fill('canción android');
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await page.getByRole('radio', { name: 'Seleccionar Tono sintético de Musync QA' }).check();
  await page.getByRole('button', { name: 'Descargar selección' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__downloadsQa.commands.find((entry: any) => entry.command === 'start_download')?.args)).toEqual({
    url: 'https://example.org/tone.wav',
    format: 'mp3',
    destination: '/tmp/biblioteca-musical',
    auth: { source: 'file', cookiesPath: '/data/user/0/com.musync.desktop/cache/musync-imported-cookies.txt' },
  });
  await page.evaluate(() => (window as any).__downloadsQa.emit('download-progress', {
    id: '001',
    title: 'Tono sintético',
    url: 'https://example.org/tone.wav',
    destination: '/storage/emulated/0/Music',
    format: 'mp3',
    status: 'completed',
    progress: 100,
    message: 'Guardado e importado a la biblioteca.',
    file_path: '/storage/emulated/0/Music/Musync QA/Sin álbum/Tono sintético [tone].mp3',
  }));
  await expect(page.getByRole('button', { name: 'Mostrar archivo' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Añadir carpeta a la biblioteca' })).toBeVisible();
});

