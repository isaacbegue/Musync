import React, { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { 
  Folder, FolderOpen, FolderTree, Music, ArrowUp, Check, X, 
  HardDrive, Download, Disc, ChevronRight, RefreshCw, AlertCircle
} from "lucide-react";
import { DirListing } from "../types";
import { audioEngine } from "../services/audioEngine";

interface FolderPickerModalProps {
  isOpen: boolean;
  initialPath?: string;
  onSelect: (selectedPath: string) => void;
  onClose: () => void;
}

export const FolderPickerModal: React.FC<FolderPickerModalProps> = ({
  isOpen,
  initialPath,
  onSelect,
  onClose,
}) => {
  const [currentPath, setCurrentPath] = useState<string>(initialPath || "");
  const [listing, setListing] = useState<DirListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const loadDirectory = async (targetPath?: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await invoke<DirListing>("list_directory", {
        targetPath: targetPath || null,
      });
      setListing(res);
      setCurrentPath(res.current_path);
      if (scrollRef.current) {
        scrollRef.current.scrollTop = 0;
      }
    } catch (err: any) {
      console.error("Error al listar directorio:", err);
      setError(typeof err === "string" ? err : "No se pudo acceder a esta carpeta.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      (document.activeElement as HTMLElement)?.blur();
      loadDirectory(initialPath || undefined);
    }
  }, [isOpen, initialPath]);

  if (!isOpen) return null;

  // Breadcrumbs calculation
  const breadcrumbs = (() => {
    if (!currentPath) return [];
    const parts = currentPath.split("/").filter(Boolean);
    const crumbs: { name: string; fullPath: string }[] = [];
    let acc = "";
    for (const part of parts) {
      acc += "/" + part;
      crumbs.push({ name: part, fullPath: acc });
    }
    return crumbs;
  })();

  const handleSelectFolder = (path: string) => {
    audioEngine.playUiSound("click");
    loadDirectory(path);
  };

  const handleConfirm = () => {
    if (currentPath) {
      audioEngine.playUiSound("toggle");
      onSelect(currentPath);
      onClose();
    }
  };

  const renderLocationIcon = (iconType: string) => {
    switch (iconType) {
      case "music":
        return <Music size={13} color="var(--neon-cyan)" />;
      case "download":
        return <Download size={13} color="var(--neon-purple)" />;
      case "sd":
        return <Disc size={13} color="#f59e0b" />;
      default:
        return <HardDrive size={13} color="#38bdf8" />;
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
        backgroundColor: "rgba(5, 5, 12, 0.85)",
        backdropFilter: "blur(12px)",
        WebkitBackdropFilter: "blur(12px)",
        zIndex: 10000,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "580px",
          maxHeight: "88vh",
          backgroundColor: "#12121E",
          border: "1px solid rgba(255, 255, 255, 0.12)",
          borderRadius: "16px",
          boxShadow: "0 25px 50px -12px rgba(0, 0, 0, 0.85), 0 0 25px rgba(0, 255, 255, 0.12)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: "16px 20px",
            borderBottom: "1px solid var(--border-glass)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            background: "linear-gradient(180deg, rgba(255, 255, 255, 0.04) 0%, transparent 100%)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <div
              style={{
                width: "36px",
                height: "36px",
                borderRadius: "10px",
                background: "rgba(0, 255, 255, 0.1)",
                border: "1px solid rgba(0, 255, 255, 0.25)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <FolderTree size={20} color="var(--neon-cyan)" />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: "16px", fontWeight: "700", color: "white" }}>
                Explorador de Carpetas
              </h3>
              <p style={{ margin: 0, fontSize: "11px", color: "var(--text-secondary)" }}>
                Selecciona la carpeta donde guardas tus canciones
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            style={{
              background: "transparent",
              border: "none",
              color: "var(--text-secondary)",
              cursor: "pointer",
              padding: "6px",
              borderRadius: "8px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <X size={20} />
          </button>
        </div>

        {/* Quick Locations Bar */}
        {listing?.quick_locations && listing.quick_locations.length > 0 && (
          <div
            style={{
              padding: "10px 16px",
              background: "rgba(0, 0, 0, 0.25)",
              borderBottom: "1px solid var(--border-glass)",
              display: "flex",
              alignItems: "center",
              gap: "8px",
              overflowX: "auto",
              whiteSpace: "nowrap",
            }}
          >
            <span style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "600", textTransform: "uppercase" }}>
              Accesos:
            </span>
            {listing.quick_locations.map((loc) => {
              const isActive = currentPath === loc.path;
              return (
                <button
                  key={loc.path}
                  onClick={() => handleSelectFolder(loc.path)}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "6px",
                    padding: "5px 10px",
                    borderRadius: "8px",
                    fontSize: "12px",
                    fontWeight: isActive ? "700" : "500",
                    background: isActive ? "rgba(0, 255, 255, 0.15)" : "rgba(255, 255, 255, 0.05)",
                    border: isActive ? "1px solid var(--neon-cyan)" : "1px solid var(--border-glass)",
                    color: isActive ? "var(--neon-cyan)" : "white",
                    cursor: "pointer",
                    transition: "all 0.15s ease",
                  }}
                >
                  {renderLocationIcon(loc.icon_type)}
                  <span>{loc.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Breadcrumb Path Bar */}
        <div
          style={{
            padding: "10px 16px",
            background: "rgba(10, 10, 18, 0.6)",
            borderBottom: "1px solid var(--border-glass)",
            display: "flex",
            alignItems: "center",
            gap: "8px",
          }}
        >
          {listing?.parent_path && (
            <button
              onClick={() => handleSelectFolder(listing.parent_path!)}
              title="Subir un nivel"
              style={{
                display: "flex",
                alignItems: "center",
                gap: "4px",
                padding: "5px 10px",
                background: "rgba(255, 255, 255, 0.08)",
                border: "1px solid var(--border-glass)",
                borderRadius: "6px",
                color: "white",
                fontSize: "12px",
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <ArrowUp size={13} /> Subir
            </button>
          )}

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "4px",
              overflowX: "auto",
              whiteSpace: "nowrap",
              fontSize: "12px",
              paddingBottom: "2px",
              flex: 1,
            }}
          >
            <span
              onClick={() => handleSelectFolder("/")}
              style={{
                color: "var(--text-muted)",
                cursor: "pointer",
                padding: "2px 4px",
                borderRadius: "4px",
              }}
            >
              /
            </span>
            {breadcrumbs.map((crumb, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              return (
                <React.Fragment key={crumb.fullPath}>
                  <span
                    onClick={() => !isLast && handleSelectFolder(crumb.fullPath)}
                    style={{
                      color: isLast ? "var(--neon-cyan)" : "white",
                      fontWeight: isLast ? "700" : "400",
                      cursor: isLast ? "default" : "pointer",
                      padding: "2px 6px",
                      borderRadius: "4px",
                      background: isLast ? "rgba(0, 255, 255, 0.08)" : "transparent",
                    }}
                  >
                    {crumb.name}
                  </span>
                  {!isLast && <span style={{ color: "var(--text-muted)", margin: "0 1px" }}>/</span>}
                </React.Fragment>
              );
            })}
          </div>

          <button
            onClick={() => loadDirectory(currentPath)}
            title="Recargar"
            style={{
              background: "transparent",
              border: "none",
              color: "var(--text-secondary)",
              cursor: "pointer",
              padding: "4px",
              display: "flex",
              alignItems: "center",
            }}
          >
            <RefreshCw size={14} className={loading ? "spin" : ""} />
          </button>
        </div>

        {/* Current Folder Audio Counter Banner */}
        {listing && (
          <div
            style={{
              padding: "8px 16px",
              background: listing.audio_count_here > 0 ? "rgba(0, 255, 255, 0.08)" : "rgba(255, 255, 255, 0.02)",
              borderBottom: "1px solid var(--border-glass)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <Music size={13} color={listing.audio_count_here > 0 ? "var(--neon-cyan)" : "var(--text-muted)"} />
              <span
                style={{
                  fontSize: "12px",
                  fontWeight: "600",
                  color: listing.audio_count_here > 0 ? "var(--neon-cyan)" : "var(--text-muted)",
                }}
              >
                {listing.audio_count_here > 0
                  ? `${listing.audio_count_here} canción(es) detectada(s) aquí`
                  : "Sin archivos de audio en la raíz de esta carpeta"}
              </span>
            </div>
            <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
              {listing.entries.length} subcarpeta(s)
            </span>
          </div>
        )}

        {/* Error Alert */}
        {error && (
          <div
            style={{
              padding: "10px 16px",
              background: "rgba(239, 68, 68, 0.15)",
              borderBottom: "1px solid rgba(239, 68, 68, 0.3)",
              display: "flex",
              alignItems: "center",
              gap: "8px",
              color: "#fca5a5",
              fontSize: "12px",
            }}
          >
            <AlertCircle size={16} color="#ef4444" />
            <span>{error}</span>
          </div>
        )}

        {/* Directory Listing / Folder List */}
        <div
          ref={scrollRef}
          style={{
            flex: 1,
            overflowY: "auto",
            minHeight: "220px",
            maxHeight: "360px",
            padding: "8px",
          }}
        >
          {loading ? (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                height: "200px",
                gap: "10px",
                color: "var(--text-secondary)",
              }}
            >
              <RefreshCw size={24} className="spin" color="var(--neon-cyan)" />
              <span style={{ fontSize: "13px" }}>Explorando directorio...</span>
            </div>
          ) : listing?.entries && listing.entries.length > 0 ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
              {listing.entries.map((entry) => (
                <div
                  key={entry.path}
                  onClick={() => handleSelectFolder(entry.path)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "10px 12px",
                    borderRadius: "10px",
                    background: "rgba(255, 255, 255, 0.02)",
                    border: "1px solid rgba(255, 255, 255, 0.05)",
                    cursor: "pointer",
                    transition: "all 0.12s ease",
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = "rgba(255, 255, 255, 0.07)";
                    e.currentTarget.style.borderColor = "rgba(0, 255, 255, 0.25)";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = "rgba(255, 255, 255, 0.02)";
                    e.currentTarget.style.borderColor = "rgba(255, 255, 255, 0.05)";
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
                    <Folder size={20} color="var(--neon-purple)" style={{ flexShrink: 0 }} />
                    <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                      <span
                        style={{
                          color: "white",
                          fontSize: "13px",
                          fontWeight: "600",
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {entry.name}
                      </span>
                      {entry.audio_count > 0 && (
                        <span style={{ fontSize: "11px", color: "var(--neon-cyan)", display: "flex", alignItems: "center", gap: "4px" }}>
                          <Music size={11} /> {entry.audio_count} pista(s) de audio
                        </span>
                      )}
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
                    {entry.audio_count > 0 && (
                      <span
                        style={{
                          background: "rgba(0, 255, 255, 0.12)",
                          border: "1px solid rgba(0, 255, 255, 0.25)",
                          color: "var(--neon-cyan)",
                          padding: "2px 8px",
                          borderRadius: "12px",
                          fontSize: "10px",
                          fontWeight: "700",
                        }}
                      >
                        +{entry.audio_count}
                      </span>
                    )}
                    <ChevronRight size={16} color="var(--text-muted)" />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                height: "200px",
                gap: "8px",
                color: "var(--text-muted)",
              }}
            >
              <FolderOpen size={36} strokeWidth={1.5} />
              <span style={{ fontSize: "13px" }}>Esta carpeta no contiene más subcarpetas</span>
              <span style={{ fontSize: "11px", color: "var(--text-secondary)" }}>
                Puedes seleccionar esta ubicación pulsando el botón inferior
              </span>
            </div>
          )}
        </div>

        {/* Footer / Confirm Bar */}
        <div
          style={{
            padding: "14px 20px",
            borderTop: "1px solid var(--border-glass)",
            background: "rgba(10, 10, 18, 0.95)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            flexWrap: "wrap",
          }}
        >
          <div style={{ flex: 1, minWidth: "180px" }}>
            <span style={{ fontSize: "10px", color: "var(--text-muted)", textTransform: "uppercase", fontWeight: "700" }}>
              Carpeta activa:
            </span>
            <div
              style={{
                fontSize: "12px",
                color: "white",
                fontWeight: "600",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
                marginTop: "2px",
              }}
              title={currentPath}
            >
              {currentPath || "Ninguna carpeta seleccionada"}
            </div>
          </div>

          <div style={{ display: "flex", gap: "8px" }}>
            <button
              onClick={onClose}
              style={{
                padding: "9px 16px",
                background: "rgba(255, 255, 255, 0.05)",
                border: "1px solid var(--border-glass)",
                borderRadius: "10px",
                color: "white",
                fontSize: "13px",
                cursor: "pointer",
                fontWeight: "500",
              }}
            >
              Cancelar
            </button>
            <button
              onClick={handleConfirm}
              disabled={!currentPath}
              style={{
                padding: "9px 18px",
                background: "linear-gradient(135deg, var(--neon-cyan), var(--neon-purple))",
                border: "none",
                borderRadius: "10px",
                color: "white",
                fontSize: "13px",
                fontWeight: "700",
                cursor: currentPath ? "pointer" : "not-allowed",
                opacity: currentPath ? 1 : 0.5,
                display: "flex",
                alignItems: "center",
                gap: "6px",
                boxShadow: currentPath ? "0 0 15px rgba(0, 255, 255, 0.35)" : "none",
              }}
            >
              <Check size={16} /> Seleccionar esta carpeta
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
