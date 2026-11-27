import { CalculationMethod, CalculationParameters, Coordinates, HighLatitudeRule, Madhab, PolarCircleResolution, PrayerTimes, tzLookup } from './vendor/prayer.mjs';
import { METHODS, PRAYERS } from './content.js';
import { calculationKey, localParts, locationFor, shiftDay } from './core.js';

const hijriFormatter = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', {
  timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric',
});
const months = ['محرّم', 'صفر', 'ربيع الأول', 'ربيع الآخر', 'جمادى الأولى', 'جمادى الآخرة',
  'رجب', 'شعبان', 'رمضان', 'شوّال', 'ذو القعدة', 'ذو الحجة'];
const presets = {
  2: CalculationMethod.NorthAmerica, 3: CalculationMethod.MuslimWorldLeague,
  4: CalculationMethod.UmmAlQura, 5: CalculationMethod.Egyptian,
  8: () => new CalculationParameters('Gulf', 19.5, 0, 90),
  9: CalculationMethod.Kuwait, 10: CalculationMethod.Qatar, 16: CalculationMethod.Dubai,
  23: () => new CalculationParameters('Jordan', 18, 18),
};
let quranRequest;
let resolvedPlace;
let resolvedKey;

function hijriDate(date) {
  const values = Object.fromEntries(hijriFormatter.formatToParts(Date.parse(date + 'T12:00:00Z'))
    .map(({ type, value }) => [type, value]));
  return { day: +values.day, month: +values.month, year: +values.year, name: months[values.month - 1] };
}

function inferMethod(zone) {
  const regions = { 'Africa/Cairo': 5, 'Asia/Riyadh': 4, 'Asia/Kuwait': 9,
    'Asia/Qatar': 10, 'Asia/Dubai': 16, 'Asia/Amman': 23, 'Asia/Bahrain': 8 };
  return regions[zone] ?? (zone.startsWith('America/') ? 2 : 3);
}

export function offlinePlace(settings) {
  const key = calculationKey(settings);
  if (key === resolvedKey) return resolvedPlace;
  const place = locationFor(settings);
  let zone = place.zone;
  if (!zone) {
    try {
      zone = tzLookup(place.lat, place.lon);
      localParts(Date.now(), zone);
    } catch {
      zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    }
  }
  const method = settings.method || inferMethod(zone);
  resolvedPlace = { ...place, zone, method, key };
  resolvedKey = key;
  return resolvedPlace;
}

export function localDayTimings(date, place, school) {
  const [year, month, day] = date.split('-').map(Number);
  const civilDate = new Date(year, month - 1, day, 12);
  const coordinates = new Coordinates(place.lat, place.lon);
  const parameters = (presets[place.method] ?? CalculationMethod.MuslimWorldLeague)();
  const hijri = hijriDate(date);
  if (place.method === 4 && hijri.month === 9) parameters.ishaInterval = 120;
  parameters.madhab = school === 1 ? Madhab.Hanafi : Madhab.Shafi;
  parameters.highLatitudeRule = HighLatitudeRule.recommended(coordinates);
  parameters.polarCircleResolution = PolarCircleResolution.AqrabYaum;
  const prayers = new PrayerTimes(coordinates, civilDate, parameters);
  const timings = {};
  for (const key of Object.keys(PRAYERS)) {
    const at = prayers[key.toLowerCase()].getTime();
    if (!Number.isFinite(at)) throw new Error('Could not calculate ' + key);
    const { minute } = localParts(at, place.zone);
    const clock = String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
    timings[key] = { at, clock };
  }
  return { timings, hijri };
}

export async function loadCalendar(settings, now = Date.now()) {
  const place = offlinePlace(settings);
  const date = localParts(now, place.zone).day;
  const days = {};
  for (const offset of [-1, 0, 1]) {
    const day = shiftDay(date, offset);
    days[day] = localDayTimings(day, place, settings.school);
  }
  return { place, zone: place.zone, days, key: place.key, methodId: place.method, method: METHODS[place.method] };
}

export async function loadQuranPage(page) {
  if (!Number.isInteger(page) || page < 1 || page > 604) throw new RangeError('Invalid page');
  if (!quranRequest) {
    quranRequest = fetch(new URL('./assets/quran-uthmani.json', import.meta.url), { credentials: 'same-origin' })
      .then(response => {
        if (!response.ok) throw new Error('Quran file unavailable');
        return response.json();
      })
      .then(data => {
        if (data.pages?.length !== 604) throw new Error('Quran data invalid');
        return data;
      })
      .catch(error => { quranRequest = undefined; throw error; });
  }
  const data = await quranRequest;
  return data.pages[page - 1].map(([surah, number, text]) => ({ surah: data.surahs[surah], number, text }));
}
