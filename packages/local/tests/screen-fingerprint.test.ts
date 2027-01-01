import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AppMapRecorder,
  appMapKey,
  resolveMapRoute,
  sanitizeScreenTitle,
  stableChromeFingerprint,
  type FingerprintInput,
} from "../src/app-map.js";
import { androidTitleOf, ElementIds, headingOf } from "../src/element-ids.js";

interface GoldenVector {
  name: string;
  description: string;
  input: FingerprintInput;
  expected: {
    title: string;
    layout: string;
    screenId: string;
  };
}

interface GoldenVectorFile {
  schemaVersion: number;
  algorithm: string;
  vectors: GoldenVector[];
  invarianceGroups: Array<{ name: string; vectors: string[] }>;
  distinctGroups: Array<{ name: string; vectors: string[] }>;
}

const LOCAL_VECTORS_PATH = join(import.meta.dir, "fixtures", "fingerprint-vectors.json");
const SHARED_VECTORS_PATH = join(import.meta.dir, "..", "..", "phone-cli", "app_maps", "fingerprint-vectors.json");

const localRaw = readFileSync(LOCAL_VECTORS_PATH, "utf8");
const suite = JSON.parse(localRaw) as GoldenVectorFile;
const byName = new Map(suite.vectors.map((v) => [v.name, v]));

describe("stableChromeFingerprint golden vectors", () => {
  test("shared phone-cli golden vector file stays byte-for-byte identical when present", () => {
    expect(suite.schemaVersion).toBe(1);
    expect(suite.algorithm).toBe("chrome:v1");
    expect(suite.vectors.length).toBeGreaterThanOrEqual(10);
    if (existsSync(SHARED_VECTORS_PATH)) {
      const sharedRaw = readFileSync(SHARED_VECTORS_PATH, "utf8");
      expect(sharedRaw).toBe(localRaw);
    }
  });

  for (const vector of suite.vectors) {
    test(`matches golden vector: ${vector.name}`, () => {
      const actual = stableChromeFingerprint(vector.input);
      expect(actual).toEqual({
        title: vector.expected.title,
        layout: vector.expected.layout,
        key: vector.expected.screenId,
      });
      expect(actual.key).toBe(appMapKey(vector.input.app, actual.title, actual.layout));
      expect(actual.layout.startsWith("chrome:v1|")).toBe(true);
      expect(actual.layout.length).toBeLessThanOrEqual(240);
    });
  }

  for (const group of suite.invarianceGroups) {
    test(`invariance group: ${group.name}`, () => {
      const results = group.vectors.map((name) => {
        const vec = byName.get(name);
        expect(vec).toBeDefined();
        return stableChromeFingerprint(vec!.input);
      });
      for (let i = 1; i < results.length; i++) {
        expect(results[i]).toEqual(results[0]);
      }
    });
  }

  for (const group of suite.distinctGroups) {
    test(`distinct group: ${group.name}`, () => {
      const keys = group.vectors.map((name) => {
        const vec = byName.get(name);
        expect(vec).toBeDefined();
        return stableChromeFingerprint(vec!.input).key;
      });
      expect(new Set(keys).size).toBe(keys.length);
    });
  }
});

describe("stableChromeFingerprint edge cases", () => {
  test("caps layout length cleanly at 240 chars on token boundaries", () => {
    const elements = Array.from({ length: 16 }, (_, i) => ({
      cls: "android.widget.Button",
      text: `ActionLabelNumber${String(i).padStart(2, "0")}`,
      frame: [48, 450 + i * 70, 900, 60] as const,
      interactive: true,
    }));
    const footer = Array.from({ length: 8 }, (_, i) => ({
      cls: "android.widget.FrameLayout",
      desc: `NavigationTabItem${String(i).padStart(2, "0")}`,
      frame: [i * 130, 2200, 120, 180] as const,
      interactive: true,
    }));
    const header = Array.from({ length: 6 }, (_, i) => ({
      cls: "android.widget.ImageButton",
      id: `com.example.big:id/custom_header_action_${String(i).padStart(2, "0")}`,
      frame: [i * 160, 100, 140, 140] as const,
      interactive: true,
    }));
    const fp = stableChromeFingerprint({
      app: "com.example.big",
      size: { width: 1080, height: 2400 },
      elements: [...header, ...elements, ...footer],
    });
    expect(fp.layout.length).toBeLessThanOrEqual(240);
    expect(fp.layout.endsWith(",")).toBe(false);
    expect(fp.layout.endsWith("|")).toBe(false);
    expect(fp.layout.endsWith("=")).toBe(false);
  });

  test("scrubs JWT, bearer, and high-entropy tokens from titles and buttons", () => {
    expect(sanitizeScreenTitle("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123")).toBe("");
    expect(sanitizeScreenTitle("Bearer token_value_here")).toBe("");
    expect(sanitizeScreenTitle("a1b2c3d4e5f6g7h8i9j0")).toBe("");
    expect(sanitizeScreenTitle("9:41 AM")).toBe("");
    expect(sanitizeScreenTitle("100%")).toBe("");
    expect(sanitizeScreenTitle("Wi-Fi")).toBe("");
    expect(sanitizeScreenTitle("Navigate up")).toBe("");
    expect(sanitizeScreenTitle("Create account")).toBe("Create account");
  });
});

describe("AppMapRecorder, resolveMapRoute, and element-ids integration", () => {
  test("ElementIds.read, headingOf, androidTitleOf, and AppMapRecorder match golden vector byte-for-byte", () => {
    const createAccountTree = [
      '<FrameLayout />  [0,0][1080,2400]',
      '  <View id="statusBarBackground" />  [0,0][1080,72]',
      '  [0]<ImageButton id="back_button" /> "Navigate up"  [0,96][144,240]',
      '  <TextView id="title" /> "Create account"  [168,124][788,208]',
      '  [1]<EditText id="email_field" /> "Email"  [64,520][1016,652]',
      '  [2]<Button id="next_btn" /> "Next"  [64,720][1016,852]',
    ].join("\n");

    const ids = new ElementIds();
    ids.read(createAccountTree, { pkg: "com.example.music", size: { width: 1080, height: 2400 } });
    const layout = ids.lastLayout();
    const title = headingOf(createAccountTree);

    expect(title).toBe("Create account");
    expect(androidTitleOf(createAccountTree)).toBe("Create account");
    expect(layout).toBe("chrome:v1|h=back|a=btn:next,input");

    const recorder = new AppMapRecorder("sess-1", "android");
    recorder.noteScreen(
      { app: "com.example.music", platform: "android", heading: title, layout: layout! },
      createAccountTree,
      (t) => t,
    );
    const payload = recorder.payload();
    expect(payload).not.toBeNull();
    expect(payload!.screens).toHaveLength(1);
    const expected = byName.get("android_custom_header_create_account")!.expected;
    expect(payload!.screens[0]!.title).toBe(expected.title);
    expect(payload!.screens[0]!.layout).toBe(expected.layout);
    expect(payload!.screens[0]!.key).toBe(expected.screenId);
  });

  test("untitled screens keep empty title and stay distinct in AppMapRecorder and resolveMapRoute", () => {
    const onboarding = byName.get("android_untitled_onboarding_step")!;
    const permissions = byName.get("android_untitled_permissions_step")!;
    const fpA = stableChromeFingerprint(onboarding.input);
    const fpB = stableChromeFingerprint(permissions.input);

    expect(fpA.title).toBe("");
    expect(fpB.title).toBe("");
    expect(fpA.key).not.toBe(fpB.key);

    const recorder = new AppMapRecorder("sess-2", "android");
    const rawA = { app: onboarding.input.app, platform: "android" as const, heading: fpA.title, layout: fpA.layout };
    const rawB = { app: permissions.input.app, platform: "android" as const, heading: fpB.title, layout: fpB.layout };
    const rawC = { app: onboarding.input.app, platform: "android" as const, heading: "Ready", layout: "chrome:v1|a=btn:done" };

    recorder.noteScreen(rawA, "", (t) => t);
    recorder.noteScreen(rawB, "", (t) => t);
    recorder.noteScreen(rawC, "", (t) => t);
    recorder.noteAction(rawA, { verb: "tap", kind: "label", value: "Get started" }, rawB);
    recorder.noteAction(rawB, { verb: "tap", kind: "label", value: "Allow" }, rawC);

    const payload = recorder.payload()!;
    expect(payload.screens).toHaveLength(3);
    expect(payload.screens[0]!.title).toBe("");
    expect(payload.screens[1]!.title).toBe("");

    const route = resolveMapRoute(recorder.snapshot(), {
      app: onboarding.input.app,
      target: "Allow",
    });
    expect(route).toEqual(["Get started", "Allow"]);
  });
});
