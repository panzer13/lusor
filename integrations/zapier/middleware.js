"use strict";

function addApiKeyHeader(request, z, bundle) {
  const apiKey = bundle && bundle.authData && bundle.authData.api_key;
  if (apiKey) {
    request.headers = request.headers || {};
    request.headers["X-Api-Key"] = apiKey;
  }
  return request;
}

module.exports = {
  beforeRequest: [addApiKeyHeader],
  afterResponse: [],
};
