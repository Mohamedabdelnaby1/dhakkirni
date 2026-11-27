import { ADHAN_PRAYERS, AZKAR, CITIES, DHIKRS, HADITHS, METHODS, PRAYERS, TASBIH, VERSES } from './content.js';
import {
  INTERVALS, MINUTE, READING_SIZES, TOTAL_PAGES, calculationKey, claimReminders, inQuietHours,
  localParts, locationFor, nextPrayer, normalizeState, qiblaBearing, readingRange, reduceState, shiftDay,
} from './core.js';
import { loadCalendar, loadQuranPage } from './data.js';
import { updateAndroidPlan } from './android-plan.js';
import { createPlayer } from './player.js';
import { makeNotificationController, nativeNotifications, notificationStore } from './notifications.js';
import { onWebChange, persistentStorage, webState } from './web-state.js';

const $ = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const inChrome = location.protocol === 'chrome-extension:';
const views = new Set(['prayer', 'wird', 'azkar', 'tasbih', 'daily', 'stats', 'settings', 'more', 'notifications']);
const moreViews = new Set(['daily', 'stats', 'settings']);
const prayerIcons = { Fajr: 'fajr', Sunrise: 'fajr', Dhuhr: 'sun', Asr: 'sun', Maghrib: 'sunset', Isha: 'moon' };
const dayFormat = new Intl.DateTimeFormat('ar-u-nu-latn', { dateStyle: 'full', timeZone: 'UTC' });
const timeFormats = new Map();
let state = normalizeState();
let calendar;
let calendarRequest = 0;
let calendarLoading = false;
let lastRefresh = 0;
let locationRequest = 0;
let readingRequest = 0;
let readingActive = false;
let openedReading = '';
let activeView = '';
let azkarMode = 'morning';
let azkarScope = '';
let azkarButtons = [];
let personalDay = '';
let verseIndex = 0;
let installPrompt;
let soundAllowed = false;
let scheduleActive = false;
let pendingStateRead = false;
let syncAgain = false;
let lastPrayerSignature = '';
let lastAzkarSignature = '';
let settingsRendered = false;
let nativePlanTimer;
let nativeRemindersToday = 0;

function make(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function icon(name) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  const use = document.createElementNS(namespace, 'use');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', 'icons/ui.svg#' + name);
  svg.append(use);
  return svg;
}

function locationNotice(value, alert = true) {
  $('location-status').dataset.alert = String(alert);
  show('location-status', value);
}

function show(id, value) {
  const node = $(id);
  const text = String(value);
  if (node.textContent !== text) node.textContent = text;
}

function options(id, list) {
  $(id).replaceChildren(...list.map(([value, label]) => new Option(label, value)));
}

function notifyApp(message) {
  show('app-status', message);
  $('app-status').hidden = !message;
}

function storageWarning() {
  if (!inChrome && !persistentStorage()) notifyApp('التخزين المحلي غير متاح. ستبقى تغييراتك لهذه الجلسة فقط.');
}

async function chromeRequest(type, values = {}) {
  const answer = await chrome.runtime.sendMessage({ target: 'schedule', type, ...values });
  if (!answer?.ok) throw new Error('Extension service unavailable');
  return answer.value;
}

function absorb(updated) {
  const previous = state;
  state = updated;
  if (calculationKey(state.settings) !== calculationKey(previous.settings)) {
    calendar = null;
    void refreshCalendar(true);
  }
  const rangeChanged = previous.wird.currentPage !== state.wird.currentPage || previous.wird.perDay !== state.wird.perDay ||
    previous.wird.lastDoneDate !== state.wird.lastDoneDate;
  if (rangeChanged) clearReading();
  if (previous.settings.adhanVolume !== state.settings.adhanVolume) player.setVolume(state.settings.adhanVolume);
  render();
  storageWarning();
}

async function sync() {
  if (pendingStateRead) {
    syncAgain = true;
    return;
  }
  pendingStateRead = true;
  try {
    absorb(await (inChrome ? chromeRequest('state') : webState()));
    if (nativeNotifications) scheduleAndroid();
  } catch {
    notifyApp('تعذّر قراءة البيانات المحفوظة. حاول إعادة فتح التطبيق.');
  } finally {
    pendingStateRead = false;
    if (syncAgain) {
      syncAgain = false;
      void sync();
    }
  }
}

async function change(action) {
  try {
    const updated = await (inChrome ? chromeRequest('action', { action }) : webState(current => reduceState(current, action, Date.now())));
    absorb(updated);
    if (nativeNotifications && ['settings', 'readingSize', 'finishWird', 'resetWird', 'pause', 'snoozeWird', 'import'].includes(action.type)) scheduleAndroid();
    return true;
  } catch {
    settingsRendered = false;
    render();
    notifyApp('تعذّر حفظ التغيير. حاول مرة أخرى.');
    return false;
  }
}

function settings(patch) { return change({ type: 'settings', patch }); }

function scheduleAndroid() {
  clearTimeout(nativePlanTimer);
  nativePlanTimer = setTimeout(() => {
    void updateAndroidPlan(nativeNotifications, state)
      .then(() => notificationController.report())
      .catch(() => notifyApp('تعذّر تجهيز جدول الإشعارات على الجهاز.'));
  }, 110);
}

function fmtTime(value, zone) {
  const key = zone ?? '';
  if (!timeFormats.has(key)) timeFormats.set(key, new Intl.DateTimeFormat('ar-u-nu-latn', {
    hour: 'numeric', minute: '2-digit', timeZone: zone,
  }));
  return timeFormats.get(key).format(value);
}

function loadStateIntoControls() {
  const current = state.settings;
  document.body.dataset.theme = current.theme;
  $('city').value = current.gps ? 'gps' : current.city;
  all('[data-setting]').forEach(input => {
    if (input.type === 'checkbox') input.checked = current[input.id];
    else if (input !== document.activeElement || !settingsRendered) {
      input.value = input.type === 'range' ? String(Math.round(current.adhanVolume * 100)) : current[input.id];
    }
  });
  if (document.activeElement !== $('adhanVolume') || !settingsRendered) {
    show('volume-display', Math.round(current.adhanVolume * 100) + '%');
  }
  all('[data-prayer]').forEach(input => { input.checked = current.adhanPrayers.includes(input.dataset.prayer); });
  settingsRendered = true;
}

function refreshPrayerClock(now = Date.now()) {
  const place = locationFor(state.settings);
  const zone = calendar?.zone ?? place.zone;
  const { day } = localParts(now, zone);
  const today = calendar?.days[day];
  const next = nextPrayer(calendar, now);
  show('schedule-location', place.label);
  show('gregorian', dayFormat.format(Date.parse(day + 'T12:00:00Z')));
  show('hijri', today?.hijri ? [today.hijri.day, today.hijri.name, today.hijri.year, 'هـ'].join(' ')
    : calendarLoading ? 'جاري تحميل التاريخ الهجري' : 'التاريخ الهجري غير متاح');
  show('next-name', next ? PRAYERS[next.key] : '—');
  const seconds = next ? Math.ceil((next.at - now) / 1000) : 0;
  const display = next ? [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':') : '--:--:--';
  show('countdown', display);
  $('countdown').dateTime = next ? 'PT' + seconds + 'S' : 'PT0S';
  show('next-detail', next ? (day === next.date ? '' : 'غدًا · ') + fmtTime(next.at, zone)
    : today ? 'موعد فجر الغد غير متاح بعد' : 'حسب توقيت المدينة المحددة');

  const signature = [calendar?.key, day, next?.key, next?.date, JSON.stringify(today?.timings)].join('|');
  if (signature !== lastPrayerSignature) {
    lastPrayerSignature = signature;
    $('prayer-list').replaceChildren(...Object.entries(PRAYERS).map(([key, name]) => {
      const row = make('li');
      const label = make('span');
      label.append(icon(prayerIcons[key]), document.createTextNode(name));
      const when = make('time', today ? fmtTime(today.timings[key].at, zone) : '—');
      if (today) when.dateTime = new Date(today.timings[key].at).toISOString();
      if (next?.key === key && next.date === day) {
        row.className = 'next';
        label.append(make('small', 'القادمة'));
      }
      row.append(label, when);
      return row;
    }));
    const method = state.settings.method || calendar?.methodId;
    show('calculation', calendar ? [(method && METHODS[method]) || calendar.method, calendar.zone].filter(Boolean).join(' · ') : '');
  }
  const paused = state.pausedUntil > now;
  $('resume').hidden = !paused;
  show('pause-status', paused ? 'التذكيرات متوقفة حتى ' + fmtTime(state.pausedUntil, zone)
    : inQuietHours(state.settings, now, zone) ? 'وضع النوم مُفعّل الآن.' : '');
}

async function refreshCalendar(force = false) {
  if (!force && (calendarLoading || Date.now() - lastRefresh < 65_000)) return;
  const request = ++calendarRequest;
  const chosen = state.settings;
  const key = calculationKey(chosen);
  const place = locationFor(chosen);
  const existing = calendar?.key === key ? calendar : null;
  calendarLoading = true;
  $('retry-calendar').hidden = true;
  lastRefresh = Date.now();
  if (!existing) locationNotice('جاري تحميل مواقيت ' + place.label + '…');
  refreshPrayerClock();
  try {
    const updated = await loadCalendar(chosen, Date.now());
    if (request !== calendarRequest) return;
    calendar = updated;
    const day = localParts(Date.now(), calendar.zone).day;
    const hasTomorrow = Boolean(calendar.days[shiftDay(day, 1)]);
    $('retry-calendar').hidden = hasTomorrow;
    locationNotice(!hasTomorrow ? 'مواقيت اليوم متاحة. تعذّر حساب مواقيت الغد.' :
      navigator.onLine === false ? 'المواقيت محسوبة ومحفوظة على الجهاز.' : 'المواقيت بتوقيت ' + place.label + '.',
    !hasTomorrow || navigator.onLine === false);
  } catch {
    if (request !== calendarRequest) return;
    const day = localParts(Date.now(), existing?.zone ?? place.zone).day;
    calendar = existing?.days[day] ? existing : null;
    $('retry-calendar').hidden = false;
    locationNotice(calendar ? 'تُعرض المواقيت المحفوظة. تعذّر تحديثها.' :
      'تعذّر حساب مواقيت هذا الموقع. جرّب اختيار مدينة أو طريقة حساب أخرى.');
  } finally {
    if (request === calendarRequest) {
      calendarLoading = false;
      refreshPrayerClock();
    }
  }
}

function locate() {
  if (nativeNotifications) {
    const request = ++locationRequest;
    $('locate').disabled = true;
    locationNotice('جاري تحديد الموقع من GPS…');
    document.addEventListener('dhakkirni-location', async ({ detail }) => {
      if (request !== locationRequest) return;
      $('locate').disabled = false;
      if (!detail) { locationNotice('تعذّر تحديد الموقع. فعّل GPS أو اختر مدينتك.'); return; }
      await settings({ gps: detail });
      void refreshCalendar(true);
    }, { once: true });
    nativeNotifications.locateOffline();
    return;
  }
  if (!navigator.geolocation) {
    locationNotice('تحديد الموقع غير متاح في هذا المتصفح.');
    return;
  }
  const request = ++locationRequest;
  $('locate').disabled = true;
  locationNotice('في انتظار إذن تحديد الموقع…');
  navigator.geolocation.getCurrentPosition(async ({ coords }) => {
    if (request !== locationRequest) return;
    $('locate').disabled = false;
    const previous = calculationKey(state.settings);
    await settings({ gps: { lat: coords.latitude, lon: coords.longitude } });
    if (previous === calculationKey(state.settings)) void refreshCalendar(true);
  }, error => {
    if (request !== locationRequest) return;
    $('locate').disabled = false;
    locationNotice(error.code === 1 ? 'إذن الموقع مرفوض. يمكنك اختيار المدينة من القائمة.' :
      'تعذّر تحديد الموقع. حاول مرة أخرى أو اختر مدينتك.');
  }, { timeout: 10_000, maximumAge: 300_000 });
}

function renderCounters(now) {
  const today = localParts(now).day;
  const counts = state.manual.day === today ? state.manual.counts : DHIKRS.map(() => 0);
  const index = state.manual.day === today ? state.manual.index : 0;
  show('manual-text', DHIKRS[index].text);
  show('manual-count', 'هذا الذكر: ' + counts[index] + ' · مجموع اليوم: ' + sum(counts));
  const automatic = (state.automatic.day === today ? state.automatic.count : 0) + nativeRemindersToday;
  show('reminder-status', state.settings.salawatEnabled ? 'تذكير الأذكار ' + intervalLabel(state.settings.salawatInterval) +
    ' · تذكيرات اليوم: ' + automatic : 'تذكير الأذكار الدوري متوقف.');
  show('tasbih-total', sum(state.tasbih));
  state.tasbih.forEach((count, index) => {
    const target = TASBIH[index][1];
    const inRound = count ? ((count - 1) % target) + 1 : 0;
    show('counter-' + index, inRound === target ? target + ' / ' + target + ' · اكتملت الجولة' : inRound + ' / ' + target);
  });
  const pages = state.wird.currentPage - 1;
  [sum(state.tasbih), sum(counts), automatic, pages, state.wird.doneDays, Math.floor(pages * 100 / TOTAL_PAGES) + '%']
    .forEach((number, index) => show('stat-' + index, number));
  const legacy = state.legacyReminder;
  $('legacy-stats').hidden = !legacy.count || !legacy.day;
  show('legacy-stats', 'سجل الإصدار السابق في ' + legacy.day + ' جمع التسجيلات اليدوية والآلية: ' + legacy.count + '.');
}

function sum(values) { return values.reduce((total, value) => total + value, 0); }
function intervalLabel(value) {
  if (value === 2) return 'كل دقيقتين';
  if (value === 60 || value === 120) return value === 60 ? 'كل ساعة' : 'كل ساعتين';
  return 'كل ' + value + ' دقيقة';
}

function syncReadingButtons(now = Date.now()) {
  const { wird } = state;
  const capped = wird.currentPage > TOTAL_PAGES;
  const today = localParts(now).day;
  const done = wird.lastDoneDate === today;
  $('reading-size').value = wird.perDay;
  $('reading-progress').value = wird.currentPage - 1;
  show('reading-summary', (wird.currentPage - 1) + ' من ' + TOTAL_PAGES + ' صفحة · ' + wird.doneDays + ' يوم ورد');
  const [start, end] = readingRange(wird);
  const range = start === end ? 'صفحة ' + start : 'الصفحات ' + start + '–' + end;
  show('reading-range', capped ? 'أتممت ختمة المصحف. تقبّل الله منك.' : done ? 'أتممت ورد اليوم. ورد الغد: ' + range : 'ورد اليوم: ' + range);
  $('load-wird').disabled = capped || done || readingActive;
  $('finish-wird').disabled = capped || done || readingActive;
  $('snooze-wird').disabled = capped || done || !state.settings.wirdRemindEnabled || state.snoozedUntil > now;
  $('snooze-wird').textContent = state.snoozedUntil > now && !capped && !done ? 'تم تأجيل التذكير' : 'ذكّرني بعد ساعة';
}

function clearReading() {
  readingRequest++;
  readingActive = false;
  openedReading = '';
  $('reading-text').replaceChildren();
  show('wird-status', '');
}

async function readWird() {
  const [start, end] = readingRange(state.wird);
  if (end < start || $('load-wird').disabled) return;
  if (openedReading === start + ':' + end) {
    $('reading-text').firstElementChild?.querySelector('h2')?.focus();
    return;
  }
  const request = ++readingRequest;
  readingActive = true;
  syncReadingButtons();
  show('wird-status', 'جاري تحميل صفحات الورد…');
  try {
    const pages = await Promise.all(Array.from({ length: end - start + 1 }, (_, offset) => loadQuranPage(start + offset)));
    if (request !== readingRequest) return;
    const sections = pages.map((ayahs, offset) => {
      const section = make('section');
      const headline = make('h2', 'صفحة ' + (start + offset));
      headline.tabIndex = -1;
      section.append(headline);
      let previous;
      let paragraph;
      for (const ayah of ayahs) {
        if (ayah.surah !== previous) {
          previous = ayah.surah;
          paragraph = make('p');
          section.append(make('h3', ayah.surah), paragraph);
        }
        paragraph.append(document.createTextNode(ayah.text + ' ﴿' + ayah.number + '﴾ '));
      }
      return section;
    });
    $('reading-text').replaceChildren(...sections);
    openedReading = start + ':' + end;
    show('wird-status', 'وردك جاهز للقراءة.');
  } catch {
    if (request === readingRequest) show('wird-status', 'تعذّر فتح ملف القرآن على هذا الجهاز. حاول مرة أخرى.');
  } finally {
    if (request === readingRequest) {
      readingActive = false;
      syncReadingButtons();
    }
  }
}

function getAzkarScope(now) {
  const session = $('azkar-prayer').value || 'manual';
  const timezone = azkarMode === 'afterPrayer' ? calendar?.zone ?? locationFor(state.settings).zone : undefined;
  const day = localParts(now, timezone).day;
  return azkarMode + ':' + day + (azkarMode === 'afterPrayer' ? ':' + session : '');
}

function renderAzkar(now) {
  const group = AZKAR[azkarMode];
  azkarScope = getAzkarScope(now);
  if (azkarMode !== lastAzkarSignature) {
    lastAzkarSignature = azkarMode;
    $('azkar-prayer-label').hidden = azkarMode !== 'afterPrayer';
    all('[data-azkar]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.azkar === azkarMode)));
    azkarButtons = group.map((item, index) => {
      const button = make('button', undefined, 'azkar-item');
      button.type = 'button';
      button.append(make('span', item.text), make('span'));
      button.addEventListener('click', () => {
        if (button.getAttribute('aria-disabled') !== 'true') {
          void change({ type: 'azkar', index, scope: azkarScope });
        }
      });
      return button;
    });
    $('azkar-list').replaceChildren(...azkarButtons);
  }
  azkarButtons.forEach((button, index) => {
    const left = Math.max(0, group[index].count - (state.azkar[azkarScope]?.[index] ?? 0));
    button.setAttribute('aria-disabled', String(left === 0));
    const text = left ? 'المتبقي ' + left + ' من ' + group[index].count : 'اكتمل الذكر';
    if (button.lastElementChild.textContent !== text) button.lastElementChild.textContent = text;
  });
}

function dailyVerse() {
  show('verse', VERSES[verseIndex].text);
  show('verse-source', VERSES[verseIndex].ref);
}

function render() {
  const now = Date.now();
  const day = localParts(now).day;
  if (day !== personalDay) {
    personalDay = day;
    const dayIndex = Math.floor(Date.parse(day + 'T12:00:00Z') / 86_400_000);
    verseIndex = dayIndex % VERSES.length;
    dailyVerse();
    show('hadith', HADITHS[dayIndex % HADITHS.length]);
  }
  loadStateIntoControls();
  renderCounters(now);
  renderAzkar(now);
  syncReadingButtons(now);
  refreshPrayerClock(now);
  const place = locationFor(state.settings);
  const bearing = qiblaBearing(place.lat, place.lon);
  const directions = ['شمال', 'شمال شرق', 'شرق', 'جنوب شرق', 'جنوب', 'جنوب غرب', 'غرب', 'شمال غرب'];
  show('qibla', bearing === null ? 'قريب جدًا من الكعبة. استرشد بالاتجاه المحلي.' :
    (Math.round(bearing) % 360) + '° · ' + directions[Math.round(bearing / 45) % 8] + ' · ' + place.label);
}

function route() {
  const hash = location.hash.slice(1);
  if (hash === 'main' && activeView) return;
  const azkarReminder = ['azkar-morning', 'azkar-evening'].includes(hash);
  const view = views.has(hash) ? hash : azkarReminder ? 'azkar' : 'prayer';
  if (azkarReminder) {
    azkarMode = hash.slice('azkar-'.length);
    renderAzkar(Date.now());
  }
  const before = activeView;
  activeView = view;
  document.body.dataset.view = view;
  for (const name of views) $('view-' + name).hidden = name !== view;
  all('[data-view]').forEach(link => {
    if (link.dataset.view === view) link.setAttribute('aria-current', 'page');
    else if (link.dataset.view === 'more' && moreViews.has(view)) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  });
  if (view === 'notifications' && !inChrome) notificationController.report();
  if (before && before !== view) {
    const target = $(view + '-heading') ?? $('main');
    target.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
}

function guide(title, ...paragraphs) {
  show('guide-title', title);
  $('guide-body').replaceChildren(...paragraphs.map(text => make('p', text)));
  $('guide').showModal();
}

function standalone() { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; }

async function installApp() {
  if (installPrompt) {
    const prompt = installPrompt;
    installPrompt = null;
    try { await prompt.prompt(); } catch { /* Browser-specific install fallback below. */ }
    if (standalone()) $('install').hidden = true;
    return;
  }
  guide('تثبيت ذكّرني', 'على iPhone وiPad، افتح التطبيق في Safari ثم اختر «مشاركة» و«إضافة إلى الشاشة الرئيسية».',
    'على Android والكمبيوتر، افتح قائمة المتصفح واختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية» إذا ظهر الخيار.',
    'بعد أول تحميل، يمكنك فتح التطبيق بدون إنترنت واستخدام البيانات التي سبق تحميلها.');
}

const player = createPlayer(sound => {
  show('audio-state', sound ? 'الصوت يعمل الآن.' : '');
  if (sound) show('settings-sound', 'الصوت يعمل الآن.');
});

function showSoundError() {
  const text = 'تعذّر تشغيل الصوت. جرّب تشغيله يدويًا وتحقق من سماح المتصفح بالصوت.';
  show('settings-sound', text);
  show('audio-state', text);
}

async function trySound(sound) {
  try {
    const playing = await (inChrome ? chromeRequest('play', { sound }) : player.play(sound, state.settings.adhanVolume));
    if (playing && !inChrome) {
      soundAllowed = true;
      $('enable-sound').textContent = 'جرّب الصوت';
      show('audio-state', 'تفعّل الصوت لهذه الجلسة.');
    }
    if (playing) show('settings-sound', 'الصوت يعمل الآن.');
  } catch {
    showSoundError();
  }
}

function renderNotificationControls(info) {
  const { native, active, exact, denied, needsInstall, local, ready, busy, unsupported, feedback } = info;
  if (native && nativeRemindersToday !== (info.remindersToday ?? 0)) {
    nativeRemindersToday = info.remindersToday ?? 0;
    renderCounters(Date.now());
  }
  const title = native ? active ? 'الإشعارات المحلية مفعّلة' : denied ? 'اسمح لإشعارات ذكّرني' : 'إشعارات الجهاز متوقفة'
    : denied ? 'الإشعارات محظورة لهذا التطبيق' : local ? 'إشعارات الويب مفعّلة أثناء الاستخدام'
      : unsupported || needsInstall ? 'إشعارات النظام غير متاحة في هذا المتصفح' : 'إشعارات الويب متوقفة';
  const hint = native ? active && !exact ? 'الإشعارات تعمل محليًا. اسمح بالمنبّهات الدقيقة لتحسين توقيت وصولها.' :
    'تصل التذكيرات محليًا بعد إغلاق التطبيق، وفق أذونات Android وإعداداته.' :
    denied ? 'يمكنك السماح بالإشعارات من إعدادات المتصفح.' :
      'تعرض نسخة الويب التنبيهات أثناء فتح التطبيق. الجدولة بعد الإغلاق متاحة في تطبيق Android.';
  show('push-status', title);
  show('push-help', hint);
  if (feedback) show('push-feedback', feedback);
  show('notifications-shortcut', active || local ? 'إدارة الإشعارات' : 'تفعيل الإشعارات');
  const enable = $('enable-notifications');
  enable.hidden = native ? active && exact : denied || needsInstall || unsupported || local;
  enable.disabled = busy || !ready;
  enable.textContent = native && active ? 'السماح بالمنبّهات الدقيقة' : 'تفعيل الإشعارات';
  $('push-install').hidden = !needsInstall;
  $('test-notification').hidden = !(active || local);
  $('test-notification').disabled = busy || !ready;
  $('disable-notifications').hidden = !(active || local);
  $('disable-notifications').disabled = busy;
  if (!inChrome) show('platform-note', native ? 'تُجدول التذكيرات على هذا الجهاز.' : 'تعتمد تنبيهات الويب على بقاء التطبيق مفتوحًا.');
  void renderInbox();
}

let inboxSignature = '';
async function renderInbox() {
  if (inChrome) return;
  let messages;
  try { messages = await notificationStore.inbox(); } catch { return; }
  const unread = messages.filter(message => message.unread).length;
  const badge = $('notice-badge');
  badge.hidden = !unread;
  badge.textContent = unread > 9 ? '9+' : unread;
  badge.parentElement.setAttribute('aria-label', unread ? 'الإشعارات، غير مقروءة: ' + unread : 'الإشعارات');
  $('mark-notifications').hidden = !unread;
  $('inbox-empty').hidden = Boolean(messages.length);
  const signature = messages.map(message => message.id + ':' + Number(message.unread)).join('|');
  if (signature === inboxSignature) return;
  inboxSignature = signature;
  $('inbox-list').replaceChildren(...messages.map(message => {
    const item = make('li', undefined, message.unread ? 'unread' : '');
    const link = make('a');
    link.href = '#' + message.view;
    link.append(icon(message.unread ? 'bell' : 'check'));
    const text = make('span');
    text.append(make('strong', message.title), make('small', message.body));
    const time = make('time', fmtTime(message.date));
    time.dateTime = new Date(message.date).toISOString();
    link.append(text, time);
    link.addEventListener('click', async () => {
      await notificationStore.read(message.id);
      await notificationStore.badge();
      void renderInbox();
    });
    item.append(link);
    return item;
  }));
}

let registration;
const notificationController = makeNotificationController(renderNotificationControls);
async function systemNotice(event) {
  if (!registration?.active || !notificationController.allowsLocal()) return;
  try {
    await registration.showNotification(event.title, {
      body: event.body, tag: event.id, lang: 'ar', dir: 'rtl',
      icon: new URL('./icons/icon192.png', import.meta.url).href,
      badge: new URL('./icons/notification-badge.png', import.meta.url).href,
      data: { view: event.view, id: event.id }, silent: Boolean(event.sound),
    });
    await notificationStore.save(event);
    await notificationStore.badge();
    void renderInbox();
  } catch {
    notificationController.report();
  }
}

async function webTick() {
  if (scheduleActive || (!soundAllowed && document.visibilityState === 'hidden')) return;
  if (nativeNotifications && JSON.parse(nativeNotifications.getNotificationState()).active) return;
  scheduleActive = true;
  try {
    let events;
    const updated = await webState(current => {
      const matching = calendar?.key === calculationKey(current.settings) ? calendar : null;
      events = claimReminders(current, matching, Date.now(), matching?.zone ?? locationFor(current.settings).zone);
      return current;
    });
    if (!events.length) return;
    absorb(updated);
    const shown = events.filter(event => event.notice !== false);
    const top = shown.find(event => event.sound === 'adhan' || event.sound === 'fajr') ?? shown[0];
    if (top) {
      show('notice-title', top.title);
      show('notice-body', top.body + (shown.length > 1 ? ' · ' + shown.slice().filter(item => item !== top).map(item => item.title).join('، ') : ''));
      $('notice-open').href = '#' + top.view;
      $('notice').hidden = false;
    }
    void Promise.all(shown.map(systemNotice));
    const audio = events.find(item => item.sound === 'adhan' || item.sound === 'fajr') ?? events.find(item => item.sound);
    if (audio && soundAllowed) void player.play(audio.sound, updated.settings.adhanVolume, true).catch(showSoundError);
  } catch {
    notifyApp('تعذّر حفظ سجل التذكيرات لهذه الجلسة.');
  } finally {
    scheduleActive = false;
  }
}

function setupControls() {
  options('city', [...CITIES.map(city => [city.id, city.label]), ['gps', 'موقعي الحالي']]);
  $('city').lastElementChild.disabled = true;
  options('method', Object.entries(METHODS));
  options('salawatInterval', INTERVALS.map(value => [value, intervalLabel(value)]));
  options('reading-size', READING_SIZES.map(value => [value, String(value)]));
  options('azkar-prayer', [['manual', 'جلسة عامة'], ...ADHAN_PRAYERS.map(key => [key, PRAYERS[key]])]);
  $('adhan-prayers').replaceChildren(...ADHAN_PRAYERS.map(key => {
    const label = make('label', undefined, 'check');
    const input = make('input');
    input.type = 'checkbox';
    input.dataset.prayer = key;
    input.addEventListener('change', () => {
      void settings({ adhanPrayers: all('[data-prayer]:checked').map(item => item.dataset.prayer) });
    });
    label.append(input, document.createTextNode(PRAYERS[key]));
    return label;
  }));
  $('tasbih-list').replaceChildren(...TASBIH.map(([text], index) => {
    const button = make('button', undefined, 'counter');
    const counter = make('span');
    counter.id = 'counter-' + index;
    button.append(icon('plus'), make('span', text), counter);
    button.addEventListener('click', () => { void change({ type: 'tasbih', index }); });
    return button;
  }));
  $('stats').replaceChildren(...['تسبيحة', 'ذكر يدوي اليوم', 'تذكير آلي اليوم', 'صفحة مقروءة', 'يوم ورد', 'من المصحف']
    .map((label, index) => {
      const item = make('div', undefined, 'card stat');
      const number = make('strong', '0');
      number.id = 'stat-' + index;
      item.append(icon(['beads', 'spark', 'bell', 'book', 'clock', 'stats'][index]), number, make('span', label));
      return item;
    }));
  all('[data-setting]').forEach(input => input.addEventListener('change', () => {
    const value = input.type === 'checkbox' ? input.checked : input.type === 'range' ? Number(input.value) / 100 :
      ['method', 'school', 'salawatInterval'].includes(input.id) ? Number(input.value) : input.value;
    void settings({ [input.id]: value });
  }));
  $('adhanVolume').addEventListener('input', event => {
    show('volume-display', event.target.value + '%');
    player.setVolume(Number(event.target.value) / 100);
  });
}

function todayAction(type) { return { type, day: localParts(Date.now()).day }; }

async function importBackup(content) {
  try {
    if (content.length > 512_000) throw new Error('Large file');
    const data = JSON.parse(content);
    if (data.format !== 'dhakkirni' || data.version !== 1 || !data.state?.settings || !data.state?.wird ||
        !Array.isArray(data.state.tasbih)) throw new Error('Invalid backup');
    if (!confirm('استيراد النسخة سيستبدل التقدم والإعدادات الحالية. تتابع؟')) return;
    if (await change({ type: 'import', state: data.state })) show('backup-status', 'تم استيراد النسخة.');
  } catch {
    show('backup-status', 'الملف ليس نسخة احتياطية صالحة من ذكّرني.');
  }
}

function bind() {
  $('city').addEventListener('change', async event => {
    locationRequest++;
    $('locate').disabled = false;
    await settings({ city: event.target.value, gps: null });
  });
  $('locate').addEventListener('click', locate);
  $('retry-calendar').addEventListener('click', () => { void refreshCalendar(true); });
  $('reading-size').addEventListener('change', event => { void change({ type: 'readingSize', value: +event.target.value }); });
  $('load-wird').addEventListener('click', readWird);
  $('snooze-wird').addEventListener('click', async () => {
    if (await change(todayAction('snoozeWird'))) show('wird-status', 'تم تأجيل تذكير الورد لمدة ساعة.');
  });
  $('finish-wird').addEventListener('click', async () => {
    const [start, end] = readingRange(state.wird);
    if (await change({ ...todayAction('finishWird'), start, end })) {
      show('wird-status', state.wird.currentPage > end ? 'تم تسجيل إتمام الورد. تقبّل الله منك.' : 'تغيّر الورد. راجع الصفحات ثم حاول مرة أخرى.');
    }
  });
  $('reset-wird').addEventListener('click', () => {
    if (confirm('تبدأ ختمة جديدة من الصفحة الأولى؟ سيتم تصفير تقدم الختمة الحالية.')) void change({ type: 'resetWird' });
  });
  all('[data-azkar]').forEach(button => button.addEventListener('click', () => {
    azkarMode = button.dataset.azkar;
    renderAzkar(Date.now());
  }));
  $('azkar-prayer').addEventListener('change', () => renderAzkar(Date.now()));
  $('reset-azkar').addEventListener('click', () => { void change({ type: 'resetAzkar', scope: azkarScope }); });
  $('reset-tasbih').addEventListener('click', () => {
    if (confirm('تصفير جميع أعداد السبحة؟')) void change({ type: 'resetTasbih' });
  });
  $('manual').addEventListener('click', () => { void change({ type: 'manual' }); });
  $('salawat-now').addEventListener('click', () => { void change({ type: 'manual', salawat: true }); });
  $('new-verse').addEventListener('click', () => { verseIndex = (verseIndex + 1) % VERSES.length; dailyVerse(); });
  $('pause').addEventListener('change', event => {
    const value = event.target.value;
    event.target.value = '';
    if (!value) return;
    const now = Date.now();
    const until = value === 'next' ? nextPrayer(calendar, now)?.at : now + Number(value) * MINUTE;
    if (until) void change({ type: 'pause', until });
    else show('pause-status', 'موعد الصلاة التالية غير متاح بعد.');
  });
  $('resume').addEventListener('click', () => { void change({ type: 'pause', until: 0 }); });
  $('install').addEventListener('click', installApp);
  $('help').addEventListener('click', () => guide('دليل استخدام ذكّرني',
    'اختر مدينتك أو استخدم موقعك لرؤية المواقيت والعد التنازلي واتجاه القبلة.',
    'من الورد، اقرأ الصفحات ثم اضغط «أتممت الورد». تقدر تسجّل الأذكار والتسبيح حتى بدون إنترنت.',
    inChrome ? 'ثبّت الإضافة على Chrome لتستقبل التذكيرات أثناء تشغيل المتصفح.' :
      'من مركز الإشعارات يمكنك تفعيل تنبيهات الجهاز وإرسال اختبار. صوت الأذان يعمل أثناء فتح التطبيق.'));
  $('close-guide').addEventListener('click', () => $('guide').close());
  $('notice-dismiss').addEventListener('click', () => { $('notice').hidden = true; });
  $('notice-open').addEventListener('click', () => { $('notice').hidden = true; });
  $('enable-sound').addEventListener('click', () => { void trySound('dhikr'); });
  $('enable-notifications').addEventListener('click', notificationController.enable);
  $('disable-notifications').addEventListener('click', notificationController.disable);
  $('test-notification').addEventListener('click', notificationController.test);
  $('push-install').addEventListener('click', installApp);
  $('mark-notifications').addEventListener('click', async () => {
    await notificationStore.read();
    await notificationStore.badge();
    void renderInbox();
  });
  all('[data-sound]').forEach(button => button.addEventListener('click', () => { void trySound(button.dataset.sound); }));
  all('[data-stop]').forEach(button => button.addEventListener('click', async () => {
    try {
      if (inChrome) await chromeRequest('stop');
      else {
        if (nativeNotifications) nativeNotifications.stopSound();
        player.stop();
      }
      show('settings-sound', 'تم إيقاف الصوت.');
      show('audio-state', 'تم إيقاف الصوت.');
    } catch { showSoundError(); }
  }));
  $('export').addEventListener('click', () => {
    const content = JSON.stringify({ format: 'dhakkirni', version: 1, state: normalizeState(state, false) }, null, 2);
    if (nativeNotifications) {
      nativeNotifications.exportData(content);
      show('backup-status', 'اختر مكان حفظ النسخة الاحتياطية.');
      return;
    }
    const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
    const link = make('a');
    link.href = url;
    link.download = 'dhakkirni-' + localParts(Date.now()).day + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    show('backup-status', 'تم تجهيز النسخة الاحتياطية للتنزيل.');
  });
  $('import').addEventListener('click', () => {
    if (nativeNotifications) nativeNotifications.importData();
    else $('import-file').click();
  });
  document.addEventListener('dhakkirni-import', ({ detail }) => { if (typeof detail === 'string') void importBackup(detail); });
  $('import-file').addEventListener('change', async event => {
    const [file] = event.target.files;
    event.target.value = '';
    if (!file) return;
    try {
      if (file.size > 512_000) throw new Error('Large file');
      await importBackup(await file.text());
    } catch {
      show('backup-status', 'الملف ليس نسخة احتياطية صالحة من ذكّرني.');
    }
  });
}

async function init() {
  setupControls();
  bind();
  route();
  addEventListener('hashchange', route);
  $('install').hidden = inChrome || Boolean(nativeNotifications) || standalone();
  $('activate-actions').hidden = inChrome;
  const initialState = sync();
  if (inChrome) {
    show('platform-note', 'تعمل التنبيهات أثناء تشغيل Chrome وفق إعدادات النظام.');
    show('push-status', 'إشعارات إضافة Chrome');
    show('push-help', 'تظهر تنبيهات الإضافة أثناء تشغيل Chrome وفق إعدادات الإشعارات في النظام.');
    $('enable-notifications').hidden = true;
    void chrome.tabs.getCurrent().then(tab => { if (!tab) document.body.dataset.extension = 'true'; });
    chrome.storage.onChanged.addListener((updates, area) => { if (area === 'local' && updates.stateV4) void sync(); });
  } else if (nativeNotifications) {
    onWebChange(() => { void sync(); });
    document.addEventListener('dhakkirni-native', () => notificationController.report());
    void notificationController.initialise();
  } else {
    onWebChange(() => { void sync(); });
    notificationController.report();
    addEventListener('beforeinstallprompt', event => { event.preventDefault(); installPrompt = event; });
    addEventListener('appinstalled', () => { $('install').hidden = true; });
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', event => {
        if (event.data?.type === 'reminderView' && ['prayer', 'wird', 'azkar-morning', 'azkar-evening', 'daily', 'notifications'].includes(event.data.view)) {
          location.hash = event.data.view;
        }
        if (event.data?.type === 'inboxChanged') void renderInbox();
      });
      void navigator.serviceWorker.register('./sw.js')
        .then(async () => {
          registration = await navigator.serviceWorker.ready;
          await initialState;
          await notificationController.initialise(registration);
        })
        .catch(() => notifyApp('تعذّر تجهيز التشغيل بدون إنترنت. يمكنك الاستمرار في استخدام التطبيق.'));
    }
  }
  await initialState;
  if (!lastRefresh) void refreshCalendar(true);
  setInterval(() => {
    const now = Date.now();
    if (personalDay !== localParts(now).day) render();
    else refreshPrayerClock(now);
    if (activeView === 'azkar' && azkarScope !== getAzkarScope(now)) renderAzkar(now);
    if (state.snoozedUntil && state.snoozedUntil <= now && activeView === 'wird') syncReadingButtons(now);
  }, 1000);
  setInterval(() => {
    void refreshCalendar();
    if (!inChrome) void webTick();
  }, 12_000);
  addEventListener('online', () => {
    void refreshCalendar(true);
  });
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible') {
      await sync();
      void refreshCalendar();
      if (!inChrome) { notificationController.report(); void webTick(); }
    }
  });
  if (!inChrome) void webTick();
}

void init();
