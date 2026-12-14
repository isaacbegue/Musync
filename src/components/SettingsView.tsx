import React, { useState, useEffect } from "react";
import { AccentTheme } from "../types";
import { audioEngine } from "../services/audioEngine";
import { FolderOpen, Palette, Volume2, Bot, DownloadCloud, FileText, Check, RefreshCw, Music } from "lucide-react";
import { MetadataSyncPanel } from "./MetadataSyncPanel";
import { invoke } from "@tauri-apps/api/core";

interface SettingsViewProps {
  musicDir: string;
  animationsEnabled: boolean;
  onAnimationsChange: (enabled: boolean) => void;
  onSelectDirectory: () => void;
  onUpdateMusicDir: (dir: string) => void;
  onScan: () => void;
  activeTheme: AccentTheme;
  onThemeChange: (theme: AccentTheme) => void;
  uiSounds: boolean;
  onUiSoundsChange: (enabled: boolean) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  musicDir,
  animationsEnabled,
  onAnimationsChange,
  onSelectDirectory,
  onUpdateMusicDir,
  onScan,
  activeTheme,
  onThemeChange,
  uiSounds,
  onUiSoundsChange,
}) => {
  const [enrichingCovers, setEnrichingCovers] = useState(false);
  const [enrichingLyrics, setEnrichingLyrics] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [inputDir, setInputDir] = useState(musicDir);
  const [settingDefault, setSettingDefault] = useState(false);
  const [defaultPlayerMsg, setDefaultPlayerMsg] = useState<string | null>(null);

  const handleSetDefaultPlayer = async () => {
    setSettingDefault(true);
    setDefaultPlayerMsg(null);
    try {
      const res = await invoke<string>("set_as_default_audio_player");
      setDefaultPlayerMsg(res);
      audioEngine.playUiSound("toggle");
    } catch (e: any) {
      setDefaultPlayerMsg(`Error: ${e}`);
    } finally {
      setSettingDefault(false);
    }
  };

  useEffect(() => {
    setInputDir(musicDir);
  }, [musicDir]);

  const themes: Array<{ id: AccentTheme; name: string; colors: string[] }> = [
    { id: "cyberpunk", name: "Cyberpunk Neon", colors: ["#00ffff", "#b200ff"] },
    { id: "emerald", name: "Emerald Matrix", colors: ["#00ff88", "#00bfff"] },
    { id: "sunset", name: "Sunset Synth", colors: ["#ff7700", "#ff0077"] },
    { id: "sapphire", name: "Midnight Sapphire", colors: ["#0066ff", "#7000ff"] },
  ];

  const presets = [
    { label: "Android: Music", path: "/storage/emulated/0/Music" },
    { label: "Android: Download", path: "/storage/emulated/0/Download" },
    { label: "Linux: /mnt/datos/Música", path: "/mnt/datos/Música" },
    { label: "Linux: ~/Music", path: "~/Music" },
  ];

  const handleApplyDir = (dirToApply = inputDir) => {
    if (!dirToApply.trim()) return;
    onUpdateMusicDir(dirToApply.trim());
    audioEngine.playUiSound("toggle");
    setMsg(`Directorio actualizado a: ${dirToApply.trim()}. Iniciando escaneo...`);

  };

  const handleEnrichCovers = async () => {
    setEnrichingCovers(true);
    setMsg("Buscando datos, portadas y letras faltantes...");
    try {
      const count = await invoke<number>("enrich_missing_covers");
      setMsg(`¡Listo! Se actualizaron datos, portadas o letras para ${count} canciones.`);
      audioEngine.playUiSound("toggle");
    } catch (e: any) {
      setMsg(`Error: ${e}`);
    } finally {
      setEnrichingCovers(false);
    }
  };

  const handleEnrichLyrics = async () => {
    setEnrichingLyrics(true);
    setMsg("Buscando letras sincronizadas en internet...");
    try {
      const count = await invoke<number>("fetch_missing_lyrics");
      setMsg(`Búsqueda completada: ${count} letras encontradas.`);
      audioEngine.playUiSound("toggle");
    } catch (e: any) {
      setMsg(`Error: ${e}`);
    } finally {
      setEnrichingLyrics(false);
    }
  };

  return (
    <div className="settings-container" role="region" aria-label="Ajustes de Musync" tabIndex={0}>
      {/* Directorio de Música */}
      <div className="settings-card" style={{ background: "var(--bg-glass)", borderRadius: "16px", padding: "20px", border: "1px solid var(--border-glass)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "10px" }}>
          <FolderOpen size={20} color="var(--neon-cyan)" />
          <h3 style={{ margin: 0, color: "white", fontSize: "17px" }}>Directorio Principal de Música</h3>
        </div>
        <p style={{ color: "var(--text-secondary)", fontSize: "13px", marginBottom: "14px", lineHeight: "1.4" }}>
          Configura o escribe manualmente la ruta de tu colección musical. Musync analizará esta carpeta recursivamente para detectar tus canciones.
        </p>

        {/* Input manual de ruta */}
        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "center", marginBottom: "12px" }}>
          <input
            type="text"
            value={inputDir}
            onChange={(e) => setInputDir(e.target.value)}
            placeholder="Ej: /storage/emulated/0/Music o /mnt/datos/Música"
            style={{
              flex: "1 1 240px",
              background: "rgba(0,0,0,0.45)",
              padding: "12px 14px",
              borderRadius: "10px",
              color: "var(--neon-cyan)",
              fontFamily: "monospace",
              fontSize: "13px",
              border: "1px solid var(--border-glass)",
              outline: "none",
            }}
          />
          <button
            onClick={() => handleApplyDir(inputDir)}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "12px 18px",
              background: "linear-gradient(135deg, var(--neon-cyan), #00aaff)",
              border: "none",
              borderRadius: "10px",
              color: "#000",
              fontWeight: "bold",
              fontSize: "13px",
              cursor: "pointer",
              boxShadow: "0 0 15px rgba(0, 255, 255, 0.3)",
            }}
          >
            <Check size={16} /> Guardar y Escanear
          </button>
          <button
            onClick={() => {
              (document.activeElement as HTMLElement)?.blur();
              onSelectDirectory();
            }}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              padding: "12px 16px",
              background: "var(--bg-panel)",
              border: "1px solid var(--border-glass)",
              borderRadius: "10px",
              color: "white",
              fontWeight: "600",
              fontSize: "13px",
              cursor: "pointer",
            }}
            title="Abrir selector del sistema"
          >
            <FolderOpen size={15} /> Examinar...
          </button>
          <button
            onClick={onScan}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              padding: "12px 16px",
              background: "var(--bg-panel)",
              border: "1px solid var(--border-glass)",
              borderRadius: "10px",
              color: "white",
              fontWeight: "600",
              fontSize: "13px",
              cursor: "pointer",
            }}
            title="Volver a escanear la ruta actual"
          >
            <RefreshCw size={15} /> Re-escanear
          </button>
        </div>

        {/* Presets Rápidos */}
        <div>
          <span style={{ fontSize: "11px", color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: "0.5px", fontWeight: 700, display: "block", marginBottom: "8px" }}>
            Accesos Rápidos Recomendados:
          </span>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            {presets.map((preset) => (
              <button
                key={preset.path}
                onClick={() => {
                  setInputDir(preset.path);
                  handleApplyDir(preset.path);
                }}
                style={{
                  background: musicDir === preset.path ? "rgba(0, 255, 255, 0.15)" : "rgba(255, 255, 255, 0.04)",
                  border: musicDir === preset.path ? "1px solid var(--neon-cyan)" : "1px solid var(--border-glass)",
                  color: musicDir === preset.path ? "var(--neon-cyan)" : "var(--text-secondary)",
                  borderRadius: "8px",
                  padding: "6px 12px",
                  fontSize: "12px",
                  fontWeight: musicDir === preset.path ? 700 : 500,
                  cursor: "pointer",
                  transition: "all 0.2s ease",
                }}
              >
                📁 {preset.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Reproductor de Audio Predeterminado en PC */}
      <div className="settings-card" style={{ background: "var(--bg-glass)", borderRadius: "16px", padding: "20px", border: "1px solid var(--border-glass)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "10px" }}>
          <Music size={20} color="var(--neon-cyan)" />
          <h3 style={{ margin: 0, color: "white", fontSize: "17px" }}>Reproductor de Audio Predeterminado en el Sistema</h3>
        </div>
        <p style={{ color: "var(--text-secondary)", fontSize: "13px", marginBottom: "14px", lineHeight: "1.4" }}>
          Registra Musync en el sistema operativo como la aplicación predeterminada para reproducir archivos de música (.mp3, .flac, .wav, .m4a, .ogg, .opus, etc.) y en el menú contextual "Abrir con…".
        </p>

        {defaultPlayerMsg && (
          <div style={{ padding: "10px 14px", borderRadius: "8px", background: "rgba(0, 255, 255, 0.1)", border: "1px solid var(--neon-cyan)", color: "white", fontSize: "13px", marginBottom: "16px" }}>
            {defaultPlayerMsg}
          </div>
        )}

        <button
          onClick={handleSetDefaultPlayer}
          disabled={settingDefault}
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            padding: "10px 18px",
            borderRadius: "10px",
            background: "var(--bg-panel)",
            border: "1px solid var(--neon-cyan)",
            color: "white",
            fontWeight: "bold",
            cursor: "pointer",
          }}
        >
          <Music size={16} color="var(--neon-cyan)" /> {settingDefault ? "Configurando..." : "Establecer como reproductor predeterminado en PC"}
        </button>
      </div>

      {/* Personalización de Tema Oscuro */}
      <div className="settings-card" style={{ background: "var(--bg-glass)", borderRadius: "16px", padding: "20px", border: "1px solid var(--border-glass)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "12px" }}>
          <Palette size={20} color="var(--neon-cyan)" />
          <h3 style={{ margin: 0, color: "white" }}>Esquema de Color & Tema Oscuro</h3>
        </div>
        <p style={{ color: "var(--text-secondary)", fontSize: "14px", marginBottom: "16px" }}>
          Personaliza los acentos de neón y destellos luminosos de la interfaz para adaptar la estética a tu estilo.
        </p>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: "12px" }}>
          {themes.map((t) => {
            const isSelected = activeTheme === t.id;
            return (
              <div
                key={t.id}
                onClick={() => {
                  onThemeChange(t.id);
                  audioEngine.playUiSound("toggle");
                }}
                style={{
                  padding: "16px",
                  borderRadius: "12px",
                  cursor: "pointer",
                  background: isSelected ? "rgba(255,255,255,0.08)" : "var(--bg-panel)",
                  border: isSelected ? `2px solid ${t.colors[0]}` : "1px solid var(--border-glass)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  transition: "all 0.2s ease",
                }}
              >
                <div>
                  <div style={{ fontWeight: "bold", fontSize: "14px", color: "white" }}>{t.name}</div>
                  <div style={{ display: "flex", gap: "6px", marginTop: "8px" }}>
                    <div style={{ width: "16px", height: "16px", borderRadius: "50%", background: t.colors[0] }} />
                    <div style={{ width: "16px", height: "16px", borderRadius: "50%", background: t.colors[1] }} />
                  </div>
                </div>
                {isSelected && <Check size={18} color={t.colors[0]} />}
              </div>
            );
          })}
        </div>
      </div>

      <div className="settings-card" style={{ padding: 20, background: 'var(--bg-glass)', borderRadius: 16 }}>
        <h3>Animaciones</h3><p className="metadata-note">Desactiva el movimiento de la interfaz y el visualizador cuando prefieras una experiencia tranquila.</p>
        <button className="btn-glass" aria-pressed={animationsEnabled} onClick={() => onAnimationsChange(!animationsEnabled)}>{animationsEnabled ? 'Animaciones activadas' : 'Animaciones desactivadas'}</button>
      </div>
      {/* Sonidos de Interfaz */}
      <div style={{ background: "var(--bg-glass)", borderRadius: "16px", padding: "24px", border: "1px solid var(--border-glass)" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <Volume2 size={22} color="var(--neon-cyan)" />
            <div>
              <h3 style={{ margin: 0, color: "white", fontSize: "16px" }}>Efectos de Sonido de la Interfaz</h3>
              <p style={{ margin: "4px 0 0", color: "var(--text-secondary)", fontSize: "13px" }}>
                Retroalimentación sonora sintética táctil al interactuar con botones y pestañas (desactivable).
              </p>
            </div>
          </div>
          <button
            onClick={() => {
              const next = !uiSounds;
              onUiSoundsChange(next);
              audioEngine.uiSoundsEnabled = next;
              if (next) audioEngine.playUiSound("toggle");
            }}
            style={{
              padding: "8px 18px",
              borderRadius: "20px",
              border: "none",
              fontWeight: "bold",
              cursor: "pointer",
              background: uiSounds ? "var(--neon-cyan)" : "rgba(255,255,255,0.1)",
              color: uiSounds ? "black" : "var(--text-secondary)",
            }}
          >
            {uiSounds ? "Activados" : "Silenciados"}
          </button>
        </div>
      </div>

      <section aria-labelledby="external-assistant-title" className="assistant-settings">
        <div className="assistant-settings-heading">
          <Bot size={20} color="var(--neon-cyan)" />
          <h3 id="external-assistant-title">Tu asistente, tu música</h3>
          <span>Asistente externo</span>
        </div>
        <p>Musync no escucha el micrófono. Usa Google/Gemini u otro asistente configurado en tu dispositivo para controlar la música.</p>
        <div className="assistant-examples" aria-label="Ejemplos de comandos para el asistente externo">
          <span>“Pausa la música”</span><span>“Siguiente canción”</span><span>“Sube el volumen”</span>
        </div>
        <p>En Android, estos controles actúan sobre la reproducción activa y el volumen del dispositivo. Para iniciar música puedes probar “reproduce música en Musync”. Que el asistente elija Musync, o la ofrezca como reproductor predeterminado, depende de Google y de la configuración del teléfono.</p>
        <details>
          <summary>Integrar un asistente local en el ordenador</summary>
          <p>El asistente debe estar en este mismo equipo y conectarse a la API local de Musync. Esta API no convierte a Musync en un proveedor de música de Google.</p>
          <pre>{`GET  http://127.0.0.1:4040/api/status
POST http://127.0.0.1:4040/api/player/toggle
POST http://127.0.0.1:4040/api/player/next
POST http://127.0.0.1:4040/api/player/volume?value=0.5
POST http://127.0.0.1:4040/api/player/search-and-play?query=Belanova`}</pre>
        </details>
      </section>

      <MetadataSyncPanel/>

      {/* Metadatos y Letras Online */}
      <div style={{ background: "var(--bg-glass)", borderRadius: "16px", padding: "24px", border: "1px solid var(--border-glass)" }}>
        <h3 style={{ margin: "0 0 12px 0", color: "white", fontSize: "16px" }}>Enriquecimiento Online de la Biblioteca</h3>
        <p style={{ color: "var(--text-secondary)", fontSize: "14px", marginBottom: "16px" }}>
          Busca datos, portadas y letras faltantes en servicios públicos de internet. Conserva las letras que ya tienes.
        </p>

        {msg && (
          <div style={{ padding: "10px 14px", borderRadius: "8px", background: "rgba(0, 255, 255, 0.1)", border: "1px solid var(--neon-cyan)", color: "white", fontSize: "13px", marginBottom: "16px" }}>
            {msg}
          </div>
        )}

        <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
          <button
            onClick={handleEnrichCovers}
            disabled={enrichingCovers}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "10px 18px",
              borderRadius: "10px",
              background: "var(--bg-panel)",
              border: "1px solid var(--neon-cyan)",
              color: "white",
              fontWeight: "bold",
              cursor: "pointer",
            }}
          >
            <DownloadCloud size={16} color="var(--neon-cyan)" /> {enrichingCovers ? "Descargando..." : "Buscar datos, portadas y letras"}
          </button>

          <button
            onClick={handleEnrichLyrics}
            disabled={enrichingLyrics}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "10px 18px",
              borderRadius: "10px",
              background: "var(--bg-panel)",
              border: "1px solid var(--neon-purple)",
              color: "white",
              fontWeight: "bold",
              cursor: "pointer",
            }}
          >
            <FileText size={16} color="var(--neon-purple)" /> {enrichingLyrics ? "Buscando..." : "Buscar Letras Faltantes"}
          </button>
        </div>
      </div>
    </div>
  );
};
