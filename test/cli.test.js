import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");

function runCli(args, cwd) {
  return spawnSync("node", [CLI, ...args], { encoding: "utf8", cwd });
}

const validConfig = {
  name: "demo",
  tools: [
    {
      name: "echo",
      description: "Echo text",
      command: "echo",
      args: ["{text}"],
      arguments: { text: { type: "string", required: true } },
    },
  ],
};

test("check accepts a valid config and lists its tools", () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-wrap-cli-"));
  try {
    const path = join(dir, "c.json");
    writeFileSync(path, JSON.stringify(validConfig));
    const res = runCli(["check", path], dir);
    assert.equal(res.status, 0);
    assert.ok(res.stdout.includes('server "demo"'));
    assert.ok(res.stdout.includes("echo"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("check rejects an invalid config with exit 1 and the reasons", () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-wrap-cli-"));
  try {
    const path = join(dir, "bad.json");
    writeFileSync(path, JSON.stringify({ name: "x", tools: [{ name: "t" }] }));
    const res = runCli(["check", path], dir);
    assert.equal(res.status, 1);
    assert.ok(res.stderr.includes("invalid config"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("check on a missing file exits 1", () => {
  const res = runCli(["check", "/nonexistent/nope.json"]);
  assert.equal(res.status, 1);
});

test("init writes a sample config that passes check, and refuses to overwrite", () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-wrap-cli-"));
  try {
    const res = runCli(["init"], dir);
    assert.equal(res.status, 0);
    const written = join(dir, "mcp-wrap.config.json");
    assert.ok(existsSync(written));
    const parsed = JSON.parse(readFileSync(written, "utf8"));
    assert.ok(Array.isArray(parsed.tools) && parsed.tools.length >= 1);
    const check = runCli(["check", written], dir);
    assert.equal(check.status, 0);
    const again = runCli(["init"], dir);
    assert.equal(again.status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the bundled example config passes check", () => {
  const example = join(dirname(fileURLToPath(import.meta.url)), "..", "examples", "sample-config.json");
  const res = runCli(["check", example]);
  assert.equal(res.status, 0);
  assert.ok(res.stdout.includes("disk-usage"));
});

test("an unknown command exits 1", () => {
  const res = runCli(["frobnicate"]);
  assert.equal(res.status, 1);
});
