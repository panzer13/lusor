import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CLI_DIR = resolve(import.meta.dir, "..");
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lusor-cli-humanize-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function runCli(
  argv: string[],
  envOverrides: Record<string, string | undefined> = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  const proc = Bun.spawn(["bun", "run", "src/cli.ts", ...argv], {
    cwd: CLI_DIR,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

describe("lusor cli --humanize", () => {
  test("--help documents --humanize with neutral natural touch motion wording", async () => {
    const { exitCode, stdout } = await runCli(["--help"]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("--humanize");
    expect(stdout).toContain("natural touch motion");
    expect(stdout).toContain("LUSOR_HUMANIZE=1");
    expect(stdout).toContain("apps/android-engine/out/classes.dex");
    expect(stdout).toContain("LUSOR_ANDROID_ENGINE_DEX");
    expect(stdout).toContain("falls back to standard adb input with a warning");
  });

  test("refuses --humanize with --cloud on every cloud command", async () => {
    const cases = [
      ["run", "Open Settings", "--humanize", "--cloud"],
      ["scrape", "app://settings", "--humanize", "--cloud"],
      ["crawl", "app://settings", "--humanize", "--cloud"],
      ["interact", "app://settings", "--direct", '{"type":"state"}', "--humanize", "--cloud"],
    ];
    for (const argv of cases) {
      const res = await runCli(argv, { LUSOR_API_KEY: undefined });
      expect(res.exitCode).toBe(2);
      expect(JSON.parse(res.stdout)).toEqual({
        success: false,
        error: "unsupported_option: --humanize applies only to local Android runs, not --cloud",
      });
    }
  });

  test("refuses --humanize on browser and devices", async () => {
    const browserRes = await runCli(["browser", "--humanize"]);
    expect(browserRes.exitCode).toBe(2);
    expect((JSON.parse(browserRes.stdout) as { error: string }).error).toContain(
      "unsupported_option: --humanize is not an option of lusor browser",
    );

    const devicesRes = await runCli(["devices", "--humanize"]);
    expect(devicesRes.exitCode).toBe(2);
    expect((JSON.parse(devicesRes.stdout) as { error: string }).error).toContain(
      "unsupported_option: --humanize is not an option",
    );
  });

  test("forwards --humanize cleanly in local mode and rejects invalid values", async () => {
    const artifacts = makeTempDir();
    const forwarded = await runCli([
      "interact",
      "--id",
      `local-${randomUUID()}`,
      "--artifacts",
      artifacts,
      "--direct",
      '{"type":"state"}',
      "--humanize",
    ]);
    expect(forwarded.exitCode).toBe(2);
    expect(JSON.parse(forwarded.stdout)).toMatchObject({
      success: false,
      error: expect.stringContaining("not_found:"),
    });

    const withValue = await runCli(["run", "Open Settings", "--humanize=1"]);
    expect(withValue.exitCode).toBe(2);
    expect((JSON.parse(withValue.stdout) as { error: string }).error).toContain(
      "bad_request: --humanize takes no value",
    );
  });
});
