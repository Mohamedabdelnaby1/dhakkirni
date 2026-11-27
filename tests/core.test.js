import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PRAYERS } from '../content.js';
import {
  claimReminders, gpsLocation, inQuietHours, localParts, migrateLegacy, nextPrayer,
  normalizeState, qiblaBearing, readingRange, reduceState, shiftDay,
} from '../core.js';
import { parseCalendar } from '../data.js';

const time = Date.parse;
const timings = (date, fajr, offset = '+03:00') => Object.fromEntries(
  Object.entries({ Fajr: fajr, Sunrise: '06:39', Dhuhr: '12:06', Asr: '15:13', Maghrib: '17:38', Isha: '19:08' })
    .map(([key, clock]) => [key, { clock, at: time(date + 'T' + clock + ':00' + offset) }]),
);
const calendar = {
  zone: 'Asia/Riyadh',
  days: {
    '2026-11-30': { timings: timings('2026-11-30', '05:09'), hijri: { month: 6, day: 10 } },
    '2026-12-01': { timings: timings('2026-12-01', '05:22'), hijri: { month: 6, day: 11 } },
  },
};

test('after Isha, the next prayer uses the next calendar month and actual Fajr', () => {
  const now = time('2026-11-30T19:09:01+03:00');
  const next = nextPrayer(calendar, now);
  assert.equal(next.key, 'Fajr');
  assert.equal(next.date, '2026-12-01');
  assert.equal(next.clock, '05:22');
  assert.equal(next.at, time('2026-12-01T02:22:00Z'));
  assert.equal(nextPrayer({ ...calendar, days: { '2026-11-30': calendar.days['2026-11-30'] } }, now), null);
});

test('calendar validation keeps actual timezone offsets and rejects malformed data', () => {
  const dates = ['2026-10-29', '2026-10-30'];
  const rows = dates.map((date, index) => ({
    timings: Object.fromEntries(Object.keys(PRAYERS).map(key => [key, date + 'T12:00:00+0' + (3 - index) + ':00'])),
    date: { gregorian: { date: date.split('-').reverse().join('-') }, hijri: { day: '2', month: { number: 5, ar: 'جمادى الأولى' }, year: '1448' } },
    meta: { timezone: 'Africa/Cairo', method: { name: 'Egyptian' } },
  }));
  const result = parseCalendar(rows, '2026-10');
  assert.equal(result.days[dates[1]].timings.Fajr.at - result.days[dates[0]].timings.Fajr.at, 25 * 60 * 60_000);
  assert.equal(result.days[dates[0]].hijri.year, 1448);
  assert.throws(() => parseCalendar([...rows, rows[0]], '2026-10'), /Invalid calendar date/);
  assert.throws(() => parseCalendar([{
    ...rows[0], timings: { ...rows[0].timings, Fajr: '<invalid>' },
  }], '2026-10'), /Invalid time/);
});

test('local midnight and overnight quiet hours are based on the selected timezone', () => {
  const settings = normalizeState().settings;
  assert.equal(localParts(time('2026-11-30T21:15:00Z'), 'Asia/Riyadh').day, '2026-12-01');
  assert.equal(shiftDay('2026-12-31', 1), '2027-01-01');
  assert.equal(inQuietHours(settings, time('2026-11-30T21:15:00Z'), 'Asia/Riyadh'), true);
  assert.equal(inQuietHours(settings, time('2026-12-01T02:00:00Z'), 'Asia/Riyadh'), false);
  assert.equal(inQuietHours({ ...settings, sleepEnd: '23:00' }, time('2026-11-30T21:15:00Z'), 'Asia/Riyadh'), false);
});

test('GPS accepts zero, validates ranges, and rounds coordinates', () => {
  assert.deepEqual(gpsLocation(0, 0), { lat: 0, lon: 0 });
  assert.deepEqual(gpsLocation(21.54321, 39.17281), { lat: 21.543, lon: 39.173 });
  assert.equal(gpsLocation(91, 20), null);
  assert.equal(gpsLocation(null, 20), null);
  assert.ok(qiblaBearing(30.044, 31.236) > 135 && qiblaBearing(30.044, 31.236) < 138);
  assert.equal(qiblaBearing(21.4225, 39.8262), null);
});

test('prayer events are deduplicated per prayer, with separate notice and sound settings', () => {
  const now = time('2026-12-01T02:22:10Z');
  const state = normalizeState({ settings: { prayerNotice: false } });
  const [fajr] = claimReminders(state, calendar, now);
  assert.equal(fajr.sound, 'fajr');
  assert.equal(fajr.notice, false);
  assert.deepEqual(claimReminders(state, calendar, now + 60_000), []);

  const noticeOnly = normalizeState({ settings: { adhanPrayers: ['Isha'] } });
  const [event] = claimReminders(noticeOnly, calendar, now);
  assert.equal(event.sound, null);
  assert.equal(event.notice, true);
});

test('quiet hours suppress ordinary reminders but leave Adhan available', () => {
  const state = normalizeState({ settings: { sleepStart: '21:00', sleepEnd: '06:00' },
    nextDhikrAt: time('2026-12-01T02:22:00Z') });
  assert.deepEqual(claimReminders(state, calendar, time('2026-12-01T02:12:05Z')), []);
  const due = claimReminders(state, calendar, time('2026-12-01T02:22:05Z'));
  assert.deepEqual(due.map(event => event.sound), ['fajr']);
  assert.equal(state.automatic.count, 0);
});

test('regular Dhikr does not replay a backlog, and manual counts stay separate', () => {
  const now = time('2026-11-30T13:00:00Z');
  const state = normalizeState({ nextDhikrAt: now - 15 * 60_000 });
  assert.deepEqual(claimReminders(state, null, now), []);
  assert.equal(state.nextDhikrAt, now + 7 * 60_000);
  reduceState(state, { type: 'manual', salawat: true }, now);
  assert.equal(state.manual.counts[0], 1);
  assert.equal(state.automatic.count, 0);
  const due = claimReminders(state, null, now + 7 * 60_000);
  assert.equal(due.length, 1);
  assert.equal(due[0].sound, 'dhikr');
  assert.equal(state.automatic.count, 1);
  assert.equal(state.manual.counts[0], 1);
});

test('late Friday and nightly reminders work without a loaded calendar', () => {
  const state = normalizeState();
  const timeZone = 'Asia/Riyadh';
  const friday = time('2026-11-27T06:01:18Z');
  assert.equal(claimReminders(state, null, friday, timeZone)[0].id, '2026-11-27:kahf');
  assert.equal(claimReminders(state, null, time('2026-11-27T19:02:05Z'), timeZone)[0].id, '2026-11-27:mulk');
});

test('fasting alerts avoid recommending a fast on days of Eid or Tashreeq', () => {
  const moment = time('2026-11-30T17:00:30Z');
  for (const hijri of [{ month: 9, day: 13 }, { month: 10, day: 1 }, { month: 12, day: 13 }]) {
    const custom = { ...calendar, days: { ...calendar.days, '2026-12-01': { ...calendar.days['2026-12-01'], hijri } } };
    assert.ok(!claimReminders(normalizeState(), custom, moment).some(event => event.id.endsWith(':fast')));
  }
  const custom = { ...calendar, days: { ...calendar.days, '2026-12-01': { ...calendar.days['2026-12-01'], hijri: { month: 6, day: 14 } } } };
  assert.ok(claimReminders(normalizeState(), custom, moment).some(event => event.id.endsWith(':fast')));
});

test('completion is idempotent, rejects stale reminder buttons, and caps at 604 pages', () => {
  const state = normalizeState({ wird: { currentPage: 603, perDay: 5, doneDays: 120 } });
  const now = time('2026-11-30T12:00:00Z');
  const day = localParts(now).day;
  assert.deepEqual(readingRange(state.wird), [603, 604]);
  reduceState(state, { type: 'finishWird', day: shiftDay(day, -1), start: 603, end: 604 }, now);
  assert.equal(state.wird.currentPage, 603);
  const finish = { type: 'finishWird', day, start: 603, end: 604 };
  reduceState(state, finish, now);
  reduceState(state, finish, now);
  assert.equal(state.wird.currentPage, 605);
  assert.equal(state.wird.doneDays, 121);
});

test('Wird snooze delays one due slot and completing the reading suppresses later slots', () => {
  const now = time('2026-12-01T03:22:10Z');
  const today = localParts(now).day;
  const state = normalizeState();
  reduceState(state, { type: 'snoozeWird', day: today }, now - 60_000);
  assert.ok(!claimReminders(state, calendar, now).some(event => event.reading));
  const nextSlot = now + 60 * 60_000;
  const { reading } = claimReminders(state, calendar, nextSlot).find(event => event.reading);
  reduceState(state, { type: 'finishWird', ...reading }, nextSlot);
  assert.ok(!claimReminders(state, calendar, nextSlot + 60 * 60_000).some(event => event.reading));
});

test('legacy migration preserves location, counters, reading, and the mixed reminder count', () => {
  const now = time('2026-11-27T12:00:00Z');
  const oldDay = new Date(now).toDateString();
  const state = migrateLegacy({
    city: 'Beni Suef', useCoords: true, lat: 0, lon: 37, salawatDate: oldDay, salawatCount: 19,
    tasbih: { total: 41, c1: 33, c3: 8 }, azkarState: { afterPrayer: { 0: 1 } },
    wird: { currentPage: 64, perDay: 3, doneDays: 20, lastDoneDate: oldDay },
  }, now);
  assert.equal(state.settings.city, 'benisuef');
  assert.deepEqual(state.settings.gps, { lat: 0, lon: 37 });
  assert.equal(state.wird.currentPage, 64);
  assert.equal(state.wird.lastDoneDate, localParts(now).day);
  assert.deepEqual(state.tasbih, [33, 0, 8, 0, 0, 0]);
  assert.equal(state.azkar['afterPrayer:' + localParts(now).day + ':manual'][0], 2);
  assert.equal(state.legacyReminder.count, 19);
  assert.equal(state.automatic.count, 0);
});
