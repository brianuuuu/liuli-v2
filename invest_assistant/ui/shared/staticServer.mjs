import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { brotliCompressSync, createBrotliCompress, createGzip, gzipSync, constants as zlibConstants } from "node:zlib";

const MIME_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".gif", "image/gif"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".md", "text/markdown; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".ttf", "font/ttf"],
  [".txt", "text/plain; charset=utf-8"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"]
]);

/** 后端回收 keep-alive 空闲连接时 undici 抛这些错，幂等请求重发一次即可。 */
const RETRYABLE_CODES = new Set(["UND_ERR_SOCKET", "ECONNRESET", "EPIPE"]);
const HOP_BY_HOP_REQUEST_HEADERS = new Set([
  "accept-encoding",
  "connection",
  "content-length",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
]);
const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "set-cookie",
  "transfer-encoding"
]);
const DEFAULT_MAX_BODY_BYTES = 20 * 1024 * 1024;
const MIN_API_COMPRESS_BYTES = 1024;

function parseAcceptEncodingWeight(raw) {
  const match = /;\s*q\s*=\s*([0-9.]+)/i.exec(raw);
  if (!match) return 1;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : 0;
}

function negotiateApiEncoding(acceptEncoding) {
  if (!acceptEncoding) return null;
  let brWeight = 0;
  let gzipWeight = 0;
  for (const part of String(acceptEncoding).split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const token = trimmed.split(";", 1)[0].trim().toLowerCase();
    const weight = parseAcceptEncodingWeight(trimmed);
    if (token === "br") brWeight = Math.max(brWeight, weight);
    else if (token === "gzip") gzipWeight = Math.max(gzipWeight, weight);
  }
  if (brWeight <= 0 && gzipWeight <= 0) return null;
  return brWeight >= gzipWeight ? "br" : "gzip";
}

function isCompressibleApiContentType(contentType) {
  const mime = String(contentType || "").split(";", 1)[0].trim().toLowerCase();
  if (!mime || mime === "text/event-stream") return false;
  return (
    mime === "application/json"
    || mime.endsWith("+json")
    || mime === "application/javascript"
    || mime === "text/javascript"
    || mime === "image/svg+xml"
    || mime.startsWith("text/")
  );
}

function appendVaryHeader(response, value) {
  const existing = response.getHeader("vary");
  if (!existing) {
    response.setHeader("Vary", value);
    return;
  }
  const parts = String(existing).split(",").map((item) => item.trim()).filter(Boolean);
  if (!parts.some((item) => item.toLowerCase() === value.toLowerCase())) {
    response.setHeader("Vary", [...parts, value].join(", "));
  }
}

function createApiCompressor(encoding) {
  if (encoding === "br") {
    return createBrotliCompress({
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 }
    });
  }
  return createGzip({ level: 6 });
}

function parseOption(args, name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

function errorCode(error) {
  return error?.code || error?.cause?.code || null;
}

function createHttpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function readRequestBody(request, maxBodyBytes) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    request.on("data", (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBodyBytes) {
        settled = true;
        request.resume();
        reject(createHttpError(413, "Payload Too Large"));
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (!settled) {
        settled = true;
        resolveBody(Buffer.concat(chunks));
      }
    });
    request.on("error", (error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
  });
}

async function fetchUpstream(target, init, retryable) {
  try {
    return await fetch(target, init);
  } catch (error) {
    if (!retryable || !RETRYABLE_CODES.has(errorCode(error))) throw error;
    console.warn(`[proxy] 上游连接已被回收，重试一次：${init.method} ${target}`);
    return fetch(target, init);
  }
}

function isBlockedStaticPath(decodedPathname) {
  if (decodedPathname.startsWith("/@") || decodedPathname.startsWith("/__vite")) return true;
  if (decodedPathname.endsWith(".map")) return true;
  return decodedPathname.split("/").some((segment) => segment.startsWith("."));
}

function applySecurityHeaders(response) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "SAMEORIGIN");
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
}

export function startStaticServer({
  label,
  defaultPort,
  distRoot = resolve("dist"),
  argv = process.argv.slice(2),
  env = process.env
}) {
  const host = parseOption(argv, "--host", "0.0.0.0");
  const port = Number(parseOption(argv, "--port", String(defaultPort)));
  const apiTarget = (env.VITE_API_PROXY_TARGET || "http://127.0.0.1:8000").replace(/\/$/, "");
  const maxBodyBytes = Number(env.STATIC_SERVER_MAX_BODY_BYTES || DEFAULT_MAX_BODY_BYTES);
  const resolvedDistRoot = resolve(distRoot);
  const compressedCache = new Map();

  function compressedBody(filePath, source, acceptEncoding) {
    const compressible = /\.(?:css|html|js|json|md|svg|txt)$/i.test(filePath);
    if (!compressible) return { body: source, encoding: null };
    if (acceptEncoding.includes("br")) {
      const key = `${filePath}:br`;
      if (!compressedCache.has(key)) {
        compressedCache.set(key, brotliCompressSync(source, {
          params: {
            [zlibConstants.BROTLI_PARAM_QUALITY]: 8
          }
        }));
      }
      return { body: compressedCache.get(key), encoding: "br" };
    }
    if (acceptEncoding.includes("gzip")) {
      const key = `${filePath}:gzip`;
      if (!compressedCache.has(key)) {
        compressedCache.set(key, gzipSync(source, { level: 9 }));
      }
      return { body: compressedCache.get(key), encoding: "gzip" };
    }
    return { body: source, encoding: null };
  }

  async function proxyApi(request, response, url) {
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (value !== undefined && !HOP_BY_HOP_REQUEST_HEADERS.has(name.toLowerCase())) {
        headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
    }
    headers.set("accept-encoding", "identity");
    if (request.headers.host) headers.set("x-forwarded-host", request.headers.host);
    headers.set("x-forwarded-proto", "http");
    const remoteAddress = request.socket?.remoteAddress;
    if (remoteAddress) {
      const existing = headers.get("x-forwarded-for");
      headers.set("x-forwarded-for", existing ? `${existing}, ${remoteAddress}` : remoteAddress);
    }

    const method = request.method || "GET";
    const idempotent = method === "GET" || method === "HEAD";
    const body = idempotent ? undefined : await readRequestBody(request, maxBodyBytes);
    const upstream = await fetchUpstream(
      `${apiTarget}${url.pathname}${url.search}`,
      { method, headers, body, redirect: "manual" },
      idempotent
    );

    response.statusCode = upstream.status;
    for (const [name, value] of upstream.headers) {
      if (!HOP_BY_HOP_RESPONSE_HEADERS.has(name.toLowerCase())) {
        response.setHeader(name, value);
      }
    }
    const cookies = upstream.headers.getSetCookie?.() || [];
    if (cookies.length > 0) response.setHeader("set-cookie", cookies);

    if (method === "HEAD" || !upstream.body) {
      response.end();
      return;
    }

    const rawLengthHeader = upstream.headers.get("content-length");
    const rawLength = rawLengthHeader === null ? null : Number(rawLengthHeader);
    const shouldCheckCompress =
      upstream.status >= 200
      && upstream.status !== 204
      && upstream.status !== 206
      && upstream.status !== 304
      && !upstream.headers.get("content-encoding")
      && !upstream.headers.has("content-range")
      && !/\bno-transform\b/i.test(upstream.headers.get("cache-control") || "")
      && isCompressibleApiContentType(upstream.headers.get("content-type"))
      && (rawLength === null || !Number.isFinite(rawLength) || rawLength >= MIN_API_COMPRESS_BYTES);
    const encoding = shouldCheckCompress
      ? negotiateApiEncoding(request.headers["accept-encoding"])
      : null;

    if (shouldCheckCompress) {
      appendVaryHeader(response, "Accept-Encoding");
    }
    if (encoding) {
      response.setHeader("Content-Encoding", encoding);
      const etag = response.getHeader("etag");
      if (typeof etag === "string" && etag.startsWith("\"")) {
        response.setHeader("ETag", `W/${etag}`);
      }
    }

    try {
      const upstreamStream = Readable.fromWeb(upstream.body);
      if (encoding) {
        await pipeline(upstreamStream, createApiCompressor(encoding), response);
      } else {
        await pipeline(upstreamStream, response);
      }
    } catch (error) {
      console.error(`[proxy] ${method} ${url.pathname} 响应中断：${errorCode(error) || error?.message}`);
      response.destroy();
    }
  }

  async function serveStatic(request, response, decodedPathname) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.setHeader("Allow", "GET, HEAD");
      applySecurityHeaders(response);
      response.writeHead(405).end("Method Not Allowed");
      return;
    }
    if (isBlockedStaticPath(decodedPathname)) {
      applySecurityHeaders(response);
      response.writeHead(404).end("Not Found");
      return;
    }

    const relativePath = decodedPathname === "/" ? "index.html" : decodedPathname.replace(/^\/+/, "");
    let filePath = resolve(resolvedDistRoot, relativePath);
    if (!filePath.startsWith(`${resolvedDistRoot}${sep}`) && filePath !== resolvedDistRoot) {
      applySecurityHeaders(response);
      response.writeHead(403).end("Forbidden");
      return;
    }

    let fileStat = await stat(filePath).catch(() => null);
    if (!fileStat?.isFile()) {
      if (decodedPathname.startsWith("/assets/")) {
        applySecurityHeaders(response);
        response.writeHead(404).end("Not Found");
        return;
      }
      filePath = resolve(resolvedDistRoot, "index.html");
      fileStat = await stat(filePath).catch(() => null);
    }
    if (!fileStat?.isFile()) {
      applySecurityHeaders(response);
      response.writeHead(503).end("Run npm run build before npm run serve.");
      return;
    }

    const source = await readFile(filePath);
    const { body, encoding } = compressedBody(
      filePath,
      source,
      request.headers["accept-encoding"] || ""
    );
    const immutable = decodedPathname.startsWith("/assets/");
    applySecurityHeaders(response);
    response.setHeader(
      "Cache-Control",
      immutable ? "public, max-age=31536000, immutable" : "no-cache"
    );
    response.setHeader("Content-Type", MIME_TYPES.get(extname(filePath)) || "application/octet-stream");
    response.setHeader("Content-Length", body.length);
    response.setHeader("Vary", "Accept-Encoding");
    if (encoding) response.setHeader("Content-Encoding", encoding);
    if (request.method === "HEAD") response.end();
    else response.end(body);
  }

  const server = createServer(async (request, response) => {
    try {
      const rawUrl = request.url || "/";
      if (!rawUrl.startsWith("/") || rawUrl.startsWith("//")) {
        applySecurityHeaders(response);
        response.writeHead(400).end("Bad Request");
        return;
      }
      const rawPathname = rawUrl.split(/[?#]/, 1)[0];
      let url;
      let rawDecodedPathname;
      let decodedPathname;
      try {
        rawDecodedPathname = decodeURIComponent(rawPathname);
        url = new URL(rawUrl, "http://localhost");
        decodedPathname = decodeURIComponent(url.pathname);
      } catch {
        applySecurityHeaders(response);
        response.writeHead(400).end("Bad Request");
        return;
      }
      if (
        rawDecodedPathname.includes("\0")
        || rawDecodedPathname.includes("\\")
        || rawDecodedPathname.split("/").includes("..")
        || decodedPathname.includes("\0")
        || decodedPathname.includes("\\")
        || decodedPathname.split("/").includes("..")
      ) {
        applySecurityHeaders(response);
        response.writeHead(400).end("Bad Request");
        return;
      }

      if (decodedPathname === "/api" || decodedPathname.startsWith("/api/")) {
        await proxyApi(request, response, url);
      } else {
        await serveStatic(request, response, decodedPathname);
      }
    } catch (error) {
      if (error?.statusCode) {
        if (!response.writableEnded && !response.destroyed) {
          if (!response.headersSent) response.writeHead(error.statusCode);
          response.end(error.message);
        }
        return;
      }
      console.error(error);
      if (response.writableEnded || response.destroyed) return;
      if (!response.headersSent) response.writeHead(502);
      response.end("Bad Gateway");
    }
  });

  server.on("clientError", (_error, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  });

  process.on("uncaughtException", (error) => {
    console.error(`[fatal] ${label} 未捕获异常，服务继续运行：`, error);
  });
  process.on("unhandledRejection", (reason) => {
    console.error(`[fatal] ${label} 未处理的 Promise 拒绝：`, reason);
  });

  server.listen(port, host, () => {
    console.log(`${label} production server listening on http://${host}:${port}`);
  });

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => server.close(() => process.exit(0)));
  }

  return server;
}
