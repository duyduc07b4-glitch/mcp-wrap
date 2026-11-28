// Config loading and validation for mcp-wrap.
//
// A config file declares one MCP server and the command-line tools it
// exposes. Each tool maps to a single command whose argument vector is a
// template: `{name}` placeholders inside the args are replaced with the
// string form of the matching call argument. Commands are NEVER run
// through a shell (see runner.js), so argument values cannot inject
// extra commands.

import { readFileSync } from "node:fs";

export const ARG_TYPES = ["string", "number", "boolean"];
export const DEFAULT_TIMEOUT_MS = 30000;
export const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;

const TOOL_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PLACEHOLDER_RE = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Names of every `{placeholder}` appearing in a template string. */
export function placeholdersIn(text) {
  const names = [];
  for (const match of String(text).matchAll(PLACEHOLDER_RE)) {
    if (!names.includes(match[1])) names.push(match[1]);
  }
  return names;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function checkArgSpec(toolName, argName, spec, errors) {
  const where = `tool "${toolName}", argument "${argName}"`;
  if (!isPlainObject(spec)) {
    errors.push(`${where}: spec must be an object`);
    return;
  }
  if (!ARG_TYPES.includes(spec.type)) {
    errors.push(
      `${where}: type must be one of ${ARG_TYPES.join(", ")} (got ${JSON.stringify(spec.type)})`,
    );
  }
  if (spec.required !== undefined && typeof spec.required !== "boolean") {
    errors.push(`${where}: required must be a boolean`);
  }
  if (spec.description !== undefined && typeof spec.description !== "string") {
    errors.push(`${where}: description must be a string`);
  }
  if (spec.default !== undefined && ARG_TYPES.includes(spec.type)) {
    const ok =
      (spec.type === "string" && typeof spec.default === "string") ||
      (spec.type === "number" &&
        typeof spec.default === "number" &&
        Number.isFinite(spec.default)) ||
      (spec.type === "boolean" && typeof spec.default === "boolean");
    if (!ok) errors.push(`${where}: default does not match type "${spec.type}"`);
  }
}

/**
 * Validate a parsed config object. Returns { config, errors } — config is
 * the normalized config (defaults applied) and is only meaningful when
 * errors is empty.
 */
export function validateConfig(raw) {
  const errors = [];
  if (!isPlainObject(raw)) {
    return { config: null, errors: ["config root must be a JSON object"] };
  }

  if (typeof raw.name !== "string" || raw.name.trim() === "") {
    errors.push("name: a non-empty server name string is required");
  }
  if (raw.version !== undefined && typeof raw.version !== "string") {
    errors.push("version: must be a string");
  }
  for (const key of ["timeoutMs", "maxOutputBytes"]) {
    if (
      raw[key] !== undefined &&
      (typeof raw[key] !== "number" || !Number.isFinite(raw[key]) || raw[key] <= 0)
    ) {
      errors.push(`${key}: must be a positive number`);
    }
  }

  if (!Array.isArray(raw.tools) || raw.tools.length === 0) {
    errors.push("tools: a non-empty array of tools is required");
  }

  const seenNames = new Set();
  const tools = Array.isArray(raw.tools) ? raw.tools : [];
  tools.forEach((tool, i) => {
    const where = `tools[${i}]`;
    if (!isPlainObject(tool)) {
      errors.push(`${where}: must be an object`);
      return;
    }
    if (typeof tool.name !== "string" || !TOOL_NAME_RE.test(tool.name)) {
      errors.push(
        `${where}: name must match ${TOOL_NAME_RE} (letters, digits, "-" and "_")`,
      );
    } else if (seenNames.has(tool.name)) {
      errors.push(`${where}: duplicate tool name "${tool.name}"`);
    } else {
      seenNames.add(tool.name);
    }
    if (typeof tool.description !== "string" || tool.description.trim() === "") {
      errors.push(`tool "${tool.name}": a non-empty description is required`);
    }
    if (typeof tool.command !== "string" || tool.command.trim() === "") {
      errors.push(`tool "${tool.name}": a non-empty command is required`);
    }
    if (
      tool.args !== undefined &&
      (!Array.isArray(tool.args) || tool.args.some((a) => typeof a !== "string"))
    ) {
      errors.push(`tool "${tool.name}": args must be an array of strings`);
    }
    if (
      tool.timeoutMs !== undefined &&
      (typeof tool.timeoutMs !== "number" ||
        !Number.isFinite(tool.timeoutMs) ||
        tool.timeoutMs <= 0)
    ) {
      errors.push(`tool "${tool.name}": timeoutMs must be a positive number`);
    }
    if (tool.arguments !== undefined && !isPlainObject(tool.arguments)) {
      errors.push(`tool "${tool.name}": arguments must be an object`);
    }
    const argSpecs = isPlainObject(tool.arguments) ? tool.arguments : {};
    for (const [argName, spec] of Object.entries(argSpecs)) {
      checkArgSpec(tool.name, argName, spec, errors);
    }
    // Every {placeholder} used by the template must be a declared argument,
    // otherwise a call could never fill it.
    for (const argTemplate of tool.args ?? []) {
      for (const name of placeholdersIn(argTemplate)) {
        if (!(name in argSpecs)) {
          errors.push(
            `tool "${tool.name}": placeholder {${name}} is not declared in arguments`,
          );
        }
      }
    }
  });

  if (errors.length > 0) return { config: null, errors };

  const config = {
    name: raw.name,
    version: raw.version ?? "0.1.0",
    timeoutMs: raw.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxOutputBytes: Math.floor(raw.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES),
    tools: raw.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      command: tool.command,
      args: tool.args ?? [],
      timeoutMs: tool.timeoutMs,
      arguments: tool.arguments ?? {},
    })),
  };
  return { config, errors: [] };
}

/** Read, parse and validate a config file. Throws an Error listing every problem. */
export function loadConfig(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new Error(`cannot read config file "${path}": ${err.message}`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`config file "${path}" is not valid JSON: ${err.message}`);
  }
  const { config, errors } = validateConfig(raw);
  if (errors.length > 0) {
    throw new Error(
      `invalid config in "${path}":\n${errors.map((e) => `  - ${e}`).join("\n")}`,
    );
  }
  return config;
}

/** The JSON Schema subset advertised to MCP clients for one tool. */
export function buildInputSchema(tool) {
  const properties = {};
  const required = [];
  for (const [argName, spec] of Object.entries(tool.arguments)) {
    const prop = { type: spec.type };
    if (spec.description) prop.description = spec.description;
    if (spec.default !== undefined) prop.default = spec.default;
    properties[argName] = prop;
    if (spec.required) required.push(argName);
  }
  const schema = { type: "object", properties };
  if (required.length > 0) schema.required = required;
  return schema;
}

/**
 * Validate the arguments of one tools/call against the tool's declared
 * schema. Returns { values, errors } where values has defaults applied.
 */
export function validateCallArgs(tool, args) {
  const errors = [];
  if (args !== undefined && !isPlainObject(args)) {
    return { values: null, errors: ["arguments must be an object"] };
  }
  const given = args ?? {};
  const values = {};
  for (const [argName, spec] of Object.entries(tool.arguments)) {
    const value = given[argName];
    if (value === undefined) {
      if (spec.default !== undefined) values[argName] = spec.default;
      else if (spec.required) errors.push(`missing required argument "${argName}"`);
      continue;
    }
    const ok =
      (spec.type === "string" && typeof value === "string") ||
      (spec.type === "number" && typeof value === "number" && Number.isFinite(value)) ||
      (spec.type === "boolean" && typeof value === "boolean");
    if (!ok) {
      errors.push(
        `argument "${argName}" must be of type ${spec.type} (got ${Array.isArray(value) ? "array" : typeof value})`,
      );
      continue;
    }
    values[argName] = value;
  }
  return { values: errors.length > 0 ? null : values, errors };
}
