import { test } from "node:test";
import assert from "node:assert/strict";
import { validateConfig, buildInputSchema, validateCallArgs, placeholdersIn } from "../src/config.js";

const baseTool = {
  name: "echo",
  description: "Echo text",
  command: "echo",
  args: ["{text}"],
  arguments: { text: { type: "string", required: true } },
};

test("a minimal valid config passes and gets defaults", () => {
  const { config, errors } = validateConfig({ name: "s", tools: [baseTool] });
  assert.deepEqual(errors, []);
  assert.equal(config.timeoutMs, 30000);
  assert.equal(config.maxOutputBytes, 65536);
  assert.equal(config.version, "0.1.0");
});

test("missing server name is rejected", () => {
  const { errors } = validateConfig({ tools: [baseTool] });
  assert.ok(errors.some((e) => e.includes("name")));
});

test("empty tools array is rejected", () => {
  const { errors } = validateConfig({ name: "s", tools: [] });
  assert.ok(errors.some((e) => e.includes("tools")));
});

test("duplicate tool names are rejected", () => {
  const { errors } = validateConfig({ name: "s", tools: [baseTool, baseTool] });
  assert.ok(errors.some((e) => e.includes("duplicate")));
});

test("tool names with spaces or slashes are rejected", () => {
  const bad = { ...baseTool, name: "my tool/x" };
  const { errors } = validateConfig({ name: "s", tools: [bad] });
  assert.ok(errors.some((e) => e.includes("name must match")));
});

test("a placeholder that is not declared is rejected", () => {
  const bad = { ...baseTool, args: ["{text}", "{other}"] };
  const { errors } = validateConfig({ name: "s", tools: [bad] });
  assert.ok(errors.some((e) => e.includes("{other}")));
});

test("an argument with an unknown type is rejected", () => {
  const bad = { ...baseTool, arguments: { text: { type: "date" } } };
  const { errors } = validateConfig({ name: "s", tools: [bad] });
  assert.ok(errors.some((e) => e.includes("type must be one of")));
});

test("a default that mismatches the declared type is rejected", () => {
  const bad = {
    ...baseTool,
    arguments: { text: { type: "number", default: "three" } },
  };
  const { errors } = validateConfig({ name: "s", tools: [bad] });
  assert.ok(errors.some((e) => e.includes("default does not match")));
});

test("placeholdersIn finds unique names in order", () => {
  assert.deepEqual(placeholdersIn("{a} and {b} and {a}"), ["a", "b"]);
  assert.deepEqual(placeholdersIn("no placeholders"), []);
});

test("buildInputSchema marks required args and carries descriptions", () => {
  const tool = {
    arguments: {
      text: { type: "string", required: true, description: "the text" },
      count: { type: "number", default: 2 },
    },
  };
  const schema = buildInputSchema(tool);
  assert.equal(schema.type, "object");
  assert.deepEqual(schema.required, ["text"]);
  assert.equal(schema.properties.text.description, "the text");
  assert.equal(schema.properties.count.default, 2);
});

test("validateCallArgs enforces required args and types, applies defaults", () => {
  const tool = {
    arguments: {
      text: { type: "string", required: true },
      loud: { type: "boolean", default: false },
    },
  };
  assert.ok(validateCallArgs(tool, {}).errors.length > 0);
  assert.ok(validateCallArgs(tool, { text: 42 }).errors.length > 0);
  const ok = validateCallArgs(tool, { text: "hi" });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.values, { text: "hi", loud: false });
});
