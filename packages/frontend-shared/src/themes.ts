export const COLOR_THEMES = [
  "monokai", "github", "anthropic", "tokyo", "classic", "solarized",
  "ocean", "forest", "catppuccin", "rose-pine", "lavender", "peach",
  "sandstone", "nord", "dracula", "gruvbox", "one", "midnight", "dawn",
] as const;
export type ColorTheme = typeof COLOR_THEMES[number];
export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const THEME_NAMES: Record<ColorTheme, string> = {
  monokai: "Monokai",
  github: "GitHub",
  anthropic: "Anthropic",
  tokyo: "Tokyo",
  classic: "Classic",
  solarized: "Solarized",
  ocean: "Ocean",
  forest: "Forest",
  catppuccin: "Catppuccin",
  "rose-pine": "Rosé Pine",
  lavender: "Lavender",
  peach: "Peach",
  sandstone: "Sandstone",
  nord: "Nord",
  dracula: "Dracula",
  gruvbox: "Gruvbox",
  one: "One",
  midnight: "Midnight",
  dawn: "Dawn",
};

export function getThemeName(theme: ColorTheme, mode: ResolvedTheme): string {
  if (theme === "catppuccin") return mode === "light" ? "Catppuccin Latte" : "Catppuccin Mocha";
  if (theme === "rose-pine" && mode === "light") return "Rosé Pine Dawn";
  if (theme === "tokyo") return mode === "light" ? "Tokyo Day" : "Tokyo Night";
  if (theme === "one") return mode === "light" ? "One Light" : "One Dark";
  return THEME_NAMES[theme];
}

type Palette = {
  background: string;
  foreground: string;
  surface: string;
  sidebar: string;
  muted: string;
  border: string;
  primary: string;
  primaryForeground: string;
  accent: string;
  charts: readonly [string, string, string, string, string];
};

const palettes: Record<ColorTheme, Record<ResolvedTheme, Palette>> = {
  monokai: {
    light: {
      background: "#fafaf5", foreground: "#272822", surface: "#f0f1e8",
      sidebar: "#eeefe4", muted: "#636653", border: "#d3d6c4",
      primary: "#50740b", primaryForeground: "#ffffff", accent: "#e3edca",
      charts: ["#50740b", "#b81d60", "#216d82", "#7250a8", "#946000"],
    },
    dark: {
      background: "#272822", foreground: "#f8f8f2", surface: "#30312a",
      sidebar: "#20211c", muted: "#b8b6a5", border: "#44463b",
      primary: "#a6e22e", primaryForeground: "#20211c", accent: "#384526",
      charts: ["#a6e22e", "#f92672", "#66d9ef", "#ae81ff", "#e6db74"],
    },
  },
  github: {
    light: {
      background: "#ffffff", foreground: "#1f2328", surface: "#f0f3f6",
      sidebar: "#f6f8fa", muted: "#59636e", border: "#d1d9e0",
      primary: "#0969da", primaryForeground: "#ffffff", accent: "#dcecff",
      charts: ["#0969da", "#1a7f37", "#8250df", "#bf3989", "#9a6700"],
    },
    dark: {
      background: "#0d1117", foreground: "#e6edf3", surface: "#161b22",
      sidebar: "#010409", muted: "#9198a1", border: "#3d444d",
      primary: "#79c0ff", primaryForeground: "#0d1117", accent: "#1c3049",
      charts: ["#79c0ff", "#7ee787", "#d2a8ff", "#ff7b72", "#e3b341"],
    },
  },
  anthropic: {
    light: {
      background: "#faf9f5", foreground: "#34332f", surface: "#f0eee6",
      sidebar: "#f5f4ed", muted: "#68665e", border: "#e0ddd2",
      primary: "#ad4e32", primaryForeground: "#ffffff", accent: "#f3e1d7",
      charts: ["#ad4e32", "#8062ba", "#557c52", "#a56181", "#916d24"],
    },
    dark: {
      background: "#262624", foreground: "#e0ded6", surface: "#30302e",
      sidebar: "#21211f", muted: "#b9b7ad", border: "#45453e",
      primary: "#e19b82", primaryForeground: "#262624", accent: "#4c352d",
      charts: ["#e19b82", "#b69cdb", "#a4bd94", "#d4a0b8", "#d6bf85"],
    },
  },
  tokyo: {
    light: {
      background: "#e1e2e7", foreground: "#343b58", surface: "#dbdce2",
      sidebar: "#d5d6db", muted: "#50556d", border: "#bfc3d0",
      primary: "#34548a", primaryForeground: "#ffffff", accent: "#c5d2e8",
      charts: ["#34548a", "#5a4a78", "#33635c", "#8c4351", "#795b20"],
    },
    dark: {
      background: "#1a1b26", foreground: "#c0caf5", surface: "#24283b",
      sidebar: "#16161e", muted: "#a0abd0", border: "#343b58",
      primary: "#7aa2f7", primaryForeground: "#16161e", accent: "#283457",
      charts: ["#7aa2f7", "#bb9af7", "#9ece6a", "#f7768e", "#e0af68"],
    },
  },
  classic: {
    light: {
      background: "#ffffff", foreground: "#292622", surface: "#f7f6f4",
      sidebar: "#fcfaf8", muted: "#716b65", border: "#dedbd6",
      primary: "#bd3c30", primaryForeground: "#ffffff", accent: "#fff0e6",
      charts: ["#bd3c30", "#446e91", "#4d7540", "#83519c", "#926319"],
    },
    dark: {
      background: "#202020", foreground: "#eeeae5", surface: "#2c2a28",
      sidebar: "#252322", muted: "#b2aaa2", border: "#3a3632",
      primary: "#f09a88", primaryForeground: "#29201e", accent: "#4c2f26",
      charts: ["#f09a88", "#8cb8df", "#a0c58c", "#c5a3e0", "#dfbd7e"],
    },
  },
  solarized: {
    light: {
      background: "#fdf6e3", foreground: "#073642", surface: "#f5efdc",
      sidebar: "#eee8d5", muted: "#52676b", border: "#d8d0bb",
      primary: "#087773", primaryForeground: "#ffffff", accent: "#d5e4d5",
      charts: ["#087773", "#a3422f", "#6c539b", "#27699d", "#856300"],
    },
    dark: {
      background: "#002b36", foreground: "#eee8d5", surface: "#073642",
      sidebar: "#00232c", muted: "#93a7a8", border: "#24505a",
      primary: "#5cc0bb", primaryForeground: "#002b36", accent: "#144e55",
      charts: ["#5cc0bb", "#f08a6c", "#b39ddb", "#72b7df", "#d8bb62"],
    },
  },
  ocean: {
    light: {
      background: "#f7fbff", foreground: "#16324a", surface: "#eef5fc",
      sidebar: "#eaf2fa", muted: "#50677d", border: "#d3e1ee",
      primary: "#1b61a8", primaryForeground: "#ffffff", accent: "#d8e9fa",
      charts: ["#1b61a8", "#087b7c", "#6c55a3", "#a34c72", "#93641f"],
    },
    dark: {
      background: "#0d2233", foreground: "#dfedf8", surface: "#173347",
      sidebar: "#091b29", muted: "#a2bccc", border: "#30546b",
      primary: "#71b9ed", primaryForeground: "#091b29", accent: "#20465f",
      charts: ["#71b9ed", "#70d3c6", "#bba4ed", "#ec9dbc", "#e8c17f"],
    },
  },
  forest: {
    light: {
      background: "#f8faf5", foreground: "#263b2b", surface: "#f1f5eb",
      sidebar: "#edf2e7", muted: "#5b6c58", border: "#d8e2d1",
      primary: "#356b43", primaryForeground: "#ffffff", accent: "#dcebd7",
      charts: ["#356b43", "#8e632d", "#376c84", "#8e4e6e", "#6a579b"],
    },
    dark: {
      background: "#19251c", foreground: "#e3edde", surface: "#27372a",
      sidebar: "#142017", muted: "#acbea5", border: "#405642",
      primary: "#a2ce8c", primaryForeground: "#142017", accent: "#344b30",
      charts: ["#a2ce8c", "#dfbc7f", "#8abfd4", "#d5a0bc", "#b9a6de"],
    },
  },
  catppuccin: {
    light: {
      background: "#eff1f5", foreground: "#4c4f69", surface: "#e9ecf2",
      sidebar: "#e6e9ef", muted: "#5c5f77", border: "#ccd0da",
      primary: "#8839ef", primaryForeground: "#ffffff", accent: "#e5d8f7",
      charts: ["#8839ef", "#1e66f5", "#28783d", "#d20f39", "#976400"],
    },
    dark: {
      background: "#1e1e2e", foreground: "#cdd6f4", surface: "#313244",
      sidebar: "#181825", muted: "#bac2de", border: "#45475a",
      primary: "#cba6f7", primaryForeground: "#181825", accent: "#483b5d",
      charts: ["#cba6f7", "#89b4fa", "#a6e3a1", "#f38ba8", "#f9e2af"],
    },
  },
  "rose-pine": {
    light: {
      background: "#faf4ed", foreground: "#413e53", surface: "#f6eee6",
      sidebar: "#f2e9e1", muted: "#625e78", border: "#dfd5d3",
      primary: "#94607a", primaryForeground: "#ffffff", accent: "#eadbe4",
      charts: ["#94607a", "#286983", "#797593", "#b1455c", "#916426"],
    },
    dark: {
      background: "#191724", foreground: "#e0def4", surface: "#26233a",
      sidebar: "#1f1d2e", muted: "#aaa5c5", border: "#40394f",
      primary: "#ebbcba", primaryForeground: "#191724", accent: "#483240",
      charts: ["#ebbcba", "#9ccfd8", "#c4a7e7", "#eb6f92", "#f6c177"],
    },
  },
  lavender: {
    light: {
      background: "#faf8ff", foreground: "#352b4a", surface: "#f5f0fc",
      sidebar: "#f0eafa", muted: "#6b5b7d", border: "#dfd3ee",
      primary: "#7244ab", primaryForeground: "#ffffff", accent: "#e7d8f5",
      charts: ["#7244ab", "#3c68a2", "#467356", "#a34c75", "#946828"],
    },
    dark: {
      background: "#211b2e", foreground: "#ede5fa", surface: "#30273f",
      sidebar: "#1b1626", muted: "#beafcf", border: "#4e3e63",
      primary: "#c5a0ee", primaryForeground: "#1b1626", accent: "#463157",
      charts: ["#c5a0ee", "#98b7ed", "#a0cba9", "#e2a0be", "#dfc187"],
    },
  },
  peach: {
    light: {
      background: "#fff8f3", foreground: "#4a3027", surface: "#fdf1e9",
      sidebar: "#faeee5", muted: "#7d6155", border: "#ecd7c9",
      primary: "#b24a2c", primaryForeground: "#ffffff", accent: "#f6dccb",
      charts: ["#b24a2c", "#a3456e", "#486b93", "#4e7548", "#8d6524"],
    },
    dark: {
      background: "#2b201c", foreground: "#f5e6dc", surface: "#3c2d26",
      sidebar: "#241a17", muted: "#cbb1a0", border: "#5b4235",
      primary: "#f2b494", primaryForeground: "#241a17", accent: "#57382a",
      charts: ["#f2b494", "#e4a0bd", "#9cbde4", "#accb9a", "#e2c37c"],
    },
  },
  sandstone: {
    light: {
      background: "#faf7ef", foreground: "#403b30", surface: "#f3eee4",
      sidebar: "#eee9dd", muted: "#6d6656", border: "#ddd4c2",
      primary: "#856019", primaryForeground: "#ffffff", accent: "#eadfbc",
      charts: ["#856019", "#9c4e40", "#447481", "#6b5597", "#487345"],
    },
    dark: {
      background: "#29261f", foreground: "#eee8da", surface: "#383328",
      sidebar: "#221f19", muted: "#c0b49c", border: "#534b3a",
      primary: "#d7b86e", primaryForeground: "#221f19", accent: "#4c4027",
      charts: ["#d7b86e", "#df9e88", "#8dbfc6", "#bba4dc", "#a5c295"],
    },
  },
  nord: {
    light: {
      background: "#eceff4", foreground: "#2e3440", surface: "#e5e9f0",
      sidebar: "#dfe5ed", muted: "#4c566a", border: "#bdc7d6",
      primary: "#38647c", primaryForeground: "#ffffff", accent: "#d0e4ea",
      charts: ["#38647c", "#536b9b", "#995563", "#775c8c", "#557548"],
    },
    dark: {
      background: "#2e3440", foreground: "#eceff4", surface: "#3b4252",
      sidebar: "#272d38", muted: "#bec8d8", border: "#4c566a",
      primary: "#88c0d0", primaryForeground: "#242a35", accent: "#3d5264",
      charts: ["#88c0d0", "#81a1c1", "#d08770", "#b48ead", "#a3be8c"],
    },
  },
  dracula: {
    light: {
      background: "#faf7ff", foreground: "#302c40", surface: "#efe9f7",
      sidebar: "#e9e3f1", muted: "#665a7a", border: "#d7cbe6",
      primary: "#7541b0", primaryForeground: "#ffffff", accent: "#e6d6f7",
      charts: ["#7541b0", "#b33675", "#356b8b", "#39774d", "#8e641a"],
    },
    dark: {
      background: "#282a36", foreground: "#f8f8f2", surface: "#343746",
      sidebar: "#21222c", muted: "#bab5d4", border: "#49465d",
      primary: "#bd93f9", primaryForeground: "#21222c", accent: "#483857",
      charts: ["#bd93f9", "#ff79c6", "#8be9fd", "#50fa7b", "#f1fa8c"],
    },
  },
  gruvbox: {
    light: {
      background: "#fbf1c7", foreground: "#3c3836", surface: "#f2e5bc",
      sidebar: "#ebdbb2", muted: "#665c54", border: "#d5c4a1",
      primary: "#885b0b", primaryForeground: "#ffffff", accent: "#eddaa2",
      charts: ["#885b0b", "#9d3028", "#427b58", "#8f3f71", "#076678"],
    },
    dark: {
      background: "#282828", foreground: "#ebdbb2", surface: "#32302f",
      sidebar: "#1d2021", muted: "#bdae93", border: "#504945",
      primary: "#fabd2f", primaryForeground: "#1d2021", accent: "#504020",
      charts: ["#fabd2f", "#fb4934", "#b8bb26", "#d3869b", "#83a598"],
    },
  },
  one: {
    light: {
      background: "#fafafa", foreground: "#383a42", surface: "#f0f0f1",
      sidebar: "#eaeaeb", muted: "#626773", border: "#d0d2d8",
      primary: "#236da2", primaryForeground: "#ffffff", accent: "#dce9f6",
      charts: ["#236da2", "#a626a4", "#407343", "#c13240", "#8a6315"],
    },
    dark: {
      background: "#282c34", foreground: "#e1e5ed", surface: "#333842",
      sidebar: "#21252b", muted: "#b0b8c6", border: "#4b5263",
      primary: "#61afef", primaryForeground: "#21252b", accent: "#2d4560",
      charts: ["#61afef", "#c678dd", "#98c379", "#e06c75", "#e5c07b"],
    },
  },
  midnight: {
    light: {
      background: "#f4fbff", foreground: "#142d42", surface: "#eaf4fa",
      sidebar: "#e1eff7", muted: "#4c687b", border: "#c3dbe8",
      primary: "#08758b", primaryForeground: "#ffffff", accent: "#d0ebf4",
      charts: ["#08758b", "#385fa5", "#7754a1", "#a14767", "#44734e"],
    },
    dark: {
      background: "#0b1220", foreground: "#dce8fa", surface: "#152033",
      sidebar: "#080f1b", muted: "#9cacc5", border: "#2b3d56",
      primary: "#63d9ed", primaryForeground: "#080f1b", accent: "#153b4e",
      charts: ["#63d9ed", "#82aaff", "#c3a0ee", "#f29db7", "#a0d6a5"],
    },
  },
  dawn: {
    light: {
      background: "#fffaf6", foreground: "#241611", surface: "#f8efe8",
      sidebar: "#f3e7dc", muted: "#6b5444", border: "#e6d3c3",
      primary: "#b5510a", primaryForeground: "#ffffff", accent: "#fbe3cf",
      charts: ["#b5510a", "#d9822b", "#7a3a12", "#2e8a52", "#c2453a"],
    },
    dark: {
      background: "#0b0b0c", foreground: "#f5f5f5", surface: "#202022",
      sidebar: "#101012", muted: "#a7a7ac", border: "#2b2b2e",
      primary: "#ff7918", primaryForeground: "#1a1008", accent: "#382216",
      charts: ["#ff7918", "#ffad52", "#b85924", "#55c87a", "#ef6255"],
    },
  },
};

export function isColorTheme(value: unknown): value is ColorTheme {
  return COLOR_THEMES.some((theme) => theme === value);
}

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "light" || value === "dark" || value === "system";
}

export function getThemeVariables(theme: ColorTheme, mode: ResolvedTheme): Record<`--${string}`, string> {
  const palette = palettes[theme][mode];
  return {
    "--background": palette.background,
    "--foreground": palette.foreground,
    "--card": palette.background,
    "--card-foreground": palette.foreground,
    "--popover": palette.background,
    "--popover-foreground": palette.foreground,
    "--primary": palette.primary,
    "--primary-foreground": palette.primaryForeground,
    "--secondary": palette.surface,
    "--secondary-foreground": palette.foreground,
    "--muted": palette.surface,
    "--muted-foreground": palette.muted,
    "--accent": palette.accent,
    "--accent-foreground": palette.foreground,
    "--destructive": mode === "dark" ? "#c93636" : "#b42318",
    "--destructive-foreground": "#ffffff",
    "--border": palette.border,
    "--input": palette.border,
    "--ring": palette.primary,
    "--sidebar": palette.sidebar,
    "--sidebar-foreground": palette.foreground,
    "--sidebar-primary": palette.primary,
    "--sidebar-primary-foreground": palette.primaryForeground,
    "--sidebar-accent": palette.accent,
    "--sidebar-accent-foreground": palette.foreground,
    "--sidebar-border": palette.border,
    "--sidebar-ring": palette.primary,
    "--chart-1": palette.charts[0],
    "--chart-2": palette.charts[1],
    "--chart-3": palette.charts[2],
    "--chart-4": palette.charts[3],
    "--chart-5": palette.charts[4],
  };
}
