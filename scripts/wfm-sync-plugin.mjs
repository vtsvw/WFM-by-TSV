import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function acceptable(data) {
  if (!data || data.version !== 1) return false;
  if (typeof data.revision !== "number" || data.revision < 0) return false;
  if (typeof data.anchor !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(data.anchor)) return false;
  if (typeof data.start !== "string" || typeof data.end !== "string") return false;
  if (!Array.isArray(data.breaks) || data.breaks.length > 8) return false;
  return true;
}

export function wfmSyncPlugin() {
  return {
    name: "wfm-sync",
    apply: "serve",
    configureServer(server) {
      const file = join(server.config.root, ".wfm-preview-state.json");
      let state = null;
      try {
        state = JSON.parse(readFileSync(file, "utf8"));
      } catch {
        state = null;
      }
      const clients = new Set();
      const save = (next) => {
        state = next;
        const body = JSON.stringify(next);
        writeFileSync(`${file}.tmp`, body);
        renameSync(`${file}.tmp`, file);
        const payload = `data: ${JSON.stringify({ state: next })}\n\n`;
        for (const res of clients) res.write(payload);
      };

      server.middlewares.use(async (req, res, next) => {
        const path = (req.url || "").split("?")[0];
        if (!path.startsWith("/api/wfm")) {
          next();
          return;
        }
        try {
          if (req.method === "GET" && path === "/api/wfm/state") {
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ state }));
            return;
          }
          if (req.method === "PUT" && path === "/api/wfm/state") {
            const incoming = JSON.parse((await readBody(req)).toString() || "{}");
            if (!acceptable(incoming)) {
              res.statusCode = 400;
              res.setHeader("content-type", "application/json; charset=utf-8");
              res.end(JSON.stringify({ error: "invalid" }));
              return;
            }
            if (state && incoming.revision < state.revision) {
              res.statusCode = 409;
              res.setHeader("content-type", "application/json; charset=utf-8");
              res.end(JSON.stringify({ state }));
              return;
            }
            if (!state || incoming.revision > state.revision) save(incoming);
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ state }));
            return;
          }
          if (req.method === "GET" && path === "/api/wfm/events") {
            res.writeHead(200, {
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-cache, no-transform",
              connection: "keep-alive",
              "x-accel-buffering": "no",
            });
            res.write(`data: ${JSON.stringify({ state })}\n\n`);
            clients.add(res);
            const ping = setInterval(() => {
              try {
                res.write(`: ping\n\n`);
              } catch {
                /* closed */
              }
            }, 20000);
            req.on("close", () => {
              clearInterval(ping);
              clients.delete(res);
            });
            return;
          }
          if (req.method === "GET" && path === "/api/wfm/backup") {
            const stamp = new Date().toISOString().replace(/[:.]/g, "-");
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.setHeader("content-disposition", `attachment; filename="wfm-backup-${stamp}.json"`);
            res.end(JSON.stringify({ kind: "wfm-backup", version: 1, exportedAt: new Date().toISOString(), state }, null, 2));
            return;
          }
          res.statusCode = 404;
          res.end("not found");
        } catch {
          if (!res.headersSent) {
            res.statusCode = 400;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ error: "bad request" }));
          }
        }
      });
    },
  };
}
