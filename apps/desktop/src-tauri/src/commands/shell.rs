use serde::Serialize;
use std::ffi::{OsStr, OsString};
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;
use tokio::time::timeout;

#[derive(Serialize)]
pub struct ExecResult {
    pub stdout: String,
    pub stderr: String,
    pub code: i32,
}

/// Exact command lines the webview may run. Matching arguments too matters: `npm exec`,
/// `cargo run`, … would turn any script injection into arbitrary code execution.
fn is_allowed(cmd: &str, args: &[&str]) -> bool {
    matches!(
        (cmd, args),
        (
            "npm" | "yarn" | "pnpm" | "composer" | "bundle" | "pod",
            ["install"]
        ) | ("flutter", ["pub", "get"])
            | ("go", ["mod", "tidy"])
            | ("cargo", ["fetch"])
            | ("swift", ["package", "resolve"])
            | ("brew", ["outdated", "--json=v2", "--greedy"])
            | ("system_profiler", ["SPApplicationsDataType", "-json"])
    )
}

#[tauri::command]
pub async fn shell_exec(
    cmd: String,
    args: Vec<String>,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<ExecResult, String> {
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    if !is_allowed(&cmd, &args) {
        return Err(format!("command not allowlisted: {cmd}"));
    }
    run_tool(&cmd, &args, cwd.as_deref(), timeout_ms.unwrap_or(30_000)).await
}

/// PATH for child processes. Packaged Unix apps start with a minimal PATH, so add the
/// usual toolchain locations. Windows GUI apps already inherit the user's PATH.
fn search_path() -> OsString {
    let current = std::env::var_os("PATH").unwrap_or_default();
    if cfg!(windows) {
        return current;
    }
    let home = PathBuf::from(std::env::var_os("HOME").unwrap_or_default());
    let extra = [
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/opt/homebrew/bin"),
        home.join(".cargo/bin"),
        home.join(".local/bin"),
    ];
    std::env::join_paths(extra.into_iter().chain(std::env::split_paths(&current)))
        .unwrap_or(current)
}

/// Windows only finds `.exe` by bare name, but npm, yarn, pnpm, composer, flutter, …
/// are `.cmd`/`.bat` shims, so they have to be resolved explicitly.
fn find_with_extension(cmd: &str, path: &OsStr, extensions: &[&str]) -> Option<PathBuf> {
    std::env::split_paths(path)
        .flat_map(|dir| {
            extensions
                .iter()
                .map(move |ext| dir.join(format!("{cmd}.{ext}")))
        })
        .find(|candidate| candidate.is_file())
}

/// Run a tool chosen by our own code; webview input must go through `shell_exec`.
pub(crate) async fn run_tool(
    cmd: &str,
    args: &[&str],
    cwd: Option<&str>,
    timeout_ms: u64,
) -> Result<ExecResult, String> {
    let path = search_path();
    let program = if cfg!(windows) {
        find_with_extension(cmd, &path, &["exe", "cmd", "bat"])
    } else {
        None
    }
    .unwrap_or_else(|| cmd.into());

    let mut command = Command::new(program);
    command
        .args(args)
        .env("PATH", path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // Dropping the future on timeout must not leave the process running.
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

    if let Some(dir) = cwd {
        command.current_dir(dir);
    }

    let output = timeout(Duration::from_millis(timeout_ms), command.output())
        .await
        .map_err(|_| "command timed out".to_string())?
        .map_err(|e| e.to_string())?;

    Ok(ExecResult {
        stdout: String::from_utf8_lossy(&output.stdout).to_string(),
        stderr: String::from_utf8_lossy(&output.stderr).to_string(),
        code: output.status.code().unwrap_or(1),
    })
}

fn extract_version(tool: &str, raw: &str) -> String {
    let first = raw.lines().next().unwrap_or(raw).trim();
    let re_num = |s: &str| -> Option<String> {
        let bytes = s.as_bytes();
        let mut start = None;
        for (i, b) in bytes.iter().enumerate() {
            if b.is_ascii_digit() {
                start = Some(i);
                break;
            }
        }
        let start = start?;
        let slice = &s[start..];
        let end = slice
            .find(|c: char| !(c.is_ascii_digit() || c == '.'))
            .unwrap_or(slice.len());
        let ver = &slice[..end];
        if ver.contains('.') {
            Some(ver.to_string())
        } else {
            None
        }
    };

    match tool {
        "composer" => {
            // "Composer version 2.10.2 2026-..."
            first
                .split_whitespace()
                .find(|p| p.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false))
                .map(|s| s.to_string())
                .or_else(|| re_num(first))
                .unwrap_or_else(|| first.to_string())
        }
        "swift" => {
            // "Apple Swift version 6.3.3 (swiftlang-...)"
            if let Some(idx) = first.to_lowercase().find("swift version") {
                let after = &first[idx + "swift version".len()..];
                re_num(after).unwrap_or_else(|| first.to_string())
            } else {
                re_num(first).unwrap_or_else(|| first.to_string())
            }
        }
        "pod" | "cocoapods" => re_num(first).unwrap_or_else(|| first.to_string()),
        "cargo" => {
            // "cargo 1.97.1 (....)"
            first
                .split_whitespace()
                .nth(1)
                .map(|s| s.to_string())
                .or_else(|| re_num(first))
                .unwrap_or_else(|| first.to_string())
        }
        "go" => {
            // "go version go1.22.0 darwin/arm64"
            if let Some(idx) = first.find("go1") {
                re_num(&first[idx + 2..]).unwrap_or_else(|| first.to_string())
            } else {
                re_num(first).unwrap_or_else(|| first.to_string())
            }
        }
        "flutter" => {
            // "Flutter 3.x.x • channel ..."
            first
                .split_whitespace()
                .nth(1)
                .map(|s| s.to_string())
                .or_else(|| re_num(first))
                .unwrap_or_else(|| first.to_string())
        }
        "bundle" | "bundler" => re_num(first).unwrap_or_else(|| first.to_string()),
        "gradle" => {
            // Multi-line: "Gradle 8.x"
            if let Some(line) = raw.lines().find(|l| l.to_lowercase().contains("gradle ")) {
                re_num(line).unwrap_or_else(|| first.to_string())
            } else {
                re_num(first).unwrap_or_else(|| first.to_string())
            }
        }
        _ => first.to_string(),
    }
}

async fn version_of(cmd: &str, args: &[&str]) -> Option<String> {
    let result = run_tool(cmd, args, None, 8_000).await.ok()?;
    // Some tools print version to stderr (swift sometimes)
    let raw = if result.stdout.trim().is_empty() {
        result.stderr
    } else {
        result.stdout
    };
    if result.code != 0 && raw.trim().is_empty() {
        return None;
    }
    let ver = extract_version(cmd, &raw);
    // Reject non-version junk (e.g. yarn Berry "This project is configured…")
    let looks_like_version = ver.chars().any(|c| c.is_ascii_digit())
        && !ver.to_lowercase().contains("this project")
        && !ver.to_lowercase().contains("not found")
        && ver != "—"
        && !ver.is_empty();
    if looks_like_version {
        Some(ver)
    } else {
        None
    }
}

#[tauri::command]
pub async fn tools_versions() -> serde_json::Value {
    const TOOLS: [(&str, &str, &[&str]); 11] = [
        ("npm", "npm", &["--version"]),
        ("yarn", "yarn", &["--version"]),
        ("pnpm", "pnpm", &["--version"]),
        ("composer", "composer", &["--version", "--no-ansi"]),
        ("swift", "swift", &["--version"]),
        ("cocoapods", "pod", &["--version"]),
        ("gradle", "gradle", &["--version"]),
        ("flutter", "flutter", &["--version"]),
        ("go", "go", &["version"]),
        ("cargo", "cargo", &["--version"]),
        ("bundler", "bundle", &["--version"]),
    ];

    let mut probes = tokio::task::JoinSet::new();
    for (key, cmd, args) in TOOLS {
        probes.spawn(async move { (key, version_of(cmd, args).await) });
    }

    let mut map = serde_json::Map::new();
    while let Some(probe) = probes.join_next().await {
        if let Ok((key, version)) = probe {
            let value = version.map_or(serde_json::Value::Bool(false), serde_json::Value::String);
            map.insert(key.to_string(), value);
        }
    }
    serde_json::Value::Object(map)
}

#[derive(Serialize)]
pub struct GlobalPackage {
    name: String,
    version: String,
}

#[derive(Serialize)]
pub struct GlobalPackagesResult {
    supported: bool,
    packages: Vec<GlobalPackage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

fn package(name: &str, version: &str) -> Option<GlobalPackage> {
    let name = name.trim();
    let version = version.trim().trim_start_matches('v');
    (!name.is_empty() && !version.is_empty()).then(|| GlobalPackage {
        name: name.to_string(),
        version: version.to_string(),
    })
}

fn parse_node_packages(raw: &str) -> Vec<GlobalPackage> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) else {
        return vec![];
    };
    value
        .get("dependencies")
        .or_else(|| value.as_array()?.first()?.get("dependencies"))
        .and_then(serde_json::Value::as_object)
        .into_iter()
        .flat_map(|deps| deps.iter())
        .filter_map(|(name, meta)| package(name, meta.get("version")?.as_str()?))
        .collect()
}

fn parse_yarn_packages(raw: &str) -> Vec<GlobalPackage> {
    for line in raw.lines() {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let Some(trees) = value
            .pointer("/data/trees")
            .and_then(serde_json::Value::as_array)
        else {
            continue;
        };
        return trees
            .iter()
            .filter_map(|tree| tree.get("name")?.as_str()?.rsplit_once('@'))
            .filter_map(|(name, version)| package(name, version))
            .collect();
    }
    vec![]
}

fn parse_composer_packages(raw: &str) -> Vec<GlobalPackage> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) else {
        return vec![];
    };
    let packages = value
        .get("installed")
        .and_then(serde_json::Value::as_array)
        .or_else(|| value.as_array());
    packages
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let version = item
                .get("version")
                .and_then(serde_json::Value::as_str)
                .or_else(|| {
                    item.get("versions")
                        .and_then(serde_json::Value::as_array)?
                        .first()?
                        .as_str()
                })?
                .trim_start_matches("* ");
            package(item.get("name")?.as_str()?, version)
        })
        .collect()
}

fn parse_cargo_packages(raw: &str) -> Vec<GlobalPackage> {
    raw.lines()
        .filter_map(|line| {
            let (name, rest) = line.trim().split_once(" v")?;
            let version = rest.split(':').next()?;
            package(name, version)
        })
        .collect()
}

fn parse_gem_packages(raw: &str) -> Vec<GlobalPackage> {
    raw.lines()
        .filter_map(|line| {
            let (name, versions) = line.trim().split_once(" (")?;
            package(name, versions.trim_end_matches(')').split(',').next()?)
        })
        .collect()
}

fn parse_flutter_packages(raw: &str) -> Vec<GlobalPackage> {
    raw.lines()
        .filter_map(|line| {
            let mut parts = line.split_whitespace();
            let name = parts.next()?;
            let version = parts.next()?;
            version.chars().next()?.is_ascii_digit().then(|| package(name, version))?
        })
        .collect()
}

#[tauri::command]
pub async fn global_packages_scan(manager: String) -> Result<GlobalPackagesResult, String> {
    let (cmd, args, parser): (&str, Vec<&str>, fn(&str) -> Vec<GlobalPackage>) = match manager
        .as_str()
    {
        "npm" => (
            "npm",
            vec!["list", "--global", "--depth=0", "--json"],
            parse_node_packages,
        ),
        "pnpm" => (
            "pnpm",
            vec!["list", "--global", "--depth=0", "--json"],
            parse_node_packages,
        ),
        "yarn" => (
            "yarn",
            vec!["global", "list", "--json"],
            parse_yarn_packages,
        ),
        "composer" => (
            "composer",
            vec!["global", "show", "--format=json", "--no-ansi"],
            parse_composer_packages,
        ),
        "cargo" => ("cargo", vec!["install", "--list"], parse_cargo_packages),
        "bundler" => ("gem", vec!["list", "--local"], parse_gem_packages),
        "flutter" => (
            "flutter",
            vec!["pub", "global", "list"],
            parse_flutter_packages,
        ),
        "swift" | "cocoapods" | "gradle" | "go" => {
            return Ok(GlobalPackagesResult {
                supported: false,
                packages: vec![],
                message: Some(
                    "This package manager does not maintain a shared global package list.".into(),
                ),
            });
        }
        _ => return Err("Unsupported package manager".into()),
    };

    let result = run_tool(cmd, &args, None, 30_000).await?;
    if result.code != 0 {
        return Err(if result.stderr.trim().is_empty() {
            format!("{cmd} could not list global packages")
        } else {
            result.stderr.trim().to_string()
        });
    }
    let mut packages = parser(&result.stdout);
    packages.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(GlobalPackagesResult {
        supported: true,
        packages,
        message: None,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        extract_version, find_with_extension, is_allowed, parse_cargo_packages,
        parse_gem_packages, parse_node_packages,
    };

    #[test]
    fn allowlist_matches_whole_command_lines() {
        assert!(is_allowed("pnpm", &["install"]));
        assert!(is_allowed("go", &["mod", "tidy"]));
        assert!(!is_allowed("npm", &["exec", "evil"]));
        assert!(!is_allowed("npm", &["install", "evil"]));
        assert!(!is_allowed("npm", &[]));
        assert!(!is_allowed("powershell", &["-c", "x"]));
    }

    #[test]
    fn resolves_command_shims() {
        let dir = std::env::temp_dir().join(format!("npmax-shim-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("npm.cmd"), "").unwrap();
        let found = find_with_extension("npm", dir.as_os_str(), &["exe", "cmd", "bat"]);
        let missing = find_with_extension("yarn", dir.as_os_str(), &["exe", "cmd", "bat"]);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(found, Some(dir.join("npm.cmd")));
        assert_eq!(missing, None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn timeout_kills_the_process() {
        let marker = std::env::temp_dir().join(format!("npmax-timeout-{}", std::process::id()));
        let script = format!("sleep 1; touch '{}'", marker.display());
        let result = super::run_tool("sh", &["-c", &script], None, 100).await;
        assert_eq!(result.err().as_deref(), Some("command timed out"));
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        assert!(!marker.exists());
    }

    #[test]
    fn extracts_composer_version() {
        assert_eq!(
            extract_version(
                "composer",
                "Composer version 2.10.2 2026-07-01 11:24:45"
            ),
            "2.10.2"
        );
    }

    #[test]
    fn extracts_swift_version() {
        assert_eq!(
            extract_version(
                "swift",
                "Apple Swift version 6.3.3 (swiftlang-6.3.3.1.3 clang-2100.1.1.101)"
            ),
            "6.3.3"
        );
    }

    #[test]
    fn extracts_cargo_version() {
        assert_eq!(
            extract_version("cargo", "cargo 1.97.1 (c980f4866 2026-06-30) (Homebrew)"),
            "1.97.1"
        );
    }

    #[test]
    fn extracts_gradle_from_multiline() {
        let raw = "\nWelcome to Gradle 8.14.2!\n\nHere are the highlights...\n";
        assert_eq!(extract_version("gradle", raw), "8.14.2");
    }

    #[test]
    fn parses_global_package_lists() {
        let node = parse_node_packages(r#"{"dependencies":{"@scope/tool":{"version":"1.2.3"}}}"#);
        assert_eq!(node[0].name, "@scope/tool");
        assert_eq!(node[0].version, "1.2.3");
        let pnpm = parse_node_packages(r#"[{"dependencies":{"pnpm":{"version":"10.0.0"}}}]"#);
        assert_eq!(pnpm[0].name, "pnpm");
        assert_eq!(
            parse_cargo_packages("ripgrep v14.1.0:\n")[0].name,
            "ripgrep"
        );
        assert_eq!(
            parse_gem_packages("rake (13.2.1, 13.1.0)\n")[0].version,
            "13.2.1"
        );
    }
}
