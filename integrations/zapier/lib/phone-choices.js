"use strict";

const { API_URL, throwApiError } = require("./lusor");

async function listPhoneChoices(z, bundle) {
  const response = await z.request({
    method: "GET",
    url: `${API_URL}/v1/devices`,
    timeout: 10000,
    skipThrowForStatus: true,
    throwForThrottlingEarly: false,
    merge: false,
  });
  if (response.status < 200 || response.status >= 300) {
    throwApiError(z, response);
  }

  const devices = Array.isArray(response.data && response.data.data)
    ? response.data.data
    : [];
  const results = devices
    .filter((device) => device && typeof device.id === "string" && device.id.trim())
    .map((device) => {
      const id = device.id.trim();
      const name =
        typeof device.name === "string" && device.name.trim()
          ? device.name.trim()
          : id;
      const platform =
        typeof device.platform === "string" && device.platform.trim()
          ? `, ${device.platform.trim()}`
          : "";
      const state = device.connected === true ? "connected" : "offline";
      return { id, label: `${name} (${state}${platform})` };
    });
  return { results, paging_token: null };
}

module.exports = { listPhoneChoices };
