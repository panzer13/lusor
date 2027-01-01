"use strict";

const middleware = require("./middleware");

module.exports = {
  version: require("./package.json").version,
  platformVersion: require("zapier-platform-core").version,

  flags: { cleanInputData: false, throwForThrottlingEarly: false },

  authentication: require("./authentication"),

  beforeRequest: middleware.beforeRequest,
  afterResponse: middleware.afterResponse,

  triggers: {},
  searches: {},

  creates: {
    run_phone_task: require("./creates/run_phone_task"),
    get_phone_task_result: require("./creates/get_phone_task_result"),
  },

  resources: {},
};
