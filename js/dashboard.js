// dashboard.js: one dashboard inside one .db-root element.
//
//   makeDashboard(root, { content, geo, useHash });
//
// State lives here; the tabs, the strip and the text drive it:
//   chap  "intro" | a region id | "concl"       the chapter whose tab is lit
//   sel   { t: "choke" | "shock", id } | null   a sub-chapter of the open region
//   gq    guiding questions on or off (always on: no button for now)
//
// There is no shared map. Every chapter page carries its own:
//   - the head map (.db-map--head): a static frame, built after the panel's html is set. A region overview frames
//     its places; a chapter frames its region and outlines its own place; the introduction shows every place.
//     Markers link to their chapters.
//   - one inline map per {{map:id}} (or {{data:id|...}}) token in the text: a data layer, mounted when it comes near
//     the screen.
// All of them are destroyed before the panel is rewritten.
//
// Optional attribute on .db-root:
//   data-hash="off"   no link state in the page address (the first dashboard on a page has it by default)

import { makeDashMap } from "./charts/dashMap.js";
import { panelHTML, notesHTML, tabsHTML, stripHTML } from "./panel.js";
import { readRoute, routeOf, writeRoute } from "./hash.js";
import { loadLayerRows, keyHTML } from "./layers.js";
import { loadGasRows, gasKeyHTML } from "./charts/gasLayer.js";
import { mountCharts } from "./charts.js";

const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
let instances = 0;

export function makeDashboard(root, { content: D, geo, useHash = true }) {
  const uid = `db${++instances}`;
  const state = {
    chap: "intro",
    sel: null,
    gq: true,
  };

  // ── markup ──────────────────────────────────────────────────────────────
  root.innerHTML = `
    <div class="db-bar"><div class="db-tabs" role="tablist" aria-label="Chapters">${tabsHTML(D)}</div></div>
    <div class="db-strip" role="group" aria-label="Chapters in this region" hidden></div>
    <div class="db-view" id="${uid}-view">
      <div class="db-panel" aria-live="polite"></div>
      <div class="db-notes" hidden></div>
    </div>`;

  const q = (s) => root.querySelector(s);
  const panel = q(".db-panel");
  const notes = q(".db-notes");
  const strip = q(".db-strip");
  let charts = null; // the inline charts of the open chapter
  let maps = []; // the maps of the open chapter
  let headMap = null; // the head map, for the hover link with a region's chapter list
  let lazy = null; // mounts the inline maps as they near the screen
  let gen = 0; // bumped whenever the chapter's maps are torn down, so late loads know they are stale
  let panelKey = null; // what the panel shows; it is rewritten only when that changes

  // ── state changes (what a click means) ──────────────────────────────────
  // go("intro" | "concl" | "region" | "choke" | "shock", id)
  function go(kind, id, { user = true } = {}) {
    state.sel = null;
    if (kind === "choke" || kind === "shock") {
      state.sel = { t: kind, id };
      state.chap = (kind === "choke" ? D.C[id] : D.S[id]).region;
    } else {
      state.chap = kind === "region" ? id : kind;
    }
    render({ user });
  }

  // a region's chapter list and the markers on its map light each other (hover and keyboard focus)
  function lightRow(key) {
    panel
      .querySelectorAll(".db-chrow")
      .forEach((r) => r.classList.toggle("is-hl", r.dataset.key === key));
  }
  function rowLight(e, on) {
    const r = e.target.closest?.(".db-chrow");
    if (!r || !root.contains(r)) return;
    if (!on && r.contains(e.relatedTarget)) return; // still inside the same row
    headMap?.highlight(on ? r.dataset.key : null);
  }
  root.addEventListener("pointerover", (e) => e.pointerType === "mouse" && rowLight(e, true));
  root.addEventListener("pointerout", (e) => e.pointerType === "mouse" && rowLight(e, false));
  root.addEventListener("focusin", (e) => rowLight(e, true));
  root.addEventListener("focusout", (e) => rowLight(e, false));

  // ── the maps of a chapter ───────────────────────────────────────────────
  function unmount() {
    gen++;
    lazy?.disconnect();
    lazy = null;
    maps.forEach((m) => m.destroy());
    maps = [];
    headMap = null;
    charts?.destroy();
    charts = null;
  }

  // a data layer: its rows load once, then the map and its key are drawn into the figure
  function mountInline(fig, mine) {
    const id = fig.dataset.map;
    const def = D.layers?.[id];
    const el = fig.querySelector(".db-map");
    const key = fig.querySelector(".db-datakey");
    if (!def || !el) return fig.remove();
    const gas = def.type?.startsWith("gas_"); // the two gas maps: their own loader and key
    (def.rows
      ? Promise.resolve()
      : gas
        ? loadGasRows(def)
        : loadLayerRows(def)
    )
      .then(() => {
        if (mine !== gen) return;
        const m = makeDashMap(el, {
          rows: D,
          geo,
          spec: { static: true, alt: `Map: ${def.title}` },
        });
        m.update({ chap: state.chap, sel: null, layer: id }, { animate: false });
        maps.push(m);
        key.innerHTML = gas ? gasKeyHTML(def) : keyHTML(def);
        key.hidden = false;
      })
      .catch((err) => {
        console.error(err);
        fig.remove();
      });
  }

  function mountMaps() {
    const head = panel.querySelector(".db-map--head");
    if (head) {
      const sel = state.sel;
      const what = sel && (sel.t === "choke" ? D.C[sel.id] : D.S[sel.id]);
      const m = makeDashMap(head, {
        rows: D,
        geo,
        spec: {
          static: true,
          chapter: !!sel,
          alt: what
            ? `Map of the region with ${what.name} outlined. Every place on it is also a chapter, reachable from the tabs and the row under them.`
            : undefined,
        },
        on: { select: (t, id) => go(t, id), hover: lightRow },
      });
      m.update({ chap: state.chap, sel }, { animate: false });
      maps.push(m);
      headMap = m;
    }
    const figs = panel.querySelectorAll("figure[data-map]");
    if (!figs.length) return;
    const mine = gen;
    lazy = new IntersectionObserver(
      (entries) =>
        entries.forEach((e) => {
          if (!e.isIntersecting) return;
          lazy.unobserve(e.target);
          mountInline(e.target, mine);
        }),
      { rootMargin: "400px 0px" },
    );
    figs.forEach((f) => lazy.observe(f));
  }

  // ── drawing ─────────────────────────────────────────────────────────────
  const tabId = () =>
    state.chap === "intro"
      ? "intro:intro"
      : state.chap === "concl"
        ? "concl:concl"
        : `region:${state.chap}`;
  function syncTabs() {
    const on = tabId();
    root
      .querySelectorAll(".db-tab")
      .forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === on));
  }
  // render({ user }): user = true when a person asked for it (writes the address, scrolls to the top of the embed)
  function render({ user = false, scroll = user } = {}) {
    // the panel, its maps and its charts are rebuilt only when the chapter changes
    const pk = [routeOf(state), state.gq].join("|");
    if (pk !== panelKey) {
      const html = panelHTML(state, D); // built first: if it fails, the next click tries again
      panelKey = pk;
      unmount();
      panel.innerHTML = html;
      charts = mountCharts(panel, D);
      mountMaps();
      notes.innerHTML = notesHTML(state, D);
      notes.hidden = !notes.innerHTML;
      strip.innerHTML = stripHTML(state, D);
      strip.hidden = !strip.innerHTML;
    }
    syncTabs();
    if (user && useHash) writeRoute(routeOf(state));
    if (scroll) showText();
  }

  // after a choice, bring the top of the embed (tabs and chapter) into view if it has scrolled off
  function showText() {
    const r = root.getBoundingClientRect();
    if (r.top < 0)
      scrollTo({
        top: scrollY + r.top - 8,
        behavior: REDUCED ? "auto" : "smooth",
      });
  }

  // ── events ──────────────────────────────────────────────────────────────
  // one listener for the tabs, the strip, the arrows, the chapter lists and the text
  root.addEventListener("click", (e) => {
    const b = e.target.closest("[data-go]");
    if (!b || !root.contains(b)) return;
    const [kind, id] = b.dataset.go.split(":");
    go(kind, id);
  });
  root.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (state.sel) go("region", state.chap); // back to the region overview
  });

  // ── the address ─────────────────────────────────────────────────────────
  function applyRoute(r) {
    state.sel = null;
    if (r.type === "intro" || r.type === "concl") state.chap = r.type;
    else if (r.type === "region") state.chap = r.id;
    else {
      state.sel = { t: r.type, id: r.id };
      state.chap = (r.type === "choke" ? D.C[r.id] : D.S[r.id]).region;
    }
  }
  const route = useHash ? readRoute(D) : null;
  if (route) applyRoute(route);
  render();
  if (route)
    setTimeout(
      () => root.scrollIntoView({ block: "start", behavior: "auto" }),
      250,
    ); // a shared link lands on the dashboard
  if (useHash) {
    addEventListener("hashchange", () => {
      const r = readRoute(D); // null for any hash that is not ours (endnotes, other anchors)
      if (!r) return;
      applyRoute(r);
      render({ scroll: true });
    });
  }
}
