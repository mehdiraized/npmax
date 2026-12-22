// `~>` must precede `~`, otherwise Ruby/CocoaPods requirements are only half-stripped.
const SEMVER_PREFIX_RE = /^(~>|\^|~|>=|<=|>|<|=)\s*/;

export function getSupportedVersionPrefix(rawVersion: string): string {
  const match = rawVersion.trim().match(SEMVER_PREFIX_RE);
  return match ? match[0] : '';
}

export function applyVersionPrefix(rawVersion: string, latest: string): string {
  return getSupportedVersionPrefix(rawVersion) + latest;
}

export function stripVersionPrefix(raw: string): string {
  return raw.trim().replace(SEMVER_PREFIX_RE, '').replace(/^v/i, '').trim();
}

export function isMajorBump(from: string, to: string): boolean {
  const a = stripVersionPrefix(from).split('.')[0];
  const b = stripVersionPrefix(to).split('.')[0];
  const an = Number(a);
  const bn = Number(b);
  if (Number.isNaN(an) || Number.isNaN(bn)) return false;
  return bn > an;
}

/** False for `workspace:*`, `latest`, `file:…`, git URLs, etc. — nothing we can compare or rewrite. */
export function isConcreteVersion(raw?: string): boolean {
  return /^\d/.test(stripVersionPrefix(raw ?? ''));
}

function parseVersion(raw: string): { nums: number[]; pre: string } {
  const [core = '', ...pre] = stripVersionPrefix(raw).split('+')[0]!.split('-');
  return { nums: core.split('.').map((x) => parseInt(x, 10) || 0), pre: pre.join('-') };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < Math.max(pa.nums.length, pb.nums.length); i++) {
    const d = (pa.nums[i] || 0) - (pb.nums[i] || 0);
    if (d !== 0) return d;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1; // a release outranks its own prereleases
  if (!pb.pre) return -1;
  return pa.pre.localeCompare(pb.pre, undefined, { numeric: true });
}
