import { execFileSync, spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { once } from "node:events";
import { readFileSync, statSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

const previewPort = 15174;
let apiServer;
let previewProcess;

async function waitForUrl(url) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {
      // The preview process is still starting.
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

const largeApiPayload = JSON.stringify({
  stock: { id: 1, stock_name: "美的集团", stock_code: "000333" },
  materials: Array.from({ length: 40 }, (_, index) => ({
    id: index + 1,
    material_title: `海外业务与核心产品进展第 ${index + 1} 条`,
    material_summary: "业绩稳健增长，海外订单与高端产品占比持续提升。"
  }))
});

function rawRequest(path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port: previewPort, path, method: "GET", headers },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks)
          });
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

before(async () => {
  apiServer = createServer((request, response) => {
    if (request.url === "/api/large-detail") {
      response.setHeader("Content-Type", "application/json; charset=utf-8");
      response.end(largeApiPayload);
      return;
    }
    if (request.url === "/api/events") {
      response.setHeader("Content-Type", "text/event-stream");
      response.end(`data: ${"event-payload-".repeat(120)}\n\n`);
      return;
    }
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ proxied: request.url === "/api/auth/me" }));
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

describe("production H5 runtime", () => {
  it("serves hashed assets without the Vite development client", async () => {
    const response = await fetch(`http://127.0.0.1:${previewPort}/`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /\/assets\/[^"']+\.[a-z0-9_-]+/i);
    assert.doesNotMatch(html, /\/@vite\/client|react-refresh/i);
    assert.doesNotMatch(readFileSync("dist/index.html", "utf8"), /\/@vite\/client|react-refresh/i);
  });

  it("keeps the API proxy active in production mode", async () => {
    const response = await fetch(`http://127.0.0.1:${previewPort}/api/auth/me`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { proxied: true });
  });

  it("compresses large JSON API responses with Brotli or Gzip while skipping tiny and SSE responses", async () => {
    const brResponse = await rawRequest("/api/large-detail", { "Accept-Encoding": "br, gzip" });
    assert.equal(brResponse.status, 200);
    assert.equal(brResponse.headers["content-encoding"], "br");
    assert.match(String(brResponse.headers.vary ?? ""), /Accept-Encoding/i);
    assert.ok(brResponse.body.length < Buffer.byteLength(largeApiPayload) / 3);
    assert.deepEqual(JSON.parse(brotliDecompressSync(brResponse.body).toString("utf8")), JSON.parse(largeApiPayload));

    const gzipResponse = await rawRequest("/api/large-detail", { "Accept-Encoding": "gzip" });
    assert.equal(gzipResponse.status, 200);
    assert.equal(gzipResponse.headers["content-encoding"], "gzip");
    assert.deepEqual(JSON.parse(gunzipSync(gzipResponse.body).toString("utf8")), JSON.parse(largeApiPayload));

    const tinyResponse = await rawRequest("/api/auth/me", { "Accept-Encoding": "br, gzip" });
    assert.equal(tinyResponse.status, 200);
    assert.equal(tinyResponse.headers["content-encoding"], undefined);

    const sseResponse = await rawRequest("/api/events", { "Accept-Encoding": "br, gzip" });
    assert.equal(sseResponse.status, 200);
    assert.equal(sseResponse.headers["content-encoding"], undefined);
  });

  it("compresses hashed assets and gives them immutable cache headers", async () => {
    const html = await fetch(`http://127.0.0.1:${previewPort}/`).then((response) => response.text());
    const assetPath = html.match(/\/(assets\/[^"']+\.js)/)?.[1];
    assert.ok(assetPath);

    const response = await fetch(`http://127.0.0.1:${previewPort}/${assetPath}`, {
      headers: { "Accept-Encoding": "br, gzip" }
    });
    assert.equal(response.headers.get("content-encoding"), "br");
    assert.match(response.headers.get("cache-control") ?? "", /public.*max-age=31536000.*immutable/);
    const encodedSize = Number(response.headers.get("content-length"));
    assert.ok(encodedSize > 0);
    assert.ok(encodedSize < statSync(`dist/${assetPath}`).size / 2);
  });

  it("keeps the initial route shell below the mobile transfer budget", () => {
    const html = readFileSync("dist/index.html", "utf8");
    const entryPath = html.match(/\/(assets\/[^"']+\.js)/)?.[1];
    assert.ok(entryPath);
    assert.ok(
      statSync(`dist/${entryPath}`).size < 300_000,
      "initial route shell must stay below 300KB before compression"
    );
  });
});
