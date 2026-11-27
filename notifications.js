import './notification-store.js';

export const nativeNotifications = globalThis.DhakkirniAndroid ?? null;
const store = globalThis.DhakkirniNotificationStore;

export const notificationStore = nativeNotifications ? {
  async inbox() { return JSON.parse(nativeNotifications.getHistory()); },
  async read(id) { nativeNotifications.markRead(id ?? ''); },
  async badge() { return (await this.inbox()).filter(item => item.unread).length; },
} : store;

export function makeNotificationController(onChange) {
  let registration;
  let localOff = false;
  let busy = false;
  function permission() { return globalThis.Notification?.permission ?? 'unsupported'; }
  function standalone() { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; }
  function report(feedback = '') {
    if (nativeNotifications) {
      const state = JSON.parse(nativeNotifications.getNotificationState());
      onChange({ native: true, ready: true, busy, feedback, ...state });
      return;
    }
    const needsInstall = (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) && !standalone();
    onChange({
      ready: Boolean(registration?.active), local: permission() === 'granted' && !localOff,
      denied: permission() === 'denied', unsupported: permission() === 'unsupported', needsInstall, busy, feedback,
    });
  }

  async function initialise(reg) {
    registration = reg;
    if (!nativeNotifications) {
      try { localOff = (await store.meta()).localOff === true; } catch { /* Permission can still be used. */ }
    }
    report();
  }

  async function enable() {
    if (nativeNotifications) {
      nativeNotifications.enableNotifications();
      report();
      return;
    }
    if (!registration?.active || busy || !globalThis.Notification) return;
    try {
      const permissionRequest = Notification.requestPermission();
      busy = true;
      report();
      if (await permissionRequest !== 'granted') { report('اسمح بالإشعارات من إعدادات الجهاز أو المتصفح.'); return; }
      localOff = false;
      try { await store.meta(record => ({ ...record, localOff })); } catch { /* Applies to this session. */ }
      report('تم تفعيل التنبيهات أثناء فتح التطبيق.');
    } catch {
      report('تعذّر تفعيل الإشعارات من هذا المتصفح.');
    } finally { busy = false; report(); }
  }

  async function disable() {
    if (nativeNotifications) nativeNotifications.disableNotifications();
    else {
      localOff = true;
      try { await store.meta(record => ({ ...record, localOff })); } catch { /* Applies to this session. */ }
    }
    report('تم إيقاف الإشعارات على هذا الجهاز.');
  }

  async function test() {
    if (nativeNotifications) {
      report(nativeNotifications.scheduleNotificationTest() ? 'سيظهر إشعار الاختبار بعد نحو 5 ثوانٍ. يمكنك إغلاق التطبيق الآن.' :
        'اسمح بالإشعارات من إعدادات الجهاز أولًا.');
      return;
    }
    if (!registration?.active || permission() !== 'granted' || localOff || busy) return;
    busy = true;
    report();
    const event = { id: 'test:' + Date.now(), view: 'notifications', title: 'إشعارات ذكّرني تعمل', body: 'وصل إشعار أثناء فتح التطبيق.' };
    try {
      await registration.showNotification(event.title, {
        tag: event.id, body: event.body, icon: './icons/icon192.png', badge: './icons/notification-badge.png',
        data: { view: event.view, id: event.id }, lang: 'ar', dir: 'rtl',
      });
      await store.save(event);
      await store.badge();
      report('تم عرض إشعار الاختبار أثناء فتح التطبيق.');
    } catch {
      report('تعذّر عرض إشعار الاختبار.');
    } finally { busy = false; report(); }
  }

  return {
    initialise, enable, disable, test, report,
    allowsLocal: () => !nativeNotifications && permission() === 'granted' && !localOff,
  };
}
