// layers.js: data layers on the main map (the "View data" buttons in the text).
//
//   loadCsv(file)          one csv from data/, fetched once
//   loadLayerRows(def)     loads the layer's data: def.file (csv) into def.rows; a "claims" or "raster" layer
//                          loads its own files (see below) and gets def.rows too, so "loaded" always means def.rows
//   dataUrl(file)          absolute address of a file in data/
//   symbolAttrs(status)    svg attributes of the circle that stands for a status (type "points")
//   bubbleR, bubbleAttrs   radius and svg attributes of a bubble (type "bubbles")
//   tipLines(def, row)     the detail lines of a bubble's tooltip
//   keyHTML(def)           the key under the map: title, symbols, source, "Hide data"
//
// A layer is defined in data/map_layers.json (see there): "points" (one symbol per status),
// "bubbles" (one dot per country, optionally in size steps), "claims" (maritime claims: claimant land,
// EEZ lines and the nine-dash line; def.geo = { countries, eez, nine }, def.rows = the claimant colours) or
// "raster" (a pre-projected PNG, e.g. ship traffic; def.meta = the json next to the PNG, def.rows = [meta]).
// Missing coordinates mean a gap: a row without them is not drawn (never placed at 0,0).

import * as d3 from "https://cdn.jsdelivr.net/npm/d3@7/+esm";
import { theme } from "./theme.js";
import { CONFIG } from "./config.js";
import { esc } from "./content.js";

const cache = new Map();
export const loadCsv = (file) => {
  if (!cache.has(file))
    cache.set(file, d3.csv(`${CONFIG.BASE_URL}/data/${file}`));
  return cache.get(file);
};
export const dataUrl = (file) => `${CONFIG.BASE_URL}/data/${file}`;
const jsonCache = new Map();
const loadJson = (file) => {
  if (!jsonCache.has(file)) jsonCache.set(file, d3.json(dataUrl(file)));
  return jsonCache.get(file);
};
export function loadLayerRows(def) {
  if (def.type === "claims") {
    const f = def.files;
    return Promise.all([
      loadJson(f.countries),
      loadJson(f.eez),
      loadJson(f.nineDash),
      loadCsv(f.colours),
    ]).then(([countries, eez, nine, colours]) => {
      def.geo = { countries, eez, nine };
      return (def.rows = colours); // claimant, colour
    });
  }
  if (def.type === "raster")
    return loadJson(def.file).then((meta) => {
      def.meta = meta;
      return (def.rows = [meta]);
    });
  return loadCsv(def.file).then((rows) => (def.rows = rows));
}

// claims: the colour of a claimant, from the colours csv
export const claimColour = (def, claimant) =>
  def.rows.find((r) => r.claimant === claimant)?.colour ?? theme.neutral;

// status -> look. One cold colour; the status is told apart by fill, tint, outline and dash.
export const colorOf = (tok) =>
  theme.actorColors?.[tok] ?? theme[tok] ?? tok ?? theme.teal2;
const styles = (C) => ({
  Active: { fill: C, stroke: "#fff", sw: 1.5 },
  Completed: { fill: C, fo: 0.5, stroke: C, sw: 1.5 },
  "In progress": { fill: "#fff", stroke: C, sw: 2.25 },
  Cancelled: { fill: "#fff", stroke: C, sw: 2, dash: "2.5 2" },
  Inactive: { fill: theme.border, stroke: C, sw: 1.5 },
  Unclear: { fill: "#fff", stroke: C, sw: 2, dash: "0.1 3.2", cap: "round" },
});

export function symbolAttrs(status, color) {
  const STYLE = styles(colorOf(color));
  const s = STYLE[status] ?? STYLE.Unclear;
  return {
    r: 5.5,
    fill: s.fill,
    "fill-opacity": s.fo ?? 1,
    stroke: s.stroke,
    "stroke-width": s.sw,
    ...(s.dash
      ? { "stroke-dasharray": s.dash, "stroke-linecap": s.cap ?? "butt" }
      : {}),
  };
}

// bubbles: one cold colour, constant radius in px; "size": { col, r: { value: px } } gives size steps
export const bubbleR = (def, row) =>
  (def.size && def.size.r[row[def.size.col]]) || def.r || 4;
export const bubbleAttrs = (def, row) => ({
  r: bubbleR(def, row),
  fill: colorOf(def.color),
  "fill-opacity": 0.85,
  stroke: "#fff",
  "stroke-width": 1,
});
export function tipLines(def, row) {
  const v = def.tip ? String(row[def.tip] ?? "").trim() : "";
  if (!v) return [];
  return (def.tipSplit ? v.split(def.tipSplit) : [v])
    .map((x) => x.trim())
    .filter(Boolean);
}
const dot = (r, C) =>
  `<svg width="${2 * r + 2}" height="${2 * r + 2}" aria-hidden="true"><circle cx="${r + 1}" cy="${r + 1}" r="${r}" fill="${C}" fill-opacity="0.85"/></svg>`;
function bubbleItems(def) {
  const s = def.size;
  const C = colorOf(def.color);
  if (!s)
    return `<span class="db-key-item">${dot(def.r ?? 4, C)}${esc(def.keyLabel ?? def.title)}</span>`;
  const seen = new Set(def.rows.map((r) => r[s.col]));
  return Object.keys(s.r)
    .filter((k) => seen.has(k))
    .sort((a, b) => s.r[a] - s.r[b])
    .map(
      (k) =>
        `<span class="db-key-item">${dot(s.r[k], C)}${esc(s.labels?.[k] ?? k)}</span>`,
    )
    .join("");
}

const attrs = (o) =>
  Object.entries(o)
    .map(([k, v]) => `${k}="${v}"`)
    .join(" ");

// claims: one swatch per claimant (shaded land, outlined in the claimant colour) and the nine-dash line
function claimsItems(def) {
  const sw = (c) =>
    `<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="1.5" width="13" height="13" fill="${c}" fill-opacity="0.35" stroke="${c}" stroke-width="1.5"/></svg>`;
  const pre = def.rows.find((r) => r.claimant === NINE_OWNER)?.colour;
  return (
    def.rows
      .map((r) => `<span class="db-key-item">${sw(r.colour)}${esc(r.claimant)}</span>`)
      .join("") +
    `<span class="db-key-item"><svg width="22" height="16" viewBox="0 0 22 16" aria-hidden="true"><path d="M1 8H21" stroke="${pre}" stroke-width="3"/></svg>${esc(def.nineDashLabel ?? "Nine-dash line")}</span>`
  );
}
export const NINE_OWNER = "China";

// raster: a ramp from low to the cap, in the colours the PNG was drawn with
function rasterItems(def) {
  const m = def.meta;
  const cap = `${d3.format(".1f")(m.cap_value / 1e9)} billion`;
  return `<span class="db-key-item db-key-ramp"><span>Low</span><span class="db-ramp" style="background:linear-gradient(to right,${m.ramp.join(",")})"></span><span>High (${cap} or more)</span></span><span class="db-key-item">${esc(m.unit)}</span>`;
}

export function keyHTML(def) {
  if (def.type === "claims" || def.type === "raster") {
    const items = def.type === "claims" ? claimsItems(def) : rasterItems(def);
    const src = def.source || def.meta?.source;
    return `<div class="db-key-main"><div class="db-key-title">${esc(def.title)}</div><div class="db-key-items">${items}</div>${src ? `<div class="db-key-src">Source: ${esc(src)}</div>` : ""}${def.note ? `<div class="db-key-src">${esc(def.note)}</div>` : ""}</div>
    <button type="button" class="db-keyoff" data-layer-off><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2L10 10M10 2L2 10" stroke="currentColor" stroke-width="2"/></svg>Hide data</button>`;
  }
  const seen = new Set(def.rows.map((r) => r[def.status]));
  const order = [...new Set([...(def.statuses ?? []), ...seen])].filter((s) =>
    seen.has(s),
  );
  const items =
    def.type === "bubbles"
      ? bubbleItems(def)
      : order
          .map(
            (s) =>
              `<span class="db-key-item"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" ${attrs(symbolAttrs(s, def.color))}/></svg>${esc(s)}</span>`,
          )
          .join("");
  return `<div class="db-key-main"><div class="db-key-title">${esc(def.title)}</div><div class="db-key-items">${items}</div>${def.source ? `<div class="db-key-src">Source: ${esc(def.source)}</div>` : ""}${def.note ? `<div class="db-key-src">${esc(def.note)}</div>` : ""}</div>
    <button type="button" class="db-keyoff" data-layer-off><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2L10 10M10 2L2 10" stroke="currentColor" stroke-width="2"/></svg>Hide data</button>`;
}
