"use strict";

const crypto = require("node:crypto");
const {
  AMBIGUOUS_WRITE_MESSAGE,
  API_URL,
  REQUEST_KEY_PATTERN,
  readRawJson,
  throwApiError,
} = require("../lib/lusor");
const { listPhoneChoices } = require("../lib/phone-choices");

const UNCONFIRMED_GENERATED_KEY_429_MESSAGE =
  "Lusor did not confirm whether the phone task started before rate-limiting the retry. Do not run the same task again unless your Lusor run history shows the earlier attempt did not start. For future runs, map a Request Key so retries reuse the same key.";

const OVERALL_DEADLINE_MS = 20000;
const FIRST_ATTEMPT_TIMEOUT_MS = 9500;
const MIN_ATTEMPT_TIMEOUT_MS = 1000;
const RETRY_BACKOFF_MS = 750;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function destroyResponseBody(response) {
  const body = response && response.body;
  if (body && typeof body.destroy === "function" && !body.destroyed) {
    try {
      body.destroy();
    } catch {}
  }
}

function cleanupResponse(response, controller) {
  if (controller && !controller.signal.aborted) {
    controller.abort();
  }
  destroyResponseBody(response);
}

function disableResponseTimeout(response) {
  if (response && typeof response.timeout === "number" && response.timeout > 0) {
    try {
      response.timeout = 0;
    } catch {}
  }
}

function runWithTimeout(promise, timeoutMs, onTimeout, onLateResolve) {
  if (timeoutMs <= 0) {
    if (onTimeout) {
      onTimeout();
    }
    Promise.resolve(promise).then(
      (value) => {
        if (onLateResolve) {
          onLateResolve(value);
        }
      },
      () => {},
    );
    return Promise.reject(new Error("Request deadline exceeded"));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      if (onTimeout) {
        onTimeout();
      }
      reject(new Error("Request deadline exceeded"));
    }, timeoutMs);

    Promise.resolve(promise).then(
      (value) => {
        if (settled) {
          if (onLateResolve) {
            onLateResolve(value);
          }
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function waitForRetryOrHalt(z, deadline) {
  if (deadline - Date.now() < RETRY_BACKOFF_MS + MIN_ATTEMPT_TIMEOUT_MS) {
    throw new z.errors.HaltedError(AMBIGUOUS_WRITE_MESSAGE);
  }
  await sleep(RETRY_BACKOFF_MS);
  if (deadline - Date.now() < MIN_ATTEMPT_TIMEOUT_MS) {
    throw new z.errors.HaltedError(AMBIGUOUS_WRITE_MESSAGE);
  }
}

function resolveRequestKey(inputData) {
  const raw =
    typeof inputData.request_key === "string" ? inputData.request_key.trim() : "";
  if (!raw) {
    return { key: crypto.randomUUID(), generated: true };
  }
  if (!REQUEST_KEY_PATTERN.test(raw)) {
    return null;
  }
  return { key: raw, generated: false };
}

function parseMaxCredits(inputData) {
  const raw = inputData.max_credits;
  if (raw === undefined || raw === null) {
    return { provided: false, value: undefined };
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { provided: false, value: undefined };
    }
    if (!/^\d+$/.test(trimmed)) {
      return { provided: true, value: null };
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      return { provided: true, value: null };
    }
    return { provided: true, value: parsed };
  }
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw < 1) {
      return { provided: true, value: null };
    }
    return { provided: true, value: raw };
  }
  return { provided: true, value: null };
}

const perform = async (z, bundle) => {
  const prompt =
    typeof bundle.inputData.prompt === "string" ? bundle.inputData.prompt.trim() : "";
  if (!prompt) {
    throw new z.errors.HaltedError("Enter the task for the phone.");
  }
  const device =
    typeof bundle.inputData.device === "string" ? bundle.inputData.device.trim() : "";
  const requestKey = resolveRequestKey(bundle.inputData);
  if (!requestKey) {
    throw new z.errors.HaltedError(
      "Request Key must be 1 to 255 visible characters with no spaces.",
    );
  }
  const maxCredits = parseMaxCredits(bundle.inputData);
  if (maxCredits.provided && maxCredits.value === null) {
    throw new z.errors.HaltedError(
      "Maximum Credits must be a whole number of at least 1.",
    );
  }
  const body = { prompt };
  if (device) {
    body.device = device;
  }
  if (maxCredits.provided) {
    body.maxCredits = maxCredits.value;
  }

  const deadline = Date.now() + OVERALL_DEADLINE_MS;
  let response;
  let payload = null;
  let hadUnconfirmedAttempt = false;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const attemptStart = Date.now();
    const remainingOverallMs = deadline - attemptStart;
    if (remainingOverallMs < MIN_ATTEMPT_TIMEOUT_MS) {
      throw new z.errors.HaltedError(AMBIGUOUS_WRITE_MESSAGE);
    }
    const attemptDeadline =
      attempt === 1
        ? Math.min(deadline, attemptStart + FIRST_ATTEMPT_TIMEOUT_MS)
        : deadline;
    const requestTimeoutMs = Math.max(
      MIN_ATTEMPT_TIMEOUT_MS,
      attemptDeadline - attemptStart,
    );
    const controller = new AbortController();
    try {
      const requestPromise = z.request({
        method: "POST",
        url: `${API_URL}/v1/agent`,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Idempotency-Key": requestKey.key,
        },
        body: JSON.stringify(body),
        timeout: requestTimeoutMs,
        signal: controller.signal,
        skipThrowForStatus: true,
        throwForThrottlingEarly: false,
        merge: false,
        raw: true,
      });
      response = await runWithTimeout(
        requestPromise,
        requestTimeoutMs,
        () => controller.abort(),
        (lateResponse) => cleanupResponse(lateResponse, controller),
      );
    } catch {
      if (!controller.signal.aborted) {
        controller.abort();
      }
      hadUnconfirmedAttempt = true;
      if (attempt === 2) {
        throw new z.errors.HaltedError(AMBIGUOUS_WRITE_MESSAGE);
      }
      await waitForRetryOrHalt(z, deadline);
      continue;
    }
    if (response.status >= 500) {
      cleanupResponse(response, controller);
      hadUnconfirmedAttempt = true;
      if (attempt === 2) {
        throw new z.errors.HaltedError(AMBIGUOUS_WRITE_MESSAGE);
      }
      await waitForRetryOrHalt(z, deadline);
      continue;
    }
    const bodyTimeoutMs = attemptDeadline - Date.now();
    try {
      if (bodyTimeoutMs <= 0) {
        throw new Error("Response body deadline exceeded");
      }
      disableResponseTimeout(response);
      payload = await runWithTimeout(
        readRawJson(response),
        bodyTimeoutMs,
        () => cleanupResponse(response, controller),
      );
    } catch {
      cleanupResponse(response, controller);
      if (response.status === 200 || response.status === 202) {
        hadUnconfirmedAttempt = true;
        if (attempt === 2) {
          throw new z.errors.HaltedError(AMBIGUOUS_WRITE_MESSAGE);
        }
        await waitForRetryOrHalt(z, deadline);
        continue;
      }
      payload = null;
    }
    break;
  }

  if (response.status === 429 && hadUnconfirmedAttempt && requestKey.generated) {
    throw new z.errors.HaltedError(UNCONFIRMED_GENERATED_KEY_429_MESSAGE);
  }

  if (response.status !== 202 && response.status !== 200) {
    throwApiError(z, response, { write: true, body: payload });
  }
  const id =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? payload.id
      : undefined;
  if (typeof id !== "string" || !id) {
    throw new z.errors.HaltedError(
      "Lusor accepted the request but returned no task ID. Check your Lusor run history.",
    );
  }
  return { id };
};

module.exports = {
  key: "run_phone_task",
  noun: "Phone Task",
  display: {
    label: "Run Phone Task",
    description:
      "Starts an AI agent task on a phone in your Lusor workspace and returns its task ID.",
  },
  operation: {
    inputFields: [
      {
        key: "prompt",
        label: "Task",
        type: "text",
        required: true,
        helpText: "What the agent should do on the phone, in plain words.",
      },
      {
        key: "device",
        label: "Phone",
        required: false,
        choices: { perform: listPhoneChoices },
        helpText:
          "Leave this empty when your workspace has one phone. With several phones, choose the one the task should use.",
      },
      {
        key: "request_key",
        label: "Request Key",
        type: "string",
        required: false,
        helpText:
          "Optional unique value using a stable per-workflow and per-step prefix plus your trigger event ID (for example `<workflow>-<step>-<event-id>`) instead of a bare row ID. Reusing the same key on the same phone returns the earlier task instead of starting another. Leave empty to generate a new key for every run.",
      },
      {
        key: "max_credits",
        label: "Maximum Credits",
        type: "integer",
        required: false,
        helpText:
          "Optional cap on credits this task may spend. Lusor stops the run at the cap, credits back anything charged above it at settlement, and defaults to 10,000 when empty.",
      },
    ],
    perform,
    outputFields: [{ key: "id", label: "Task ID", type: "string", required: true }],
    sample: {
      id: "3f6a9c2d1b4e5f60",
    },
  },
};
