use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct DirEntryInfo {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub audio_count: usize,
    pub has_subdirs: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct QuickLocation {
    pub label: String,
    pub path: String,
    pub icon_type: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct DirListing {
    pub current_path: String,
    pub parent_path: Option<String>,
    pub entries: Vec<DirEntryInfo>,
    pub audio_count_here: usize,
    pub quick_locations: Vec<QuickLocation>,
}

use crate::scanner::is_audio_file;

#[tauri::command]
pub fn list_directory(target_path: Option<String>) -> Result<DirListing, String> {
    // Determine target path
    let path_str = match target_path {
        Some(ref p) if !p.trim().is_empty() => p.trim().to_string(),
        _ => {
            #[cfg(target_os = "android")]
            {
                if Path::new("/storage/emulated/0/Music").exists() {
                    "/storage/emulated/0/Music".to_string()
                } else if Path::new("/storage/emulated/0").exists() {
                    "/storage/emulated/0".to_string()
                } else {
                    "/storage".to_string()
                }
            }
            #[cfg(not(target_os = "android"))]
            {
                default_home_path()
            }
        }
    };

    let cur_path = Path::new(&path_str);
    if !cur_path.is_dir() {
        return Err(format!("'{}' no es un directorio válido", path_str));
    }

    let mut entries = Vec::new();
    let mut audio_count_here = 0;

    {
        let read_dir = fs::read_dir(cur_path)
            .map_err(|e| format!("No se puede leer {}: {e}", cur_path.display()))?;
        for entry in read_dir.filter_map(|e| e.ok()) {
            let p = entry.path();
            let file_name = entry.file_name().to_string_lossy().into_owned();

            // Ignore hidden directories and files (starting with '.')
            if file_name.starts_with('.') {
                continue;
            }

            if p.is_dir() {
                let mut audio_count = 0;
                let mut has_subdirs = false;
                if let Ok(sub_read) = fs::read_dir(&p) {
                    for sub_entry in sub_read.filter_map(|e| e.ok()) {
                        let sub_p = sub_entry.path();
                        if sub_p.is_file() && is_audio_file(&sub_p) {
                            audio_count += 1;
                        } else if sub_p.is_dir()
                            && !sub_entry.file_name().to_string_lossy().starts_with('.')
                        {
                            has_subdirs = true;
                        }
                    }
                }

                entries.push(DirEntryInfo {
                    name: file_name,
                    path: p.to_string_lossy().into_owned(),
                    is_dir: true,
                    audio_count,
                    has_subdirs,
                });
            } else if p.is_file() && is_audio_file(&p) {
                audio_count_here += 1;
            }
        }
    }

    // Sort folders alphabetically (case-insensitive)
    entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    // Parent path
    let parent_path = cur_path.parent().map(|p| p.to_string_lossy().into_owned());

    // Quick locations
    let mut quick_locations = Vec::new();

    #[cfg(target_os = "android")]
    {
        if Path::new("/storage/emulated/0").exists() {
            quick_locations.push(QuickLocation {
                label: "Almacenamiento".to_string(),
                path: "/storage/emulated/0".to_string(),
                icon_type: "storage".to_string(),
            });
        }
        if Path::new("/storage/emulated/0/Music").exists() {
            quick_locations.push(QuickLocation {
                label: "Música".to_string(),
                path: "/storage/emulated/0/Music".to_string(),
                icon_type: "music".to_string(),
            });
        }
        if Path::new("/storage/emulated/0/Download").exists() {
            quick_locations.push(QuickLocation {
                label: "Descargas".to_string(),
                path: "/storage/emulated/0/Download".to_string(),
                icon_type: "download".to_string(),
            });
        }
        if let Ok(storage_dir) = fs::read_dir("/storage") {
            for entry in storage_dir.filter_map(|e| e.ok()) {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name != "emulated" && name != "self" && entry.path().is_dir() {
                    quick_locations.push(QuickLocation {
                        label: format!("SD ({})", name),
                        path: entry.path().to_string_lossy().into_owned(),
                        icon_type: "sd".to_string(),
                    });
                }
            }
        }
    }

    #[cfg(not(target_os = "android"))]
    {
        if Path::new("/mnt/datos/Música").exists() {
            quick_locations.push(QuickLocation {
                label: "Datos / Música".to_string(),
                path: "/mnt/datos/Música".to_string(),
                icon_type: "music".to_string(),
            });
        }
        let home = std::env::var("USERPROFILE")
            .or_else(|_| std::env::var("HOME"))
            .unwrap_or_else(|_| ".".into());
        for (label, folder, icon) in [
            ("Música", "Music", "music"),
            ("Música", "Música", "music"),
            ("Descargas", "Downloads", "download"),
            ("Descargas", "Descargas", "download"),
        ] {
            let candidate = Path::new(&home).join(folder);
            if candidate.is_dir() {
                quick_locations.push(QuickLocation {
                    label: label.into(),
                    path: candidate.to_string_lossy().into_owned(),
                    icon_type: icon.into(),
                });
            }
        }
        quick_locations.push(QuickLocation {
            label: "Carpeta personal".into(),
            path: home,
            icon_type: "storage".into(),
        });
        #[cfg(target_os = "windows")]
        for letter in b'A'..=b'Z' {
            let drive = format!("{}:\\", letter as char);
            if Path::new(&drive).is_dir() {
                quick_locations.push(QuickLocation {
                    label: drive.clone(),
                    path: drive,
                    icon_type: "storage".into(),
                });
            }
        }
    }

    Ok(DirListing {
        current_path: cur_path.to_string_lossy().into_owned(),
        parent_path,
        entries,
        audio_count_here,
        quick_locations,
    })
}

#[cfg(not(target_os = "android"))]
fn default_home_path() -> String {
    if Path::new("/mnt/datos/Música").is_dir() {
        return "/mnt/datos/Música".into();
    }
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    for name in ["Music", "Música"] {
        let candidate = Path::new(&home).join(name);
        if candidate.is_dir() {
            return candidate.to_string_lossy().into_owned();
        }
    }
    home
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn invalid_folder_is_an_error_not_a_silent_fallback() {
        assert!(list_directory(Some("/musync-nonexistent-folder".into())).is_err());
    }
}
