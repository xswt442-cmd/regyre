import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const webDist = path.join(root, "web", "dist");
const executable = fileURLToPath(new URL(
  process.platform === "win32" ? "../../bin/regyre-e2e.exe" : "../../bin/regyre-e2e",
  import.meta.url,
));
let built = false;

function requireEnvironment(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Set ${name} to a dedicated empty PostgreSQL database.`);
  }
  return value;
}

async function ensureBinary() {
  const binary = process.env.REGYRE_E2E_BINARY ?? executable;
  if (!process.env.REGYRE_E2E_BINARY && !built) {
    await mkdir(new URL("../../bin/", import.meta.url), { recursive: true });
    execFileSync("go", ["build", "-o", binary, "./cmd/regyre"], {
      cwd: root,
      stdio: "inherit",
    });
    built = true;
  }
  return binary;
}

async function launchRegyre({ databaseURL, address, environment = {} }) {
  const binary = await ensureBinary();
  const child = spawn(binary, [], {
    cwd: root,
    env: {
      ...process.env,
      ...environment,
      DATABASE_URL: databaseURL,
      REGYRE_ADDR: address,
    },
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  let logs = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    logs = (logs + chunk).slice(-8000);
  });
  const exited = once(child, "close").then(([code, signal]) => ({ code, signal }));
  let stopped = false;

  async function stop() {
    if (stopped) {
      return;
    }
    stopped = true;
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      child.kill();
    }
    await exited;
  }

  try {
    await once(child, "spawn");
  } catch (error) {
    await stop();
    throw error;
  }

  return {
    child,
    origin: "http://" + address,
    logs: () => logs,
    stop,
  };
}

function requestURL(url, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const target = url instanceof URL ? url : new URL(url);
    const request = httpRequest(target, { method, headers }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        resolve({
          status: response.statusCode,
          headers: response.headers,
          body: Buffer.concat(chunks),
        });
      });
    });
    request.on("error", reject);
    if (body !== undefined) {
      request.write(body);
    }
    request.end();
  });
}

async function waitForReady(server, { origin, headers }) {
  const deadline = Date.now() + 30_000;
  let lastError;
  while (
    Date.now() < deadline &&
    server.child.exitCode === null &&
    server.child.signalCode === null
  ) {
    if (!server.logs().includes("regyre listening at " + origin)) {
      await delay(100);
      continue;
    }
    try {
      const response = await requestURL(origin + "/readyz", {
        headers,
      });
      if (response.status === 200) {
        const payload = JSON.parse(response.body.toString("utf8"));
        if (payload.ready) {
          return;
        }
      }
      lastError = new Error("readiness returned " + response.status);
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  throw new Error("regyre did not become ready.\n" + server.logs(), {
    cause: lastError,
  });
}

function parseLoopbackAddress(address) {
  const match = /^(127\.0\.0\.1|localhost):(\d+)$/.exec(address);
  if (!match) {
    throw new Error(`E2E gateway address must bind IPv4 loopback: ${address}`);
  }
  return {
    host: match[1],
    port: Number(match[2]),
  };
}

const contentTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".js", "text/javascript; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".woff2", "font/woff2"],
]);

async function serveStatic(incoming, outgoing, staticRoot) {
  if (
    !staticRoot ||
    (incoming.method !== "GET" && incoming.method !== "HEAD")
  ) {
    return false;
  }
  const pathname = new URL(incoming.url, "http://gateway.invalid").pathname;
  if (
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname === "/mcp" ||
    pathname === "/readyz"
  ) {
    return false;
  }

  let filename;
  if (pathname.startsWith("/assets/")) {
    filename = path.resolve(staticRoot, "." + pathname);
    if (!filename.startsWith(staticRoot + path.sep)) {
      outgoing.writeHead(404).end();
      return true;
    }
  } else if (
    pathname === "/" ||
    /^\/books\/[^/]+(?:\/(?:graph|compare))?\/?$/.test(pathname)
  ) {
    filename = path.join(staticRoot, "index.html");
  } else {
    outgoing.writeHead(404).end();
    return true;
  }

  try {
    const body = await readFile(filename);
    outgoing.writeHead(200, {
      "Content-Type": contentTypes.get(path.extname(filename)) ?? "application/octet-stream",
      "Content-Length": body.byteLength,
      "Cache-Control": filename.endsWith("index.html") ? "no-cache" : "public, max-age=31536000, immutable",
    });
    outgoing.end(incoming.method === "HEAD" ? undefined : body);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
    outgoing.writeHead(404).end();
  }
  return true;
}

async function startGateway({
  upstreamOrigin,
  publicOrigin,
  originHost,
  gatewaySecret,
  client,
  address = "127.0.0.1:0",
  rewriteOrigin = true,
  staticRoot,
}) {
  const listen = parseLoopbackAddress(address);
  const gateway = createServer(async (incoming, outgoing) => {
    if (await serveStatic(incoming, outgoing, staticRoot)) {
      return;
    }
    const headers = { ...incoming.headers };
    for (const name of Object.keys(headers)) {
      if (name.startsWith("x-regyre-")) {
        delete headers[name];
      }
    }
    headers.host = originHost;
    if (gatewaySecret) {
      headers["x-regyre-gateway-secret"] = gatewaySecret;
    }
    const clientName = typeof client === "function" ? client(incoming) : client;
    if (clientName) {
      headers["x-regyre-client"] = clientName;
    }
    if (rewriteOrigin && headers.origin) {
      headers.origin = publicOrigin;
    }

    const upstream = httpRequest(
      new URL(incoming.url, upstreamOrigin),
      { method: incoming.method, headers },
      (response) => {
        outgoing.writeHead(response.statusCode, response.headers);
        response.pipe(outgoing);
      },
    );
    upstream.on("error", () => {
      if (!outgoing.headersSent) {
        outgoing.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      }
      outgoing.end("upstream unavailable");
    });
    incoming.pipe(upstream);
  });

  try {
    gateway.listen(listen.port, listen.host);
    await once(gateway, "listening");
  } catch (error) {
    gateway.close();
    throw error;
  }

  const bound = gateway.address();
  if (!bound || typeof bound === "string") {
    gateway.close();
    throw new Error("E2E gateway did not expose a TCP address.");
  }
  let stopped = false;

  return {
    origin: `http://${listen.host}:${bound.port}`,
    async stop() {
      if (stopped) {
        return;
      }
      stopped = true;
      await new Promise((resolve, reject) => {
        gateway.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

export async function startRegyre() {
  const databaseURL = requireEnvironment("REGYRE_E2E_DATABASE_URL");
  const address = process.env.REGYRE_E2E_ADDR ?? "127.0.0.1:8083";
  const server = await launchRegyre({ databaseURL, address });
  try {
    await waitForReady(server, { origin: server.origin, headers: {} });
    return {
      origin: server.origin,
      endpoint: server.origin + "/mcp",
      stop: server.stop,
    };
  } catch (error) {
    await server.stop();
    throw error;
  }
}

export async function startHostedRegyre({
  databaseURL = requireEnvironment("REGYRE_E2E_HOSTED_DATABASE_URL"),
  upstreamAddress = process.env.REGYRE_E2E_HOSTED_UPSTREAM_ADDR ?? "127.0.0.1:8083",
  gatewayAddress = process.env.REGYRE_E2E_HOSTED_ADDR ?? "localhost:8084",
  publicOrigin = "https://reader.example.test",
  originHost = "origin.example.test",
  gatewaySecret = randomBytes(32).toString("hex"),
  ownerEmail = "owner@example.test",
  ownerPassword = randomBytes(10).toString("hex"),
} = {}) {
  const parsedPublicOrigin = new URL(publicOrigin);
  if (
    parsedPublicOrigin.protocol !== "https:" ||
    parsedPublicOrigin.origin !== publicOrigin
  ) {
    throw new Error("REGYRE_PUBLIC_ORIGIN must be an exact HTTPS origin.");
  }
  if (!/^[0-9a-f]{64}$/.test(gatewaySecret)) {
    throw new Error("Hosted E2E gateway secret must be 64 lowercase hexadecimal characters.");
  }
  if (ownerPassword.length !== 20) {
    throw new Error("Hosted E2E owner password must be exactly 20 characters.");
  }

  const server = await launchRegyre({
    databaseURL,
    address: upstreamAddress,
    environment: {
      REGYRE_MODE: "hosted",
      REGYRE_PUBLIC_ORIGIN: publicOrigin,
      REGYRE_ORIGIN_HOST: originHost,
      REGYRE_GATEWAY_SECRET: gatewaySecret,
      REGYRE_OWNER_EMAIL: ownerEmail,
      REGYRE_OWNER_PASSWORD: ownerPassword,
    },
  });
  const gatewayHeaders = {
    Host: originHost,
    "X-Regyre-Gateway-Secret": gatewaySecret,
    "X-Regyre-Client": "owner",
  };
  let browserGateway;

  try {
    await waitForReady(server, {
      origin: server.origin,
      headers: gatewayHeaders,
    });
    browserGateway = await startGateway({
      upstreamOrigin: server.origin,
      publicOrigin,
      originHost,
      gatewaySecret,
      client: (incoming) => (incoming.url.startsWith("/mcp") ? "agent" : "owner"),
      address: gatewayAddress,
      staticRoot: webDist,
    });
  } catch (error) {
    if (browserGateway) {
      await browserGateway.stop();
    }
    await server.stop();
    throw error;
  }

  let stopped = false;
  return {
    origin: browserGateway.origin,
    endpoint: browserGateway.origin + "/mcp",
    upstreamOrigin: server.origin,
    publicOrigin,
    originHost,
    gatewaySecret,
    ownerEmail,
    ownerPassword,
    request(path, options) {
      return requestURL(new URL(path, server.origin), options);
    },
    gatewayRequest(path, options) {
      return requestURL(new URL(path, browserGateway.origin), options);
    },
    startGateway(options = {}) {
      return startGateway({
        upstreamOrigin: server.origin,
        publicOrigin,
        originHost,
        gatewaySecret,
        client: "agent",
        ...options,
      });
    },
    async stop() {
      if (stopped) {
        return;
      }
      stopped = true;
      await browserGateway.stop();
      await server.stop();
    },
  };
}
