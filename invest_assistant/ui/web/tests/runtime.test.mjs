import { execFileSync, spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

const previewPort = 15173;
let apiServer;
let previewProcess;
let upstreamHits = [];

async function waitForUrl(url) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {
      // The server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function stopOwnedProcess(child) {
  if (!child?.pid || child.exitCode !== null) return;
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    } catch {
      // Process may have exited between the check and taskkill.
    }
    return;
  }
  child.kill("SIGTERM");
}

function sendRawPath(rawPath, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port: previewPort, path: rawPath, method },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8")
          });
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

before(async () => {
  upstreamHits = [];
  apiServer = createServer((request, response) => {
    upstreamHits.push(request.url);
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ proxied: request.url === "/api/health" }));
  });
  apiServer.listen(0, "127.0.0.1");
  await once(apiServer, "listening");
  const apiPort = apiServer.address().port;
  const command = process.platform === "win32"
    ? (process.env.ComSpec || "cmd.exe")
    : "npm";
  const args = process.platform === "win32"
    ? [
        "/d",
        "/s",
        "/c",
        `npm.cmd run serve -- --host 127.0.0.1 --port ${previewPort}`
      ]
    : ["run", "serve", "--", "--host", "127.0.0.1", "--port", String(previewPort)];
  previewProcess = spawn(
    command,
    args,
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`
      },
      stdio: "ignore"
    }
  );
  await waitForUrl(`http://127.0.0.1:${previewPort}/`);
});

after(async () => {
  stopOwnedProcess(previewProcess);
  if (apiServer) {
    apiServer.close();
    await once(apiServer, "close");
  }
});

describe("production Web runtime", () => {
  it("serves built static assets without the Vite dev client and sets security headers", async () => {
    const response = await fetch(`http://127.0.0.1:${previewPort}/`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.match(html, /\/assets\/[^"']+\.[a-z0-9_-]+/i);
    assert.doesNotMatch(html, /\/@vite\/client|react-refresh/i);
    assert.doesNotMatch(readFileSync("dist/index.html", "utf8"), /\/@vite\/client|react-refresh/i);
  });

  it("supports SPA fallback routes and proxies /api requests", async () => {
    const spa = await fetch(`http://127.0.0.1:${previewPort}/stock-analysis/stocks/1`);
    assert.equal(spa.status, 200);
    assert.match(await spa.text(), /<div id="root">/);

    const api = await fetch(`http://127.0.0.1:${previewPort}/api/health`);
    assert.equal(api.status, 200);
    assert.deepEqual(await api.json(), { proxied: true });
  });

  it("blocks Vite virtual module exploit probes, traversal, dotfiles, and non-GET static requests", async () => {
    const viteExploit = await sendRawPath(
      "/@id/__vite-browser-external:foo%0aimport.meta.glob(%22/*%22)"
    );
    assert.equal(viteExploit.status, 404);

    const fsProbe = await sendRawPath("/@fs/etc/passwd");
    assert.equal(fsProbe.status, 404);

    const dotfile = await sendRawPath("/.env");
    assert.equal(dotfile.status, 404);

    const missingAsset = await sendRawPath("/assets/does-not-exist.js");
    assert.equal(missingAsset.status, 404);

    const traversal = await sendRawPath("/%2e%2e/package.json");
    assert.equal(traversal.status, 400);

    const apiBypass = await sendRawPath("/api/%2e%2e/mcp/");
    assert.equal(apiBypass.status, 400);
    assert.ok(!upstreamHits.some((path) => path.includes("mcp")));

    const malformed = await sendRawPath("/%c0%af");
    assert.equal(malformed.status, 400);

    const postStatic = await sendRawPath("/login", "POST");
    assert.equal(postStatic.status, 405);
  });
});
