"use strict";

const API_URL = "https://api.lusor.ai";
const REQUEST_KEY_PATTERN = /^[!-~]{1,255}$/;
const AMBIGUOUS_WRITE_MESSAGE =
  "Lusor did not confirm whether the phone task started. Check your Lusor run history before trying again, and reuse the same Request Key if you retry.";

async function readRawJson(response) {
  if (!response || typeof response.text !== "function") {
    return null;
  }
  const text = await response.text();
  if (typeof text !== "string" || !text.trim()) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function bodyData(response, override) {
  const data = override !== undefined ? override : response && response.data;
  return data && typeof data === "object" && !Array.isArray(data) ? data : {};
}

function retryDelay(response) {
  const headers = response && response.headers;
  let raw;
  if (headers && typeof headers.get === "function") {
    raw = headers.get("retry-after");
  } else if (headers) {
    raw = headers["retry-after"] || headers["Retry-After"];
  }
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(Math.ceil(seconds), 300);
  }
  return 60;
}

function deviceMessage(body) {
  const devices = Array.isArray(body.devices)
    ? body.devices.filter((id) => typeof id === "string" && id.trim())
    : [];
  switch (body.error) {
    case "device_required":
      return `This Lusor workspace has more than one phone. Choose a phone in the Phone field${devices.length ? ` (available phone IDs: ${devices.join(", ")})` : ""}.`;
    case "no_device":
      return "This Lusor workspace has no phones yet. Add or pair a phone in Lusor, then try again.";
    case "unknown_device":
      return "The selected phone is not in this Lusor workspace. Refresh the Phone field and choose an available phone.";
    default:
      return "";
  }
}

function throwApiError(z, response, options) {
  const write = Boolean(options && options.write);
  const hasBody = Boolean(
    options && Object.prototype.hasOwnProperty.call(options, "body"),
  );
  const status = Number(response && response.status) || 0;
  const body = bodyData(response, hasBody ? options.body : undefined);
  const code = typeof body.error === "string" ? body.error : "";
  const message = typeof body.message === "string" ? body.message : "";

  if (status === 429) {
    throw new z.errors.ThrottledError(
      message || "Lusor is busy right now. Zapier will retry shortly.",
      retryDelay(response),
    );
  }
  if (status === 403 && code === "tenant_paused") {
    throw new z.errors.HaltedError(
      "This Lusor workspace is paused and cannot start runs. Contact Lusor support, then try again.",
    );
  }
  if (status === 401 || status === 403) {
    throw new z.errors.HaltedError(
      "Lusor rejected this API key. Reconnect the app with a workspace API key from Lusor Settings > API Keys.",
    );
  }
  if (status === 402) {
    throw new z.errors.HaltedError(
      "This Lusor workspace has no credits for phone tasks. Add credits or use a plan with included credits, then try again.",
    );
  }
  if (status === 400) {
    const deviceText = deviceMessage(body);
    if (deviceText) {
      throw new z.errors.HaltedError(deviceText);
    }
    throw new z.errors.HaltedError(
      `Lusor rejected the request: ${message || code || "invalid request"}.`,
    );
  }
  if (status === 404) {
    throw new z.errors.HaltedError(
      "Lusor could not find that task in this workspace. Check the Task ID and try again.",
    );
  }
  if (status === 409 || status === 422) {
    if (code.startsWith("idempotency_")) {
      throw new z.errors.HaltedError(
        "The Request Key conflicts with an earlier request. Use a new Request Key for a new phone task.",
      );
    }
    throw new z.errors.HaltedError(
      `Lusor refused the request: ${message || code || `HTTP ${status}`}.`,
    );
  }
  if (status >= 500) {
    if (write) {
      throw new z.errors.HaltedError(AMBIGUOUS_WRITE_MESSAGE);
    }
    throw new z.errors.HaltedError(
      `Lusor returned a temporary error (HTTP ${status}). Try again shortly.`,
    );
  }
  throw new z.errors.HaltedError(`Lusor returned HTTP ${status}.`);
}

module.exports = {
  AMBIGUOUS_WRITE_MESSAGE,
  API_URL,
  REQUEST_KEY_PATTERN,
  bodyData,
  deviceMessage,
  readRawJson,
  retryDelay,
  throwApiError,
};
