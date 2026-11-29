// moon.js — moon phase, rise/set and a drawing of how the moon should look.
// Shared with Shoot Planner (its moon.js and sky.js); the math follows Vladimir Agafonkin's
// SunCalc (BSD-2), trimmed and adapted. A plain script: it sets window.SkyMoon so the
// page's main script can use it on vPages and in the iPhone app alike.
(function () {
  'use strict';
  const PI = Math.PI, PI2 = PI * 2, rad = PI / 180, dayMs = 864e5, J1970 = 2440588, J2000 = 2451545;
  const e = rad * 23.4397;
  const toDays = d => d.valueOf() / dayMs - 0.5 + J1970 - J2000;
  const rightAscension = (l, b) => Math.atan2(Math.sin(l) * Math.cos(e) - Math.tan(b) * Math.sin(e), Math.cos(l));
  const declination = (l, b) => Math.asin(Math.sin(b) * Math.cos(e) + Math.cos(b) * Math.sin(e) * Math.sin(l));
  const altitude = (H, phi, dec) => Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const siderealTime = (d, lw) => rad * (280.16 + 360.9856235 * d) - lw;
  const astroRefraction = h => { if (h < 0) h = 0; return 0.0002967 / Math.tan(h + 0.00312536 / (h + 0.08901179)); };

  function sunCoords(d) {
    const M = rad * (357.5291 + 0.98560028 * d);
    const C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
    const L = M + C + rad * 102.9372 + PI;
    return { dec: declination(L, 0), ra: rightAscension(L, 0) };
  }
  function moonCoords(d) {
    const L = rad * (218.316 + 13.176396 * d), M = rad * (134.963 + 13.064993 * d), F = rad * (93.272 + 13.22935 * d);
    const l = L + rad * 6.289 * Math.sin(M), b = rad * 5.128 * Math.sin(F), dt = 385001 - 20905 * Math.cos(M);
    return { ra: rightAscension(l, b), dec: declination(l, b), dist: dt };
  }
  // Moon altitude in radians (with refraction).
  function moonAlt(date, lat, lng) {
    const lw = rad * -lng, phi = rad * lat, d = toDays(date), c = moonCoords(d), H = siderealTime(d, lw) - c.ra;
    const h = altitude(H, phi, c.dec);
    return h + astroRefraction(h);
  }

  // phase: 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter. fraction: share of the disk lit.
  function illumination(date) {
    const d = toDays(date || new Date()), s = sunCoords(d), m = moonCoords(d), sdist = 149598000;
    const phi = Math.acos(Math.sin(s.dec) * Math.sin(m.dec) + Math.cos(s.dec) * Math.cos(m.dec) * Math.cos(s.ra - m.ra));
    const inc = Math.atan2(sdist * Math.sin(phi), m.dist - sdist * Math.cos(phi));
    const angle = Math.atan2(Math.cos(s.dec) * Math.sin(s.ra - m.ra), Math.sin(s.dec) * Math.cos(m.dec) - Math.cos(s.dec) * Math.sin(m.dec) * Math.cos(s.ra - m.ra));
    return { fraction: (1 + Math.cos(inc)) / 2, phase: 0.5 + 0.5 * inc * (angle < 0 ? -1 : 1) / PI };
  }
  const NAMES = ['New moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'];
  const phaseName = p => NAMES[Math.round((((p % 1) + 1) % 1) * 8) % 8];

  // Moonrise and moonset in the 24 hours from startMs (pass the location's local midnight).
  function times(startMs, lat, lng) {
    const hc = 0.133 * rad, at = h => new Date(startMs + h * 36e5);
    let h0 = moonAlt(at(0), lat, lng) - hc, rise, set;
    for (let i = 1; i <= 24; i += 2) {
      const h1 = moonAlt(at(i), lat, lng) - hc, h2 = moonAlt(at(i + 1), lat, lng) - hc;
      const a = (h0 + h2) / 2 - h1, b = (h2 - h0) / 2, xe = -b / (2 * a), ye = (a * xe + b) * xe + h1, d = b * b - 4 * a * h1;
      let roots = 0, x1 = 0, x2 = 0;
      if (d >= 0) {
        const dx = Math.sqrt(d) / (Math.abs(a) * 2);
        x1 = xe - dx; x2 = xe + dx;
        if (Math.abs(x1) <= 1) roots++;
        if (Math.abs(x2) <= 1) roots++;
        if (x1 < -1) x1 = x2;
      }
      if (roots === 1) { if (h0 < 0) rise = i + x1; else set = i + x1; }
      else if (roots === 2) { rise = i + (ye < 0 ? x2 : x1); set = i + (ye < 0 ? x1 : x2); }
      if (rise != null && set != null) break;
      h0 = h2;
    }
    const r = {};
    if (rise != null) r.rise = at(rise);
    if (set != null) r.set = at(set);
    if (rise == null && set == null) r[h0 > 0 ? 'alwaysUp' : 'alwaysDown'] = true;
    return r;
  }

  // The next time the phase reaches target (0 = new, 0.25, 0.5 = full, 0.75), after `from`.
  function nextPhase(from, target) {
    const gap = t => { const p = illumination(new Date(t)).phase; return ((p - target) % 1 + 1.5) % 1 - 0.5; }; // -0.5..0.5
    let t = from.valueOf(), g = gap(t);
    for (let i = 0; i < 31 * 4; i++) {
      const t2 = t + 6 * 36e5, g2 = gap(t2);
      if (g < 0 && g2 >= 0) { // crossed: bisect to the minute
        let lo = t, hi = t2;
        while (hi - lo > 6e4) { const mid = (lo + hi) / 2; if (gap(mid) < 0) lo = mid; else hi = mid; }
        return new Date(hi);
      }
      t = t2; g = g2;
    }
    return null;
  }

  // ---------- drawing (from Shoot Planner's moon.js) ----------
  let uid = 0;
  function litPath(phase, r, c) {
    if (c == null) c = r;
    const p = ((phase % 1) + 1) % 1;
    const frac = (1 - Math.cos(PI2 * p)) / 2;
    if (frac < 0.005) return '';
    if (frac > 0.995) return `M${c} ${c - r}A${r} ${r} 0 1 1 ${c} ${c + r}A${r} ${r} 0 1 1 ${c} ${c - r}Z`;
    const k = Math.cos(PI2 * p), rx = Math.abs(k) * r, waxing = p < 0.5;
    const limb = waxing ? 1 : 0, term = waxing ? (k > 0 ? 0 : 1) : (k > 0 ? 1 : 0);
    return `M${c} ${c - r}A${r} ${r} 0 0 ${limb} ${c} ${c + r}A${rx.toFixed(2)} ${r} 0 0 ${term} ${c} ${c - r}Z`;
  }
  const MARIA = [[34, 34, 15, 11, -20], [24, 54, 11, 17, 10], [56, 33, 8, 7, 0], [63, 46, 10, 8, 20],
    [79, 41, 6, 5, 0], [70, 62, 7, 6, 0], [45, 66, 9, 6, 0], [38, 50, 6, 5, 0]];
  // opts: { size, south, title }
  function svg(phase, opts) {
    opts = opts || {};
    const size = opts.size || 40, id = `mn${++uid}`, d = litPath(phase, 50, 50);
    const tex = (fill, op) => `<g filter="url(#${id}b)" opacity="${op}">` +
      MARIA.map(([x, y, rx, ry, a]) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" transform="rotate(${a} ${x} ${y})" fill="${fill}"/>`).join('') + '</g>';
    const tycho = '<g opacity=".5"><circle cx="46" cy="82" r="2.4" fill="#fffaf0"/><path d="M46 82L40 60M46 82L60 64M46 82L30 74M46 82L64 90" stroke="#fffaf0" stroke-width="1" opacity=".5"/></g>';
    return `<svg class="moonpic" width="${size}" height="${size}" viewBox="0 0 100 100" role="img" aria-label="${opts.title || 'Moon'}"${opts.south ? ' style="transform:scaleX(-1)"' : ''}>
      <defs>
        <radialGradient id="${id}g" cx="42%" cy="38%" r="70%"><stop offset="0" stop-color="#fbf6ea"/><stop offset=".75" stop-color="#e4dccb"/><stop offset="1" stop-color="#bdb3a1"/></radialGradient>
        <filter id="${id}b" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2.6"/></filter>
        <clipPath id="${id}c"><path data-lit="" d="${d}"/></clipPath>
      </defs>
      <circle cx="50" cy="50" r="49" fill="#2b2a2f" stroke="#48444a" stroke-width="1"/>
      ${tex('#38363c', 0.8)}
      <g clip-path="url(#${id}c)"><circle cx="50" cy="50" r="50" fill="url(#${id}g)"/>${tex('#a39a8a', 0.6)}${tycho}</g>
    </svg>`;
  }
  // Plays one lunar cycle on an SVG made by svg(), ending on endPhase.
  function playCycle(el, endPhase, onStep, ms) {
    ms = ms || 2600;
    const path = el.querySelector('[data-lit]');
    if (!path) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (el._anim) cancelAnimationFrame(el._anim);
    const t0 = performance.now(), start = endPhase - 1;
    const step = now => {
      const t = Math.min(1, (now - t0) / ms), eased = 1 - Math.pow(1 - t, 3), p = start + eased;
      path.setAttribute('d', litPath(p, 50, 50));
      if (onStep) onStep(((p % 1) + 1) % 1);
      el._anim = t < 1 ? requestAnimationFrame(step) : null;
    };
    el._anim = requestAnimationFrame(step);
  }

  window.SkyMoon = { illumination, phaseName, times, nextPhase, litPath, svg, playCycle };
})();
