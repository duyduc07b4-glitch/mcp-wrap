// Tool execution for mcp-wrap.
//
// SECURITY CORE: commands are spawned with an argv array and shell:false.
// Argument values are substituted into the template as plain strings and
// handed to the operating system as single argv entries — characters like
// ; $ ` | or $(...) inside a value are inert data, never shell syntax.

import { spawn } from "node:child_process";

/** Replace every `{name}` placeholder in a template string with String(values[name]). */
export function substitute(template, values) {
  return String(template).replace(
    /\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
    (_, name) => String(values[name]),
  );
}

/**
 * Run one tool call. Resolves (never rejects) with:
 * { ok, exitCode, signal, stdout, stderr, timedOut, truncated, spawnError }
 */
export function runTool(tool, values, options = {}) {
  const timeoutMs = tool.timeoutMs ?? options.timeoutMs ?? 30000;
  const maxOutputBytes = options.maxOutputBytes ?? 64 * 1024;
  const argv = tool.args.map((template) => substitute(template, values));

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(tool.command, argv, { shell: false, stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      resolve({
        ok: false, exitCode: null, signal: null, stdout: "", stderr: "",
        timedOut: false, truncated: false, spawnError: err.message,
      });
      return;
    }

    const outChunks = [];
    const errChunks = [];
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;

    const killTimer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => {
        if (!settled) child.kill("SIGKILL");
      }, 500).unref();
    }, timeoutMs);

    function onData(chunks, isErr) {
      return (chunk) => {
        const used = isErr ? errBytes : outBytes;
        if (used >= maxOutputBytes) {
          if (!truncated) {
            truncated = true;
            child.kill("SIGKILL");
          }
          return;
        }
        const room = maxOutputBytes - used;
        chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
        if (isErr) errBytes += Math.min(chunk.length, room);
        else outBytes += Math.min(chunk.length, room);
        if (chunk.length > room) {
          truncated = true;
          child.kill("SIGKILL");
        }
      };
    }
    child.stdout.on("data", onData(outChunks, false));
    child.stderr.on("data", onData(errChunks, true));

    function settle(result) {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      resolve({
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
        timedOut,
        truncated,
        spawnError: null,
        ...result,
      });
    }

    child.on("error", (err) => {
      settle({ ok: false, exitCode: null, signal: null, spawnError: err.message });
    });
    child.on("close", (code, signal) => {
      settle({ ok: code === 0 && !timedOut && !truncated, exitCode: code, signal });
    });
  });
}

/** Format a runTool result as the text payload of an MCP tools/call result. */
export function resultText(tool, result) {
  const notes = [];
  if (result.spawnError) notes.push(`could not start command "${tool.command}": ${result.spawnError}`);
  if (result.timedOut) notes.push("command timed out and was killed");
  if (result.truncated) notes.push("output exceeded the size limit and was truncated");
  if (!result.spawnError && result.exitCode !== null && result.exitCode !== 0) {
    notes.push(`command exited with code ${result.exitCode}`);
  }
  if (!result.spawnError && result.exitCode === null && result.signal && !result.timedOut && !result.truncated) {
    notes.push(`command was killed by signal ${result.signal}`);
  }
  const body = (result.stdout || "") + (result.stderr ? (result.stdout ? "\n" : "") + result.stderr : "");
  const text = [body.replace(/\n$/, ""), ...notes.map((n) => `[mcp-wrap] ${n}`)]
    .filter((part) => part !== "")
    .join("\n");
  return text;
}
