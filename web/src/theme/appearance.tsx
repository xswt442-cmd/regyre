import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";

export type SchemeId = "parchment" | "midnight" | "slate" | "vermilion";
export type SurfaceId = "clean" | "drafting" | "halo";
export type MotionId = "none" | "calm" | "flow";

export const SCHEME_STORAGE_KEY = "regyre-scheme";
export const SURFACE_STORAGE_KEY = "regyre-surface";
export const MOTION_STORAGE_KEY = "regyre-motion";

export interface SchemeOption {
  id: SchemeId;
  label: string;
  themeColor: string;
  swatchBg: string;
  swatchAccent: string;
}

export const SCHEME_OPTIONS: SchemeOption[] = [
  {
    id: "parchment",
    label: "羊皮档案",
    themeColor: "#f5f2ec",
    swatchBg: "#f5f2ec",
    swatchAccent: "#775220",
  },
  {
    id: "midnight",
    label: "午夜星盘",
    themeColor: "#151a21",
    swatchBg: "#151a21",
    swatchAccent: "#e0a64b",
  },
  {
    id: "slate",
    label: "冷石展厅",
    themeColor: "#f3f5f8",
    swatchBg: "#f3f5f8",
    swatchAccent: "#25589b",
  },
  {
    id: "vermilion",
    label: "宣纸朱批",
    themeColor: "#fafaf7",
    swatchBg: "#fafaf7",
    swatchAccent: "#a63229",
  },
];

export const SURFACE_OPTIONS: Array<{ id: SurfaceId; label: string }> = [
  { id: "clean", label: "纯净" },
  { id: "drafting", label: "制图" },
  { id: "halo", label: "微光" },
];

export const MOTION_OPTIONS: Array<{ id: MotionId; label: string }> = [
  { id: "none", label: "零动效" },
  { id: "calm", label: "克制" },
  { id: "flow", label: "流光" },
];

function readScheme(): SchemeId {
  try {
    const raw = window.localStorage.getItem(SCHEME_STORAGE_KEY);
    if (
      raw === "parchment" ||
      raw === "midnight" ||
      raw === "slate" ||
      raw === "vermilion"
    ) {
      return raw;
    }
  } catch {
    // Ignore storage access errors.
  }
  return "parchment";
}

function readSurface(): SurfaceId {
  try {
    const raw = window.localStorage.getItem(SURFACE_STORAGE_KEY);
    if (raw === "clean" || raw === "drafting" || raw === "halo") {
      return raw;
    }
  } catch {
    // Ignore storage access errors.
  }
  return "drafting";
}

function readMotion(): MotionId {
  try {
    const raw = window.localStorage.getItem(MOTION_STORAGE_KEY);
    if (raw === "none" || raw === "calm" || raw === "flow") {
      return raw;
    }
  } catch {
    // Ignore storage access errors.
  }
  return "calm";
}

function applyAppearanceToDocument(
  scheme: SchemeId,
  surface: SurfaceId,
  motion: MotionId,
) {
  const root = document.documentElement;
  for (const option of SCHEME_OPTIONS) {
    root.classList.remove(`scheme-${option.id}`);
  }
  for (const option of SURFACE_OPTIONS) {
    root.classList.remove(`surface-${option.id}`);
  }
  for (const option of MOTION_OPTIONS) {
    root.classList.remove(`motion-${option.id}`);
  }
  root.classList.add(`scheme-${scheme}`, `surface-${surface}`, `motion-${motion}`);

  const meta = document.querySelector('meta[name="theme-color"]');
  const selected = SCHEME_OPTIONS.find((item) => item.id === scheme);
  if (meta && selected) {
    meta.setAttribute("content", selected.themeColor);
  }
}

interface AppearanceContextValue {
  scheme: SchemeId;
  surface: SurfaceId;
  motion: MotionId;
  setScheme: (scheme: SchemeId) => void;
  setSurface: (surface: SurfaceId) => void;
  setMotion: (motion: MotionId) => void;
}

const AppearanceContext = createContext<AppearanceContextValue>({
  scheme: "parchment",
  surface: "drafting",
  motion: "calm",
  setScheme: () => {},
  setSurface: () => {},
  setMotion: () => {},
});

export function useAppearance(): AppearanceContextValue {
  return useContext(AppearanceContext);
}

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [scheme, setSchemeState] = useState<SchemeId>(() => readScheme());
  const [surface, setSurfaceState] = useState<SurfaceId>(() => readSurface());
  const [motion, setMotionState] = useState<MotionId>(() => readMotion());

  useEffect(() => {
    applyAppearanceToDocument(scheme, surface, motion);
  }, [scheme, surface, motion]);

  const setScheme = useCallback((next: SchemeId) => {
    setSchemeState(next);
    try {
      window.localStorage.setItem(SCHEME_STORAGE_KEY, next);
    } catch {
      // Ignore storage access errors.
    }
  }, []);

  const setSurface = useCallback((next: SurfaceId) => {
    setSurfaceState(next);
    try {
      window.localStorage.setItem(SURFACE_STORAGE_KEY, next);
    } catch {
      // Ignore storage access errors.
    }
  }, []);

  const setMotion = useCallback((next: MotionId) => {
    setMotionState(next);
    try {
      window.localStorage.setItem(MOTION_STORAGE_KEY, next);
    } catch {
      // Ignore storage access errors.
    }
  }, []);

  return (
    <AppearanceContext.Provider
      value={{ scheme, surface, motion, setScheme, setSurface, setMotion }}
    >
      {children}
    </AppearanceContext.Provider>
  );
}
