// solar.js: the Solar Weather tab and the dashboard's Solar weather card.
//
// Everything comes from NOAA's Space Weather Prediction Center (services.swpc.noaa.gov), which is
// free, needs no key and allows browser requests. The aurora outlook and its cloud check are
// worked out for whatever place the app is showing, so they fit each person's own location:
// geomagnetic latitude decides how strong a storm has to be, the hemisphere decides which way
// to look, and the place's own sunset, sunrise and cloud forecast decide when it could be seen.
//
// The page tells this file about the place and units through the `skyline:update` event
// (the same one native.js uses). This file keeps its own 15-minute refresh, joins in when the
// refresh button is pressed, and saves the last good data so it still shows offline.
(() => {
'use strict';

const SW = 'https://services.swpc.noaa.gov';
const URLS = {
  kp:      SW + '/products/noaa-planetary-k-index-forecast.json',
  scales:  SW + '/products/noaa-scales.json',
  wind:    SW + '/products/summary/solar-wind-speed.json',
  mag:     SW + '/products/summary/solar-wind-mag-field.json',
  xnow:    SW + '/json/goes/primary/xray-flares-latest.json',
  x7:      SW + '/json/goes/primary/xray-flares-7-day.json',
  f107:    SW + '/json/f107_cm_flux.json',
  regions: SW + '/json/solar_regions.json',
  alerts:  SW + '/products/alerts.json'
};
const SUN_IMG = 'https://sdo.gsfc.nasa.gov/assets/img/latest/latest_512_HMIIC.jpg';
const REFRESH_MS = 15 * 60 * 1000;
// Geomagnetic north pole (IGRF-14, 2025), for the dipole geomagnetic latitude.
const POLE_LAT = 80.8, POLE_LON = -72.8;

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {
  get(k){ try{ const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; }catch(e){ return null; } },
  set(k,v){ try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){} }
};

const st = {
  loc: null, units: 'F', tz: undefined, daily: null,
  data: store.get('wx-solar') || null,   // last good SWPC data {at, ...}
  sky: null, skyKey: null,               // cloud forecast for the current place
  last: 0, busy: false, err: null,
  prefs: Object.assign({x:true, g3:true, aurora:true, gps:false, ten:false}, store.get('wx-solar-alerts') || {})
};

// ---------- fetching ----------
async function getJSON(url, timeout = 15000){
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout);
  try{
    const r = await fetch(url, {signal: ctl.signal, cache: 'no-cache'});
    if(!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  }finally{ clearTimeout(t); }
}
async function refresh(force){
  if(st.busy) return;
  if(!force && Date.now() - st.last < 60 * 1000) return;
  st.busy = true; st.last = Date.now();
  const keys = Object.keys(URLS);
  const res = await Promise.allSettled(keys.map(k => getJSON(URLS[k])));
  const got = {}; let ok = 0;
  res.forEach((r, i) => { if(r.status === 'fulfilled'){ got[keys[i]] = r.value; ok++; } });
  if(ok){
    // Keep earlier copies of any feed that failed this time.
    const prev = st.data || {};
    st.data = Object.assign({}, prev, slim(got), {at: Date.now()});
    st.err = ok < keys.length ? 'Some NOAA feeds did not answer; showing their last saved values.' : null;
    store.set('wx-solar', st.data);
  }else{
    st.err = st.data ? 'NOAA could not be reached; showing the last saved data.' : 'NOAA could not be reached.';
  }
  await loadSky();
  st.busy = false;
  render();
}
// Keep only what's used, so the saved copy stays small.
function slim(g){
  const o = {};
  if(g.kp) o.kp = g.kp.map(e => ({t: e.time_tag, kp: +e.kp, obs: e.observed}));
  if(g.scales) o.scales = g.scales;
  if(g.wind && g.wind[0]) o.wind = g.wind[0];
  if(g.mag && g.mag[0]) o.mag = g.mag[0];
  if(g.xnow && g.xnow[0]) o.xnow = g.xnow[0];
  if(g.x7) o.x7 = g.x7.map(f => ({t: f.max_time || f.begin_time, cls: f.max_class})).filter(f => f.cls);
  if(g.f107 && g.f107[0]) o.f107 = {t: g.f107[0].time_tag, v: +g.f107[0].flux};
  if(g.regions && g.regions.length){
    const latest = list => list.reduce((m, r) => r.observed_date > m ? r.observed_date : m, '');
    const day = latest(g.regions);
    // NOAA fills in the flare probabilities later in the day; until then use the last day that has them.
    const probDay = latest(g.regions.filter(r => r.m_flare_probability != null || r.x_flare_probability != null)) || day;
    const odds = {}; g.regions.filter(r => r.observed_date === probDay).forEach(r => { odds[r.region] = r; });
    o.regions = g.regions.filter(r => r.observed_date === day).map(r => {
      const p = r.m_flare_probability != null ? r : (odds[r.region] || {});
      return { id: r.region, loc: r.location, spots: +r.number_spots || 0, mag: r.mag_class,
        pm: +p.m_flare_probability || 0, px: +p.x_flare_probability || 0 };
    });
    o.regionsDay = day;
  }
  if(g.alerts) o.alerts = g.alerts.slice(0, 40).map(a => ({id: a.product_id, t: a.issue_datetime, msg: a.message}));
  return o;
}
// Cloud cover for this place's next few nights (Open-Meteo, the app's forecast source).
async function loadSky(){
  if(!st.loc) return;
  const key = st.loc.lat.toFixed(2) + ',' + st.loc.lon.toFixed(2);
  if(st.sky && st.skyKey === key && Date.now() - st.sky.at < 60 * 60 * 1000) return;
  try{
    const p = new URLSearchParams({latitude: st.loc.lat, longitude: st.loc.lon, timezone: 'auto', forecast_days: 4,
      hourly: 'cloud_cover', daily: 'sunrise,sunset', past_days: 1});
    const j = await getJSON('https://api.open-meteo.com/v1/forecast?' + p);
    st.sky = {at: Date.now(), hourly: j.hourly, daily: j.daily, tz: j.timezone, off: j.utc_offset_seconds}; st.skyKey = key;
  }catch(e){ /* the aurora card says the cloud check is missing */ }
}

// ---------- helpers ----------
const parseUTC = s => new Date(/Z$|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z');
const tzOpt = () => st.tz ? {timeZone: st.tz} : {};
const fmtTime = d => { try{ return d.toLocaleTimeString([], {hour: 'numeric', minute: '2-digit', ...tzOpt()}).toLowerCase(); }catch(e){ return d.toLocaleTimeString(); } };
const fmtDay = d => { try{ return d.toLocaleDateString([], {weekday: 'short', ...tzOpt()}); }catch(e){ return ''; } };
const fmtDayTime = d => fmtDay(d) + ' ' + fmtTime(d);
const ago = d => { const m = Math.round((Date.now() - d) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago'; };
const kpTxt = k => (Math.round(k * 3) / 3).toFixed(k % 1 ? 1 : 0).replace(/\.0$/, '');
const kpG = k => k >= 9 ? 5 : k >= 8 ? 4 : k >= 7 ? 3 : k >= 6 ? 2 : k >= 5 ? 1 : 0;
const flareRank = c => { if(!c) return -1; const m = /^([ABCMX])(\d+(\.\d+)?)/.exec(c); return m ? 'ABCMX'.indexOf(m[1]) * 100 + Math.min(99, +m[2]) : -1; };
// Kp → daily A index, from the standard Kp-to-ap table.
const AP = [0,2,3,4,5,6,7,9,12,15,18,22,27,32,39,48,56,67,80,94,111,132,154,179,207,236,300,400];
const kpToAp = k => AP[Math.max(0, Math.min(27, Math.round(k * 3)))];

function geomagLat(lat, lon){
  const r = Math.PI / 180;
  const s = Math.sin(lat * r) * Math.sin(POLE_LAT * r) + Math.cos(lat * r) * Math.cos(POLE_LAT * r) * Math.cos((lon - POLE_LON) * r);
  return Math.asin(Math.max(-1, Math.min(1, s))) / r;
}
// How far from the pole aurora can be seen low on the horizon for a given Kp, in geomagnetic
// latitude: roughly NOAA's "view line", which moves about 2.4° toward the equator per Kp step
// (Kp 5 ≈ 50°, Kp 9 ≈ 40°). Overhead aurora sits about 7° poleward of the view line.
const viewLine = kp => 62 - 2.4 * kp;
function auroraNeeds(glat){
  const m = Math.abs(glat);
  return {
    m,
    eye: Math.max(0, (62 - m) / 2.4),        // Kp for a naked-eye glow on the horizon
    cam: Math.max(0, (62 - m) / 2.4 - 1),    // a long exposure picks up a fainter glow first
    overhead: Math.max(0, (69 - m) / 2.4)    // Kp for aurora overhead
  };
}

// ---------- the picture ----------
function model(){
  const d = st.data; if(!d) return null;
  const now = Date.now();
  const kp = d.kp || [];
  const past = kp.filter(e => e.obs !== 'predicted');
  const lastObs = past[past.length - 1];
  const kpNow = lastObs ? lastObs.kp : null;
  const ap24 = past.slice(-8);
  const aIdx = ap24.length ? Math.round(ap24.reduce((s, e) => s + kpToAp(e.kp), 0) / ap24.length) : null;
  const sc = d.scales || {};
  const cur = sc['0'] || {};
  const scale = (o, k) => o && o[k] && o[k].Scale != null && o[k].Scale !== '' ? +o[k].Scale : null;
  const R = scale(cur, 'R') ?? 0, S = scale(cur, 'S') ?? 0, G = scale(cur, 'G') ?? (kpNow != null ? kpG(kpNow) : 0);
  const fc = ['1','2','3'].map(k => sc[k]).filter(Boolean).map(o => ({
    date: o.DateStamp, g: scale(o, 'G') ?? 0,
    rMinor: o.R && o.R.MinorProb != null ? +o.R.MinorProb : null, rMajor: o.R && o.R.MajorProb != null ? +o.R.MajorProb : null,
    s: o.S && o.S.Prob != null ? +o.S.Prob : null
  }));
  const gMax = Math.max(G, ...fc.map(f => f.g));
  const flares24 = (d.x7 || []).filter(f => now - parseUTC(f.t) < 864e5);
  const big = flares24.reduce((b, f) => flareRank(f.cls) > flareRank(b && b.cls) ? f : b, null);
  const regions = d.regions || [];
  const ssn = regions.length ? 10 * regions.length + regions.reduce((s, r) => s + r.spots, 0) : null;
  const pAny = key => regions.length ? Math.round(100 * (1 - regions.reduce((p, r) => p * (1 - r[key] / 100), 1))) : null;
  const sfi = d.f107 ? Math.round(d.f107.v) : null;
  const speed = d.wind ? +d.wind.proton_speed : null;
  const bz = d.mag ? +d.mag.bz_gsm : null, bt = d.mag ? +d.mag.bt : null;
  const pred = kp.filter(e => e.obs === 'predicted' && parseUTC(e.t) > now);
  const kpMaxAhead = pred.length ? Math.max(...pred.map(e => e.kp)) : kpNow;
  return {now, kp, kpNow, lastObs, aIdx, R, S, G, fc, gMax, big, flares24, regions, ssn,
    pM: pAny('pm'), pX: pAny('px'), sfi, speed, bz, bt, pred, kpMaxAhead,
    xnow: d.xnow ? d.xnow.current_class : null, at: d.at};
}

// HF band outlook, worked out from solar flux, K index and flare blackouts (an estimate, the
// same kind of rule of thumb the classic band-condition banners use).
function bands(m){
  const f = m.sfi ?? 100, k = m.kpNow ?? 2, r = m.R;
  const lv = ['Poor', 'Fair', 'Good'];
  const pick = n => lv[Math.max(0, Math.min(2, n))];
  const day = [], night = [];
  // 80–40 m: lots of daytime absorption, the night band.
  day.push(k >= 6 ? 0 : 1);                      night.push(k <= 3 ? 2 : k <= 5 ? 1 : 0);
  // 30–20 m: the all-rounder.
  day.push(k >= 7 ? 0 : (f >= 80 && k <= 4) ? 2 : 1); night.push(k >= 6 ? 0 : (f >= 120 && k <= 3) ? 2 : 1);
  // 17–15 m: needs flux.
  day.push(k >= 6 ? 0 : (f >= 110 && k <= 4) ? 2 : f >= 80 ? 1 : 0); night.push((f >= 150 && k <= 3) ? 1 : 0);
  // 12–10 m: needs lots of flux.
  day.push(k >= 6 ? 0 : (f >= 150 && k <= 3) ? 2 : (f >= 110 && k <= 4) ? 1 : 0); night.push((f >= 200 && k <= 3) ? 1 : 0);
  // A radio blackout knocks the sunlit side down.
  const cut = r >= 3 ? 2 : r >= 2 ? 1 : 0;
  const names = ['80–40 m', '30–20 m', '17–15 m', '12–10 m'];
  return names.map((n, i) => ({band: n, day: pick(day[i] - cut), night: pick(night[i])}));
}
const noise = k => k == null ? '—' : k < 2 ? 'S0–S1' : k < 3 ? 'S1–S2' : k < 4 ? 'S2–S3' : k < 5 ? 'S3–S4' : k < 6 ? 'S4–S6' : k < 7 ? 'S6–S9' : 'S9+';

function gps(m){
  const k = m.kpNow ?? 0;
  let lvl, head, txt, cls;
  if(k < 4){ lvl = 'Normal'; cls = 'good'; head = 'Typical accuracy'; txt = 'No space weather effect worth noting. Phones, cars and survey gear should all behave normally.'; }
  else if(k < 5){ lvl = 'Slightly elevated'; cls = 'fair'; head = 'Small extra error possible'; txt = 'Everyday GPS is fine. High-precision and RTK users may see slightly slower fixes.'; }
  else if(k < 7){ lvl = 'Moderate'; cls = 'fair'; head = 'A few meters of extra error at times'; txt = 'Phone and car GPS are fine. RTK and survey users: expect slower fixes and the odd lost lock.'; }
  else if(k < 8){ lvl = 'Strong'; cls = 'bad'; head = 'Errors of 10 m or more possible'; txt = 'Consumer GPS can wander. RTK and precision farming may not hold a fix.'; }
  else { lvl = 'Severe'; cls = 'bad'; head = 'GPS may be unreliable for hours'; txt = 'Expect large errors and lost satellites, worst toward the poles and around dusk.'; }
  if(m.R >= 3) txt += ' A strong flare is also adding delay on the sunlit side of Earth.';
  const drone = k < 5 ? {v: 'OK to fly', d: 'Normal GPS conditions.'} : k < 6 ? {v: 'OK with care', d: 'Keep a wider return-to-home margin and watch for drift.'} : {v: 'Not recommended', d: 'GPS hold may be poor. Fly in attitude mode only if you are comfortable with it.'};
  return {lvl, cls, head, txt, drone};
}

// Aurora outlook for the place being shown: tonight and the next two nights.
function aurora(m){
  if(!st.loc) return null;
  const glat = geomagLat(st.loc.lat, st.loc.lon), need = auroraNeeds(glat);
  const south = glat < 0;
  const dir = need.overhead <= 3 ? 'overhead and to the ' + (south ? 'south' : 'north') : 'toward the ' + (south ? 'southern' : 'northern') + ' horizon';
  const nights = [];
  const sky = st.sky;
  const dd = sky && sky.daily;
  // Dark hours: from an hour after sunset to an hour before the next sunrise. Start with the
  // night we're in (or the next one) and take three.
  const spans = [];
  if(dd && dd.sunset){
    for(let j = 0; j + 1 < dd.sunset.length; j++){
      if(!dd.sunset[j] || !dd.sunrise[j + 1]) continue;
      spans.push([zonedToDate(dd.sunset[j], sky) + 3600e3, zonedToDate(dd.sunrise[j + 1], sky) - 3600e3]);
    }
  }
  if(!spans.length){ const base = new Date(); base.setHours(20, 0, 0, 0); for(let j = -1; j < 3; j++) spans.push([+base + j * 864e5, +base + j * 864e5 + 9 * 3600e3]); }
  const upcoming = spans.filter(([a, b]) => Math.max(a, b) > m.now).slice(0, 3);
  for(let i = 0; i < upcoming.length; i++){
    let [start, end] = upcoming[i];
    if(end <= start){ nights.push({i, polar: true}); continue; } // midnight sun: never dark
    start = Math.max(start, Math.min(m.now, end));
    const blocks = m.kp.filter(e => { const t = +parseUTC(e.t); return t + 3 * 3600e3 > start && t < end; });
    const kpMax = blocks.length ? Math.max(...blocks.map(e => e.kp)) : null;
    let cloud = null;
    if(sky && sky.hourly){
      const vals = sky.hourly.time.map((t, j) => [zonedToDate(t, sky), sky.hourly.cloud_cover[j]]).filter(([t]) => t >= start && t <= end).map(v => v[1]);
      if(vals.length) cloud = Math.round(vals.reduce((s, v) => s + v, 0) / vals.length);
    }
    let chance, cls;
    if(kpMax == null){ chance = 'No forecast yet'; cls = 'muted'; }
    else if(kpMax >= need.overhead){ chance = 'Strong show likely'; cls = 'good'; }
    else if(kpMax >= need.eye){ chance = 'Visible'; cls = 'good'; }
    else if(kpMax >= need.cam){ chance = 'Camera only'; cls = 'fair'; }
    else if(kpMax >= need.cam - 1){ chance = 'Unlikely'; cls = 'muted'; }
    else { chance = 'Very unlikely'; cls = 'muted'; }
    if(cloud != null && cloud >= 80 && cls !== 'muted'){ chance += ', but cloudy'; cls = 'fair'; }
    nights.push({i, start, end, kpMax, cloud, chance, cls});
  }
  return {glat, need, south, dir, nights};
}
// Open-Meteo gives local wall-clock times; turn them into instants using its offset.
function zonedToDate(s, sky){
  const off = sky && sky.off != null ? sky.off : st.utcOffset != null ? st.utcOffset : 0;
  return Date.parse(s + ':00Z') - off * 1000;
}
const kpNeedTxt = k => k > 9 ? '9+ (only the rarest storms)' : k <= 0.5 ? 'any (aurora is regular here)' : kpTxt(Math.ceil(k * 3) / 3);

function alertsFeed(m){
  const out = [];
  for(const a of (st.data.alerts || [])){
    const t = parseUTC(a.t); if(m.now - t > 864e5) break;
    const lines = String(a.msg || '').split(/\r?\n/).map(s => s.trim());
    const head = lines.find(s => /^(WATCH|WARNING|ALERT|SUMMARY|EXTENDED WARNING|CONTINUED ALERT|CANCEL WATCH|CANCEL WARNING):/i.test(s));
    if(!head) continue;
    const scaleLn = lines.find(s => /^NOAA Scale:/i.test(s));
    out.push({t, head: head.replace(/\s+/g, ' '), scale: scaleLn ? scaleLn.replace(/^NOAA Scale:\s*/i, '') : ''});
    if(out.length >= 3) break;
  }
  return out;
}
// The user's alert choices, matched against what's happening now.
function triggered(m, au){
  const hits = [];
  if(st.prefs.x && m.big && /^X/.test(m.big.cls)) hits.push(`X-class flare: ${m.big.cls} at ${fmtTime(parseUTC(m.big.t))}. HF on the sunlit side may black out for a while.`);
  if(st.prefs.g3 && m.gMax >= 3) hits.push(`G${m.gMax} geomagnetic storm ${m.G >= 3 ? 'in progress' : 'forecast in the next 3 days'}.`);
  if(st.prefs.aurora && au){ const n = au.nights.find(n => n.cls === 'good'); if(n) hits.push(`Aurora could be visible from ${st.loc.name} ${n.i === 0 ? 'tonight' : fmtDay(new Date(n.start)) + ' night'}.`); }
  if(st.prefs.gps && (m.kpNow ?? 0) >= 6) hits.push(`GPS degraded: Kp ${kpTxt(m.kpNow)}.`);
  if(st.prefs.ten && (m.sfi ?? 0) >= 150 && (m.kpNow ?? 9) <= 3) hits.push('10 m looks open today (high solar flux, quiet field).');
  return hits;
}

// ---------- rendering ----------
const chip = (cls, txt) => `<span class="sw-chip sw-${cls}">${esc(txt)}</span>`;
const lvlCls = n => n >= 3 ? 'bad' : n >= 1 ? 'fair' : 'good';
const SCALE_TXT = {
  R: ['None', 'Minor', 'Moderate', 'Strong', 'Severe', 'Extreme'],
  meaningR: ['No radio blackouts.', 'Short, weak HF fades on the sunlit side.', 'HF fading for tens of minutes on the sunlit side.', 'HF blacked out on the sunlit side for about an hour.', 'HF out for hours on the sunlit side.', 'Complete HF blackout on the sunlit side.'],
  meaningS: ['No added radiation risk.', 'Minor. Little effect.', 'Moderate. Some polar HF and satellite effects.', 'Strong. Polar HF out; satellite upsets.', 'Severe.', 'Extreme.'],
  meaningG: ['Quiet to unsettled.', 'Minor storm. Aurora at high latitudes.', 'Moderate storm. GPS drift, HF fading, aurora into mid-latitudes.', 'Strong storm. GPS and HF trouble; aurora far south.', 'Severe storm. Widespread GPS and HF problems.', 'Extreme storm.']
};

function kpBars(m){
  const now = m.now, from = now - 864e5;
  const list = m.kp.filter(e => +parseUTC(e.t) + 3 * 3600e3 > from);
  if(!list.length) return '<div class="loading">No Kp data yet.</div>';
  const col = k => k >= 5 ? 'var(--bad)' : k >= 4 ? '#e0a300' : 'var(--wet)';
  let labels = '', lastDay = '';
  const bars = list.map(e => {
    const t = parseUTC(e.t), dayName = fmtDay(t), obs = e.obs !== 'predicted';
    if(dayName !== lastDay && t > now){ lastDay = dayName; }
    return `<div class="sw-bar" title="${esc(fmtDayTime(t))} · Kp ${kpTxt(e.kp)} (${obs ? 'observed' : 'forecast'})" style="height:${Math.max(2, e.kp / 9 * 100)}%;background:${col(e.kp)};opacity:${obs ? 1 : .5}"></div>`;
  }).join('');
  // Day labels under the bars.
  const seen = []; list.forEach((e, i) => { const n = fmtDay(parseUTC(e.t)); if(!seen.find(s => s.n === n)) seen.push({n, i}); });
  labels = seen.map(s => `<span style="left:${s.i / list.length * 100}%">${esc(s.n)}</span>`).join('');
  const au = st.loc ? auroraNeeds(geomagLat(st.loc.lat, st.loc.lon)) : null;
  const line = (k, txt, c) => k > 0 && k <= 9 ? `<div class="sw-line" style="bottom:${k / 9 * 100}%;border-color:${c}"><span style="color:${c}">${txt}</span></div>` : '';
  return `<div class="sw-bars">${line(5, 'Kp 5 · GPS starts to suffer', 'var(--sw-fair-fg)')}${au ? line(au.eye, 'Kp ' + kpTxt(Math.ceil(au.eye * 3) / 3) + ' · aurora visible from ' + esc(st.loc.name), 'var(--violet)') : ''}${bars}</div>
    <div class="sw-days">${labels}</div>
    <div class="legend" style="margin:8px 0 0"><span><i class="box" style="background:var(--wet)"></i>Quiet</span><span><i class="box" style="background:#e0a300"></i>Active</span><span><i class="box" style="background:var(--bad)"></i>Storm (G1+)</span><span>Faded bars are forecast</span></div>`;
}

function renderPage(){
  const el = $('view-solar'); if(!el) return;
  const m = model();
  if(!m){ el.innerHTML = `<section class="card"><div class="loading">${st.err ? esc(st.err) + ' <button type="button" class="retry-btn" id="sw-retry">Try again</button>' : '<span class="spinner"></span>Loading space weather from NOAA…'}</div></section>`; wire(); return; }
  const g = gps(m), au = aurora(m), feed = alertsFeed(m), hits = triggered(m, au), bd = bands(m);
  const fcTxt = m.fc.map(f => `<li><b>${esc(fmtDay(parseUTC(f.date + 'T12:00:00Z')))}</b>: G${f.g}${f.rMinor != null ? ` · radio blackout odds ${f.rMinor}% minor, ${f.rMajor}% major` : ''}</li>`).join('');
  const sunTiles = [
    ['X-ray now', m.xnow || '—', m.big ? `Biggest in 24 h: ${m.big.cls} at ${fmtTime(parseUTC(m.big.t))}` : 'No flares above B-class in 24 h'],
    ['Sunspot number', m.ssn ?? '—', m.regions.length ? `${m.regions.length} numbered region${m.regions.length === 1 ? '' : 's'}` : ''],
    ['Solar flux (SFI)', m.sfi ?? '—', '10.7 cm radio flux'],
    ['Solar wind', m.speed != null ? m.speed + ' km/s' : '—', m.speed == null ? '' : m.speed >= 600 ? 'Fast (normal ~400)' : m.speed >= 500 ? 'Elevated' : 'Normal'],
    ['Bz (IMF)', m.bz != null ? (m.bz > 0 ? '+' : '') + m.bz + ' nT' : '—', m.bz == null ? '' : m.bz <= -5 ? 'Southward: lets storms build' : m.bz < 0 ? 'Slightly southward' : 'Northward: shields Earth'],
    ['Flare odds (24 h)', m.pM != null ? `M ${m.pM}% · X ${m.pX}%` : '—', 'From the active regions']
  ];
  const topRegion = m.regions.slice().sort((a, b) => (b.px - a.px) || (b.pm - a.pm))[0];
  el.innerHTML = `
    ${hits.length ? `<section class="sw-banner sw-hit"><b>Your alerts</b><ul>${hits.map(h => `<li>${esc(h)}</li>`).join('')}</ul></section>` : ''}
    ${feed.length ? `<section class="sw-banner"><b>NOAA notices, last 24 h</b><ul>${feed.map(a => `<li>${esc(a.head)}${a.scale ? ' · ' + esc(a.scale) : ''} <span class="sw-muted">(${ago(a.t)})</span></li>`).join('')}</ul></section>` : ''}
    <div class="sw-scales">
      ${[['R', 'Radio blackouts', m.R, SCALE_TXT.meaningR], ['S', 'Solar radiation', m.S, SCALE_TXT.meaningS], ['G', 'Geomagnetic storms', m.G, SCALE_TXT.meaningG]].map(([k, n, v, mean]) => `
        <div class="card sw-scale"><div class="sw-badge sw-${lvlCls(v)}">${k}${v}</div><div><b>${n}</b><div class="sw-small">${esc(mean[v] || '')}</div></div></div>`).join('')}
    </div>
    <div class="grid two" style="margin-top:14px">
      <section class="card">
        <h2>The Sun right now</h2>
        <p class="sub">Earth-facing side (NASA SDO) and what's coming our way</p>
        <div class="sw-sunrow">
          <img class="sw-sun" src="${SUN_IMG}" alt="Latest image of the Sun from NASA's Solar Dynamics Observatory" loading="lazy" referrerpolicy="no-referrer" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'sw-sun sw-sun-fallback'}))">
          <div class="sw-tiles">${sunTiles.map(([k, v, d]) => `<div class="stat"><div class="k">${k}</div><div class="v" style="font-size:19px">${esc(v)}</div><div class="d">${esc(d)}</div></div>`).join('')}</div>
        </div>
        ${topRegion && (topRegion.pm || topRegion.px) ? `<p class="sw-small" style="margin:10px 0 0">Most likely to flare: region ${esc(topRegion.id)} at ${esc(topRegion.loc || '')} (${esc(topRegion.mag || '?')} magnetic class, M ${topRegion.pm}% / X ${topRegion.px}%).</p>` : ''}
      </section>
      <section class="card">
        <h2>Kp index</h2>
        <p class="sub">Past 24 h and NOAA's 3-day forecast, in 3-hour blocks (0 calm, 9 extreme)</p>
        ${kpBars(m)}
        ${fcTxt ? `<ul class="sw-fc">${fcTxt}</ul>` : ''}
      </section>
    </div>
    <div class="grid two" style="margin-top:14px">
      <section class="card">
        <div class="sw-head"><h2>GPS and navigation</h2>${chip(g.cls, g.lvl)}</div>
        <p class="sub">How space weather is affecting satellite positioning</p>
        <div class="sw-big">${esc(g.head)}</div>
        <p class="sw-small" style="margin:4px 0 10px">${esc(g.txt)}</p>
        <table class="mini">
          <tr><th>Factor</th><th>Now</th><th>Effect</th></tr>
          <tr><td>Geomagnetic (Kp)</td><td>${m.kpNow != null ? kpTxt(m.kpNow) : '—'}</td><td>${(m.kpNow ?? 0) >= 5 ? 'Uneven ionosphere, poorer corrections' : 'Little effect'}</td></tr>
          <tr><td>Radio blackout (R)</td><td>R${m.R}</td><td>${m.R >= 2 ? 'Extra signal delay on the day side' : 'Little effect'}</td></tr>
          <tr><td>Solar radiation (S)</td><td>S${m.S}</td><td>${m.S >= 2 ? 'Polar GPS and satellite upsets' : 'Little effect'}</td></tr>
        </table>
        <div class="sw-drone"><b>Drone check:</b> ${esc(g.drone.v)}. ${esc(g.drone.d)}</div>
      </section>
      <section class="card">
        <h2>Ham radio · HF bands</h2>
        <p class="sub">Estimated from solar flux, the K index and flare blackouts</p>
        <table class="mini">
          <tr><th>Band</th><th>Day</th><th>Night</th></tr>
          ${bd.map(b => `<tr><td><b>${b.band}</b></td><td>${chip(b.day === 'Good' ? 'good' : b.day === 'Fair' ? 'fair' : 'bad', b.day)}</td><td>${chip(b.night === 'Good' ? 'good' : b.night === 'Fair' ? 'fair' : 'bad', b.night)}</td></tr>`).join('')}
        </table>
        <div class="sw-tiles4">
          <div class="stat"><div class="k">SFI</div><div class="v" style="font-size:18px">${m.sfi ?? '—'}</div></div>
          <div class="stat"><div class="k">A / K index</div><div class="v" style="font-size:18px">${m.aIdx ?? '—'} / ${m.kpNow != null ? Math.round(m.kpNow) : '—'}</div></div>
          <div class="stat"><div class="k">Sunspots</div><div class="v" style="font-size:18px">${m.ssn ?? '—'}</div></div>
          <div class="stat"><div class="k">Noise (est.)</div><div class="v" style="font-size:18px">${noise(m.kpNow)}</div></div>
        </div>
        ${m.big && flareRank(m.big.cls) >= 300 ? `<p class="sw-small" style="margin:10px 0 0">The ${esc(m.big.cls)} flare at ${fmtTime(parseUTC(m.big.t))} may have caused a short fade on the sunlit side.</p>` : ''}
      </section>
    </div>
    ${au ? `
    <section class="card sw-aurora" style="margin-top:14px">
      <div class="sw-head"><h2>Aurora outlook for ${esc(st.loc.name)}</h2>${au.nights[0] && !au.nights[0].polar ? `<span class="sw-chip sw-night">Tonight: ${esc(au.nights[0].chance)}</span>` : ''}</div>
      <p class="sub" style="color:#b9c0d4">${esc(st.loc.name)} is at ${Math.abs(st.loc.lat).toFixed(1)}°${st.loc.lat < 0 ? 'S' : 'N'}, ${Math.abs(au.glat).toFixed(1)}° geomagnetic. ${au.need.eye <= 0.5 ? 'That is under the auroral oval, so any active night can show it.' : au.need.eye <= 5 ? 'Aurora shows up here on active nights.' : au.need.eye <= 7 ? 'It takes a decent storm to reach this far.' : 'It takes a severe storm to reach this far.'} Look ${au.dir}, away from city lights.</p>
      <div class="sw-anights">
        <div class="sw-atile">
          <div class="sw-small" style="color:#b9c0d4">Kp needed to see it here</div>
          <div class="sw-big" style="font-size:28px">${au.need.eye <= 0.5 ? 'Any' : au.need.eye > 9 ? '9+' : esc(kpNeedTxt(au.need.eye))}</div>
          ${au.need.eye > 9 ? '<div class="sw-small" style="color:#b9c0d4">Only the rarest, most extreme storms reach this far.</div>' : ''}
          <div class="sw-small" style="color:#b9c0d4">${au.need.eye > 0.5 ? `A camera facing ${au.south ? 'south' : 'north'} may catch it from about Kp ${esc(kpNeedTxt(au.need.cam))}. Overhead from Kp ${esc(kpNeedTxt(au.need.overhead))}.` : 'Overhead on most active nights.'}</div>
        </div>
        ${au.nights.map(n => n.polar ? `<div class="sw-atile"><b>${n.i === 0 ? 'Tonight' : 'Night ' + (n.i + 1)}</b><div class="sw-small" style="color:#b9c0d4">No darkness (midnight sun)</div></div>` : `
          <div class="sw-atile">
            <b>${n.i === 0 ? (n.start <= m.now ? 'Now (tonight)' : 'Tonight') : esc(fmtDay(new Date(n.start))) + ' night'}</b>
            <div class="sw-big" style="font-size:19px">${esc(n.chance)}</div>
            <div class="sw-small" style="color:#b9c0d4">Peak Kp ${n.kpMax != null ? kpTxt(n.kpMax) : '—'} · ${n.cloud != null ? n.cloud + '% cloud' : 'cloud check unavailable'}</div>
            <div class="sw-small" style="color:#b9c0d4">Dark ${fmtTime(new Date(n.start))}–${fmtTime(new Date(n.end))}</div>
          </div>`).join('')}
      </div>
      <p class="sw-small" style="color:#b9c0d4;margin:10px 0 0">Change the place with the search box to check a darker spot or a trip destination. Kp forecasts more than a day out are rough; storms can arrive hours early or late.</p>
    </section>` : ''}
    <section class="card" style="margin-top:14px">
      <h2>Alerts</h2>
      <p class="sub">${window.SkylinePush ? 'Shown at the top of this page, and sent to this iPhone as notifications when they happen.' : 'Shown at the top of this page when they happen. In the Skyline Weather iPhone app they also arrive as notifications.'}</p>
      ${pushRow()}
      <div class="sw-alerts">
        ${[['x', 'X-class flare', 'HF blackout possible within minutes'], ['g3', 'G3 storm or stronger', 'In progress or forecast in the next 3 days'], ['aurora', 'Aurora visible here', 'Forecast Kp reaches what this place needs'], ['gps', 'GPS degraded', 'Kp 6 or higher'], ['ten', '10 m band opens', 'High solar flux and a quiet field']]
          .map(([k, t, d]) => `<label class="sw-alert"><input type="checkbox" data-pref="${k}" ${st.prefs[k] ? 'checked' : ''}><span><b>${t}</b><span class="sw-small">${d}</span></span></label>`).join('')}
      </div>
    </section>
    <p class="foot">Space weather: NOAA Space Weather Prediction Center (Kp, NOAA scales, GOES X-ray flares, solar wind, 10.7 cm flux, active regions, alerts). Sun image: NASA SDO. Sunspot number is worked out from NOAA's region report (10 × regions + spots). HF band ratings, GPS effects and aurora visibility are rules of thumb, not official forecasts. Updated ${m.at ? ago(m.at) : '—'}.${st.err ? ' ' + esc(st.err) : ''}</p>`;
  wire();
}

function renderCard(){
  const el = $('solar-card'); if(!el) return;
  const m = model();
  if(!m){ el.innerHTML = `<h2>Solar weather</h2><p class="sub">${st.err ? esc(st.err) : 'Loading from NOAA…'}</p>`; return; }
  const g = gps(m), au = aurora(m), bd = bands(m);
  const t = au && au.nights[0];
  const best = bd.find(b => b.day === 'Good') || bd[1];
  const sunStatus = m.big && flareRank(m.big.cls) >= 300 ? ['fair', 'Active'] : m.big && flareRank(m.big.cls) >= 200 ? ['good', 'Moderate'] : ['good', 'Quiet'];
  el.innerHTML = `
    <div class="sw-head"><div><h2>Solar weather</h2><p class="sub" style="margin:0">Kp ${m.kpNow != null ? kpTxt(m.kpNow) : '—'} now${m.gMax > m.G ? ` · G${m.gMax} possible in the next 3 days` : ''}</p></div>
      <div style="display:flex;gap:6px">${chip(lvlCls(m.R), 'R' + m.R)}${chip(lvlCls(m.S), 'S' + m.S)}${chip(lvlCls(m.G), 'G' + m.G)}</div></div>
    <div class="sw-tiles" style="margin-top:12px">
      <div class="stat"><div class="k">Sun · ${sunStatus[1]}</div><div class="v" style="font-size:18px">${esc(m.big ? m.big.cls + ' flare' : (m.xnow || '—'))}</div><div class="d">${m.speed != null ? m.speed + ' km/s solar wind' : ''}</div></div>
      <div class="stat"><div class="k">GPS · ${esc(g.lvl)}</div><div class="v" style="font-size:18px">${esc(g.drone.v)}</div><div class="d">for drones</div></div>
      <div class="stat"><div class="k">HF radio</div><div class="v" style="font-size:18px">SFI ${m.sfi ?? '—'} · K ${m.kpNow != null ? Math.round(m.kpNow) : '—'}</div><div class="d">${esc(best.band)} best by day</div></div>
      <div class="stat"><div class="k">Aurora here</div><div class="v" style="font-size:18px">${t && !t.polar ? esc(t.chance) : '—'}</div><div class="d">${au ? 'Needs Kp ' + esc(kpNeedTxt(au.need.eye)) : ''}</div></div>
    </div>
    <div style="text-align:right;margin-top:8px"><a href="#solar" style="font-weight:600;text-decoration:none;display:inline-block;padding:10px 0">Open Solar Weather →</a></div>`;
}

// Notification controls, only in the iPhone app (native.js sets window.SkylinePush).
function pushRow(){
  const P = window.SkylinePush; if(!P) return '';
  const txt = {off: 'Notifications are off.', starting: 'Turning on notifications\u2026', on: `Notifications on for ${st.loc ? st.loc.name : 'this place'}.`, denied: P.message, error: P.message}[P.status] || '';
  const btn = P.status === 'on' || P.status === 'starting' ? '<button type="button" class="btn" id="sw-push-off">Turn off</button>' : '<button type="button" class="btn" id="sw-push-on">Turn on notifications</button>';
  return `<div class="sw-push"><span class="sw-small">${esc(txt)}</span>${btn}</div>`;
}
function render(){ renderCard(); if(isShown()) renderPage(); }
const isShown = () => location.hash === '#solar';

function wire(){
  const r = $('sw-retry'); if(r) r.onclick = () => refresh(true);
  document.querySelectorAll('#view-solar [data-pref]').forEach(cb => cb.onchange = () => {
    st.prefs[cb.dataset.pref] = cb.checked; store.set('wx-solar-alerts', st.prefs); renderPage();
    window.dispatchEvent(new CustomEvent('skyline:solar-prefs'));
  });
  const on = $('sw-push-on'); if(on) on.onclick = () => window.SkylinePush.enable();
  const off = $('sw-push-off'); if(off) off.onclick = () => window.SkylinePush.disable();
}

// ---------- styles ----------
const css = document.createElement('style');
css.textContent = `
:root{--sw-good-bg:#e3f3e1;--sw-good-fg:#1f5e1f;--sw-fair-bg:#fbeed2;--sw-fair-fg:#6b4600;--sw-bad-bg:#fde3e2;--sw-bad-fg:#9b221b}
@media (prefers-color-scheme: dark){:root{--sw-good-bg:#163a1c;--sw-good-fg:#8fdc8f;--sw-fair-bg:#3d2e0e;--sw-fair-fg:#f2c66b;--sw-bad-bg:#45191a;--sw-bad-fg:#f5a19c}}
.sw-chip{display:inline-block;font-size:12.5px;font-weight:700;padding:2px 9px;border-radius:999px;white-space:nowrap}
.sw-good{background:var(--sw-good-bg);color:var(--sw-good-fg)}.sw-fair{background:var(--sw-fair-bg);color:var(--sw-fair-fg)}.sw-bad{background:var(--sw-bad-bg);color:var(--sw-bad-fg)}
.sw-muted{color:var(--muted)}.sw-small{font-size:13px;color:var(--ink2)}
.sw-night{background:#26345c;color:#dfe4f5}
.sw-banner{background:var(--sw-fair-bg);color:var(--sw-fair-fg);border-radius:16px;padding:12px 16px;margin-bottom:14px}
.sw-banner ul{margin:4px 0 0;padding-left:18px}.sw-banner li{font-size:14px}
.sw-hit{background:var(--sw-bad-bg);color:var(--sw-bad-fg)}
.sw-scales{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}
@media (max-width:760px){.sw-scales{grid-template-columns:1fr;gap:8px}}
.sw-scale{display:flex;gap:14px;align-items:center;padding:12px 16px}
.sw-badge{flex:0 0 54px;height:54px;border-radius:14px;display:grid;place-items:center;font:600 23px Fraunces,Georgia,serif}
.sw-sunrow{display:flex;gap:16px;align-items:center;flex-wrap:wrap}
.sw-sun{flex:0 0 150px;width:150px;height:150px;border-radius:50%;object-fit:cover;background:#000}
.sw-sun-fallback{background:radial-gradient(circle,#ffd36b,#f29a1f 75%,#d86a12)}
@media (max-width:560px){.sw-sun{flex-basis:110px;width:110px;height:110px}}
.sw-tiles{flex:1 1 240px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.sw-tiles4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:12px}
@media (max-width:560px){.sw-tiles4{grid-template-columns:repeat(2,minmax(0,1fr))}}
.sw-bars{position:relative;height:190px;display:flex;align-items:flex-end;gap:2px;border-bottom:1px solid var(--line)}
.sw-bar{flex:1 1 0;border-radius:3px 3px 0 0;min-width:2px}
.sw-line{position:absolute;left:0;right:0;border-top:1px dashed;pointer-events:none}
.sw-line span{position:absolute;right:0;bottom:2px;font-size:11px;background:var(--panel);padding:0 4px}
.sw-days{position:relative;height:18px;font-size:12px;color:var(--muted);margin-top:4px}
.sw-days span{position:absolute;top:0}
.sw-fc{margin:10px 0 0;padding-left:18px;font-size:13px;color:var(--ink2)}
.sw-head{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}
.sw-head h2{margin:0}
.sw-big{font:600 21px Fraunces,Georgia,serif}
.sw-drone{margin-top:12px;background:var(--bg);border-radius:12px;padding:10px 12px;font-size:14px}
.sw-aurora{background:#101a33;color:#f0efec;border:0}
.sw-anights{display:grid;grid-template-columns:1.3fr repeat(3,minmax(0,1fr));gap:10px}
@media (max-width:760px){.sw-anights{grid-template-columns:1fr 1fr}}
.sw-atile{background:#1b2748;border-radius:12px;padding:12px 14px}
.sw-alerts{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}
.sw-alert{display:flex;gap:10px;align-items:flex-start;background:var(--bg);border-radius:12px;padding:10px 12px;min-height:44px;cursor:pointer}
.sw-alert input{width:20px;height:20px;margin:2px 0 0;accent-color:var(--cool);flex:0 0 20px}
.sw-alert b{display:block;font-size:14px}.sw-alert .sw-small{display:block}
.sw-push{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin:0 0 12px}
.sw-push .btn{min-height:44px}
`;
document.head.appendChild(css);

// ---------- hooks into the page ----------
window.addEventListener('skyline:update', e => {
  const d = e.detail || {};
  const moved = !st.loc || !d.location || st.loc.lat !== d.location.lat || st.loc.lon !== d.location.lon;
  st.loc = d.location || st.loc; st.units = d.units || st.units; st.tz = d.timezone || st.tz;
  st.utcOffset = d.forecast && d.forecast.utc_offset_seconds != null ? d.forecast.utc_offset_seconds : st.utcOffset;
  if(moved){ st.sky = null; loadSky().then(render); }
  if(Date.now() - st.last > REFRESH_MS) refresh(); else render();
});
const rb = $('refresh'); if(rb) rb.addEventListener('click', () => refresh(true));
setInterval(() => { if(document.visibilityState === 'visible' && Date.now() - st.last >= REFRESH_MS) refresh(); }, 60 * 1000);
document.addEventListener('visibilitychange', () => { if(document.visibilityState === 'visible' && Date.now() - st.last >= 2 * 60 * 1000) refresh(); });
window.addEventListener('hashchange', () => { if(isShown()) renderPage(); });
window.addEventListener('skyline:push-status', () => { if(isShown()) renderPage(); });

window.SolarWeather = { show: renderPage, refresh: () => refresh(true) };
render();
refresh();
})();
