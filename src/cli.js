#!/usr/bin/env node
// mcp-wrap CLI: serve | init | check
//
//   mcp-wrap serve <config.json>   run the MCP server on stdio
//   mcp-wrap init [file]           write a sample config (default mcp-wrap.config.json)
//   mcp-wrap check <config.json>   validate a config and list the tools it exposes

import { existsSync, writeFileSync } from "node:fs";
import { loadConfig, buildInputSchema } from "./config.js";
import { serve } from "./server.js";

export const SAMPLE_CONFIG = {
  name: "my-tools",
  version: "1.0.0",
  timeoutMs: 30000,
  tools: [
    {
      name: "echo",
      description: "Echo the given text back, unchanged.",
      command: "echo",
      args: ["{text}"],
      arguments: {
        text: { type: "string", required: true, description: "Text to echo" },
      },
    },
    {
      name: "greet",
      description: "Print a greeting for a name (runs Node.js).",
      command: "node",
      args: ["-e", "console.log('Hello, ' + process.argv[1] + '!')", "{name}"],
      arguments: {
        name: { type: "string", required: true, description: "Name to greet" },
      },
    },
  ],
};

const USAGE = `mcp-wrap — wrap a command-line tool as an MCP server (stdio, JSON-RPC 2.0)

Usage:
  mcp-wrap serve <config.json>   Run the MCP server on stdio
  mcp-wrap init [file]           Write a sample config (default: mcp-wrap.config.json)
  mcp-wrap check <config.json>   Validate a config and list the tools it exposes
  mcp-wrap --help                Show this help
  mcp-wrap --version             Show the version
`;

function fail(message) {
  console.error(`mcp-wrap: ${message}`);
  process.exit(1);
}

async function main(argv) {
  const [command, arg] = argv;

  if (command === undefined || command === "--help" || command === "-h") {
    process.stdout.write(USAGE);
    return;
  }
  if (command === "--version" || command === "-v") {
    const { default: pkg } = await import("../package.json", { with: { type: "json" } });
    console.log(pkg.version);
    return;
  }

  if (command === "init") {
    const target = arg ?? "mcp-wrap.config.json";
    if (existsSync(target)) fail(`"${target}" already exists — refusing to overwrite`);
    writeFileSync(target, JSON.stringify(SAMPLE_CONFIG, null, 2) + "\n", "utf8");
    console.log(`Wrote sample config to ${target}`);
    console.log(`Edit it, verify with "mcp-wrap check ${target}", then serve with "mcp-wrap serve ${target}".`);
    return;
  }

  if (command === "check") {
    if (!arg) fail("check needs a config file path");
    let config;
    try {
      config = loadConfig(arg);
    } catch (err) {
      fail(err.message);
    }
    console.log(`Config OK: server "${config.name}" (version ${config.version})`);
    console.log(`Defaults: timeout ${config.timeoutMs}ms, output cap ${config.maxOutputBytes} bytes`);
    console.log(`Tools (${config.tools.length}):`);
    for (const tool of config.tools) {
      const schema = buildInputSchema(tool);
      const argList = Object.entries(tool.arguments)
        .map(([name, spec]) => `${name}:${spec.type}${spec.required ? " (required)" : ""}`)
        .join(", ");
      console.log(`  - ${tool.name} — ${tool.description}`);
      console.log(`      runs: ${tool.command} ${tool.args.join(" ")}`);
      console.log(`      args: ${argList || "(none)"} | inputSchema required: ${(schema.required ?? []).join(", ") || "(none)"}`);
    }
    return;
  }

  if (command === "serve") {
    if (!arg) fail("serve needs a config file path");
    let config;
    try {
      config = loadConfig(arg);
    } catch (err) {
      fail(err.message);
    }
    await serve(config);
    return;
  }

  fail(`unknown command "${command}"\n\n${USAGE}`);
}

main(process.argv.slice(2)).catch((err) => fail(err.message));
