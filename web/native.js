// native.js — iPhone-only extras. The app build (scripts/build-www.mjs) adds this script;
// the vPages site never loads it.
//
// Widgets: every time the page loads or refreshes the forecast it fires `skyline:update`.
// This hands the location, units, latest forecast and the 30-year normals to the native
// SkylineWidget plugin, which writes them into the App Group the widgets read and asks iOS
// to redraw them. The widgets fetch fresh forecasts on their own; what's saved here is the
// location to use, the normals (which only the app can work out, from 75 years of history)
// and a fallback for when the widget can't get through.
(function () {
  'use strict';
  const C = window.Capacitor;
  if (!C || !C.isNativePlatform || !C.isNativePlatform()) return;

  document.documentElement.classList.add('in-app');
  const style = document.createElement('style');
  style.textContent =
    '.in-app .wrap{padding-top:calc(env(safe-area-inset-top) + 8px);padding-bottom:calc(env(safe-area-inset-bottom) + 32px);' +
    'padding-left:calc(env(safe-area-inset-left) + 14px);padding-right:calc(env(safe-area-inset-right) + 14px)}' +
    '.in-app .search input{font-size:16px;width:min(230px,52vw)}' +
    '.in-app body{-webkit-tap-highlight-color:transparent}';
  document.head.appendChild(style);

  const Widget = C.registerPlugin('SkylineWidget');
  let pending = null, timer = null;

  // Keep the saved forecast small: today onward for daily, the next 30 hours for hourly.
  function trim(f) {
    const today = f.current.time.slice(0, 10), now = f.current.time.slice(0, 13);
    const d0 = Math.max(0, f.daily.time.indexOf(today));
    let h0 = f.hourly.time.findIndex(t => t.slice(0, 13) >= now); if (h0 < 0) h0 = 0;
    const cut = (o, a, b) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Array.isArray(v) ? v.slice(a, b) : v]));
    return { current: f.current, daily: cut(f.daily, d0, d0 + 6), hourly: cut(f.hourly, h0, h0 + 30) };
  }

  async function push() {
    const d = pending; pending = null;
    if (!d || !d.forecast || !d.location) return;
    const payload = {
      version: 1,
      savedAt: Date.now(),
      location: d.location,           // {name, region, lat, lon}
      units: d.units,                 // 'F' or 'C'
      timezone: d.timezone,
      utcOffset: d.utcOffset,
      normals: d.normals,             // {'YYYY-MM-DD': {hi, lo}} in °C
      snapshot: trim(d.forecast)      // Open-Meteo shape, metric units
    };
    try { await Widget.save({ json: JSON.stringify(payload) }); }
    catch (e) { console.warn('Skyline widget save failed', e); }
  }

  window.addEventListener('skyline:update', e => {
    pending = e.detail;
    clearTimeout(timer);
    timer = setTimeout(push, 500); // a load fires twice (forecast, then history); save once
  });
})();
