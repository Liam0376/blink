import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..");

function runtimeSources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      out.push(...runtimeSources(path));
    } else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".test.ts") && !name.endsWith(".test.tsx")) {
      out.push(path);
    }
  }
  return out;
}

describe("local-only public release invariants", () => {
  it("ships no server API, auth, or database surface", () => {
    expect(existsSync(join(ROOT, "app/api"))).toBe(false);
    expect(existsSync(join(ROOT, "lib/auth"))).toBe(false);
    expect(existsSync(join(ROOT, "db"))).toBe(false);

    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    const deps = Object.keys(pkg.dependencies ?? {});
    expect(deps).not.toContain("@neondatabase/serverless");
    expect(deps).not.toContain("google-auth-library");
  });

  it("makes no network calls from app runtime code", () => {
    const files = ["app", "components", "lib"].flatMap((dir) => runtimeSources(join(ROOT, dir)));
    const hits: string[] = [];
    const network = /\bfetch\s*\(|\b(XMLHttpRequest|WebSocket|EventSource|sendBeacon)\b|https?:\/\//;
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      if (network.test(text)) hits.push(file.slice(ROOT.length + 1));
    }
    expect(hits).toEqual([]);
  });
});
