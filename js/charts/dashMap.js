// dashMap.js: world map of chokepoints and shockwaves.
//
//   const map = makeDashMap(el, { rows, geo, spec, on });
//   map.update(state, { animate });
//
// rows: the indexed content (content.js): regions, chokepoints, shockwaves, R/C/S lookups
// geo:  { countries, borders, coast } from "0 d3 world.R"
//       three layers, drawn bottom to top: country fills (no outline), borders (disputed ones dashed), coastline
// spec: { width, static, chapter, alt }
//   width    drawing width in map units (default 1000)
//   static   a fixed frame: no zoom buttons, no layer pills, no drag, no wheel. The camera frames the focus in the
//            frame's real shape and frames it again when the frame is resized. Markers still hover, focus and link.
//   chapter  a chapter page: the region is framed (plus the reach of a selected shockwave), the chapter's own place
//            is outlined, and every other place stays visible at full strength and links to its chapter
//   alt      the map's aria-label
// on:   { select(type, id), toggleLayer(key), hover(id | null) }   what the map reports back
//       (toggleLayer never fires on a static map; hover fires when a mouse enters or leaves a marker)
//
// map.highlight(id | null) lights one place from outside, as if the pointer were on it: its ring and its label.
//       It never calls on.hover, so a list in the text and the map can light each other without a loop.
// map.destroy() removes everything the map put on the page: window listeners, observers, the dodge timer, the markup.
//
// state it reads: { chap, sel: {t, id}, layer, layers: {ch, sh} }
//   chap   "intro" | "concl": every place is shown. A region id: the places of that region are lit (and labelled),
//          the rest sit at the dim opacity; the camera frames the region.
//   sel    one chokepoint or shockwave: the map shows only that place (a shockwave with the places it reaches).
//          With spec.chapter the place is outlined instead and the others stay.
//   layer  id of a data layer (D.layers, data/map_layers.json) with its rows loaded: its points are drawn
//          (types "gas_lng" and "gas_pipes": see gasLayer.js),
//          the chokepoints and shockwaves are hidden and the camera frames the points
// The camera follows the focus (chapter, selection, layer): it moves only when that changes,
// so toggling a pill never throws the reader's own pan and zoom away.
// With nothing in focus it frames all the places on the map; zooming out reaches the whole world.
//
// Same map style as the other EUISS maps: Robinson projection, white land, light-grey outlines,
// no ocean fill. Dimmed items keep their own colour at theme.dim opacity (set in db.css).

import * as d3 from "https://cdn.jsdelivr.net/npm/d3@7/+esm";
import { theme } from "../theme.js";
import { geoRobinson } from "../robinson.js";
import { makeHover } from "./hover.js";
import { esc } from "../content.js";
import {
  symbolAttrs,
  bubbleAttrs,
  bubbleR,
  tipLines,
  claimColour,
  dataUrl,
  NINE_OWNER,
} from "../layers.js";
import { drawGas } from "./gasLayer.js";

const NS = "http://www.w3.org/2000/svg";
const RING = 16; // radius of the dashed ring; the soft wash behind a shockwave is 1.5 x this and breathes out to 2.5 x (CSS)
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
let count = 0;

const make = (name, attrs = {}, parent) => {
  const n = document.createElementNS(NS, name);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(n);
  return n;
};

// The three world layers are the same for every map of one width: build their path strings once per geo object,
// so a page with many chapter maps does the heavy projecting only for the first one.
const baseCache = new WeakMap();
function basePaths(geo, W, path) {
  let byW = baseCache.get(geo);
  if (!byW) baseCache.set(geo, (byW = new Map()));
  let p = byW.get(W);
  if (!p) {
    const fc = (features) => ({ type: "FeatureCollection", features });
    const disputed = (f) => f.properties.pol_stat !== 0;
    p = {
      land: path(geo.countries),
      bord: path(fc(geo.borders.features.filter((f) => !disputed(f)))),
      disp: path(fc(geo.borders.features.filter(disputed))),
    };
    byW.set(W, p);
  }
  return p;
}

export function makeDashMap(el, { rows: D, geo, spec = {}, on = {} }) {
  const STATIC = !!spec.static; // fixed frame: no zoom, no pills, no drag, no wheel
  const CHAPTER = !!spec.chapter; // a chapter page: outline its place, keep the others
  let dead = false; // set by destroy()
  const W = spec.width ?? 1000;
  const M = 4; // margin inside the drawing
  const uid = `dbm${++count}`;

  // ── projection: the whole world from 84°N down to Tierra del Fuego (56°S), fitted to the width ──
  const extent = {
    type: "MultiPoint",
    coordinates: [
      [-180, 0],
      [180, 0],
      [0, 84],
      [0, -56],
    ],
  };
  const projection = geoRobinson().fitWidth(W - 2 * M, extent);
  const [tx, ty] = projection.translate();
  projection.translate([tx + M, ty + M]);
  const path = d3.geoPath(projection);
  const H = Math.ceil(path.bounds(extent)[1][1] + M);
  const V0 = [0, 0, W, H]; // the default view: the whole world
  const proj = (lat, lon) => projection([lon, lat]);

  // positions in map units, by id
  const XY = { c: {}, s: {} };
  D.chokepoints.forEach((c) => (XY.c[c.id] = proj(c.lat, c.lon)));
  D.shockwaves.forEach((s) => (XY.s[s.id] = proj(s.lat, s.lon)));

  // ── markup ──────────────────────────────────────────────────────────────
  el.innerHTML = `
    <svg class="db-svg${STATIC ? " db-svg--static" : ""}" role="group" aria-label="${esc(spec.alt ?? "World map of chokepoints and shockwaves. Every place on it can also be chosen from the chapter tabs and the row under them.")}">
      <defs>
        <radialGradient id="${uid}-wash">
          <stop offset="0" stop-color="${theme.fuchsia2}" stop-opacity=".4"/>
          <stop offset=".55" stop-color="${theme.fuchsia2}" stop-opacity=".2"/>
          <stop offset="1" stop-color="${theme.fuchsia2}" stop-opacity="0"/>
        </radialGradient>
        <radialGradient id="${uid}-wash-hi">
          <stop offset="0" stop-color="${theme.fuchsia2}" stop-opacity=".6"/>
          <stop offset=".55" stop-color="${theme.fuchsia2}" stop-opacity=".3"/>
          <stop offset="1" stop-color="${theme.fuchsia2}" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <g class="db-vp">
        <g class="db-rlayer"></g>
        <path class="db-land"/>
        <g class="db-cfill"></g>
        <path class="db-bord"/>
        <path class="db-bord db-bord--disp"/>
        <path class="db-coast"/>
        <g class="db-clines"></g>
        <g class="db-washes"></g>
        <g class="db-selwave"></g>
      </g>
      <g class="db-data"></g>
      <g class="db-markers"></g>
    </svg>
    ${
      STATIC
        ? ""
        : `<div class="db-ctl db-layers" role="group" aria-label="Map layers">
      <button type="button" class="db-pill" data-layer="ch" aria-pressed="true"><svg class="db-sw" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 2H14L8 7.2Z M2 14H14L8 8.8Z" fill="${theme.neutral}" stroke="#fff" stroke-width="1" stroke-linejoin="round" paint-order="stroke"/></svg>Chokepoints</button>
      <button type="button" class="db-pill" data-layer="sh" aria-pressed="true"><svg class="db-sw" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7.5" fill="${theme.fuchsia2}" fill-opacity=".2"/><circle cx="8" cy="8" r="5.6" fill="none" stroke="${theme.fuchsia2}" stroke-width="1.5" stroke-dasharray="2 2"/></svg>Shockwaves</button>
    </div>
    <div class="db-ctl db-zoom">
      <button type="button" class="db-zb" data-zoom="in" aria-label="Zoom in">+</button>
      <button type="button" class="db-zb" data-zoom="out" aria-label="Zoom out">−</button>
    </div>`
    }
    <div class="db-tooltip" aria-hidden="true"></div>`;

  const svg = el.querySelector(".db-svg");
  const q = (s) => svg.querySelector(s);
  const markers = q(".db-markers");
  const dataLayer = q(".db-data");
  const rLayer = q(".db-rlayer"); // raster layer: under the land, so traffic stops at the coast
  const cFill = q(".db-cfill"); // claims: claimant land
  const cLines = q(".db-clines"); // claims: EEZ lines and the nine-dash line
  const washLayer = q(".db-washes");
  const selWave = q(".db-selwave");
  const tooltip = d3.select(el.querySelector(".db-tooltip"));
  const hover = makeHover(el, tooltip);

  // ── the three world layers ──────────────────────────────────────────────
  const base = basePaths(geo, W, path);
  q(".db-land").setAttribute("d", base.land);
  q(".db-bord:not(.db-bord--disp)").setAttribute("d", base.bord);
  q(".db-bord--disp").setAttribute("d", base.disp);
  // q(".db-coast").setAttribute("d", path(geo.coast));

  // ── camera: a viewBox that follows { cx, cy, k } ────────────────────────
  let cam = { cx: V0[0] + V0[2] / 2, cy: V0[1] + V0[3] / 2, k: 1 };
  let scale = 1;
  const pxItems = []; // { g, x, y }: groups drawn at constant screen size

  const place = (g, xy) => {
    pxItems.push({ g, x: xy[0], y: xy[1] });
    return g;
  };
  function placeAll() {
    const s = Math.max(0.85, Math.min(1, scale / 1.1)) / scale; // never smaller than 85%: labels stay readable
    pxItems.forEach((i) =>
      i.g.setAttribute("transform", `translate(${i.x} ${i.y}) scale(${s})`),
    );
  }
  function applyCam() {
    if (dead) return;
    const w = V0[2] / cam.k;
    const h = V0[3] / cam.k;
    svg.setAttribute(
      "viewBox",
      `${cam.cx - w / 2} ${cam.cy - h / 2} ${w} ${h}`,
    );
    const r = svg.getBoundingClientRect();
    scale = Math.min(r.width / w, r.height / h) || 1;
    svg.classList.toggle("is-showlabels", scale >= 2.4);
    markers.classList.toggle("is-hidelabels", scale < 0.7 && r.width < 520); // the whole world in a phone-width frame: markers only
    placeAll();
    clearTimeout(dodgeTimer);
    dodgeTimer = setTimeout(dodge, 150); // once the camera has settled
  }

  // ── label dodging ───────────────────────────────────────────────────────
  // Dimmed places carry no label (hidden in CSS). The rest are placed in priority order: selected
  // first, then the others. A label that would overlap one already placed, or another place's
  // marker, moves up or down at most two steps, so it stays beside its own marker; with no free spot it stays put.
  let dodgeTimer;
  function dodge() {
    if (!el.offsetParent) return;
    const nodes = [...markers.querySelectorAll(".db-lb, .db-rn text")];
    const mateOf = () => null;
    nodes.forEach((n) => {
      n.removeAttribute("transform");
      mateOf(n)?.removeAttribute("transform");
    });
    const ownerOf = (n) => n.closest(".db-mk");
    const rank = (n) =>
      ownerOf(n)?.classList.contains("is-sel") ||
      ownerOf(n)?.classList.contains("is-hl")
        ? 0
        : 1;
    const marks = [
      ...markers.querySelectorAll(".db-ck .db-hit, .db-sk .db-hit"),
    ]
      .filter((h) => h.getClientRects().length && !h.closest(".is-dim"))
      .map((h) => ({
        owner: h.closest(".db-mk"),
        box: h.getBoundingClientRect(),
      }));
    const items = nodes
      .filter((n) => n.getClientRects().length && !n.closest(".is-dim"))
      .map((n, i) => ({ n, i, r: rank(n) }))
      .sort((a, b) => a.r - b.r || a.i - b.i);
    const placed = [];
    const clash = (a, b) =>
      a.left < b.right + 2 &&
      a.right + 2 > b.left &&
      a.top < b.bottom + 2 &&
      a.bottom + 2 > b.top;
    items.forEach(({ n }) => {
      const b = n.getBoundingClientRect();
      const step = b.height + 2;
      const others = marks
        .filter((k) => k.owner !== ownerOf(n))
        .map((k) => k.box);
      let spot = null;
      for (const s of [0, -1, 1, -2, 2]) {
        const box = {
          left: b.left,
          right: b.right,
          top: b.top + s * step,
          bottom: b.bottom + s * step,
        };
        if (
          !placed.some((p) => clash(box, p)) &&
          !others.some((p) => clash(box, p))
        ) {
          spot = { s, box };
          break;
        }
      }
      if (!spot) spot = { s: 0, box: b };
      if (spot.s) {
        const k = n.getScreenCTM().a || 1; // screen pixels per local unit
        const t = `translate(0 ${(spot.s * step) / k})`;
        n.setAttribute("transform", t);
        mateOf(n)?.setAttribute("transform", t);
      }
      placed.push(spot.box);
    });
  }
  const clamp = (c) => {
    const k = Math.max(1, Math.min(9, c.k));
    const w = V0[2] / k;
    const h = V0[3] / k;
    return {
      k,
      cx: Math.max(
        V0[0] - 60 + w / 2,
        Math.min(V0[0] + V0[2] + 60 - w / 2, c.cx),
      ),
      cy: Math.max(
        V0[1] - 40 + h / 2,
        Math.min(V0[1] + V0[3] + 40 - h / 2, c.cy),
      ),
    };
  };
  // the camera that frames a set of map points, with padding
  function fitTarget(pts, opts = {}) {
    const padFrac = opts.padFrac ?? 0.4;
    const minSpan = opts.minSpan ?? 50;
    const maxK = opts.maxK ?? 9;
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const [x0, x1, y0, y1] = [
      Math.min(...xs),
      Math.max(...xs),
      Math.min(...ys),
      Math.max(...ys),
    ];
    let w = Math.max(x1 - x0, minSpan);
    let h = Math.max(y1 - y0, minSpan);
    w += w * padFrac * 2;
    h += h * padFrac * 2;
    const fr = opts.frame ? frameBox() : null;
    const k = Math.min(maxK, fitK(w, h, fr));
    let cy = (y0 + y1) / 2;
    if (fr) {
      // the layer buttons cover the top of the map: centre the points in the part below them
      const s = Math.min(fr.w / (V0[2] / k), fr.h / (V0[3] / k));
      cy -= fr.inset / (2 * s);
    }
    return clamp({ cx: (x0 + x1) / 2, cy, k });
  }
  // the frame as drawn, and how much of its top the layer buttons cover (px)
  function frameBox() {
    const r = svg.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const lay = el.querySelector(".db-layers");
    const inset = lay
      ? Math.max(0, lay.getBoundingClientRect().bottom - r.top) + 8
      : 0;
    return {
      w: r.width,
      h: r.height,
      inset: r.height - inset > 100 ? inset : 0,
    };
  }
  // the zoom that shows a w x h area. Without a frame: as if the frame had the world's own shape (2:1).
  // With one: its real shape, minus the strip at the top that the buttons cover.
  function fitK(w, h, fr) {
    if (!fr) return Math.min(V0[2] / w, V0[3] / h);
    const full = fr.w / fr.h;
    const eff = fr.w / (fr.h - fr.inset);
    return full <= V0[2] / V0[3]
      ? V0[2] / Math.max(w, h * eff)
      : V0[3] / Math.max((h * fr.h) / (fr.h - fr.inset), w / full);
  }

  function moveCam(target, animate) {
    const sel = d3.select(svg);
    sel.interrupt("cam");
    const dur = animate ? theme.duration : 0;
    if (!dur) {
      cam = target;
      applyCam();
      return;
    }
    const from = { ...cam };
    const lk0 = Math.log(from.k);
    const lk1 = Math.log(target.k);
    sel
      .transition("cam")
      .duration(dur)
      .ease(d3.easeCubicInOut)
      .tween("cam", () => (t) => {
        cam = clamp({
          cx: from.cx + (target.cx - from.cx) * t,
          cy: from.cy + (target.cy - from.cy) * t,
          k: Math.exp(lk0 + (lk1 - lk0) * t),
        });
        applyCam();
      });
  }

  // the map points of a region, and of one chokepoint or shockwave
  const xyOf = (id) => XY.c[id] ?? XY.s[id];
  const pointsForRegion = (g) => D.R[g].items.map(xyOf);
  const selPoint = (s) => (s.t === "choke" ? XY.c[s.id] : XY.s[s.id]);
  const nm = (e) => e.short || e.name; // the short name on the map

  // a shockwave: its epicentre and every place it reaches. A chokepoint: itself.
  const shockPoints = (sw) => [
    XY.s[sw.id],
    ...sw.reach.map((r) => proj(r[0], r[1])),
  ];
  const eventPoints = (s) =>
    s.t === "shock" ? shockPoints(D.S[s.id]) : [XY.c[s.id]];

  // the points of a data layer (or the corners of its own view, if the layer defines one)
  const layerPoints = (def) =>
    def.view
      ? [
          [def.view.lon[0], def.view.lat[0]],
          [def.view.lon[1], def.view.lat[1]],
          [def.view.lon[0], def.view.lat[1]],
          [def.view.lon[1], def.view.lat[0]],
        ].map(([lo, la]) => proj(la, lo))
      : def.rows
          .map((r) => [+r[def.lon], +r[def.lat]])
          .filter(([lo, la]) => Number.isFinite(lo) && Number.isFinite(la))
          .map(([lo, la]) => proj(la, lo));

  function targetFor(st) {
    const ldef = st.layer && D.layers?.[st.layer];
    if (ldef?.rows) {
      const pts = layerPoints(ldef);
      if (pts.length)
        return fitTarget(pts, {
          padFrac: ldef.pad ?? 0.1,
          minSpan: 40,
          maxK: 6,
          frame: true,
        });
    }
    const s = st.sel;
    // a chapter page: frame the whole region (and the reach of a shockwave), whatever place is selected
    if (CHAPTER && D.R[st.chap]) {
      const pts = pointsForRegion(st.chap);
      if (s?.t === "shock") pts.push(...shockPoints(D.S[s.id]));
      return fitTarget(pts, {
        padFrac: 0.4,
        minSpan: 55,
        maxK: 9,
        frame: STATIC,
      });
    }
    if (s)
      return fitTarget(eventPoints(s), {
        padFrac: 0.3,
        minSpan: 40,
        maxK: 6,
        frame: STATIC,
      });
    if (D.R[st.chap])
      return fitTarget(pointsForRegion(st.chap), {
        padFrac: 0.4,
        minSpan: 55,
        maxK: 9,
        frame: STATIC,
      });
    // overview: frame every place on the map (the world beyond them is one zoom-out away)
    const all = [...Object.values(XY.c), ...Object.values(XY.s)];
    return fitTarget(all, {
      padFrac: 0.12,
      minSpan: 60,
      maxK: 2.5,
      frame: STATIC,
    });
  }

  // ── markers ─────────────────────────────────────────────────────────────
  const els = { ck: {}, sk: {} };
  const washes = {};
  let moved = false; // a drag just happened: the click that ends it is not a selection

  // click and keyboard on a marker
  function activate(g, fn) {
    g.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!moved) fn();
    });
    g.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fn();
      }
    });
  }
  // tooltip on hover for a mouse; a touch screen goes straight to selecting
  function bindTip(g, hit, name, sub, key) {
    g.addEventListener("pointerenter", (e) => {
      if (e.pointerType !== "mouse" || drag) return;
      tooltip
        .html(`<strong>${esc(name)}</strong><br>${esc(sub)}`)
        .style("opacity", 1);
      hover.enter(e, { mark: hit });
      on.hover?.(key);
    });
    g.addEventListener("pointerleave", () => {
      hover.leave();
      on.hover?.(null);
    });
  }

  // impact washes: a soft fuchsia glow behind each shockwave. The outer group keeps a constant
  // screen size like the markers; the circle inside breathes (CSS).
  D.shockwaves.forEach((s) => {
    const g = make("g", {}, washLayer);
    washes[s.id] = make(
      "circle",
      {
        cx: 0,
        cy: 0,
        r: RING * 1.5,
        fill: `url(#${uid}-wash)`,
        class: "db-wash",
      },
      g,
    );
    place(g, XY.s[s.id]);
  });

  // shockwave epicentres
  D.shockwaves.forEach((s) => {
    const g = make(
      "g",
      {
        class: "db-mk db-sk",
        "data-key": s.id,
        tabindex: 0,
        role: "button",
        "aria-label": `${s.name} (shockwave)`,
      },
      markers,
    );
    const hit = make(
      "circle",
      { class: `db-hit${s.coincident ? " db-hit--ring" : ""}`, r: 16 },
      g,
    );
    make("circle", { class: "db-r2", r: 16 }, g);
    const lb = make(
      "text",
      {
        class: "db-lb",
        x: 0,
        y: 28,
        "text-anchor": "middle",
      },
      g,
    );
    lb.textContent = nm(s);
    activate(g, () => on.select("shock", s.id));
    bindTip(g, hit, nm(s), `Shockwave · ${s.status}`, s.id);
    els.sk[s.id] = place(g, XY.s[s.id]);
  });

  // chokepoints: a gate that pinches the shipping lane
  D.chokepoints.forEach((c) => {
    const g = make(
      "g",
      {
        class: "db-mk db-ck",
        "data-key": c.id,
        tabindex: 0,
        role: "button",
        "aria-label": `${c.name} (chokepoint)`,
      },
      markers,
    );
    const hit = make("circle", { class: "db-hit", r: 11 }, g);
    const rot = make("g", { transform: `rotate(${c.angle}) scale(1.2)` }, g);
    make(
      "path",
      {
        class: "db-wedge db-wedge--a",
        d: "M-6.2-10H6.2Q8-10 6.85-8.61L1.15-1.73Q0-0.34-1.15-1.73L-6.85-8.61Q-8-10-6.2-10Z",
      },
      rot,
    );
    make(
      "path",
      {
        class: "db-wedge db-wedge--b",
        d: "M-6.2 10H6.2Q8 10 6.85 8.61L1.15 1.73Q0 0.34-1.15 1.73L-6.85 8.61Q-8 10-6.2 10Z",
      },
      rot,
    );
    [0, 0.8, 1.6].forEach((delay) => {
      const ship = make(
        "circle",
        {
          class: "db-ship",
          cy: 0,
          r: 2.2,
          cx: REDUCED ? delay * 15 - 12 : -26,
        },
        rot,
      );
      if (!REDUCED) {
        make(
          "animate",
          {
            attributeName: "cx",
            from: -26,
            to: 26,
            dur: "2.4s",
            begin: `${delay}s`,
            repeatCount: "indefinite",
          },
          ship,
        );
      }
    });
    const lb = make(
      "text",
      { class: "db-lb", x: 0, y: -20, "text-anchor": "middle" },
      g,
    );
    lb.textContent = nm(c);
    activate(g, () => on.select("choke", c.id));
    bindTip(g, hit, nm(c), `Chokepoint · ${c.kind}`, c.id);
    els.ck[c.id] = place(g, XY.c[c.id]);
  });

  const reachLayer = make("g", {}, markers);

  // ── selection: rings around the epicentre and the places it reaches ──────
  function drawSelection(st) {
    selWave.replaceChildren();
    reachLayer.replaceChildren();
    for (let i = pxItems.length - 1; i >= 0; i--)
      if (pxItems[i].reach) pxItems.splice(i, 1);
    const sel = st.sel;
    if (st.layer || !sel || sel.t !== "shock") return;
    const s = D.S[sel.id];
    const [x, y] = XY.s[s.id];
    let R = 0;
    s.reach.forEach((r) => {
      const [rx, ry] = proj(r[0], r[1]);
      R = Math.max(R, Math.hypot(rx - x, ry - y));
    });
    R = Math.min(Math.max(R * 1.05, 60), 340);
    [1 / 3, 2 / 3, 1].forEach((f, i) =>
      make(
        "circle",
        { cx: x, cy: y, r: R * f, class: `db-sw-ring db-sw-ring--${i + 1}` },
        selWave,
      ),
    );
    s.reach.forEach((r, i) => {
      const outer = make("g", {}, reachLayer);
      const g = make(
        "g",
        { class: "db-rn", style: `animation-delay:${0.25 + i * 0.18}s` },
        outer,
      );
      make("circle", { class: "db-rn-halo", r: 9 }, g);
      make("circle", { class: "db-rn-dot", r: 4.5 }, g);
      const late = r[1] > 110; // labels near the right edge read leftwards
      const t = make(
        "text",
        {
          x: late ? -13 : 13,
          y: r[3] ?? 4,
          "text-anchor": late ? "end" : "start",
        },
        g,
      );
      t.textContent = r[2];
      place(outer, proj(r[0], r[1]));
      pxItems[pxItems.length - 1].reach = true;
    });
    placeAll();
  }

  // ── what is lit, dimmed, shown or selected ──────────────────────────────
  function refresh(st) {
    const rg = D.R[st.chap] ? st.chap : null; // a region overview or one of its sub-chapters
    const sel = st.sel;
    const L = st.layers ?? { ch: true, sh: true };
    const isSel = (t, id) => !!sel && sel.t === t && sel.id === id;
    // a sub-chapter is open: the map shows that place only (a chapter page keeps the others). Otherwise the pills decide.
    const shown = (t, e, pill) =>
      !st.layer && (sel && !CHAPTER ? isSel(t, e.id) : pill);
    // a region overview: its places are lit and labelled, the others are dimmed.
    // A chapter page: the region's places stay lit and labelled, nothing is dimmed.
    const lit = (e) => (CHAPTER || !sel) && !!rg && e.region === rg;
    const dim = (e) => !CHAPTER && !sel && !!rg && e.region !== rg;

    D.chokepoints.forEach((c) => {
      const g = els.ck[c.id];
      g.style.display = shown("choke", c, L.ch) ? "" : "none";
      g.classList.toggle("is-sel", isSel("choke", c.id));
      g.classList.toggle("is-lit", lit(c));
      g.classList.toggle("is-dim", dim(c));
    });
    D.shockwaves.forEach((s) => {
      const g = els.sk[s.id];
      const on = shown("shock", s, L.sh);
      g.style.display = on ? "" : "none";
      g.classList.toggle("is-sel", isSel("shock", s.id));
      g.classList.toggle("is-lit", lit(s));
      g.classList.toggle("is-dim", dim(s));
      washes[s.id].style.display = on ? "" : "none";
      washes[s.id].classList.toggle("is-dim", dim(s));
      const pulse = isSel("shock", s.id); // the wash breathes for the selected shockwave
      washes[s.id].classList.toggle("is-pulse", pulse);
      washes[s.id].setAttribute(
        "fill",
        `url(#${uid}-wash${pulse ? "-hi" : ""})`,
      );
    });
    // one place on the map: the pills have nothing to filter (they return while a data layer is shown)
    el.classList.toggle("is-single", !!sel && !st.layer && !CHAPTER);
    el.querySelectorAll("[data-layer]").forEach((b) =>
      b.setAttribute("aria-pressed", L[b.dataset.layer] && !st.layer),
    );
    drawSelection(st);
    drawData(st);
  }

  // ── a data layer: one symbol per row, at constant screen size like the markers ──
  function bindPoint(g, mark, name, sub) {
    const show = (e) => {
      const lines = (Array.isArray(sub) ? sub : [sub]).map(esc).join("<br>");
      tooltip
        .html(`<strong>${esc(name)}</strong>${lines ? `<br>${lines}` : ""}`)
        .style("opacity", 1);
      hover.enter(e, { mark });
    };
    g.addEventListener("pointerenter", (e) => {
      if (e.pointerType === "mouse" && !drag) show(e);
    });
    g.addEventListener("pointerleave", hover.leave);
    g.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!moved && e.pointerType !== "mouse") show(e); // a touch screen has no hover: a tap shows the tooltip
    });
    g.addEventListener("focus", show);
    g.addEventListener("blur", hover.leave);
  }
  let drawnLayer = null;
  function drawData(st) {
    const def = st.layer && D.layers?.[st.layer];
    const key = def?.rows ? st.layer : null;
    if (key === drawnLayer) return;
    drawnLayer = key;
    svg.classList.toggle("is-raster", def?.type === "raster" && !!key); // white land for raster
    dataLayer.replaceChildren();
    [rLayer, cFill, cLines].forEach((g) => g.replaceChildren());
    for (let i = pxItems.length - 1; i >= 0; i--)
      if (pxItems[i].data) pxItems.splice(i, 1);
    if (!key) return;
    if (def.type === "claims") return drawClaims(def);
    if (def.type === "raster") return drawRaster(def);
    if (def.type?.startsWith("gas_")) {
      drawGas(def, {
        make,
        layer: dataLayer,
        projection,
        bindPoint,
        place: (g, xy) => {
          place(g, xy);
          pxItems[pxItems.length - 1].data = true;
        },
      });
      return placeAll();
    }
    const bub = def.type === "bubbles";
    const rows = bub
      ? [...def.rows].sort((a, b) => bubbleR(def, b) - bubbleR(def, a))
      : def.rows; // small bubbles on top
    rows.forEach((r) => {
      const lon = r[def.lon] === "" ? NaN : +r[def.lon];
      const lat = r[def.lat] === "" ? NaN : +r[def.lat];
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) return; // no coordinates: a gap, not 0,0
      const status = r[def.status];
      const lines = bub ? tipLines(def, r) : [];
      const g = make(
        "g",
        {
          class: "db-pt",
          tabindex: 0,
          role: "img",
          "aria-label": bub
            ? [r[def.label], ...lines].join(", ")
            : `${r[def.label]}, ${r[def.country] ? `${r[def.country]}, ` : ""}${status}`,
        },
        dataLayer,
      );
      make(
        "circle",
        { class: "db-hit", r: bub ? Math.max(7, bubbleR(def, r) + 3) : 11 },
        g,
      );
      const sym = make(
        "circle",
        {
          ...(bub ? bubbleAttrs(def, r) : symbolAttrs(status, def.color)),
          cx: 0,
          cy: 0,
        },
        g,
      );
      bindPoint(
        g,
        sym,
        r[def.label],
        bub ? lines : [r[def.country], status].filter(Boolean).join(" · "),
      );
      place(g, proj(lat, lon));
      pxItems[pxItems.length - 1].data = true;
    });
    placeAll();
  }

  // ── claims: claimant land, EEZ lines in the claimant colour, the nine-dash line ──
  // Drawn in the viewport group, so they scale with the map (strokes stay constant, see db.css).
  function bindShape(hit, mark, name, sub) {
    hit.addEventListener("pointerenter", (e) => {
      if (e.pointerType !== "mouse" || drag) return;
      tooltip
        .html(`<strong>${esc(name)}</strong><br>${esc(sub)}`)
        .style("opacity", 1);
      hover.enter(e, { mark, follow: true });
    });
    hit.addEventListener("pointerleave", hover.leave);
  }
  function drawClaims(def) {
    const { countries, eez, nine } = def.geo;
    countries.features.forEach((f) => {
      const c = claimColour(def, f.properties.claimant);
      const p = make(
        "path",
        { class: "db-cland", d: path(f), fill: c, stroke: c },
        cFill,
      );
      bindShape(p, p, f.properties.claimant, "Claimant");
    });
    eez.features.forEach((f) => {
      const c = claimColour(def, f.properties.claimant);
      const d = path(f);
      const p = make("path", { class: "db-ceez", d, stroke: c }, cLines);
      const hit = make("path", { class: "db-chit", d }, cLines);
      bindShape(hit, p, f.properties.name, f.properties.claimant);
    });
    // the nine strokes, one per feature: solid, so the nine stay nine
    const pc = claimColour(def, NINE_OWNER);
    nine.features.forEach((f) => {
      const d = path(f);
      const p = make("path", { class: "db-cnine", d, stroke: pc }, cLines);
      const hit = make("path", { class: "db-chit", d }, cLines);
      bindShape(hit, p, def.nineDashLabel ?? "Nine-dash line", NINE_OWNER);
    });
  }

  // ── raster: a PNG that R already drew in this map's own Robinson units (y up) ──
  // screen x = scale * rawX + tx, screen y = ty - scale * rawY
  function drawRaster(def) {
    const { file, extent: e } = def.meta;
    const s = projection.scale();
    const [x0, y0] = projection.translate();
    make(
      "image",
      {
        class: "db-raster",
        href: dataUrl(file),
        x: s * e.xmin + x0,
        y: y0 - s * e.ymax,
        width: s * (e.xmax - e.xmin),
        height: s * (e.ymax - e.ymin),
        preserveAspectRatio: "none",
        "aria-hidden": "true",
      },
      rLayer,
    );
  }

  // ── pan and zoom ────────────────────────────────────────────────────────
  function zoomAt(f, sx, sy) {
    const r = svg.getBoundingClientRect();
    const w = V0[2] / cam.k;
    const h = V0[3] / cam.k;
    const s = Math.min(r.width / w, r.height / h);
    const mx = cam.cx + (sx - (r.left + r.width / 2)) / s;
    const my = cam.cy + (sy - (r.top + r.height / 2)) / s;
    const nk = Math.max(1, Math.min(9, cam.k * f));
    const ratio = cam.k / nk;
    cam = clamp({
      k: nk,
      cx: mx + (cam.cx - mx) * ratio,
      cy: my + (cam.cy - my) * ratio,
    });
    applyCam();
  }
  // the page keeps its scrolling: the wheel only zooms with Ctrl (or Cmd) held
  if (!STATIC)
    svg.addEventListener(
      "wheel",
      (e) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        d3.select(svg).interrupt("cam");
        zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX, e.clientY);
      },
      { passive: false },
    );
  let drag = null;
  if (!STATIC)
    svg.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      d3.select(svg).interrupt("cam");
      hover.leave();
      drag = { x: e.clientX, y: e.clientY, cx: cam.cx, cy: cam.cy };
      moved = false;
    });
  const onMove = (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) {
      moved = true;
      svg.classList.add("is-drag");
    }
    if (moved) {
      cam = clamp({
        k: cam.k,
        cx: drag.cx - dx / scale,
        cy: drag.cy - dy / scale,
      });
      applyCam();
    }
  };
  const endDrag = () => {
    drag = null;
    svg.classList.remove("is-drag");
    setTimeout(() => (moved = false)); // after the click that ends a drag
  };
  if (!STATIC) {
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag); // a vertical swipe on a phone scrolls the page instead
  }

  // the + and - buttons zoom around the selection, if there is one
  let state = null;
  function zoomBtn(f) {
    const r = svg.getBoundingClientRect();
    let x = r.left + r.width / 2;
    let y = r.top + r.height / 2;
    if (state?.sel) {
      const p = selPoint(state.sel);
      const w = V0[2] / cam.k;
      const h = V0[3] / cam.k;
      const s = Math.min(r.width / w, r.height / h);
      x = r.left + r.width / 2 + (p[0] - cam.cx) * s;
      y = r.top + r.height / 2 + (p[1] - cam.cy) * s;
    }
    d3.select(svg).interrupt("cam");
    zoomAt(f, x, y);
  }
  if (!STATIC) {
    el.querySelector('[data-zoom="in"]').onclick = () => zoomBtn(1.5);
    el.querySelector('[data-zoom="out"]').onclick = () => zoomBtn(1 / 1.5);
  }
  el.querySelectorAll("[data-layer]").forEach(
    (b) => (b.onclick = () => on.toggleLayer(b.dataset.layer)),
  );
  const resizeObs = new ResizeObserver(() => {
    if (dead) return;
    if (STATIC && state) cam = targetFor(state); // a fixed frame: frame the focus again in the new shape
    applyCam();
  });
  resizeObs.observe(el);

  // ── update: the chart contract ──────────────────────────────────────────
  let lastKey = null;
  function update(st, { animate = true } = {}) {
    if (dead) return;
    state = st;
    refresh(st);
    applyCam();
    const key = [
      st.chap,
      st.sel?.t,
      st.sel?.id,
      st.layer && (D.layers?.[st.layer]?.rows ? st.layer : `${st.layer}…`),
    ].join("|");
    if (key !== lastKey) {
      const first = lastKey === null;
      lastKey = key;
      moveCam(targetFor(st), animate && !first);
    }
  }

  // the breathing pauses while the map is off screen
  const viewObs = new IntersectionObserver(([e]) =>
    svg.classList.toggle("is-offscreen", !e.isIntersecting),
  );
  viewObs.observe(svg);

  // ── highlight: light one place from outside (a row in the text) ──
  let hl = null;
  function highlight(key) {
    if (dead || key === hl) return;
    if (hl) {
      (els.ck[hl] ?? els.sk[hl])?.classList.remove("is-hl");
      hover.leave();
      hl = null;
    }
    const g = key && (els.ck[key] ?? els.sk[key]);
    if (g && g.style.display !== "none") {
      hl = key;
      g.classList.add("is-hl");
      hover.enter(
        { clientX: 0, clientY: 0 },
        { mark: g.querySelector(".db-hit") },
      );
    }
    clearTimeout(dodgeTimer);
    dodgeTimer = setTimeout(dodge, 0); // the label is new: place it
  }

  // ── destroy: undo everything this map attached outside its own element ──
  function destroy() {
    if (dead) return;
    dead = true;
    clearTimeout(dodgeTimer);
    d3.select(svg).interrupt("cam");
    hover.leave();
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", endDrag);
    window.removeEventListener("pointercancel", endDrag);
    resizeObs.disconnect();
    viewObs.disconnect();
    drag = null;
    el.replaceChildren();
  }

  return { el, update, destroy, highlight };
}
