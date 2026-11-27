import { ADHAN_PRAYERS } from './content.js';
import { localParts, shiftDay } from './core.js';
import { localDayTimings, offlinePlace } from './data.js';

const DAYS = 740;
let planKey = '';
let plan;
let generation = 0;

function delay() { return new Promise(resolve => setTimeout(resolve, 0)); }

export async function updateAndroidPlan(bridge, state, now = Date.now()) {
  const current = ++generation;
  const { settings } = state;
  const place = offlinePlace(settings);
  const date = localParts(now, place.zone).day;
  const month = date.slice(0, 7);
  const key = place.key + ':' + month;
  if (key !== planKey) {
    if (bridge.hasCalendar(key)) {
      plan = null;
    } else {
      const days = {};
      for (let offset = -2; offset < DAYS; offset++) {
        if (offset % 30 === 0) {
          await delay();
          if (current !== generation) return;
        }
        const day = shiftDay(month + '-01', offset);
        const { timings, hijri } = localDayTimings(day, place, settings.school);
        days[day] = [...ADHAN_PRAYERS.map(prayer => timings[prayer].at), hijri.month, hijri.day];
      }
      plan = JSON.stringify({ key, zone: place.zone, days });
    }
    planKey = key;
  }
  if (current !== generation) return;
  bridge.savePlan(plan ?? '', JSON.stringify({
    key, settings, wird: state.wird, pausedUntil: state.pausedUntil, snoozedUntil: state.snoozedUntil,
  }));
  plan = null;
}
