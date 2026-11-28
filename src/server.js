// MCP server core for mcp-wrap: JSON-RPC 2.0 over stdio (newline-delimited
// JSON, the standard MCP stdio transport). Implements the core method set:
// initialize, notifications/initialized, ping, tools/list, tools/call.
//
// Error codes follow JSON-RPC 2.0: -32700 parse error, -32600 invalid
// request, -32601 method not found, -32602 invalid params.

import { createInterface } from "node:readline";
import { buildInputSchema, validateCallArgs } from "./config.js";
import { runTool, resultText } from "./runner.js";

export const PROTOCOL_VERSION = "2024-11-05";

function errorResponse(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function resultResponse(id, result) {
  return { jsonrpc: "2.0", id, result };
}

/**
 * Handle one parsed JSON-RPC message. Returns a response object, or null
 * when no response must be sent (notifications). Async because tools/call
 * runs a real command.
 */
export async function handleMessage(config, msg) {
  if (Array.isArray(msg)) {
    const responses = [];
    for (const item of msg) {
      const response = await handleMessage(config, item);
      if (response !== null) responses.push(response);
    }
    return responses.length > 0 ? responses : null;
  }

  if (msg === null || typeof msg !== "object") {
    return errorResponse(null, -32600, "Invalid Request: expected a JSON-RPC object");
  }

  const { id, method } = msg;
  const isNotification = typeof method === "string" && method.startsWith("notifications/");

  if (msg.jsonrpc !== "2.0" || typeof method !== "string") {
    return errorResponse(id ?? null, -32600, "Invalid Request: missing jsonrpc version or method");
  }
  if (isNotification) return null; // notifications never get a response
  if (id === undefined || id === null) {
    return errorResponse(null, -32600, "Invalid Request: requests must carry an id");
  }

  switch (method) {
    case "initialize": {
      const requested = msg.params?.protocolVersion;
      return resultResponse(id, {
        protocolVersion: typeof requested === "string" ? requested : PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: config.name, version: config.version },
      });
    }
    case "ping":
      return resultResponse(id, {});
    case "tools/list":
      return resultResponse(id, {
        tools: config.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: buildInputSchema(tool),
        })),
      });
    case "tools/call": {
      const params = msg.params ?? {};
      const tool = config.tools.find((t) => t.name === params.name);
      if (!tool) {
        return errorResponse(id, -32602, `Unknown tool: ${JSON.stringify(params.name)}`);
      }
      const { values, errors } = validateCallArgs(tool, params.arguments);
      if (errors.length > 0) {
        return errorResponse(id, -32602, `Invalid arguments for tool "${tool.name}": ${errors.join("; ")}`);
      }
      const result = await runTool(tool, values, {
        timeoutMs: config.timeoutMs,
        maxOutputBytes: config.maxOutputBytes,
      });
      const isError = !result.ok;
      return resultResponse(id, {
        content: [{ type: "text", text: resultText(tool, result) }],
        isError,
      });
    }
    default:
      return errorResponse(id, -32601, `Method not found: ${method}`);
  }
}

/**
 * Serve a config over the given streams (process.stdin/stdout by default)
 * until the input closes. Returns a promise that resolves on EOF.
 */
export function serve(config, input = process.stdin, output = process.stdout) {
  const rl = createInterface({ input, crlfDelay: Infinity });
  let chain = Promise.resolve();

  const processLine = async (line) => {
    const trimmed = line.trim();
    if (trimmed === "") return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      output.write(JSON.stringify(errorResponse(null, -32700, "Parse error")) + "\n");
      return;
    }
    const response = await handleMessage(config, msg);
    if (response === null || response === undefined) return;
    const items = Array.isArray(response) ? response : [response];
    for (const item of items) output.write(JSON.stringify(item) + "\n");
  };

  rl.on("line", (line) => {
    // Serialize handling so responses keep request order on the wire.
    chain = chain.then(() => processLine(line)).catch(() => {});
  });

  return new Promise((resolve) => {
    rl.on("close", () => chain.then(resolve, resolve));
  });
}
