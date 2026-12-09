/* Lift Lab Cloud Sync client adapter.
 * Include only inside Telegram Mini App. Do not put bot token here.
 * Configure window.LIFT_LAB_CLOUD_URL with the deployed Apps Script /exec URL.
 */
(function (global) {
  'use strict';
  const SHADOW_KEY = 'lift_lab_cloud_sync_shadow_v1';
  const MAX_RECORDS = 6000;
  function allowed(key, uid) {
    const suffix = '_tg_' + uid;
    return key.endsWith(suffix) && (
      /^gym_master_(?:exercises|logs|templates|body)_tg_\d+$/.test(key) ||
      /^gym_app_version_tg_\d+$/.test(key) ||
      /^gym_kbdz_\d{4}-\d{2}-\d{2}_tg_\d+$/.test(key) ||
      /^lift_lab_(?:archived_exercises|exercise_groups|nutrition_profile)_tg_\d+$/.test(key)
    );
  }
  function getShadow() {
    try { return JSON.parse(localStorage.getItem(SHADOW_KEY) || '{}'); }
    catch (_) { return {}; }
  }
  function getLocal(uid) {
    const out = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && allowed(key, uid)) out[key] = localStorage.getItem(key);
    }
    return out;
  }
  async function request(url, initData, action, changes) {
    const response = await fetch(url, {
      method: 'POST', redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ initData: initData, action: action, changes: changes || [] })
    });
    if (!response.ok) throw new Error('HTTP_' + response.status);
    const result = await response.json();
    if (!result || result.ok !== true) {
      if (result && result.conflict) return result;
      if (result && result.error) {
        const diagnostic = [result.error, result.stage ? 'stage=' + result.stage : '', result.detail ? 'detail=' + result.detail : '', result.logError ? 'log=' + result.logError : '']
          .filter(Boolean).join(' | ');
        throw new Error(diagnostic || 'CLOUD_REQUEST_FAILED');
      }
      throw new Error('CLOUD_REQUEST_FAILED');
    }
    return result;
  }
  async function sync() {
    const url = String(global.LIFT_LAB_CLOUD_URL || '').trim();
    const tg = global.Telegram && global.Telegram.WebApp;
    const initData = tg && tg.initData;
    const uid = tg && tg.initDataUnsafe && tg.initDataUnsafe.user && String(tg.initDataUnsafe.user.id || '');
    if (!url || !/^https:\/\//i.test(url)) throw new Error('CLOUD_URL_NOT_CONFIGURED');
    if (!initData || !/^\d{1,20}$/.test(uid || '')) throw new Error('TELEGRAM_CONTEXT_REQUIRED');

    const pulled = await request(url, initData, 'pull');
    const remote = pulled.records || {};
    const local = getLocal(uid);
    const shadow = getShadow();
    const keys = new Set([...Object.keys(local), ...Object.keys(remote), ...Object.keys(shadow)]);
    const changes = [];
    const apply = {};
    const nextShadow = {};
    const conflicts = [];

    keys.forEach(key => {
      if (!allowed(key, uid)) return;
      const base = shadow[key] || null;
      const lExists = Object.prototype.hasOwnProperty.call(local, key);
      const lData = lExists ? local[key] : null;
      const r = remote[key] || null;
      const rExists = !!r && !r.deleted;
      const rData = rExists ? r.data : null;
      const rRevision = r ? Number(r.revision) || 0 : 0;
      const baseRevision = base ? Number(base.revision) || 0 : 0;
      const localChanged = base ? lData !== base.data : lExists;
      const remoteChanged = base ? rRevision !== baseRevision : rExists;

      if (!base) {
        if (lExists && rExists && lData !== rData) { conflicts.push(key); return; }
        if (lExists && !rExists) changes.push({ key, data: lData, deleted: false, baseRevision: rRevision });
        else if (!lExists && rExists) apply[key] = rData;
      } else if (localChanged && remoteChanged && lData !== rData) {
        conflicts.push(key); return;
      } else if (localChanged && !remoteChanged) {
        changes.push({ key, data: lData, deleted: !lExists, baseRevision: rRevision });
      } else if (!localChanged && remoteChanged) {
        if (rExists) apply[key] = rData; else apply[key] = null;
      }
    });
    if (conflicts.length) return { ok: false, conflict: true, keys: conflicts };

    if (changes.length) {
      if (changes.length > MAX_RECORDS) throw new Error('TOO_MANY_CHANGES');
      const pushed = await request(url, initData, 'push', changes);
      if (pushed.conflict) return { ok: false, conflict: true, keys: pushed.conflicts.map(x => x.key) };
    }

    Object.keys(apply).forEach(key => {
      if (apply[key] === null) localStorage.removeItem(key);
      else localStorage.setItem(key, apply[key]);
    });

    // Refresh server snapshot after writes, then persist the exact revision baseline.
    const finalPull = changes.length ? await request(url, initData, 'pull') : pulled;
    const finalRemote = finalPull.records || {};
    Object.keys(finalRemote).forEach(key => {
      if (allowed(key, uid)) nextShadow[key] = { data: finalRemote[key].deleted ? null : finalRemote[key].data, revision: Number(finalRemote[key].revision) || 0 };
    });
    // Include local keys that are not on the server only when they were not deleted.
    const finalLocal = getLocal(uid);
    Object.keys(finalLocal).forEach(key => {
      if (!nextShadow[key]) nextShadow[key] = { data: finalLocal[key], revision: 0 };
    });
    localStorage.setItem(SHADOW_KEY, JSON.stringify(nextShadow));
    return { ok: true, pulled: Object.keys(apply).length, pushed: changes.length };
  }
  global.LiftLabCloudSync = { sync: sync };
})(window);
