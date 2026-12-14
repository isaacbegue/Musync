use rodio::{Decoder, OutputStream, Sink};
use std::fs::File;
use std::io::BufReader;
use std::sync::mpsc::{self, Sender};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

pub enum AudioCommand {
    Play(String),
    Pause,
    Resume,
    SetVolume(f32),
    Seek(Duration),
}

pub struct AudioState {
    pub sender: Sender<AudioCommand>,
}

#[derive(Clone, serde::Serialize)]
struct ProgressPayload {
    position: u64,
}

pub fn init_audio_thread(_app: AppHandle) -> Sender<AudioCommand> {
    let (tx, rx) = mpsc::channel::<AudioCommand>();

    #[cfg(not(target_os = "android"))]
    {
        let app = _app;
        thread::spawn(move || {
            let Ok((_stream, stream_handle)) = OutputStream::try_default() else {
                eprintln!("[Musync Audio] Rodio backend no disponible en este entorno");
                return;
            };
            let Ok(mut sink) = Sink::try_new(&stream_handle) else {
                eprintln!("[Musync Audio] No se pudo crear el Sink de audio");
                return;
            };

            loop {
                // Process pending commands without blocking
                while let Ok(cmd) = rx.try_recv() {
                    match cmd {
                        AudioCommand::Play(path) => {
                            if let Ok(file) = File::open(path) {
                                let reader = BufReader::new(file);
                                if let Ok(source) = Decoder::new(reader) {
                                    sink.stop();
                                    if let Ok(new_sink) = Sink::try_new(&stream_handle) {
                                        sink = new_sink;
                                        sink.append(source);
                                        sink.play();
                                    }
                                }
                            }
                        }
                        AudioCommand::Pause => {
                            sink.pause();
                        }
                        AudioCommand::Resume => {
                            sink.play();
                        }
                        AudioCommand::SetVolume(volume) => {
                            sink.set_volume(volume);
                        }
                        AudioCommand::Seek(pos) => {
                            let _ = sink.try_seek(pos);
                        }
                    }
                }

                // Emit progress
                if !sink.is_paused() && !sink.empty() {
                    let pos = sink.get_pos().as_secs();
                    let _ = app.emit("audio_progress", ProgressPayload { position: pos });
                }

                thread::sleep(Duration::from_millis(500));
            }
        });
    }

    #[cfg(target_os = "android")]
    {
        // En Android, el Web Audio Engine nativo dentro de WebView maneja la reproducción,
        // EQ y efectos sin depender de Rodio / cpal en hilos nativos de Rust.
        drop(rx);
    }

    tx
}

#[tauri::command]
pub fn play_audio(state: State<'_, AudioState>, path: String) -> Result<(), String> {
    state.sender.send(AudioCommand::Play(path)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pause_audio(state: State<'_, AudioState>) -> Result<(), String> {
    state.sender.send(AudioCommand::Pause).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn resume_audio(state: State<'_, AudioState>) -> Result<(), String> {
    state.sender.send(AudioCommand::Resume).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_volume(state: State<'_, AudioState>, volume: f32) -> Result<(), String> {
    state.sender.send(AudioCommand::SetVolume(volume)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn seek_audio(state: State<'_, AudioState>, seconds: u64) -> Result<(), String> {
    state.sender.send(AudioCommand::Seek(Duration::from_secs(seconds))).map_err(|e| e.to_string())
}
