// Protocol-level tests: spawn the real server and speak JSON-RPC 2.0
// (newline-delimited JSON) to it over stdio, exactly like an MCP client.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");

class McpClient {
  constructor(configPath) {
    this.child = spawn("node", [CLI, "serve", configPath], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.pending = new Map();
    this.nextId = 1;
    this.buffered = [];
    this.waiters = [];
    const rl = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      if (line.trim() === "") return;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        this.pending.get(msg.id)(msg);
        this.pending.delete(msg.id);
      } else {
        this.buffered.push(msg);
      }
    });
  }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 8000);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  sendRaw(text) {
    this.child.stdin.write(text + "\n");
  }

  /** Wait until at least n unmatched messages have arrived (e.g. an error with id null). */
  async waitForBuffered(n, ms = 3000) {
    const start = Date.now();
    while (this.buffered.length < n) {
      if (Date.now() - start > ms) throw new Error("timed out waiting for a response");
      await new Promise((r) => setTimeout(r, 20));
    }
    return this.buffered;
  }

  close() {
    this.child.stdin.end();
    this.child.kill();
  }
}

let dir;
let mainConfig;
let fastTimeoutConfig;
let tinyOutputConfig;

before(() => {
  dir = mkdtempSync(join(tmpdir(), "mcp-wrap-test-"));
  const tools = [
    {
      name: "echo",
      description: "Echo text back",
      command: "echo",
      args: ["{text}"],
      arguments: { text: { type: "string", required: true } },
    },
    {
      name: "fail",
      description: "Print to stderr and exit 3",
      command: "node",
      args: ["-e", "console.error('boom'); process.exit(3)"],
      arguments: {},
    },
    {
      name: "sleep",
      description: "Sleep far longer than the test timeout",
      command: "node",
      args: ["-e", "setTimeout(() => {}, 60000)"],
      arguments: {},
    },
    {
      name: "flood",
      description: "Print far more than the tiny output cap",
      command: "node",
      args: ["-e", "process.stdout.write('x'.repeat(200000))"],
      arguments: {},
    },
  ];
  mainConfig = join(dir, "main.json");
  writeFileSync(mainConfig, JSON.stringify({ name: "test-server", version: "9.9.9", tools }));
  fastTimeoutConfig = join(dir, "fast.json");
  writeFileSync(
    fastTimeoutConfig,
    JSON.stringify({ name: "fast-server", timeoutMs: 300, tools }),
  );
  tinyOutputConfig = join(dir, "tiny.json");
  writeFileSync(
    tinyOutputConfig,
    JSON.stringify({ name: "tiny-server", maxOutputBytes: 1024, tools }),
  );
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("initialize returns protocol version, capabilities and serverInfo", async () => {
  const client = new McpClient(mainConfig);
  try {
    const res = await client.request("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    assert.equal(res.result.protocolVersion, "2025-03-26");
    assert.ok("tools" in res.result.capabilities);
    assert.deepEqual(res.result.serverInfo, { name: "test-server", version: "9.9.9" });
  } finally {
    client.close();
  }
});

test("notifications/initialized is silent and ping answers {}", async () => {
  const client = new McpClient(mainConfig);
  try {
    client.sendRaw(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
    const res = await client.request("ping");
    assert.deepEqual(res.result, {});
    assert.equal(res.id, 1); // the ping response is the FIRST response: the notification produced none
  } finally {
    client.close();
  }
});

test("tools/list matches the config, with generated inputSchema", async () => {
  const client = new McpClient(mainConfig);
  try {
    const res = await client.request("tools/list");
    const names = res.result.tools.map((t) => t.name);
    assert.deepEqual(names, ["echo", "fail", "sleep", "flood"]);
    const echo = res.result.tools[0];
    assert.equal(echo.inputSchema.type, "object");
    assert.deepEqual(echo.inputSchema.required, ["text"]);
    assert.equal(echo.inputSchema.properties.text.type, "string");
  } finally {
    client.close();
  }
});

test("tools/call runs the command and returns its output as MCP text content", async () => {
  const client = new McpClient(mainConfig);
  try {
    const res = await client.request("tools/call", {
      name: "echo",
      arguments: { text: "hello mcp" },
    });
    assert.equal(res.result.isError, false);
    assert.equal(res.result.content[0].type, "text");
    assert.equal(res.result.content[0].text, "hello mcp");
  } finally {
    client.close();
  }
});

test("shell metacharacters in arguments are NOT interpreted (no shell)", async () => {
  const client = new McpClient(mainConfig);
  try {
    const payload = "a; rm -rf / $(whoami) `id` | cat && echo PWNED";
    const res = await client.request("tools/call", {
      name: "echo",
      arguments: { text: payload },
    });
    assert.equal(res.result.isError, false);
    assert.equal(res.result.content[0].text, payload);
  } finally {
    client.close();
  }
});

test("a command exiting non-zero yields isError with its stderr and exit code", async () => {
  const client = new McpClient(mainConfig);
  try {
    const res = await client.request("tools/call", { name: "fail", arguments: {} });
    assert.equal(res.result.isError, true);
    assert.ok(res.result.content[0].text.includes("boom"));
    assert.ok(res.result.content[0].text.includes("code 3"));
  } finally {
    client.close();
  }
});

test("an unknown method returns -32601", async () => {
  const client = new McpClient(mainConfig);
  try {
    const res = await client.request("resources/list");
    assert.equal(res.error.code, -32601);
  } finally {
    client.close();
  }
});

test("a request without an id returns -32600", async () => {
  const client = new McpClient(mainConfig);
  try {
    client.sendRaw(JSON.stringify({ jsonrpc: "2.0", method: "tools/list" }));
    const messages = await client.waitForBuffered(1);
    assert.equal(messages[0].error.code, -32600);
    assert.equal(messages[0].id, null);
  } finally {
    client.close();
  }
});

test("a non-JSON line returns -32700 parse error", async () => {
  const client = new McpClient(mainConfig);
  try {
    client.sendRaw("this is not json");
    const messages = await client.waitForBuffered(1);
    assert.equal(messages[0].error.code, -32700);
  } finally {
    client.close();
  }
});

test("missing or mistyped arguments return -32602", async () => {
  const client = new McpClient(mainConfig);
  try {
    const missing = await client.request("tools/call", { name: "echo", arguments: {} });
    assert.equal(missing.error.code, -32602);
    const mistyped = await client.request("tools/call", {
      name: "echo",
      arguments: { text: 42 },
    });
    assert.equal(mistyped.error.code, -32602);
    const unknownTool = await client.request("tools/call", { name: "nope", arguments: {} });
    assert.equal(unknownTool.error.code, -32602);
  } finally {
    client.close();
  }
});

test("a command running past the timeout is killed and reported", async () => {
  const client = new McpClient(fastTimeoutConfig);
  try {
    const started = Date.now();
    const res = await client.request("tools/call", { name: "sleep", arguments: {} });
    const elapsed = Date.now() - started;
    assert.equal(res.result.isError, true);
    assert.ok(res.result.content[0].text.includes("timed out"));
    assert.ok(elapsed < 5000, `timeout took too long: ${elapsed}ms`);
  } finally {
    client.close();
  }
});

test("output beyond the cap is truncated and reported as an error", async () => {
  const client = new McpClient(tinyOutputConfig);
  try {
    const res = await client.request("tools/call", { name: "flood", arguments: {} });
    assert.equal(res.result.isError, true);
    assert.ok(res.result.content[0].text.length <= 1200);
    assert.ok(res.result.content[0].text.includes("truncated"));
  } finally {
    client.close();
  }
});
