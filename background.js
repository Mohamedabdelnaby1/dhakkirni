import { calculationKey, claimReminders, localParts, locationFor, migrateLegacy, normalizeState, reduceState, shiftDay } from './core.js';
import { loadCalendar } from './data.js';

const STATE_KEY = 'stateV4';
const ALARM = 'dhakkirni-schedule-v4';
let queue = Promise.resolve();
let offscreenCreation;
let tickInProgress = false;
let calendar;

async function getStateRecord() {
  return (await chrome.storage.local.get(STATE_KEY))[STATE_KEY];
}

async function stateFromRecord(stored) {
  return stored ? normalizeState(stored) : migrateLegacy(await chrome.storage.local.get(null));
}

async function readState() {
  return stateFromRecord(await getStateRecord());
}

function update(operation) {
  const task = queue.then(async () => {
    const record = await getStateRecord();
    const state = await stateFromRecord(record);
    const before = JSON.stringify(state);
    const after = operation(state);
    if (!record || before !== JSON.stringify(after)) {
      await chrome.storage.local.set({ [STATE_KEY]: after });
    }
    return after;
  });
  queue = task.catch(() => {});
  return task;
}

async function hasOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [chrome.runtime.getURL('offscreen.html')],
  });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (offscreenCreation) return offscreenCreation;
  offscreenCreation = (async () => {
    if (!(await hasOffscreen())) {
      await chrome.offscreen.createDocument({
        url: 'offscreen.html', reasons: ['AUDIO_PLAYBACK'], justification: 'تشغيل صوت الأذان والتنبيهات',
      });
    }
  })();
  try {
    await offscreenCreation;
  } finally {
    offscreenCreation = null;
  }
}

async function play(sound, automatic = false) {
  const { settings } = await readState();
  await ensureOffscreen();
  const result = await chrome.runtime.sendMessage({
    target: 'player', type: 'play', sound, automatic, volume: settings.adhanVolume,
  });
  if (!result?.ok) throw new Error('Audio unavailable');
  return result.played;
}

async function stop() {
  if (offscreenCreation) await offscreenCreation;
  if (await hasOffscreen()) await chrome.runtime.sendMessage({ target: 'player', type: 'stop' });
}

function noticeId(event) {
  return event.view + '|' + event.id + (event.reading ? '|' + [
    event.reading.day, event.reading.start, event.reading.end,
  ].join('|') : '');
}

async function deliver(event) {
  await chrome.notifications.create(noticeId(event), {
    type: 'basic', iconUrl: 'icons/icon128.png', title: event.title, message: event.body,
    silent: Boolean(event.sound),
    ...(event.reading ? { buttons: [{ title: 'أتممت الورد' }, { title: 'ذكّرني بعد ساعة' }] } : {}),
  });
}

async function tick() {
  if (tickInProgress) return;
  tickInProgress = true;
  try {
    const { settings } = await readState();
    const key = calculationKey(settings);
    const now = Date.now();
    const day = localParts(now, calendar?.key === key ? calendar.zone : locationFor(settings).zone).day;
    if (calendar?.key !== key || !calendar.days[day] || !calendar.days[shiftDay(day, 1)]) {
      try {
        calendar = await loadCalendar(settings, now, calendar?.key === key ? calendar.zone : undefined);
      } catch {
        if (calendar?.key !== key || !calendar.days[day]) calendar = null;
      }
    }
    let events;
    await update(state => {
      const matching = calendar?.key === calculationKey(state.settings) ? calendar : null;
      events = claimReminders(state, matching, Date.now(), matching?.zone ?? locationFor(state.settings).zone);
      return state;
    });
    const sound = events.find(item => item.sound === 'fajr' || item.sound === 'adhan') ??
      events.find(item => item.sound);
    const results = await Promise.allSettled([
      ...events.filter(event => event.notice !== false).map(deliver),
      ...(sound ? [play(sound.sound, true)] : []),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') console.warn('Reminder delivery failed:', result.reason?.message);
    }
  } catch (error) {
    console.warn('Prayer schedule update failed:', error.message);
  } finally {
    tickInProgress = false;
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.target !== 'schedule' || sender.id !== chrome.runtime.id) return false;
  let task;
  switch (message.type) {
    case 'state': task = readState(); break;
    case 'action': task = update(state => reduceState(state, message.action, Date.now())); break;
    case 'play': task = play(message.sound); break;
    case 'stop': task = stop(); break;
    default: return false;
  }
  task.then(value => respond({ ok: true, value }), () => respond({ ok: false }));
  return true;
});

chrome.notifications.onClicked.addListener(id => {
  const view = id.split('|')[0];
  if (!/^(prayer|wird|azkar-morning|azkar-evening|daily)$/.test(view)) return;
  chrome.tabs.create({ url: chrome.runtime.getURL('index.html#' + view) }).catch(console.warn);
  chrome.notifications.clear(id).catch(console.warn);
});

chrome.notifications.onButtonClicked.addListener((id, index) => {
  const [view, , day, start, end] = id.split('|');
  if (view !== 'wird' || !day) return;
  const action = index === 0 ? { type: 'finishWird', day, start: +start, end: +end } : { type: 'snoozeWird', day };
  update(state => reduceState(state, action, Date.now())).then(() => chrome.notifications.clear(id)).catch(console.warn);
});

async function ensureAlarm() {
  if (!(await chrome.alarms.get(ALARM))) await chrome.alarms.create(ALARM, { periodInMinutes: 1 });
}

async function initialize() {
  await Promise.all([chrome.alarms.clear('salawatReminder'), chrome.alarms.clear('prayerCheck')]);
  await ensureAlarm();
  await tick();
}

chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === ALARM) void tick(); });
chrome.runtime.onInstalled.addListener(() => initialize().catch(console.warn));
chrome.runtime.onStartup.addListener(() => initialize().catch(console.warn));
ensureAlarm().catch(console.warn);
