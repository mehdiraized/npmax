import type { AnalyzeResponse, DependencyStatus } from "@npmax/types";
import { parseManifest } from "./parsers/index.js";
import { mapPool } from "./pool.js";
import { getLatestVersion } from "./registries/index.js";
import { compareSemver, isConcreteVersion, stripVersionPrefix } from "./semver.js";

export async function analyzeManifest(fileName: string, content: string): Promise<AnalyzeResponse> {
  const parsed = parseManifest(fileName, content);
  const dependencies = await mapPool(parsed.dependencies, 6, async (dep): Promise<DependencyStatus> => {
    const requirement = dep.version || dep.rawRequirement || "";
    if (!isConcreteVersion(requirement)) return { ...dep, status: "unknown" };
    try {
      const latestVersion = await getLatestVersion(parsed.ecosystem, dep.name, {
        repositoryUrl: dep.repositoryUrl,
      });
      const current = stripVersionPrefix(requirement);
      const latest = stripVersionPrefix(latestVersion);
      const status = compareSemver(current, latest) < 0 ? "update" : "ok";
      return { ...dep, latestVersion, status };
    } catch (e) {
      return {
        ...dep,
        status: "error",
        error: e instanceof Error ? e.message : String(e),
      };
    }
  });

  return {
    ecosystem: parsed.ecosystem,
    fileName: parsed.fileName,
    dependencies,
  };
}
