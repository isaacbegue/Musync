import React from "react";
import { normalizerControls } from "../services/audioDsp";
import { EqualizerSettings } from "../types";
import { EQ_FREQUENCIES, EQ_PRESETS, audioEngine } from "../services/audioEngine";
import { X, Sliders, ShieldCheck, Zap, Volume2 } from "lucide-react";

interface EqualizerModalProps {
  settings: EqualizerSettings;
  onUpdate: (newSettings: EqualizerSettings) => void;
  onClose: () => void;
}

export const EqualizerModal: React.FC<EqualizerModalProps> = ({
  settings,
  onUpdate,
  onClose,
}) => {
  const handleBandChange = (index: number, val: number) => {
    const newBands = [...settings.bands];
    newBands[index] = val;
    const updated = { ...settings, bands: newBands, preset: "Personalizado" };
    onUpdate(updated);
    audioEngine.setEqualizerSettings(updated);
  };

  const handlePresetSelect = (presetName: string) => {
    const presetBands = EQ_PRESETS[presetName] || [0, 0, 0, 0, 0];
    const updated = { ...settings, bands: [...presetBands], preset: presetName };
    onUpdate(updated);
    audioEngine.setEqualizerSettings(updated);
    audioEngine.playUiSound("click");
  };

  const toggleNormalizer = () => {
    const updated = { ...settings, normalize: !settings.normalize };
    onUpdate(updated);
    audioEngine.setEqualizerSettings(updated);
    audioEngine.playUiSound("toggle");
  };

  const toggleBoost = () => {
    const updated = { ...settings, boost: !settings.boost };
    onUpdate(updated);
    audioEngine.setEqualizerSettings(updated);
    audioEngine.playUiSound("toggle");
  };

  const toggleEq = () => {
    const updated = { ...settings, enabled: !settings.enabled };
    onUpdate(updated);
    audioEngine.setEqualizerSettings(updated);
    audioEngine.playUiSound("toggle");
  };

  return (
    <div
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: "rgba(0, 0, 0, 0.75)",
        backdropFilter: "blur(15px)",
        zIndex: 1000,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
      onClick={onClose}
    >
      <div role="dialog" aria-modal="true" aria-label="Ecualizador"
        style={{
          width: "90%",
          maxHeight: "90dvh",
          overflowY: "auto",
          maxWidth: "580px",
          background: "var(--bg-panel)",
          borderRadius: "20px",
          border: "1px solid var(--border-glass)",
          padding: "28px",
          boxShadow: "0 20px 50px rgba(0,0,0,0.8)",
          color: "white",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "20px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <Sliders size={22} color="var(--neon-cyan)" />
            <h3 style={{ margin: 0, fontSize: "20px" }}>Ecualizador & Audio DSP</h3>
          </div>
          <button
            onClick={onClose}
            aria-label="Cerrar ecualizador"
            style={{ background: "transparent", border: "none", color: "var(--text-secondary)", cursor: "pointer" }}
          >
            <X size={20} />
          </button>
        </div>

        {/* DSP Switches: Normalizer & Boost */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))", gap: "12px", marginBottom: "24px" }}>
          {/* Normalizar Audio */}
          <div
            role="switch" aria-checked={settings.normalize} tabIndex={0} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleNormalizer(); } }} onClick={toggleNormalizer}
            style={{
              padding: "14px",
              borderRadius: "12px",
              cursor: "pointer",
              background: settings.normalize ? "rgba(0, 255, 255, 0.12)" : "var(--bg-glass)",
              border: settings.normalize ? "1px solid var(--neon-cyan)" : "1px solid var(--border-glass)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              transition: "all 0.2s ease",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <Volume2 size={18} color={settings.normalize ? "var(--neon-cyan)" : "var(--text-secondary)"} />
              <div>
                <div style={{ fontSize: "14px", fontWeight: "bold" }}>Normalizar Audio</div>
                <div style={{ fontSize: "11px", color: "var(--text-secondary)" }}>Nivelar volumen dinámico</div>
              </div>
            </div>
            <div
              style={{
                width: "16px",
                height: "16px",
                borderRadius: "50%",
                background: settings.normalize ? "var(--neon-cyan)" : "rgba(255,255,255,0.2)",
                boxShadow: settings.normalize ? "0 0 10px var(--neon-cyan)" : "none",
              }}
            />
          </div>

          {/* Boost Audio */}
          <div
            role="switch" aria-checked={settings.boost} tabIndex={0} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleBoost(); } }} onClick={toggleBoost}
            style={{
              padding: "14px",
              borderRadius: "12px",
              cursor: "pointer",
              background: settings.boost ? "rgba(178, 0, 255, 0.15)" : "var(--bg-glass)",
              border: settings.boost ? "1px solid var(--neon-purple)" : "1px solid var(--border-glass)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              transition: "all 0.2s ease",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <Zap size={18} color={settings.boost ? "var(--neon-purple)" : "var(--text-secondary)"} />
              <div>
                <div style={{ fontSize: "14px", fontWeight: "bold" }}>Boost Audio</div>
                <div style={{ fontSize: "11px", color: "var(--text-secondary)" }}>Amplificación de señal</div>
              </div>
            </div>
            <div
              style={{
                width: "16px",
                height: "16px",
                borderRadius: "50%",
                background: settings.boost ? "var(--neon-purple)" : "rgba(255,255,255,0.2)",
                boxShadow: settings.boost ? "0 0 10px var(--neon-purple)" : "none",
              }}
            />
          </div>
        </div>

        {/* Anti-Saturation Limiter Active Banner */}
        <fieldset disabled={!settings.normalize} style={{ border: '1px solid var(--border-glass)', borderRadius: 12, margin: '16px 0', padding: 14, minWidth: 0 }}>
          <legend>Ajustes del normalizador</legend>
          <p style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Intensidad controla el efecto general. Realce eleva los pasajes suaves; reducción controla los fuertes. A 0 % se conserva la dinámica original.</p>
          {([
            ['normalizationIntensity', 'Intensidad', 100, '%'],
            ['quietGainDb', 'Realce de sonidos suaves', 18, 'dB'],
            ['loudReductionDb', 'Reducción de sonidos fuertes', 24, 'dB'],
          ] as const).map(([key, label, max, unit]) => (
            <label key={key} style={{ display: 'block', margin: '14px 0', fontSize: 13 }}>
              {label}: {normalizerControls(settings)[key]} {unit}
              <input aria-label={label} type="range" min={0} max={max} step={1} value={normalizerControls(settings)[key]}
                style={{ display: 'block', width: '100%', marginTop: 8 }} onChange={event => {
                  const updated = { ...settings, [key]: Number(event.target.value) };
                  onUpdate(updated); audioEngine.setEqualizerSettings(updated);
                }} />
            </label>
          ))}
        </fieldset>
        {settings.normalize && settings.boost && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "10px 14px",
              borderRadius: "10px",
              background: "rgba(0, 200, 100, 0.12)",
              border: "1px solid rgba(0, 255, 150, 0.4)",
              color: "#a3ffcf",
              fontSize: "12px",
              marginBottom: "20px",
            }}
          >
            <ShieldCheck size={16} color="#00ff99" />
            <span>
              <strong>Limitador Anti-Saturación Activo:</strong> El boost opera sobre la señal normalizada con protección de compresión de pico para prevenir distorsión digital.
            </span>
          </div>
        )}

        {/* EQ Header & Presets */}
        <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <span style={{ fontSize: "14px", fontWeight: "bold" }}>Ecualizador</span>
            <button
              role="switch" aria-checked={settings.enabled} tabIndex={0} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleEq(); } }} onClick={toggleEq}
              style={{
                background: settings.enabled ? "var(--neon-cyan)" : "rgba(255,255,255,0.1)",
                color: settings.enabled ? "black" : "var(--text-secondary)",
                border: "none",
                borderRadius: "12px",
                padding: "2px 10px",
                fontSize: "11px",
                fontWeight: "bold",
                cursor: "pointer",
              }}
            >
              {settings.enabled ? "ENCENDIDO" : "APAGADO"}
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>Preset:</span>
            <select
              value={settings.preset}
              onChange={(e) => handlePresetSelect(e.target.value)}
              style={{
                background: "rgba(0,0,0,0.4)",
                color: "white",
                border: "1px solid var(--border-glass)",
                borderRadius: "8px",
                padding: "4px 8px",
                fontSize: "12px",
                outline: "none",
                cursor: "pointer",
              }}
            >
              <option value="Personalizado">Personalizado</option>
              {Object.keys(EQ_PRESETS).map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* 5-Band Sliders */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            padding: "20px 10px",
            background: "rgba(0,0,0,0.25)",
            borderRadius: "16px",
            opacity: settings.enabled ? 1 : 0.4,
            pointerEvents: settings.enabled ? "auto" : "none",
          }}
        >
          {EQ_FREQUENCIES.map((freq, idx) => {
            const gain = settings.bands[idx] || 0;
            const freqLabel = freq >= 1000 ? `${freq / 1000}kHz` : `${freq}Hz`;
            return (
              <div
                key={freq}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: "12px",
                  flex: 1,
                }}
              >
                <span style={{ fontSize: "11px", color: "var(--neon-cyan)", fontWeight: "bold" }}>
                  {gain > 0 ? `+${gain}` : gain} dB
                </span>
                <input aria-label={`Ecualizador ${freq} Hz`}
                  type="range"
                  min="-12"
                  max="12"
                  step="1"
                  value={gain}
                  onChange={(e) => handleBandChange(idx, parseInt(e.target.value))}
                  style={{
                    WebkitAppearance: "slider-vertical",
                    width: "20px",
                    height: "120px",
                    cursor: "pointer",
                    accentColor: "var(--neon-cyan)",
                  }}
                />
                <span style={{ fontSize: "12px", color: "var(--text-secondary)", fontWeight: "500" }}>
                  {freqLabel}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
