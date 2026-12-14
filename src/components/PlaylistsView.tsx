import React, { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Playlist, Track } from "../types";
import { ListMusic, Plus, Play, Trash2, ChevronRight, Music, Image as ImageIcon } from "lucide-react";
import { audioEngine } from "../services/audioEngine";
import { getCoverUrl, handleCoverError } from "../utils/covers";

interface PlaylistsViewProps {
  onPlayTrack: (track: Track, tracksInView?: Track[]) => void;
  onSetQueue: (tracks: Track[]) => void;
}

export const PlaylistsView: React.FC<PlaylistsViewProps> = ({ onPlayTrack, onSetQueue }) => {
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [activePlaylist, setActivePlaylist] = useState<Playlist | null>(null);
  const [playlistTracks, setPlaylistTracks] = useState<Track[]>([]);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [loading, setLoading] = useState(false);

  const loadPlaylists = async () => {
    try {
      const list = await invoke<Playlist[]>("get_playlists");
      setPlaylists(list);
    } catch (e) {
      console.error(e);
    }
  };

  const loadPlaylistTracks = async (playlist: Playlist) => {
    setLoading(true);
    try {
      const tracks = await invoke<Track[]>("get_playlist_tracks", { playlistId: playlist.id });
      setPlaylistTracks(tracks);
      setActivePlaylist(playlist);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPlaylists();
  }, []);

  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlaylistName.trim()) return;
    try {
      await invoke("create_playlist", { name: newPlaylistName.trim() });
      setNewPlaylistName("");
      setShowCreateModal(false);
      loadPlaylists();
      audioEngine.playUiSound("click");
    } catch (e) {
      console.error(e);
    }
  };

  const handleDeletePlaylist = async (id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm("¿Seguro que deseas eliminar esta lista de reproducción?")) return;
    try {
      await invoke("delete_playlist", { id });
      if (activePlaylist?.id === id) {
        setActivePlaylist(null);
      }
      loadPlaylists();
      audioEngine.playUiSound("toggle");
    } catch (e) {
      console.error(e);
    }
  };

  const handleRemoveTrack = async (trackId: number, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!activePlaylist) return;
    try {
      await invoke("remove_from_playlist", { playlistId: activePlaylist.id, trackId });
      loadPlaylistTracks(activePlaylist);
      loadPlaylists();
      audioEngine.playUiSound("click");
    } catch (e) {
      console.error(e);
    }
  };

  const handlePlayAll = () => {
    if (playlistTracks.length > 0) {
      onSetQueue(playlistTracks);
      onPlayTrack(playlistTracks[0], playlistTracks);
      audioEngine.playUiSound("click");
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", gap: "16px" }}>
      {/* Header bar */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        {activePlaylist ? (
          <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "16px" }}>
            <span
              style={{ cursor: "pointer", color: "var(--neon-cyan)", fontWeight: "bold" }}
              onClick={() => setActivePlaylist(null)}
            >
              Listas de Reproducción
            </span>
            <ChevronRight size={16} color="var(--text-secondary)" />
            <span style={{ color: "white" }}>{activePlaylist.name}</span>
          </div>
        ) : (
          <h3 style={{ margin: 0, color: "var(--text-primary)" }}>Tus Listas de Reproducción</h3>
        )}

        <div style={{ display: "flex", gap: "12px" }}>
          {activePlaylist && playlistTracks.length > 0 && (
            <button
              onClick={handlePlayAll}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                background: "linear-gradient(135deg, var(--neon-cyan), var(--neon-blue))",
                color: "black",
                border: "none",
                padding: "8px 16px",
                borderRadius: "10px",
                fontWeight: "bold",
                cursor: "pointer",
              }}
            >
              <Play size={16} fill="black" /> Reproducir Todo
            </button>
          )}
          <button
            onClick={() => setShowCreateModal(true)}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              background: "var(--neon-purple)",
              color: "white",
              border: "none",
              padding: "8px 16px",
              borderRadius: "10px",
              fontWeight: "bold",
              cursor: "pointer",
            }}
          >
            <Plus size={16} /> Nueva Lista
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      {activePlaylist ? (
        <div style={{ flex: 1, overflowY: "auto" }}>
          {loading ? (
            <p style={{ color: "var(--text-secondary)" }}>Cargando pistas...</p>
          ) : playlistTracks.length === 0 ? (
            <div
              style={{
                textAlign: "center",
                padding: "40px",
                color: "var(--text-secondary)",
                background: "var(--bg-glass)",
                borderRadius: "12px",
              }}
            >
              <ListMusic size={48} style={{ opacity: 0.4, marginBottom: "12px" }} />
              <p style={{ fontSize: "16px" }}>Esta lista está vacía.</p>
              <p style={{ fontSize: "13px", opacity: 0.7 }}>
                Agrega canciones desde la Biblioteca musical haciendo click en el menú de tres puntos (⋮) de cualquier canción.
              </p>
            </div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left" }}>
              <thead>
                <tr style={{ color: "var(--text-secondary)", borderBottom: "1px solid var(--border-glass)" }}>
                  <th style={{ padding: "12px", width: "40px" }}>#</th>
                  <th style={{ padding: "12px", width: "50px" }}></th>
                  <th style={{ padding: "12px" }}>Título</th>
                  <th style={{ padding: "12px" }}>Artista</th>
                  <th style={{ padding: "12px" }}>Álbum</th>
                  <th style={{ padding: "12px", width: "40px" }}></th>
                </tr>
              </thead>
              <tbody>
                {playlistTracks.map((track, i) => (
                  <tr
                    key={track.id}
                    onClick={() => onPlayTrack(track, playlistTracks)}
                    style={{
                      cursor: "pointer",
                      borderBottom: "1px solid rgba(255,255,255,0.02)",
                    }}
                    className="track-row"
                  >
                    <td style={{ padding: "12px", color: "var(--text-secondary)" }}>{i + 1}</td>
                    <td style={{ padding: "12px" }}>
                      <div className="cover-art-cell">
                        {track.cover_path ? (
                          <img 
                            src={getCoverUrl(track.cover_path)} 
                            onError={(e) => handleCoverError(e, track.cover_path)} 
                            alt="cover" 
                          />
                        ) : (
                          <ImageIcon size={16} color="var(--text-secondary)" />
                        )}
                      </div>
                    </td>
                    <td style={{ padding: "12px", fontWeight: "bold" }}>{track.title || track.path.split("/").pop()}</td>
                    <td style={{ padding: "12px", color: "var(--text-secondary)" }}>{track.artist || "Desconocido"}</td>
                    <td style={{ padding: "12px", color: "var(--text-secondary)" }}>{track.album || "Desconocido"}</td>
                    <td style={{ padding: "12px", textAlign: "center" }}>
                      <button
                        onClick={(e) => handleRemoveTrack(track.id, e)}
                        style={{ background: "transparent", border: "none", color: "var(--text-secondary)", cursor: "pointer" }}
                        title="Quitar de esta lista"
                      >
                        <Trash2 size={16} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div style={{ flex: 1, overflowY: "auto" }}>
          {playlists.length === 0 ? (
            <div
              style={{
                textAlign: "center",
                padding: "50px",
                color: "var(--text-secondary)",
                background: "var(--bg-glass)",
                borderRadius: "16px",
              }}
            >
              <ListMusic size={56} style={{ opacity: 0.3, marginBottom: "16px" }} />
              <p style={{ fontSize: "18px", color: "white", marginBottom: "8px" }}>No tienes listas de reproducción todavía</p>
              <p style={{ fontSize: "14px", maxWidth: "400px", margin: "0 auto 20px" }}>
                Crea tu primera lista para organizar tus canciones favoritas y tenerlas listas para reproducir en cualquier momento.
              </p>
              <button
                onClick={() => setShowCreateModal(true)}
                style={{
                  background: "var(--neon-purple)",
                  color: "white",
                  border: "none",
                  padding: "10px 20px",
                  borderRadius: "10px",
                  fontWeight: "bold",
                  cursor: "pointer",
                }}
              >
                Crear Mi Primera Lista
              </button>
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: "16px" }}>
              {playlists.map((pl) => (
                <div
                  key={pl.id}
                  onClick={() => loadPlaylistTracks(pl)}
                  style={{
                    background: "var(--bg-glass)",
                    borderRadius: "14px",
                    padding: "20px",
                    border: "1px solid var(--border-glass)",
                    cursor: "pointer",
                    transition: "all 0.2s ease",
                    display: "flex",
                    flexDirection: "column",
                    gap: "12px",
                  }}
                  className="card-hover"
                >
                  <div
                    style={{
                      width: "100%",
                      aspectRatio: "1/1",
                      borderRadius: "10px",
                      background: "linear-gradient(135deg, rgba(0,255,255,0.2), rgba(178,0,255,0.3))",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      border: "1px solid var(--border-glass)",
                    }}
                  >
                    <Music size={40} color="var(--neon-cyan)" />
                  </div>
                  <div>
                    <h4 style={{ margin: "0 0 4px 0", fontSize: "16px", color: "white" }}>{pl.name}</h4>
                    <p style={{ margin: 0, fontSize: "12px", color: "var(--text-secondary)" }}>
                      {pl.track_count} {pl.track_count === 1 ? "canción" : "canciones"}
                    </p>
                  </div>
                  <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "auto" }}>
                    <button
                      onClick={async (e) => {
                        e.stopPropagation();
                        const newName = prompt("Nuevo nombre para la lista:", pl.name);
                        if (newName && newName.trim() && newName.trim() !== pl.name) {
                          try {
                            await invoke("rename_playlist", { id: pl.id, name: newName.trim() });
                            loadPlaylists();
                            audioEngine.playUiSound("click");
                          } catch (err) {
                            console.error(err);
                          }
                        }
                      }}
                      style={{ background: "transparent", border: "none", color: "var(--neon-cyan)", cursor: "pointer", padding: "4px" }}
                      title="Renombrar lista"
                    >
                      ✏️
                    </button>
                    <button
                      onClick={(e) => handleDeletePlaylist(pl.id, e)}
                      style={{ background: "transparent", border: "none", color: "rgba(255,255,255,0.4)", cursor: "pointer", padding: "4px" }}
                      title="Eliminar lista"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Modal: Crear Nueva Lista */}
      {showCreateModal && (
        <div
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: "rgba(0, 0, 0, 0.7)",
            backdropFilter: "blur(10px)",
            zIndex: 1100,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
          onClick={() => setShowCreateModal(false)}
        >
          <div
            style={{
              width: "360px",
              background: "var(--bg-panel)",
              borderRadius: "16px",
              padding: "24px",
              border: "1px solid var(--border-glass)",
              boxShadow: "0 10px 40px rgba(0,0,0,0.8)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: "0 0 16px 0", color: "white" }}>Nueva Lista de Reproducción</h3>
            <form onSubmit={handleCreatePlaylist}>
              <input
                type="text"
                placeholder="Nombre de la lista..."
                value={newPlaylistName}
                onChange={(e) => setNewPlaylistName(e.target.value)}
                autoFocus
                style={{
                  width: "100%",
                  padding: "10px 14px",
                  background: "rgba(0,0,0,0.4)",
                  border: "1px solid var(--border-glass)",
                  borderRadius: "8px",
                  color: "white",
                  outline: "none",
                  marginBottom: "20px",
                }}
              />
              <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px" }}>
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  style={{
                    background: "transparent",
                    border: "1px solid var(--border-glass)",
                    color: "white",
                    padding: "8px 16px",
                    borderRadius: "8px",
                    cursor: "pointer",
                  }}
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  style={{
                    background: "var(--neon-purple)",
                    border: "none",
                    color: "white",
                    padding: "8px 16px",
                    borderRadius: "8px",
                    fontWeight: "bold",
                    cursor: "pointer",
                  }}
                >
                  Crear
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
