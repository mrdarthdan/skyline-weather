// skyline-alerts: solar weather push notifications for the Skyline Weather iPhone app.
//
//   POST /register   {token, env, lat, lon, place, tz, prefs}   called by the app (native.js)
//   POST /unregister {token}
//   POST /tick       header x-skyline-key                       called by pg_cron every 10 minutes
//
// The tick reads NOAA SWPC once, then for each registered phone checks the alerts that person
// turned on (X-class flare, G3+ storm, aurora visible from their place, GPS degraded, 10 m open)
// and sends an APNs notification the first time each event happens. Aurora uses the phone's own
// location: its geomagnetic latitude sets the Kp needed, and only dark hours there count.
//
// Edge Function secrets: APNS_KEY_P8 (the .p8 file's text) and APNS_KEY_ID, entered in the
// Supabase dashboard. APNS_TEAM_ID and APNS_BUNDLE_ID default to Crowder's team and
// com.crowder.skylineweather. The tick key lives in the vault (skyline_alerts_tick_key): the cron
// job sends it and this function reads it back with public.skyline_tick_key() (service role only).
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const SW = "https://services.swpc.noaa.gov";
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...CORS } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const path = new URL(req.url).pathname.replace(/\/+$/, "").split("/").pop();
  try {
    if (path === "register") return await register(await req.json());
    if (path === "unregister") return await unregister(await req.json());
    if (path === "tick") {
      const { data: key } = await db.rpc("skyline_tick_key");
      if (!key || req.headers.get("x-skyline-key") !== key) return json({ error: "forbidden" }, 403);
      return json(await tick());
    }
    return json({ error: "unknown route" }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: String(e?.message || e) }, 500);
  }
});

// ---------- registration ----------
const PREF_KEYS = ["x", "g3", "aurora", "gps", "ten"];
async function register(b: any) {
  const token = String(b?.token || "");
  if (!/^[0-9a-f]{64,200}$/i.test(token)) return json({ error: "bad token" }, 400);
  const lat = Number(b.lat), lon = Number(b.lon);
  if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return json({ error: "bad location" }, 400);
  const prefs: Record<string, boolean> = {};
  for (const k of PREF_KEYS) prefs[k] = !!(b.prefs && b.prefs[k]);
  const row = {
    token: token.toLowerCase(),
    env: b.env === "sandbox" ? "sandbox" : "production",
    lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100, // ~1 km is plenty
    place: String(b.place || "").slice(0, 80), tz: String(b.tz || "").slice(0, 60),
    prefs, updated_at: new Date().toISOString(),
  };
  const { error } = await db.from("skyline_push_devices").upsert(row, { onConflict: "token" });
  if (error) throw error;
  return json({ ok: true });
}
async function unregister(b: any) {
  const token = String(b?.token || "").toLowerCase();
  if (!/^[0-9a-f]{64,200}$/.test(token)) return json({ error: "bad token" }, 400);
  await db.from("skyline_push_devices").delete().eq("token", token);
  return json({ ok: true });
}

// ---------- NOAA ----------
async function getJSON(url: string) {
  const r = await fetch(url, { headers: { "user-agent": "SkylineWeather/1.0 (solar alerts)" } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}
const parseUTC = (s: string) => new Date(/Z$|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(" ", "T") + "Z").getTime();
async function noaa() {
  const [kp, scales, flares, f107] = await Promise.all([
    getJSON(SW + "/products/noaa-planetary-k-index-forecast.json"),
    getJSON(SW + "/products/noaa-scales.json"),
    getJSON(SW + "/json/goes/primary/xray-flares-7-day.json"),
    getJSON(SW + "/json/f107_cm_flux.json"),
  ]);
  const blocks = (kp as any[]).map((e) => ({ t: parseUTC(e.time_tag), kp: +e.kp, obs: e.observed !== "predicted" }));
  const past = blocks.filter((b) => b.obs);
  const kpNow = past.length ? past[past.length - 1].kp : 0;
  const sc = (o: any, k: string) => (o && o[k] && o[k].Scale != null && o[k].Scale !== "" ? +o[k].Scale : null);
  const gNow = sc((scales as any)["0"], "G") ?? 0;
  const gFc = ["1", "2", "3"].map((k) => ({ date: (scales as any)[k]?.DateStamp, g: sc((scales as any)[k], "G") ?? 0 }));
  const gMax = Math.max(gNow, ...gFc.map((f) => f.g));
  const gMaxDay = gNow >= gMax ? "now" : (gFc.find((f) => f.g === gMax)?.date || "");
  const xFlares = (flares as any[]).filter((f) => /^X/.test(f.max_class || "")).map((f) => ({ cls: f.max_class, t: parseUTC(f.max_time || f.begin_time) }));
  const sfi = f107 && (f107 as any[])[0] ? Math.round(+(f107 as any[])[0].flux) : null;
  return { blocks, kpNow, gNow, gMax, gMaxDay, xFlares, sfi };
}

// ---------- geometry ----------
const R = Math.PI / 180;
function geomagLat(lat: number, lon: number) {
  const PL = 80.8, PLON = -72.8; // IGRF-14 dipole pole, 2025
  const s = Math.sin(lat * R) * Math.sin(PL * R) + Math.cos(lat * R) * Math.cos(PL * R) * Math.cos((lon - PLON) * R);
  return Math.asin(Math.max(-1, Math.min(1, s))) / R;
}
const kpNeeded = (glat: number) => Math.max(0, (62 - Math.abs(glat)) / 2.4); // same rule as the app
// Sun altitude in degrees (NOAA's simplified solar position).
function sunAlt(t: number, lat: number, lon: number) {
  const d = t / 864e5 + 2440587.5 - 2451545.0;
  const g = (357.529 + 0.98560028 * d) * R, q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * R, e = (23.439 - 0.00000036 * d) * R;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
  const ha = ((gmst * 15 + lon) * R) - ra;
  return Math.asin(Math.sin(lat * R) * Math.sin(dec) + Math.cos(lat * R) * Math.cos(dec) * Math.cos(ha)) / R;
}
const localDate = (t: number, tz: string) => {
  try { return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "UTC" }).format(new Date(t)); }
  catch { return new Date(t).toISOString().slice(0, 10); }
};
const localTime = (t: number, tz: string) => {
  try { return new Intl.DateTimeFormat("en-US", { timeZone: tz || "UTC", hour: "numeric", minute: "2-digit" }).format(new Date(t)); }
  catch { return new Date(t).toISOString().slice(11, 16) + " UTC"; }
};
const kpTxt = (k: number) => (Math.round(k * 3) / 3).toFixed(k % 1 ? 1 : 0).replace(/\.0$/, "");

// ---------- the check ----------
type Alert = { key: string; type: string; title: string; body: string };
function alertsFor(dev: any, n: Awaited<ReturnType<typeof noaa>>, now: number): Alert[] {
  const p = dev.prefs || {}, tz = dev.tz || "UTC", out: Alert[] = [];
  const place = dev.place || "your location";
  if (p.x) {
    const f = n.xFlares.filter((f) => now - f.t < 2 * 3600e3).sort((a, b) => b.t - a.t)[0];
    if (f) out.push({ type: "x", key: `${f.cls}@${f.t}`, title: `X-class solar flare: ${f.cls}`,
      body: `Peaked at ${localTime(f.t, tz)}. HF radio on the sunlit side of Earth may black out for a while.` });
  }
  if (p.g3 && n.gMax >= 3) {
    out.push({ type: "g3", key: `G${n.gMax}@${n.gMaxDay}`, title: n.gNow >= 3 ? `G${n.gNow} geomagnetic storm in progress` : `G${n.gMax} geomagnetic storm forecast`,
      body: n.gNow >= 3 ? `Expect GPS errors, HF fading and aurora far from the poles.` : `NOAA expects a G${n.gMax} storm ${n.gMaxDay ? "on " + n.gMaxDay : "in the next 3 days"}. Open Skyline Weather for the aurora outlook.` });
  }
  if (p.aurora) {
    // Next 36 hours of Kp blocks that fall in astronomical darkness at this place.
    const need = kpNeeded(geomagLat(dev.lat, dev.lon));
    const dark = n.blocks.filter((b) => b.t + 3 * 3600e3 > now && b.t < now + 36 * 3600e3 && sunAlt(b.t + 1.5 * 3600e3, dev.lat, dev.lon) < -12);
    const hit = dark.filter((b) => b.kp >= need).sort((a, b) => b.kp - a.kp)[0];
    if (hit) {
      const night = localDate(hit.t - 12 * 3600e3, tz); // the evening this night starts on
      out.push({ type: "aurora", key: night, title: `Aurora possible from ${place}`,
        body: `Kp ${kpTxt(hit.kp)} is forecast around ${localTime(hit.t + 1.5 * 3600e3, tz)} (needs about ${kpTxt(Math.ceil(need * 3) / 3)} there). Look ${dev.lat < 0 ? "south" : "north"}, away from city lights, and check the clouds.` });
    }
  }
  if (p.gps && n.kpNow >= 6) {
    out.push({ type: "gps", key: localDate(now, tz), title: `GPS degraded: Kp ${kpTxt(n.kpNow)}`,
      body: "Expect extra position error. Drone pilots: keep a wide return-to-home margin. RTK fixes may be slow." });
  }
  if (p.ten && (n.sfi ?? 0) >= 150 && n.kpNow <= 3) {
    // Only during the place's morning, so it arrives in time to use.
    const hour = +new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(new Date(now));
    if (hour >= 7 && hour <= 11) out.push({ type: "ten", key: localDate(now, tz), title: "10 m looks open today",
      body: `Solar flux ${n.sfi} with a quiet field (Kp ${kpTxt(n.kpNow)}). Good day for the high bands.` });
  }
  return out;
}

async function tick() {
  const apns = apnsConfig();
  const { data: devices, error } = await db.from("skyline_push_devices").select("*");
  if (error) throw error;
  if (!devices?.length) return { devices: 0, sent: 0 };
  const n = await noaa(), now = Date.now();
  let sent = 0, removed = 0;
  const failures: string[] = [];
  for (const dev of devices) {
    const due = alertsFor(dev, n, now).filter((a) => (dev.last_sent || {})[a.type] !== a.key);
    if (!due.length) continue;
    if (!apns) { failures.push("APNs secrets are not set"); break; }
    const last = { ...(dev.last_sent || {}) };
    for (const a of due) {
      const r = await sendPush(apns, dev.token, dev.env, a);
      if (r.ok) { sent++; last[a.type] = a.key; }
      else if (r.gone) { await db.from("skyline_push_devices").delete().eq("token", dev.token); removed++; break; }
      else failures.push(`${a.type}: ${r.reason}`);
    }
    await db.from("skyline_push_devices").update({ last_sent: last }).eq("token", dev.token);
  }
  return { devices: devices.length, sent, removed, kpNow: n.kpNow, gMax: n.gMax, failures: failures.slice(0, 5) };
}

// ---------- APNs ----------
type Apns = { key: CryptoKey; keyId: string; teamId: string; topic: string };
let apnsKey: CryptoKey | null = null;
function apnsConfig(): (Omit<Apns, "key"> & { pem: string }) | null {
  const pem = Deno.env.get("APNS_KEY_P8"), keyId = Deno.env.get("APNS_KEY_ID"), teamId = Deno.env.get("APNS_TEAM_ID") || "GMPMR5FAV6";
  const topic = Deno.env.get("APNS_BUNDLE_ID") || "com.crowder.skylineweather";
  return pem && keyId && teamId ? { pem, keyId, teamId, topic } : null;
}
const b64url = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf as ArrayBuffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
let jwtCache: { jwt: string; at: number } | null = null;
async function apnsJwt(c: NonNullable<ReturnType<typeof apnsConfig>>) {
  if (jwtCache && Date.now() - jwtCache.at < 40 * 60e3) return jwtCache.jwt; // Apple wants 20-60 min reuse
  if (!apnsKey) {
    const der = Uint8Array.from(atob(c.pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")), (ch) => ch.charCodeAt(0));
    apnsKey = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  }
  const enc = new TextEncoder();
  const head = b64url(enc.encode(JSON.stringify({ alg: "ES256", kid: c.keyId })));
  const body = b64url(enc.encode(JSON.stringify({ iss: c.teamId, iat: Math.floor(Date.now() / 1000) })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, apnsKey, enc.encode(`${head}.${body}`));
  jwtCache = { jwt: `${head}.${body}.${b64url(sig)}`, at: Date.now() };
  return jwtCache.jwt;
}
async function sendPush(c: NonNullable<ReturnType<typeof apnsConfig>>, token: string, env: string, a: Alert) {
  const host = env === "sandbox" ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com";
  const r = await fetch(`${host}/3/device/${token}`, {
    method: "POST",
    headers: {
      authorization: `bearer ${await apnsJwt(c)}`,
      "apns-topic": c.topic, "apns-push-type": "alert", "apns-priority": "10",
      "apns-collapse-id": `skyline-${a.type}`, "content-type": "application/json",
    },
    body: JSON.stringify({ aps: { alert: { title: a.title, body: a.body }, sound: "default", "thread-id": "solar" }, link: "skylineweather://solar" }),
  });
  if (r.ok) return { ok: true };
  let reason = `HTTP ${r.status}`;
  try { reason = (await r.json()).reason || reason; } catch { /* empty body */ }
  return { ok: false, gone: r.status === 410 || reason === "BadDeviceToken" || reason === "Unregistered", reason };
}
