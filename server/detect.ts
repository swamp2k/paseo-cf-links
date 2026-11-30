import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectLink } from "../shared/links";

/** Account workers.dev subdomain. Override with CF_WORKERS_SUBDOMAIN. */
const WORKERS_SUBDOMAIN = process.env.CF_WORKERS_SUBDOMAIN || "sr-goodjob";
const CONFIG_NAMES = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"];
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".wrangler"]);

async function read(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- GitHub

export async function githubLink(dir: string): Promise<ProjectLink | null> {
  const config = await read(join(dir, ".git", "config"));
  // Worktrees have a .git file pointing at the main repo's gitdir.
  let text = config;
  if (!text) {
    const pointer = await read(join(dir, ".git"));
    const m = pointer?.match(/gitdir:\s*(.+)/);
    if (m) text = await read(join(m[1].trim().replace(/\/worktrees\/[^/]+$/, ""), "config"));
  }
  if (!text) return null;
  const origin = text.match(/\[remote "origin"\][^[]*?url\s*=\s*(\S+)/);
  const url = origin?.[1] ?? text.match(/url\s*=\s*(\S*github\.com\S*)/)?.[1];
  const m = url?.match(/github\.com[:/]([^/]+)\/([^/\s]+?)(?:\.git)?$/);
  if (!m) return null;
  return { kind: "github", label: `${m[1]}/${m[2]}`, url: `https://github.com/${m[1]}/${m[2]}` };
}

// ---------------------------------------------------------------- Cloudflare

type WranglerLike = {
  name?: unknown;
  route?: unknown;
  routes?: unknown;
  workers_dev?: unknown;
  pages_build_output_dir?: unknown;
};

function stripJsonc(text: string): string {
  // Remove comments outside strings, then trailing commas.
  let out = "";
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2);
      if (i < 0) break;
      i++;
    } else out += c;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

/** Minimal TOML read: only top-level keys we care about (before the first [table]). */
function parseToml(text: string): WranglerLike {
  const top = text.split(/^\s*\[/m)[0];
  const str = (key: string) => top.match(new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']+)["']`, "m"))?.[1];
  const bool = (key: string) => top.match(new RegExp(`^\\s*${key}\\s*=\\s*(true|false)`, "m"))?.[1];
  const routes: unknown[] = [];
  const routesBlock = top.match(/^\s*routes\s*=\s*\[([\s\S]*?)\]\s*$/m)?.[1];
  if (routesBlock) {
    for (const m of routesBlock.matchAll(/pattern\s*=\s*["']([^"']+)["'][^}]*?(custom_domain\s*=\s*true)?/g)) {
      routes.push({ pattern: m[1], custom_domain: Boolean(m[2]) });
    }
    for (const m of routesBlock.matchAll(/^\s*["']([^"']+)["']\s*,?\s*$/gm)) routes.push(m[1]);
  }
  const wd = bool("workers_dev");
  return {
    name: str("name"),
    route: str("route"),
    routes,
    workers_dev: wd === undefined ? undefined : wd === "true",
    pages_build_output_dir: str("pages_build_output_dir"),
  };
}

function routeToUrl(route: unknown): string | null {
  const pattern =
    typeof route === "string"
      ? route
      : route && typeof route === "object" && typeof (route as { pattern?: unknown }).pattern === "string"
        ? (route as { pattern: string }).pattern
        : null;
  if (!pattern) return null;
  const host = pattern.replace(/^https?:\/\//, "").replace(/\/\*?$/, "").replace(/\*$/, "");
  if (!host || host.startsWith("*")) return null;
  return `https://${host}`;
}

function linksFromConfig(cfg: WranglerLike): ProjectLink[] {
  const name = typeof cfg.name === "string" ? cfg.name : null;
  const out: ProjectLink[] = [];
  const routes = [cfg.route, ...(Array.isArray(cfg.routes) ? cfg.routes : [])];
  for (const r of routes) {
    const url = routeToUrl(r);
    if (url) out.push({ kind: "cloudflare", label: url.replace("https://", ""), url });
  }
  if (name && typeof cfg.pages_build_output_dir === "string") {
    out.push({ kind: "cloudflare", label: `${name}.pages.dev`, url: `https://${name}.pages.dev` });
  } else if (name && cfg.workers_dev !== false) {
    const host = `${name}.${WORKERS_SUBDOMAIN}.workers.dev`;
    out.push({ kind: "cloudflare", label: host, url: `https://${host}` });
  }
  return out;
}

async function configFiles(dir: string, depth: number): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = entries.filter((e: import("node:fs").Dirent) => e.isFile() && CONFIG_NAMES.includes(e.name)).map((e: import("node:fs").Dirent) => join(dir, e.name));
  if (depth > 0) {
    for (const e of entries) {
      if (e.isDirectory() && !SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) {
        found.push(...(await configFiles(join(dir, e.name), depth - 1)));
      }
    }
  }
  return found;
}

export async function cloudflareLinks(dir: string): Promise<ProjectLink[]> {
  const out: ProjectLink[] = [];
  for (const file of await configFiles(dir, 2)) {
    const text = await read(file);
    if (!text) continue;
    try {
      const cfg = file.endsWith(".toml") ? parseToml(text) : (JSON.parse(stripJsonc(text)) as WranglerLike);
      out.push(...linksFromConfig(cfg));
    } catch {
      // Unparseable config: skip rather than fail the whole list.
    }
  }
  const seen = new Set<string>();
  return out.filter((l) => !seen.has(l.url) && (seen.add(l.url), true));
}

export async function detectLinks(dir: string): Promise<ProjectLink[]> {
  const [cf, gh] = await Promise.all([cloudflareLinks(dir), githubLink(dir)]);
  return gh ? [...cf, gh] : cf;
}
