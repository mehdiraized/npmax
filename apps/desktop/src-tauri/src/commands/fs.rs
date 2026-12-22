use std::fs;
use std::path::Path;
use tauri_plugin_dialog::DialogExt;

/// The webview may only touch dependency manifests, never arbitrary files.
/// Keep in sync with `FILE_MAP` in packages/core/src/parsers/json-ecosystems.ts.
const MANIFESTS: [&str; 11] = [
    "composer.json",
    "package.json",
    "pubspec.yaml",
    "go.mod",
    "Cargo.toml",
    "Gemfile",
    "Podfile",
    "Package.swift",
    "libs.versions.toml",
    "build.gradle.kts",
    "build.gradle",
];

fn ensure_manifest(path: &str) -> Result<&Path, String> {
    let path = Path::new(path);
    let known = path
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| MANIFESTS.contains(&name));
    if known && path.is_absolute() {
        Ok(path)
    } else {
        Err(format!("not a supported manifest: {}", path.display()))
    }
}

#[tauri::command(async)]
pub fn fs_read(path: String) -> Result<String, String> {
    fs::read_to_string(ensure_manifest(&path)?).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn fs_write(path: String, content: String) -> Result<(), String> {
    let path = ensure_manifest(&path)?;
    if !path.is_file() {
        return Err(format!("manifest does not exist: {}", path.display()));
    }
    fs::write(path, content).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn fs_exists(path: String) -> bool {
    Path::new(&path).exists()
}

#[tauri::command(async)]
pub fn fs_readdir(path: String) -> Result<Vec<String>, String> {
    let entries = fs::read_dir(&path).map_err(|e| e.to_string())?;
    let mut names = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        if let Some(name) = entry.file_name().to_str() {
            names.push(name.to_string());
        }
    }
    Ok(names)
}

#[tauri::command]
pub async fn project_open_dialog(app: tauri::AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .blocking_pick_folder()
        .map(|p| p.to_string())
}

#[cfg(test)]
mod tests {
    use super::ensure_manifest;

    #[test]
    fn only_absolute_manifest_paths_are_reachable() {
        let dir = std::env::temp_dir();
        assert!(ensure_manifest(dir.join("package.json").to_str().unwrap()).is_ok());
        assert!(ensure_manifest(dir.join(".zshrc").to_str().unwrap()).is_err());
        assert!(ensure_manifest(dir.join("package.json/../id_rsa").to_str().unwrap()).is_err());
        assert!(ensure_manifest("package.json").is_err());
    }
}
