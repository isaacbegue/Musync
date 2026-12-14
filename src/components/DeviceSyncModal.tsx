import React, { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { DeviceInfo, Track } from "../types";
import { Smartphone, Check, RefreshCw, ArrowRight, Trash2, X, AlertCircle } from "lucide-react";
import { MetadataConflictList, resolutionFor, type MetadataConflict, type MetadataSyncReport, type DeviceSyncReport } from "./MetadataSyncPanel";
import { audioEngine } from "../services/audioEngine";

interface DeviceSyncModalProps {
  device: DeviceInfo | null;
  selectedTracks: Track[];
  onClose: () => void;
  onRefreshLibrary: () => void;
}

interface DeviceTransferProgress {
  current_track: number;
  total_tracks: number;
  track_title: string;
  bytes_copied: number;
  bytes_total: number;
  track_percent: number;
  overall_percent: number;
  phase: "scanning" | "transferring" | "reconciling" | "done";
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
}

export const DeviceSyncModal: React.FC<DeviceSyncModalProps> = ({
  device,
  selectedTracks,
  onClose,
  onRefreshLibrary,
}) => {
  const [metadataReport, setMetadataReport] = useState<MetadataSyncReport | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [progressText, setProgressText] = useState("");
  const [progressPercent, setProgressPercent] = useState(0);
  const [transferProgress, setTransferProgress] = useState<DeviceTransferProgress | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    let unlistenSync: (() => void) | undefined;
    let unlistenTransfer: (() => void) | undefined;
    let unlistenValidation: (() => void) | undefined;

    listen<{ current: number; total: number; filename: string }>(
      "device_sync_progress",
      (event) => {
        const { current, total, filename } = event.payload;
        setProgressText(`Pista ${current}/${total}: ${filename}`);
        setProgressPercent(Math.round((current / total) * 100));
      }
    )
      .then((fn) => {
        unlistenSync = fn;
      })
      .catch(() => {});

    listen<{
      current: number;
      total: number;
      track_title: string;
      percent: number;
      phase: string;
      synced_count: number;
    }>("device_validation_progress", (event) => {
      const { current, total, track_title, percent, phase } = event.payload;
      if (phase === "scanning") {
        setProgressText(track_title);
      } else if (phase === "validating") {
        setProgressText(`Pista ${current}/${total}: ${track_title}`);
        setProgressPercent(Math.round(percent));
      } else if (phase === "completed") {
        setProgressText("Validación completada");
        setProgressPercent(100);
      }
    })
      .then((fn) => {
        unlistenValidation = fn;
      })
      .catch(() => {});

    listen<DeviceTransferProgress>(
      "device_transfer_progress",
      (event) => {
        setTransferProgress(event.payload);
        if (event.payload.phase === "transferring") {
          setProgressText(
            `Pista ${event.payload.current_track}/${event.payload.total_tracks}: ${event.payload.track_title}`
          );
          setProgressPercent(Math.round(event.payload.overall_percent));
        } else if (event.payload.phase === "reconciling") {
          setProgressText(`Metadatos: ${event.payload.track_title}`);
          setProgressPercent(Math.round(event.payload.overall_percent));
        } else if (event.payload.phase === "scanning") {
          setProgressText("Escaneando canciones en el dispositivo...");
        } else if (event.payload.phase === "done") {
          setProgressText("Transferencia finalizada");
          setProgressPercent(100);
        }
      }
    )
      .then((fn) => {
        unlistenTransfer = fn;
      })
      .catch(() => {});

    return () => {
      if (unlistenSync) unlistenSync();
      if (unlistenTransfer) unlistenTransfer();
      if (unlistenValidation) unlistenValidation();
    };
  }, []);

  const handleVerifyDeviceSync = async () => {
    if (!device) return;
    setSyncing(true);
    setTransferProgress(null);
    setProgressPercent(0);
    setProgressText("Escaneando archivos en el dispositivo...");
    try {
      const syncedIds = await invoke<number[]>("check_device_synced_tracks", { devicePath: device.path });
      setStatusMessage(`Validación completada: ${syncedIds.length} canciones coinciden exactamente con el dispositivo y se registraron como sincronizadas.`);
      onRefreshLibrary();
      audioEngine.playUiSound("toggle");
    } catch (e: any) {
      setStatusMessage(`Error al escanear: ${e}`);
    } finally {
      setSyncing(false);
      setProgressText("");
      setTransferProgress(null);
    }
  };

  const handleSyncSelected = async () => {
    if (!device) return;
    if (selectedTracks.length === 0) {
      alert("Selecciona al menos una canción de la tabla para sincronizar.");
      return;
    }

    setSyncing(true);
    setProgressPercent(0);
    setTransferProgress(null);
    setProgressText(`Preparando transferencia de ${selectedTracks.length} pista(s) a ${device.name}...`);
    try {
      const trackIds = selectedTracks.map((t) => t.id);
      const result = await invoke<DeviceSyncReport>("sync_tracks_to_device", {
        trackIds,
        devicePath: device.path,
      });
      const synced = result.track_ids;
      setMetadataReport(result.metadata);
      if (synced.length > 0) {
        setStatusMessage(`${result.copied ?? synced.length} canciones copiadas; ${result.skipped ?? 0} omitidas por estar ya sincronizadas con ${device.name}.`);
        audioEngine.playUiSound("toggle");
      } else {
        setStatusMessage(`No se pudo transferir ninguna canción a ${device.name}. Revisa que el almacenamiento del móvil esté accesible.`);
      }
      onRefreshLibrary();
    } catch (e: any) {
      setStatusMessage(`Error durante la sincronización: ${e}`);
    } finally {
      setSyncing(false);
      setProgressText("");
      setProgressPercent(0);
      setTransferProgress(null);
    }
  };

  const handleMetadataSync = async (conflict?: MetadataConflict, choice?: 'local' | 'remote') => {
    if (!device) return;
    setSyncing(true);
    setTransferProgress(null);
    setProgressText('Intercambiando datos, letras y portadas…');
    try {
      const result = await invoke<DeviceSyncReport>('synchronize_device_metadata', {
        devicePath: device.path, trackIds: conflict ? [conflict.track_id] : null,
        resolutions: conflict && choice ? [resolutionFor(conflict, choice)] : [],
      });
      setMetadataReport(previous => conflict && previous ? {
        ...result.metadata, updated: previous.updated + result.metadata.updated, covers: previous.covers + result.metadata.covers,
        conflicts: [...previous.conflicts.filter(item => item.key !== conflict.key), ...result.metadata.conflicts],
      } : result.metadata);
      setStatusMessage(`Se revisaron ${result.track_ids.length} canciones presentes en el dispositivo. En el móvil, vuelve a analizar la biblioteca para recibir los cambios.`);
      onRefreshLibrary();
    } catch (error) { setStatusMessage(String(error)); }
    finally { setSyncing(false); setProgressText(''); setTransferProgress(null); }
  };

  const handleRemoveSelectedFromDevice = async () => {
    if (!device) return;
    if (selectedTracks.length === 0) {
      alert("Selecciona al menos una canción para quitar del dispositivo.");
      return;
    }

    if (!confirm(`¿Eliminar ${selectedTracks.length} canción(es) del almacenamiento del móvil?`)) return;

    setSyncing(true);
    setProgressText("Eliminando del dispositivo...");
    try {
      for (const track of selectedTracks) {
        await invoke("delete_from_device", {
          trackPath: track.path,
          devicePath: device.path,
        });
      }
      setStatusMessage("Pistas eliminadas del dispositivo.");
      onRefreshLibrary();
      audioEngine.playUiSound("click");
    } catch (e: any) {
      setStatusMessage(`Error al eliminar: ${e}`);
      onRefreshLibrary();
    } finally {
      setSyncing(false);
      setProgressText("");
    }
  };

  const handleDeleteLocal = async () => {
    if (selectedTracks.length === 0) {
      alert("Selecciona al menos una canción para borrar de la PC.");
      return;
    }

    if (!confirm(`¡PELIGRO! ¿Deseas borrar definitivamente estas ${selectedTracks.length} canciones de tu disco duro y de Musync?`)) {
      return;
    }

    setSyncing(true);
    try {
      for (const track of selectedTracks) {
        await invoke("delete_local_track", {
          trackId: track.id,
          trackPath: track.path,
        });
      }
      setStatusMessage("Canciones eliminadas de la PC.");
      onRefreshLibrary();
      audioEngine.playUiSound("click");
      onClose();
    } catch (e: any) {
      setStatusMessage(`Error al borrar: ${e}`);
    } finally {
      setSyncing(false);
    }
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
      <div
        style={{
          width: "90%",
          maxWidth: "540px",
          maxHeight: "calc(100dvh - 24px)",
          overflowY: "auto",
          overflowX: "hidden",
          background: "var(--bg-panel)",
          borderRadius: "20px",
          border: "1px solid var(--border-glass)",
          padding: "28px",
          boxShadow: "0 20px 50px rgba(0,0,0,0.8)",
          color: "white",
        }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="device-sync-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "20px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <Smartphone size={24} color="var(--neon-cyan)" />
            <h3 id="device-sync-title" style={{ margin: 0, fontSize: "20px" }}>Sincronización Móvil</h3>
          </div>
          <button
            onClick={onClose}
            aria-label="Cerrar sincronización"
            style={{ background: "transparent", border: "none", color: "var(--text-secondary)", cursor: "pointer" }}
          >
            <X size={20} />
          </button>
        </div>

        {device ? (
          <div>
            <div
              style={{
                background: "rgba(0, 255, 255, 0.08)",
                border: "1px solid var(--neon-cyan)",
                borderRadius: "12px",
                padding: "16px",
                marginBottom: "20px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: "12px",
              }}
            >
              <div style={{ flex: "1 1 190px", minWidth: 0 }}>
                <div style={{ fontWeight: "bold", fontSize: "16px", color: "white", overflowWrap: "anywhere" }}>{device.name}</div>
                <div style={{ fontSize: "12px", color: "var(--text-secondary)", fontFamily: "monospace", overflowWrap: "anywhere" }}>
                  {device.path}
                </div>
              </div>
              <button
                onClick={handleVerifyDeviceSync}
                disabled={syncing}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  background: "var(--bg-panel)",
                  border: "1px solid var(--border-glass)",
                  color: "white",
                  padding: "8px 12px",
                  borderRadius: "8px",
                  cursor: "pointer",
                  fontSize: "12px",
                  maxWidth: "100%",
                }}
              >
                <RefreshCw size={14} className={syncing ? "spin" : ""} /> Validar sincronización
              </button>
            </div>

            <div style={{ marginBottom: "20px" }}>
              <p style={{ margin: "0 0 10px 0", fontSize: "14px", color: "var(--text-secondary)" }}>
                Pistas seleccionadas: <strong>{selectedTracks.length}</strong>
              </p>
              {selectedTracks.length > 0 && (
                <div
                  style={{
                    maxHeight: "120px",
                    overflowY: "auto",
                    background: "rgba(0,0,0,0.3)",
                    padding: "8px 12px",
                    borderRadius: "8px",
                    fontSize: "12px",
                    color: "var(--text-secondary)",
                  }}
                >
                  {selectedTracks.slice(0, 5).map((t) => (
                    <div key={t.id} style={{ display: "flex", alignItems: "center", gap: "6px", margin: "4px 0" }}>
                      {t.synced ? <Check size={14} color="var(--neon-cyan)" /> : <span style={{ width: "14px" }}>•</span>}
                      <span style={{ color: "white" }}>{t.title || t.path.split("/").pop()}</span>
                    </div>
                  ))}
                  {selectedTracks.length > 5 && <div>y {selectedTracks.length - 5} más...</div>}
                </div>
              )}
            </div>

            {syncing && (
              <div
                style={{
                  margin: "16px 0 16px 0",
                  padding: "14px 16px",
                  borderRadius: "12px",
                  background: "rgba(10, 15, 25, 0.8)",
                  border: "1px solid rgba(0, 255, 255, 0.3)",
                  boxShadow: "0 0 20px rgba(0, 255, 255, 0.12)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    fontSize: "13px",
                    color: "white",
                    marginBottom: "8px",
                  }}
                >
                  <span
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      color: "var(--neon-cyan)",
                      fontWeight: 600,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      maxWidth: "75%",
                    }}
                    title={transferProgress?.track_title || progressText}
                  >
                    <RefreshCw size={14} className="spin" style={{ flexShrink: 0 }} />
                    {transferProgress?.phase === "transferring" ? (
                      <span>
                        Pista {transferProgress.current_track}/{transferProgress.total_tracks}:{" "}
                        <span style={{ color: "white" }}>{transferProgress.track_title}</span>
                      </span>
                    ) : transferProgress?.phase === "reconciling" ? (
                      <span>
                        Datos y portada:{" "}
                        <span style={{ color: "white" }}>{transferProgress.track_title}</span>
                      </span>
                    ) : (
                      progressText || "Iniciando transferencia..."
                    )}
                  </span>
                  <span
                    style={{
                      fontWeight: "bold",
                      fontSize: "12px",
                      color: "var(--neon-cyan)",
                      background: "rgba(0, 255, 255, 0.15)",
                      padding: "2px 8px",
                      borderRadius: "6px",
                      border: "1px solid rgba(0, 255, 255, 0.3)",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {Math.round(transferProgress?.overall_percent ?? progressPercent)}% Total
                  </span>
                </div>

                <div
                  style={{
                    width: "100%",
                    height: "10px",
                    background: "rgba(255, 255, 255, 0.08)",
                    borderRadius: "5px",
                    overflow: "hidden",
                    border: "1px solid rgba(255, 255, 255, 0.1)",
                    marginBottom:
                      transferProgress?.phase === "transferring" && transferProgress.bytes_total > 0
                        ? "10px"
                        : "0",
                  }}
                >
                  <div
                    style={{
                      width: `${Math.max(transferProgress?.overall_percent ?? progressPercent, 2)}%`,
                      height: "100%",
                      background: "linear-gradient(90deg, var(--neon-cyan), #d946ef)",
                      boxShadow: "0 0 12px var(--neon-cyan)",
                      borderRadius: "5px",
                      transition: "width 0.2s ease-out",
                    }}
                  />
                </div>

                {transferProgress?.phase === "transferring" && transferProgress.bytes_total > 0 && (
                  <div>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        fontSize: "11px",
                        color: "var(--text-secondary)",
                        marginBottom: "4px",
                      }}
                    >
                      <span>
                        Copiando: {formatBytes(transferProgress.bytes_copied)} /{" "}
                        {formatBytes(transferProgress.bytes_total)}
                      </span>
                      <span style={{ color: "var(--neon-cyan)", fontWeight: 500 }}>
                        {Math.round(transferProgress.track_percent)}%
                      </span>
                    </div>
                    <div
                      style={{
                        width: "100%",
                        height: "6px",
                        background: "rgba(255, 255, 255, 0.06)",
                        borderRadius: "3px",
                        overflow: "hidden",
                      }}
                    >
                      <div
                        style={{
                          width: `${Math.max(transferProgress.track_percent, 1)}%`,
                          height: "100%",
                          background: "var(--neon-cyan)",
                          boxShadow: "0 0 8px var(--neon-cyan)",
                          borderRadius: "3px",
                          transition: "width 0.1s linear",
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {statusMessage && (
              <div
                style={{
                  padding: "10px 14px",
                  borderRadius: "8px",
                  background: "rgba(0, 255, 255, 0.1)",
                  border: "1px solid var(--neon-cyan)",
                  color: "white",
                  fontSize: "13px",
                  marginBottom: "20px",
                }}
              >
                {statusMessage}
              </div>
            )}

            <MetadataConflictList report={metadataReport} busy={syncing} onResolve={handleMetadataSync} localLabel="PC" remoteLabel="dispositivo"/>
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              <button className="btn-glass" disabled={syncing} onClick={() => handleMetadataSync()} style={{ minHeight: 44, whiteSpace: 'normal' }}><RefreshCw size={16}/> Sincronizar datos y portadas</button>
              <button
                onClick={handleSyncSelected}
                disabled={syncing || selectedTracks.length === 0}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "8px",
                  padding: "12px",
                  borderRadius: "10px",
                  background: "linear-gradient(135deg, var(--neon-cyan), var(--neon-blue))",
                  color: "black",
                  border: "none",
                  fontWeight: "bold",
                  cursor: "pointer",
                }}
              >
                <ArrowRight size={18} /> Pasar Seleccionadas al Dispositivo
              </button>

              <button
                onClick={handleRemoveSelectedFromDevice}
                disabled={syncing || selectedTracks.length === 0}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "8px",
                  padding: "10px",
                  borderRadius: "10px",
                  background: "var(--bg-glass)",
                  color: "var(--neon-pink)",
                  border: "1px solid var(--neon-pink)",
                  cursor: "pointer",
                  fontSize: "13px",
                }}
              >
                <Trash2 size={16} /> Quitar Seleccionadas del Dispositivo
              </button>

              <button
                onClick={handleDeleteLocal}
                disabled={syncing || selectedTracks.length === 0}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "8px",
                  padding: "10px",
                  borderRadius: "10px",
                  background: "rgba(255, 0, 50, 0.15)",
                  color: "#ff6b6b",
                  border: "1px solid rgba(255, 0, 50, 0.4)",
                  cursor: "pointer",
                  fontSize: "13px",
                  marginTop: "8px",
                }}
              >
                <AlertCircle size={16} /> Borrar Seleccionadas de la PC
              </button>
            </div>
          </div>
        ) : (
          <div style={{ textAlign: "center", padding: "30px", color: "var(--text-secondary)" }}>
            <Smartphone size={48} style={{ opacity: 0.4, marginBottom: "12px" }} />
            <p>No se ha seleccionado ningún dispositivo móvil activo.</p>
            <p style={{ fontSize: "13px" }}>Conecta tu teléfono vía cable USB (modo transferencia MTP) y selecciónalo en la pestaña "Dispositivos".</p>
          </div>
        )}
      </div>
    </div>
  );
};
