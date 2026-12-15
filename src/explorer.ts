import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { GraphSnapshot } from "./store.js";

export interface ExplorerServer {
  url: string;
  close(): Promise<void>;
}

const webAssets = {
  "theme.css": "text/css; charset=utf-8",
  "theme.js": "text/javascript; charset=utf-8",
  "index.html": "text/html; charset=utf-8",
  "investigation.css": "text/css; charset=utf-8",
  "investigation.js": "text/javascript; charset=utf-8",
  "investigation-data.js": "text/javascript; charset=utf-8",
  "investigation-graph.js": "text/javascript; charset=utf-8",
  "app.js": "text/javascript; charset=utf-8",
  "graph-view.js": "text/javascript; charset=utf-8",
  "style.css": "text/css; charset=utf-8",
  "mnemos-logo.svg": "image/svg+xml",
  "mnemos-icon.svg": "image/svg+xml",
  "mnemos-icon-32.png": "image/png",
} as const;

const graphAssets = {
  "graphology.js": (require: NodeJS.Require) => join(dirname(require.resolve("graphology")), "graphology.umd.min.js"),
  "sigma.js": (require: NodeJS.Require) => join(dirname(require.resolve("sigma/package.json")), "dist", "sigma.min.js"),
};

export const explorerPaths = new Set([
  "/", "/overview.html", "/api/graph", ...[...Object.keys(webAssets), ...Object.keys(graphAssets)].map(file => `/${file}`),
]);

/** Read-only handler reusable by the shared HTTP service and isolated explorer tests. */
export async function createExplorerHandler(snapshot: (signal: AbortSignal) => Promise<GraphSnapshot>, base: string, getOrigin: () => string) {
  const require = createRequire(import.meta.url);
  const assets = new Map<string, { type: string; data: Buffer }>();
  for (const [file, type] of Object.entries(webAssets)) {
    assets.set(file, { type, data: await readFile(new URL(`./web/${file}`, import.meta.url)) });
  }
  for (const [file, resolve] of Object.entries(graphAssets)) {
    assets.set(file, { type: "text/javascript; charset=utf-8", data: await readFile(resolve(require)) });
  }
  return async (req: IncomingMessage, res: ServerResponse) => {
    const origin = getOrigin();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    const reply = (status: number, body: string) => {
      if (res.destroyed || res.headersSent) return;
      res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(body);
    };
    if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin)) {
      return reply(403, "Forbidden");
    }
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return reply(405, "Read-only explorer");
    }
    let path: string;
    try { path = new URL(req.url ?? "/", origin).pathname; }
    catch { return reply(400, "Invalid request URL"); }
    if (!path.startsWith(base)) return reply(404, "Not found");
    const name = path.slice(base.length) || "index.html";
    try {
      if (name === "api/graph") {
        const controller = new AbortController();
        const onClose = () => { if (!res.writableEnded) controller.abort(); };
        res.once("close", onClose);
        try {
          if (res.destroyed) return;
          const graph = await snapshot(controller.signal);
          if (res.destroyed) return;
          const body = JSON.stringify(graph);
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          res.end(body);
        } finally { res.off("close", onClose); }
      } else {
        // Old catalog bookmarks now open the same workspace.
        const asset = assets.get(name === "overview.html" ? "index.html" : name);
        if (!asset) return reply(404, "Not found");
        res.writeHead(200, { "Content-Type": asset.type });
        res.end(asset.data);
      }
    } catch (error) {
      if (res.headersSent) res.destroy();
      else reply(500, error instanceof Error ? error.message : "Unable to read graph");
    }
  };
}

/** Standalone token-scoped explorer retained for isolated consumers and browser tests. */
export async function startExplorer(snapshot: (signal: AbortSignal) => Promise<GraphSnapshot>): Promise<ExplorerServer> {
  const base = `/${randomBytes(24).toString("hex")}/`;
  let origin = "";
  let closing = false;
  const handler = await createExplorerHandler(snapshot, base, () => origin);
  const server = createServer(async (req, res) => {
    if (closing) { res.writeHead(503); res.end("Explorer is shutting down"); return; }
    await handler(req, res);
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Unable to bind graph explorer");
  origin = `http://127.0.0.1:${address.port}`;
  server.unref();
  let closePromise: Promise<void> | undefined;
  return {
    url: `${origin}${base}`,
    close() {
      return closePromise ??= new Promise<void>((resolve, reject) => {
        closing = true;
        server.close((error) => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    },
  };
}
