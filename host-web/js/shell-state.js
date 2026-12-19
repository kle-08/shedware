// The shell's own settings entity (theme, dock, language, background): reading it, committing a change, and handing the theme to running apps.
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { t } from "./i18n.js";
import { OS } from "./kernel.js";
import { motionChoice } from "./motion.js";
import { widgetApps } from "./widgets.js";
import { appWins } from "./windows.js";

export const getShellState = OS.getShellState;

export const shellQuery = OS.shellQuery;

export const shellCommit = OS.shellCommit;

// The effective OS palette, handed to apps/widgets so their view can match the theme.
export const themeVars = () => {
  const cs = getComputedStyle(document.documentElement);
  const g = (n) => cs.getPropertyValue(n).trim();
  // …and the owner's choice about movement (motion.js), which an app follows as it follows the colours.
  return {
    bg: g("--bg"),
    surface: g("--surface"),
    fg: g("--fg"),
    accent: g("--accent"),
    line: g("--line"),
    muted: g("--muted"),
    motion: motionChoice(),
  };
};

// Push the current palette to every live app/widget so a theme change recolors them live.
export const pushThemeToApps = () => {
  const t = themeVars();
  for (const h of widgetApps.values()) {
    try {
      h.setTheme(t);
    } catch {
      /* best effort: a failure here must not stop what follows */
    }
  }
  for (const w of appWins.values()) {
    try {
      w.handle?.setTheme(t);
    } catch {
      /* best effort: a failure here must not stop what follows */
    }
  }
};
