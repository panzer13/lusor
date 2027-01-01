import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { AdbDriver } from "@lusor/local/drivers/adb";
import { AndroidEngineDriver } from "@lusor/local/drivers/android-engine";
import { WdaDriver } from "@lusor/local/drivers/wda";
import { driverFor } from "../src/lusor-local.js";

const AGENT_SERVICE_DIR = resolve(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "lusor-local-humanize-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function runLusorLocal(
  argv: string[],
  options: { adbDevices?: string; env?: Record<string, string | undefined> } = {},
): Promise<{ exitCode: number; stdout: string; body: Record<string, unknown> | null }> {
  const binDir = mkdtempSync(join(dir, "bin-"));
  const adbOutput = options.adbDevices ?? "List of devices attached\n";
  writeFileSync(join(binDir, "adb"), `#!/bin/sh\ncat <<'OUT'\n${adbOutput}\nOUT\n`, { mode: 0o755 });
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  env.PATH = `${binDir}${delimiter}${process.env.PATH ?? ""}`;
  env.LUSOR_WDA_URL = "http://127.0.0.1:9";
  if (options.env) {
    for (const [k, v] of Object.entries(options.env)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }
  const proc = Bun.spawn(["bun", "run", "src/lusor-local.ts", ...argv], {
    cwd: AGENT_SERVICE_DIR,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
  let body: Record<string, unknown> | null = null;
  try {
    body = JSON.parse(stdout) as Record<string, unknown>;
  } catch {}
  return { exitCode, stdout, body };
}

describe("lusor-local driverFor humanize selection", () => {
  test("selects AdbDriver by default and AndroidEngineDriver with humanize:false for LUSOR_ANDROID_ENGINE=1", async () => {
    const plain = await driverFor({ platform: "android", serial: "emulator-5554" }, dir, { env: {} });
    expect(plain).toBeInstanceOf(AdbDriver);
    expect(plain).not.toBeInstanceOf(AndroidEngineDriver);

    const enginePlain = await driverFor({ platform: "android", serial: "emulator-5554" }, dir, {
      env: { LUSOR_ANDROID_ENGINE: "1" },
    });
    expect(enginePlain).toBeInstanceOf(AndroidEngineDriver);
    expect((enginePlain as AndroidEngineDriver).humanize).toBe(false);
  });

  test("automatically selects AndroidEngineDriver({ humanize: true }) for --humanize or LUSOR_HUMANIZE without LUSOR_ANDROID_ENGINE", async () => {
    const fromFlag = await driverFor({ platform: "android", serial: "emulator-5554" }, dir, {
      humanize: true,
      env: {},
    });
    expect(fromFlag).toBeInstanceOf(AndroidEngineDriver);
    expect((fromFlag as AndroidEngineDriver).humanize).toBe(true);

    for (const value of ["1", "true", "on", " ON "]) {
      const fromEnv = await driverFor({ platform: "android", serial: "emulator-5554" }, dir, {
        env: { LUSOR_HUMANIZE: value },
      });
      expect(fromEnv).toBeInstanceOf(AndroidEngineDriver);
      expect((fromEnv as AndroidEngineDriver).humanize).toBe(true);
    }
  });

  test("keeps WdaDriver for iOS targets even when LUSOR_HUMANIZE is set", async () => {
    const ios = await driverFor(
      { platform: "ios", serial: "00008120-TEST", wdaUrl: "http://127.0.0.1:8100" },
      dir,
      { env: { LUSOR_HUMANIZE: "1" } },
    );
    expect(ios).toBeInstanceOf(WdaDriver);
  });
});

describe("lusor-local --humanize CLI parsing", () => {
  test("--help documents --humanize with neutral wording", async () => {
    const { exitCode, stdout } = await runLusorLocal(["--help"]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("--humanize");
    expect(stdout).toContain("natural touch motion");
    expect(stdout).toContain("LUSOR_HUMANIZE=1");
  });

  test("accepts --humanize on run, scrape, crawl, and interact and refuses it on devices or --stop", async () => {
    for (const argv of [
      ["run", "Open Settings", "--humanize"],
      ["scrape", "app://settings", "--humanize"],
      ["crawl", "app://settings", "--humanize"],
      ["interact", "--direct", '{"type":"state"}', "--humanize"],
    ]) {
      const res = await runLusorLocal(argv, { env: { LUSOR_WDA_URL: undefined } });
      expect(res.exitCode).toBe(2);
      expect(String(res.body?.error ?? "")).toStartWith("device_route_unavailable:");
    }

    const devicesRes = await runLusorLocal(["devices", "--humanize"]);
    expect(devicesRes.exitCode).toBe(2);
    expect(String(devicesRes.body?.error ?? "")).toContain("unsupported_option: --humanize is not an option");

    const stopRes = await runLusorLocal([
      "interact",
      "--id",
      `local-${randomUUID()}`,
      "--stop",
      "--humanize",
    ]);
    expect(stopRes.exitCode).toBe(2);
    expect(String(stopRes.body?.error ?? "")).toContain("bad_request: --stop takes only --id and --artifacts");

    const valueRes = await runLusorLocal(["run", "Open Settings", "--humanize=true"]);
    expect(valueRes.exitCode).toBe(2);
    expect(String(valueRes.body?.error ?? "")).toContain("bad_request: --humanize takes no value");
  });

  test("refuses explicit --humanize on an iOS WebDriverAgent target", async () => {
    const wda = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/status") {
          return Response.json({
            value: {
              ready: true,
              ios: { model: "iPhone", udid: "00008120-TEST", runnerInstanceId: "runner-1" },
              os: { version: "18.0" },
            },
          });
        }
        return new Response("not found", { status: 404 });
      },
    });
    try {
      const wdaUrl = `http://127.0.0.1:${wda.port}`;
      const runRes = await runLusorLocal(["run", "Open Settings", "--wda-url", wdaUrl, "--humanize"]);
      expect(runRes.exitCode).toBe(2);
      expect(String(runRes.body?.error ?? "")).toBe(
        "unsupported_option: --humanize applies to local Android devices only",
      );

      const interactRes = await runLusorLocal([
        "interact",
        "--wda-url",
        wdaUrl,
        "--direct",
        '{"type":"state"}',
        "--humanize",
      ]);
      expect(interactRes.exitCode).toBe(2);
      expect(String(interactRes.body?.error ?? "")).toBe(
        "unsupported_option: --humanize applies to local Android devices only",
      );
    } finally {
      wda.stop(true);
    }
  });
});
