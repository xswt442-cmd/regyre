#!/usr/bin/env node

import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, copyFile, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const testplace = path.join(root, "testplace");
const requestTimeout = 5_000;
const readyTimeout = 30_000;

let baseURL;

class SmokeError extends Error {}

function fail(message) {
  throw new SmokeError(message);
}

function assert(condition, message) {
  if (!condition) {
    fail(message);
  }
}

function isProcessRunning(process) {
  return process.exitCode === null && process.signalCode === null;
}

function captureOutput(process) {
  let output = "";
  const append = (chunk) => {
    output += chunk.toString();
    if (output.length > 20_000) {
      output = output.slice(-20_000);
    }
  };
  process.stdout.on("data", append);
  process.stderr.on("data", append);
  return () => output;
}

async function stopProcess(process) {
  if (!isProcessRunning(process)) {
    return;
  }
  process.kill();
  const timerController = new AbortController();
  const timeout = delay(5_000, undefined, {
    ref: false,
    signal: timerController.signal,
  }).catch(() => {});
  try {
    await Promise.race([once(process, "exit"), timeout]);
  } finally {
    timerController.abort();
  }
  if (isProcessRunning(process)) {
    process.kill("SIGKILL");
    await once(process, "exit");
  }
}

function cleanEnvironment(databasePath, address) {
  const environment = { ...process.env };
  for (const name of Object.keys(environment)) {
    if (/^(DATABASE_URL|REGYRE_)/i.test(name)) {
      delete environment[name];
    }
  }
  environment.REGYRE_MODE = "local";
  environment.REGYRE_ADDR = address;
  environment.REGYRE_SQLITE_PATH = databasePath;
  environment.REGYRE_OPEN = "0";
  environment.NO_COLOR = "1";
  return environment;
}

async function startApplication(executable, directory, databasePath) {
  const port = await availablePort();
  const address = `127.0.0.1:${port}`;
  const process = spawn(executable, [], {
    cwd: directory,
    env: cleanEnvironment(databasePath, address),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const output = captureOutput(process);
  await Promise.race([
    once(process, "spawn"),
    once(process, "error").then(([error]) => Promise.reject(error)),
  ]);
  return {
    process,
    baseURL: `http://${address}`,
    output,
  };
}

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(address && typeof address === "object", "could not allocate a loopback port");
  const { port } = address;
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

function request(method, target, options = {}) {
  const {
    body,
    headers = {},
    timeout = requestTimeout,
  } = options;
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const requestHeaders = { ...headers };
  if (payload !== undefined) {
    requestHeaders["Content-Type"] = "application/json";
    requestHeaders["Content-Length"] = Buffer.byteLength(payload);
  }

  return new Promise((resolve, reject) => {
    const req = http.request(new URL(target, baseURL), {
      method,
      headers: requestHeaders,
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks),
        });
      });
    });
    req.setTimeout(timeout, () => {
      req.destroy(new Error(`${method} ${target} timed out after ${timeout}ms`));
    });
    req.once("error", reject);
    req.end(payload);
  });
}

function parseJSON(response, description) {
  try {
    return JSON.parse(response.body.toString("utf8"));
  } catch {
    fail(`${description} returned invalid JSON with HTTP ${response.status}`);
  }
}

async function jsonRequest(method, target, body, expectedStatus = 200) {
  const response = await request(method, target, { body });
  const value = parseJSON(response, `${method} ${target}`);
  if (response.status !== expectedStatus) {
    fail(`${method} ${target} returned HTTP ${response.status}: ${JSON.stringify(value)}`);
  }
  return value;
}

async function waitUntilReady(application) {
  const deadline = Date.now() + readyTimeout;
  let lastError;
  while (Date.now() < deadline) {
    if (!isProcessRunning(application.process)) {
      fail(
        `regyre exited with code ${application.process.exitCode}\n${application.output()}`,
      );
    }
    try {
      const response = await request("GET", "/readyz", { timeout: 1_000 });
      if (
        response.status === 200 &&
        JSON.stringify(parseJSON(response, "GET /readyz")) === '{"ready":true}'
      ) {
        return;
      }
      lastError = new Error(`GET /readyz returned HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await delay(200);
  }
  fail(
    `regyre did not become ready within ${readyTimeout}ms: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }\n${application.output()}`,
  );
}

async function page(target) {
  const response = await request("GET", target);
  const body = response.body.toString("utf8");
  if (response.status !== 200 || !body.includes('<div id="root"></div>')) {
    fail(`${target} did not return the embedded frontend entry point, HTTP ${response.status}`);
  }
  return body;
}

async function verifyFrontend(bookID, branchID, eventID) {
  const index = await page("/");
  const assets = new Set(
    [...index.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]),
  );
  assert(assets.size > 0, "embedded frontend index references no built assets");
  for (const asset of assets) {
    const response = await request("GET", asset);
    assert(
      response.status === 200 && response.body.length > 0,
      `embedded frontend asset ${asset} returned HTTP ${response.status}`,
    );
  }
  await page(`/books/${encodeURIComponent(bookID)}?branch=${encodeURIComponent(branchID)}`);
  await page(
    `/books/${encodeURIComponent(bookID)}/graph?branch=${encodeURIComponent(branchID)}&event=${encodeURIComponent(eventID)}`,
  );
}

function parseMCPResponse(response) {
  const body = response.body.toString("utf8");
  const dataLines = body
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim());
  const raw = dataLines.length > 0 ? dataLines.at(-1) : body;
  try {
    return JSON.parse(raw);
  } catch {
    fail(`MCP returned invalid JSON with HTTP ${response.status}: ${body.slice(0, 2_000)}`);
  }
}

async function mcpRequest(message, sessionID, protocolVersion) {
  const headers = {
    Accept: "application/json, text/event-stream",
    Origin: baseURL,
  };
  if (sessionID) {
    headers["Mcp-Session-Id"] = sessionID;
  }
  if (protocolVersion) {
    headers["MCP-Protocol-Version"] = protocolVersion;
  }
  return request("POST", "/mcp", { body: message, headers });
}

function mcpResult(response, description) {
  const value = parseMCPResponse(response);
  if (response.status !== 200 || value.error) {
    fail(`${description} failed with HTTP ${response.status}: ${JSON.stringify(value)}`);
  }
  return value.result;
}

function structuredToolResult(result, toolName) {
  if (result.isError) {
    fail(`${toolName} returned an MCP error: ${JSON.stringify(result)}`);
  }
  if (result.structuredContent) {
    return result.structuredContent;
  }
  const text = result.content?.find((item) => item.type === "text")?.text;
  if (text) {
    return JSON.parse(text);
  }
  fail(`${toolName} returned no structured result`);
}

async function initializeMCP() {
  const initialized = await mcpRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "regyre-smoke", version: "1" },
    },
  });
  const result = mcpResult(initialized, "MCP initialize");
  assert(
    result.serverInfo?.name === "regyre",
    `MCP initialize returned server ${JSON.stringify(result.serverInfo)}`,
  );
  const sessionID = initialized.headers["mcp-session-id"];
  assert(typeof sessionID === "string" && sessionID.length > 0, "MCP initialize returned no session ID");

  const notification = await mcpRequest({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  }, sessionID, result.protocolVersion);
  assert(
    notification.status === 202 || notification.status === 204,
    `MCP initialized notification returned HTTP ${notification.status}`,
  );

  const listed = await mcpRequest({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
  }, sessionID, result.protocolVersion);
  const tools = mcpResult(listed, "MCP tools/list").tools ?? [];
  assert(
    tools.some((tool) => tool.name === "append_events"),
    "MCP tools/list does not include append_events",
  );
  return { sessionID, protocolVersion: result.protocolVersion };
}

async function callMCPAppend(session, arguments_) {
  const response = await mcpRequest({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "append_events",
      arguments: arguments_,
    },
  }, session.sessionID, session.protocolVersion);
  return structuredToolResult(mcpResult(response, "MCP append_events"), "append_events");
}

async function verifyBookAndBranches() {
  const title = `regyre smoke ${Date.now()}`;
  const book = await jsonRequest("POST", "/api/books", {
    title,
    description: "Single-binary SQLite smoke test",
  }, 201);
  assert(typeof book.id === "string", "book creation response lacks an ID");
  assert(typeof book.baselineBranchId === "string", "book creation response lacks a baseline branch ID");
  const bookID = book.id;
  const baselineID = book.baselineBranchId;

  const baselineBatch = await jsonRequest(
    "POST",
    `/api/books/${bookID}/branches/${baselineID}/events`,
    {
      expectedRevision: book.revision,
      operationId: "smoke-baseline",
      expectedHeadId: null,
      events: [{
        key: "root",
        title: "Baseline event",
        body: "The baseline event is revised before branching.",
        sources: [{ label: "Initial source", url: "https://example.test/initial" }],
      }],
      causality: [],
    },
    201,
  );
  const rootEventID = baselineBatch.eventIds.root;
  assert(typeof rootEventID === "string", "baseline append returned no root event ID");

  const revised = await jsonRequest(
    "PATCH",
    `/api/books/${bookID}/branches/${baselineID}/events/${rootEventID}`,
    {
      event: {
        title: "Revised baseline event",
        body: "The revised baseline event carries its source into both branches.",
        displayTime: "1901",
        sources: [{ label: "Revised source", url: "https://example.test/revised" }],
      },
      expectedRevision: book.revision,
      expectedHeadId: rootEventID,
    },
  );
  assert(revised.confirmationRequired === false, "single-branch revision unexpectedly required confirmation");

  const fork = await jsonRequest(
    "POST",
    `/api/books/${bookID}/branches/${baselineID}/forks`,
    {
      name: "Agent continuation",
      hypothesis: "The revised event supports an independent continuation.",
      eventId: rootEventID,
    },
    201,
  );
  assert(fork.parentBranchId === baselineID, "fork does not reference the baseline branch");
  assert(fork.headEventId === rootEventID, "fork does not start at the selected event");

  const childBatch = await jsonRequest(
    "POST",
    `/api/books/${bookID}/branches/${fork.id}/events`,
    {
      expectedRevision: revised.revision,
      operationId: "smoke-child-batch",
      expectedHeadId: rootEventID,
      events: [
        {
          key: "observation",
          title: "Continuation observation",
          body: "The first continuation records the observation.",
          sources: [],
        },
        {
          key: "inference",
          title: "Continuation inference",
          body: "The second continuation uses an explicit causal edge.",
          sources: [{ label: "Smoke evidence", url: "https://example.test/evidence" }],
        },
      ],
      causality: [{
        source: { key: "observation" },
        targetKey: "inference",
        explanation: "The inference follows from the recorded observation.",
      }],
    },
    201,
  );
  assert(
    childBatch.causality?.length === 1,
    "explicit causal edge was not stored with the batch",
  );
  const childHeadID = childBatch.headEventId;

  const temporary = await jsonRequest(
    "POST",
    `/api/books/${bookID}/branches/${baselineID}/forks`,
    {
      name: "Temporary branch",
      hypothesis: "This branch exists only to verify safe deletion.",
      eventId: rootEventID,
    },
    201,
  );
  const deleted = await jsonRequest(
    "DELETE",
    `/api/books/${bookID}/branches/${temporary.id}`,
    {
      confirm: true,
      expectedRevision: revised.revision,
      expectedHeadId: rootEventID,
    },
  );
  assert(deleted.revision > revised.revision, "branch deletion did not advance the book revision");

  return { title, bookID, baselineID, forkID: fork.id, rootEventID, childHeadID };
}

async function verifyArchiveRoundTrip(bookID, title) {
  const exportedResponse = await request(
    "GET",
    `/api/books/${bookID}/export?format=json`,
  );
  assert(exportedResponse.status === 200, `JSON export returned HTTP ${exportedResponse.status}`);
  const archive = parseJSON(exportedResponse, "JSON export");
  assert(archive.formatVersion === "regyre.book.v1", "JSON export has an unexpected format version");
  assert(archive.branches.length === 2, "JSON export did not retain the two live branches");
  assert(archive.events.length === 3, "JSON export did not retain all live events");
  assert(archive.causalEdges.length === 1, "JSON export lost the explicit causal edge");

  const markdownResponse = await request(
    "GET",
    `/api/books/${bookID}/export?format=markdown`,
  );
  const markdown = markdownResponse.body.toString("utf8");
  assert(markdownResponse.status === 200, `Markdown export returned HTTP ${markdownResponse.status}`);
  assert(markdown.includes(title), "Markdown export lost the book title");
  assert(markdown.includes("Continuation inference"), "Markdown export lost a branch event");

  const imported = await jsonRequest("POST", "/api/books/import", archive, 201);
  assert(imported.book.id !== bookID, "JSON import reused the source book ID");
  assert(imported.book.visibility === "private", "JSON import did not create a private book");
  const importedGraph = await jsonRequest("GET", `/api/books/${imported.book.id}/graph`);
  assert(importedGraph.branches.length === 2, "imported graph lost a branch");
  assert(importedGraph.events.length === 3, "imported graph lost an event");
  assert(importedGraph.causality.length === 1, "imported graph lost a causal edge");
  return imported.book.id;
}

async function verifyMCPHandoff(bookID, forkID, childHeadID) {
  const beforeMCP = await jsonRequest(
    "GET",
    `/api/books/${bookID}/branches/${forkID}`,
  );
  const session = await initializeMCP();
  const mcpAppend = await callMCPAppend(session, {
    bookId: bookID,
    branchId: forkID,
    operationId: "smoke-mcp-handoff",
    expectedRevision: beforeMCP.revision,
    expectedHeadId: childHeadID,
    events: [{
      key: "handoff",
      title: "MCP handoff continuation",
      body: "An external MCP session continued the branch after HTTP writes.",
      sources: [{ label: "MCP smoke", url: "https://example.test/mcp" }],
    }],
    causality: [],
  });
  assert(typeof mcpAppend.headEventId === "string", "MCP append returned no head event ID");
  assert(
    mcpAppend.eventUrls?.[mcpAppend.headEventId],
    "MCP append returned no reader URL for the new head",
  );

  const afterMCP = await jsonRequest(
    "GET",
    `/api/books/${bookID}/branches/${forkID}`,
  );
  assert(
    afterMCP.events.some((event) => event.title === "MCP handoff continuation"),
    "HTTP history does not show the MCP continuation",
  );
  assert(afterMCP.branch.headEventId === mcpAppend.headEventId, "MCP append did not advance the branch head");
  return {
    mcpEventID: mcpAppend.headEventId,
    readerPath: new URL(mcpAppend.readerUrl).pathname + new URL(mcpAppend.readerUrl).search,
  };
}

async function verifyWorkflow() {
  const state = await verifyBookAndBranches();
  const importedBookID = await verifyArchiveRoundTrip(state.bookID, state.title);
  const mcp = await verifyMCPHandoff(state.bookID, state.forkID, state.childHeadID);
  return {
    bookID: state.bookID,
    baselineID: state.baselineID,
    forkID: state.forkID,
    rootEventID: state.rootEventID,
    mcpEventID: mcp.mcpEventID,
    importedBookID,
    readerPath: mcp.readerPath,
  };
}

async function verifyRestart(executable, directory, databasePath, workflow) {
  const database = await stat(databasePath);
  assert(database.size > 0, "SQLite database file is empty");

  const application = await startApplication(executable, directory, databasePath);
  try {
    baseURL = application.baseURL;
    await waitUntilReady(application);
    const history = await jsonRequest(
      "GET",
      `/api/books/${workflow.bookID}/branches/${workflow.forkID}`,
    );
    assert(
      history.events.some((event) => event.id === workflow.mcpEventID),
      "restarted binary did not retain the MCP continuation",
    );
    assert(
      history.branch.headEventId === workflow.mcpEventID,
      "restarted binary did not retain the branch head",
    );
    await page(workflow.readerPath);
    const imported = await jsonRequest("GET", `/api/books/${workflow.importedBookID}/graph`);
    assert(imported.events.length === 3, "restarted binary lost the imported graph");
  } finally {
    await stopProcess(application.process);
  }
}

async function main() {
  const binaryArgument = process.argv[2];
  if (!binaryArgument || process.argv.length > 3) {
    fail("usage: node scripts/smoke.mjs <binary>");
  }

  const binary = path.resolve(process.cwd(), binaryArgument);
  let binaryStat;
  try {
    binaryStat = await stat(binary);
  } catch {
    fail(`binary does not exist: ${binary}`);
  }
  assert(binaryStat.isFile(), `binary is not a file: ${binary}`);

  await mkdir(testplace, { recursive: true });
  const directory = await mkdtemp(path.join(testplace, "regyre-smoke-"));
  const executableName = path.basename(binary);
  const executable = path.join(directory, executableName);
  const databasePath = path.join(directory, "regyre.db");
  let application;

  try {
    await copyFile(binary, executable);
    if (process.platform !== "win32") {
      await chmod(executable, 0o755);
    }

    application = await startApplication(executable, directory, databasePath);
    baseURL = application.baseURL;
    await waitUntilReady(application);
    const workflow = await verifyWorkflow();
    await verifyFrontend(workflow.bookID, workflow.forkID, workflow.mcpEventID);
    await stopProcess(application.process);
    application = undefined;

    await verifyRestart(executable, directory, databasePath, workflow);

    const result = {
      status: "smoke passed",
      binary,
      database: "SQLite",
      checks: [
        "readyz",
        "embedded frontend and assets",
        "book creation",
        "baseline batch append",
        "event revision and sources",
        "branch fork",
        "explicit causal batch continuation",
        "childless branch deletion",
        "JSON and Markdown export",
        "JSON import",
        "MCP initialize, tools/list, and append_events handoff",
        "restart persistence and deep-link read",
      ],
      bookId: workflow.bookID,
      branchId: workflow.forkID,
      mcpEventId: workflow.mcpEventID,
      importedBookId: workflow.importedBookID,
    };
    console.log(JSON.stringify(result, null, 2));
  } finally {
    if (application) {
      await stopProcess(application.process);
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof SmokeError) {
    console.error(`smoke failed: ${error.message}`);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
}
