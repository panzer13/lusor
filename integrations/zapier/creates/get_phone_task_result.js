"use strict";

const { API_URL, readRawJson, throwApiError } = require("../lib/lusor");

function resultText(data) {
  if (data === null || data === undefined) {
    return "";
  }
  if (typeof data === "string") {
    return data;
  }
  try {
    return JSON.stringify(data);
  } catch {
    return String(data);
  }
}

const perform = async (z, bundle) => {
  const taskId =
    typeof bundle.inputData.task_id === "string" ? bundle.inputData.task_id.trim() : "";
  if (!taskId) {
    throw new z.errors.HaltedError("Enter the Task ID returned by Run Phone Task.");
  }

  const response = await z.request({
    method: "GET",
    url: `${API_URL}/v1/agent/${encodeURIComponent(taskId)}`,
    timeout: 10000,
    skipThrowForStatus: true,
    throwForThrottlingEarly: false,
    merge: false,
    raw: true,
  });
  const parsed = await readRawJson(response);
  if (response.status < 200 || response.status >= 300) {
    throwApiError(z, response, { body: parsed });
  }

  const payload =
    parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  const status = typeof payload.status === "string" ? payload.status : "";
  if (!status) {
    throw new z.errors.HaltedError("Lusor returned no task status. Try again shortly.");
  }
  return {
    id: taskId,
    status,
    data: resultText(payload.data),
    error: typeof payload.error === "string" ? payload.error : "",
  };
};

module.exports = {
  key: "get_phone_task_result",
  noun: "Phone Task",
  display: {
    label: "Get Phone Task Result",
    description:
      "Gets the status and result of a phone task started by Run Phone Task.",
  },
  operation: {
    inputFields: [
      {
        key: "task_id",
        label: "Task ID",
        type: "string",
        required: true,
        helpText: "The Task ID returned by the Run Phone Task step.",
      },
    ],
    perform,
    outputFields: [
      { key: "id", label: "Task ID", type: "string", required: true },
      { key: "status", label: "Status", type: "string", required: true },
      { key: "data", label: "Result", type: "string" },
      { key: "error", label: "Error", type: "string" },
    ],
    sample: {
      id: "3f6a9c2d1b4e5f60",
      status: "completed",
      data: "Settings shows Android 15.",
      error: "",
    },
  },
};
