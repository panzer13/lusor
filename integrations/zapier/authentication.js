"use strict";

const { API_URL, retryDelay } = require("./lib/lusor");

const REJECTED_KEY_MESSAGE =
  "Lusor rejected this API key. Copy a workspace API key from Lusor Settings > API Keys and try again.";

const test = async (z, bundle) => {
  let response;
  try {
    response = await z.request({
      method: "GET",
      url: `${API_URL}/v1/me`,
      timeout: 10000,
      skipThrowForStatus: true,
      throwForThrottlingEarly: false,
      merge: false,
    });
  } catch {
    throw new z.errors.HaltedError(
      "Could not reach Lusor to check this API key. Check the connection and try again.",
    );
  }

  if (response.status === 429) {
    throw new z.errors.ThrottledError(
      "Lusor is busy right now. Try connecting again in a moment.",
      retryDelay(response),
    );
  }
  if (response.status === 401 || response.status === 403) {
    throw new z.errors.HaltedError(REJECTED_KEY_MESSAGE);
  }
  if (response.status < 200 || response.status >= 300) {
    throw new z.errors.HaltedError(
      `Lusor returned HTTP ${response.status} while checking the connection. Try again shortly.`,
    );
  }

  const me = response.data && response.data.data;
  if (!me || typeof me.workspaceId !== "string" || !me.workspaceId) {
    throw new z.errors.HaltedError(
      "This API key is not bound to a Lusor workspace. Create a workspace API key in Lusor under Settings > API Keys.",
    );
  }

  let workspaceResponse;
  try {
    workspaceResponse = await z.request({
      method: "GET",
      url: `${API_URL}/v1/workspaces/${encodeURIComponent(me.workspaceId)}`,
      timeout: 10000,
      skipThrowForStatus: true,
      throwForThrottlingEarly: false,
      merge: false,
    });
  } catch {
    throw new z.errors.HaltedError(
      "Could not reach Lusor to read this workspace. Check the connection and try again.",
    );
  }
  if (workspaceResponse.status === 429) {
    throw new z.errors.ThrottledError(
      "Lusor is busy right now. Try connecting again in a moment.",
      retryDelay(workspaceResponse),
    );
  }
  if (workspaceResponse.status === 401 || workspaceResponse.status === 403) {
    throw new z.errors.HaltedError(REJECTED_KEY_MESSAGE);
  }
  if (workspaceResponse.status < 200 || workspaceResponse.status >= 300) {
    throw new z.errors.HaltedError(
      `Lusor returned HTTP ${workspaceResponse.status} while reading this workspace. Try again shortly.`,
    );
  }
  const workspace = workspaceResponse.data && workspaceResponse.data.data;
  const workspaceName =
    workspace && typeof workspace.name === "string" && workspace.name.trim()
      ? workspace.name.trim()
      : "Lusor workspace";
  return { ...me, workspaceName };
};

module.exports = {
  type: "custom",
  fields: [
    {
      key: "api_key",
      label: "API Key",
      type: "password",
      required: true,
      helpText:
        "Create a workspace API key in Lusor under **Settings > API Keys** ([authentication guide](https://docs.lusor.ai/authentication)). Keys start with `lusor_` and are shown once.",
    },
  ],
  connectionLabel: "{{workspaceName}}",
  test,
};
