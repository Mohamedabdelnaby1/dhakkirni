import { ADHAN_PRAYERS, AZKAR, CITIES, DHIKRS, LEGACY_CITIES, METHODS, PRAYERS, TASBIH } from './content.js';

export const TOTAL_PAGES = 604;
export const INTERVALS = [2, 5, 7, 10, 15, 20, 30, 60, 120];
export const READING_SIZES = [1, 2, 3, 5, 10];
export const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const formatters = new Map();
const count = (value, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(value) ? Math.min(max, Math.max(0, value)) : 0;
const choice = (value, options, fallback) => options.includes(value) ? value : fallback;
const dateValue = value => typeof value === 'string' && DATE.test(value) ? value : '';

export function localParts(time, zone) {
  const key = zone ?? '';
  if (!formatters.has(key)) {
    formatters.set(key, new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }));
  }
  const parts = Object.fromEntries(formatters.get(key).formatToParts(time).map(({ type, value }) => [type, value]));
  return { day: parts.year + '-' + parts.month + '-' + parts.day, minute: +parts.hour * 60 + +parts.minute };
}

export function shiftDay(day, by) {
  return new Date(Date.parse(day + 'T00:00:00Z') + by * DAY).toISOString().slice(0, 10);
}

export function minuteOf(clock) {
  return CLOCK.test(clock) ? 60 * Number(clock.slice(0, 2)) + Number(clock.slice(3)) : null;
}

export function gpsLocation(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat: +lat.toFixed(3), lon: +lon.toFixed(3) };
}

export function locationFor(settings) {
  const city = CITIES.find(item => item.id === settings.city) ?? CITIES[0];
  return settings.gps ? { ...settings.gps, label: 'موقعي' } : city;
}

export function calculationKey(settings) {
  const { lat, lon, zone } = locationFor(settings);
  return [lat, lon, zone ?? '', settings.method, settings.school].join('|');
}

export function qiblaBearing(lat, lon) {
  const rad = Math.PI / 180;
  const latitude = lat * rad;
  const kaaba = 21.4225 * rad;
  const delta = (39.8262 - lon) * rad;
  const x = Math.cos(latitude) * Math.sin(kaaba) - Math.sin(latitude) * Math.cos(kaaba) * Math.cos(delta);
  const y = Math.sin(delta) * Math.cos(kaaba);
  if (Math.hypot(x, y) < 0.00005) return null;
  return (Math.atan2(y, x) / rad + 360) % 360;
}

const ENABLED = [
  'adhanEnabled', 'prayerNotice', 'salawatEnabled', 'prePrayerEnabled', 'wirdRemindEnabled',
  'azkarRemindEnabled', 'fastingEnabled', 'kahfEnabled', 'mulkEnabled', 'sleepModeEnabled',
];

export function normalizeSettings(raw = {}) {
  raw ??= {};
  const settings = Object.fromEntries(ENABLED.map(key => [key, raw[key] !== false]));
  return {
    ...settings,
    city: choice(raw.city, CITIES.map(city => city.id), 'cairo'),
    gps: gpsLocation(raw.gps?.lat, raw.gps?.lon),
    method: choice(raw.method, Object.keys(METHODS).map(Number), 0),
    school: raw.school === 1 ? 1 : 0,
    theme: choice(raw.theme, ['green', 'night', 'brown', 'rose'], 'green'),
    salawatInterval: choice(raw.salawatInterval, INTERVALS, 7),
    adhanVolume: Number.isFinite(raw.adhanVolume) ? Math.max(0, Math.min(1, raw.adhanVolume)) : 0.9,
    adhanPrayers: Array.isArray(raw.adhanPrayers) ? ADHAN_PRAYERS.filter(key => raw.adhanPrayers.includes(key)) : ADHAN_PRAYERS,
    sleepStart: CLOCK.test(raw.sleepStart) ? raw.sleepStart : '23:00',
    sleepEnd: CLOCK.test(raw.sleepEnd) ? raw.sleepEnd : '05:00',
    wirdRemindEnd: choice(raw.wirdRemindEnd, ['11:00', '20:00', '23:00'], '11:00'),
  };
}

export function normalizeState(raw = {}, keepDelivery = true) {
  raw ??= {};
  const currentPage = Math.max(1, count(raw.wird?.currentPage, TOTAL_PAGES + 1));
  const azkar = {};
  for (const [key, entries] of Object.entries(raw.azkar ?? {}).slice(-25)) {
    if (!/^(morning|evening|afterPrayer):\d{4}-\d{2}-\d{2}(?::(?:Fajr|Dhuhr|Asr|Maghrib|Isha|manual))?$/.test(key)) continue;
    azkar[key] = Array.from({ length: 10 }, (_, index) => count(entries?.[index], 100));
  }
  const sent = {};
  if (keepDelivery) {
    for (const [key, value] of Object.entries(raw.sent ?? {}).slice(-250)) {
      if (/^[\w:.-]{1,95}$/.test(key) && Number.isSafeInteger(value) && value > 0) sent[key] = value;
    }
  }
  return {
    settings: normalizeSettings(raw.settings ?? {}),
    wird: {
      currentPage, perDay: choice(raw.wird?.perDay, READING_SIZES, 2),
      doneDays: count(raw.wird?.doneDays, TOTAL_PAGES), lastDoneDate: dateValue(raw.wird?.lastDoneDate),
    },
    tasbih: TASBIH.map((_, index) => count(raw.tasbih?.[index])),
    azkar,
    manual: {
      day: dateValue(raw.manual?.day), index: count(raw.manual?.index) % DHIKRS.length,
      counts: DHIKRS.map((_, index) => count(raw.manual?.counts?.[index])),
    },
    automatic: {
      day: dateValue(raw.automatic?.day), count: count(raw.automatic?.count),
      index: count(raw.automatic?.index) % DHIKRS.length,
    },
    legacyReminder: {
      day: dateValue(raw.legacyReminder?.day), count: count(raw.legacyReminder?.count),
    },
    nextDhikrAt: keepDelivery ? count(raw.nextDhikrAt) : 0,
    snoozedUntil: keepDelivery ? count(raw.snoozedUntil) : 0,
    pausedUntil: keepDelivery ? count(raw.pausedUntil) : 0,
    sent,
  };
}

function legacyDay(value) {
  if (dateValue(value)) return value;
  const parsed = Date.parse(value ?? '');
  return Number.isFinite(parsed) ? localParts(parsed).day : '';
}

export function migrateLegacy(old, time = Date.now()) {
  const today = localParts(time).day;
  const settings = { ...old, city: LEGACY_CITIES[old.city] ?? String(old.city ?? '').toLowerCase() };
  settings.gps = old.useCoords ? gpsLocation(old.lat, old.lon) : null;
  const azkar = {};
  for (const [key, items] of Object.entries(AZKAR)) {
    if (!old.azkarState?.[key]) continue;
    azkar[key + ':' + today + (key === 'afterPrayer' ? ':manual' : '')] =
      items.map(({ count }, index) => count - (old.azkarState[key][index] ?? count));
  }
  return normalizeState({
    settings, wird: { ...old.wird, lastDoneDate: legacyDay(old.wird?.lastDoneDate) },
    tasbih: TASBIH.map((_, index) => old.tasbih?.['c' + (index + 1)]),
    azkar, pausedUntil: old.pausedUntil, snoozedUntil: old.wirdSnoozedUntil,
    manual: { day: legacyDay(old.manual?.date), index: old.manual?.index, counts: DHIKRS.map(({ key }) => old.manual?.counts?.[key]) },
    automatic: { index: old.dhikrIndex },
    legacyReminder: { day: legacyDay(old.salawatDate), count: old.salawatCount },
  });
}

export function readingRange(wird) {
  return [wird.currentPage, Math.min(TOTAL_PAGES, wird.currentPage + wird.perDay - 1)];
}

export function reduceState(state, action, time) {
  const today = localParts(time).day;
  switch (action.type) {
    case 'settings': {
      const before = state.settings;
      state.settings = normalizeSettings({ ...before, ...action.patch });
      if (before.salawatEnabled !== state.settings.salawatEnabled || before.salawatInterval !== state.settings.salawatInterval) {
        state.nextDhikrAt = time + state.settings.salawatInterval * MINUTE;
      }
      break;
    }
    case 'manual': {
      if (state.manual.day !== today) state.manual = { day: today, index: 0, counts: DHIKRS.map(() => 0) };
      const index = action.salawat ? 0 : state.manual.index;
      state.manual.counts[index] = count(state.manual.counts[index] + 1);
      if (!action.salawat) state.manual.index = (index + 1) % DHIKRS.length;
      break;
    }
    case 'tasbih':
      if (Number.isInteger(action.index) && TASBIH[action.index]) {
        state.tasbih[action.index] = count(state.tasbih[action.index] + 1);
      }
      break;
    case 'resetTasbih': state.tasbih = TASBIH.map(() => 0); break;
    case 'azkar':
    case 'resetAzkar': {
      if (!/^(morning|evening|afterPrayer):\d{4}-\d{2}-\d{2}(?::(?:Fajr|Dhuhr|Asr|Maghrib|Isha|manual))?$/.test(action.scope)) break;
      if (action.type === 'resetAzkar') {
        delete state.azkar[action.scope];
      } else if (Number.isInteger(action.index)) {
        const item = AZKAR[action.scope.split(':')[0]][action.index];
        if (item) {
          const group = state.azkar[action.scope] ??= [];
          group[action.index] = Math.min(item.count, (group[action.index] ?? 0) + 1);
        }
      }
      break;
    }
    case 'readingSize':
      state.wird.perDay = choice(action.value, READING_SIZES, state.wird.perDay);
      break;
    case 'finishWird': {
      const [start, end] = readingRange(state.wird);
      if (action.day === today && action.start === start && action.end === end &&
          start <= TOTAL_PAGES && state.wird.lastDoneDate !== today) {
        state.wird = { ...state.wird, currentPage: end + 1, doneDays: state.wird.doneDays + 1, lastDoneDate: today };
        state.snoozedUntil = 0;
      }
      break;
    }
    case 'resetWird':
      state.wird = { ...state.wird, currentPage: 1, doneDays: 0, lastDoneDate: '' };
      state.snoozedUntil = 0;
      break;
    case 'pause':
      state.pausedUntil = Number.isSafeInteger(action.until) && action.until > time && action.until < time + 2 * DAY ? action.until : 0;
      break;
    case 'snoozeWird':
      if (action.day === today && state.wird.lastDoneDate !== today) state.snoozedUntil = time + 60 * MINUTE;
      break;
    case 'import': {
      const imported = normalizeState(action.state, false);
      return { ...imported, sent: state.sent, nextDhikrAt: time + imported.settings.salawatInterval * MINUTE };
    }
    default: break;
  }
  return state;
}

export function inQuietHours(settings, time, zone) {
  const { minute } = localParts(time, zone);
  const start = minuteOf(settings.sleepStart);
  const end = minuteOf(settings.sleepEnd);
  if (!settings.sleepModeEnabled || start === end) return false;
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

export function nextPrayer(calendar, time) {
  if (!calendar) return null;
  const today = localParts(time, calendar.zone).day;
  for (const date of [today, shiftDay(today, 1)]) {
    const timings = calendar.days[date]?.timings;
    if (!timings) return null;
    const next = ADHAN_PRAYERS.filter(key => timings[key].at > time)
      .sort((a, b) => timings[a].at - timings[b].at)[0];
    if (next) return { key: next, date, ...timings[next] };
  }
  return null;
}

function hijriOn(day, calendar) {
  const known = calendar?.days[day]?.hijri;
  if (known) return known;
  const parts = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', {
    day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'UTC',
  }).formatToParts(Date.parse(day + 'T12:00:00Z'));
  return { day: +parts.find(part => part.type === 'day')?.value, month: +parts.find(part => part.type === 'month')?.value };
}

function fastingReason(day, calendar) {
  const weekday = new Date(day + 'T00:00:00Z').getUTCDay();
  const hijri = hijriOn(day, calendar);
  if (hijri.month === 9 || (hijri.month === 10 && hijri.day === 1) ||
      (hijri.month === 12 && hijri.day >= 10 && hijri.day <= 13)) return '';
  const reasons = [];
  if (weekday === 1) reasons.push('الاثنين');
  if (weekday === 4) reasons.push('الخميس');
  if ([13, 14, 15].includes(hijri.day)) reasons.push('الأيام البيض');
  return reasons.join(' · ');
}

export function claimReminders(state, calendar, now, zone = calendar?.zone, personalZone) {
  const personalDay = localParts(now, personalZone).day;
  const { day, minute } = localParts(now, zone);
  const tomorrow = shiftDay(day, 1);
  const settings = state.settings;
  const quiet = now < state.pausedUntil || inQuietHours(settings, now, zone);
  const events = [];
  for (const [id, at] of Object.entries(state.sent)) {
    if (at < now - 2 * DAY) delete state.sent[id];
  }
  function add(id, title, body, view, sound, extra = {}) {
    if (state.sent[id]) return;
    state.sent[id] = now;
    events.push({ id, title, body, view, sound, ...extra });
  }
  const due = at => at <= now && now < at + 3 * MINUTE;
  for (const date of [shiftDay(day, -1), day, tomorrow]) {
    const timings = calendar?.days[date]?.timings;
    if (!timings) continue;
    for (const key of ADHAN_PRAYERS) {
      const at = timings[key].at;
      if (!quiet && settings.prePrayerEnabled && due(at - 10 * MINUTE)) {
        const left = Math.ceil((at - now) / MINUTE);
        add(date + ':' + key + ':pre', 'اقتربت صلاة ' + PRAYERS[key], 'باقي نحو ' + left + ' دقائق.', 'prayer');
      }
      const sound = settings.adhanEnabled && settings.adhanPrayers.includes(key) ? (key === 'Fajr' ? 'fajr' : 'adhan') : null;
      if (due(at) && (sound || settings.prayerNotice)) {
        add(date + ':' + key, 'حان وقت صلاة ' + PRAYERS[key], 'تقبّل الله منا ومنكم.', 'prayer', sound,
          { notice: settings.prayerNotice });
      }
    }
  }
  const times = calendar?.days[day]?.timings;
  if (!quiet) {
    if (settings.azkarRemindEnabled && times) {
      if (due(times.Fajr.at + 15 * MINUTE)) add(day + ':morning', 'أذكار الصباح', 'وقت أذكار الصباح.', 'azkar-morning');
      if (due(times.Asr.at + 10 * MINUTE)) add(day + ':evening', 'أذكار المساء', 'وقت أذكار المساء.', 'azkar-evening');
    }
    if (settings.kahfEnabled && new Date(day + 'T00:00:00Z').getUTCDay() === 5 && minute >= 540 && minute < 543) {
      add(day + ':kahf', 'سورة الكهف', 'اليوم الجمعة، تذكّر قراءة سورة الكهف.', 'daily');
    }
    if (settings.mulkEnabled && minute >= 1320 && minute < 1323) {
      add(day + ':mulk', 'سورة الملك', 'تذكّر قراءة سورة الملك قبل النوم.', 'daily');
    }
    if (settings.fastingEnabled && minute >= 1200 && minute < 1203) {
      const reason = fastingReason(tomorrow, calendar);
      if (reason) add(day + ':fast', 'تذكير صيام', 'غدًا: ' + reason + '. الموافقة الهجرية بحسب التقويم وقد تختلف محليًا.', 'prayer');
    }
    const [start, end] = readingRange(state.wird);
    if (times && settings.wirdRemindEnabled && state.snoozedUntil <= now &&
        start <= TOTAL_PAGES && state.wird.lastDoneDate !== personalDay && minute <= minuteOf(settings.wirdRemindEnd)) {
      const elapsed = now - times.Fajr.at;
      const slot = Math.floor(elapsed / (60 * MINUTE));
      const exact = times.Fajr.at + slot * 60 * MINUTE;
      if (slot >= 1 && due(exact)) add(day + ':wird:' + slot, 'ورد القرآن', 'وردك من صفحة ' + start + ' إلى صفحة ' + end + '.', 'wird',
        null, { reading: { day: personalDay, start, end } });
    }
  }
  if (settings.salawatEnabled) {
    const interval = settings.salawatInterval * MINUTE;
    if (!state.nextDhikrAt || state.nextDhikrAt > now + interval) state.nextDhikrAt = now + interval;
    if (state.nextDhikrAt <= now) {
      const slot = state.nextDhikrAt;
      state.nextDhikrAt = now + interval;
      if (!quiet && now - slot < 3 * MINUTE) {
        const { index } = state.automatic;
        const before = events.length;
        add('dhikr:' + slot, 'تذكير بالأذكار', DHIKRS[index].text, 'prayer', 'dhikr');
        if (events.length > before) state.automatic = {
          day: personalDay, count: state.automatic.day === personalDay ? state.automatic.count + 1 : 1,
          index: (index + 1) % DHIKRS.length,
        };
      }
    }
  }
  return events;
}
