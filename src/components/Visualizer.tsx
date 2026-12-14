import React, { useEffect, useRef, useState, useMemo } from "react";
import { audioEngine } from "../services/audioEngine";
import { parseLrc } from "../services/lyrics";
import { LrcLine, Track } from "../types";
import { X, Maximize2, Minimize2, Play, Pause, SkipForward, SkipBack, Image as ImageIcon, ChevronDown } from "lucide-react";
import { getCoverUrl, handleCoverError } from "../utils/covers";

export type VisualizerCoverMode = 'foreground' | 'center' | 'corner' | 'background' | 'none';

const coverModes: { id: VisualizerCoverMode; label: string }[] = [
  { id: 'foreground', label: 'Portada frontal nítida' },
  { id: 'center', label: 'Centro difuminado' },
  { id: 'corner', label: 'Esquina' },
  { id: 'background', label: 'Fondo completo difuminado' },
  { id: 'none', label: 'Ocultar portada' },
];

interface VisualizerProps {
  currentTrack: Track | null;
  isPlaying: boolean;
  progress: number;
  onPlayPause: () => void;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
}

export const Visualizer: React.FC<VisualizerProps> = ({
  currentTrack,
  isPlaying,
  progress,
  onPlayPause,
  onNext,
  onPrev,
  onClose,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const coverButtonRef = useRef<HTMLButtonElement>(null);
  const lyricsContainerRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [coverMode, setCoverMode] = useState<VisualizerCoverMode>(() => {
    const saved = localStorage.getItem("musync_visualizer_cover_mode");
    return coverModes.find(mode => mode.id === saved)?.id ?? 'center';
  });
  const [isCoverMenuOpen, setIsCoverMenuOpen] = useState(false);

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    closeButtonRef.current?.focus();
    return () => { if (previousFocus?.isConnected) previousFocus.focus(); };
  }, []);

  const handleSetCoverMode = (mode: VisualizerCoverMode) => {
    setCoverMode(mode);
    localStorage.setItem("musync_visualizer_cover_mode", mode);
    setIsCoverMenuOpen(false);
    coverButtonRef.current?.focus();
    audioEngine.playUiSound("tab");
  };

  // Parse LRC Lyrics
  const parsedLyrics = useMemo<LrcLine[]>(() => parseLrc(currentTrack?.lyrics ?? null), [currentTrack?.lyrics]);

  // Find active line index
  const activeLyricIndex = useMemo(() => {
    if (parsedLyrics.length === 0) return -1;
    let idx = -1;
    for (let i = 0; i < parsedLyrics.length; i++) {
      if (progress >= parsedLyrics[i].time) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [parsedLyrics, progress]);

  // Auto-scroll lyrics to keep active line centered
  useEffect(() => {
    if (activeLyricIndex >= 0 && lyricsContainerRef.current) {
      const container = lyricsContainerRef.current;
      const activeEl = container.children[activeLyricIndex] as HTMLElement;
      if (activeEl) {
        const targetScroll = activeEl.offsetTop - container.clientHeight / 2 + activeEl.clientHeight / 2;
        container.scrollTo({ top: targetScroll, behavior: "smooth" });
      }
    }
  }, [activeLyricIndex, coverMode]);

  // 60 FPS Canvas Animation Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let animId: number;
    const particles: Array<{ x: number; y: number; size: number; speedY: number; speedX: number; hue: number }> = [];

    // Initialize 40 particles
    for (let i = 0; i < 40; i++) {
      particles.push({
        x: Math.random() * window.innerWidth,
        y: Math.random() * window.innerHeight,
        size: Math.random() * 3 + 1,
        speedX: (Math.random() - 0.5) * 1.5,
        speedY: -Math.random() * 2 - 0.5,
        hue: Math.random() > 0.5 ? 180 : 280,
      });
    }

    const reducedMotion = localStorage.getItem('animations') === 'false' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const render = () => {
      if (document.hidden) { animId = requestAnimationFrame(render); return; }
      if (canvas.width !== window.innerWidth) canvas.width = window.innerWidth;
      if (canvas.height !== window.innerHeight) canvas.height = window.innerHeight;

      const analyser = audioEngine.getAnalyser();
      const bufferLength = analyser ? analyser.frequencyBinCount : 128;
      const freqData = audioEngine.getFrequencyData() ?? new Uint8Array(bufferLength);
      const timeData = new Uint8Array(bufferLength);

      if (isPlaying && (analyser || audioEngine.isNative())) {
        if (analyser) analyser.getByteTimeDomainData(timeData); else timeData.fill(128);
      } else {
        // Subtle simulated resting wave when paused
        for (let i = 0; i < bufferLength; i++) {
          freqData[i] = Math.sin(Date.now() * 0.002 + i * 0.1) * 20 + 25;
          timeData[i] = 128;
        }
      }

      // Compute bass intensity for central pulsating glow
      let bassSum = 0;
      for (let i = 0; i < 8; i++) {
        bassSum += freqData[i];
      }
      const bassAvg = bassSum / 8; // 0 to 255
      const pulseScale = 1 + (bassAvg / 255) * 0.4;

      // Dark background with dynamic gradient
      ctx.fillStyle = "rgba(5, 5, 12, 0.85)";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Central Pulsating Neon Orb / Glow
      const centerX = canvas.width / 2;
      const centerY = canvas.height / 2;
      const orbRadius = (canvas.height * 0.22) * pulseScale;

      const orbGrad = ctx.createRadialGradient(centerX, centerY, 10, centerX, centerY, orbRadius);
      orbGrad.addColorStop(0, `rgba(0, 255, 255, ${0.15 * (bassAvg / 255 + 0.2)})`);
      orbGrad.addColorStop(0.5, `rgba(178, 0, 255, ${0.12 * (bassAvg / 255 + 0.1)})`);
      orbGrad.addColorStop(1, "transparent");

      ctx.beginPath();
      ctx.arc(centerX, centerY, orbRadius, 0, Math.PI * 2);
      ctx.fillStyle = orbGrad;
      ctx.fill();

      // Floating Neon Particles
      particles.forEach((p) => {
        p.x += p.speedX;
        p.y += p.speedY * (1 + bassAvg / 180);
        if (p.y < 0) p.y = canvas.height;
        if (p.x < 0) p.x = canvas.width;
        if (p.x > canvas.width) p.x = 0;

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (1 + (bassAvg / 255) * 0.5), 0, Math.PI * 2);
        ctx.fillStyle = `hsla(${p.hue}, 100%, 70%, 0.6)`;
        ctx.shadowBlur = 10;
        ctx.shadowColor = `hsla(${p.hue}, 100%, 50%, 0.8)`;
        ctx.fill();
        ctx.shadowBlur = 0;
      });

      // Bottom Mirror Spectrum Wave
      const numBars = 64;
      const barWidth = canvas.width / numBars;

      for (let i = 0; i < numBars; i++) {
        const bin = Math.floor((i / numBars) * (bufferLength / 2));
        const val = freqData[bin] || 0;
        const barHeight = (val / 255) * (canvas.height * 0.35);

        const x = i * barWidth;
        const y = canvas.height - barHeight;

        const grad = ctx.createLinearGradient(0, y, 0, canvas.height);
        grad.addColorStop(0, "rgba(0, 255, 255, 0.8)");
        grad.addColorStop(0.5, "rgba(178, 0, 255, 0.6)");
        grad.addColorStop(1, "rgba(0, 102, 255, 0.2)");

        ctx.fillStyle = grad;
        ctx.fillRect(x + 1, y, barWidth - 2, barHeight);

        // Mirror bar at the top (subtle)
        ctx.fillStyle = "rgba(0, 255, 255, 0.15)";
        ctx.fillRect(x + 1, 0, barWidth - 2, barHeight * 0.25);
      }

      // Smooth abstract wave through the center
      ctx.beginPath();
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(0, 255, 255, 0.7)";
      ctx.shadowBlur = 15;
      ctx.shadowColor = "#0ff";

      const sliceWidth = canvas.width / bufferLength;
      let waveX = 0;

      for (let i = 0; i < bufferLength; i++) {
        const v = timeData[i] / 128.0;
        const waveY = (v * (canvas.height / 6)) + (canvas.height * 0.42);

        if (i === 0) {
          ctx.moveTo(waveX, waveY);
        } else {
          ctx.lineTo(waveX, waveY);
        }
        waveX += sliceWidth;
      }
      ctx.stroke();
      ctx.shadowBlur = 0;

      if (!reducedMotion) animId = requestAnimationFrame(render);
    };

    render();

    return () => {
      cancelAnimationFrame(animId);
    };
  }, [isPlaying]);

  return (
    <div
      ref={modalRef}
      className={`visualizer-modal ${isFullscreen ? "fullscreen" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label="Visualizador y letras"
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); onClose(); }
        if (event.key !== 'Tab') return;
        const controls = Array.from(modalRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]') ?? []).filter(control => control.getClientRects().length > 0);
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 999,
        display: "flex",
        flexDirection: "column",
        background: "rgba(5, 5, 10, 0.95)",
        backdropFilter: "blur(25px)",
      }}
    >
      {/* Fullscreen Blurred Ambient Background Mode */}
      {coverMode === 'background' && currentTrack?.cover_path && (
        <div style={{ position: "absolute", inset: 0, zIndex: 0, overflow: "hidden", pointerEvents: "none" }}>
          <img 
            src={getCoverUrl(currentTrack.cover_path)} 
            onError={(e) => handleCoverError(e, currentTrack.cover_path)}
            alt="" 
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              filter: "blur(50px) brightness(0.35) saturate(1.4)",
              transform: "scale(1.18)",
              transition: "all 0.6s ease",
            }}
          />
          <div style={{ position: "absolute", inset: 0, background: "radial-gradient(circle at center, rgba(10,10,25,0.45) 0%, rgba(5,5,12,0.88) 100%)" }} />
        </div>
      )}

      {/* Central Blurred Pulsing Cover Mode */}
      {coverMode === 'center' && currentTrack?.cover_path && (
        <div 
          style={{ 
            position: "absolute", 
            top: "50%", 
            left: "50%", 
            transform: "translate(-50%, -50%)", 
            zIndex: 2, 
            pointerEvents: "none",
            opacity: 0.35,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            transition: "all 0.6s ease",
          }}
        >
          <img 
            src={getCoverUrl(currentTrack.cover_path)} 
            onError={(e) => handleCoverError(e, currentTrack.cover_path)}
            alt="" 
            style={{
              width: "320px",
              height: "320px",
              borderRadius: "50%",
              objectFit: "cover",
              filter: "blur(16px) contrast(1.1)",
              boxShadow: "0 0 90px var(--neon-cyan), 0 0 130px var(--neon-purple)",
            }}
          />
        </div>
      )}

      {/* Background Canvas Visualizer */}
      <canvas
        ref={canvasRef}
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: "100%",
          height: "100%",
          zIndex: 1,
        }}
      />

      {/* Top Floating Controls */}
      <div
        className="visualizer-header"
        style={{
          position: "relative",
          zIndex: 10,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: "24px 32px",
        }}
      >
        <div className="visualizer-track-details">
          <h2 style={{ margin: 0, fontSize: "24px", color: "white", textShadow: "0 0 10px rgba(0,255,255,0.5)" }}>
            {currentTrack?.title || "Sin pista"}
          </h2>
          <p style={{ margin: "4px 0 0", color: "var(--neon-cyan)", fontSize: "15px" }}>
            {currentTrack?.artist} • {currentTrack?.album || "Desconocido"}
          </p>
        </div>

        <div className="visualizer-actions" style={{ display: "flex", gap: "12px", alignItems: "center" }}>
          {/* Cover Mode Selector */}
          <div className="visualizer-cover-selector" style={{ position: "relative" }}>
            <button
              ref={coverButtonRef}
              onClick={() => setIsCoverMenuOpen(!isCoverMenuOpen)}
              style={{
                background: "var(--bg-glass)",
                border: "1px solid var(--border-glass)",
                color: "white",
                padding: "8px 14px",
                borderRadius: "8px",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                gap: "8px",
                fontSize: "13px",
              }}
              title="Opciones de portada"
              aria-label="Opciones de portada"
              aria-expanded={isCoverMenuOpen}
            >
              <ImageIcon size={16} color="var(--neon-cyan)" />
              <span>
                {coverMode === 'foreground' && 'Portada: Nítida'}
                {coverMode === 'center' && 'Portada: Centro'}
                {coverMode === 'corner' && 'Portada: Esquina'}
                {coverMode === 'background' && 'Portada: Fondo'}
                {coverMode === 'none' && 'Portada: Oculta'}
              </span>
              <ChevronDown size={14} style={{ opacity: 0.7 }} />
            </button>

            {isCoverMenuOpen && (
              <div
                style={{
                  position: "absolute",
                  top: "100%",
                  right: 0,
                  marginTop: "8px",
                  background: "rgba(18, 18, 30, 0.95)",
                  backdropFilter: "blur(16px)",
                  border: "1px solid var(--border-glass)",
                  borderRadius: "10px",
                  padding: "6px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "4px",
                  zIndex: 100,
                  minWidth: "220px",
                  boxShadow: "0 8px 30px rgba(0, 0, 0, 0.6)",
                }}
              >
                {coverModes.map(mode => (
                  <button key={mode.id} className="visualizer-cover-option" type="button"
                    aria-pressed={coverMode === mode.id} onClick={() => handleSetCoverMode(mode.id)}>
                    {mode.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            onClick={() => setIsFullscreen(!isFullscreen)}
            aria-label={isFullscreen ? "Salir de pantalla completa" : "Pantalla completa"}
            style={{
              background: "var(--bg-glass)",
              border: "1px solid var(--border-glass)",
              color: "white",
              padding: "8px 12px",
              borderRadius: "8px",
              cursor: "pointer",
            }}
          >
            {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
          </button>
          <button
            ref={closeButtonRef}
            onClick={onClose}
            aria-label="Cerrar visualizador"
            style={{
              background: "rgba(255, 0, 100, 0.2)",
              border: "1px solid rgba(255, 0, 100, 0.4)",
              color: "white",
              padding: "8px 12px",
              borderRadius: "8px",
              cursor: "pointer",
            }}
          >
            <X size={20} />
          </button>
        </div>
      </div>

      {/* Center Synced Lyrics Overlay */}
      <div
        className={`visualizer-lyrics ${coverMode === 'foreground' && currentTrack?.cover_path ? 'has-foreground-cover' : ''}`}
        style={{
          position: "relative",
          zIndex: 10,
          flex: 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          padding: "0 40px",
        }}
      >
        {coverMode === 'foreground' && currentTrack?.cover_path && (
          <figure className="visualizer-foreground-cover">
            <img src={getCoverUrl(currentTrack.cover_path)}
              onError={event => handleCoverError(event, currentTrack.cover_path)}
              alt={`Portada de ${currentTrack.album || currentTrack.title || 'la canción'}`} />
          </figure>
        )}
        {parsedLyrics.length > 0 ? (
          <div
            ref={lyricsContainerRef}
            className="lyrics-scroll-box"
            style={{
              width: "100%",
              maxWidth: "800px",
              height: "60vh",
              overflowY: "auto",
              textAlign: "center",
              scrollbarWidth: "none",
              paddingTop: "20vh",
              paddingBottom: "25vh",
            }}
          >
            {parsedLyrics.map((line, idx) => {
              const isActive = idx === activeLyricIndex;
              const isPast = idx < activeLyricIndex;
              return (
                <p
                  key={idx}
                  style={{
                    fontSize: isActive ? "26px" : "18px",
                    fontWeight: isActive ? "bold" : "normal",
                    color: isActive ? "#ffffff" : isPast ? "rgba(255, 255, 255, 0.4)" : "rgba(255, 255, 255, 0.6)",
                    textShadow: isActive ? "0 0 20px var(--neon-cyan), 0 0 35px var(--neon-purple)" : "none",
                    transform: isActive ? "scale(1.08)" : "scale(1.0)",
                    transition: "all 0.35s cubic-bezier(0.4, 0, 0.2, 1)",
                    width: "92%",
                    margin: "18px auto",
                    overflowWrap: "anywhere",
                    cursor: "pointer",
                  }}
                  onClick={() => audioEngine.seek(line.time)}
                >
                  {line.text}
                </p>
              );
            })}
          </div>
        ) : (
          <div style={{ textAlign: "center", color: "var(--text-secondary)" }}>
            <p style={{ fontSize: "18px" }}>Sin letras sincronizadas disponibles para esta pista.</p>
            <p style={{ fontSize: "14px", opacity: 0.7 }}>Usa el botón "Buscar Letras" en la biblioteca para intentar extraerlas automáticamente.</p>
          </div>
        )}
      </div>

      {/* Corner Blurred Cover Widget Mode */}
      {coverMode === 'corner' && currentTrack?.cover_path && (
        <div 
          style={{ 
            position: "absolute", 
            bottom: "95px", 
            left: "32px", 
            zIndex: 15, 
            display: "flex", 
            alignItems: "center", 
            gap: "14px",
            background: "rgba(18, 18, 30, 0.75)",
            backdropFilter: "blur(18px)",
            border: "1px solid rgba(0, 255, 255, 0.25)",
            borderRadius: "16px",
            padding: "10px 14px",
            boxShadow: "0 8px 32px rgba(0, 0, 0, 0.6), 0 0 15px rgba(0, 255, 255, 0.1)",
            maxWidth: "320px",
            pointerEvents: "auto",
            transition: "all 0.35s ease",
          }}
        >
          <div style={{ width: "60px", height: "60px", borderRadius: "10px", overflow: "hidden", flexShrink: 0, position: "relative" }}>
            <img 
              src={getCoverUrl(currentTrack.cover_path)} 
              onError={(e) => handleCoverError(e, currentTrack.cover_path)}
              alt="cover" 
              style={{ width: "100%", height: "100%", objectFit: "cover", filter: "blur(2px) contrast(1.1)" }}
            />
          </div>
          <div style={{ overflow: "hidden" }}>
            <div style={{ color: "white", fontWeight: 600, fontSize: "14px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {currentTrack.title || "Sin título"}
            </div>
            <div style={{ color: "var(--neon-cyan)", fontSize: "12px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {currentTrack.artist || "Artista desconocido"}
            </div>
            <div style={{ color: "var(--text-secondary)", fontSize: "11px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {currentTrack.album || "Álbum desconocido"}
            </div>
          </div>
        </div>
      )}

      {/* Bottom Floating Music Controls */}
      <div
        className="visualizer-playback-controls"
        style={{
          position: "relative",
          zIndex: 10,
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          gap: "24px",
          padding: "24px",
          background: "linear-gradient(to top, rgba(0,0,0,0.8), transparent)",
        }}
      >
        <button onClick={onPrev} aria-label="Anterior" className="control-btn" style={{ color: "white" }}>
          <SkipBack size={24} />
        </button>
        <button
          onClick={onPlayPause}
          aria-label={isPlaying ? "Pausar" : "Reproducir"}
          style={{
            width: "56px",
            height: "56px",
            borderRadius: "50%",
            background: "linear-gradient(135deg, var(--neon-cyan), var(--neon-purple))",
            border: "none",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "black",
            cursor: "pointer",
            boxShadow: "0 0 25px rgba(0, 255, 255, 0.5)",
          }}
        >
          {isPlaying ? <Pause size={28} /> : <Play size={28} style={{ marginLeft: "4px" }} />}
        </button>
        <button onClick={onNext} aria-label="Siguiente" className="control-btn" style={{ color: "white" }}>
          <SkipForward size={24} />
        </button>
      </div>
    </div>
  );
};
