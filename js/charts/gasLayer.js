// gasLayer.js: the two gas map layers (types "gas_lng" and "gas_pipes" in data/map_layers.json).
//
//   gas_lng    US LNG imports: one bubble per EU member state, area = bcm.
//   gas_pipes  Pipelines and throughput: simple lines for the pipelines, one bubble centred on each pipeline's
//              flow section, area = bcm, teal = inflow to the EU, fuchsia = outflow from it. The share of the
//              member state's national gas imports is written under the bubble. The part of a pipeline's route
//              that carries no flow in the data is a thin dashed line.
//
//   loadGasRows(def)       loads def.file (csv, one row per bubble) and, for gas_pipes, def.lines (geojson);
//                          sets def.rows, def.lines and def.maxB
//   drawGas(def, ctx)      draws the layer into ctx.layer (called by dashMap.js)
//   gasKeyHTML(def)        the key under the map
//
// Data (written by the R scripts "ch_02_us_lng.R" and "ch_03_pipelines_map.R"):
//   gas_lng    ch_02_us_lng.csv:  country, us_lng_bcm, share_of_imports_pct, total_imports_bcm, lon, lat
//   gas_pipes  ch_03_pipelines_bubbles.csv: pipeline, eu_member_state, direction ("in" | "out"), bcm,
//              national_import_share_pct, lon, lat
//              ch_03_pipelines_map.geojson: LineStrings; part "flow" = the section that carries the gas,
//              part "route" = the rest of the pipeline's route
//
// Bubbles keep a constant screen size like the other data layers (placed with ctx.place); lines use
// non-scaling strokes (db.css). One size scale per map. A missing value is a gap (nothing drawn), never 0.

import * as d3 from "https://cdn.jsdelivr.net/npm/d3@7/+esm";
import { theme } from "../theme.js";
import { esc } from "../content.js";
import { dataUrl } from "../layers.js";

const R_MAX = 22; // radius of the biggest bubble, px
const LNG = theme.actorColors.USA; // navy: the USA, as everywhere
const IN = theme.teal; // inflow to the EU
const OUT = theme.fuchsia2; // outflow from the EU
const PIPE = theme.grey;
const fmt = d3.format(".3~r");
const num = (v) => (v === "" || v == null ? NaN : +v);

// ── data ──────────────────────────────────────────────────────────────────
export async function loadGasRows(def) {
  const pipes = def.type === "gas_pipes";
  const [rows, geo] = await Promise.all([
    d3.csv(dataUrl(def.file)),
    pipes ? d3.json(dataUrl(def.lines)) : null,
  ]);
  def.lon = "lon";
  def.lat = "lat";
  def.label = pipes ? "pipeline" : "country";
  def.rows = rows.map((r) => ({
    ...r,
    bcm: num(pipes ? r.bcm : r.us_lng_bcm),
    share: num(pipes ? r.national_import_share_pct : r.share_of_imports_pct),
    lon: num(r.lon),
    lat: num(r.lat),
  }));
  if (pipes) def.lines = geo.features.filter((f) => f.geometry?.type === "LineString");
  def.maxB = d3.max(def.rows, (r) => r.bcm);
  return def;
}

// one size scale per map: bubble area is proportional to bcm
const radius = (def) => d3.scaleSqrt([0, def.maxB], [0, R_MAX]);

// ── drawing ───────────────────────────────────────────────────────────────
// ctx: { make, layer, projection, place, bindPoint }
export function drawGas(def, { make, layer, projection, place, bindPoint }) {
  const pipes = def.type === "gas_pipes";
  const r = radius(def);

  // 1. the pipelines (under the bubbles): the rest of each route thin and dashed, the flow section solid
  if (pipes) {
    const d = (f) =>
      `M${f.geometry.coordinates
        .map((c) => projection(c))
        .map((q) => `${q[0].toFixed(2)},${q[1].toFixed(2)}`)
        .join("L")}`;
    def.lines
      .filter((f) => f.properties.part === "route")
      .forEach((f) => make("path", { class: "db-gr", d: d(f) }, layer));
    def.lines
      .filter((f) => f.properties.part === "flow")
      .forEach((f) => make("path", { class: "db-gl", d: d(f), stroke: PIPE }, layer));
  }

  // 2. the bubbles, biggest first so the small ones stay on top
  def.rows
    .filter((d) => [d.bcm, d.lon, d.lat].every(Number.isFinite))
    .sort((a, b) => b.bcm - a.bcm)
    .forEach((d) => {
      const rr = r(d.bcm);
      const colour = pipes ? (d.direction === "out" ? OUT : IN) : LNG;
      const name = pipes ? d.pipeline : d.country;
      const tip = pipes
        ? [`${d.eu_member_state}: ${d.direction === "out" ? "exports" : "imports"} ${fmt(d.bcm)} bcm`]
        : [
            `US LNG imports: ${fmt(d.bcm)} bcm`,
            Number.isFinite(d.share) ? `${fmt(d.share)}% of its gas imports (by value)` : null,
          ].filter(Boolean);
      const g = make(
        "g",
        {
          class: "db-pt",
          tabindex: 0,
          role: "img",
          "aria-label": [name, ...tip, pipes && d.direction !== "out" && Number.isFinite(d.share) ? `${fmt(d.share)}% of national gas imports` : null]
            .filter(Boolean)
            .join(", "),
        },
        layer,
      );
      make("circle", { class: "db-hit", r: Math.max(7, rr + 3) }, g);
      const sym = make("circle", { class: "db-gb", cx: 0, cy: 0, r: rr, fill: colour, stroke: colour }, g);
      if (pipes && d.direction !== "out" && Number.isFinite(d.share)) {
        make("text", { class: "db-gt", y: rr + 14, "text-anchor": "middle" }, g).textContent = `${fmt(d.share)}%`;
      }
      bindPoint(g, sym, name, tip);
      place(g, projection([d.lon, d.lat]));
    });
}

// ── key ───────────────────────────────────────────────────────────────────
export function gasKeyHTML(def) {
  const pipes = def.type === "gas_pipes";
  const r = radius(def);
  const R = R_MAX + 1;
  const ticks = (pipes ? [1, 5, 10, 20] : [2, 5, 10, 15]).filter((v) => v <= def.maxB * 1.01);
  const sizes = `<svg width="${2 * R + 34}" height="${2 * R + 2}" viewBox="0 0 ${2 * R + 34} ${2 * R + 2}" aria-hidden="true">${ticks
    .map((v) => {
      const cy = 2 * R + 1 - r(v);
      const top = cy - r(v);
      return `<circle cx="${R}" cy="${cy}" r="${r(v)}" fill="none" stroke="${theme.muted}" stroke-width="1"/>
        <line class="db-key-lead" x1="${R}" y1="${top}" x2="${2 * R + 6}" y2="${top}"/>
        <text class="db-key-t" x="${2 * R + 9}" y="${top + 4}">${v}</text>`;
    })
    .join("")}</svg>`;
  const dot = (c) =>
    `<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle class="db-gb" cx="8" cy="8" r="7" fill="${c}" stroke="${c}"/></svg>`;

  const items = pipes
    ? `<span class="db-key-item">${sizes}Throughput, bcm (bubble area)</span>
       <span class="db-key-item">${dot(IN)}Inflow to the EU</span>
       <span class="db-key-item">${dot(OUT)}Outflow from the EU</span>
       <span class="db-key-item"><svg width="30" height="8" viewBox="0 0 30 8" aria-hidden="true"><line class="db-gl" x1="0" y1="4" x2="30" y2="4" stroke="${PIPE}"/></svg>Pipeline</span>
       <span class="db-key-item"><svg width="30" height="8" viewBox="0 0 30 8" aria-hidden="true"><line class="db-gr" x1="0" y1="4" x2="30" y2="4"/></svg>Rest of the route</span>`
    : `<span class="db-key-item">${sizes}US LNG imports, bcm (bubble area)</span>`;
  const note = pipes
    ? `<div class="db-key-src">Figure under a bubble: share of the member state's national gas imports</div>`
    : "";
  return `<div class="db-key-main"><div class="db-key-title">${esc(def.title)}</div>
    <div class="db-key-items">${items}</div>${note}
    ${def.source ? `<div class="db-key-src">${esc(def.source)}</div>` : ""}</div>`;
}
