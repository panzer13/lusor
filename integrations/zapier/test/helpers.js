"use strict";

class HaltedError extends Error {
  constructor(message) {
    super(message);
    this.name = "HaltedError";
  }
}

class ThrottledError extends Error {
  constructor(message, delay) {
    super(message);
    this.name = "ThrottledError";
    this.delay = delay;
  }
}

function response(status, data, headers) {
  return { status, data, headers: headers || {} };
}

function rawResponse(status, body, headers) {
  const text =
    body === undefined || body === null
      ? ""
      : typeof body === "string"
        ? body
        : JSON.stringify(body);
  const res = {
    status,
    headers: headers || {},
    text: async () => text,
  };
  Object.defineProperty(res, "content", {
    get() {
      throw new Error("response.content is unavailable in raw mode");
    },
  });
  return res;
}

function unreadableRawResponse(status, error, headers) {
  const err = error instanceof Error ? error : new Error(error || "aborted");
  const res = {
    status,
    headers: headers || {},
    text: async () => {
      throw err;
    },
  };
  Object.defineProperty(res, "content", {
    get() {
      throw new Error("response.content is unavailable in raw mode");
    },
  });
  return res;
}

function makeZ(handler) {
  const calls = [];
  const z = {
    errors: { HaltedError, ThrottledError },
    request: async (options) => {
      calls.push(options);
      return handler(options, calls.length);
    },
  };
  return { z, calls };
}

module.exports = {
  HaltedError,
  ThrottledError,
  makeZ,
  rawResponse,
  response,
  unreadableRawResponse,
};
