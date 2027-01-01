import { describe, expect, test } from "bun:test";
import { AppMapRecorder, appMapKey, resolveMapRoute } from "@lusor/local/app-map";
import { walkMap } from "../src/app-map.js";
import { screenViewFingerprint } from "../src/extensions/mobile-use/screen.js";
import type { ScreenView } from "../src/screen-reader.js";
import type { ScrapeElement, ScrapeScreen } from "../src/scrape.js";

function el(
  fields: Omit<ScrapeElement, "desc" | "value"> & { desc?: string; value?: string },
): ScrapeElement {
  return { desc: "", value: "", ...fields };
}

describe("agent-service app-map chrome:v1 fingerprinting", () => {
  test("walkMap produces stable chrome:v1 layout, readable title, and feed/keyboard invariance", () => {
    const recorder = new AppMapRecorder("sess-walk", "android");
    const walk = walkMap(recorder, "com.example.music", "android", (t) => t);

    const createAccount: ScrapeScreen = {
      app: "com.example.music",
      title: "",
      size: { width: 1080, height: 2400 },
      els: [
        el({ label: "Navigate up", type: "back", frame: [0, 96, 144, 144] }),
        el({ label: "Create account", type: "text", ident: "com.example.music:id/title", frame: [168, 124, 620, 84] }),
        el({ label: "Email", type: "text", field: true, frame: [64, 520, 952, 132] }),
        el({ label: "Next", type: "button", frame: [64, 720, 952, 132] }),
      ],
    };

    const createAccountWithKeyboard: ScrapeScreen = {
      app: "com.example.music",
      title: "",
      size: { width: 1080, height: 2400 },
      els: [
        el({ label: "Navigate up", type: "back", frame: [0, 96, 144, 144] }),
        el({ label: "Create account", type: "text", ident: "com.example.music:id/title", frame: [168, 124, 620, 84] }),
        el({ label: "alex@example.test", value: "alex@example.test", type: "text", field: true, frame: [64, 520, 952, 132] }),
        el({ label: "Next", type: "button", frame: [64, 720, 952, 132] }),
        el({ label: "a", type: "key", frame: [20, 1620, 96, 120] }),
        el({ label: "Done", type: "key", frame: [880, 2120, 180, 120] }),
      ],
    };

    const feedA: ScrapeScreen = {
      app: "com.example.music",
      title: "",
      size: { width: 1080, height: 2400 },
      els: [
        el({ label: "Home", type: "text", frame: [48, 120, 320, 80] }),
        el({ label: "Search", type: "icon", frame: [800, 104, 112, 112] }),
        el({ label: "Settings", type: "icon", frame: [936, 104, 112, 112] }),
        el({ label: "Track Alpha", type: "row", frame: [32, 320, 1016, 220] }),
        el({ label: "Track Beta", type: "row", frame: [32, 600, 1016, 220] }),
        el({ label: "Home", type: "button", frame: [0, 2180, 360, 220] }),
        el({ label: "Search", type: "button", frame: [360, 2180, 360, 220] }),
        el({ label: "Library", type: "button", frame: [720, 2180, 360, 220] }),
      ],
    };

    const feedB: ScrapeScreen = {
      app: "com.example.music",
      title: "",
      size: { width: 1080, height: 2400 },
      els: [
        el({ label: "Home", type: "text", frame: [48, 120, 320, 80] }),
        el({ label: "Search", type: "icon", frame: [800, 104, 112, 112] }),
        el({ label: "Settings", type: "icon", frame: [936, 104, 112, 112] }),
        el({ label: "Track Gamma", type: "row", frame: [32, 320, 1016, 220] }),
        el({ label: "Track Delta", type: "row", frame: [32, 600, 1016, 220] }),
        el({ label: "Track Epsilon", type: "row", frame: [32, 1980, 1016, 160] }),
        el({ label: "Home", type: "button", frame: [0, 2180, 360, 220] }),
        el({ label: "Search", type: "button", frame: [360, 2180, 360, 220] }),
        el({ label: "Library 3", type: "button", frame: [720, 2180, 360, 220] }),
      ],
    };

    walk.reached(createAccount, null);
    walk.reached(createAccountWithKeyboard, null);
    walk.reached(feedA, "Next");
    walk.reached(feedB, null);

    const payload = recorder.payload();
    expect(payload).not.toBeNull();
    expect(payload!.screens).toHaveLength(2);
    expect(payload!.screens[0]).toEqual({
      key: appMapKey("com.example.music", "Create account", "chrome:v1|h=back|a=btn:next,input"),
      app: "com.example.music",
      title: "Create account",
      layout: "chrome:v1|h=back|a=btn:next,input",
      controls: [],
    });
    expect(payload!.screens[1]).toEqual({
      key: appMapKey("com.example.music", "Home", "chrome:v1|h=search,settings|f=home,library,search"),
      app: "com.example.music",
      title: "Home",
      layout: "chrome:v1|h=search,settings|f=home,library,search",
      controls: [],
    });

    const route = resolveMapRoute(recorder.snapshot(), {
      app: "com.example.music",
      title: "Create account",
      target: "Next",
    });
    expect(route).toEqual(["Next"]);
  });

  test("screenViewFingerprint matches chrome:v1 layout and scrubs PII titles", () => {
    const view: Pick<ScreenView, "els" | "size" | "title"> = {
      title: "alice@example.test",
      size: { width: 1080, height: 2400 },
      els: [
        {
          index: null,
          label: "Navigate up",
          desc: "Navigate up",
          ident: "back_button",
          cls: "ImageButton",
          frame: [0, 96, 144, 144],
          src: "screen",
          value: "",
          on: null,
          type: "back",
        },
        {
          index: null,
          label: "Create account",
          desc: "",
          ident: "title",
          cls: "TextView",
          frame: [168, 124, 620, 84],
          src: "screen",
          value: "",
          on: null,
          type: "text",
        },
        {
          index: null,
          label: "Email",
          desc: "",
          ident: "email_field",
          cls: "EditText",
          frame: [64, 520, 952, 132],
          src: "screen",
          value: "",
          on: null,
          type: "button",
        },
        {
          index: null,
          label: "Next",
          desc: "",
          ident: "next_btn",
          cls: "Button",
          frame: [64, 720, 952, 132],
          src: "screen",
          value: "",
          on: null,
          type: "button",
        },
        {
          index: null,
          label: "Track Row",
          desc: "",
          ident: "",
          cls: "LinearLayout",
          frame: [32, 960, 1016, 180],
          src: "screen",
          value: "",
          on: null,
          type: "row",
        },
        {
          index: null,
          label: "q",
          desc: "",
          ident: "",
          cls: "Button",
          frame: [20, 1620, 96, 120],
          src: "screen",
          value: "",
          on: null,
          type: "key",
        },
      ],
    };

    const fp = screenViewFingerprint(view, "com.example.music");
    expect(fp).toEqual({
      heading: "Create account",
      layout: "chrome:v1|h=back|a=btn:next,input",
    });
  });
});
