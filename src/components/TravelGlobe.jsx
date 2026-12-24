"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { geoCentroid, geoContains, geoDistance, geoGraticule10, geoInterpolate, geoOrthographic, geoPath } from "d3-geo";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { feature, mesh } from "topojson-client";
import { Minus, Pause, Play, Plus, RotateCcw } from "lucide-react";
import Flag from "react-flagkit";
import { nameToCodeMap, idToCodeMap } from "@/lib/countryData";
import { cityCoords } from "@/lib/cityCoords";
import { currentCity, travelData, getTripCount, getTotalContinents } from "@/lib/travelData";

const GEO_URL = "https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json";
const HOME = { lon: -55, lat: 28, zoom: 1 };
const MIN_ZOOM = 0.9;
const MAX_ZOOM = 9;
const PLAY_STEP_MS = 1700;

const cities = Object.entries(travelData).flatMap(([code, country]) =>
  Object.entries(country.cities).map(([name, visits]) => ({
    code,
    name,
    coords: cityCoords[name],
    years: visits.map((v) => Number(v.year)).sort((a, b) => a - b),
  }))
);
const pins = cities.filter((c) => c.coords);
const here = pins.find((p) => p.name === currentCity);
const HERE_GREEN = "#22c55e";
const allYears = cities.flatMap((c) => c.years);
const FIRST_YEAR = Math.min(...allYears);
const LAST_YEAR = Math.max(...allYears);
const tripsByYear = Array.from({ length: LAST_YEAR - FIRST_YEAR + 1 }, (_, i) => {
  const year = FIRST_YEAR + i;
  return { year, trips: allYears.filter((y) => y === year).length };
});
const activeYears = tripsByYear.filter((y) => y.trips > 0).map((y) => y.year);
const maxTripsInYear = Math.max(...tripsByYear.map((y) => y.trips));
const countries = Object.entries(travelData)
  .map(([code, c]) => ({
    code,
    ...c,
    trips: getTripCount(code),
    firstYear: Math.min(...cities.filter((x) => x.code === code).flatMap((x) => x.years)),
  }))
  .sort((a, b) => b.trips - a.trips || a.name.localeCompare(b.name));

// The map data folds overseas regions into the parent country, so visiting Paris
// would also light up French Guiana. Keep only the land near this point.
const MAINLAND_ONLY = { FRA: { center: [2.5, 46.5], maxDegrees: 15 } };

function withoutOverseas(f, code) {
  const rule = MAINLAND_ONLY[code];
  if (!rule || f.geometry.type !== "MultiPolygon") return f;
  const coordinates = f.geometry.coordinates.filter(
    (polygon) =>
      geoDistance(geoCentroid({ type: "Polygon", coordinates: polygon }), rule.center) * DEG < rule.maxDegrees
  );
  return { ...f, geometry: { ...f.geometry, coordinates } };
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const DEG = 180 / Math.PI;

// Centre and zoom that comfortably frame a set of pins.
function frame(points) {
  if (!points.length) return HOME;
  const [lon, lat] = geoCentroid({ type: "MultiPoint", coordinates: points });
  const spread = Math.max(...points.map((p) => geoDistance([lon, lat], p))) * DEG;
  return { lon, lat, zoom: clamp(42 / (spread + 9), 1, 4.5) };
}

function RoundButton({ label, onClick, children, className = "" }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={`flex h-9 w-9 flex-shrink-0 cursor-pointer items-center justify-center rounded-full border border-border bg-card/80 text-muted-foreground backdrop-blur-sm transition-colors hover:border-primary/40 hover:text-foreground ${className}`}
    >
      {children}
    </button>
  );
}

export default function TravelGlobe() {
  const [world, setWorld] = useState(null);
  const [selected, setSelected] = useState(null); // country code
  const [year, setYear] = useState(null); // null = all time
  const [playing, setPlaying] = useState(false);

  const canvasRef = useRef(null);
  const listRef = useRef(null);
  const view = useRef({ ...HOME });
  const flight = useRef(null);
  const velocity = useRef({ lon: 0, lat: 0 });
  const idle = useRef(true); // slow spin until the visitor takes over
  const hover = useRef(null);
  const pointers = useRef(new Map());
  // Eased 0..1 values per country/pin, so highlights fade rather than snap
  const eased = useRef(new Map());
  const reducedMotion = useReducedMotion();
  const live = useRef({});
  live.current = { world, selected, year };

  useEffect(() => {
    let cancelled = false;
    fetch(GEO_URL)
      .then((r) => r.json())
      .then((topo) => {
        if (cancelled) return;
        const all = feature(topo, topo.objects.countries).features;
        setWorld({
          land: feature(topo, topo.objects.land),
          borders: mesh(topo, topo.objects.countries, (a, b) => a !== b),
          visited: all
            .map((f) => ({ f, code: nameToCodeMap[f.properties.name] || idToCodeMap[f.id] }))
            .filter(({ code }) => travelData[code])
            .map(({ f, code }) => ({ f: withoutOverseas(f, code), code })),
        });
      })
      .catch(() => {}); // pins and list still work without the coastlines
    return () => {
      cancelled = true;
    };
  }, []);

  const flyTo = useCallback((target) => {
    idle.current = false;
    hover.current = null;
    velocity.current = { lon: 0, lat: 0 };
    const from = { ...view.current };
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    flight.current = {
      from,
      to: target,
      path: geoInterpolate([from.lon, from.lat], [target.lon, target.lat]),
      start: performance.now(),
      duration: reduced ? 1 : 1100,
    };
  }, []);

  const selectCountry = useCallback(
    (code) => {
      const closing = !code && live.current.selected;
      setPlaying(false);
      setSelected(code);
      if (closing) flyTo({ ...view.current, zoom: Math.min(view.current.zoom, 1) });
      if (!code) return;
      setYear(null);
      flyTo(frame(pins.filter((p) => p.code === code).map((p) => p.coords)));
    },
    [flyTo]
  );

  const showYear = useCallback(
    (next) => {
      setSelected(null);
      setYear(next);
      const points = pins.filter((p) => p.years.includes(next)).map((p) => p.coords);
      if (points.length) {
        const target = frame(points);
        flyTo({ ...target, zoom: Math.min(target.zoom, 2.2) });
      }
    },
    [flyTo]
  );

  const reset = useCallback(() => {
    setPlaying(false);
    setSelected(null);
    setYear(null);
    flyTo(HOME);
  }, [flyTo]);

  const togglePlay = () => {
    if (playing) return setPlaying(false);
    if (year === null || year >= LAST_YEAR) showYear(FIRST_YEAR);
    setPlaying(true);
  };

  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => {
      const next = activeYears.find((y) => y > year);
      if (next) showYear(next);
      else reset();
    }, PLAY_STEP_MS);
    return () => clearTimeout(timer);
  }, [playing, year, showYear, reset]);

  // Keep the open country in view when it was picked on the globe. Scrolls only
  // the list, never the page behind the popup.
  useEffect(() => {
    const list = listRef.current;
    const row = selected && list?.querySelector(`[data-code="${selected}"]`);
    if (!row) return;
    // A panel above that is still folding shut is about to give its height back.
    const folding = [...list.querySelectorAll("[data-panel]")]
      .filter((panel) => !row.contains(panel) && panel.offsetTop < row.offsetTop)
      .reduce((sum, panel) => sum + panel.offsetHeight, 0);
    list.scrollTo({ top: row.offsetTop - folding - 4, behavior: reducedMotion ? "auto" : "smooth" });
  }, [selected, reducedMotion]);

  // Drawing and gestures live outside React state so spinning stays smooth.
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    const projection = geoOrthographic().clipAngle(90).precision(0.4);
    const path = geoPath(projection, ctx);
    const graticule = geoGraticule10();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let width = 0;
    let height = 0;
    let raf;
    let last = performance.now();

    const radius = () => (Math.min(width, height) / 2) * 0.9 * view.current.zoom;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    const pinAt = (x, y, reach) => {
      const { year: y0 } = live.current;
      const center = [view.current.lon, view.current.lat];
      let best = null;
      let bestDistance = reach;
      for (const pin of pins) {
        if (y0 !== null && pin.years[0] > y0) continue;
        if (geoDistance(center, pin.coords) > 1.5) continue;
        const [px, py] = projection(pin.coords);
        const d = Math.hypot(px - x, py - y);
        if (d < bestDistance) {
          best = pin;
          bestDistance = d;
        }
      }
      return best;
    };

    const draw = (now) => {
      const dt = Math.min(now - last, 50);
      last = now;
      const v = view.current;

      if (flight.current) {
        const { from, to, path: route, start, duration } = flight.current;
        const t = clamp((now - start) / duration, 0, 1);
        const e = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
        [v.lon, v.lat] = route(e);
        v.zoom = from.zoom + (to.zoom - from.zoom) * e;
        if (t === 1) flight.current = null;
      } else if (!pointers.current.size) {
        if (idle.current && !reduced) v.lon += dt * 0.004;
        v.lon += velocity.current.lon * dt;
        v.lat = clamp(v.lat + velocity.current.lat * dt, -80, 80);
        const friction = Math.exp(-dt / 280);
        velocity.current.lon *= friction;
        velocity.current.lat *= friction;
      }

      const r = radius();
      const cx = width / 2;
      const cy = height / 2;
      projection.translate([cx, cy]).scale(r).rotate([-v.lon, -v.lat]);

      const css = getComputedStyle(canvas);
      const color = (name) => css.getPropertyValue(name).trim();
      const primary = color("--primary");
      const hot = color("--destructive");
      const foreground = color("--foreground");
      const { world: w, selected: sel, year: y0 } = live.current;
      const ease = (key, target) => {
        const current = eased.current.get(key) ?? target;
        const next = reduced ? target : current + (target - current) * (1 - Math.exp(-dt / 140));
        eased.current.set(key, next);
        return next;
      };

      ctx.clearRect(0, 0, width, height);

      // Ocean, lit from the top left like the page background
      const ocean = ctx.createRadialGradient(cx - r * 0.45, cy - r * 0.5, r * 0.1, cx, cy, r);
      ocean.addColorStop(0, color("--accent"));
      ocean.addColorStop(1, color("--secondary"));
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, 2 * Math.PI);
      ctx.fillStyle = ocean;
      ctx.fill();

      const stroke = (shape, style, alpha, lineWidth) => {
        ctx.beginPath();
        path(shape);
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = style;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
        ctx.globalAlpha = 1;
      };
      const fill = (shape, style, alpha) => {
        ctx.beginPath();
        path(shape);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = style;
        ctx.fill();
        ctx.globalAlpha = 1;
      };

      stroke(graticule, foreground, 0.05, 0.6);
      if (w) {
        fill(w.land, foreground, 0.13);
        for (const { f, code } of w.visited) {
          const country = countries.find((c) => c.code === code);
          const shown = ease(`shown-${code}`, y0 === null || country.firstYear <= y0 ? 1 : 0);
          const lit = ease(`lit-${code}`, code === sel ? 1 : 0);
          const others = ease("others", sel ? 1 : 0);
          if (shown < 0.01) continue;
          fill(f, primary, shown * (0.42 + 0.36 * lit - 0.12 * others * (1 - lit)));
        }
        stroke(w.borders, color("--background"), 0.55, 0.6);
      }

      // Rim light: brand blue into red
      const rim = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
      rim.addColorStop(0, "#009ada");
      rim.addColorStop(0.55, "rgba(0, 154, 218, 0.08)");
      rim.addColorStop(1, "#ea0029");
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, 2 * Math.PI);
      ctx.strokeStyle = rim;
      ctx.lineWidth = 1.25;
      ctx.stroke();

      // Pins
      const center = [v.lon, v.lat];
      const labels = [];
      for (const pin of pins) {
        const highlighted = pin.code === sel || (y0 !== null && pin.years.includes(y0));
        const key = `${pin.code}-${pin.name}`;
        const shown = ease(`shown-${key}`, y0 === null || pin.years[0] <= y0 ? 1 : 0);
        const lit = ease(`lit-${key}`, highlighted ? 1 : 0);
        const dim = ease(`dim-${key}`, sel && !highlighted ? 1 : 0);
        if (shown < 0.01) continue;
        const angle = geoDistance(center, pin.coords);
        if (angle > 1.54) continue;
        const [x, y] = projection(pin.coords);
        if (x < -20 || y < -20 || x > width + 20 || y > height + 20) continue;
        const hovered = hover.current === pin;
        const size = (2.4 + Math.sqrt(pin.years.length) * 0.9 + (hovered ? 1.2 : 0) + lit * 0.8) * shown;
        const fade = clamp((1.54 - angle) * 6, 0, 1) * (1 - 0.6 * dim) * shown;
        const dot = (style, alpha, radiusPx) => {
          ctx.globalAlpha = alpha;
          ctx.fillStyle = style;
          ctx.beginPath();
          ctx.arc(x, y, radiusPx, 0, 2 * Math.PI);
          ctx.fill();
        };

        if (pin !== here && (lit > 0.02 || hovered)) {
          const pulse = reduced ? 0.4 : (now / 1600) % 1;
          dot(lit > 0.02 ? hot : primary, fade * 0.45 * (1 - pulse) * (hovered ? 1 : lit), size + pulse * 13);
        }
        dot(primary, fade * 0.25 * (1 - lit), size * 2.1);
        dot(hot, fade * 0.25 * lit, size * 2.1);
        dot(primary, fade, size);
        dot(hot, fade * lit, size);
        ctx.globalAlpha = fade;
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = color("--card");
        ctx.stroke();
        ctx.globalAlpha = 1;
        if (hovered || lit > 0.05) labels.push({ pin, x, y, size, hovered, alpha: hovered ? 1 : lit * fade });
      }

      // "I'm here now" beacon: on top of everything, whatever year or place is shown
      const hereAngle = here ? geoDistance(center, here.coords) : Infinity;
      if (hereAngle < 1.54) {
        const [x, y] = projection(here.coords);
        const fade = clamp((1.54 - hereAngle) * 6, 0, 1);
        const disc = (alpha, radiusPx) => {
          ctx.globalAlpha = fade * alpha;
          ctx.beginPath();
          ctx.arc(x, y, radiusPx, 0, 2 * Math.PI);
          ctx.fill();
        };
        ctx.fillStyle = HERE_GREEN;
        for (const offset of reduced ? [0.4] : [0, 0.5]) {
          const beam = reduced ? offset : (now / 2200 + offset) % 1;
          disc(0.5 * (1 - beam) ** 1.5, 5 + beam * 20);
        }
        ctx.shadowColor = HERE_GREEN;
        ctx.shadowBlur = 12;
        disc(1, 5);
        ctx.shadowBlur = 0;
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // Labels, most important first, skipping any that would overlap
      ctx.font = `600 11px ${css.fontFamily}`;
      ctx.textBaseline = "middle";
      const placed = [];
      labels.sort((a, b) => b.hovered - a.hovered || b.pin.years.length - a.pin.years.length);
      for (const { pin, x, y, size, alpha } of labels) {
        const w0 = ctx.measureText(pin.name).width + 12;
        const spots = [
          [x + size + 6, y - 9],
          [x - size - 6 - w0, y - 9],
          [x - w0 / 2, y - size - 24],
          [x - w0 / 2, y + size + 6],
        ];
        const spot = spots.find(
          ([bx, by]) =>
            bx > 2 && by > 2 && bx + w0 < width - 2 && by + 18 < height - 2 &&
            placed.every((p) => bx > p.x + p.w + 2 || bx + w0 + 2 < p.x || by > p.y + 20 || by + 20 < p.y)
        );
        if (!spot) continue;
        placed.push({ x: spot[0], y: spot[1], w: w0 });
        ctx.beginPath();
        ctx.roundRect(spot[0], spot[1], w0, 18, 9);
        ctx.globalAlpha = 0.9 * alpha;
        ctx.fillStyle = color("--card");
        ctx.fill();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = foreground;
        ctx.fillText(pin.name, spot[0] + 6, spot[1] + 9.5);
        ctx.globalAlpha = 1;
      }

      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);

    const local = (e) => {
      const box = canvas.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };
    let moved = 0;
    let lastMove = 0;

    const onDown = (e) => {
      canvas.setPointerCapture(e.pointerId);
      if (!pointers.current.size) moved = 0;
      pointers.current.set(e.pointerId, local(e));
      idle.current = false;
      flight.current = null;
      velocity.current = { lon: 0, lat: 0 };
    };
    const onMove = (e) => {
      const p = local(e);
      const prev = pointers.current.get(e.pointerId);
      if (!prev) {
        hover.current = pinAt(p.x, p.y, 14);
        canvas.style.cursor = hover.current ? "pointer" : "grab";
        return;
      }
      const v = view.current;
      if (pointers.current.size === 2) {
        const other = [...pointers.current.entries()].find(([id]) => id !== e.pointerId)[1];
        const before = Math.hypot(prev.x - other.x, prev.y - other.y);
        const after = Math.hypot(p.x - other.x, p.y - other.y);
        if (before > 0) v.zoom = clamp((v.zoom * after) / before, MIN_ZOOM, MAX_ZOOM);
        moved = 99;
      } else {
        const dx = p.x - prev.x;
        const dy = p.y - prev.y;
        moved += Math.hypot(dx, dy);
        const k = DEG / radius();
        const dLon = (-dx * k) / Math.max(Math.cos(v.lat / DEG), 0.35);
        const dLat = dy * k;
        v.lon += dLon;
        v.lat = clamp(v.lat + dLat, -80, 80);
        const now = performance.now();
        const dt = Math.max(now - lastMove, 8);
        velocity.current = { lon: dLon / dt, lat: dLat / dt };
        lastMove = now;
        canvas.style.cursor = "grabbing";
      }
      pointers.current.set(e.pointerId, p);
    };
    const onUp = (e) => {
      if (!pointers.current.delete(e.pointerId)) return;
      canvas.style.cursor = "grab";
      if (performance.now() - lastMove > 80) velocity.current = { lon: 0, lat: 0 };
      if (e.type === "pointercancel" || moved > 6 || pointers.current.size) return;
      velocity.current = { lon: 0, lat: 0 };
      const p = local(e);
      const pin = pinAt(p.x, p.y, e.pointerType === "touch" ? 24 : 14);
      if (pin) return selectCountry(pin.code);
      const inside = Math.hypot(p.x - width / 2, p.y - height / 2) < radius();
      const at = inside && projection.invert([p.x, p.y]);
      const hit = at && live.current.world?.visited.find(({ f }) => geoContains(f, at));
      selectCountry(hit ? hit.code : null);
    };
    const onLeave = () => {
      hover.current = null;
    };
    const onWheel = (e) => {
      e.preventDefault();
      idle.current = false;
      flight.current = null;
      const v = view.current;
      v.zoom = clamp(v.zoom * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)), MIN_ZOOM, MAX_ZOOM);
    };

    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    canvas.addEventListener("pointerleave", onLeave);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("wheel", onWheel);
    };
  }, [selectCountry]);

  const zoomBy = (factor) =>
    flyTo({ ...view.current, zoom: clamp(view.current.zoom * factor, MIN_ZOOM, MAX_ZOOM) });

  const totals = useMemo(() => {
    const upTo = year ?? LAST_YEAR;
    return {
      countries: countries.filter((c) => c.firstYear <= upTo).length,
      trips: allYears.filter((y) => y <= upTo).length,
    };
  }, [year]);
  const citiesThisYear = year === null ? [] : cities.filter((c) => c.years.includes(year)).map((c) => c.name);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 pr-8 landscape-phone:mb-1">
        <h2 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
          <span className="font-mono text-primary/70">{"//"}</span> Places I&rsquo;ve Been
        </h2>
        <p className="text-xs tabular-nums text-muted-foreground">
          <b className="text-foreground">{totals.countries}</b> places ·{" "}
          <b className="text-foreground">{totals.trips}</b> trips
          {year === null && (
            <>
              {" "}· <b className="text-foreground">{getTotalContinents()}</b> continents
            </>
          )}
        </p>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 sm:flex-row">
        <div className="relative min-h-0 min-w-0 flex-[3] sm:flex-1">
          <canvas
            ref={canvasRef}
            role="img"
            aria-label="Globe with a pin on every city visited. Use the list of places to explore with a keyboard."
            className="absolute inset-0 h-full w-full cursor-grab touch-none rounded-xl select-none"
          />
          {here && (
            <button
              type="button"
              onClick={() => {
                reset();
                flyTo({ lon: here.coords[0], lat: here.coords[1], zoom: 2.2 });
              }}
              className="absolute bottom-1 left-1 flex cursor-pointer items-center gap-2 rounded-full border border-border bg-card/80 px-2.5 py-1 text-[11px] text-muted-foreground backdrop-blur-sm transition-colors hover:text-foreground"
            >
              <span className="relative flex h-2 w-2">
                <span className="absolute inset-0 rounded-full bg-green-500 opacity-75 motion-safe:animate-ping" />
                <span className="relative h-2 w-2 rounded-full bg-green-500" />
              </span>
              Currently in {here.name}
            </button>
          )}
          <div className="absolute right-0 top-0 flex flex-col gap-1.5">
            <RoundButton label="Zoom in" onClick={() => zoomBy(1.6)}><Plus className="h-4 w-4" /></RoundButton>
            <RoundButton label="Zoom out" onClick={() => zoomBy(1 / 1.6)}><Minus className="h-4 w-4" /></RoundButton>
            <RoundButton label="Reset view" onClick={reset}><RotateCcw className="h-3.5 w-3.5" /></RoundButton>
          </div>
        </div>

        <ul
          ref={listRef}
          className="custom-scrollbar relative min-h-0 flex-[2] space-y-0.5 overflow-y-auto overscroll-contain pr-1 [overflow-anchor:none] sm:w-56 sm:flex-none"
        >
          {countries.map((country) => {
            const open = selected === country.code;
            const upcoming = year !== null && country.firstYear > year;
            return (
              <li key={country.code} data-code={country.code} className={`transition-opacity duration-300 ${upcoming ? "opacity-30" : ""}`}>
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => selectCountry(open ? null : country.code)}
                  className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sm transition-colors hover:bg-accent sm:py-1.5 ${open ? "bg-accent" : ""}`}
                >
                  <Flag country={country.flag} size={18} />
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground/90">{country.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">{country.trips}</span>
                </button>
                <AnimatePresence initial={false}>
                  {open && (
                    <motion.div
                      data-panel
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: reducedMotion ? 0 : 0.32, ease: [0.16, 1, 0.3, 1] }}
                      onAnimationComplete={() => {
                        // The last rows only have room to scroll into view once unfolded.
                        listRef.current
                          ?.querySelector(`[data-code="${live.current.selected}"] [data-panel]`)
                          ?.scrollIntoView({ block: "nearest", behavior: reducedMotion ? "auto" : "smooth" });
                      }}
                      className="overflow-hidden"
                    >
                      <ul className="mb-1 ml-4 border-l border-primary/40 pl-3">
                        {cities.filter((c) => c.code === country.code).map((city, i) => (
                          <motion.li
                            key={city.name}
                            initial={reducedMotion ? false : { opacity: 0, x: -8 }}
                            animate={{ opacity: 1, x: 0 }}
                            transition={{ duration: 0.28, delay: 0.05 + i * 0.03, ease: "easeOut" }}
                          >
                            <button
                              type="button"
                              disabled={!city.coords}
                              onClick={() => flyTo({ lon: city.coords[0], lat: city.coords[1], zoom: 5 })}
                              className="w-full cursor-pointer rounded-md px-2 py-1 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
                            >
                              <span className="block font-medium text-foreground/80">{city.name}</span>
                              {city.years.join(", ")}
                            </button>
                          </motion.li>
                        ))}
                      </ul>
                    </motion.div>
                  )}
                </AnimatePresence>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="mt-3 flex flex-shrink-0 items-center gap-3 border-t border-border pt-3 landscape-phone:mt-1 landscape-phone:pt-1">
        <RoundButton
          label={playing ? "Pause" : "Play my travels year by year"}
          onClick={togglePlay}
          className="border-primary/40 text-primary"
        >
          {playing ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
        </RoundButton>
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex h-4 items-baseline gap-2 text-xs" aria-live={playing ? "off" : "polite"}>
            <span className="flex-shrink-0 font-mono font-semibold text-foreground">
              {year ?? `${FIRST_YEAR} – ${LAST_YEAR}`}
            </span>
            <span className="truncate text-muted-foreground">
              {year === null ? "Press play or drag to go back in time" : citiesThisYear.join(", ") || "No trips"}
            </span>
          </div>
          <div className="relative rounded focus-within:ring-2 focus-within:ring-ring/50">
            <div className="flex h-7 items-end gap-[3px] landscape-phone:h-5" aria-hidden="true">
              {tripsByYear.map((y) => (
                <span
                  key={y.year}
                  className={`flex-1 rounded-sm transition-colors duration-300 ${
                    y.year === year ? "bg-destructive" : year === null || y.year < year ? "bg-primary/60" : "bg-muted-foreground/25"
                  }`}
                  style={{ height: `${y.trips ? 22 + (78 * y.trips) / maxTripsInYear : 8}%` }}
                />
              ))}
            </div>
            <input
              type="range"
              min={FIRST_YEAR}
              max={LAST_YEAR}
              value={year ?? LAST_YEAR}
              onChange={(e) => {
                setPlaying(false);
                showYear(Number(e.target.value));
              }}
              aria-label="Year"
              className="absolute inset-0 h-full w-full cursor-pointer touch-none opacity-0"
            />
          </div>
        </div>
        {year !== null && (
          <button
            type="button"
            onClick={reset}
            className="flex-shrink-0 cursor-pointer rounded-full border border-border px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            All years
          </button>
        )}
      </div>
    </div>
  );
}
