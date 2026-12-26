// The shell's line icons: one 24×24 drawing per name, stroked in the colour of the text around it.
// Every control of the shell draws its icon from here; none uses a character or an emoji as its picture.
const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * A 24×24 line icon from path data.
 * @param {string} d
 * @param {string} [cls]
 * @returns {SVGSVGElement}
 */
export const lineIcon = (d, cls = "") => {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "ln-ic " + cls);
  const p = document.createElementNS(SVG_NS, "path");
  p.setAttribute("d", d);
  svg.append(p);
  return svg;
};

export const IC = {
  bell: "M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0",
  memory: "M6 4h12v16l-6-4-6 4z",
  config: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  data: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6",
  keys: "M14.5 4a5.5 5.5 0 1 1-5.2 7.3L4 16.6V20h3.4v-2.4h2.4v-2.4h1.7l1.2-1.2A5.5 5.5 0 0 1 14.5 4zM16.5 8.5h.01",
  close: "M6 6l12 12M18 6L6 18",
  chat: "M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-7l-4.5 3.5V16H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z",
  trash: "M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v5M14 11v5",
  chevron: "M9 6l6 6-6 6",
  back: "M15 6l-6 6 6 6",
  copy: "M8 8h11v11H8zM5 16V5h11",
  redo: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5",
  check: "M5 12l5 5 9-10",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3",
  plus: "M12 5v14M5 12h14",
  keyboard: "M3 7h18v10H3zM7 10.5h.01M10.5 10.5h.01M14 10.5h.01M17.5 10.5h.01M7.5 14h9",
  history: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2",
  incognito: "M2 10h20M5 10l2-5h10l2 5M3 15.5a3 3 0 1 0 6 0 3 3 0 0 0-6 0zM15 15.5a3 3 0 1 0 6 0 3 3 0 0 0-6 0zM9 15.5c1-.8 5-.8 6 0",
  minus: "M5 12h14",
  down: "M12 5v14M6 13l6 6 6-6",
  maximize: "M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5",
  restore: "M8 3v5H3M16 3v5h5M21 16h-5v5M3 16h5v5",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
};

/**
 * The icon that stands where a character used to: it is sized by the font size of its button (`.gl` in
 * base.css), so a skin that sets or collapses that font size still decides how large the icon is.
 * @param {keyof typeof IC} name
 * @returns {SVGSVGElement}
 */
export const glyph = (name) => lineIcon(IC[name], "gl");
