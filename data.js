import { PRAYERS } from './content.js';
import { calculationKey, localParts, locationFor, shiftDay } from './core.js';

const pending = new Map();
const retryAt = new Map();
const scope = new URL('./', import.meta.url).pathname;

export function clearCalendarRetry() {
  for (const url of retryAt.keys()) {
    if (url.startsWith('https://api.aladhan.com/')) retryAt.delete(url);
  }
}

async function fetchJSON(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(10_000), credentials: 'omit', referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const json = await response.json();
  if (json.code !== 200) throw new Error('Unexpected response');
  return json.data;
}

async function openCache(kind) {
  try {
    return await globalThis.caches?.open('dhakkirni-data-v1:' + scope + ':' + kind);
  } catch {
    return null;
  }
}

async function cached(url, kind, limit, fetchValue) {
  const cache = await openCache(kind);
  try {
    const hit = await cache?.match(url);
    if (hit) return await hit.json();
  } catch {
    // Private browsing or full storage can leave the network usable.
  }
  if (pending.has(url)) return pending.get(url);
  if ((retryAt.get(url) ?? 0) > Date.now()) throw new Error('Retry cooldown');
  const request = (async () => {
    try {
      const value = await fetchValue();
      try {
        if (cache) {
          await cache.put(url, new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } }));
          const keys = await cache.keys();
          await Promise.all(keys.slice(0, Math.max(0, keys.length - limit)).map(key => cache.delete(key)));
        }
      } catch {
        // Failed offline storage must not hide a successful network response.
      }
      return value;
    } catch (error) {
      if (retryAt.size > 80) retryAt.clear();
      retryAt.set(url, Date.now() + (kind === 'calendar' ? 45_000 : 1_000));
      throw error;
    } finally {
      pending.delete(url);
    }
  })();
  pending.set(url, request);
  return request;
}

function calendarURL(settings, month) {
  const place = locationFor(settings);
  const [year, number] = month.split('-');
  const url = new URL('https://api.aladhan.com/v1/calendar/' + year + '/' + Number(number));
  url.searchParams.set('latitude', String(place.lat));
  url.searchParams.set('longitude', String(place.lon));
  url.searchParams.set('iso8601', 'true');
  url.searchParams.set('school', String(settings.school));
  if (place.zone) url.searchParams.set('timezonestring', place.zone);
  if (settings.method) url.searchParams.set('method', String(settings.method));
  return url.href;
}

export function parseCalendar(rows, month) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('Empty calendar');
  const zone = rows[0].meta?.timezone;
  if (typeof zone !== 'string' || !zone) throw new Error('Missing time zone');
  localParts(Date.now(), zone);
  const days = {};
  for (const row of rows) {
    const [day, mon, year] = String(row.date?.gregorian?.date ?? '').split('-');
    const date = year + '-' + mon + '-' + day;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.slice(0, 7) !== month || days[date]) {
      throw new Error('Invalid calendar date');
    }
    const timings = {};
    for (const key of Object.keys(PRAYERS)) {
      const iso = row.timings?.[key];
      if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:Z|[+-]\d{2}:\d{2})$/.test(iso)) {
        throw new Error('Invalid time for ' + key);
      }
      const at = Date.parse(iso);
      if (!Number.isFinite(at)) throw new Error('Invalid timestamp');
      timings[key] = { at, clock: iso.slice(11, 16) };
    }
    const h = row.date.hijri ?? {};
    const hijri = +h.day >= 1 && +h.day <= 30 && +h.month?.number >= 1 && +h.month?.number <= 12
      ? { day: +h.day, month: +h.month.number, name: String(h.month.ar ?? ''), year: +h.year } : null;
    days[date] = { timings, hijri };
  }
  const method = rows[0].meta?.method;
  return { zone, days, method: String(method?.name ?? ''), methodId: Number(method?.id) };
}

async function monthly(settings, month) {
  const url = calendarURL(settings, month);
  return cached(url, 'calendar', 16, async () => parseCalendar(await fetchJSON(url), month));
}

export async function loadCalendar(settings, now = Date.now(), knownZone) {
  const place = locationFor(settings);
  const provisionalDay = localParts(now, place.zone ?? knownZone).day;
  const initialMonth = provisionalDay.slice(0, 7);
  const first = await monthly(settings, initialMonth);
  const day = localParts(now, first.zone).day;
  const actualMonth = day.slice(0, 7);
  const main = actualMonth === initialMonth ? first : await monthly(settings, actualMonth);
  if (!main.days[day]) throw new Error('Current day missing');
  const nearby = new Set([shiftDay(day, -1).slice(0, 7), shiftDay(day, 1).slice(0, 7)]);
  nearby.delete(actualMonth);
  const adjacent = await Promise.allSettled([...nearby].map(month =>
    month === initialMonth ? first : monthly(settings, month)));
  const days = { ...main.days };
  for (const neighbor of adjacent) {
    if (neighbor.status === 'fulfilled' && neighbor.value.zone === main.zone) Object.assign(days, neighbor.value.days);
  }
  return { ...main, days, place, key: calculationKey(settings) };
}

export async function loadQuranPage(page) {
  if (!Number.isInteger(page) || page < 1 || page > 604) throw new RangeError('Invalid page');
  const url = 'https://api.alquran.cloud/v1/page/' + page + '/quran-uthmani';
  return cached(url, 'quran', 604, async () => {
    const result = await fetchJSON(url);
    if (!Array.isArray(result?.ayahs) || !result.ayahs.length || result.number !== page || result.edition?.identifier !== 'quran-uthmani') {
      throw new Error('Invalid Quran page');
    }
    return result.ayahs.map(ayah => {
      if (!Number.isInteger(ayah.numberInSurah) || ayah.page !== page || typeof ayah.text !== 'string' || typeof ayah.surah?.name !== 'string') {
        throw new Error('Invalid ayah');
      }
      return { surah: ayah.surah.name, text: ayah.text, number: ayah.numberInSurah };
    });
  });
}
