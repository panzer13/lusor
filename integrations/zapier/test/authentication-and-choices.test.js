"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { HaltedError, ThrottledError, makeZ, response } = require("./helpers");

const authentication = require("../authentication");
const { listPhoneChoices } = require("../lib/phone-choices");

test("authentication rejects a key not bound to a workspace and returns the workspace label", async () => {
  const ok = makeZ((options) => {
    if (options.url.endsWith("/v1/me")) {
      return response(200, { data: { userId: "u1", workspaceId: "w1", tenantId: "t1", kind: "api_key" } });
    }
    return response(200, { data: { workspaceId: "w1", name: "Acme Mobile" } });
  });
  const me = await authentication.test(ok.z, { authData: { api_key: "lusor_test" } });
  assert.equal(me.workspaceId, "w1");
  assert.equal(me.workspaceName, "Acme Mobile");
  assert.equal(ok.calls[0].url, "https://api.lusor.ai/v1/me");
  assert.equal(ok.calls[0].method, "GET");
  assert.equal(ok.calls[0].throwForThrottlingEarly, false);
  assert.equal(ok.calls[0].merge, false);
  assert.equal(ok.calls[1].url, "https://api.lusor.ai/v1/workspaces/w1");
  assert.equal(ok.calls[1].throwForThrottlingEarly, false);
  assert.equal(ok.calls[1].merge, false);

  const unbound = makeZ(() => response(200, { data: { userId: "u1", workspaceId: null } }));
  await assert.rejects(
    authentication.test(unbound.z, { authData: { api_key: "lusor_test" } }),
    (err) => err instanceof HaltedError && /not bound to a Lusor workspace/.test(err.message),
  );
});

test("authentication falls back to a generic workspace label when the name is missing", async () => {
  const ok = makeZ((options) => {
    if (options.url.endsWith("/v1/me")) {
      return response(200, { data: { userId: "u1", workspaceId: "w1" } });
    }
    return response(200, { data: { workspaceId: "w1", name: "" } });
  });
  const me = await authentication.test(ok.z, { authData: { api_key: "lusor_test" } });
  assert.equal(me.workspaceName, "Lusor workspace");
});

test("authentication maps invalid keys, throttling, server errors, and network failures", async () => {
  const unauthorized = makeZ(() => response(401, { error: "unauthorized" }));
  await assert.rejects(
    authentication.test(unauthorized.z, {}),
    (err) => err instanceof HaltedError && /rejected this API key/.test(err.message),
  );

  const limited = makeZ(() => response(429, {}, { "retry-after": "9" }));
  await assert.rejects(
    authentication.test(limited.z, {}),
    (err) => {
      assert.ok(err instanceof ThrottledError);
      assert.equal(err.delay, 9);
      return true;
    },
  );

  const serverError = makeZ(() => response(503, {}));
  await assert.rejects(
    authentication.test(serverError.z, {}),
    (err) => err instanceof HaltedError && /HTTP 503/.test(err.message),
  );

  const network = makeZ(() => {
    throw new Error("ETIMEDOUT");
  });
  await assert.rejects(
    authentication.test(network.z, {}),
    (err) => err instanceof HaltedError && /Could not reach Lusor/.test(err.message),
  );
});

test("authentication maps workspace lookup 401/403 to key rejection and 429 to throttling", async () => {
  for (const status of [401, 403]) {
    const authErr = makeZ((options) => {
      if (options.url.endsWith("/v1/me")) {
        return response(200, { data: { userId: "u1", workspaceId: "w1" } });
      }
      return response(status, { error: "unauthorized" });
    });
    await assert.rejects(
      authentication.test(authErr.z, {}),
      (err) => err instanceof HaltedError && /rejected this API key/.test(err.message),
    );
  }

  const limited = makeZ((options) => {
    if (options.url.endsWith("/v1/me")) {
      return response(200, { data: { userId: "u1", workspaceId: "w1" } });
    }
    return response(429, {}, { "retry-after": "14" });
  });
  await assert.rejects(
    authentication.test(limited.z, {}),
    (err) => err instanceof ThrottledError && err.delay === 14,
  );

  const serverError = makeZ((options) => {
    if (options.url.endsWith("/v1/me")) {
      return response(200, { data: { userId: "u1", workspaceId: "w1" } });
    }
    return response(503, {});
  });
  await assert.rejects(
    authentication.test(serverError.z, {}),
    (err) => err instanceof HaltedError && /HTTP 503/.test(err.message),
  );
});

test("phone choices list connected and offline workspace phones", async () => {
  const { z, calls } = makeZ(() => response(200, {
    data: [
      { id: "phone-1", name: "Lusor Phone", connected: true, platform: "android" },
      { id: "phone-2", name: "Test iPhone", connected: false },
      { id: "phone-3", name: null, connected: false, platform: "ios" },
      { name: "broken" },
    ],
  }));
  const result = await listPhoneChoices(z, {});
  assert.deepEqual(result, {
    results: [
      { id: "phone-1", label: "Lusor Phone (connected, android)" },
      { id: "phone-2", label: "Test iPhone (offline)" },
      { id: "phone-3", label: "phone-3 (offline, ios)" },
    ],
    paging_token: null,
  });
  assert.equal(calls[0].url, "https://api.lusor.ai/v1/devices");
  assert.equal(calls[0].throwForThrottlingEarly, false);
  assert.equal(calls[0].merge, false);
});

test("phone choices return an empty list when the workspace has no phones", async () => {
  const { z } = makeZ(() => response(200, { data: [] }));
  assert.deepEqual(await listPhoneChoices(z, {}), { results: [], paging_token: null });
});

test("phone choices surface auth and throttle errors", async () => {
  const unauthorized = makeZ(() => response(401, {}));
  await assert.rejects(
    listPhoneChoices(unauthorized.z, {}),
    (err) => err instanceof HaltedError && /API key/.test(err.message),
  );

  const limited = makeZ(() => response(429, {}, { "retry-after": "5" }));
  await assert.rejects(
    listPhoneChoices(limited.z, {}),
    (err) => err instanceof ThrottledError && err.delay === 5,
  );
});
