import { describe, expect, test } from "bun:test";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { resolveDeviceProfile } from "@lusor/local/device-profile";
import {
  createInteractEngine,
  type InteractCheckerAnswer,
  type InteractCheckerImage,
  type InteractCheckerQuestion,
  type InteractDispatchRequest,
  type InteractScreenInput,
} from "@lusor/local/interact-engine";
import type { KeyboardGuard } from "@lusor/local/keyboard-rect";
import {
  createDeviceRuns,
  DeviceScriptError,
  type DeviceElement,
  type DeviceHooks,
} from "../src/extensions/device-tools.js";

const SCREEN_SIZE = { width: 1080, height: 2400 };
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const OPEN_KEYBOARD: KeyboardGuard = {
  rect: { left: 0, top: 1500, right: 1080, bottom: 2400 },
  focusedBottom: 620,
};

const DEAD_HEADER: DeviceElement = {
  index: null,
  label: "Create account",
  desc: "",
  ident: "com.example.music:id/title",
  cls: "android.widget.TextView",
  frame: [340, 120, 400, 72],
};

const SUBMIT_BUTTON: DeviceElement = {
  index: 3,
  label: "Create account",
  desc: "",
  ident: "com.example.music:id/name_next_button",
  cls: "android.widget.Button",
  frame: [240, 1820, 600, 132],
};

function serializeScreen(els: readonly DeviceElement[]): string {
  return JSON.stringify({
    app: "com.example.music",
    title: "Create account",
    elements: els.map((e) => ({
      type: e.cls,
      ...(e.label ? { text: e.label } : {}),
      ...(e.desc ? { desc: e.desc } : {}),
      ...(e.ident ? { res: e.ident } : {}),
      box: [e.frame[0], e.frame[1], e.frame[0] + e.frame[2], e.frame[1] + e.frame[3]],
    })),
  });
}

function createHarness(opts: {
  readMode?: "tree" | "hybrid";
  els: DeviceElement[];
  keyboardOpen?: boolean;
  strictMultiMatch?: boolean;
  checker?: (qs: Record<string, InteractCheckerQuestion>) => Record<string, InteractCheckerAnswer>;
}) {
  const mode = opts.readMode ?? "hybrid";
  const dispatched: InteractDispatchRequest[] = [];
  const checkerQuestions: Array<Record<string, InteractCheckerQuestion>> = [];
  let shotCalls = 0;

  const shot = async () => {
    shotCalls++;
    return { data: TINY_PNG_BASE64, mimeType: "image/png", px: SCREEN_SIZE };
  };

  const ask = async (
    _purpose: string,
    _images: Record<string, InteractCheckerImage>,
    qs: Record<string, InteractCheckerQuestion>,
  ): Promise<Record<string, InteractCheckerAnswer>> => {
    checkerQuestions.push(qs);
    if (opts.checker) return opts.checker(qs);
    const answers: Record<string, InteractCheckerAnswer> = {};
    for (const [key, q] of Object.entries(qs)) {
      answers[key] = q.type === "noul"
        ? { noul: 0.05 }
        : { box: { left: 0.3, right: 0.7, top: 0.05, bottom: 0.08 }, confidence: 0.2 };
    }
    return answers;
  };

  const engine = createInteractEngine<DeviceElement>({
    platform: "android",
    readMode: mode,
    strictMultiMatch: opts.strictMultiMatch,
    profile: resolveDeviceProfile({
      platform: "android",
      route: "android_dex",
      readMode: mode,
      swipeCatchSchema: 2,
      checkerConfigured: mode === "hybrid",
    }),
    size: () => SCREEN_SIZE,
    keyboardGuard: () => (opts.keyboardOpen ? OPEN_KEYBOARD : undefined),
    shot,
    ask: mode === "hybrid" ? ask : undefined,
    dispatch: async (request) => {
      dispatched.push(request);
      return { ok: true };
    },
    readScreen: async (): Promise<InteractScreenInput<DeviceElement>> => {
      const text = serializeScreen(opts.els);
      return { text, tree: text, els: opts.els, size: SCREEN_SIZE, source: "tree", app: "com.example.music", settled: true };
    },
  });

  const hooks: DeviceHooks = {
    platform: "android",
    sessionId: "header-guard-session",
    readMode: mode,
    checkerConfigured: mode === "hybrid",
    requireChecker: false,
    strictMultiMatch: opts.strictMultiMatch,
    egress: { project: (value) => value },
    size: () => SCREEN_SIZE,
    shot,
    ask,
    readTree: async () => {
      const r = await engine.read({ fresh: true, raw: true });
      return { els: [...r.screen.els], text: r.screen.text };
    },
    engine,
    currentEls: () => (engine.currentEls ? [...engine.currentEls] : undefined),
    readScreen: async () => (await engine.read({ fresh: true, raw: true })).screen.text,
    openUrl: async () => ({ ok: false, text: "", details: {} }),
    backButton: () => null,
    progress: async () => {},
    mayContinue: () => true,
    mutationSeq: () => engine.mutationSeq,
    foregroundApp: () => "com.example.music",
    foregroundNow: async () => "com.example.music",
    currentTree: () => engine.currentTree,
  };

  const runs = createDeviceRuns(hooks);
  const toolsByName = new Map(runs.tools.map((t) => [t.name, t]));
  const ctx = {} as ExtensionToolContext;

  const callTool = async (name: string, params: Record<string, unknown>, id = `call-${name}-${Math.random()}`) => {
    const tool = toolsByName.get(name);
    if (!tool) throw new Error(`missing tool ${name}`);
    return tool.execute(id, params, undefined, undefined, ctx);
  };

  const snapshot = async () => {
    const r = await engine.read({ fresh: true, raw: false });
    runs.noteRead("snap", { els: [...r.screen.els], text: r.screen.text }, "tree");
    return r.screen;
  };

  return { engine, runs, dispatched, checkerQuestions, shotCalls: () => shotCalls, callTool, snapshot };
}

function resultText(res: Record<string, unknown>): string {
  const content = res.content;
  if (!Array.isArray(content)) return "";
  return content
    .map((item) => (typeof item === "object" && item !== null && "text" in item && typeof item.text === "string" ? item.text : ""))
    .join("\n");
}

async function expectNotFound(run: () => Promise<unknown>): Promise<DeviceScriptError> {
  try {
    await run();
  } catch (err) {
    expect(err).toBeInstanceOf(DeviceScriptError);
    const scriptErr = err as DeviceScriptError;
    expect(scriptErr.kind).toBe("NotFoundError");
    return scriptErr;
  }
  throw new Error("expected DeviceScriptError(NotFoundError)");
}

describe("device-tools non-interactive header guard", () => {
  test("hybrid phone_tap refuses sole dead header immediately when keyboard is open and checker sees no button", async () => {
    const h = createHarness({
      readMode: "hybrid",
      els: [DEAD_HEADER],
      keyboardOpen: true,
      checker: (qs) => {
        const out: Record<string, InteractCheckerAnswer> = {};
        for (const [k, q] of Object.entries(qs)) {
          out[k] = q.type === "noul" ? { noul: 0.04 } : { box: { left: 0, right: 0, top: 0, bottom: 0 }, confidence: 0.1 };
        }
        return out;
      },
    });
    await h.snapshot();

    const err = await expectNotFound(() =>
      h.callTool("phone_tap", { selector: { text: "Create account" }, timeout: 5000 }),
    );
    expect(err.message).toContain("non-clickable header");
    expect(err.message).toContain("dismiss the keyboard");
    expect(err.device.scrolls).toBeUndefined();
    expect(h.dispatched).toEqual([]);
    expect(h.checkerQuestions).toHaveLength(1);
    expect(Object.values(h.checkerQuestions[0]!).some((q) => q.instructions.includes("tappable button or control (not a page heading)"))).toBe(true);
  });

  test("hybrid phone_tap and phone_longTap refuse when keyboard is open and checker box lands inside dead header", async () => {
    const h = createHarness({
      readMode: "hybrid",
      els: [DEAD_HEADER],
      keyboardOpen: true,
      checker: (qs) => {
        const out: Record<string, InteractCheckerAnswer> = {};
        for (const [k, q] of Object.entries(qs)) {
          out[k] = q.type === "noul"
            ? { noul: 0.91 }
            : { box: { left: 0.35, right: 0.65, top: 0.05, bottom: 0.08 }, confidence: 0.9 };
        }
        return out;
      },
    });
    await h.snapshot();

    const tapErr = await expectNotFound(() =>
      h.callTool("phone_tap", { selector: { text: "Create account" }, timeout: 5000 }),
    );
    expect(tapErr.message).toContain("dismiss the keyboard");
    expect(tapErr.device.scrolls).toBeUndefined();

    const longErr = await expectNotFound(() =>
      h.callTool("phone_longTap", { selector: { text: "Create account" }, timeout: 5000 }),
    );
    expect(longErr.message).toContain("dismiss the keyboard");
    expect(longErr.device.scrolls).toBeUndefined();
    expect(h.dispatched).toEqual([]);
  });

  test("hybrid phone_tap taps real visual button located outside dead header", async () => {
    const h = createHarness({
      readMode: "hybrid",
      els: [DEAD_HEADER],
      keyboardOpen: true,
      checker: (qs) => {
        const out: Record<string, InteractCheckerAnswer> = {};
        for (const [k, q] of Object.entries(qs)) {
          out[k] = q.type === "noul"
            ? { noul: 0.96 }
            : { box: { left: 0.25, right: 0.75, top: 0.48, bottom: 0.54 }, confidence: 0.95 };
        }
        return out;
      },
    });
    await h.snapshot();

    await h.callTool("phone_tap", { selector: { text: "Create account" } });
    expect(h.checkerQuestions).toHaveLength(1);
    expect(h.dispatched).toHaveLength(1);
    expect(h.dispatched[0]!.params).toMatchObject({ x: 540, y: 1224 });
  });

  test("tree-only phone_tap refuses sole dead header immediately when keyboard is open", async () => {
    const h = createHarness({
      readMode: "tree",
      els: [DEAD_HEADER],
      keyboardOpen: true,
    });
    await h.snapshot();

    const err = await expectNotFound(() =>
      h.callTool("phone_tap", { selector: { text: "Create account" }, timeout: 5000 }),
    );
    expect(err.message).toContain("dismiss the keyboard");
    expect(err.device.scrolls).toBeUndefined();
    expect(h.dispatched).toEqual([]);
    expect(h.checkerQuestions).toHaveLength(0);
  });

  test("tree-only phone_tap without keyboard open preserves existing tap behavior", async () => {
    const h = createHarness({
      readMode: "tree",
      els: [DEAD_HEADER],
      keyboardOpen: false,
    });
    await h.snapshot();

    await h.callTool("phone_tap", { selector: { text: "Create account" } });
    expect(h.dispatched).toHaveLength(1);
    expect(h.dispatched[0]!.params).toMatchObject({ x: 540, y: 156 });
    expect(h.checkerQuestions).toHaveLength(0);
  });

  test("multi-match with dead header and clickable button picks button directly at Tier 1 with 0 checker calls", async () => {
    for (const readMode of ["hybrid", "tree"] as const) {
      const h = createHarness({
        readMode,
        els: [DEAD_HEADER, SUBMIT_BUTTON],
        keyboardOpen: false,
        strictMultiMatch: true,
      });
      await h.snapshot();

      await h.callTool("phone_tap", { selector: { text: "Create account" } });
      expect(h.checkerQuestions).toHaveLength(0);
      expect(h.shotCalls()).toBe(0);
      expect(h.dispatched).toHaveLength(1);
      expect(h.dispatched[0]!.params).toMatchObject({ x: 540, y: 1886 });
    }
  });

  test("non-clickable TextView inside a clickable row stays Tier 1 with 0 checker calls", async () => {
    const clickableRow: DeviceElement = {
      index: 4,
      label: "",
      desc: "",
      ident: "com.example.music:id/row_container",
      cls: "android.widget.LinearLayout",
      frame: [0, 110, 1080, 120],
    };
    const rowTitle: DeviceElement = {
      index: null,
      label: "Create account",
      desc: "",
      ident: "com.example.music:id/title",
      cls: "android.widget.TextView",
      frame: [48, 130, 400, 64],
    };
    const h = createHarness({
      readMode: "hybrid",
      els: [clickableRow, rowTitle],
      keyboardOpen: true,
    });
    await h.snapshot();

    await h.callTool("phone_tap", { selector: { text: "Create account" } });
    expect(h.checkerQuestions).toHaveLength(0);
    expect(h.shotCalls()).toBe(0);
    expect(h.dispatched).toHaveLength(1);
    expect(h.dispatched[0]!.params).toMatchObject({ x: 248, y: 162 });
  });

  test("explicit ref, res, indexed selector, and queries remain unaffected with 0 checker calls", async () => {
    const treeH = createHarness({
      readMode: "tree",
      els: [DEAD_HEADER],
      keyboardOpen: true,
    });
    await treeH.snapshot();
    const visRes = await treeH.callTool("phone_visible", { selector: { text: "Create account" } }) as unknown as Record<string, unknown>;
    expect(resultText(visRes)).toContain("true");
    expect(treeH.checkerQuestions).toHaveLength(0);

    const h = createHarness({
      readMode: "hybrid",
      els: [DEAD_HEADER],
      keyboardOpen: true,
    });
    const snap = await h.snapshot();

    const textRes = await h.callTool("phone_text", { selector: { text: "Create account" } }) as unknown as Record<string, unknown>;
    expect(resultText(textRes)).toContain("Create account");
    expect(h.checkerQuestions).toHaveLength(0);

    const countRes = await h.callTool("phone_count", { selector: { text: "Create account" } }) as unknown as Record<string, unknown>;
    expect(resultText(countRes)).toContain("1");
    expect(h.checkerQuestions).toHaveLength(0);

    await h.callTool("phone_tap", { selector: { ref: snap.els[0]!.ref!, seq: snap.seq } });
    expect(h.checkerQuestions).toHaveLength(0);

    await h.snapshot();
    await h.callTool("phone_tap", { selector: { res: "title" } });
    expect(h.checkerQuestions).toHaveLength(0);

    await h.snapshot();
    await h.callTool("phone_tap", { selector: { text: "Create account", index: 0 } });
    expect(h.checkerQuestions).toHaveLength(0);
  });
});
