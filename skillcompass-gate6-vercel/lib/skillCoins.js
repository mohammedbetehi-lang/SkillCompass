// فحص رصيد SkillCoins المحفوظ وآلية الحفظ والمنح المشتركة الآمنة.
// الحكم: ok=true فقط لرصيد صحيح (عدد صحيح آمن >= 0) أو لعدم وجود تقدم محفوظ أصلاً (مستخدم جديد).
// أي شيء آخر ok=false مع code يشخّص السبب، وعلى الصفحة أن تمتنع عن منح أو خصم أو كتابة التقدم.
// كل منح أو خصم يُكتب مع علامة الاستلام دفعة واحدة في مفتاح التقدم مع التحقق بقراءة الرجوع (readback)،
// ولا يُعدَّل كائن التقدم الأصلي عند الفشل، ويُحافظ دائماً على marketingPathBonus وعلامات الاستلام السابقة.
// يعمل في المتصفح (window.SkillCoins) وفي Node.js (module.exports) للاختبار.
(function () {
'use strict';
const PROGRESS_KEY = 'skillcompass_progress';
const BONUS_RECORD_FIELD = 'marketingPathBonus';
const PROTECTED_CLAIM_FLAGS = Object.freeze([
  'financeSimulationRewardClaimed',
  'pmSimulationRewardClaimed',
  'sim2RewardClaimed',
  'mktSimulationRewardClaimed',
]);
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// قفل عدم يقين التخزين ضمن الجلسة الحالية لكل (storage, key):
// يُفعَّل عند نجاح setItem ثم فشل readback ثم فشل الاستعادة أو تعذر التحقق منها،
// ولا يُرفع تلقائياً بعودة getItem للعمل داخل الجلسة نفسها.
const uncertainStorageKeys = new WeakMap();

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function markStorageUncertain(storage, progressKey, info) {
  if (!storage || (typeof storage !== 'object' && typeof storage !== 'function')) return null;
  const key = progressKey || PROGRESS_KEY;
  let keyMap = uncertainStorageKeys.get(storage);
  if (!keyMap) {
    keyMap = new Map();
    uncertainStorageKeys.set(storage, keyMap);
  }
  const entry = {
    ok: false,
    code: 'storage_uncertain',
    value: undefined,
    rollback: (info && info.rollback) || null,
    writeErrorCode: (info && info.code) || null,
    detail: (info && info.detail) || 'حالة التخزين المحلي غير مؤكدة بعد فشل التحقق والاستعادة في هذه الجلسة',
  };
  keyMap.set(key, entry);
  return { ...entry };
}

function getStorageUncertainty(storage, progressKey) {
  if (!storage || (typeof storage !== 'object' && typeof storage !== 'function')) return null;
  const keyMap = uncertainStorageKeys.get(storage);
  if (!keyMap) return null;
  const entry = keyMap.get(progressKey || PROGRESS_KEY);
  return entry ? { ...entry } : null;
}

function isStorageUncertain(storage, progressKey) {
  return Boolean(getStorageUncertainty(storage, progressKey));
}

function isSafeKey(k) {
  return typeof k === 'string' && k.trim() !== '' && !RESERVED_KEYS.has(k);
}

function defineOwn(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
  return target;
}

function clonePlainWith(base, extraFields) {
  const out = {};
  Object.keys(base).forEach((k) => {
    defineOwn(out, k, base[k]);
  });
  if (isPlainObject(extraFields)) {
    Object.keys(extraFields).forEach((k) => {
      if (!RESERVED_KEYS.has(k)) defineOwn(out, k, extraFields[k]);
    });
  }
  return out;
}

// وصف قصير للقيمة التالفة للتشخيص فقط (لا يُستخدم في الحساب)
function describe(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return 'number:' + String(v);
  if (typeof v === 'string') return 'string(' + v.length + ' chars)';
  return typeof v;
}

// raw: النص الخام كما هو في التخزين (أو null). لا يعدّله ولا يكتب فيه.
function inspectStoredProgress(raw) {
  if (raw === null || raw === undefined) {
    return { ok: true, code: 'absent', value: 0, detail: 'لا يوجد تقدم محفوظ (مستخدم جديد)' };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { ok: false, code: 'unreadable_json', value: undefined, detail: 'بيانات التقدم ليست JSON صالحاً' };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, code: 'not_object', value: undefined, detail: 'بيانات التقدم ليست كائناً: ' + describe(parsed) };
  }
  if (!Object.prototype.hasOwnProperty.call(parsed, 'skillCoins')) {
    return { ok: false, code: 'missing', value: undefined, detail: 'حقل skillCoins غير موجود في تقدم محفوظ' };
  }
  const v = parsed.skillCoins;
  if (typeof v !== 'number') {
    return { ok: false, code: 'not_number', value: undefined, detail: 'skillCoins ليس رقماً: ' + describe(v) };
  }
  if (!Number.isSafeInteger(v)) {
    return { ok: false, code: 'not_integer', value: undefined, detail: 'skillCoins ليس عدداً صحيحاً آمناً: ' + String(v) };
  }
  if (v < 0) {
    return { ok: false, code: 'negative', value: undefined, detail: 'skillCoins سالب: ' + String(v) };
  }
  return { ok: true, code: 'ok', value: v, detail: 'رصيد صالح' };
}

// يفحص التخزين الفعلي بأمان دون رمي استثناءات إن كان التخزين معطلاً.
function inspectStorage(storage, progressKey) {
  if (!storage || typeof storage.getItem !== 'function') {
    return { ok: false, code: 'storage_unavailable', value: undefined, detail: 'التخزين المحلي غير متاح' };
  }
  const key = progressKey || PROGRESS_KEY;
  let raw;
  try {
    raw = storage.getItem(key);
  } catch (e) {
    return { ok: false, code: 'storage_unavailable', value: undefined, detail: 'تعذرت قراءة التخزين المحلي' };
  }
  return inspectStoredProgress(raw);
}

// فحص قيمة الرصيد داخل كائن التقدم في الذاكرة (مثلاً قبل منح المكافأة)
function isTrustedBalance(v) {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

function describeMemoryBalanceFailure(progress) {
  if (!isPlainObject(progress)) {
    return { code: 'not_object', detail: 'كائن التقدم في الذاكرة غير صالح' };
  }
  if (!Object.prototype.hasOwnProperty.call(progress, 'skillCoins')) {
    return { code: 'missing', detail: 'حقل skillCoins غير موجود في الذاكرة' };
  }
  const v = progress.skillCoins;
  if (typeof v !== 'number') {
    return { code: 'not_number', detail: 'skillCoins في الذاكرة ليس رقماً: ' + describe(v) };
  }
  if (!Number.isSafeInteger(v)) {
    return { code: 'not_integer', detail: 'skillCoins في الذاكرة ليس عدداً صحيحاً آمناً: ' + String(v) };
  }
  return { code: 'negative', detail: 'skillCoins في الذاكرة سالب: ' + String(v) };
}

// يفحص سلامة السياق كاملاً: قفل عدم يقين التخزين في الجلسة أولاً، ثم صلاحية الرصيد في التخزين الحي،
// وصلاحيته في الذاكرة، وتطابق الرصيدين عند وجود بيانات محفوظة (دون كسر حالة المستخدم الجديد absent).
function inspectContext(storage, progress, progressKey) {
  const uncertain = getStorageUncertainty(storage, progressKey);
  if (uncertain) {
    return uncertain;
  }
  const storedCheck = inspectStorage(storage, progressKey);
  if (!storedCheck.ok) {
    return storedCheck;
  }
  if (!isPlainObject(progress) || !Object.prototype.hasOwnProperty.call(progress, 'skillCoins') || !isTrustedBalance(progress.skillCoins)) {
    const diag = describeMemoryBalanceFailure(progress);
    return { ok: false, code: diag.code, value: undefined, detail: diag.detail };
  }
  if (storedCheck.code === 'ok' && storedCheck.value !== progress.skillCoins) {
    return {
      ok: false,
      code: 'balance_mismatch',
      value: undefined,
      detail: 'عدم تطابق رصيد الذاكرة (' + String(progress.skillCoins) + ') مع الرصيد المحفوظ (' + String(storedCheck.value) + ')',
    };
  }
  return {
    ok: true,
    code: storedCheck.code,
    value: progress.skillCoins,
    detail: storedCheck.detail,
  };
}

// علامة الاستلام لمكافأة لمرة واحدة: تُعد مستلمة إذا وُجدت بقيمة غير false/null/undefined
// (القيم التالفة مثل نص أو كائن تمنع التكرار أيضاً كما في MarketingBonus).
function isClaimedFlag(progress, claimFlag) {
  if (!isSafeKey(claimFlag) || !isPlainObject(progress)) return false;
  if (!Object.prototype.hasOwnProperty.call(progress, claimFlag)) return false;
  const v = progress[claimFlag];
  return v !== false && v !== undefined && v !== null;
}

// يحافظ على سجل marketingPathBonus وعلامات استلام مكافآت المحاكاة الموجودة في التخزين
// حتى لا تمحوها كتابة جزئية أو كائن قديم. لا يعدّل المدخلات.
function preserveProtectedRecords(nextProgress, storedRaw, extraFlags) {
  if (!isPlainObject(nextProgress) || typeof storedRaw !== 'string') return nextProgress;
  let stored;
  try {
    stored = JSON.parse(storedRaw);
  } catch (e) {
    return nextProgress;
  }
  if (!isPlainObject(stored)) return nextProgress;

  let copy = null;
  const ensureCopy = () => {
    if (!copy) copy = clonePlainWith(nextProgress, null);
    return copy;
  };

  const nextHasBonus = Object.prototype.hasOwnProperty.call(nextProgress, BONUS_RECORD_FIELD) &&
    nextProgress[BONUS_RECORD_FIELD] !== undefined;
  if (!nextHasBonus && Object.prototype.hasOwnProperty.call(stored, BONUS_RECORD_FIELD) && stored[BONUS_RECORD_FIELD] !== undefined) {
    defineOwn(ensureCopy(), BONUS_RECORD_FIELD, stored[BONUS_RECORD_FIELD]);
  }

  const flags = Array.isArray(extraFlags)
    ? [...new Set([...PROTECTED_CLAIM_FLAGS, ...extraFlags.filter(isSafeKey)])]
    : PROTECTED_CLAIM_FLAGS;
  for (let i = 0; i < flags.length; i += 1) {
    const flag = flags[i];
    if (!isClaimedFlag(nextProgress, flag) && isClaimedFlag(stored, flag)) {
      defineOwn(ensureCopy(), flag, stored[flag]);
    }
  }

  return copy || nextProgress;
}

// حفظ قيمة واحدة في التخزين مع فصل خطأ الكتابة (write_failed) عن خطأ قراءة التحقق (readback_failed)
// وعدم تطابق القراءة (readback_mismatch). لا يُعلَن النجاح إلا بعد تحقق القراءة فعلياً.
function commitValue(storage, key, value) {
  if (!storage || typeof storage.setItem !== 'function' || typeof storage.getItem !== 'function') {
    return { ok: false, code: 'storage_unavailable', wrote: false };
  }
  let raw;
  try {
    raw = JSON.stringify(value);
  } catch (e) {
    return { ok: false, code: 'serialize_failed', wrote: false };
  }
  if (typeof raw !== 'string') {
    return { ok: false, code: 'serialize_failed', wrote: false };
  }
  try {
    storage.setItem(key, raw);
  } catch (e) {
    return { ok: false, code: 'write_failed', wrote: false };
  }
  let readBack;
  try {
    readBack = storage.getItem(key);
  } catch (e) {
    return { ok: false, code: 'readback_failed', wrote: true };
  }
  if (readBack !== raw) {
    return { ok: false, code: 'readback_mismatch', wrote: true };
  }
  return { ok: true, code: 'saved', raw, wrote: true };
}

// محاولة استعادة القيمة السابقة عند كتابة غير مؤكدة، مع التحقق من نجاح الاستعادة نفسها.
// لا تدّعي ضمان التراجع إن فشل التخزين أو تعذر التحقق من الاستعادة.
function restorePreviousProgress(storage, key, storedRaw) {
  if (!storage) {
    return { ok: false, status: 'rollback_unavailable' };
  }
  try {
    if (storedRaw === null || storedRaw === undefined) {
      if (typeof storage.removeItem === 'function') {
        storage.removeItem(key);
      } else if (typeof storage.getItem !== 'function') {
        return { ok: false, status: 'rollback_unavailable' };
      }
    } else {
      if (typeof storage.setItem !== 'function') {
        return { ok: false, status: 'rollback_unavailable' };
      }
      storage.setItem(key, storedRaw);
    }
  } catch (e) {
    return { ok: false, status: 'rollback_write_failed' };
  }
  if (typeof storage.getItem !== 'function') {
    return { ok: false, status: 'rollback_unverified' };
  }
  try {
    const afterRestore = storage.getItem(key);
    const expected = storedRaw === undefined ? null : storedRaw;
    if (afterRestore !== expected) {
      if ((storedRaw === null || storedRaw === undefined) && typeof storage.removeItem !== 'function') {
        return { ok: false, status: 'rollback_unavailable' };
      }
      return { ok: false, status: 'rollback_mismatch' };
    }
    return { ok: true, status: 'restored' };
  } catch (e) {
    return { ok: false, status: 'rollback_unverified' };
  }
}

// حفظ كائن التقدم بأمان بالاعتماد على فحص التخزين الحي دائماً:
// يرفض الكتابة فوق رصيد تالف أو بحقل skillCoins غير صالح، ويحافظ على السجلات المحمية،
// ويتأكد بقراءة الرجوع، ويحاول استعادة القيمة السابقة مع الإبلاغ الدقيق إن كانت نتيجة الكتابة غير مؤكدة.
function commitProgress(storage, nextProgress, opts) {
  const options = opts || {};
  const key = options.progressKey || PROGRESS_KEY;
  const priorUncertain = getStorageUncertainty(storage, key);
  if (priorUncertain) {
    return {
      ok: false,
      status: 'invalid_balance',
      code: 'storage_uncertain',
      rollback: 'not_needed',
      restored: null,
      storageUncertain: true,
      detail: priorUncertain.detail,
      progress: null,
    };
  }
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
    return {
      ok: false,
      status: 'save_failed',
      code: 'storage_unavailable',
      rollback: 'not_needed',
      restored: null,
      storageUncertain: false,
      detail: 'التخزين المحلي غير متاح',
      progress: null,
    };
  }
  let storedRaw;
  try {
    storedRaw = storage.getItem(key);
  } catch (e) {
    return {
      ok: false,
      status: 'save_failed',
      code: 'read_failed',
      rollback: 'not_needed',
      restored: null,
      storageUncertain: false,
      detail: 'تعذرت قراءة التقدم المحفوظ',
      progress: null,
    };
  }
  const storedCheck = inspectStoredProgress(storedRaw);
  if (!storedCheck.ok) {
    return {
      ok: false,
      status: 'invalid_balance',
      code: storedCheck.code,
      rollback: 'not_needed',
      restored: null,
      storageUncertain: false,
      detail: storedCheck.detail,
      progress: null,
    };
  }
  if (!isPlainObject(nextProgress) || !Object.prototype.hasOwnProperty.call(nextProgress, 'skillCoins') || !isTrustedBalance(nextProgress.skillCoins)) {
    return {
      ok: false,
      status: 'invalid_balance',
      code: 'untrusted_next_balance',
      rollback: 'not_needed',
      restored: null,
      storageUncertain: false,
      detail: 'قيمة skillCoins المراد حفظها غير صالحة',
      progress: null,
    };
  }

  let prepared = preserveProtectedRecords(nextProgress, storedRaw, options.protectedFlags);
  if (typeof options.keepBonusRecord === 'function') {
    prepared = options.keepBonusRecord(prepared, storedRaw);
  }
  if (!isPlainObject(prepared) || !isTrustedBalance(prepared.skillCoins)) {
    return {
      ok: false,
      status: 'invalid_balance',
      code: 'untrusted_next_balance',
      rollback: 'not_needed',
      restored: null,
      storageUncertain: false,
      detail: 'قيمة skillCoins بعد التحضير غير صالحة',
      progress: null,
    };
  }

  const res = commitValue(storage, key, prepared);
  if (!res.ok) {
    if (!res.wrote) {
      return {
        ok: false,
        status: 'save_failed',
        code: res.code,
        rollback: 'not_needed',
        restored: null,
        storageUncertain: false,
        detail: 'فشلت كتابة التقدم في التخزين المحلي',
        progress: null,
      };
    }
    const rb = restorePreviousProgress(storage, key, storedRaw);
    const detail = rb.ok
      ? 'فشل التحقق من قراءة الرجوع بعد الكتابة؛ تمت استعادة القيمة السابقة وتأكيدها'
      : 'فشل التحقق من قراءة الرجوع بعد الكتابة وتعذر تأكيد استعادة القيمة السابقة (' + rb.status + ')';
    if (!rb.ok) {
      markStorageUncertain(storage, key, { code: res.code, rollback: rb.status, detail });
    }
    return {
      ok: false,
      status: 'save_failed',
      code: res.code,
      rollback: rb.status,
      restored: rb.ok,
      storageUncertain: !rb.ok,
      detail,
      progress: null,
    };
  }
  return { ok: true, status: 'saved', code: 'saved', rollback: 'not_needed', restored: null, storageUncertain: false, progress: prepared };
}

function verifyTrustedContext(storage, progress, progressKey) {
  const key = progressKey || PROGRESS_KEY;
  const uncertain = getStorageUncertainty(storage, key);
  if (uncertain) {
    return {
      ok: false,
      status: 'invalid_balance',
      code: 'storage_uncertain',
      storageUncertain: true,
      detail: uncertain.detail,
    };
  }
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
    return {
      ok: false,
      status: 'save_failed',
      code: 'storage_unavailable',
      detail: 'التخزين المحلي غير متاح',
    };
  }
  let storedRaw;
  try {
    storedRaw = storage.getItem(key);
  } catch (e) {
    return {
      ok: false,
      status: 'save_failed',
      code: 'read_failed',
      detail: 'تعذرت قراءة التقدم المحفوظ',
    };
  }
  const storedCheck = inspectStoredProgress(storedRaw);
  if (!storedCheck.ok) {
    return {
      ok: false,
      status: 'invalid_balance',
      code: storedCheck.code,
      detail: storedCheck.detail,
    };
  }
  if (!isPlainObject(progress) || !Object.prototype.hasOwnProperty.call(progress, 'skillCoins') || !isTrustedBalance(progress.skillCoins)) {
    const diag = describeMemoryBalanceFailure(progress);
    return {
      ok: false,
      status: 'invalid_balance',
      code: diag.code,
      detail: diag.detail,
    };
  }
  const storedObj = storedCheck.code === 'ok' ? JSON.parse(storedRaw) : null;
  if (storedObj && storedObj.skillCoins !== progress.skillCoins) {
    return {
      ok: false,
      status: 'invalid_balance',
      code: 'balance_mismatch',
      detail: 'عدم تطابق رصيد الذاكرة (' + String(progress.skillCoins) + ') مع الرصيد المحفوظ (' + String(storedCheck.value) + ')',
    };
  }
  return { ok: true, key, storedRaw, storedCheck, storedObj };
}

// منح مكافأة لمرة واحدة مرتبطة بعلامة داخل التقدم (مثل مكافآت المحاكاة).
// يميّز بين: granted | already_claimed | no_reward | invalid_balance | save_failed | invalid_amount | invalid_claim_flag.
// مكافأة الصفر (amount === 0) تعيد no_reward دون استهلاك علامة الاستلام ودون كتابة.
function claimFlagReward(opts) {
  const {
    storage, progress, claimFlag, amount, extraFields,
    progressKey, keepBonusRecord,
  } = opts || {};

  if (!isSafeKey(claimFlag)) {
    return { ok: false, status: 'invalid_claim_flag', code: 'invalid_claim_flag', amount: 0, progress };
  }
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0) {
    return { ok: false, status: 'invalid_amount', code: 'invalid_amount', amount: 0, progress };
  }

  const ctx = verifyTrustedContext(storage, progress, progressKey);
  if (!ctx.ok) {
    return {
      ok: false,
      status: ctx.status,
      code: ctx.code,
      storageUncertain: Boolean(ctx.storageUncertain),
      detail: ctx.detail,
      amount: 0,
      progress,
    };
  }

  if (isClaimedFlag(progress, claimFlag) || isClaimedFlag(ctx.storedObj, claimFlag)) {
    return { ok: false, status: 'already_claimed', code: 'already_claimed', amount: 0, progress };
  }
  if (amount === 0) {
    return { ok: false, status: 'no_reward', code: 'no_reward', amount: 0, progress };
  }

  const nextBalance = progress.skillCoins + amount;
  if (!Number.isSafeInteger(nextBalance)) {
    return { ok: false, status: 'invalid_balance', code: 'balance_overflow', detail: 'تجاوز الحد الآمن للرصيد', amount: 0, progress };
  }

  const candidate = clonePlainWith(progress, extraFields);
  defineOwn(candidate, 'skillCoins', nextBalance);
  defineOwn(candidate, claimFlag, true);

  const committed = commitProgress(storage, candidate, {
    progressKey: ctx.key,
    keepBonusRecord,
    protectedFlags: [claimFlag],
  });
  if (!committed.ok) {
    return {
      ok: false,
      status: committed.status,
      code: committed.code,
      rollback: committed.rollback,
      restored: committed.restored,
      storageUncertain: Boolean(committed.storageUncertain),
      detail: committed.detail,
      amount: 0,
      progress,
    };
  }
  return { ok: true, status: 'granted', code: 'granted', amount, progress: committed.progress };
}

// منح مكافأة مرتبطة بإضافة معرّف إلى قائمة داخل التقدم (مثل إكمال درس أو اجتياز اختبار).
// يكتب المعرّف الجديد والرصيد المحدَّث والحقول الإضافية الاختيارية في عملية حفظ واحدة.
function claimListReward(opts) {
  const {
    storage, progress, listField, itemId, amount, extraFields,
    progressKey, keepBonusRecord,
  } = opts || {};

  if (!isSafeKey(listField)) {
    return { ok: false, status: 'invalid_list_field', code: 'invalid_list_field', amount: 0, progress };
  }
  if (typeof itemId !== 'number' || !Number.isSafeInteger(itemId) || itemId <= 0) {
    return { ok: false, status: 'invalid_item_id', code: 'invalid_item_id', amount: 0, progress };
  }
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0) {
    return { ok: false, status: 'invalid_amount', code: 'invalid_amount', amount: 0, progress };
  }

  const ctx = verifyTrustedContext(storage, progress, progressKey);
  if (!ctx.ok) {
    return {
      ok: false,
      status: ctx.status,
      code: ctx.code,
      storageUncertain: Boolean(ctx.storageUncertain),
      detail: ctx.detail,
      amount: 0,
      progress,
    };
  }

  const currentList = Array.isArray(progress[listField])
    ? progress[listField].filter((id) => typeof id === 'number' && Number.isFinite(id))
    : [];
  const sameSkillInStorage = ctx.storedObj && ctx.storedObj.progressSkill === progress.progressSkill;
  const storedList = sameSkillInStorage && Array.isArray(ctx.storedObj[listField]) ? ctx.storedObj[listField] : [];

  if (currentList.includes(itemId) || storedList.includes(itemId)) {
    return { ok: false, status: 'already_claimed', code: 'already_claimed', amount: 0, progress };
  }
  if (amount === 0) {
    return { ok: false, status: 'no_reward', code: 'no_reward', amount: 0, progress };
  }

  const nextBalance = progress.skillCoins + amount;
  if (!Number.isSafeInteger(nextBalance)) {
    return { ok: false, status: 'invalid_balance', code: 'balance_overflow', detail: 'تجاوز الحد الآمن للرصيد', amount: 0, progress };
  }

  const candidate = clonePlainWith(progress, extraFields);
  defineOwn(candidate, listField, [...currentList, itemId]);
  defineOwn(candidate, 'skillCoins', nextBalance);

  const committed = commitProgress(storage, candidate, {
    progressKey: ctx.key,
    keepBonusRecord,
  });
  if (!committed.ok) {
    return {
      ok: false,
      status: committed.status,
      code: committed.code,
      rollback: committed.rollback,
      restored: committed.restored,
      storageUncertain: Boolean(committed.storageUncertain),
      detail: committed.detail,
      amount: 0,
      progress,
    };
  }
  return { ok: true, status: 'granted', code: 'granted', amount, progress: committed.progress };
}

// خصم آمن من رصيد SkillCoins مع التحقق من سلامة الرصيد وكفايته وحفظه بقراءة الرجوع.
function deductBalance(opts) {
  const {
    storage, progress, amount, extraFields,
    progressKey, keepBonusRecord,
  } = opts || {};

  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) {
    return { ok: false, status: 'invalid_amount', code: 'invalid_amount', amount: 0, progress };
  }

  const ctx = verifyTrustedContext(storage, progress, progressKey);
  if (!ctx.ok) {
    return {
      ok: false,
      status: ctx.status,
      code: ctx.code,
      storageUncertain: Boolean(ctx.storageUncertain),
      detail: ctx.detail,
      amount: 0,
      progress,
    };
  }

  if (progress.skillCoins <= 0) {
    return { ok: false, status: 'insufficient_balance', code: 'no_balance', amount: 0, progress };
  }
  if (amount > progress.skillCoins) {
    return { ok: false, status: 'insufficient_balance', code: 'exceeds_balance', amount: 0, progress };
  }

  const nextBalance = progress.skillCoins - amount;
  const candidate = clonePlainWith(progress, extraFields);
  defineOwn(candidate, 'skillCoins', nextBalance);

  const committed = commitProgress(storage, candidate, {
    progressKey: ctx.key,
    keepBonusRecord,
  });
  if (!committed.ok) {
    return {
      ok: false,
      status: committed.status,
      code: committed.code,
      rollback: committed.rollback,
      restored: committed.restored,
      storageUncertain: Boolean(committed.storageUncertain),
      detail: committed.detail,
      amount: 0,
      progress,
    };
  }
  return { ok: true, status: 'deducted', code: 'deducted', amount, progress: committed.progress };
}

const api = {
  PROGRESS_KEY,
  BONUS_RECORD_FIELD,
  PROTECTED_CLAIM_FLAGS,
  inspectStoredProgress,
  inspectStorage,
  inspectContext,
  getStorageUncertainty,
  isStorageUncertain,
  isTrustedBalance,
  isClaimedFlag,
  preserveProtectedRecords,
  commitValue,
  commitProgress,
  claimFlagReward,
  claimListReward,
  deductBalance,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
} else if (typeof window !== 'undefined') {
  window.SkillCoins = api;
}
})();
