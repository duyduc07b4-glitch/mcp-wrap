---
name: mcp-wrap
description: Wrap any existing command-line tool or script as an MCP (Model Context Protocol) server over stdio, so MCP clients and agents can call it as a tool — no SDK, no build step, zero dependencies. Use when a useful capability already exists as a CLI or script and needs to become an MCP tool. Never use it for remote or multi-client servers — the transport is stdio only.
---

# mcp-wrap

`mcp-wrap` turns command-line tools into an MCP server. You declare
tools in one JSON config file — name, command, an `args` template with
`{placeholder}` entries, and each argument's type — and mcp-wrap serves
them over stdio as newline-delimited JSON-RPC 2.0. It generates each
tool's `inputSchema` from the declaration, validates every call against
it, and spawns commands with an argv array and **no shell**, so argument
values containing `;`, `$()`, backticks or pipes are inert data and can
never inject extra commands.

Requires Node.js ≥ 18. No dependencies; run it in place from a clone of
the repository.

## When to use

- A script or CLI already does the job and an MCP client (Claude
  Desktop, Cursor, an agent) needs to call it as a tool.
- Prototyping an MCP server without an SDK, a build step, or network
  access.
- Exposing local-only utilities — everything stays on the machine.

## When NOT to use

- The client needs an HTTP/SSE transport or several clients at once:
  stdio serves one local client.
- Arguments need nested objects, arrays, enums, or formats: schemas
  are a flat subset (`string` / `number` / `boolean`, `required`,
  `description`, `default`).
- You need MCP resources, prompts, or sampling: only the core methods
  (`initialize`, `ping`, `tools/list`, `tools/call`) are implemented.

## Commands

Run from the repository clone:

```bash
node src/cli.js init                        # write a sample mcp-wrap.config.json (echo + greet tools)
node src/cli.js check mcp-wrap.config.json  # validate the config and list the tools it exposes
node src/cli.js serve mcp-wrap.config.json  # serve on stdio — normally launched by the MCP client, not by hand
```

## Config

This is the `echo` tool exactly as written by `init` (the sample also
adds a `greet` tool that runs Node.js):

```json
{
  "name": "my-tools",
  "version": "1.0.0",
  "timeoutMs": 30000,
  "tools": [
    {
      "name": "echo",
      "description": "Echo the given text back, unchanged.",
      "command": "echo",
      "args": ["{text}"],
      "arguments": {
        "text": { "type": "string", "required": true, "description": "Text to echo" }
      }
    }
  ]
}
```

A tool may override the server-wide `timeoutMs` with its own.
`maxOutputBytes` caps each call's stdout and stderr (64 KiB default);
output past the cap is truncated and the call is reported as an error.

## Verified behavior (smoke-tested 30/11/2026, fictional data)

- `init` wrote the sample config; `check` printed the server identity,
  the defaults (timeout 30000 ms, output cap 65536 bytes), and both
  tools with their argument schemas, exiting 0.
- A live stdio session answered `initialize` with the client's
  protocol version and `serverInfo`, answered `tools/list` with both
  tools and their generated `inputSchema`, and a `tools/call` for
  `echo` returned `content: [{ "type": "text", "text": "hello from a fictional smoke test" }]` with `isError: false`.

## Safety model (enforced by tests)

1. Commands are spawned with `shell: false` — argument values reach
   the OS as single argv entries and cannot inject extra commands.
2. Every call is bounded by a timeout (30 s default) and the output
   cap, so a wrapped tool cannot hang the client or flood it.
3. Malformed requests get proper JSON-RPC errors: `-32700` parse
   error, `-32600` invalid request, `-32601` method not found,
   `-32602` invalid params (including unknown tools and missing or
   mistyped arguments).

## Limitations

Honest list — mcp-wrap is deliberately small:

- **stdio transport only.** No HTTP, SSE, or WebSocket transport.
- **Flat argument schemas only** — no nested objects, arrays, enums,
  or string formats.
- Placeholders are substituted into argument strings only; a tool's
  `command` itself is fixed by the config, by design.
- No MCP resources, prompts, sampling, roots, progress notifications,
  or cancellation of an in-flight call (a call still ends at its
  timeout).
- Tool output is returned as a single text block; binary output is
  decoded as UTF-8 text.
