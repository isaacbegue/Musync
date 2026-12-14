//! Standalone regression using the already-built glob, tauri-utils and
//! serde_json crates. This does not instantiate a WebView or issue requests.
//! Compile with rustc --test, --extern for those three cached .rlib files and
//! -L dependency=src-tauri/target/debug/deps. No Cargo dependency changes.

use glob::{MatchOptions, Pattern};
use std::{fs, path::{Path, PathBuf}};

fn options() -> MatchOptions {
    MatchOptions { case_sensitive: true, require_literal_separator: true, require_literal_leading_dot: false }
}

// Tauri 2.11.5 scope/fs.rs canonicalizes an existing path, evaluates forbidden
// patterns first, and only then evaluates allowed patterns. Reproduce that
// ordering with the actual glob matcher to check deny wins over a dialog grant.
fn allowed_after_dialog(path: &Path, grants: &[Pattern], deny: &[Pattern]) -> bool {
    let canonical = fs::canonicalize(path).unwrap();
    if deny.iter().any(|pattern| pattern.matches_path_with(&canonical, options())) { return false; }
    grants.iter().any(|pattern| pattern.matches_path_with(&canonical, options()))
}

fn selected_directory_grant(directory: &Path) -> Pattern {
    let path = fs::canonicalize(directory).unwrap().join("**");
    Pattern::new(path.to_str().unwrap()).unwrap()
}

fn fixture() -> PathBuf {
    let root = std::env::temp_dir().join(format!("musync-asset-deny-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
    fs::create_dir_all(&root).unwrap();
    root
}

#[test]
fn actual_tauri_configuration_accepts_permanent_asset_denial() {
    let config: tauri_utils::config::Config = serde_json::from_str(include_str!("../src-tauri/tauri.conf.json")).unwrap();
    assert!(!config.app.security.asset_protocol.enable);
    match config.app.security.asset_protocol.scope {
        tauri_utils::config::FsScope::Scope { allow, deny, require_literal_leading_dot } => {
            assert!(allow.is_empty());
            assert!(deny.contains(&PathBuf::from("**")));
            assert!(deny.contains(&PathBuf::from("/**")));
            assert_eq!(require_literal_leading_dot, Some(false));
        }
        _ => panic!("Empty allowed paths alone can be expanded by the dialog plugin"),
    }
}

#[test]
fn global_denial_wins_over_dialog_grants_for_regular_and_hidden_files() {
    let root = fixture();
    fs::create_dir_all(root.join("selected/.hidden")).unwrap();
    let cases = [root.join("selected/song.mp3"), root.join("selected/.secret"), root.join("selected/.hidden/song.wav")];
    for path in &cases { fs::write(path, b"synthetic test content").unwrap(); }
    let grants = [selected_directory_grant(&root.join("selected"))];
    let deny = [Pattern::new("**").unwrap(), Pattern::new("/**").unwrap()];
    for path in &cases {
        assert!(allowed_after_dialog(path, &grants, &[]), "The simulated dialog must grant {path:?} before denial");
        assert!(!allowed_after_dialog(path, &grants, &deny), "Global deny must block {path:?}");
    }
    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn global_denial_wins_after_canonicalizing_a_selected_symlink_directory() {
    let root = fixture();
    fs::create_dir_all(root.join("actual/.private")).unwrap();
    fs::write(root.join("actual/.private/song.wav"), b"synthetic test content").unwrap();
    std::os::unix::fs::symlink(root.join("actual"), root.join("selected-alias")).unwrap();
    let path = root.join("selected-alias/.private/song.wav");
    let grants = [selected_directory_grant(&root.join("selected-alias"))];
    let deny = [Pattern::new("**").unwrap(), Pattern::new("/**").unwrap()];
    assert!(allowed_after_dialog(&path, &grants, &[]));
    assert!(!allowed_after_dialog(&path, &grants, &deny));
    fs::remove_dir_all(root).unwrap();
}
