import { describe, expect, it } from "vitest";
import {
  applyVersionPrefix,
  compareSemver,
  isConcreteVersion,
  isMajorBump,
  stripVersionPrefix,
} from "../src/semver.js";
import {
  detectNpmPackageManager,
  parsePackageJson,
  updatePackageJsonContent,
} from "../src/parsers/json-ecosystems.js";
import { detectProjectFromFiles } from "../src/detect.js";
import { githubApiRepoUrl, isGithubHostUrl, parseGithubRepoUrl } from "../src/github.js";
import { extractSignals, isReleaseInRange } from "../src/advisory/index.js";
import { parsePubspec } from "../src/parsers/flutter.js";
import { parseManifest } from "../src/parsers/index.js";
import { applyVersionUpdate } from "../src/manifest/update.js";
import { TtlCache } from "../src/cache.js";
import { createHash } from "node:crypto";
import { md5 } from "../src/md5.js";
import { latestStable } from "../src/registries/polyglot.js";

describe("semver helpers", () => {
  it("strips common prefixes", () => {
    expect(stripVersionPrefix("^1.2.3")).toBe("1.2.3");
    expect(stripVersionPrefix("~2.0.0")).toBe("2.0.0");
    expect(stripVersionPrefix("v3.1.0")).toBe("3.1.0");
  });

  it("applies the original prefix to a new version", () => {
    expect(applyVersionPrefix("^1.0.0", "2.1.0")).toBe("^2.1.0");
    expect(applyVersionPrefix("1.0.0", "1.1.0")).toBe("1.1.0");
  });

  it("detects major bumps", () => {
    expect(isMajorBump("1.9.0", "2.0.0")).toBe(true);
    expect(isMajorBump("^1.9.0", "1.10.0")).toBe(false);
  });

  it("compares semver", () => {
    expect(compareSemver("1.2.3", "1.2.4")).toBeLessThan(0);
    expect(compareSemver("2.0.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0", "1.0.0")).toBe(0);
  });
});

describe("package.json parser", () => {
  it("parses dependencies and devDependencies", () => {
    const result = parsePackageJson(
      JSON.stringify({
        dependencies: { lodash: "^4.17.21" },
        devDependencies: { vitest: "^3.0.0" },
      }),
    );
    expect(result.ecosystem).toBe("npm");
    expect(result.dependencies).toHaveLength(2);
    expect(result.dependencies.find((d) => d.name === "lodash")?.isDev).toBe(false);
    expect(result.dependencies.find((d) => d.name === "vitest")?.isDev).toBe(true);
  });

  it("updates a dependency while preserving prefix", () => {
    const next = updatePackageJsonContent(
      JSON.stringify({ dependencies: { lodash: "^4.0.0" } }, null, 2),
      "lodash",
      "4.17.21",
      false,
    );
    expect(next).toContain('"lodash": "^4.17.21"');
  });

  it("detects package manager from lockfiles", () => {
    expect(detectNpmPackageManager(["pnpm-lock.yaml", "package.json"])).toBe("pnpm");
    expect(detectNpmPackageManager(["yarn.lock", "package.json"])).toBe("yarn");
    expect(detectNpmPackageManager(["package.json"])).toBe("npm");
  });
});

describe("project detection", () => {
  it("detects npm projects from package.json", () => {
    const detected = detectProjectFromFiles(["README.md", "package.json", "src"]);
    expect(detected?.fileName).toBe("package.json");
  });

  it("detects composer projects", () => {
    const detected = detectProjectFromFiles(["composer.json", "src"]);
    expect(detected?.fileName).toBe("composer.json");
  });
});

describe("github url parsing", () => {
  it("accepts https and ssh github urls", () => {
    expect(parseGithubRepoUrl("https://github.com/foo/bar")).toEqual({
      owner: "foo",
      repo: "bar",
    });
    expect(parseGithubRepoUrl("git@github.com:foo/bar.git")).toEqual({
      owner: "foo",
      repo: "bar",
    });
    expect(isGithubHostUrl("https://github.com/foo/bar")).toBe(true);
  });

  it("rejects non-github hosts and path traversal", () => {
    expect(parseGithubRepoUrl("https://evil.com/foo/bar")).toBeNull();
    expect(parseGithubRepoUrl("https://github.com/../etc/passwd")).toBeNull();
    expect(githubApiRepoUrl("foo", "bar", "/releases/latest")).toBe(
      "https://api.github.com/repos/foo/bar/releases/latest",
    );
    expect(githubApiRepoUrl("../x", "bar")).toBeNull();
  });
});

describe("advisory signals", () => {
  it("detects breaking keywords and migration urls without regex backtracking", () => {
    const signals = extractSignals(
      "This is a BREAKING CHANGE.\nSee https://example.com/docs/migration for details.",
    );
    expect(signals.hasBreaking).toBe(true);
    expect(signals.hasMigration).toBe(true);
    expect(signals.migrationUrls).toContain("https://example.com/docs/migration");
  });
});

describe("flutter parser", () => {
  it("parses simple and nested dependency versions", () => {
    const result = parsePubspec(`name: demo
dependencies:
  http: ^1.2.0
  collection:
    version: 1.9.0
dev_dependencies:
  test: any
`);
    expect(result.ecosystem).toBe("flutter");
    expect(result.dependencies.find((d) => d.name === "http")?.version).toBe("^1.2.0");
    expect(result.dependencies.find((d) => d.name === "collection")?.version).toBe("1.9.0");
    expect(result.dependencies.find((d) => d.name === "test")?.isDev).toBe(true);
  });
});

describe("version edge cases", () => {
  it("handles ~> and prereleases", () => {
    expect(stripVersionPrefix("~> 7.0")).toBe("7.0");
    expect(applyVersionPrefix("~> 7.0", "7.1.2")).toBe("~> 7.1.2");
    expect(compareSemver("1.0.0-rc.1", "1.0.0")).toBeLessThan(0);
    expect(compareSemver("1.0.0-beta.2", "1.0.0-beta.10")).toBeLessThan(0);
    expect(compareSemver("1.0.0+5", "1.0.0")).toBe(0);
  });

  it("does not treat protocol or tag specifiers as versions", () => {
    for (const raw of ["workspace:*", "latest", "*", "file:../x", "git+https://a/b", ""]) {
      expect(isConcreteVersion(raw)).toBe(false);
    }
    expect(isConcreteVersion("^1.2.3")).toBe(true);
  });

  it("only counts releases crossed by the upgrade", () => {
    expect(isReleaseInRange("pkg@1.5.0", "1.4.0", "1.6.0")).toBe(true);
    expect(isReleaseInRange("2.0.0", "1.4.0", "1.6.0")).toBe(false);
    expect(isReleaseInRange("1.4.0", "1.4.0", "1.6.0")).toBe(false);
    expect(isReleaseInRange("v1.15.0", "1.4.0", "1.16.0")).toBe(true);
    const started = performance.now();
    expect(isReleaseInRange("9".repeat(200_000), "1.0.0", "2.0.0")).toBe(false);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("applyVersionUpdate", () => {
  const cases: [string, string, string, string][] = [
    ["pubspec.yaml", "dependencies:\n  a: ^1.0.0\n  http: ^1.2.0 # net\n", "http", "  http: ^9.9.9 # net\n"],
    ["pubspec.yaml", "dependencies:\n  c:\n    hosted: x\n    version: ^1.9.0\n", "c", "    version: ^9.9.9\n"],
    ["Cargo.toml", '[dependencies]\na = "1"\nb = { version = "1", features = ["v1"] }\n', "b", 'b = { version = "9.9.9", features = ["v1"] }\n'],
    ["Gemfile", "gem 'a'\ngem 'rails', '~> 7.0'\n", "rails", "gem 'rails', '~> 9.9.9'\n"],
    ["Podfile", "pod 'A'\npod 'B', '~> 5.0'\n", "B", "pod 'B', '~> 9.9.9'\n"],
    ["go.mod", "require (\n\ta.b/c v1.0.0\n\td.e/f v1.0.0\n)\n", "d.e/f", "\td.e/f v9.9.9\n"],
    ["libs.versions.toml", '[versions]\nx = "1.0"\n[libraries]\ny = { module = "g:a", version.ref = "x" }\n', "g:a", 'x = "9.9.9"\n'],
  ];
  for (const [file, source, name, expected] of cases) {
    for (const [label, eol] of [["LF", "\n"], ["CRLF", "\r\n"]] as const) {
      it(`rewrites only the ${name} version in ${file} (${label})`, () => {
        const content = source.replaceAll("\n", eol);
        const parsed = parseManifest(file, content);
        const dep = parsed.dependencies.find((d) => d.name === name)!;
        const next = applyVersionUpdate(parsed.ecosystem, content, dep, "9.9.9")!;
        expect(next).toContain(expected.replaceAll("\n", eol));
        // everything but one line is untouched
        const before = content.split("\n");
        expect(next.split("\n").filter((l, i) => l !== before[i])).toHaveLength(1);
      });
    }
  }

  it("refuses to patch a dependency without a known location", () => {
    const parsed = parseManifest("Gemfile", "gem 'a'\n");
    expect(applyVersionUpdate("ruby", "gem 'a'\n", parsed.dependencies[0]!, "2.0.0")).toBeNull();
  });

  it("keeps tabs, CRLF and trailing newline in package.json", () => {
    const source = '{\r\n\t"dependencies": {\r\n\t\t"a": "^1.0.0"\r\n\t}\r\n}\r\n';
    expect(updatePackageJsonContent(source, "a", "2.0.0", false)).toBe(source.replace("1.0.0", "2.0.0"));
  });
});

describe("TtlCache", () => {
  it("evicts the oldest entry at capacity", () => {
    const cache = new TtlCache<number>(1000, 2);
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("c", 3);
    expect([cache.get("a"), cache.get("b"), cache.get("c")]).toEqual([undefined, 2, 3]);
  });
});

describe("registry helpers", () => {
  it("md5 matches the reference implementation across padding boundaries", () => {
    for (const text of ["", "Alamofire", "é", ...[55, 56, 63, 64, 65, 200].map((n) => "x".repeat(n))]) {
      expect(md5(text)).toBe(createHash("md5").update(text).digest("hex"));
    }
  });

  it("prefers the highest stable version", () => {
    expect(latestStable(["5.9.1", "5.12.2", "6.0.0-beta.1", "5.10.0"])).toBe("5.12.2");
    expect(latestStable(["1.19.0", "1.20.0-rc01"])).toBe("1.19.0");
    expect(latestStable(["33.4.8-jre", "33.0.0-jre"])).toBe("33.4.8-jre");
    expect(latestStable(["1.0.0-alpha1"])).toBe("1.0.0-alpha1");
    expect(latestStable([])).toBeUndefined();
  });
});
