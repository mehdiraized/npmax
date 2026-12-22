import { analyzeManifest, assessUpdate, mapPool, parseManifest, stripVersionPrefix } from "@npmax/core";
import type { AdvisoryReport, AnalyzeResponse } from "@npmax/types";

// Every dependency costs an outbound registry call, so bound what one request can trigger.
const MAX_CONTENT_CHARS = 512 * 1024;
const MAX_DEPENDENCIES = 500;

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { fileName?: unknown; content?: unknown } | null;
  if (typeof body?.fileName !== "string" || typeof body.content !== "string" || !body.fileName || !body.content) {
    return Response.json({ error: "fileName and content required" }, { status: 400 });
  }
  if (body.content.length > MAX_CONTENT_CHARS) {
    return Response.json({ error: "manifest too large" }, { status: 413 });
  }
  let result: AnalyzeResponse;
  try {
    if (parseManifest(body.fileName, body.content).dependencies.length > MAX_DEPENDENCIES) {
      return Response.json({ error: "too many dependencies" }, { status: 413 });
    }
    result = await analyzeManifest(body.fileName, body.content);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
  const outdated = result.dependencies.filter((d) => d.status === "update" && d.latestVersion).slice(0, 8);
  const advisories: AdvisoryReport[] = [];
  await mapPool(outdated, 4, async (dep) => {
    try {
      advisories.push(
        await assessUpdate({
          ecosystem: result.ecosystem,
          name: dep.name,
          fromVersion: stripVersionPrefix(dep.version || dep.rawRequirement),
          toVersion: stripVersionPrefix(dep.latestVersion!),
          repositoryUrl: dep.repositoryUrl,
        }),
      );
    } catch {
      /* skip advisory failures */
    }
  });
  return Response.json({ ...result, advisories });
}
