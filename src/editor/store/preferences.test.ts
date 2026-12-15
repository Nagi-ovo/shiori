import "../../test/setupDom";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createAppStore, loadInitialPrefs } from "./store";

const key = "shiori:prefs:v1";
let previous: string | null;

beforeEach(() => {
  previous = localStorage.getItem(key);
  localStorage.removeItem(key);
});

afterEach(() => {
  if (previous === null) localStorage.removeItem(key);
  else localStorage.setItem(key, previous);
});

function write(settings: unknown) {
  localStorage.setItem(key, JSON.stringify(settings));
}

// happy-dom permits all writes. Limit only this operation to model a
// browser denying access or running out of local storage.
function withStorageFailure({
  failure,
  run,
}: {
  failure: "access" | "write";
  run: () => void;
}) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const available = localStorage;
  const limited = {
    getItem: (name: string) => available.getItem(name),
    setItem() {
      throw new DOMException("No space", "QuotaExceededError");
    },
  };
  try {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        if (failure === "access") throw new DOMException("Denied", "SecurityError");
        return limited;
      },
    });
    run();
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

describe("interface headings", () => {
  test("new and legacy profiles start with the same upright sans headings", () => {
    expect(loadInitialPrefs().serifHeadings).toBe(false);
    for (const serifAccents of [true, false]) {
      write({ serifAccents, pageMargin: "Roomy", accentColor: "#3f7d55" });
      expect(loadInitialPrefs()).toMatchObject({
        serifHeadings: false,
        pageMargin: "Roomy",
        accentColor: "#3f7d55",
      });
    }
  });

  test("only an explicit choice enables serif headings, and it can be undone", () => {
    write({ serifHeadings: "true", serifAccents: true });
    expect(loadInitialPrefs().serifHeadings).toBe(false);
    write({ serifHeadings: true, serifAccents: false });
    const reader = createAppStore().getState();
    expect(reader.prefs.serifHeadings).toBe(true);
    reader.setPrefs({ colorMode: "Dark" });
    expect(loadInitialPrefs().serifHeadings).toBe(true);
    reader.setPrefs({ serifHeadings: false });
    expect(loadInitialPrefs().serifHeadings).toBe(false);
    reader.setPrefs({ serifHeadings: true });
    expect(loadInitialPrefs().serifHeadings).toBe(true);
  });
});

describe("reader preferences across windows", () => {
  test("a damaged color list cannot stop highlighting or recording a new swatch", () => {
    for (const recentColors of [null, {}, "red", 32]) {
      write({ recentColors, theme: "Everforest", pageMargin: "Roomy" });
      const reader = createAppStore();
      expect(reader.getState().prefs).toMatchObject({
        theme: "Everforest",
        pageMargin: "Roomy",
        recentColors: [],
      });
      reader.getState().pushRecentColor("#AA0055");
      expect(loadInitialPrefs().recentColors).toEqual(["#aa0055"]);
    }
  });

  test("retains valid swatches in order and makes room for the last color chosen", () => {
    write({
      recentColors: [
        "#336699", 123, "#aa5555", null, "#36C", "not a color", "#336699",
        "#550000", "#660000", "#770000", "#880000",
      ],
    });
    expect(loadInitialPrefs().recentColors).toEqual([
      "#336699", "#aa5555", "#3366cc", "#550000", "#660000", "#770000",
    ]);
    const reader = createAppStore();
    reader.getState().pushRecentColor("#AA5555");
    reader.getState().pushRecentColor("#00ff00");
    expect(loadInitialPrefs().recentColors).toEqual([
      "#00ff00", "#aa5555", "#336699", "#3366cc", "#550000", "#660000",
    ]);
  });

  test("a bad field leaves unrelated display, navigation and privacy choices intact", () => {
    write({
      theme: "Night",
      accentColor: "#3F7D55",
      navigatorView: "marks",
      navigatorWidth: 412,
      showNavigator: true,
      preRenderThumbs: false,
      pageMargin: "Roomy",
      browserPersistSession: false,
      lastSeenChangelogVersion: "26.11.16",
      recentColors: [true],
    });
    const stored = localStorage.getItem(key);
    expect(loadInitialPrefs()).toMatchObject({
      colorMode: "Dark",
      accentColor: "#3f7d55",
      navigatorView: "marks",
      navigatorWidth: 412,
      showNavigator: true,
      preRenderThumbs: false,
      pageMargin: "Roomy",
      browserPersistSession: false,
      lastSeenChangelogVersion: "26.11.16",
      recentColors: [],
    });
    expect(localStorage.getItem(key)).toBe(stored);
  });

  test("invalid scale, toggle and panel choices fall back individually", () => {
    write({
      showNavigator: "false",
      preRenderThumbs: 1,
      pageMargin: "Tiny",
      navigatorView: "unknown",
      navigatorWidth: -300,
      lastSeenChangelogVersion: ["26.11.16"],
      remoteImagePolicy: "never",
    });
    const prefs = loadInitialPrefs();
    expect(prefs).toMatchObject({
      showNavigator: false,
      preRenderThumbs: true,
      pageMargin: "Comfortable",
      navigatorView: "pages",
      navigatorWidth: 236,
      remoteImagePolicy: "never",
    });
    expect(prefs.lastSeenChangelogVersion).toBeUndefined();
  });

  test("a malformed settings file is safe to read and replace", () => {
    for (const raw of ["{", "null", "[1,2]", '"bad"']) {
      localStorage.setItem(key, raw);
      expect(loadInitialPrefs().recentColors).toEqual([]);
      createAppStore().getState().setPrefs({ theme: "Everforest" });
      expect(loadInitialPrefs().theme).toBe("Everforest");
    }
  });

  test("independent changes from two open readers survive in either order", () => {
    write({ pageMargin: "Roomy" });
    const left = createAppStore();
    const right = createAppStore();
    left.getState().setPrefs({ colorMode: "Dark" });
    right.getState().setPrefs({ theme: "Everforest" });
    expect(right.getState().prefs).toMatchObject({
      theme: "Everforest", colorMode: "Dark", pageMargin: "Roomy",
    });
    left.getState().setPrefs({ colorMode: "Light" });
    expect(loadInitialPrefs()).toMatchObject({
      theme: "Everforest", colorMode: "Light", pageMargin: "Roomy",
    });
    right.getState().pushRecentColor("#334455");
    left.getState().setPrefs({ pageMargin: "Tight" });
    expect(loadInitialPrefs().recentColors).toEqual(["#334455"]);
  });

  test("an external reset clears old settings without blocking the next edit", () => {
    write({ theme: "Everforest", navigatorWidth: 380, recentColors: ["#123456"] });
    const reader = createAppStore();
    expect(reader.getState().prefs.theme).toBe("Everforest");
    localStorage.removeItem(key);
    reader.getState().setPrefs({ colorMode: "Dark" });
    expect(loadInitialPrefs()).toMatchObject({
      colorMode: "Dark", theme: "Default", recentColors: [], navigatorWidth: 236,
    });
  });

  test("denied storage preserves live changes across settings and swatches", () => {
    write({ pageMargin: "Roomy" });
    const reader = createAppStore();
    withStorageFailure({
      failure: "access",
      run: () => {
        reader.getState().setPrefs({ theme: "Everforest" });
        reader.getState().pushRecentColor("#224466");
        expect(reader.getState().prefs).toMatchObject({
          theme: "Everforest", pageMargin: "Roomy", recentColors: ["#224466"],
        });
      },
    });
    reader.getState().setPrefs({ colorMode: "Dark" });
    expect(loadInitialPrefs()).toMatchObject({
      theme: "Everforest", pageMargin: "Roomy", recentColors: ["#224466"],
      colorMode: "Dark",
    });
  });

  test("a failed save retries only this window's edits and then forgets them", () => {
    const left = createAppStore();
    const right = createAppStore();
    withStorageFailure({
      failure: "write",
      run: () => {
        left.getState().setPrefs({ theme: "Everforest" });
        left.getState().pushRecentColor("#aa2255");
        left.getState().pushRecentColor("#112211");
        expect(left.getState().prefs).toMatchObject({
          theme: "Everforest", recentColors: ["#112211", "#aa2255"],
        });
      },
    });
    right.getState().setPrefs({ colorMode: "Dark" });
    right.getState().pushRecentColor("#123456");
    expect(loadInitialPrefs()).toMatchObject({
      theme: "Default", recentColors: ["#123456"],
    });
    left.getState().setPrefs({ pageMargin: "Tight" });
    expect(loadInitialPrefs()).toMatchObject({
      colorMode: "Dark", theme: "Everforest", pageMargin: "Tight",
      recentColors: ["#112211", "#aa2255", "#123456"],
    });
    right.getState().setPrefs({ theme: "Default" });
    right.getState().pushRecentColor("#aa2255");
    left.getState().setPrefs({ showNavigator: true });
    expect(loadInitialPrefs()).toMatchObject({
      theme: "Default", recentColors: ["#aa2255", "#112211", "#123456"],
    });
  });
});
