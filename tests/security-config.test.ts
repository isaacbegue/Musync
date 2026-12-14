import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCoverUrl, handleCoverError } from '../src/utils/covers';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const config = JSON.parse(read('src-tauri/tauri.conf.json'));

type Capability = { identifier: string; windows?: string[]; webviews?: string[]; remote?: { urls?: string[] } };

function rustSources(directory: string): string[] {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap(entry => {
    const path = `${directory}/${entry.name}`;
    return entry.isDirectory() ? rustSources(path) : entry.name.endsWith('.rs') ? [path] : [];
  });
}

function expectMainOnly(capability: Capability) {
  expect(capability.windows, capability.identifier).toEqual(['main']);
  expect(capability.webviews ?? [], capability.identifier).toEqual([]);
  expect(capability.remote?.urls ?? [], capability.identifier).toEqual([]);
}

// These are static release invariants, plus a real cover-fallback check. They
// do not simulate WebKit/WebView2 resource requests or claim runtime penetration
// coverage. Tauri 2.11.5's remote-origin custom-command guard was reviewed in
// webview/mod.rs and has its own upstream mock regression test.
describe('aislamiento del explorador multimedia', () => {
  it('mantiene asset deshabilitado con denegación que prevalece sobre permisos del diálogo', () => {
    expect(config.app.security.assetProtocol.enable).toBe(false);
    const scope = config.app.security.assetProtocol.scope;
    // tauri-plugin-dialog may add a selected directory to the shared asset
    // scope whenever protocol-asset is compiled. An empty allow list alone
    // is not enough: an explicit deny must also cover dotfiles and win later.
    expect(scope.allow).toEqual([]);
    expect(scope.deny).toEqual(expect.arrayContaining(['**', '/**']));
    expect(scope.requireLiteralLeadingDot).toBe(false);
  });

  it('no amplía dinámicamente el alcance vacío de asset desde Rust', () => {
    for (const path of rustSources('src-tauri/src')) {
      expect(read(path), path).not.toMatch(/\basset_protocol_scope\s*\(/);
    }
  });

  it('limita todas las capabilities de archivo a la ventana principal y origen local', () => {
    const files = readdirSync(join(root, 'src-tauri/capabilities')).filter(name => !name.startsWith('.'));
    expect(files.length).toBeGreaterThan(0);
    for (const name of files) {
      expect(name, 'Nuevos formatos de capability requieren revisar también esta validación').toMatch(/\.json$/);
      expectMainOnly(JSON.parse(read(`src-tauri/capabilities/${name}`)));
    }
  });

  it('no permite eludir las capabilities revisadas con permisos inline o remotos', () => {
    const files = readdirSync(join(root, 'src-tauri/capabilities')).filter(name => name.endsWith('.json'));
    const reviewed = files.map(name => JSON.parse(read(`src-tauri/capabilities/${name}`)).identifier);
    for (const capability of config.app.security.capabilities ?? []) {
      if (typeof capability === 'string') expect(reviewed).toContain(capability);
      else expectMainOnly(capability);
    }
  });

  it('evita reintroducir rutas asset como fallback en audio, portadas o Media Session', () => {
    for (const path of ['src/services/audioEngine.ts', 'src/utils/covers.ts', 'src/services/mediaSession.ts']) {
      const source = read(path);
      expect(source, path).not.toMatch(/\bconvertFileSrc\b|asset:\/\/|(?:https?:\/\/)?asset\.localhost/);
    }
  });

  it('usa una portada neutra cuando falla la API, sin intentar leer el archivo por otro protocolo', () => {
    const path = '/fixture privada/portada #1.jpg';
    const src = new URL(getCoverUrl(path));
    expect(src.origin).toBe('http://127.0.0.1:4040');
    expect(src.pathname).toBe('/api/cover');
    expect(src.searchParams.get('path')).toBe(path);
    const target = { src: src.href };
    handleCoverError({ currentTarget: target } as unknown as React.SyntheticEvent<HTMLImageElement>, path);
    expect(target.src).toMatch(/^data:image\/svg\+xml,/);
    expect(target.src).not.toContain(encodeURIComponent(path));
    const placeholder = target.src;
    handleCoverError({ currentTarget: target } as unknown as React.SyntheticEvent<HTMLImageElement>, path);
    expect(target.src).toBe(placeholder);
  });

  it('impide bajar Tauri por debajo de la versión revisada con guard de IPC remoto', () => {
    const tauriPackage = read('src-tauri/Cargo.lock').split('[[package]]').find(section => /^name = "tauri"$/m.test(section));
    expect(tauriPackage).toBeDefined();
    const version = tauriPackage?.match(/^version = "(\d+)\.(\d+)\.(\d+)"$/m);
    expect(version, 'Una versión prerelease o major nuevo requiere volver a revisar el guard remoto').not.toBeNull();
    const [major, minor, patch] = version!.slice(1).map(Number);
    expect(major).toBe(2);
    expect(minor > 11 || (minor === 11 && patch >= 5)).toBe(true);
  });
});

it('el control por voz externo no requiere captura de micrófono en Musync',()=>{
  const manifest=read('src-tauri/gen/android/app/src/main/AndroidManifest.xml');
  expect(manifest).not.toContain('android.permission.RECORD_AUDIO');
  expect(read('src/App.tsx')).not.toMatch(/SpeechRecognition|webkitSpeechRecognition|voiceAssistant|isVoiceListening/);
});
