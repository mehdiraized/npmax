mod apps;
mod fs;
mod icons;
mod shell;

pub use apps::*;
pub use fs::*;
pub use icons::*;
pub use shell::*;

use tauri_plugin_opener::OpenerExt;

#[tauri::command]
pub fn get_app_info() -> serde_json::Value {
    serde_json::json!({
        "name": "npMax",
        "version": env!("CARGO_PKG_VERSION"),
        "description": "Cross-platform dependency and installed app update manager",
        "copyright": "© Mehdir — Mehdi Rezaei",
        "license": "MIT",
        "homepage": "https://npmax.vercel.app/",
        "repositoryUrl": "https://github.com/mehdiraized/npmax",
        "releasesUrl": "https://github.com/mehdiraized/npmax/releases",
        "issuesUrl": "https://github.com/mehdiraized/npmax/issues",
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "tauriVersion": "2",
    })
}

/// Links come from registry metadata, so anything but plain web URLs is refused
/// (`file:`, custom app schemes, … would otherwise reach the OS opener).
fn is_web_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.starts_with("https://") || lower.starts_with("http://")
}

#[tauri::command]
pub async fn open_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    if !is_web_url(&url) {
        return Err("only http(s) links can be opened".into());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::is_web_url;

    #[test]
    fn opens_only_web_urls() {
        assert!(is_web_url("https://github.com/a/b"));
        assert!(is_web_url("HTTP://example.com"));
        for url in ["file:///etc/passwd", "javascript:alert(1)", "smb://host/x", "/bin/sh", ""] {
            assert!(!is_web_url(url), "{url}");
        }
    }
}
