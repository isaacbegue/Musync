import { test, expect } from '@playwright/test';

test('sincronización conserva acciones accesibles en pantalla 320×568 y rutas largas', async ({ page }) => {
  // Isolated IPC fixture. This test never reads or writes a real device.
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.addInitScript(() => {
    localStorage.setItem('uiSounds', 'false');
    let callbackId = 0;
    const library = Array.from({ length: 20 }, (_, index) => ({ id: index + 1, path: `/fixtures/${index + 1}.mp3`, title: `Pista ${index + 1}`, artist: 'Artista', album: 'Álbum', year: 2025, genre: 'Rock', duration: 60, lyrics: null, cover_path: null, synced: false }));
    (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback: () => ++callbackId,
      async invoke(command: string, args: any = {}) {
        if (command === 'get_library') return library;
        if (command === 'get_playlists') return [];
        if (command === 'get_connected_devices') return [{ name: 'Móvil de prueba', path: '/run/user/1000/gvfs/mtp:host=Long_Device_Name_12345678901234567890' }];
        if (command === 'check_device_synced_tracks') return [1];
        if (command === 'plugin:event|listen') return args.handler;
        return null;
      },
    };
  });
  await page.goto('/');
  await expect(page.locator('tbody tr')).toHaveCount(20);
  await page.locator('thead th').first().click();
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(page.getByRole('button', { name: 'Terminar selección', exact: true })).toContainText('(20)');
  await expect(page.locator('.mobile-song-checkbox')).toHaveCount(20);
  await expect(page.locator('.mobile-song-checkbox').first()).toBeChecked();
  await expect(page.locator('.mobile-song-checkbox').last()).toBeChecked();
  await page.getByRole('button', { name: 'Sincronizar Móvil', exact: true }).click();
  const modal = page.getByRole('dialog', { name: 'Sincronización Móvil' });
  await expect(modal).toBeVisible();
  const analyse = modal.getByRole('button', { name: 'Validar sincronización', exact: true });
  await analyse.scrollIntoViewIfNeeded();
  await expect(analyse).toBeInViewport();
  await analyse.click();
  await expect(modal.getByText('Validación completada: 1 canciones coinciden exactamente con el dispositivo y se registraron como sincronizadas.')).toBeVisible();
  for (const name of ['Pasar Seleccionadas al Dispositivo', 'Quitar Seleccionadas del Dispositivo', 'Borrar Seleccionadas de la PC']) {
    const control = modal.getByRole('button', { name, exact: true });
    await control.scrollIntoViewIfNeeded();
    await expect(control).toBeInViewport();
  }
  const bounds = await modal.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth };
  });
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(320);
  expect(bounds.top).toBeGreaterThanOrEqual(0);
  expect(bounds.bottom).toBeLessThanOrEqual(568);
  expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.clientWidth);
  const close = modal.getByRole('button', { name: 'Cerrar sincronización' });
  await close.scrollIntoViewIfNeeded();
  await close.click();
  await expect(modal).not.toBeVisible();
  await page.getByRole('button', { name: 'Terminar selección', exact: true }).click();
  await expect(page.locator('.mass-action-bar')).toHaveCount(0);
  await expect(page.locator('.mobile-song-checkbox')).toHaveCount(0);
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(page.getByRole('checkbox', { name: 'Seleccionar todas las canciones', exact: true })).toHaveAttribute('aria-checked', 'false');
});
