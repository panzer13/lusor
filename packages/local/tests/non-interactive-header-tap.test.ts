import { describe, expect, test } from "bun:test";
import { resolveDeviceProfile } from "../src/device-profile.js";
import {
  createInteractEngine,
  isNonInteractiveHeaderTarget,
  preferInteractiveMatches,
  type InteractCheckerAnswer,
  type InteractCheckerImage,
  type InteractCheckerQuestion,
  type InteractDispatchOutcome,
  type InteractDispatchRequest,
  type InteractElement,
  type InteractScreenInput,
  type InteractSize,
  type InteractTransport,
} from "../src/interact-engine.js";
import type { KeyboardGuard } from "../src/keyboard-rect.js";

const SCREEN_SIZE: InteractSize = { width: 1080, height: 2400 };
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const OPEN_KEYBOARD: KeyboardGuard = {
  rect: { left: 0, top: 1500, right: 1080, bottom: 2400 },
  focusedBottom: 620,
};

const DEAD_HEADER: InteractElement = {
  index: null,
  label: "Create account",
  desc: "",
  ident: "com.example.music:id/title",
  cls: "android.widget.TextView",
  frame: [340, 120, 400, 72],
};

const SUBMIT_BUTTON: InteractElement = {
  index: 3,
  label: "Create account",
  desc: "",
  ident: "com.example.music:id/name_next_button",
  cls: "android.widget.Button",
  frame: [240, 1820, 600, 132],
};

function makeScreen(els: readonly InteractElement[]): InteractScreenInput<InteractElement> {
  return {
    text: JSON.stringify({ elements: els.map((e) => ({ type: e.cls, text: e.label })) }),
    els,
    size: SCREEN_SIZE,
    source: "tree",
    settled: true,
  };
}

function createHarness(opts: {
  readMode?: "tree" | "hybrid";
  els: readonly InteractElement[];
  keyboardOpen?: boolean;
  strictMultiMatch?: boolean;
  checker?: (qs: Record<string, InteractCheckerQuestion>) => Record<string, InteractCheckerAnswer>;
}) {
  const mode = opts.readMode ?? "hybrid";
  const dispatched: InteractDispatchRequest[] = [];
  const checkerQuestions: Array<Record<string, InteractCheckerQuestion>> = [];
  let shotCalls = 0;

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

  const transport: InteractTransport<InteractElement> = {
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
    settle: async () => {},
    keyboardGuard: () => (opts.keyboardOpen ? OPEN_KEYBOARD : undefined),
    shot: async () => {
      shotCalls++;
      return { data: TINY_PNG_BASE64, mimeType: "image/png", px: SCREEN_SIZE };
    },
    ask: mode === "hybrid" ? ask : undefined,
    dispatch: async (request): Promise<InteractDispatchOutcome<InteractElement>> => {
      dispatched.push(request);
      return { ok: true };
    },
    readScreen: async () => makeScreen(opts.els),
  };

  const engine = createInteractEngine(transport);
  engine.adoptRead(makeScreen(opts.els), { settled: true, discloseRefs: true });

  return {
    engine,
    dispatched,
    checkerQuestions,
    shotCalls: () => shotCalls,
  };
}

describe("non-interactive header target helpers", () => {
  test("classifies top non-clickable static text headers and excludes interactive containers and legacy stubs", () => {
    const fullscreenRoot: InteractElement = {
      index: 0,
      label: "",
      ident: "android:id/content",
      cls: "android.widget.FrameLayout",
      frame: [0, 0, 1080, 2400],
    };
    const clickableRow: InteractElement = {
      index: 4,
      label: "",
      ident: "com.example.music:id/row",
      cls: "android.widget.LinearLayout",
      frame: [0, 110, 1080, 120],
    };
    const rowTitle: InteractElement = {
      index: null,
      label: "Create account",
      ident: "com.example.music:id/title",
      cls: "android.widget.TextView",
      frame: [48, 130, 400, 64],
    };
    const legacyStub: InteractElement = {
      label: "Create account",
      ident: "com.example.music:id/title",
      cls: "android.widget.TextView",
      frame: [340, 120, 400, 72],
    };
    const topStaticText: InteractElement = {
      index: null,
      label: "Sign up",
      ident: "",
      cls: "StaticText",
      frame: [300, 100, 480, 60],
    };
    const bodyText: InteractElement = {
      index: null,
      label: "Terms apply",
      ident: "com.example.music:id/body_copy",
      cls: "android.widget.TextView",
      frame: [48, 900, 900, 80],
    };
    const screenElement: InteractElement = {
      ...DEAD_HEADER,
      src: "screen",
    };

    expect(isNonInteractiveHeaderTarget(DEAD_HEADER, [fullscreenRoot, DEAD_HEADER], SCREEN_SIZE)).toBe(true);
    expect(isNonInteractiveHeaderTarget(topStaticText, [topStaticText], SCREEN_SIZE)).toBe(true);
    expect(isNonInteractiveHeaderTarget(rowTitle, [clickableRow, rowTitle], SCREEN_SIZE)).toBe(false);
    expect(isNonInteractiveHeaderTarget(legacyStub, [legacyStub], SCREEN_SIZE)).toBe(false);
    expect(isNonInteractiveHeaderTarget(SUBMIT_BUTTON, [DEAD_HEADER, SUBMIT_BUTTON], SCREEN_SIZE)).toBe(false);
    expect(isNonInteractiveHeaderTarget(bodyText, [bodyText], SCREEN_SIZE)).toBe(false);
    expect(isNonInteractiveHeaderTarget(screenElement, [screenElement], SCREEN_SIZE)).toBe(false);

    expect(preferInteractiveMatches([DEAD_HEADER, SUBMIT_BUTTON], [DEAD_HEADER, SUBMIT_BUTTON], SCREEN_SIZE)).toEqual([
      SUBMIT_BUTTON,
    ]);
    expect(preferInteractiveMatches([DEAD_HEADER, topStaticText], [DEAD_HEADER, topStaticText], SCREEN_SIZE)).toEqual([
      DEAD_HEADER,
      topStaticText,
    ]);
  });
});

describe("InteractEngine non-interactive header guard", () => {
  test("hybrid mode escalates sole dead header tap to screen checker and refuses with keyboard hint when hidden", async () => {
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

    const res = await h.engine.tap({ selector: { kind: "text", value: "Create account" } });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("non-clickable header");
    expect(res.error).toContain("dismiss the keyboard");
    expect(h.dispatched).toEqual([]);
    expect(h.checkerQuestions).toHaveLength(1);
    expect(Object.values(h.checkerQuestions[0]!).some((q) => q.instructions.includes("tappable button or control (not a page heading)"))).toBe(true);
  });

  test("hybrid mode refuses dead header tap when keyboard is open and screen checker box still lands on the dead header", async () => {
    const h = createHarness({
      readMode: "hybrid",
      els: [DEAD_HEADER],
      keyboardOpen: true,
      checker: (qs) => {
        const out: Record<string, InteractCheckerAnswer> = {};
        for (const [k, q] of Object.entries(qs)) {
          out[k] = q.type === "noul"
            ? { noul: 0.92 }
            : { box: { left: 0.35, right: 0.65, top: 0.05, bottom: 0.08 }, confidence: 0.91 };
        }
        return out;
      },
    });

    const res = await h.engine.longTap({ selector: { kind: "text", value: "Create account" } });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("non-clickable header");
    expect(res.error).toContain("dismiss the keyboard");
    expect(h.dispatched).toEqual([]);
    expect(h.checkerQuestions).toHaveLength(1);
  });

  test("hybrid mode taps real visual button located outside dead header", async () => {
    const h = createHarness({
      readMode: "hybrid",
      els: [DEAD_HEADER],
      keyboardOpen: true,
      checker: (qs) => {
        const out: Record<string, InteractCheckerAnswer> = {};
        for (const [k, q] of Object.entries(qs)) {
          out[k] = q.type === "noul"
            ? { noul: 0.95 }
            : { box: { left: 0.25, right: 0.75, top: 0.48, bottom: 0.54 }, confidence: 0.94 };
        }
        return out;
      },
    });

    const res = await h.engine.tap({ selector: { kind: "text", value: "Create account" } });
    expect(res.ok).toBe(true);
    expect(h.checkerQuestions).toHaveLength(1);
    expect(h.dispatched).toHaveLength(1);
    expect(h.dispatched[0]!.params).toMatchObject({ x: 540, y: 1224 });
  });

  test("tree-only mode with keyboard open refuses sole dead header immediately", async () => {
    const h = createHarness({
      readMode: "tree",
      els: [DEAD_HEADER],
      keyboardOpen: true,
    });

    const res = await h.engine.tap({ selector: { kind: "text", value: "Create account" } });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("non-clickable header");
    expect(res.error).toContain("dismiss the keyboard");
    expect(h.dispatched).toEqual([]);
    expect(h.checkerQuestions).toHaveLength(0);
  });

  test("tree-only mode without keyboard open preserves existing tap behavior", async () => {
    const h = createHarness({
      readMode: "tree",
      els: [DEAD_HEADER],
      keyboardOpen: false,
    });

    const res = await h.engine.tap({ selector: { kind: "text", value: "Create account" } });
    expect(res.ok).toBe(true);
    expect(h.dispatched).toHaveLength(1);
    expect(h.dispatched[0]!.params).toMatchObject({ x: 540, y: 156 });
    expect(h.checkerQuestions).toHaveLength(0);
  });

  test("multi-match prefers interactive button over dead header at Tier 1 with 0 checker calls", async () => {
    const h = createHarness({
      readMode: "hybrid",
      els: [DEAD_HEADER, SUBMIT_BUTTON],
      keyboardOpen: false,
      strictMultiMatch: true,
    });

    const res = await h.engine.tap({ selector: { kind: "text", value: "Create account" } });
    expect(res.ok).toBe(true);
    expect(h.checkerQuestions).toHaveLength(0);
    expect(h.shotCalls()).toBe(0);
    expect(h.dispatched).toHaveLength(1);
    expect(h.dispatched[0]!.params).toMatchObject({ x: 540, y: 1886 });
  });

  test("non-clickable TextView inside a clickable row stays Tier 1 with 0 checker calls", async () => {
    const clickableRow: InteractElement = {
      index: 4,
      label: "",
      ident: "com.example.music:id/row_container",
      cls: "android.widget.LinearLayout",
      frame: [0, 110, 1080, 120],
    };
    const rowText: InteractElement = {
      index: null,
      label: "Create account",
      ident: "com.example.music:id/title",
      cls: "android.widget.TextView",
      frame: [48, 130, 400, 64],
    };
    const h = createHarness({
      readMode: "hybrid",
      els: [clickableRow, rowText],
      keyboardOpen: true,
    });

    const res = await h.engine.tap({ selector: { kind: "text", value: "Create account" } });
    expect(res.ok).toBe(true);
    expect(h.checkerQuestions).toHaveLength(0);
    expect(h.shotCalls()).toBe(0);
    expect(h.dispatched).toHaveLength(1);
    expect(h.dispatched[0]!.params).toMatchObject({ x: 248, y: 162 });
  });

  test("explicit ref, res, indexed selector, and non-tap queries remain unaffected with 0 checker calls", async () => {
    const h = createHarness({
      readMode: "hybrid",
      els: [DEAD_HEADER],
      keyboardOpen: true,
    });

    const queryLocate = await h.engine.locate({ selector: { kind: "text", value: "Create account" } });
    expect(queryLocate.ok).toBe(true);
    expect(h.checkerQuestions).toHaveLength(0);

    const indexedTap = await h.engine.tap({ selector: { kind: "text", value: "Create account", index: 0 } });
    expect(indexedTap.ok).toBe(true);
    expect(h.checkerQuestions).toHaveLength(0);

    h.engine.adoptRead(makeScreen([DEAD_HEADER]), { settled: true, discloseRefs: true });
    const resTap = await h.engine.tap({ selector: { kind: "res", value: "title" } });
    expect(resTap.ok).toBe(true);
    expect(h.checkerQuestions).toHaveLength(0);

    const fresh = h.engine.adoptRead(makeScreen([DEAD_HEADER]), { settled: true, discloseRefs: true });
    const refTap = await h.engine.tap({ ref: fresh.els[0]!.ref!, seq: fresh.seq });
    expect(refTap.ok).toBe(true);
    expect(h.checkerQuestions).toHaveLength(0);
  });
});
