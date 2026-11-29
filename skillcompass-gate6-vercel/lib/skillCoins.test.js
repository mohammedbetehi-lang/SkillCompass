'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('./skillCoins.js');

test('لا يوجد تقدم محفوظ: رصيد 0 صالح (مستخدم جديد)', () => {
  const r = S.inspectStoredProgress(null);
  assert.equal(r.ok, true);
  assert.equal(r.code, 'absent');
  assert.equal(r.value, 0);
});

test('رصيد صحيح يُقبل كما هو', () => {
  const r = S.inspectStoredProgress(JSON.stringify({ skillCoins: 380 }));
  assert.equal(r.ok, true);
  assert.equal(r.value, 380);
});

test('كل صورة تالفة تُرفض بسبب محدد، ولا تُحوَّل إلى صفر', () => {
  const cases = [
    ['{bad json', 'unreadable_json'],
    ['[]', 'not_object'],
    ['null', 'not_object'],
    ['"text"', 'not_object'],
    [JSON.stringify({ completedLessons: [] }), 'missing'],
    [JSON.stringify({ skillCoins: '40' }), 'not_number'],
    [JSON.stringify({ skillCoins: null }), 'not_number'],
    [JSON.stringify({ skillCoins: { n: 1 } }), 'not_number'],
    [JSON.stringify({ skillCoins: [40] }), 'not_number'],
    [JSON.stringify({ skillCoins: 1.5 }), 'not_integer'],
    [JSON.stringify({ skillCoins: -5 }), 'negative'],
  ];
  for (const [raw, code] of cases) {
    const r = S.inspectStoredProgress(raw);
    assert.equal(r.ok, false, raw);
    assert.equal(r.code, code, raw);
    assert.equal(r.value, undefined, 'لا قيمة بديلة');
    assert.ok(r.detail && r.detail.length > 0, 'تشخيص نصي موجود');
  }
});

test('قيمة "40" النصية لا تُحوَّل تلقائياً إلى الرقم 40', () => {
  const r = S.inspectStoredProgress(JSON.stringify({ skillCoins: '40' }));
  assert.equal(r.ok, false);
  assert.equal(r.value, undefined);
});

test('الفحص لا يعدّل النص المُمرَّر', () => {
  const raw = JSON.stringify({ skillCoins: 'abc', other: 1 });
  const before = raw;
  S.inspectStoredProgress(raw);
  assert.equal(raw, before);
});

test('isTrustedBalance: عدد صحيح آمن >= 0 فقط', () => {
  assert.equal(S.isTrustedBalance(0), true);
  assert.equal(S.isTrustedBalance(380), true);
  for (const bad of ['380', null, undefined, NaN, Infinity, -1, 1.2, {}, [1]]) {
    assert.equal(S.isTrustedBalance(bad), false, String(bad));
  }
});

// ───────── Group B (المرحلة 1): الحفظ المشترك وحماية المكافآت والخصم ─────────

function fakeStorage({ seed = {}, failWrites = 0, silentDrop = false, failReads = 0 } = {}) {
  const map = new Map(Object.entries(seed));
  let writesToFail = failWrites;
  let readsToFail = failReads;
  return {
    map,
    getItem(k) {
      if (readsToFail > 0) {
        readsToFail -= 1;
        throw new Error('SecurityError');
      }
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      if (writesToFail > 0) {
        writesToFail -= 1;
        throw new Error('QuotaExceededError');
      }
      if (!silentDrop) map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

const BONUS_SAMPLE = { profileId: 'pid-1', amount: 100, grantedAt: '2026-11-29T00:00:00.000Z' };

test('inspectStorage يتعامل بأمان مع التخزين الغائب أو الذي يرمي استثناءً', () => {
  assert.equal(S.inspectStorage(null).ok, false);
  assert.equal(S.inspectStorage(null).code, 'storage_unavailable');
  assert.equal(S.inspectStorage(fakeStorage({ failReads: 1 })).code, 'storage_unavailable');
  const s = fakeStorage({ seed: { [S.PROGRESS_KEY]: JSON.stringify({ skillCoins: 25 }) } });
  const ok = S.inspectStorage(s);
  assert.equal(ok.ok, true);
  assert.equal(ok.value, 25);
});

test('preserveProtectedRecords يحافظ على marketingPathBonus وعلامات استلام المحاكاة ولا يعدّل المدخل', () => {
  const storedRaw = JSON.stringify({
    skillCoins: 140,
    marketingPathBonus: BONUS_SAMPLE,
    financeSimulationRewardClaimed: true,
    sim2RewardClaimed: true,
  });
  const partialNext = {
    completedLessons: [1],
    quizPassedLessons: [],
    skillCoins: 150,
    sim2RewardClaimed: false,
  };
  const preserved = S.preserveProtectedRecords(partialNext, storedRaw);
  assert.deepEqual(preserved.marketingPathBonus, BONUS_SAMPLE);
  assert.equal(preserved.financeSimulationRewardClaimed, true);
  assert.equal(preserved.sim2RewardClaimed, true, 'لا يمكن إعادة علامة مستلمة إلى false');
  assert.equal(partialNext.marketingPathBonus, undefined, 'المدخل لم يُعدَّل');
  assert.equal(partialNext.sim2RewardClaimed, false, 'المدخل لم يُعدَّل');
});

test('commitProgress يرفض الكتابة فوق تخزين تالف ويرفض skillCoins الجديد التالف', () => {
  const rawCorrupt = JSON.stringify({ skillCoins: '40' });
  const s1 = fakeStorage({ seed: { [S.PROGRESS_KEY]: rawCorrupt } });
  const r1 = S.commitProgress(s1, { skillCoins: 50 });
  assert.equal(r1.ok, false);
  assert.equal(r1.status, 'invalid_balance');
  assert.equal(r1.code, 'not_number');
  assert.equal(s1.map.get(S.PROGRESS_KEY), rawCorrupt, 'التخزين التالف لم يُمس');

  const rawValid = JSON.stringify({ skillCoins: 40 });
  const s2 = fakeStorage({ seed: { [S.PROGRESS_KEY]: rawValid } });
  for (const bad of ['4060', -1, 1.5, null, undefined, NaN]) {
    const r2 = S.commitProgress(s2, { skillCoins: bad });
    assert.equal(r2.ok, false);
    assert.equal(r2.status, 'invalid_balance');
    assert.equal(s2.map.get(S.PROGRESS_KEY), rawValid, 'لم يُكتب الرصيد غير الصالح');
  }
});

test('claimFlagReward: المنح الموجب يحفظ الرصيد والعلامة معاً ويحافظ على marketingPathBonus ويمنع التكرار', () => {
  const initialStored = {
    completedLessons: [1, 2],
    quizPassedLessons: [1, 2],
    skillCoins: 100,
    progressSkill: 'project',
    marketingPathBonus: BONUS_SAMPLE,
  };
  const s = fakeStorage({ seed: { [S.PROGRESS_KEY]: JSON.stringify(initialStored) } });
  const inMemory = { completedLessons: [1, 2], quizPassedLessons: [1, 2], skillCoins: 100, progressSkill: 'project' };

  const first = S.claimFlagReward({
    storage: s,
    progress: inMemory,
    claimFlag: 'pmSimulationRewardClaimed',
    amount: 40,
  });
  assert.equal(first.ok, true);
  assert.equal(first.status, 'granted');
  assert.equal(first.amount, 40);
  assert.equal(inMemory.skillCoins, 100, 'الكائن الأصلي لم يُعدَّل');
  assert.equal(inMemory.pmSimulationRewardClaimed, undefined);

  const saved = JSON.parse(s.map.get(S.PROGRESS_KEY));
  assert.equal(saved.skillCoins, 140);
  assert.equal(saved.pmSimulationRewardClaimed, true);
  assert.deepEqual(saved.marketingPathBonus, BONUS_SAMPLE, 'سجل مكافأة المسار محفوظ');

  const second = S.claimFlagReward({
    storage: s,
    progress: first.progress,
    claimFlag: 'pmSimulationRewardClaimed',
    amount: 60,
  });
  assert.equal(second.ok, false);
  assert.equal(second.status, 'already_claimed');
  assert.equal(second.amount, 0);
  assert.equal(JSON.parse(s.map.get(S.PROGRESS_KEY)).skillCoins, 140);

  // حتى لو مُرِّر كائن ذاكرة قديم لا يحمل العلامة، تمنع النسخة المحفوظة التكرار
  const stale = S.claimFlagReward({
    storage: s,
    progress: { ...inMemory, skillCoins: 140 },
    claimFlag: 'pmSimulationRewardClaimed',
    amount: 60,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.status, 'already_claimed');
  assert.equal(JSON.parse(s.map.get(S.PROGRESS_KEY)).skillCoins, 140);
});

test('claimFlagReward: مكافأة الصفر تعيد no_reward دون استهلاك فرصة الاستلام', () => {
  const base = { completedLessons: [], quizPassedLessons: [], skillCoins: 30 };
  const s = fakeStorage({ seed: { [S.PROGRESS_KEY]: JSON.stringify(base) } });

  const zero = S.claimFlagReward({
    storage: s,
    progress: base,
    claimFlag: 'sim2RewardClaimed',
    amount: 0,
  });
  assert.equal(zero.ok, false);
  assert.equal(zero.status, 'no_reward');
  assert.equal(zero.amount, 0);
  const afterZero = JSON.parse(s.map.get(S.PROGRESS_KEY));
  assert.equal(afterZero.skillCoins, 30);
  assert.equal(afterZero.sim2RewardClaimed, undefined, 'مكافأة الصفر لم تستهلك العلامة');

  const positive = S.claimFlagReward({
    storage: s,
    progress: base,
    claimFlag: 'sim2RewardClaimed',
    amount: 20,
  });
  assert.equal(positive.ok, true);
  assert.equal(positive.status, 'granted');
  assert.equal(positive.progress.skillCoins, 50);
  assert.equal(positive.progress.sim2RewardClaimed, true);
});

test('claimFlagReward: الرصيد التالف في التخزين أو الذاكرة يعيد invalid_balance دون أي تعديل', () => {
  for (const badRaw of ['{bad', JSON.stringify({ skillCoins: '40' }), JSON.stringify({ skillCoins: -2 }), JSON.stringify({})]) {
    const s = fakeStorage({ seed: { [S.PROGRESS_KEY]: badRaw } });
    const mem = { skillCoins: 40 };
    const r = S.claimFlagReward({ storage: s, progress: mem, claimFlag: 'financeSimulationRewardClaimed', amount: 60 });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'invalid_balance');
    assert.equal(r.amount, 0);
    assert.equal(mem.skillCoins, 40);
    assert.equal(mem.financeSimulationRewardClaimed, undefined);
    assert.equal(s.map.get(S.PROGRESS_KEY), badRaw);
  }

  // تخزين سليم لكن رصيد الذاكرة تالف أو غير متطابق
  const rawValid = JSON.stringify({ skillCoins: 40 });
  for (const badMem of [{ skillCoins: '40' }, { skillCoins: -1 }, { skillCoins: 99 }, {}]) {
    const s = fakeStorage({ seed: { [S.PROGRESS_KEY]: rawValid } });
    const r = S.claimFlagReward({ storage: s, progress: badMem, claimFlag: 'financeSimulationRewardClaimed', amount: 60 });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'invalid_balance');
    assert.equal(s.map.get(S.PROGRESS_KEY), rawValid);
  }
});

test('claimFlagReward: فشل الكتابة أو عدم تطابق قراءة الرجوع يمنع تعديل الذاكرة والعلامة ويسمح بإعادة المحاولة', () => {
  const base = { skillCoins: 50 };
  const rawBase = JSON.stringify(base);

  // (1) استثناء كتابة (QuotaExceededError) ثم نجاح عند المحاولة التالية
  const sQuota = fakeStorage({ seed: { [S.PROGRESS_KEY]: rawBase }, failWrites: 1 });
  const failed = S.claimFlagReward({
    storage: sQuota,
    progress: base,
    claimFlag: 'mktSimulationRewardClaimed',
    amount: 40,
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 'save_failed');
  assert.equal(failed.code, 'write_failed');
  assert.equal(base.skillCoins, 50);
  assert.equal(base.mktSimulationRewardClaimed, undefined);
  assert.equal(sQuota.map.get(S.PROGRESS_KEY), rawBase);

  const retried = S.claimFlagReward({
    storage: sQuota,
    progress: base,
    claimFlag: 'mktSimulationRewardClaimed',
    amount: 40,
  });
  assert.equal(retried.ok, true);
  assert.equal(retried.status, 'granted');
  assert.equal(JSON.parse(sQuota.map.get(S.PROGRESS_KEY)).skillCoins, 90);
  assert.equal(JSON.parse(sQuota.map.get(S.PROGRESS_KEY)).mktSimulationRewardClaimed, true);

  // (2) تجاهل صامت للكتابة (readback_mismatch)
  const sDrop = fakeStorage({ seed: { [S.PROGRESS_KEY]: rawBase }, silentDrop: true });
  const dropped = S.claimFlagReward({
    storage: sDrop,
    progress: base,
    claimFlag: 'mktSimulationRewardClaimed',
    amount: 40,
  });
  assert.equal(dropped.ok, false);
  assert.equal(dropped.status, 'save_failed');
  assert.equal(dropped.code, 'readback_mismatch');
  assert.equal(base.skillCoins, 50);
});

test('claimFlagReward يرفض مفاتيح الـprototype المحجوزة والمبالغ غير الصالحة', () => {
  const s = fakeStorage({ seed: { [S.PROGRESS_KEY]: JSON.stringify({ skillCoins: 10 }) } });
  for (const key of ['__proto__', 'constructor', 'prototype', '']) {
    const r = S.claimFlagReward({ storage: s, progress: { skillCoins: 10 }, claimFlag: key, amount: 20 });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'invalid_claim_flag');
  }
  for (const amt of [-10, 2.5, NaN, '20']) {
    const r = S.claimFlagReward({ storage: s, progress: { skillCoins: 10 }, claimFlag: 'pmSimulationRewardClaimed', amount: amt });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'invalid_amount');
  }
});

test('claimListReward وdeductBalance: حفظ ذري وحماية من التكرار وفشل الحفظ وفساد الرصيد', () => {
  const initial = { completedLessons: [1], quizPassedLessons: [], skillCoins: 20, progressSkill: 'marketing', marketingPathBonus: BONUS_SAMPLE };
  const s = fakeStorage({ seed: { [S.PROGRESS_KEY]: JSON.stringify(initial) }, failWrites: 1 });

  // فشل الحفظ الأول لا يضيف الدرس ولا العملات في الذاكرة
  const failLesson = S.claimListReward({
    storage: s,
    progress: initial,
    listField: 'completedLessons',
    itemId: 2,
    amount: 10,
  });
  assert.equal(failLesson.ok, false);
  assert.equal(failLesson.status, 'save_failed');
  assert.deepEqual(initial.completedLessons, [1]);
  assert.equal(initial.skillCoins, 20);

  // نجاح المحاولة التالية
  const okLesson = S.claimListReward({
    storage: s,
    progress: initial,
    listField: 'completedLessons',
    itemId: 2,
    amount: 10,
  });
  assert.equal(okLesson.ok, true);
  assert.equal(okLesson.status, 'granted');
  assert.deepEqual(okLesson.progress.completedLessons, [1, 2]);
  assert.equal(okLesson.progress.skillCoins, 30);

  // منع التكرار لنفس الدرس
  const dupLesson = S.claimListReward({
    storage: s,
    progress: okLesson.progress,
    listField: 'completedLessons',
    itemId: 2,
    amount: 10,
  });
  assert.equal(dupLesson.ok, false);
  assert.equal(dupLesson.status, 'already_claimed');

  // خصم آمن ضمن الرصيد ورفض تجاوز الرصيد
  const overSpend = S.deductBalance({ storage: s, progress: okLesson.progress, amount: 35 });
  assert.equal(overSpend.ok, false);
  assert.equal(overSpend.code, 'exceeds_balance');

  const deducted = S.deductBalance({ storage: s, progress: okLesson.progress, amount: 12 });
  assert.equal(deducted.ok, true);
  assert.equal(deducted.status, 'deducted');
  assert.equal(deducted.progress.skillCoins, 18);
  assert.deepEqual(JSON.parse(s.map.get(S.PROGRESS_KEY)).marketingPathBonus, BONUS_SAMPLE);
});

test('inspectContext يتحقق من صلاحية التخزين والذاكرة وتطابقهما دون كسر المستخدم الجديد', () => {
  // مستخدم جديد بلا بيانات محفوظة بعد
  const emptyStorage = fakeStorage();
  const newUserCheck = S.inspectContext(emptyStorage, { skillCoins: 0 });
  assert.equal(newUserCheck.ok, true);
  assert.equal(newUserCheck.code, 'absent');
  assert.equal(newUserCheck.value, 0);

  // تخزين برصيد 100 وذاكرة برصيد 100 -> صالح
  const syncedStorage = fakeStorage({ seed: { [S.PROGRESS_KEY]: JSON.stringify({ skillCoins: 100 }) } });
  const syncedCheck = S.inspectContext(syncedStorage, { skillCoins: 100 });
  assert.equal(syncedCheck.ok, true);
  assert.equal(syncedCheck.code, 'ok');
  assert.equal(syncedCheck.value, 100);

  // تخزين برصيد 100 وذاكرة برصيد 110 -> غير صالح (balance_mismatch)
  const mismatchCheck = S.inspectContext(syncedStorage, { skillCoins: 110 });
  assert.equal(mismatchCheck.ok, false);
  assert.equal(mismatchCheck.code, 'balance_mismatch');
  assert.equal(mismatchCheck.value, undefined);
});

test('نجاح setItem ثم رمي getItem لاستثناء: فصل readback_failed عن write_failed واستعادة مشروطة بدون ضمان وهمي', () => {
  const initialRaw = JSON.stringify({ skillCoins: 50 });

  // (أ) خطأ قراءة عابر بعد setItem مباشر ثم نجاح الاستعادة والتحقق منها
  {
    const map = new Map([[S.PROGRESS_KEY, initialRaw]]);
    let throwNextGetAfterSet = false;
    let armed = true;
    const transientStorage = {
      map,
      getItem(k) {
        if (throwNextGetAfterSet) {
          throwNextGetAfterSet = false;
          throw new Error('ReadbackInterrupted');
        }
        return map.has(k) ? map.get(k) : null;
      },
      setItem(k, v) {
        map.set(k, String(v));
        if (armed) {
          armed = false;
          throwNextGetAfterSet = true;
        }
      },
      removeItem(k) { map.delete(k); },
    };

    const mem = { skillCoins: 50 };
    const r = S.claimFlagReward({
      storage: transientStorage,
      progress: mem,
      claimFlag: 'pmSimulationRewardClaimed',
      amount: 40,
    });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'save_failed');
    assert.equal(r.code, 'readback_failed', 'فُصل خطأ قراءة التحقق عن خطأ الكتابة');
    assert.equal(r.restored, true);
    assert.equal(r.rollback, 'restored');
    assert.equal(r.storageUncertain, false);
    assert.equal(S.isStorageUncertain(transientStorage), false);
    assert.equal(mem.skillCoins, 50);
    assert.equal(map.get(S.PROGRESS_KEY), initialRaw, 'استُعيدت القيمة السابقة وتم التحقق منها');
  }

  // (ب) تعطل قراءة التخزين بالكامل بعد setItem: لا يُعلَن نجاح الحفظ ولا يُدَّعى ضمان التراجع ويُفعَّل قفل عدم اليقين
  {
    const map = new Map([[S.PROGRESS_KEY, initialRaw]]);
    let brokenReads = false;
    const deadReadStorage = {
      map,
      getItem(k) {
        if (brokenReads) throw new Error('StorageReadDead');
        return map.has(k) ? map.get(k) : null;
      },
      setItem(k, v) {
        map.set(k, String(v));
        brokenReads = true;
      },
      removeItem(k) { map.delete(k); },
    };

    const mem = { skillCoins: 50 };
    const r = S.claimFlagReward({
      storage: deadReadStorage,
      progress: mem,
      claimFlag: 'pmSimulationRewardClaimed',
      amount: 40,
    });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'save_failed');
    assert.equal(r.code, 'readback_failed');
    assert.equal(r.restored, false, 'لا يدّعي نجاح الاستعادة حين يتعذر التحقق');
    assert.equal(r.rollback, 'rollback_unverified');
    assert.equal(r.storageUncertain, true);
    assert.equal(S.isStorageUncertain(deadReadStorage), true);
    assert.equal(mem.skillCoins, 50);
  }
});

test('قفل storage_uncertain في SkillCoins: يبقى فعالاً حتى بعد عودة getItem للعمل ويحظر المنح والخصم والحفظ', () => {
  const initialRaw = JSON.stringify({ skillCoins: 50, completedLessons: [], quizPassedLessons: [], progressSkill: 'marketing' });
  const map = new Map([[S.PROGRESS_KEY, initialRaw]]);
  let failReadOnce = false;
  let failRollbackWriteOnce = false;
  let armed = true;

  const storage = {
    map,
    getItem(k) {
      if (failReadOnce) {
        failReadOnce = false;
        throw new Error('ReadbackFailed');
      }
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      if (failRollbackWriteOnce) {
        failRollbackWriteOnce = false;
        throw new Error('RollbackWriteFailed');
      }
      map.set(k, String(v));
      if (armed) {
        armed = false;
        failReadOnce = true;
        failRollbackWriteOnce = true;
      }
    },
    removeItem(k) { map.delete(k); },
  };

  const mem = { skillCoins: 50, completedLessons: [], quizPassedLessons: [], progressSkill: 'marketing' };
  const first = S.claimFlagReward({
    storage,
    progress: mem,
    claimFlag: 'financeSimulationRewardClaimed',
    amount: 60,
  });
  assert.equal(first.ok, false);
  assert.equal(first.status, 'save_failed');
  assert.equal(first.code, 'readback_failed');
  assert.equal(first.restored, false);
  assert.equal(first.rollback, 'rollback_write_failed');
  assert.equal(first.storageUncertain, true);
  assert.equal(mem.skillCoins, 50, 'لم تتعدل الذاكرة عند فشل العملية');

  // الآن كل من getItem وsetItem عادا للعمل، والقيمة الجديدة 110 موجودة في التخزين، لكن القفل يبقى فعالاً
  assert.equal(JSON.parse(storage.getItem(S.PROGRESS_KEY)).skillCoins, 110);
  const ctx = S.inspectContext(storage, mem);
  assert.equal(ctx.ok, false);
  assert.equal(ctx.code, 'storage_uncertain');

  const blockedFlag = S.claimFlagReward({ storage, progress: mem, claimFlag: 'pmSimulationRewardClaimed', amount: 40 });
  assert.equal(blockedFlag.ok, false);
  assert.equal(blockedFlag.status, 'invalid_balance');
  assert.equal(blockedFlag.code, 'storage_uncertain');
  assert.equal(blockedFlag.storageUncertain, true);

  const blockedList = S.claimListReward({ storage, progress: mem, listField: 'completedLessons', itemId: 1, amount: 10 });
  assert.equal(blockedList.ok, false);
  assert.equal(blockedList.code, 'storage_uncertain');

  const blockedDeduct = S.deductBalance({ storage, progress: mem, amount: 10 });
  assert.equal(blockedDeduct.ok, false);
  assert.equal(blockedDeduct.code, 'storage_uncertain');

  const blockedCommit = S.commitProgress(storage, { ...mem, skillCoins: 50 });
  assert.equal(blockedCommit.ok, false);
  assert.equal(blockedCommit.code, 'storage_uncertain');
  assert.equal(mem.skillCoins, 50);
});
