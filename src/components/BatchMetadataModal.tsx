import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Sparkles, X, RefreshCw, CheckCircle2, AlertCircle } from 'lucide-react';
import type { Track } from '../types';
import { isTrackDataComplete } from '../utils/trackStatus';
import './BatchMetadataModal.css';

interface BatchMetadataModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedTracks: Track[];
  onFinished: () => void;
}

interface BatchProgressPayload {
  current: number;
  total: number;
  updated: number;
  skipped_complete: number;
  track_id: number;
  track_title: string;
}

interface BatchEnrichSummary {
  total_requested: number;
  processed: number;
  updated: number;
  skipped_complete: number;
}

export function BatchMetadataModal({
  isOpen,
  onClose,
  selectedTracks,
  onFinished,
}: BatchMetadataModalProps) {
  const completeCount = selectedTracks.filter(isTrackDataComplete).length;
  const incompleteCount = selectedTracks.length - completeCount;

  const [onlyMissing, setOnlyMissing] = useState(true);
  const [isRunning, setIsRunning] = useState(false);
  const [progress, setProgress] = useState<BatchProgressPayload | null>(null);
  const [result, setResult] = useState<BatchEnrichSummary | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setIsRunning(false);
      setProgress(null);
      setResult(null);
      setErrorMessage(null);
      setOnlyMissing(incompleteCount > 0);
    }
  }, [isOpen, incompleteCount]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    if (isOpen && isRunning) {
      void listen<BatchProgressPayload>('batch_enrich_progress', (event) => {
        setProgress(event.payload);
      }).then((fn) => {
        unlisten = fn;
      });
    }
    return () => {
      if (unlisten) unlisten();
    };
  }, [isOpen, isRunning]);

  if (!isOpen) return null;

  const targetCount = onlyMissing ? incompleteCount : selectedTracks.length;

  const handleStart = async () => {
    if (isRunning) return;
    setIsRunning(true);
    setErrorMessage(null);
    setResult(null);

    try {
      const summary = await invoke<BatchEnrichSummary>('enrich_tracks_batch', {
        trackIds: selectedTracks.map((t) => t.id),
        onlyMissing,
      });
      setResult(summary);
      onFinished();
    } catch (error) {
      setErrorMessage(String(error));
    } finally {
      setIsRunning(false);
    }
  };

  const handleClose = () => {
    if (isRunning) return;
    onClose();
  };

  const progressPercent = progress && progress.total > 0
    ? Math.round((progress.current / progress.total) * 100)
    : 0;

  return (
    <div className="batch-meta-overlay" onClick={handleClose}>
      <div
        className="batch-meta-dialog"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-labelledby="batch-meta-title"
      >
        <div className="batch-meta-header">
          <h3 id="batch-meta-title">
            <Sparkles size={20} color="var(--neon-cyan)" />
            Búsqueda de Datos en Lote
          </h3>
          <button
            className="batch-meta-close"
            onClick={handleClose}
            disabled={isRunning}
            aria-label="Cerrar ventana"
          >
            <X size={18} />
          </button>
        </div>

        {/* Stats card */}
        <div className="batch-meta-stats">
          <div className="batch-stat-card total">
            <span className="batch-stat-value">{selectedTracks.length}</span>
            <span className="batch-stat-label">Seleccionadas</span>
          </div>
          <div className="batch-stat-card incomplete">
            <span className="batch-stat-value">{incompleteCount}</span>
            <span className="batch-stat-label">Faltan datos</span>
          </div>
          <div className="batch-stat-card complete">
            <span className="batch-stat-value">{completeCount}</span>
            <span className="batch-stat-label">Completas</span>
          </div>
        </div>

        {/* Configuration step (before starting) */}
        {!isRunning && !result && (
          <>
            {completeCount > 0 && incompleteCount > 0 ? (
              <label className="batch-meta-option">
                <input
                  type="checkbox"
                  checked={onlyMissing}
                  onChange={(e) => setOnlyMissing(e.target.checked)}
                />
                <div className="batch-meta-option-text">
                  <strong>Aplicar sólo a canciones que faltan datos</strong>
                  <span>
                    Omitirá las {completeCount} canciones que ya tienen portada, álbum, año y género completos.
                  </span>
                </div>
              </label>
            ) : completeCount === selectedTracks.length ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '12px 14px',
                  background: 'rgba(52, 211, 153, 0.1)',
                  border: '1px solid rgba(52, 211, 153, 0.3)',
                  borderRadius: '12px',
                  fontSize: '13px',
                }}
              >
                <CheckCircle2 size={20} color="#34d399" style={{ flexShrink: 0 }} />
                <span>
                  Todas las {selectedTracks.length} canciones seleccionadas ya tienen sus datos completos. Puedes volver a buscar para actualizar información adicional.
                </span>
              </div>
            ) : (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '12px 14px',
                  background: 'rgba(251, 191, 36, 0.1)',
                  border: '1px solid rgba(251, 191, 36, 0.3)',
                  borderRadius: '12px',
                  fontSize: '13px',
                }}
              >
                <AlertCircle size={20} color="#fbbf24" style={{ flexShrink: 0 }} />
                <span>
                  Las {selectedTracks.length} canciones seleccionadas tienen datos pendientes (portada, álbum, año o género).
                </span>
              </div>
            )}

            <p style={{ margin: 0, fontSize: '12px', color: 'var(--text-secondary)', lineHeight: '1.4' }}>
              Musync buscará coincidencias exactas en catálogos oficiales para descargar carátulas en alta resolución, completar metadatos faltantes y sincronizar letras. Los datos existentes no se sobrescribirán de forma destructiva.
            </p>

            {errorMessage && (
              <div style={{ color: '#f87171', fontSize: '13px' }}>
                {errorMessage}
              </div>
            )}
          </>
        )}

        {/* Progress display */}
        {isRunning && (
          <div className="batch-meta-progress-box">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '13px', fontWeight: 600 }}>
                {progress
                  ? `Buscando (${progress.current} de ${progress.total})…`
                  : 'Preparando búsqueda…'}
              </span>
              <span style={{ fontSize: '12px', color: 'var(--neon-cyan)', fontWeight: 700 }}>
                {progressPercent}%
              </span>
            </div>

            <div className="batch-meta-progress-bar">
              <div
                className="batch-meta-progress-fill"
                style={{ width: `${progressPercent}%` }}
              />
            </div>

            {progress?.track_title && (
              <div className="batch-meta-current-track">
                Pista: <strong>{progress.track_title}</strong>
              </div>
            )}

            <div className="batch-meta-live-counts">
              <span>Actualizadas: <strong>{progress?.updated ?? 0}</strong></span>
              {onlyMissing && completeCount > 0 && (
                <span>Omitidas por estar completas: <strong>{completeCount}</strong></span>
              )}
            </div>
          </div>
        )}

        {/* Result display */}
        {result && (
          <div className="batch-meta-result-box">
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px', color: '#34d399', fontWeight: 600 }}>
              <CheckCircle2 size={18} /> Búsqueda finalizada
            </div>
            <div>• <strong>{result.updated}</strong> canciones actualizadas con portada y datos.</div>
            <div>• <strong>{result.processed - result.updated}</strong> canciones se mantuvieron sin cambios.</div>
            {result.skipped_complete > 0 && (
              <div>• <strong>{result.skipped_complete}</strong> canciones omitidas porque ya estaban completas.</div>
            )}
          </div>
        )}

        {/* Footer actions */}
        <div className="batch-meta-actions">
          {!isRunning && !result && (
            <>
              <button className="btn-glass" onClick={handleClose}>
                Cancelar
              </button>
              <button
                className="btn-primary-action"
                onClick={handleStart}
                disabled={targetCount === 0}
              >
                <Sparkles size={15} />
                Iniciar búsqueda ({targetCount})
              </button>
            </>
          )}

          {isRunning && (
            <button className="btn-glass" disabled style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <RefreshCw size={14} className="spin" /> Procesando…
            </button>
          )}

          {result && (
            <button className="btn-primary-action" onClick={handleClose}>
              Cerrar
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
