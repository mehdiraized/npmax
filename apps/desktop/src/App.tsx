import { useCallback, useEffect, useMemo, useState } from "react";
import type { Ecosystem, Project } from "@npmax/types";
import {
  detectNpmPackageManager,
  detectProjectFromFiles,
  getLatestVersion,
  getPackageDetails,
  inferNpmLockStatus,
  syncCommandFor,
} from "@npmax/core";
import {
  McpView,
  PackageEditor,
  Sidebar,
  type PackageEditorAdapter,
} from "@npmax/app-shell";
import { openProjectDialog, openUrl, tauriHost, toolsVersions } from "./lib/host";
import { loadActive, loadProjects, saveActive, saveProjects } from "./lib/projects";
import { startWindowDrag } from "./lib/drag";
import { InstalledAppsView } from "./views/InstalledAppsView";
import { GlobalPackagesView } from "./views/GlobalPackagesView";
import { SettingsView } from "./views/SettingsView";
import { UpdateNotification } from "./views/UpdateNotification";

type LoadedManifest = {
  projectId: string;
  fileName: string;
  ecosystem: Ecosystem;
  content: string;
};

export default function App() {
  const [projects, setProjects] = useState<Project[]>(() => loadProjects());
  const [active, setActive] = useState(() => loadActive());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [loaded, setLoaded] = useState<LoadedManifest | null>(null);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [lockStatus, setLockStatus] = useState<"ok" | "stale" | "missing">("ok");
  const [checkUpdatesToken, setCheckUpdatesToken] = useState(0);

  const current = useMemo(
    () => projects.find((p) => `project_${p.id}` === active),
    [projects, active],
  );
  // Never show (or save) one project's manifest under another while switching.
  const manifest = loaded && loaded.projectId === current?.id ? loaded : null;

  useEffect(() => {
    document.body.dataset.platform = navigator.platform.toLowerCase().includes("mac")
      ? "darwin"
      : navigator.platform.toLowerCase().includes("win")
        ? "win32"
        : "linux";
  }, []);

  useEffect(() => {
    if (!current) return;
    let cancelled = false;
    void (async () => {
      setProjectError(null);
      try {
        const entries = await tauriHost.readdir!(current.path);
        const detected = detectProjectFromFiles(entries);
        if (!detected) throw new Error("No supported manifest in this project");
        const content = await tauriHost.readFile(`${current.path}/${detected.fileName}`);
        if (cancelled) return;
        setLoaded({
          projectId: current.id,
          fileName: detected.fileName,
          ecosystem: detected.ecosystem,
          content,
        });
        setLockStatus(
          detected.ecosystem !== "npm" || inferNpmLockStatus(entries).exists ? "ok" : "missing",
        );
      } catch (e) {
        if (cancelled) return;
        setProjectError(e instanceof Error ? e.message : String(e));
        setLoaded(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [current?.id, current?.path]);

  async function addProject() {
    const path = await openProjectDialog();
    if (!path) return;
    const name = path.split(/[/\\]/).filter(Boolean).pop() || path;
    const existing = projects.find((p) => p.path === path);
    if (existing) {
      setActive(`project_${existing.id}`);
      saveActive(`project_${existing.id}`);
      return;
    }
    const project: Project = { id: crypto.randomUUID(), name, path };
    const next = [...projects, project];
    setProjects(next);
    saveProjects(next);
    setActive(`project_${project.id}`);
    saveActive(`project_${project.id}`);
  }

  function removeProject(id: string) {
    const next = projects.filter((p) => p.id !== id);
    setProjects(next);
    saveProjects(next);
    setActive("installed-apps");
    saveActive("installed-apps");
  }

  const fetchLatest = useCallback(
    async (eco: Ecosystem, name: string, meta?: { repositoryUrl?: string }) => {
      return getLatestVersion(eco, name, meta);
    },
    [],
  );

  const fetchDetails = useCallback(
    async (eco: Ecosystem, name: string, meta?: { repositoryUrl?: string }) => {
      return getPackageDetails(eco, name, meta);
    },
    [],
  );

  const openExternal = useCallback(async (url: string) => {
    await openUrl(url);
  }, []);

  const adapter: PackageEditorAdapter | null =
    current && manifest
      ? {
          mode: "desktop",
          openUrl: openExternal,
          persistManifest: async (content) => {
            const path = `${current.path}/${manifest.fileName}`;
            const onDisk = await tauriHost.readFile(path);
            if (onDisk !== manifest.content) {
              // Edited elsewhere since we loaded it: writing now would discard those edits.
              setLoaded({ ...manifest, content: onDisk });
              throw new Error(`${manifest.fileName} changed on disk and was reloaded. Try again.`);
            }
            await tauriHost.writeFile(path, content);
          },
          fetchLatest,
          fetchDetails,
          lockStatus,
          install: async () => {
            const entries = await tauriHost.readdir!(current.path);
            const { cmd, args } = syncCommandFor(manifest.ecosystem, detectNpmPackageManager(entries));
            const result = await tauriHost.exec(cmd, args, { cwd: current.path, timeoutMs: 180000 });
            if (result.code !== 0) {
              const output = (result.stderr || result.stdout).trim();
              throw new Error(output.slice(-300) || `${cmd} exited with code ${result.code}`);
            }
            setLockStatus("ok");
          },
        }
      : null;

  return (
    <div className="app-root">
      <Sidebar
        projects={projects}
        active={active}
        homeMode="installed"
        onSelectHome={() => {
          setActive("installed-apps");
          saveActive("installed-apps");
        }}
        onSelectMcp={() => {
          setActive("mcp");
          saveActive("mcp");
        }}
        onSelectProject={(id) => {
          setActive(`project_${id}`);
          saveActive(`project_${id}`);
        }}
        onAddProject={() => void addProject()}
        onRemoveProject={removeProject}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenUrl={openExternal}
        onHeaderMouseDown={startWindowDrag}
        onSelectPackageManager={(manager) => {
          setActive(`global_${manager}`);
          saveActive(`global_${manager}`);
        }}
        toolsVersions={toolsVersions}
        showPackageManagers
      />
      <div className="main-pane">
        {active.startsWith("global_") ? (
          <GlobalPackagesView manager={active.slice("global_".length)} />
        ) : active === "mcp" ? (
          <McpView onOpenUrl={openExternal} onHeaderMouseDown={startWindowDrag} />
        ) : active === "installed-apps" || !current ? (
          <InstalledAppsView />
        ) : projectError ? (
          <div className="notice notice--error" style={{ margin: 24 }}>
            {projectError}
          </div>
        ) : manifest && adapter ? (
          <PackageEditor
            key={current.id}
            projectName={current.name}
            fileName={manifest.fileName}
            rawJson={manifest.content}
            onRefresh={(content) => setLoaded({ ...manifest, content })}
            adapter={adapter}
            onHeaderMouseDown={startWindowDrag}
          />
        ) : (
          <div className="notice" style={{ margin: 24 }}>
            Loading project…
          </div>
        )}
      </div>
      <SettingsView
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onCheckUpdates={() => setCheckUpdatesToken((n) => n + 1)}
      />
      <UpdateNotification
        checkToken={checkUpdatesToken}
        onOpenUrl={openExternal}
      />
    </div>
  );
}
