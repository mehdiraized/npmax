use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledAppDto {
    pub id: String,
    pub name: String,
    pub version: String,
    pub platform: String,
    pub path: Option<String>,
    pub status: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub update_command: Option<String>,
    pub update_source: Option<String>,
}

/// macOS is scanned by the frontend (`systemApps.ts`), which has the richer catalog data.
#[tauri::command]
pub async fn installed_apps_scan() -> Result<Vec<InstalledAppDto>, String> {
    #[cfg(target_os = "windows")]
    {
        let args = ["list", "--accept-source-agreements", "--disable-interactivity"];
        let output = super::shell::run_tool("winget", &args, None, 90_000).await?;
        Ok(parse_winget_table(&output.stdout))
    }
    #[cfg(target_os = "linux")]
    {
        let args = ["list", "--app", "--columns=application,name,version"];
        // No flatpak installed simply means nothing to list.
        let output = super::shell::run_tool("flatpak", &args, None, 90_000).await;
        Ok(output.map_or_else(|_| vec![], |o| parse_flatpak_list(&o.stdout)))
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        Ok(vec![])
    }
}

/// winget prints a fixed-width table (`Name Id Version [Available] Source`) with localized
/// headers, so columns are located by header position rather than by name.
// ponytail: counts chars, not display cells; rows with double-width (CJK) names may be skipped.
#[cfg(any(target_os = "windows", test))]
fn parse_winget_table(raw: &str) -> Vec<InstalledAppDto> {
    // Progress spinners are drawn with bare carriage returns before the header.
    let lines: Vec<&str> = raw
        .lines()
        .map(|line| line.rsplit('\r').next().unwrap_or(line))
        .collect();
    let Some(rule) = lines
        .iter()
        .position(|line| line.len() >= 10 && line.trim_end().chars().all(|c| c == '-'))
    else {
        return vec![];
    };
    let Some(header) = rule.checked_sub(1).map(|i| lines[i]) else {
        return vec![];
    };
    let mut starts = Vec::new();
    let mut previous = ' ';
    for (i, c) in header.chars().enumerate() {
        if c != ' ' && previous == ' ' {
            starts.push(i);
        }
        previous = c;
    }
    if starts.len() < 3 {
        return vec![];
    }

    lines[rule + 1..]
        .iter()
        .filter_map(|line| {
            let chars: Vec<char> = line.chars().collect();
            let cell = |n: usize| -> String {
                let start = starts[n].min(chars.len());
                let end = starts.get(n + 1).map_or(chars.len(), |e| (*e).min(chars.len()));
                chars[start..end].iter().collect::<String>().trim().to_string()
            };
            let (name, id, version) = (cell(0), cell(1), cell(2));
            if name.is_empty() || id.is_empty() || version.is_empty() || id.contains(' ') {
                return None;
            }
            let latest = (starts.len() >= 5).then(|| cell(3)).filter(|v| !v.is_empty());
            // Long ids are truncated with an ellipsis and can't be used in a command.
            let update_command = latest
                .as_ref()
                .filter(|_| !id.ends_with('…'))
                .map(|_| format!("winget upgrade --id {id} --exact"));
            Some(InstalledAppDto {
                id: format!("winget:{id}"),
                name,
                version,
                platform: "win32".into(),
                path: None,
                status: if latest.is_some() { "outdated" } else { "unknown" }.into(),
                update_available: latest.is_some(),
                latest_version: latest,
                update_command,
                update_source: Some("winget".into()),
            })
        })
        .collect()
}

#[cfg(any(target_os = "linux", test))]
fn parse_flatpak_list(raw: &str) -> Vec<InstalledAppDto> {
    raw.lines()
        .filter_map(|line| {
            let mut columns = line.split('\t');
            let id = columns.next().filter(|id| !id.is_empty())?;
            let name = columns.next()?;
            Some(InstalledAppDto {
                id: format!("flatpak:{id}"),
                name: name.to_string(),
                version: columns.next().unwrap_or("").to_string(),
                platform: "linux".into(),
                path: None,
                status: "unknown".into(),
                latest_version: None,
                update_available: false,
                update_command: Some(format!("flatpak update {id}")),
                update_source: Some("flatpak".into()),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{parse_flatpak_list, parse_winget_table};

    #[test]
    fn parses_winget_columns() {
        let raw = "\r   - \r   \\ \rName                 Id                     Version  Available Source\r\n\
                   ----------------------------------------------------------------------\r\n\
                   Visual Studio Code   Microsoft.VSCode       1.90.0   1.95.1    winget\r\n\
                   Some Local App       ARP\\Machine\\X64\\Loc…   2.0\r\n";
        let apps = parse_winget_table(raw);
        assert_eq!(apps.len(), 2);
        assert_eq!(apps[0].name, "Visual Studio Code");
        assert_eq!(apps[0].version, "1.90.0");
        assert_eq!(apps[0].latest_version.as_deref(), Some("1.95.1"));
        assert_eq!(
            apps[0].update_command.as_deref(),
            Some("winget upgrade --id Microsoft.VSCode --exact")
        );
        assert_eq!(apps[1].name, "Some Local App");
        assert!(!apps[1].update_available);
        assert!(parse_winget_table("No installed package found.").is_empty());
    }

    #[test]
    fn parses_flatpak_rows() {
        let apps = parse_flatpak_list("org.gimp.GIMP\tGNU Image Manipulation Program\t2.10\n\n");
        assert_eq!(apps.len(), 1);
        assert_eq!(apps[0].version, "2.10");
    }
}
