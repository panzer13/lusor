"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const app = require("../index");

test("app exposes custom API-key auth and the two visible actions", () => {
  assert.equal(app.authentication.type, "custom");
  assert.equal(app.authentication.fields.length, 1);
  assert.equal(app.authentication.fields[0].key, "api_key");
  assert.equal(app.authentication.fields[0].type, "password");
  assert.equal(app.authentication.fields[0].required, true);
  assert.equal(app.authentication.connectionLabel, "{{workspaceName}}");
  assert.equal(app.flags.cleanInputData, false);
  assert.equal(app.flags.throwForThrottlingEarly, false);
  assert.deepEqual(Object.keys(app.creates).sort(), ["get_phone_task_result", "run_phone_task"]);
  assert.deepEqual(Object.keys(app.triggers), []);
  assert.deepEqual(Object.keys(app.searches), []);
  assert.equal(typeof app.platformVersion, "string");
  assert.equal(typeof app.version, "string");
});

test("action input fields contain no credential fields and labels use English sentence case", () => {
  const forbidden = /api[_-]?key|secret|token|password/i;
  for (const [name, create] of Object.entries(app.creates)) {
    const fields = create.operation.inputFields;
    assert.ok(Array.isArray(fields) && fields.length > 0, `${name} has input fields`);
    for (const field of fields) {
      assert.equal(forbidden.test(field.key), false, `${name}.${field.key} is not a credential field`);
      assert.equal(typeof field.label, "string");
      assert.ok(field.label.trim().length > 0);
    }
    assert.equal(typeof create.operation.perform, "function");
    assert.equal(typeof create.display.label, "string");
    assert.match(create.display.label, /^(Run|Get|Find|List|Create|Update|Send|Add) /);
  }
  const runFields = app.creates.run_phone_task.operation.inputFields;
  const requestKeyField = runFields.find((field) => field.key === "request_key");
  assert.match(requestKeyField.helpText, /<workflow>-<step>-<event-id>/);
  const maxCreditsField = runFields.find((field) => field.key === "max_credits");
  assert.equal(maxCreditsField.label, "Maximum Credits");
  assert.equal(maxCreditsField.type, "integer");
  assert.equal(maxCreditsField.required, false);
});

test("action static samples match output fields and required properties", () => {
  for (const [name, create] of Object.entries(app.creates)) {
    const sample = create.operation.sample;
    const fields = create.operation.outputFields;
    assert.ok(sample && typeof sample === "object", `${name} has a static sample`);
    const sampleKeys = Object.keys(sample).sort();
    const fieldKeys = fields.map((field) => field.key).sort();
    assert.deepEqual(sampleKeys, fieldKeys, `${name} sample and output fields agree`);
    for (const field of fields) {
      if (field.required) {
        assert.ok(Object.prototype.hasOwnProperty.call(sample, field.key), `${name}.${field.key} is in the sample`);
      }
      if (field.type === "boolean") {
        assert.equal(typeof sample[field.key], "boolean");
      } else {
        assert.equal(typeof sample[field.key], "string");
      }
    }
  }
});
