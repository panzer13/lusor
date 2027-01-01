"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const {
  HaltedError,
  ThrottledError,
  makeZ,
  rawResponse,
  unreadableRawResponse,
} = require("./helpers");

const create = require("../creates/run_phone_task");
const { beforeRequest } = require("../middleware");

const perform = create.operation.perform;

test("adds the workspace API key to request headers", () => {
  const [addApiKeyHeader] = beforeRequest;
  const request = addApiKeyHeader({ url: "https://api.lusor.ai/v1/me" }, {}, {
    authData: { api_key: "lusor_test" },
  });
  assert.equal(request.headers["X-Api-Key"], "lusor_test");
});

test("starts a task with the prompt, selected phone, and mapped request key", async () => {
  const { z, calls } = makeZ(() => rawResponse(202, { id: "abc123", liveViewUrl: "https://example.test/live/abc123" }));
  const result = await perform(z, {
    inputData: { prompt: "  Open Settings  ", device: " phone-1 ", request_key: " wf-step-42 " },
  });
  assert.deepEqual(result, { id: "abc123" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, "https://api.lusor.ai/v1/agent");
  assert.equal(calls[0].raw, true);
  assert.equal(calls[0].merge, false);
  assert.equal(calls[0].throwForThrottlingEarly, false);
  assert.equal(calls[0].headers["Content-Type"], "application/json; charset=utf-8");
  assert.equal(calls[0].headers["Idempotency-Key"], "wf-step-42");
  assert.equal(typeof calls[0].body, "string");
  assert.deepEqual(JSON.parse(calls[0].body), { prompt: "Open Settings", device: "phone-1" });
});

test("preserves literal template syntax in prompt with merge disabled", async () => {
  const prompt = "Type {{bundle.authData.api_key}} and {{process.env.SECRET}} into Notes";
  const { z, calls } = makeZ(() => rawResponse(202, { id: "tpl-task" }));
  const result = await perform(z, { inputData: { prompt } });
  assert.deepEqual(result, { id: "tpl-task" });
  assert.equal(calls[0].merge, false);
  assert.equal(typeof calls[0].body, "string");
  assert.equal(JSON.parse(calls[0].body).prompt, prompt);
});

test("omits device when the phone field is empty", async () => {
  const { z, calls } = makeZ(() => rawResponse(202, { id: "abc123" }));
  await perform(z, { inputData: { prompt: "Open Settings" } });
  assert.deepEqual(JSON.parse(calls[0].body), { prompt: "Open Settings" });
});

test("forwards valid max_credits as maxCredits and omits it when empty", async () => {
  const numeric = makeZ(() => rawResponse(202, { id: "cap-1" }));
  await perform(numeric.z, { inputData: { prompt: "Open Settings", max_credits: 100 } });
  assert.deepEqual(JSON.parse(numeric.calls[0].body), { prompt: "Open Settings", maxCredits: 100 });

  const stringVal = makeZ(() => rawResponse(202, { id: "cap-2" }));
  await perform(stringVal.z, { inputData: { prompt: "Open Settings", max_credits: " 250 " } });
  assert.deepEqual(JSON.parse(stringVal.calls[0].body), { prompt: "Open Settings", maxCredits: 250 });

  for (const empty of [undefined, null, "", "   "]) {
    const emptyRun = makeZ(() => rawResponse(202, { id: "cap-empty" }));
    await perform(emptyRun.z, { inputData: { prompt: "Open Settings", max_credits: empty } });
    assert.equal("maxCredits" in JSON.parse(emptyRun.calls[0].body), false);
  }
});

test("rejects zero, negative, fractional, and non-numeric max_credits before calling the API", async () => {
  for (const invalid of [0, "0", -1, "-5", 1.5, "1.5", "10.0", "abc", "100px", Number.NaN, Number.POSITIVE_INFINITY, true]) {
    const { z, calls } = makeZ(() => rawResponse(202, { id: "should-not-run" }));
    await assert.rejects(
      perform(z, { inputData: { prompt: "Open Settings", max_credits: invalid } }),
      (err) => err instanceof HaltedError && /Maximum Credits/.test(err.message),
    );
    assert.equal(calls.length, 0);
  }
});

test("generates a distinct idempotency key for two identical tasks without a request key", async () => {
  const { z, calls } = makeZ((options, count) => rawResponse(202, { id: `task-${count}` }));
  const first = await perform(z, { inputData: { prompt: "Open Settings", device: "phone-1" } });
  const second = await perform(z, { inputData: { prompt: "Open Settings", device: "phone-1" } });
  assert.equal(first.id, "task-1");
  assert.equal(second.id, "task-2");
  const firstKey = calls[0].headers["Idempotency-Key"];
  const secondKey = calls[1].headers["Idempotency-Key"];
  assert.match(firstKey, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(firstKey, secondKey);
  assert.deepEqual(calls[0].body, calls[1].body);
});

test("reuses the request key across a replay so Lusor returns the same task", async () => {
  const { z, calls } = makeZ(() => rawResponse(202, { id: "same-task" }));
  const first = await perform(z, { inputData: { prompt: "Open Settings", request_key: "wf-step-42" } });
  const replay = await perform(z, { inputData: { prompt: "Open Settings", request_key: "wf-step-42" } });
  assert.equal(first.id, "same-task");
  assert.equal(replay.id, "same-task");
  assert.equal(calls[0].headers["Idempotency-Key"], "wf-step-42");
  assert.equal(calls[1].headers["Idempotency-Key"], "wf-step-42");
});

test("retries a network error with the same idempotency key", async () => {
  const { z, calls } = makeZ((options, count) => {
    if (count === 1) throw new Error("socket hang up");
    return rawResponse(202, { id: "recovered-task" });
  });
  const result = await perform(z, { inputData: { prompt: "Open Settings", request_key: "wf-step-42" } });
  assert.deepEqual(result, { id: "recovered-task" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers["Idempotency-Key"], calls[1].headers["Idempotency-Key"]);
});

test("retries a server error once, then halts without allowing a duplicate replay", async () => {
  const { z, calls } = makeZ(() => rawResponse(503, {}));
  await assert.rejects(
    perform(z, { inputData: { prompt: "Open Settings", request_key: "wf-step-42" } }),
    (err) => {
      assert.ok(err instanceof HaltedError);
      assert.match(err.message, /did not confirm whether the phone task started/);
      return true;
    },
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers["Idempotency-Key"], "wf-step-42");
  assert.equal(calls[1].headers["Idempotency-Key"], "wf-step-42");
});

test("retries an unreadable 202 response body with the same idempotency key", async () => {
  const { z, calls } = makeZ((options, count) => {
    if (count === 1) return unreadableRawResponse(202, "Premature close");
    return rawResponse(202, { id: "recovered-body-task" });
  });
  const result = await perform(z, { inputData: { prompt: "Open Settings" } });
  assert.deepEqual(result, { id: "recovered-body-task" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].raw, true);
  assert.equal(calls[1].raw, true);
  assert.equal(calls[0].headers["Idempotency-Key"], calls[1].headers["Idempotency-Key"]);
});

test("halts with the ambiguous-write error when both 202 response bodies are unreadable", async () => {
  const { z, calls } = makeZ(() => unreadableRawResponse(202, "ECONNRESET"));
  await assert.rejects(
    perform(z, { inputData: { prompt: "Open Settings", request_key: "wf-step-42" } }),
    (err) => {
      assert.ok(err instanceof HaltedError);
      assert.match(err.message, /did not confirm whether the phone task started/);
      assert.match(err.message, /reuse the same Request Key/);
      return true;
    },
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0].raw, true);
  assert.equal(calls[1].raw, true);
  assert.equal(calls[0].headers["Idempotency-Key"], "wf-step-42");
  assert.equal(calls[1].headers["Idempotency-Key"], "wf-step-42");
});

test("halts on 429 after an unconfirmed attempt when the request key was generated", async () => {
  const assertUnconfirmed429 = (err) => {
    assert.ok(err instanceof HaltedError);
    assert.match(err.message, /did not confirm whether the phone task started before rate-limiting the retry/);
    assert.match(err.message, /Do not run the same task again unless your Lusor run history shows the earlier attempt did not start/);
    assert.match(err.message, /For future runs, map a Request Key so retries reuse the same key/);
    assert.doesNotMatch(err.message, /map a unique Request Key to retry safely/i);
    return true;
  };

  const afterNetwork = makeZ((options, count) => {
    if (count === 1) throw new Error("ETIMEDOUT");
    return rawResponse(429, { error: "rate_limited" }, { "retry-after": "10" });
  });
  await assert.rejects(
    perform(afterNetwork.z, { inputData: { prompt: "Open Settings" } }),
    assertUnconfirmed429,
  );
  assert.equal(afterNetwork.calls.length, 2);

  const afterServerError = makeZ((options, count) => {
    if (count === 1) return rawResponse(503, {});
    return rawResponse(429, { error: "rate_limited" }, { "retry-after": "10" });
  });
  await assert.rejects(
    perform(afterServerError.z, { inputData: { prompt: "Open Settings" } }),
    assertUnconfirmed429,
  );
  assert.equal(afterServerError.calls.length, 2);

  const afterUnreadableBody = makeZ((options, count) => {
    if (count === 1) return unreadableRawResponse(202, "Premature close");
    return rawResponse(429, { error: "rate_limited" }, { "retry-after": "10" });
  });
  await assert.rejects(
    perform(afterUnreadableBody.z, { inputData: { prompt: "Open Settings" } }),
    assertUnconfirmed429,
  );
  assert.equal(afterUnreadableBody.calls.length, 2);
});

test("throttles on 429 after an unconfirmed attempt when a request key is mapped", async () => {
  const afterNetwork = makeZ((options, count) => {
    if (count === 1) throw new Error("ETIMEDOUT");
    return rawResponse(429, { message: "Phone busy" }, { "retry-after": "11" });
  });
  await assert.rejects(
    perform(afterNetwork.z, { inputData: { prompt: "Open Settings", request_key: "wf-step-42" } }),
    (err) => err instanceof ThrottledError && err.delay === 11 && /Phone busy/.test(err.message),
  );

  const afterServerError = makeZ((options, count) => {
    if (count === 1) return rawResponse(502, {});
    return rawResponse(429, { message: "Phone busy" }, { "retry-after": "8" });
  });
  await assert.rejects(
    perform(afterServerError.z, { inputData: { prompt: "Open Settings", request_key: "wf-step-42" } }),
    (err) => err instanceof ThrottledError && err.delay === 8,
  );

  const afterUnreadableBody = makeZ((options, count) => {
    if (count === 1) return unreadableRawResponse(202, "Premature close");
    return rawResponse(429, { message: "Phone busy" }, { "retry-after": "6" });
  });
  await assert.rejects(
    perform(afterUnreadableBody.z, { inputData: { prompt: "Open Settings", request_key: "wf-step-42" } }),
    (err) => err instanceof ThrottledError && err.delay === 6 && /Phone busy/.test(err.message),
  );
});

test("halts after two network failures and tells the user to reuse the request key", async () => {
  const { z, calls } = makeZ(() => {
    throw new Error("ECONNRESET");
  });
  await assert.rejects(
    perform(z, { inputData: { prompt: "Open Settings", request_key: "wf-step-42" } }),
    (err) => {
      assert.ok(err instanceof HaltedError);
      assert.match(err.message, /reuse the same Request Key/);
      return true;
    },
  );
  assert.equal(calls.length, 2);
});

test("rejects an invalid request key before calling the API", async () => {
  const { z, calls } = makeZ(() => rawResponse(202, { id: "should-not-run" }));
  await assert.rejects(
    perform(z, { inputData: { prompt: "Open Settings", request_key: "has spaces" } }),
    (err) => err instanceof HaltedError && /Request Key/.test(err.message),
  );
  assert.equal(calls.length, 0);
});

test("rejects an empty prompt before calling the API", async () => {
  const { z, calls } = makeZ(() => rawResponse(202, { id: "should-not-run" }));
  await assert.rejects(
    perform(z, { inputData: { prompt: "   " } }),
    (err) => err instanceof HaltedError && /Enter the task/.test(err.message),
  );
  assert.equal(calls.length, 0);
});

test("maps device selection errors to actionable messages from raw text bodies", async () => {
  const cases = [
    {
      body: { error: "device_required", message: "device required", devices: ["phone-a", "phone-b"] },
      pattern: /Choose a phone.*phone-a, phone-b/,
    },
    {
      body: { error: "no_device", message: "no device", devices: [] },
      pattern: /no phones yet/,
    },
    {
      body: { error: "unknown_device", message: "unknown device", devices: ["phone-a"] },
      pattern: /not in this Lusor workspace/,
    },
  ];
  for (const item of cases) {
    const { z } = makeZ(() => rawResponse(400, item.body));
    await assert.rejects(
      perform(z, { inputData: { prompt: "Open Settings", request_key: "wf-step-42" } }),
      (err) => err instanceof HaltedError && item.pattern.test(err.message),
    );
  }
});

test("handles empty and malformed raw response bodies cleanly", async () => {
  for (const badBody of ["", "not-json"]) {
    const accepted = makeZ(() => rawResponse(202, badBody));
    await assert.rejects(
      perform(accepted.z, { inputData: { prompt: "Open Settings", request_key: "wf-step-42" } }),
      (err) => err instanceof HaltedError && /returned no task ID/.test(err.message),
    );

    const rejected = makeZ(() => rawResponse(400, badBody));
    await assert.rejects(
      perform(rejected.z, { inputData: { prompt: "Open Settings", request_key: "wf-step-42" } }),
      (err) => err instanceof HaltedError && /invalid request/.test(err.message),
    );
  }
});

test("maps invalid requests, paused workspaces, auth, credits, missing tasks, and idempotency conflicts", async () => {
  const cases = [
    { status: 400, body: { error: "bad_request", message: "prompt is required" }, pattern: /prompt is required/ },
    { status: 401, body: { error: "unauthorized" }, pattern: /API key/ },
    { status: 403, body: { error: "forbidden" }, pattern: /API key/ },
    { status: 403, body: { error: "tenant_paused" }, pattern: /workspace is paused.*cannot start runs.*Contact Lusor support/i },
    { status: 402, body: { error: "payment_required" }, pattern: /no credits/ },
    { status: 404, body: { error: "not_found" }, pattern: /could not find that task/ },
    { status: 409, body: { error: "idempotency_key_in_use" }, pattern: /Request Key conflicts/ },
    { status: 422, body: { error: "idempotency_key_reused" }, pattern: /Request Key conflicts/ },
    { status: 500, body: {}, pattern: /did not confirm/ },
  ];
  for (const item of cases) {
    const { z } = makeZ(() => rawResponse(item.status, item.body));
    await assert.rejects(
      perform(z, { inputData: { prompt: "Open Settings", request_key: `wf-step-${item.status}` } }),
      (err) => err instanceof HaltedError && item.pattern.test(err.message),
    );
  }
});

test("throttles on first-attempt 429 using Retry-After for both mapped and generated keys", async () => {
  for (const inputData of [
    { prompt: "Open Settings", request_key: "wf-step-42" },
    { prompt: "Open Settings" },
  ]) {
    const { z } = makeZ(() =>
      rawResponse(429, { error: "device_busy", message: "Phone is being updated" }, { "retry-after": "7" }),
    );
    await assert.rejects(
      perform(z, { inputData }),
      (err) => {
        assert.ok(err instanceof ThrottledError);
        assert.equal(err.delay, 7);
        assert.match(err.message, /Phone is being updated/);
        return true;
      },
    );
  }
});

test("output fields match the static sample keys", () => {
  const sampleKeys = Object.keys(create.operation.sample).sort();
  const outputKeys = create.operation.outputFields.map((field) => field.key).sort();
  assert.deepEqual(sampleKeys, outputKeys);
  assert.equal(create.operation.inputFields.find((field) => field.key === "device").choices.perform instanceof Function, true);
});

async function settleWithFakeTimers(t, promise, maxMs = 35000, stepMs = 250) {
  let settled = false;
  let value;
  let error;
  promise.then(
    (res) => {
      settled = true;
      value = res;
    },
    (err) => {
      settled = true;
      error = err;
    },
  );
  for (let elapsed = 0; !settled && elapsed < maxMs; elapsed += stepMs) {
    t.mock.timers.tick(stepMs);
    await Promise.resolve();
    await Promise.resolve();
  }
  assert.equal(settled, true, "operation settled within fake timer budget");
  if (error) {
    throw error;
  }
  return value;
}

function delayedAbortableWait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

test("bounds slow headers plus slow body across both attempts inside one overall deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const start = Date.now();
  const streams = [];
  const responses = [];
  const { z, calls } = makeZ(async (options) => {
    await delayedAbortableWait(7500, options.signal);
    const body = new PassThrough();
    streams.push(body);
    const res = {
      status: 202,
      headers: {},
      timeout: options.timeout,
      body,
      text: async () => {
        await delayedAbortableWait(7500, options.signal);
        return JSON.stringify({ id: "too-late" });
      },
    };
    responses.push(res);
    return res;
  });

  await assert.rejects(
    settleWithFakeTimers(t, perform(z, { inputData: { prompt: "Open Settings" } })),
    (err) => {
      assert.ok(err instanceof HaltedError);
      assert.match(err.message, /did not confirm whether the phone task started/);
      return true;
    },
  );

  const elapsed = Date.now() - start;
  assert.ok(elapsed <= 20000, `expected <= 20000ms, got ${elapsed}ms`);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers["Idempotency-Key"], calls[1].headers["Idempotency-Key"]);
  assert.ok(calls[0].timeout >= 1000 && calls[0].timeout <= 20000);
  assert.ok(calls[1].timeout >= 1000 && calls[1].timeout <= 20000);
  assert.equal(streams.length, 2);
  assert.equal(streams[0].destroyed, true);
  assert.equal(streams[1].destroyed, true);
  assert.equal(responses[0].timeout, 0);
  assert.equal(responses[1].timeout, 0);
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(calls[1].signal.aborted, true);
});

test("returns the task id when attempt 1 drops its body stream and attempt 2 returns a fast 202", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const droppedStream = new PassThrough();
  const { z, calls } = makeZ(async (options, count) => {
    if (count === 1) {
      await delayedAbortableWait(500, options.signal);
      return {
        status: 202,
        headers: {},
        timeout: options.timeout,
        body: droppedStream,
        text: async () => {
          await delayedAbortableWait(250, options.signal);
          throw new Error("Premature close");
        },
      };
    }
    return rawResponse(202, { id: "fast-retry-task" });
  });

  const result = await settleWithFakeTimers(
    t,
    perform(z, { inputData: { prompt: "Open Settings" } }),
  );
  assert.deepEqual(result, { id: "fast-retry-task" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers["Idempotency-Key"], calls[1].headers["Idempotency-Key"]);
  assert.equal(droppedStream.destroyed, true);
});

test("does not start a second attempt when the overall budget is exhausted", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });

  const afterNetwork = makeZ(async () => {
    t.mock.timers.setTime(Date.now() + 18500);
    throw new Error("ETIMEDOUT");
  });
  const networkStart = Date.now();
  await assert.rejects(
    perform(afterNetwork.z, { inputData: { prompt: "Open Settings" } }),
    (err) => err instanceof HaltedError && /did not confirm whether the phone task started/.test(err.message),
  );
  assert.equal(afterNetwork.calls.length, 1);
  assert.equal(Date.now() - networkStart, 18500);

  const serverStream = new PassThrough();
  const afterServerError = makeZ(async () => {
    t.mock.timers.setTime(Date.now() + 18500);
    return {
      status: 503,
      headers: {},
      body: serverStream,
      text: async () => "unavailable",
    };
  });
  await assert.rejects(
    perform(afterServerError.z, { inputData: { prompt: "Open Settings" } }),
    (err) => err instanceof HaltedError && /did not confirm whether the phone task started/.test(err.message),
  );
  assert.equal(afterServerError.calls.length, 1);
  assert.equal(serverStream.destroyed, true);

  const droppedStream = new PassThrough();
  const afterDroppedBody = makeZ(async () => {
    t.mock.timers.setTime(Date.now() + 18500);
    return {
      status: 202,
      headers: {},
      body: droppedStream,
      text: async () => {
        throw new Error("ECONNRESET");
      },
    };
  });
  await assert.rejects(
    perform(afterDroppedBody.z, { inputData: { prompt: "Open Settings" } }),
    (err) => err instanceof HaltedError && /did not confirm whether the phone task started/.test(err.message),
  );
  assert.equal(afterDroppedBody.calls.length, 1);
  assert.equal(droppedStream.destroyed, true);
});

test("preserves 429 handling after a timed-out attempt 1 body for generated and mapped keys", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });

  const makeTimeoutThen429 = () =>
    makeZ(async (options, count) => {
      if (count === 1) {
        await delayedAbortableWait(5000, options.signal);
        return {
          status: 202,
          headers: {},
          timeout: options.timeout,
          body: new PassThrough(),
          text: async () => {
            await delayedAbortableWait(10000, options.signal);
            return JSON.stringify({ id: "late" });
          },
        };
      }
      return rawResponse(429, { message: "Phone busy" }, { "retry-after": "9" });
    });

  const generated = makeTimeoutThen429();
  await assert.rejects(
    settleWithFakeTimers(t, perform(generated.z, { inputData: { prompt: "Open Settings" } })),
    (err) =>
      err instanceof HaltedError &&
      /did not confirm whether the phone task started before rate-limiting the retry/.test(err.message),
  );
  assert.equal(generated.calls.length, 2);

  const mapped = makeTimeoutThen429();
  await assert.rejects(
    settleWithFakeTimers(
      t,
      perform(mapped.z, { inputData: { prompt: "Open Settings", request_key: "wf-step-99" } }),
    ),
    (err) => err instanceof ThrottledError && err.delay === 9 && /Phone busy/.test(err.message),
  );
  assert.equal(mapped.calls.length, 2);
});
