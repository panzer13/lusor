"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  HaltedError,
  ThrottledError,
  makeZ,
  rawResponse,
  unreadableRawResponse,
} = require("./helpers");

const create = require("../creates/get_phone_task_result");
const perform = create.operation.perform;

test("reads a processing task with empty result fields in raw mode", async () => {
  const { z, calls } = makeZ(() =>
    rawResponse(200, { success: false, status: "processing", expiresAt: null, recordingUrl: "", error: null }),
  );
  const result = await perform(z, { inputData: { task_id: " task-1 " } });
  assert.deepEqual(result, { id: "task-1", status: "processing", data: "", error: "" });
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].url, "https://api.lusor.ai/v1/agent/task-1");
  assert.equal(calls[0].raw, true);
  assert.equal(calls[0].merge, false);
  assert.equal(calls[0].throwForThrottlingEarly, false);
  assert.deepEqual(Object.keys(result).sort(), Object.keys(create.operation.sample).sort());
});

test("returns the completed task answer and drops recording links", async () => {
  const { z } = makeZ(() => rawResponse(200, {
    success: true,
    status: "completed",
    data: "Settings shows Android 15.",
    recordingUrl: "https://api.lusor.ai/v1/sessions/task-1/recording?token=secret",
    liveViewUrl: "https://app.lusor.ai/live/task-1?token=secret",
    error: null,
    creditsUsed: 3,
  }));
  const result = await perform(z, { inputData: { task_id: "task-1" } });
  assert.deepEqual(result, {
    id: "task-1",
    status: "completed",
    data: "Settings shows Android 15.",
    error: "",
  });
  assert.equal("recordingUrl" in result, false);
  assert.equal("liveViewUrl" in result, false);
});

test("serializes a structured answer and keeps a failed task error", async () => {
  const { z } = makeZ(() => rawResponse(200, {
    success: false,
    status: "failed",
    data: { title: "Settings" },
    error: "Agent reached max credits",
  }));
  const result = await perform(z, { inputData: { task_id: "task-2" } });
  assert.deepEqual(result, {
    id: "task-2",
    status: "failed",
    data: JSON.stringify({ title: "Settings" }),
    error: "Agent reached max credits",
  });
});

test("encodes the task id in the request path", async () => {
  const { z, calls } = makeZ(() => rawResponse(200, { status: "completed", data: "ok", error: null }));
  await perform(z, { inputData: { task_id: "a/b c" } });
  assert.equal(calls[0].url, "https://api.lusor.ai/v1/agent/a%2Fb%20c");
});

test("requires a task id before calling the API", async () => {
  const { z, calls } = makeZ(() => rawResponse(200, {}));
  await assert.rejects(
    perform(z, { inputData: { task_id: "  " } }),
    (err) => err instanceof HaltedError && /Enter the Task ID/.test(err.message),
  );
  assert.equal(calls.length, 0);
});

test("maps raw error responses including missing tasks, paused workspaces, auth, and 429", async () => {
  const notFound = makeZ(() => rawResponse(404, { error: "not_found" }));
  await assert.rejects(
    perform(notFound.z, { inputData: { task_id: "missing" } }),
    (err) => err instanceof HaltedError && /could not find that task/.test(err.message),
  );

  const paused = makeZ(() => rawResponse(403, { error: "tenant_paused" }));
  await assert.rejects(
    perform(paused.z, { inputData: { task_id: "task-1" } }),
    (err) => err instanceof HaltedError && /workspace is paused/.test(err.message),
  );

  const forbidden = makeZ(() => rawResponse(403, { error: "forbidden" }));
  await assert.rejects(
    perform(forbidden.z, { inputData: { task_id: "task-1" } }),
    (err) => err instanceof HaltedError && /API key/.test(err.message),
  );

  const limited = makeZ(() => rawResponse(429, { message: "Slow down" }, { "retry-after": "12" }));
  await assert.rejects(
    perform(limited.z, { inputData: { task_id: "task-1" } }),
    (err) => {
      assert.ok(err instanceof ThrottledError);
      assert.equal(err.delay, 12);
      assert.match(err.message, /Slow down/);
      return true;
    },
  );
});

test("lets body-read transport errors propagate as replayable errors", async () => {
  const streamError = new Error("Premature close");
  const { z, calls } = makeZ(() => unreadableRawResponse(200, streamError));
  await assert.rejects(
    perform(z, { inputData: { task_id: "task-1" } }),
    (err) => err === streamError && !(err instanceof HaltedError),
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].raw, true);
});

test("halts when the raw response has no task status or invalid JSON", async () => {
  for (const body of [{ success: true }, "", "not-json"]) {
    const { z } = makeZ(() => rawResponse(200, body));
    await assert.rejects(
      perform(z, { inputData: { task_id: "task-1" } }),
      (err) => err instanceof HaltedError && /no task status/.test(err.message),
    );
  }
});

test("output fields match the static sample keys", () => {
  const sampleKeys = Object.keys(create.operation.sample).sort();
  const outputKeys = create.operation.outputFields.map((field) => field.key).sort();
  assert.deepEqual(sampleKeys, outputKeys);
});
