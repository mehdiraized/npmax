import { getLatestVersion, getPackageDetails } from "@npmax/core";
import type { Ecosystem } from "@npmax/types";

const CACHE = { "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=86400" };

/** `?latest=1` returns only `{ version }`, skipping the much heavier package details. */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ ecosystem: string; name: string[] }> },
) {
  const { ecosystem, name } = await ctx.params;
  const query = new URL(req.url).searchParams;
  const meta = { repositoryUrl: query.get("repositoryUrl") || undefined };
  try {
    const pkgName = name.map((part) => decodeURIComponent(part)).join("/");
    const body = query.has("latest")
      ? { version: await getLatestVersion(ecosystem as Ecosystem, pkgName, meta) }
      : await getPackageDetails(ecosystem as Ecosystem, pkgName, meta);
    return Response.json(body, { headers: CACHE });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 404 });
  }
}
