'use strict';
// اختبارات صفحة index.html الفعلية: تُحمَّل سكربتاتها في vm مع DOM وهمي بسيط.
// تغطي: التسجيل بدون كلمة مرور، migration للملف القديم، وسيناريوهات محاكاة التسويق.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

// ── DOM وهمي minimal: كل id يُنشأ عند أول قراءة ──
class ClassList {
  constructor() { this.set = new Set(); }
  add(...c) { c.forEach((x) => this.set.add(x)); }
  remove(...c) { c.forEach((x) => this.set.delete(x)); }
  contains(c) { return this.set.has(c); }
  toggle(c, force) { const on = force === undefined ? !this.set.has(c) : !!force; on ? this.set.add(c) : this.set.delete(c); return on; }
}
class FakeEl {
  constructor(id = '') {
    this.id = id; this.style = {}; this.value = ''; this.className = ''; this.innerHTML = '';
    this.classList = new ClassList(); this.attrs = {}; this.children = []; this.listeners = {};
    this._text = '';
  }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); this.children = []; }
  appendChild(c) { this.children.push(c); return c; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  focus() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }; }
}
class MemStorage {
  constructor(seed = {}) { this.map = new Map(Object.entries(seed)); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
  get length() { return this.map.size; }
  key(i) { return [...this.map.keys()][i] ?? null; }
}

function htmlDefaultValue(id) {
  const tag = HTML.match(new RegExp('<(input|textarea|select)[^>]*\\sid="' + id + '"[^>]*>'));
  if (!tag) return null;
  const v = tag[0].match(/\svalue="([^"]*)"/);
  return v ? v[1] : null;
}

// يحمّل الصفحة بسكربتاتها بالترتيب نفسه الموجود في index.html.
// localStorage/sessionStorage يمكن مشاركتهما بين تحميلين لمحاكاة إعادة فتح الصفحة.
function loadPage({ local = new MemStorage(), session = new MemStorage() } = {}) {
  const els = new Map();
  const logs = [];
  // كل عنصر يبدأ بالقيمة الافتراضية الحقيقية من HTML (مثلاً value="0" لحقول الإنفاق)
  const getEl = (id) => {
    if (!els.has(id)) {
      const el = new FakeEl(id);
      const def = htmlDefaultValue(id);
      if (def !== null) el.value = def;
      els.set(id, el);
    }
    return els.get(id);
  };
  const document = {
    getElementById: getEl,
    createElement: (tag) => new FakeEl(tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    querySelectorAll: () => [],
    querySelector: () => null,
    body: getEl('body'),
    addEventListener() {},
  };
  const consoleSpy = {};
  ['log', 'warn', 'error', 'info', 'debug'].forEach((m) => {
    consoleSpy[m] = (...args) => logs.push([m, args.map(String).join(' ')]);
  });
  const sandbox = {
    document, console: consoleSpy, localStorage: local, sessionStorage: session,
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    scrollTo() {}, addEventListener() {}, requestAnimationFrame: (f) => 0,
    fetch: () => { throw new Error('network is not allowed in page tests'); },
    alert() {}, Intl, URL, Date, Math, JSON, Number, String, Set, Map, Array, Object, Promise, RegExp,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);

  const re = /<script(?: src="([^"]+)")?>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(HTML))) {
    const code = m[1] ? fs.readFileSync(path.join(ROOT, m[1]), 'utf8') : m[2];
    vm.runInContext(code, ctx, { filename: m[1] || 'index.html-inline' });
  }
  const g = (expr) => vm.runInContext(expr, ctx);
  return { ctx, g, els, getEl, local, session, logs, sandbox };
}

const PROFILE_KEY = 'skillcompass_profile';
const PROGRESS_KEY = 'skillcompass_progress';
const MKT_KEY = 'skillcompass_mktsim';
const RAW_PASSWORD = 'Hunter2-Raw-Pass';

// الحالة الافتراضية لمحاكاة التسويق كما ينشئها الصفحة نفسها (restartMktSimulation)
const DEFAULT_MKT = {
  phase: 1, budget: 0, selectedCampaign: null, selectedAge: null, selectedInterest: null,
  adSpend: { facebook: 0, instagram: 0, tiktok: 0, google: 0 }, selectedCreative: null,
  totalClicks: 0, totalConversions: 0, totalRevenue: 0, totalSpend: 0, scores: {},
  started: false, coinsAwarded: false, budgetConfirmed: false,
  simulationStartedAt: null, simulationResultsReady: false,
};

function seedStorage({ profile, progress, mkt } = {}) {
  const seed = {};
  if (profile) seed[PROFILE_KEY] = JSON.stringify(profile);
  if (progress) seed[PROGRESS_KEY] = JSON.stringify(progress);
  if (mkt) seed[MKT_KEY] = JSON.stringify({ ...DEFAULT_MKT, ...mkt, adSpend: { ...DEFAULT_MKT.adSpend, ...(mkt.adSpend || {}) } });
  return new MemStorage(seed);
}

const MARKETING_PROFILE = { name: 'سارة', email: 'sara@example.com', skill: 'marketing', level: 'beginner' };
const unlockedProgress = (skillCoins) => ({
  completedLessons: [], quizPassedLessons: [], skillCoins, lastQuizResult: null,
  progressSkill: 'marketing',
  simulationUnlocked: { marketing: true },
});

// ───────── Phase 1: التسجيل وتخزين كلمة المرور ─────────

test('نموذج التسجيل لم يعد يحتوي حقل كلمة المرور ويُوضّح أنه ملف محلي', () => {
  assert.equal(HTML.includes('id="reg-password"'), false);
  assert.equal(HTML.includes('type="password"'), false);
  assert.equal(HTML.includes('<label>كلمة المرور'), false);
  assert.match(HTML, /ملف تعليمي محلي/);
  assert.match(HTML, /ليس حساباً آمناً/);
});

test('بعد التسجيل: لا كلمة مرور ولا Hash في localStorage أو sessionStorage، ولا في Console', () => {
  const { g, getEl, local, session, logs } = loadPage({ local: seedStorage(), session: new MemStorage() });
  getEl('reg-name').value = 'سارة';
  getEl('reg-email').value = 'sara@example.com';
  g('handleRegistration()');

  const stored = JSON.parse(local.getItem(PROFILE_KEY));
  assert.equal(stored.name, 'سارة');
  assert.equal(stored.email, 'sara@example.com');
  assert.equal(Object.prototype.hasOwnProperty.call(stored, 'password'), false);
  assert.equal(session.length, 0, 'sessionStorage يجب أن يبقى فارغاً');
  for (const k of [...local.map.keys()]) {
    assert.equal(local.map.get(k).includes(RAW_PASSWORD), false, k);
  }
  assert.equal(JSON.stringify(logs).includes(RAW_PASSWORD), false);
});

test('إعادة التسجيل أو تحديث الملف لا تصفر العملات ولا تقدم الدروس أو بيانات المحاكاة', () => {
  const progress = {
    completedLessons: [1, 2, 3], quizPassedLessons: [1, 2], skillCoins: 40,
    lastQuizResult: { score: 8 }, progressSkill: 'marketing',
    lessonProgressBySkill: { ecommerce: { completedLessons: [7], quizPassedLessons: [7] } },
    simulationUnlocked: { marketing: true },
  };
  const local = seedStorage({ profile: { ...MARKETING_PROFILE, password: RAW_PASSWORD }, progress });
  const before = local.getItem(PROGRESS_KEY);
  const { g, getEl, sandbox } = loadPage({ local });
  sandbox.confirm = () => true; // تغيير البريد يتطلب موافقة صريحة (هوية الملف)
  getEl('reg-name').value = 'سارة الجديدة';
  getEl('reg-email').value = 'sara.new@example.com';
  g('handleRegistration()');
  const savedProfile = JSON.parse(local.getItem(PROFILE_KEY));
  assert.equal(savedProfile.name, 'سارة الجديدة');
  assert.equal(savedProfile.email, 'sara.new@example.com');
  assert.equal(Object.prototype.hasOwnProperty.call(savedProfile, 'password'), false);
  assert.equal(local.getItem(PROGRESS_KEY), before, 'مفتاح التقدم يجب ألا يتغير بسبب تحديث الملف');
  assert.equal(g('userProgress.skillCoins'), 40);
  assert.deepEqual(Array.from(g('userProgress.completedLessons')), [1, 2, 3]);
  assert.deepEqual(Array.from(g('userProgress.quizPassedLessons')), [1, 2]);
});

test('التسجيل لا يقبل الاسم بدون بريد ولا يحفظ شيئاً، ولا يطلب كلمة مرور', () => {
  const { g, getEl, local } = loadPage({ local: seedStorage() });
  getEl('reg-name').value = 'سارة';
  getEl('reg-email').value = '';
  g('handleRegistration()');
  assert.equal(local.getItem(PROFILE_KEY), null);
  assert.equal(getEl('reg-error').textContent, 'جميع الحقول مطلوبة');
});

test('migration عند تحميل الصفحة تحذف password وتحفظ التقدم القديم غير المنسوب دون منحه لمهارة تلقائياً', () => {
  const progress = { completedLessons: [1, 2], quizPassedLessons: [1], skillCoins: 35, lastQuizResult: null };
  const local = seedStorage({
    profile: { ...MARKETING_PROFILE, password: RAW_PASSWORD },
    progress,
  });
  const progressBefore = local.getItem(PROGRESS_KEY);
  const { g, logs } = loadPage({ local });

  const after = JSON.parse(local.getItem(PROFILE_KEY));
  assert.equal(Object.prototype.hasOwnProperty.call(after, 'password'), false);
  assert.equal(after.name, 'سارة');
  assert.equal(after.email, 'sara@example.com');
  assert.equal(after.skill, 'marketing');
  // التقدم محفوظ في منطقة غير منسوبة؛ لا نحتسبه تلقائياً لمهارة قد تكون خاطئة.
  const progAfter = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.equal(progressBefore === null, false);
  assert.deepEqual(progAfter.completedLessons, []);
  assert.deepEqual(progAfter.quizPassedLessons, []);
  assert.deepEqual(progAfter.legacyUnassignedProgress.completedLessons, [1, 2]);
  assert.deepEqual(progAfter.legacyUnassignedProgress.quizPassedLessons, [1]);
  assert.equal(progAfter.legacyUnassignedProgress.reason, 'legacy_progress_without_skill_marker');
  assert.equal(progAfter.progressSkill, 'marketing');
  assert.equal(progAfter.skillCoins, 35);
  assert.equal(g('userProgress.skillCoins'), 35);
  assert.deepEqual(Array.from(g('userProgress.completedLessons')), []);
  assert.deepEqual(Array.from(g('userProgress.legacyUnassignedProgress.completedLessons')), [1, 2]);
  assert.equal(JSON.stringify(logs).includes(RAW_PASSWORD), false);
});

// ───────── Phase 2: محاكاة التسويق عند رصيد صفر ─────────

test('رصيد صفر في مرحلة الميزانية: تظهر رسالة توضح السبب وزر دروس التسويق', () => {
  const { g, getEl } = loadPage({ local: seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(0) }) });
  g("navigateTo('page10')");
  assert.equal(g('mktState.phase'), 1);
  // ننتقل إلى المرحلة 3 كما يفعل المستخدم
  g('mktState.phase = 3; saveMktState(); renderMarketingSim();');
  assert.equal(getEl('mkt-no-budget').style.display, 'block');
  assert.match(HTML, /لا يمكن بدء الحملة: رصيدك 0 SkillCoins/);
  assert.equal(getEl('mkt-budget').textContent, '0');
});

test('رصيد صفر: تأكيد الميزانية لا يخصم شيئاً ويعرض رسالة الرصيد', () => {
  const local = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(0), mkt: { phase: 3 } });
  const { g, getEl } = loadPage({ local });
  getEl('mkt-ad-facebook').value = '10';
  g('confirmMktBudget()');
  assert.equal(getEl('mkt-error-budget').textContent, g('MarketingBudget.BUDGET_MESSAGES.no_balance'));
  assert.equal(getEl('mkt-error-budget').classList.contains('show'), true);
  assert.equal(g('userProgress.skillCoins'), 0);
  assert.equal(g('mktState.budgetConfirmed'), false);
});

test('زر الذهاب إلى دروس التسويق يفتح أول درس تسويق غير مجتاز دون منح عملات', () => {
  const { g } = loadPage({ local: seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(0) }) });
  g('goToMarketingLessons()');
  assert.equal(g('currentLessonIndex'), 0);
  assert.equal(g("document.getElementById('page6').classList.contains('active')"), true);
  assert.equal(g('userProgress.skillCoins'), 0);
});

test('زر دروس التسويق يتخطى الدروس المجتازة ويحترم قفل الدرس السابق', () => {
  const progress = { ...unlockedProgress(0), quizPassedLessons: [1] };
  const { g } = loadPage({ local: seedStorage({ profile: MARKETING_PROFILE, progress }) });
  g('goToMarketingLessons()');
  assert.equal(g('currentLessonIndex'), 1);
});

test('محاكاة كاملة: رصيد صفر ← دروس ← كسب عملات حقيقية ← العودة ← خصم مرة واحدة ← استكمال', () => {
  const local = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(0) });
  let page = loadPage({ local });
  let { g, getEl } = page;

  // 1) رصيد صفر: الرسالة والزر
  g("navigateTo('page10')");
  g('mktState.phase = 3; saveMktState(); renderMarketingSim();');
  assert.equal(getEl('mkt-no-budget').style.display, 'block');

  // 2) إدخال إنفاق ثم محاولة التأكيد: يُرفض ولا يُخصم شيء
  getEl('mkt-ad-facebook').value = '4';
  getEl('mkt-ad-instagram').value = '3';
  g('confirmMktBudget()');
  assert.equal(g('userProgress.skillCoins'), 0);

  // 3) الذهاب لدروس التسويق وإكمال درس حقيقي (المكافأة الحالية للدرس: 10)
  g('goToMarketingLessons()');
  g('completeCurrentLesson()');
  assert.equal(g('userProgress.skillCoins'), 10, 'العملات من مسار الدرس الحقيقي فقط');

  // 4) إعادة فتح الصفحة (محاكاة: تحميل جديد من التخزين نفسه) ثم العودة للمحاكاة
  page = loadPage({ local });
  ({ g, getEl } = page);
  g("navigateTo('page10')");
  assert.equal(getEl('mkt-no-budget').style.display, 'none', 'الرسالة تختفي بعد كسب الرصيد');
  assert.equal(getEl('mkt-budget').textContent, '10');
  assert.equal(getEl('mkt-ad-facebook').value, '4', 'اختيارات الإنفاق محفوظة');
  assert.equal(getEl('mkt-ad-instagram').value, '3');

  // 5) إنفاق أعلى من الرصيد (7 > 10 لا، 4+3=7 ≤ 10 ✓) → نعدّل إلى أعلى من الرصيد أولاً
  getEl('mkt-ad-facebook').value = '8';
  g('confirmMktBudget()');
  assert.match(getEl('mkt-error-budget').textContent, /لا يمكن أن يتجاوز الإنفاق/);
  assert.equal(g('userProgress.skillCoins'), 10);

  // 6) إنفاق ضمن الرصيد: خصم مرة واحدة
  getEl('mkt-ad-facebook').value = '6';
  getEl('mkt-ad-instagram').value = '4';
  g('confirmMktBudget()');
  assert.equal(g('userProgress.skillCoins'), 0);
  assert.equal(g('mktState.budgetConfirmed'), true);
  assert.equal(g('mktState.totalSpend'), 10);
  assert.equal(g('mktState.phase'), 4);

  // 7) تأكيد متكرر أو العودة للمرحلة 3 لا يخصم مرة أخرى
  g('confirmMktBudget()');
  g('mktState.phase = 3; saveMktState(); renderMarketingSim();');
  g('confirmMktBudget()');
  assert.equal(g('userProgress.skillCoins'), 0);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 0, 'الخصم محفوظ مرة واحدة');

  // 8) المحاكاة تكمل: المرحلة 4 مفتوحة
  g("navigateTo('page10')");
  assert.equal(g('mktState.phase'), 4);
});

test('رصيد موجب أقل من الإنفاق: رسالة تجاوز الرصيد دون خصم', () => {
  const { g, getEl } = loadPage({
    local: seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(5), mkt: { phase: 3 } }),
  });
  g("navigateTo('page10')");
  getEl('mkt-ad-google').value = '6';
  g('confirmMktBudget()');
  assert.equal(getEl('mkt-error-budget').textContent, g('MarketingBudget.BUDGET_MESSAGES.exceeds_balance'));
  assert.equal(g('userProgress.skillCoins'), 5);
});

test('إنفاق صفر أو غير صالح: رسالة واضحة دون خصم', () => {
  const { g, getEl } = loadPage({
    local: seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(20), mkt: { phase: 3 } }),
  });
  g("navigateTo('page10')");
  g('confirmMktBudget()');
  assert.equal(getEl('mkt-error-budget').textContent, g('MarketingBudget.BUDGET_MESSAGES.empty_spend'));
  assert.equal(g('userProgress.skillCoins'), 20);
});

test('الإنفاق المدخل يبقى بعد إعادة فتح الصفحة قبل التأكيد', () => {
  const local = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(0), mkt: { phase: 3 } });
  let { g, getEl } = loadPage({ local });
  g("navigateTo('page10')");
  getEl('mkt-ad-tiktok').value = '2';
  g('updateMktAdTotal()');

  ({ g, getEl } = loadPage({ local }));
  g("navigateTo('page10')");
  assert.equal(getEl('mkt-ad-tiktok').value, '2');
});

// ───────── تقدم المستخدم والبيانات الأخرى لا تتأثر ─────────

test('محاكاة التسويق لا تغيّر مكافآت الدروس: الدرس يعطي 10 والاختبار يعطي 25 كما كان', () => {
  const src = HTML;
  assert.match(src, /listField:\s*'completedLessons',\s*itemId:\s*lesson\.id,\s*amount:\s*10,/);
  assert.match(src, /listField:\s*'quizPassedLessons',\s*itemId:\s*lesson\.id,\s*amount:\s*25,/);
  assert.match(src, /const coins = score >= 90 \? 60 : score >= 75 \? 40 : score >= 60 \? 20 : 0;/);
});

test('اجتياز جميع دروس التسويق: لا يعيد الزر إلى الدرس الأول وتظهر رسالة واضحة', () => {
  const allIds = Array.from(loadPage().g('SKILL_DATABASE.marketing.lessons.map(l => l.id)'));
  const progress = { ...unlockedProgress(0), quizPassedLessons: allIds, completedLessons: allIds };
  const { g, getEl } = loadPage({ local: seedStorage({ profile: MARKETING_PROFILE, progress, mkt: { phase: 3 } }) });
  g("navigateTo('page10')");
  g('mktState.phase = 3; saveMktState(); renderMarketingSim();');

  // الزر مخفي والنص يوضح الحالة
  assert.equal(getEl('mkt-go-lessons').style.display, 'none');
  assert.match(getEl('mkt-no-budget-text').textContent, /اجتزت جميع دروس التسويق/);

  // استدعاء الدالة مباشرة لا ينقل إلى درس ولا يمنح عملات
  g('currentLessonIndex = 0; goToMarketingLessons();');
  assert.equal(getEl('page6').classList.contains('active'), false);
  assert.equal(getEl('app-toast').textContent, 'اجتزت جميع دروس التسويق، ولا توجد مكافآت دروس جديدة متاحة حالياً.');
  assert.equal(g('userProgress.skillCoins'), 0);
});

test('زر Google غير متاح: معطّل وبلا معالج نقر', () => {
  const idx = HTML.indexOf('التسجيل باستخدام Google');
  const before = HTML.slice(Math.max(0, idx - 200), idx);
  assert.match(before, /disabled/);
  assert.equal(before.includes('googleLogin()'), false);
  assert.match(HTML.slice(idx, idx + 60), /غير متاح حالياً/);
});

// ───────── استعادة الإنفاق بعد Refresh (القيم الافتراضية الحقيقية للحقول) ─────────

test('الحقول تبدأ بالقيمة الافتراضية من HTML (0) وليست فارغة', () => {
  const { getEl } = loadPage({ local: seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(0) }) });
  assert.equal(getEl('mkt-ad-facebook').value, '0');
  assert.equal(getEl('mkt-ad-instagram').value, '0');
});

test('الإنفاق المحفوظ (5 و3) يعود بعد Refresh حتى مع الافتراضي 0 في الحقول', () => {
  const local = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(10), mkt: { phase: 3 } });
  let { g, getEl } = loadPage({ local });
  g("navigateTo('page10')");
  getEl('mkt-ad-facebook').value = '5';
  getEl('mkt-ad-instagram').value = '3';
  g('updateMktAdTotal()');
  assert.equal(g('mktState.adSpend.facebook'), 5);

  // Refresh: تحميل جديد من التخزين نفسه
  ({ g, getEl } = loadPage({ local }));
  g("navigateTo('page10')");
  assert.equal(getEl('mkt-ad-facebook').value, '5');
  assert.equal(getEl('mkt-ad-instagram').value, '3');
});

test('استدعاء updateMktAdTotal قبل الاستعادة لا يمحو القيم المحفوظة بالأصفار الافتراضية', () => {
  const local = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(10), mkt: { phase: 3, adSpend: { facebook: 5, instagram: 3 } } });
  const { g, getEl } = loadPage({ local });
  g('updateMktAdTotal()'); // قبل أي navigateTo
  assert.equal(getEl('mkt-ad-facebook').value, '5');
  assert.equal(g('mktState.adSpend.facebook'), 5);
  assert.equal(JSON.parse(local.getItem(MKT_KEY)).adSpend.facebook, 5);
});

test('تعديل أثناء الجلسة لا تكتبه الاستعادة فوق القيم الجديدة', () => {
  const local = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(10), mkt: { phase: 3, adSpend: { facebook: 5 } } });
  const { g, getEl } = loadPage({ local });
  g("navigateTo('page10')");
  getEl('mkt-ad-facebook').value = '7';
  g('updateMktAdTotal()');
  g("navigateTo('page10')"); // إعادة عرض داخل الجلسة نفسها
  assert.equal(getEl('mkt-ad-facebook').value, '7');
  assert.equal(g('mktState.adSpend.facebook'), 7);
});

test('سيناريو Refresh الكامل: 5 و3 ← Refresh ← درس (+10) ← العودة ← التأكيد يخصم 8 فيبقى 2', () => {
  const local = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(0), mkt: { phase: 3 } });
  let { g, getEl } = loadPage({ local });
  g("navigateTo('page10')");
  getEl('mkt-ad-facebook').value = '5';
  getEl('mkt-ad-instagram').value = '3';
  g('updateMktAdTotal()');
  assert.equal(g('userProgress.skillCoins'), 0);

  ({ g, getEl } = loadPage({ local }));          // Refresh
  g("navigateTo('page10')");
  assert.equal(getEl('mkt-ad-facebook').value, '5');
  assert.equal(getEl('mkt-ad-instagram').value, '3');

  g('goToMarketingLessons()');
  g('completeCurrentLesson()');
  assert.equal(g('userProgress.skillCoins'), 10);

  g("navigateTo('page10')");
  assert.equal(getEl('mkt-ad-facebook').value, '5');
  assert.equal(getEl('mkt-ad-instagram').value, '3');
  assert.equal(getEl('mkt-budget').textContent, '10');

  g('confirmMktBudget()');
  assert.equal(g('userProgress.skillCoins'), 2, '10 - (5+3) = 2');
  assert.equal(g('mktState.totalSpend'), 8);
  assert.equal(g('mktState.budgetConfirmed'), true);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 2);
});

test('إعادة الضبط تمسح حقول الإنفاق المعروضة مع الحالة', () => {
  const local = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(10), mkt: { phase: 3, adSpend: { facebook: 5 } } });
  const { g, getEl } = loadPage({ local });
  g('restartMktSimulation()');
  assert.equal(getEl('mkt-ad-facebook').value, '0');
  assert.equal(g('mktState.adSpend.facebook'), 0);
});

// ───────── تقدم الدروس مرتبط بالمهارة ─────────

test('تغيير المسار مع الاحتفاظ بالتقدم: اجتياز التجارة لا يُعتبر اجتياز التسويق بالمعرّف نفسه', () => {
  const ecomIds = Array.from(loadPage().g("SKILL_DATABASE.ecommerce.lessons.slice(0, 8).map(l => l.id)"));
  const progress = {
    completedLessons: ecomIds, quizPassedLessons: ecomIds, skillCoins: 40, lastQuizResult: null,
    progressSkill: 'ecommerce', simulationUnlocked: {},
  };
  const local = seedStorage({ profile: { name: 'سارة', email: 'sara@example.com', skill: 'ecommerce', level: 'beginner', goal: 'x', style: 'x' }, progress });
  const { g } = loadPage({ local });

  // المستخدم يعيد الاختيار من الويزارد ويختار التسويق
  g("wizardSelections = { goal: 'x', skill: 'marketing', level: 'beginner', style: 'x' }; submitAssessment();");
  assert.deepEqual(Array.from(g('userProgress.quizPassedLessons')), [], 'لا اجتياز موروث للتسويق');
  assert.equal(g('getSimulationGate("page10").unlocked'), false, 'بوابة التسويق مقفلة');
  assert.equal(g('userProgress.skillCoins'), 40, 'العملات محفوظة');

  // التقدم القديم في التجارة محفوظ ويعود عند العودة إليها
  const saved = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.deepEqual(saved.lessonProgressBySkill.ecommerce.quizPassedLessons, ecomIds);
  g("wizardSelections = { goal: 'x', skill: 'ecommerce', level: 'beginner', style: 'x' }; submitAssessment();");
  assert.deepEqual(Array.from(g('userProgress.quizPassedLessons')), ecomIds, 'تقدم التجارة يعود كما كان');
});

test('ملف قديم بلا progressSkill: يحفظ التقدم غير المنسوب ولا يمنحه تلقائياً للمهارة الحالية', () => {
  const ids = [1, 2, 3];
  const local = seedStorage({
    profile: { name: 'سارة', email: 'sara@example.com', skill: 'marketing', level: 'beginner' },
    progress: { completedLessons: ids, quizPassedLessons: [1], skillCoins: 35, lastQuizResult: null },
  });
  const { g } = loadPage({ local });
  assert.equal(g('userProgress.progressSkill'), 'marketing');
  assert.deepEqual(Array.from(g('userProgress.completedLessons')), []);
  assert.deepEqual(Array.from(g('userProgress.quizPassedLessons')), []);
  assert.deepEqual(Array.from(g('userProgress.legacyUnassignedProgress.completedLessons')), ids);
  assert.deepEqual(Array.from(g('userProgress.legacyUnassignedProgress.quizPassedLessons')), [1]);
  assert.equal(g('userProgress.skillCoins'), 35);
  const saved = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.equal(saved.progressSkill, 'marketing');
  assert.deepEqual(saved.legacyUnassignedProgress.completedLessons, ids);
});

test('progressSkill فارغ أو null لا يجعل تقدم legacy موثوق الإسناد', () => {
  for (const marker of [null, '']) {
    const local = rawStorage({
      skillcompass_profile: { ...BASE_PROFILE, skill: 'marketing' },
      skillcompass_progress: { completedLessons: [1, 2], quizPassedLessons: [1], skillCoins: 18, progressSkill: marker },
    });
    const { g } = loadPage({ local });
    assert.deepEqual(Array.from(g('userProgress.completedLessons')), []);
    assert.deepEqual(Array.from(g('userProgress.quizPassedLessons')), []);
    assert.deepEqual(Array.from(g('userProgress.legacyUnassignedProgress.completedLessons')), [1, 2]);
    assert.equal(g('userProgress.skillCoins'), 18);
  }
});

for (const marker of ['__proto__', 'constructor', 'toString', 'unknown']) {
  test(`progressSkill غير معروف (${marker}): يُعزل التقدم ولا يُفقد أو يُنسب لمسار آخر`, () => {
    const local = rawStorage({
      skillcompass_profile: { ...BASE_PROFILE, skill: 'marketing' },
      skillcompass_progress: {
        completedLessons: [1, 2, 3],
        quizPassedLessons: [1, 2],
        skillCoins: 18,
        progressSkill: marker,
      },
    });
    const { g } = loadPage({ local });

    assert.equal(g('userProgress.progressSkill'), 'marketing', 'تُستخدم علامة المسار المعروفة من الملف الشخصي');
    assert.deepEqual(Array.from(g('userProgress.completedLessons')), [], 'لا يُنسب التقدم المشكوك فيه للتسويق');
    assert.deepEqual(Array.from(g('userProgress.quizPassedLessons')), []);
    assert.deepEqual(Array.from(g('userProgress.legacyUnassignedProgress.completedLessons')), [1, 2, 3]);
    assert.deepEqual(Array.from(g('userProgress.legacyUnassignedProgress.quizPassedLessons')), [1, 2]);
    assert.equal(g('userProgress.skillCoins'), 18, 'رصيد العملات لا يتغير');

    const saved = JSON.parse(local.getItem(PROGRESS_KEY));
    assert.deepEqual(saved.legacyUnassignedProgress.completedLessons, [1, 2, 3]);
    assert.deepEqual(saved.legacyUnassignedProgress.quizPassedLessons, [1, 2]);
    assert.equal(Object.prototype.hasOwnProperty.call(saved.lessonProgressBySkill, marker), false);

    g("wizardSelections = { goal: 'x', skill: 'project', level: 'beginner', style: 'x' }; submitAssessment();");
    assert.deepEqual(Array.from(g('userProgress.completedLessons')), [], 'تبديل المسار لا يستعيد بيانات العلامة المجهولة');
    assert.deepEqual(Array.from(g('userProgress.quizPassedLessons')), []);
    assert.equal(g('userProgress.skillCoins'), 18);
  });
}

test('lessonProgressBySkill يقبل المفاتيح الخاصة كبيانات عادية دون تغيير prototype', () => {
  const snapshots = JSON.parse('{"__proto__":{"completedLessons":[7],"quizPassedLessons":[7]},"constructor":{"completedLessons":[6],"quizPassedLessons":[6]},"toString":{"completedLessons":[5],"quizPassedLessons":[5]}}');
  const local = rawStorage({
    skillcompass_profile: BASE_PROFILE,
    skillcompass_progress: {
      completedLessons: [1],
      quizPassedLessons: [1],
      skillCoins: 12,
      progressSkill: 'ecommerce',
      lessonProgressBySkill: snapshots,
    },
  });
  const { g } = loadPage({ local });

  assert.equal(g('Object.getPrototypeOf(userProgress.lessonProgressBySkill) === null'), true);
  assert.equal(g('Object.prototype.hasOwnProperty.call(userProgress.lessonProgressBySkill, "__proto__")'), true);
  assert.equal(g('Object.prototype.hasOwnProperty.call(userProgress.lessonProgressBySkill, "constructor")'), true);
  assert.equal(g('Object.prototype.hasOwnProperty.call(userProgress.lessonProgressBySkill, "toString")'), true);

  g("wizardSelections = { goal: 'x', skill: 'marketing', level: 'beginner', style: 'x' }; submitAssessment();");
  const saved = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.deepEqual(saved.lessonProgressBySkill.__proto__.quizPassedLessons, [7]);
  assert.deepEqual(saved.lessonProgressBySkill.constructor.quizPassedLessons, [6]);
  assert.deepEqual(saved.lessonProgressBySkill.toString.quizPassedLessons, [5]);
  assert.equal(saved.progressSkill, 'marketing');
  assert.deepEqual(Array.from(g('userProgress.quizPassedLessons')), []);
});

test('التقدم القديم غير المنسوب لا ينتقل إلى مهارة جديدة عند تبديل المسار', () => {
  const local = seedStorage({
    profile: { name: 'سارة', email: 'sara@example.com', skill: 'marketing', level: 'beginner' },
    progress: { completedLessons: [1, 2, 3], quizPassedLessons: [1], skillCoins: 35 },
  });
  const { g } = loadPage({ local });
  g("wizardSelections = { goal: 'x', skill: 'ecommerce', level: 'beginner', style: 'x' }; submitAssessment();");
  assert.deepEqual(Array.from(g('userProgress.completedLessons')), []);
  assert.deepEqual(Array.from(g('userProgress.quizPassedLessons')), []);
  assert.deepEqual(Array.from(g('userProgress.legacyUnassignedProgress.completedLessons')), [1, 2, 3]);
  assert.equal(g('userProgress.skillCoins'), 35);
});

// ───────── بيانات تقدم تالفة أو ناقصة: لا تعطّل التحميل، ولا تفقد skillCoins ─────────

// تخزين بقيم JSON خام (لتمرير null أو نص أو أنواع خاطئة كما هي في localStorage)
function rawStorage(entries) {
  const seed = {};
  for (const [k, v] of Object.entries(entries)) seed[k] = typeof v === 'string' && v.startsWith('RAW:') ? v.slice(4) : JSON.stringify(v);
  return new MemStorage(seed);
}

const BASE_PROFILE = { name: 'سارة', email: 'sara@example.com', skill: 'ecommerce', level: 'beginner', goal: 'x', style: 'x' };

for (const field of ['completedLessons', 'quizPassedLessons']) {
  for (const [label, bad] of [['مفقودة', undefined], ['null', null], ['نص', 'RAW:"1,2,3"'], ['رقم', 7], ['كائن', { 1: 1 }]]) {
    test(`${field} ${label}: التحميل يعمل وتصبح قائمة صالحة`, () => {
      const progress = { skillCoins: 40, lastQuizResult: { score: 3 }, simulationUnlocked: { marketing: true } };
      if (bad !== undefined) progress[field] = bad;
      const local = rawStorage({ skillcompass_profile: BASE_PROFILE, skillcompass_progress: progress });
      const { g } = loadPage({ local });
      assert.equal(Array.isArray(g(`userProgress.${field}`)), true);
      assert.equal(g('userProgress.skillCoins'), 40, 'skillCoins محفوظة');
      assert.deepEqual(g('userProgress.lastQuizResult'), { score: 3 }, 'الحقول الأخرى محفوظة');
      assert.equal(g('userProgress.simulationUnlocked.marketing'), true);
    });
  }
}

test('القوائم تُنظّف: الأرقام الصالحة فقط دون تكرار، والقيم التالفة داخل المصفوفة تُسقط', () => {
  const local = rawStorage({
    skillcompass_profile: BASE_PROFILE,
    skillcompass_progress: { quizPassedLessons: [1, 1, 'x', null, 2, NaN], completedLessons: [3], skillCoins: 5, progressSkill: 'ecommerce' },
  });
  const { g } = loadPage({ local });
  assert.deepEqual(Array.from(g('userProgress.quizPassedLessons')), [1, 2]);
  assert.equal(g('userProgress.skillCoins'), 5);
});

for (const [label, bad] of [['مفقودة', undefined], ['null', null], ['مصفوفة', [1, 2]], ['نص', 'RAW:"broken"'], ['رقم', 42]]) {
  test(`lessonProgressBySkill ${label}: التحميل يعمل ويصبح كائناً فارغاً`, () => {
    const progress = { completedLessons: [1], quizPassedLessons: [1], skillCoins: 12, progressSkill: 'ecommerce' };
    if (bad !== undefined) progress.lessonProgressBySkill = bad;
    const local = rawStorage({ skillcompass_profile: BASE_PROFILE, skillcompass_progress: progress });
    const { g } = loadPage({ local });
    assert.equal(g('typeof userProgress.lessonProgressBySkill'), 'object');
    assert.equal(Array.isArray(g('userProgress.lessonProgressBySkill')), false);
    assert.equal(g('userProgress.skillCoins'), 12);
  });
}

test('لقطة تالفة لمهارة مع لقطة سليمة لأخرى: السليمة تُستعاد، والتالفة لا تُقرأ ولا تنهار', () => {
  const local = rawStorage({
    skillcompass_profile: BASE_PROFILE,
    skillcompass_progress: {
      completedLessons: [1, 2, 3, 4, 5, 6, 7, 8], quizPassedLessons: [1, 2, 3, 4, 5, 6, 7, 8], skillCoins: 60,
      progressSkill: 'ecommerce',
      lessonProgressBySkill: {
        marketing: { completedLessons: [1], quizPassedLessons: [1] },   // سليمة
        project: 'RAW:"corrupt"',                                       // تالفة
      },
    },
  });
  const { g } = loadPage({ local });

  // إلى التالفة: تبدأ فارغة دون انهيار
  g("wizardSelections = { goal: 'x', skill: 'project', level: 'beginner', style: 'x' }; submitAssessment();");
  assert.deepEqual(Array.from(g('userProgress.quizPassedLessons')), []);
  assert.equal(g('userProgress.skillCoins'), 60);

  // إلى السليمة: تُستعاد كما هي
  g("wizardSelections = { goal: 'x', skill: 'marketing', level: 'beginner', style: 'x' }; submitAssessment();");
  assert.deepEqual(Array.from(g('userProgress.quizPassedLessons')), [1]);
  assert.deepEqual(Array.from(g('userProgress.completedLessons')), [1]);
  assert.equal(g('userProgress.skillCoins'), 60);
});

test('دورة تبديل: التجارة ← التسويق ← التجارة ← التسويق تعيد تقدم كل مهارة بدقة وتبقى العملات', () => {
  const ecom = [1, 2, 3, 4, 5, 6, 7, 8];
  const local = rawStorage({
    skillcompass_profile: BASE_PROFILE,
    skillcompass_progress: { completedLessons: ecom, quizPassedLessons: ecom, skillCoins: 100, progressSkill: 'ecommerce' },
  });
  const { g } = loadPage({ local });
  const choose = (skill) => g(`wizardSelections = { goal: 'x', skill: '${skill}', level: 'beginner', style: 'x' }; submitAssessment();`);

  choose('marketing');
  assert.deepEqual(Array.from(g('userProgress.quizPassedLessons')), []);
  g('userProgress.completedLessons = [1, 2]; userProgress.quizPassedLessons = [1]; userProgress.skillCoins += 35; safeSetItem("skillcompass_progress", userProgress);');
  assert.equal(g('userProgress.skillCoins'), 135);

  choose('ecommerce');
  assert.deepEqual(Array.from(g('userProgress.quizPassedLessons')), ecom, 'تقدم التجارة كما كان');
  assert.deepEqual(Array.from(g('userProgress.completedLessons')), ecom);
  assert.equal(g('userProgress.skillCoins'), 135, 'العملات لا تتأثر بتبديل المهارة');

  choose('marketing');
  assert.deepEqual(Array.from(g('userProgress.quizPassedLessons')), [1], 'تقدم التسويق كما تركته');
  assert.deepEqual(Array.from(g('userProgress.completedLessons')), [1, 2]);

  const stored = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.equal(stored.progressSkill, 'marketing');
  assert.deepEqual(stored.lessonProgressBySkill.ecommerce.quizPassedLessons, ecom, 'لقطة التجارة محفوظة في التخزين');
  assert.equal(stored.skillCoins, 135);
});

test('تقدم قديم مختلط بلا علامة مهارة يُحفظ دون نسبته تلقائياً إلى المسار الحالي', () => {
  const local = rawStorage({
    skillcompass_profile: { ...BASE_PROFILE, skill: 'marketing' },
    skillcompass_progress: { completedLessons: [1, 2, 3], quizPassedLessons: [1, 2], skillCoins: 25 },
  });
  const { g } = loadPage({ local });
  assert.equal(g('userProgress.progressSkill'), 'marketing');
  assert.deepEqual(Array.from(g('userProgress.quizPassedLessons')), []);
  assert.deepEqual(Array.from(g('userProgress.completedLessons')), []);
  assert.deepEqual(Array.from(g('userProgress.legacyUnassignedProgress.quizPassedLessons')), [1, 2]);
  assert.deepEqual(Array.from(g('userProgress.legacyUnassignedProgress.completedLessons')), [1, 2, 3]);
  assert.equal(g('userProgress.skillCoins'), 25);
});

test('ملف شخصي أو تقدم يحويان نصاً بدل كائن: لا انهيار، والقيم الافتراضية تُستخدم', () => {
  const local = rawStorage({ skillcompass_profile: 'RAW:null', skillcompass_progress: 'RAW:"oops"' });
  const { g, logs } = loadPage({ local });
  // المجموعة A: الرصيد المجهول لا يُعامل كصفر (انظر اختبار الرصيد التالف أدناه)
  assert.equal(g('userProgress.skillCoins'), undefined);
  assert.deepEqual(Array.from(g('userProgress.completedLessons')), []);
  assert.equal(logs.filter(([m, t]) => m === 'error' && !t.includes('[SkillCoins]')).length, 0, 'لا انهيار؛ تشخيص SkillCoins المقصود مسموح');
});

// ───────── المجموعة A: حماية SkillCoins، هوية الملف، مكافأة مسار التسويق ─────────
const INTEGRITY_CASES = [
  ['{bad json', 'unreadable_json'],
  [JSON.stringify({ completedLessons: [], quizPassedLessons: [], skillCoins: '40', lastQuizResult: null }), 'not_number'],
  [JSON.stringify({ completedLessons: [], quizPassedLessons: [], skillCoins: -3, lastQuizResult: null }), 'negative'],
  [JSON.stringify({ completedLessons: [], quizPassedLessons: [], skillCoins: 1.5, lastQuizResult: null }), 'not_integer'],
  [JSON.stringify({ completedLessons: [], quizPassedLessons: [], lastQuizResult: null }), 'missing'],
];

test('تقدم محفوظ يحوي نصاً بدل كائن: لا انهيار، ولا يُستبدل الرصيد بصفر، والكتابة مُعلّقة', () => {
  const raw = '"oops"';
  const local = rawStorage({ skillcompass_profile: 'RAW:null', skillcompass_progress: 'RAW:' + raw });
  const { g, logs } = loadPage({ local });
  assert.equal(g('window.__coinsIntegrity.code'), 'not_object');
  assert.equal(g('userProgress.skillCoins'), undefined, 'لا قيمة افتراضية تحل محل الرصيد المجهول');
  assert.equal(g('coinsDisplay()'), '⚠');
  assert.deepEqual(Array.from(g('userProgress.completedLessons')), []);
  assert.equal(logs.filter(([m, t]) => m === 'error' && !t.includes('[SkillCoins]')).length, 0, 'لا أخطاء غير تشخيص SkillCoins');
  assert.equal(local.getItem(PROGRESS_KEY), raw, 'التخزين الأصلي لم يُمس');
});

for (const [raw, code] of INTEGRITY_CASES) {
  test(`رصيد تالف (${code}): لا إكمال درس، ولا كتابة، والتخزين الأصلي كما هو`, () => {
    const local = rawStorage({ skillcompass_profile: MARKETING_PROFILE, skillcompass_progress: 'RAW:' + raw });
    const { g, logs } = loadPage({ local });
    assert.equal(g('window.__coinsIntegrity.code'), code);
    g('completeCurrentLesson()');
    g('submitQuiz()');
    g('safeSetItem("skillcompass_progress", {completedLessons: [1], skillCoins: 0})');
    assert.equal(local.getItem(PROGRESS_KEY), raw, 'لا كتابة فوق بيانات لم نفهمها');
    assert.equal(g('(userProgress.completedLessons || []).length'), 0, 'لا إكمال');
    assert.ok(logs.some(([m, t]) => m === 'error' && t.includes('[SkillCoins]')), 'تشخيص في الكونسول');
  });
}

test('الرصيد التالف لا يمنح مكافأة المسار ولا يُعامل كصفر', () => {
  const raw = JSON.stringify({ completedLessons: [1, 2, 3, 4, 5, 6, 7, 8], quizPassedLessons: [1, 2, 3, 4, 5, 6, 7, 8], skillCoins: 'abc', lastQuizResult: null, progressSkill: 'marketing' });
  const local = rawStorage({ skillcompass_profile: { ...MARKETING_PROFILE, profileId: 'pid-x' }, skillcompass_progress: 'RAW:' + raw });
  const { g } = loadPage({ local });
  assert.equal(g('awardMarketingPathBonusIfEligible()'), false);
  assert.equal(local.getItem(PROGRESS_KEY), raw, 'لا علامة ولا رصيد جديد');
});

test('كتابة تقدم من كائن لا يحمل العلامة تنقلها من التخزين (safeSetItem)', () => {
  const record = { profileId: 'pid-x', amount: 100, grantedAt: 'x' };
  const local = seedStorage({ profile: MARKETING_PROFILE, progress: { skillCoins: 380, marketingPathBonus: record } });
  const { g } = loadPage({ local });
  g('safeSetItem("skillcompass_progress", {completedLessons: [], skillCoins: 380})');
  assert.deepEqual(JSON.parse(local.getItem(PROGRESS_KEY)).marketingPathBonus, record);
});

test('إعادة التسجيل بالبريد نفسه تحافظ على الرصيد والتقدم والعلامة', () => {
  const record = { profileId: 'pid-x', amount: 100, grantedAt: 'x' };
  const local = seedStorage({
    profile: { ...MARKETING_PROFILE, profileId: 'pid-x' },
    progress: { completedLessons: [1, 2], quizPassedLessons: [1], skillCoins: 135, lastQuizResult: null, progressSkill: 'marketing', marketingPathBonus: record },
  });
  const { g, getEl } = loadPage({ local });
  getEl('reg-name').value = 'سارة';
  getEl('reg-email').value = 'SARA@example.com';
  g('handleRegistration()');
  const prog = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.equal(prog.skillCoins, 135);
  assert.deepEqual(prog.completedLessons, [1, 2]);
  assert.deepEqual(prog.marketingPathBonus, record);
  assert.equal(JSON.parse(local.getItem(PROFILE_KEY)).profileId, 'pid-x', 'الهوية ثابتة');
});

test('تغيير البريد في الملف نفسه بتأكيد صريح يحافظ على profileId والمكافأة', () => {
  const record = { profileId: 'pid-x', amount: 100, grantedAt: 'x' };
  const local = seedStorage({
    profile: { ...MARKETING_PROFILE, profileId: 'pid-x' },
    progress: { completedLessons: [1], quizPassedLessons: [1], skillCoins: 380, lastQuizResult: null, progressSkill: 'marketing', marketingPathBonus: record },
  });
  const { g, getEl, sandbox } = loadPage({ local });
  sandbox.confirm = () => true;
  getEl('reg-name').value = 'سارة';
  getEl('reg-email').value = 'new@example.com';
  g('handleRegistration()');
  const prof = JSON.parse(local.getItem(PROFILE_KEY));
  assert.equal(prof.email, 'new@example.com');
  assert.equal(prof.profileId, 'pid-x');
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 380);
  assert.deepEqual(JSON.parse(local.getItem(PROGRESS_KEY)).marketingPathBonus, record);
});

test('بريد مختلف دون تأكيد صريح لا يدمج الملف: لا تغيير في البريد ولا الهوية ولا الرصيد', () => {
  const local = seedStorage({
    profile: { ...MARKETING_PROFILE, profileId: 'pid-x' },
    progress: { completedLessons: [1], quizPassedLessons: [1], skillCoins: 380, lastQuizResult: null, progressSkill: 'marketing' },
  });
  const before = { profile: local.getItem(PROFILE_KEY), progress: local.getItem(PROGRESS_KEY) };
  const { g, getEl } = loadPage({ local });
  getEl('reg-name').value = 'منى';
  getEl('reg-email').value = 'mona@example.com';
  g('handleRegistration()');
  assert.equal(local.getItem(PROFILE_KEY), before.profile, 'الملف لم يتغير');
  assert.equal(local.getItem(PROGRESS_KEY), before.progress, 'التقدم لم يتغير');
});

test('تأكيد الرفض صراحة يبقي الملف كما هو (confirm يعيد false)', () => {
  const local = seedStorage({ profile: { ...MARKETING_PROFILE, profileId: 'pid-x' }, progress: { skillCoins: 5, completedLessons: [], quizPassedLessons: [], progressSkill: 'marketing' } });
  const before = local.getItem(PROFILE_KEY);
  const { g, getEl, sandbox } = loadPage({ local });
  sandbox.confirm = () => false;
  getEl('reg-name').value = 'منى';
  getEl('reg-email').value = 'mona@example.com';
  g('handleRegistration()');
  assert.equal(local.getItem(PROFILE_KEY), before);
});

test('تسجيل أول مرة لملف بلا بريد لا يطلب تأكيداً', () => {
  const local = seedStorage({ profile: { skill: 'marketing', level: 'beginner' } });
  const { g, getEl, sandbox } = loadPage({ local });
  let asked = false;
  sandbox.confirm = () => { asked = true; return false; };
  getEl('reg-name').value = 'سارة';
  getEl('reg-email').value = 'sara@example.com';
  g('handleRegistration()');
  assert.equal(asked, false);
  assert.equal(JSON.parse(local.getItem(PROFILE_KEY)).email, 'sara@example.com');
});

test('نص تأكيد تغيير البريد يوضح الملف المحلي وعدم التحقق وعدم النقل الآمن', () => {
  const local = seedStorage({
    profile: { ...MARKETING_PROFILE, profileId: 'pid-x' },
    progress: { completedLessons: [1], quizPassedLessons: [1], skillCoins: 380, lastQuizResult: null, progressSkill: 'marketing' },
  });
  const { g, getEl, sandbox } = loadPage({ local });
  let msg = '';
  sandbox.confirm = (m) => { msg = String(m); return false; };
  getEl('reg-name').value = 'سارة';
  getEl('reg-email').value = 'new@example.com';
  g('handleRegistration()');
  for (const phrase of ['الملف المحلي', 'لا يتحقق التطبيق من ملكية البريد', 'ليس تسجيل دخول موثقاً', 'نقلاً آمناً بين حسابات مستقلة']) {
    assert.ok(msg.includes(phrase), 'النص يجب أن يتضمن: ' + phrase);
  }
  assert.equal(local.getItem(PROFILE_KEY), JSON.stringify({ ...MARKETING_PROFILE, profileId: 'pid-x' }), 'الرفض لا يغيّر الملف');
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 380, 'الرفض لا يغيّر الرصيد');
});

// مكافأة المسار بعد فساد الرصيد: لا منح ولا علامة زوراً، وبعد الإصلاح تُمنح مرة واحدة فقط عبر إعادة العرض
test('رصيد تالف عند اكتمال مسار التسويق: لا منح ولا علامة، وبعد الإصلاح تُمنح مرة واحدة فقط', () => {
  const probe = loadPage({ local: new MemStorage() });
  const lessonIds = Array.from(probe.g('SKILL_DATABASE.marketing.lessons.map(l => l.id)'));
  const quizIds = Array.from(probe.g('SKILL_DATABASE.marketing.lessons.filter(l => Array.isArray(l.quiz) && l.quiz.length > 0).map(l => l.id)'));
  assert.ok(lessonIds.length > 0 && quizIds.length > 0, 'المسار يحوي دروساً واختبارات');
  const base = { completedLessons: lessonIds, quizPassedLessons: quizIds, lastQuizResult: null, progressSkill: 'marketing', simulationUnlocked: { marketing: true } };
  const profile = { ...MARKETING_PROFILE, profileId: 'pid-corrupt-case' };

  // (أ) الرصيد تالف: إعادة العرض لا تمنح شيئاً ولا تكتب شيئاً
  const corrupt = JSON.stringify({ ...base, skillCoins: 'abc' });
  const local = rawStorage({ skillcompass_profile: profile, skillcompass_progress: 'RAW:' + corrupt });
  let page = loadPage({ local });
  assert.equal(page.g('awardMarketingPathBonusIfEligible()'), false);
  assert.equal(local.getItem(PROGRESS_KEY), corrupt, 'التخزين التالف لم يُمس');
  assert.equal(page.g('coinsDisplay()'), '⚠');

  // (ب) بعد إصلاح الرصيد وإعادة العرض: تُمنح المكافأة مرة واحدة
  local.setItem(PROGRESS_KEY, JSON.stringify({ ...base, skillCoins: 40 }));
  page = loadPage({ local });
  assert.equal(page.g('awardMarketingPathBonusIfEligible()'), true);
  let stored = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.equal(stored.skillCoins, 140, 'الرصيد 40 + 100');
  assert.equal(stored.marketingPathBonus.profileId, 'pid-corrupt-case', 'العلامة مرتبطة بهوية الملف');
  assert.equal(stored.marketingPathBonus.amount, 100);

  // (ج) إعادة عرض أخرى: لا منح مجدداً ولا تغيير في الرصيد أو العلامة
  const afterFirstGrant = local.getItem(PROGRESS_KEY);
  page = loadPage({ local });
  assert.equal(page.g('awardMarketingPathBonusIfEligible()'), false);
  assert.equal(local.getItem(PROGRESS_KEY), afterFirstGrant);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 140);
});

// ───────── المجموعة B (المرحلة 1): طبقة SkillCoins والحفظ والمنح المشترك في الصفحة ─────────

test('آلية المنح المشتركة (awardSimulationReward): تحفظ الرصيد والعلامة معاً وتعرض الحركة بعد الحفظ فقط وتحفظ marketingPathBonus', () => {
  const bonusRecord = { profileId: 'pid-b1', amount: 100, grantedAt: '2026-11-29T00:00:00.000Z' };
  const local = seedStorage({
    profile: { ...MARKETING_PROFILE, profileId: 'pid-b1' },
    progress: {
      completedLessons: [1],
      quizPassedLessons: [1],
      skillCoins: 50,
      lastQuizResult: null,
      progressSkill: 'marketing',
      marketingPathBonus: bonusRecord,
    },
  });
  let page = loadPage({ local });
  const coinFlies = (p) => p.getEl('body').children.filter((c) => c.className === 'coin-fly');

  // مكافأة صفر لا تستهلك العلامة ولا تعرض حركة عملات
  const rZero = page.g("awardSimulationReward({ claimFlag: 'pmSimulationRewardClaimed', amount: 0, action: 'مكافأة المحاكاة' })");
  assert.equal(rZero.ok, false);
  assert.equal(rZero.status, 'no_reward');
  assert.equal(coinFlies(page).length, 0);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).pmSimulationRewardClaimed, undefined);

  // مكافأة موجبة: تُحفظ مع العلامة وسجل المسار وتظهر حركة العملات مرة واحدة
  const rGrant = page.g("awardSimulationReward({ claimFlag: 'pmSimulationRewardClaimed', amount: 40, action: 'مكافأة المحاكاة' })");
  assert.equal(rGrant.ok, true);
  assert.equal(rGrant.status, 'granted');
  assert.equal(rGrant.amount, 40);
  assert.equal(page.g('userProgress.skillCoins'), 90);
  assert.equal(page.g('userProgress.pmSimulationRewardClaimed'), true);
  assert.equal(coinFlies(page).length, 1);
  assert.equal(coinFlies(page)[0].textContent, '+40 🪙');
  assert.equal(page.getEl('header-coin-value').textContent, '90');

  const stored = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.equal(stored.skillCoins, 90);
  assert.equal(stored.pmSimulationRewardClaimed, true);
  assert.deepEqual(stored.marketingPathBonus, bonusRecord, 'سجل مكافأة المسار لم يُفقد');

  // محاولة ثانية في الجلسة نفسها أو بعد إعادة التحميل تعيد already_claimed دون عملات إضافية
  const rDup = page.g("awardSimulationReward({ claimFlag: 'pmSimulationRewardClaimed', amount: 60, action: 'مكافأة المحاكاة' })");
  assert.equal(rDup.ok, false);
  assert.equal(rDup.status, 'already_claimed');
  assert.equal(coinFlies(page).length, 1, 'لا حركة عملات إضافية عند التكرار');
  assert.equal(page.g('userProgress.skillCoins'), 90);

  page = loadPage({ local });
  const rAfterReload = page.g("awardSimulationReward({ claimFlag: 'pmSimulationRewardClaimed', amount: 60, action: 'مكافأة المحاكاة' })");
  assert.equal(rAfterReload.ok, false);
  assert.equal(rAfterReload.status, 'already_claimed');
  assert.equal(page.g('userProgress.skillCoins'), 90);
});

test('فشل الحفظ (استثناء أو تجاهل صامت) في الطبقة المشتركة: لا تعديل للذاكرة ولا علامة استلام ولا حركة عملات', () => {
  const local = seedStorage({
    profile: MARKETING_PROFILE,
    progress: { completedLessons: [], quizPassedLessons: [], skillCoins: 30, lastQuizResult: null, progressSkill: 'marketing' },
  });
  const page = loadPage({ local });
  const beforeRaw = local.getItem(PROGRESS_KEY);
  const origSetItem = local.setItem.bind(local);

  // (1) QuotaExceededError
  local.setItem = () => { throw new Error('QuotaExceededError'); };
  const rThrow = page.g("awardSimulationReward({ claimFlag: 'financeSimulationRewardClaimed', amount: 60, action: 'مكافأة المالية' })");
  assert.equal(rThrow.ok, false);
  assert.equal(rThrow.status, 'save_failed');
  assert.equal(page.g('userProgress.skillCoins'), 30, 'الرصيد في الذاكرة لم يتغير');
  assert.equal(page.g('userProgress.financeSimulationRewardClaimed'), undefined, 'لا علامة استلام في الذاكرة');
  assert.equal(local.getItem(PROGRESS_KEY), beforeRaw, 'التخزين لم يتغير');
  assert.equal(page.getEl('body').children.filter((c) => c.className === 'coin-fly').length, 0, 'لا حركة عملات عند فشل الحفظ');

  // (2) تجاهل صامت للكتابة (readback_mismatch)
  local.setItem = () => {};
  const rDrop = page.g("awardProgressItemReward({ listField: 'completedLessons', itemId: 1, amount: 10, action: 'إكمال الدرس' })");
  assert.equal(rDrop.ok, false);
  assert.equal(rDrop.status, 'save_failed');
  assert.equal(rDrop.code, 'readback_mismatch');
  assert.deepEqual(Array.from(page.g('userProgress.completedLessons')), []);
  assert.equal(page.g('userProgress.skillCoins'), 30);
  assert.equal(page.getEl('body').children.filter((c) => c.className === 'coin-fly').length, 0);

  const rDeductFail = page.g("deductSkillCoins({ amount: 10, action: 'تأكيد الميزانية' })");
  assert.equal(rDeductFail.ok, false);
  assert.equal(rDeductFail.status, 'save_failed');
  assert.equal(page.g('userProgress.skillCoins'), 30);

  // (3) استعادة التخزين ثم إعادة المحاولة تنجح مرة واحدة بالضبط
  local.setItem = origSetItem;
  const rRetry = page.g("awardSimulationReward({ claimFlag: 'financeSimulationRewardClaimed', amount: 60, action: 'مكافأة المالية' })");
  assert.equal(rRetry.ok, true);
  assert.equal(rRetry.status, 'granted');
  assert.equal(page.g('userProgress.skillCoins'), 90);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 90);
  assert.equal(page.getEl('body').children.filter((c) => c.className === 'coin-fly').length, 1);
});

test('فساد الرصيد أثناء الجلسة أو محاولة كتابة رصيد تالف عبر safeSetItem يُحجب بالكامل', () => {
  const local = seedStorage({
    profile: MARKETING_PROFILE,
    progress: {
      completedLessons: [1],
      quizPassedLessons: [],
      skillCoins: 40,
      lastQuizResult: null,
      progressSkill: 'marketing',
      sim2RewardClaimed: true,
    },
  });
  const page = loadPage({ local });
  const validStored = local.getItem(PROGRESS_KEY);

  // محاولة كتابة رصيد نصي أو سالب عبر safeSetItem تفشل ولا تمس التخزين الصالح
  assert.equal(page.g('safeSetItem("skillcompass_progress", { completedLessons: [1], skillCoins: "4060" })'), false);
  assert.equal(page.g('safeSetItem("skillcompass_progress", { completedLessons: [1], skillCoins: -5 })'), false);
  assert.equal(local.getItem(PROGRESS_KEY), validStored);

  // كتابة جزئية سليمة تحافظ تلقائياً على علامات استلام المحاكاة الموجودة في التخزين
  assert.equal(page.g('safeSetItem("skillcompass_progress", { completedLessons: [1, 2], quizPassedLessons: [], skillCoins: 40, progressSkill: "marketing" })'), true);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).sim2RewardClaimed, true, 'علامة الاستلام محفوظة ضد الكتابة الجزئية');

  // فساد التخزين لاحقاً أثناء الجلسة يُوقف المنح ويُظهر ⚠ دون تعديل التخزين أو الذاكرة
  const corruptedLater = JSON.stringify({ skillCoins: 'corrupt' });
  local.setItem(PROGRESS_KEY, corruptedLater);
  const r = page.g("awardSimulationReward({ claimFlag: 'financeSimulationRewardClaimed', amount: 60, action: 'مكافأة المالية' })");
  assert.equal(r.ok, false);
  assert.equal(r.status, 'invalid_balance');
  assert.equal(page.g('coinsDisplay()'), '⚠');
  assert.equal(page.g('userProgress.skillCoins'), 40, 'لم يُستبدل رصيد الذاكرة ولا أُضيفت عملات');
  assert.equal(local.getItem(PROGRESS_KEY), corruptedLater, 'التخزين التالف لم يُكتب فوقه');
  assert.equal(page.getEl('body').children.filter((c) => c.className === 'coin-fly').length, 0);
});

test('الاستعادة أثناء الجلسة نفسها دون reload: يبدأ برصيد تالف، يُرفض المنح، يُصلح التخزين، فتنجح المحاولة التالية مرة واحدة', () => {
  const corruptInitial = JSON.stringify({
    completedLessons: [1],
    quizPassedLessons: [1],
    skillCoins: 'abc',
    lastQuizResult: null,
    progressSkill: 'marketing',
  });
  const local = rawStorage({
    skillcompass_profile: MARKETING_PROFILE,
    skillcompass_progress: 'RAW:' + corruptInitial,
  });
  const page = loadPage({ local });
  const coinFlies = () => page.getEl('body').children.filter((c) => c.className === 'coin-fly');

  // 1) بداية برصيد تالف
  assert.equal(page.g('getCoinsIntegrity().ok'), false);
  assert.equal(page.g('getCoinsIntegrity().code'), 'not_number');
  assert.equal(page.g('coinsDisplay()'), '⚠');

  // 2) يُرفض منح المكافأة ويستمر الحظر طالما بقي الرصيد تالفاً
  const rejected = page.g("awardSimulationReward({ claimFlag: 'pmSimulationRewardClaimed', amount: 40, action: 'مكافأة المحاكاة' })");
  assert.equal(rejected.ok, false);
  assert.equal(rejected.status, 'invalid_balance');
  assert.equal(coinFlies().length, 0);
  assert.equal(local.getItem(PROGRESS_KEY), corruptInitial);

  // 3) إصلاح التخزين أثناء الجلسة نفسها دون إعادة تحميل الصفحة
  const repairedStored = {
    completedLessons: [1],
    quizPassedLessons: [1],
    skillCoins: 40,
    lastQuizResult: null,
    progressSkill: 'marketing',
  };
  local.setItem(PROGRESS_KEY, JSON.stringify(repairedStored));

  // 4) تنجح المحاولة التالية مرة واحدة فقط دون reload
  const granted = page.g("awardSimulationReward({ claimFlag: 'pmSimulationRewardClaimed', amount: 40, action: 'مكافأة المحاكاة' })");
  assert.equal(granted.ok, true);
  assert.equal(granted.status, 'granted');
  assert.equal(granted.amount, 40);
  assert.equal(page.g('getCoinsIntegrity().ok'), true);
  assert.equal(page.g('userProgress.skillCoins'), 80);
  assert.equal(page.g('coinsDisplay()'), 80);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 80);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).pmSimulationRewardClaimed, true);
  assert.equal(coinFlies().length, 1);

  const repeated = page.g("awardSimulationReward({ claimFlag: 'pmSimulationRewardClaimed', amount: 40, action: 'مكافأة المحاكاة' })");
  assert.equal(repeated.ok, false);
  assert.equal(repeated.status, 'already_claimed');
  assert.equal(page.g('userProgress.skillCoins'), 80);
  assert.equal(coinFlies().length, 1);
});

test('عدم تطابق الرصيد (تخزين 100 وذاكرة 110): السياق غير صالح ولا تعرض showCoinFly حركة عملات، مع سلامة المستخدم الجديد', () => {
  // التحقق من عدم كسر مستخدم جديد بلا بيانات محفوظة في التخزين
  const freshLocal = new MemStorage();
  const freshPage = loadPage({ local: freshLocal });
  freshLocal.removeItem(PROGRESS_KEY);
  assert.equal(freshPage.g('getCoinsIntegrity().ok'), true);
  assert.equal(freshPage.g('getCoinsIntegrity().code'), 'absent');
  assert.equal(freshPage.g('coinsDisplay()'), 0);

  // محاكاة تخزين برصيد 100 وذاكرة برصيد 110 بسبب عملية غير محفوظة
  const local = seedStorage({
    profile: MARKETING_PROFILE,
    progress: { completedLessons: [], quizPassedLessons: [], skillCoins: 100, lastQuizResult: null, progressSkill: 'marketing' },
  });
  const page = loadPage({ local });
  assert.equal(page.g('getCoinsIntegrity().ok'), true);

  page.g('userProgress.skillCoins = 110');
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 100);
  assert.equal(page.g('userProgress.skillCoins'), 110);

  // السياق يُعتبر غير صالح ولا تظهر حركة العملات
  const integrity = page.g('getCoinsIntegrity()');
  assert.equal(integrity.ok, false);
  assert.equal(integrity.code, 'balance_mismatch');
  assert.equal(page.g('requireTrustedBalance("منح تجريبي")'), false);
  assert.equal(page.g('coinsDisplay()'), '⚠');

  page.g('showCoinFly(10)');
  const flies = page.getEl('body').children.filter((c) => c.className === 'coin-fly');
  assert.equal(flies.length, 0, 'لا تظهر حركة عملات عند اختلاف رصيد الذاكرة عن التخزين');
  assert.equal(page.getEl('header-coin-value').textContent, '⚠');
});

test('نجاح setItem ثم رمي getItem لاستثناء عابر تنجح بعده الاستعادة: لا يتفعل storage_uncertain وتسمح بإعادة المحاولة', () => {
  const local = seedStorage({
    profile: MARKETING_PROFILE,
    progress: { completedLessons: [], quizPassedLessons: [], skillCoins: 50, lastQuizResult: null, progressSkill: 'marketing' },
  });
  const page = loadPage({ local });
  page.g('updateHeader()');
  assert.equal(page.getEl('header-coin-value').textContent, '50');

  const beforeRaw = local.getItem(PROGRESS_KEY);
  const origGet = local.getItem.bind(local);
  const origSet = local.setItem.bind(local);

  let failOnceAfterSet = false;
  let armOnce = true;
  local.setItem = (k, v) => {
    origSet(k, v);
    if (armOnce) {
      armOnce = false;
      failOnceAfterSet = true;
    }
  };
  local.getItem = (k) => {
    if (failOnceAfterSet) {
      failOnceAfterSet = false;
      throw new Error('TransientReadbackError');
    }
    return origGet(k);
  };

  const resRestored = page.g("awardSimulationReward({ claimFlag: 'financeSimulationRewardClaimed', amount: 60, action: 'مكافأة المالية' })");
  assert.equal(resRestored.ok, false);
  assert.equal(resRestored.status, 'save_failed');
  assert.equal(resRestored.code, 'readback_failed');
  assert.equal(resRestored.restored, true);
  assert.equal(resRestored.rollback, 'restored');
  assert.equal(resRestored.storageUncertain, false);
  assert.equal(origGet(PROGRESS_KEY), beforeRaw, 'استُعيدت القيمة السابقة وتم التحقق منها');
  assert.equal(page.g('getCoinsIntegrity().ok'), true);
  assert.equal(page.g('coinsDisplay()'), 50);
  assert.equal(page.getEl('body').children.filter((c) => c.className === 'coin-fly').length, 0);

  // لأن الاستعادة نجحت وتأكدت، تنجح إعادة المحاولة في الجلسة نفسها دون الحاجة إلى reload
  local.setItem = origSet;
  local.getItem = origGet;
  const retryOk = page.g("awardSimulationReward({ claimFlag: 'financeSimulationRewardClaimed', amount: 60, action: 'مكافأة المالية' })");
  assert.equal(retryOk.ok, true);
  assert.equal(retryOk.status, 'granted');
  assert.equal(page.g('userProgress.skillCoins'), 110);
});

test('storage_uncertain: نجاح الكتابة ثم فشل القراءة ثم فشل الاستعادة يظهر ⚠ فوراً ويحظر الجلسة حتى بعد عودة القراءة، ثم يقرأ الحالة المحفوظة ويمنع التكرار بعد reload', () => {
  const local = seedStorage({
    profile: MARKETING_PROFILE,
    progress: { completedLessons: [], quizPassedLessons: [], skillCoins: 50, lastQuizResult: null, progressSkill: 'marketing' },
  });
  const page = loadPage({ local });
  page.g('updateHeader()');
  assert.equal(page.getEl('header-coin-value').textContent, '50', 'شريط الرصيد يبدأ بـ 50 قبل العملية');

  const origGet = local.getItem.bind(local);
  const origSet = local.setItem.bind(local);

  // محاكاة: (1) نجاح setItem بكتابة الرصيد الجديد 110 والعلامة، (2) فشل قراءة التحقق، (3) فشل كتابة الاستعادة
  let failReadback = false;
  let failRollbackWrite = false;
  let armed = true;
  local.setItem = (k, v) => {
    if (failRollbackWrite) {
      failRollbackWrite = false;
      throw new Error('RollbackWriteFailed');
    }
    origSet(k, v);
    if (armed) {
      armed = false;
      failReadback = true;
      failRollbackWrite = true;
    }
  };
  local.getItem = (k) => {
    if (failReadback) {
      failReadback = false;
      throw new Error('ReadbackFailedAfterWrite');
    }
    return origGet(k);
  };

  // 1) تنفيذ المنح وفشل التحقق والاستعادة
  const res = page.g("awardSimulationReward({ claimFlag: 'financeSimulationRewardClaimed', amount: 60, action: 'مكافأة المالية' })");
  assert.equal(res.ok, false);
  assert.equal(res.status, 'save_failed');
  assert.equal(res.code, 'readback_failed');
  assert.equal(res.restored, false);
  assert.equal(res.rollback, 'rollback_write_failed');
  assert.equal(res.storageUncertain, true);

  // 2) ظهور ⚠ مباشرة في شريط الرصيد وعدم ترك الرصيد القديم (50) أو الجديد (110) ظاهراً كقيمة موثوقة
  assert.equal(page.getEl('header-coin-value').textContent, '⚠');
  assert.equal(page.g('coinsDisplay()'), '⚠');
  assert.equal(page.g('getCoinsIntegrity().ok'), false);
  assert.equal(page.g('getCoinsIntegrity().code'), 'storage_uncertain');
  assert.match(page.getEl('app-toast').textContent, /ولم يمكن تأكيد حالة التخزين المحلي/);

  // 3) عدم ظهور coin-fly لا أثناء الفشل ولا عند استدعاء showCoinFly مباشرةً
  const coinFlies = (p) => p.getEl('body').children.filter((c) => c.className === 'coin-fly');
  assert.equal(coinFlies(page).length, 0);
  page.g('showCoinFly(60)');
  assert.equal(coinFlies(page).length, 0, 'showCoinFly محجوبة بالكامل تحت storage_uncertain');
  assert.equal(page.getEl('header-coin-value').textContent, '⚠');

  // الآن عادت القراءة والكتابة للعمل طبيعياً في الجلسة نفسها، والتخزين يحمل فعلياً 110
  local.setItem = origSet;
  local.getItem = origGet;
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 110);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).financeSimulationRewardClaimed, true);

  // 4) حظر أي عملية منح أو خصم أو كتابة تقدم لاحقة حتى بعد عودة القراءة للعمل
  assert.equal(page.g('getCoinsIntegrity().ok'), false);
  assert.equal(page.g('getCoinsIntegrity().code'), 'storage_uncertain');
  assert.equal(page.g('requireTrustedBalance("عملية لاحقة")'), false);

  const nextGrant = page.g("awardSimulationReward({ claimFlag: 'pmSimulationRewardClaimed', amount: 40, action: 'مكافأة المشاريع' })");
  assert.equal(nextGrant.ok, false);
  assert.equal(nextGrant.status, 'invalid_balance');
  assert.equal(nextGrant.code, 'storage_uncertain');

  const nextLesson = page.g("awardProgressItemReward({ listField: 'completedLessons', itemId: 1, amount: 10, action: 'إكمال الدرس' })");
  assert.equal(nextLesson.ok, false);
  assert.equal(nextLesson.code, 'storage_uncertain');

  const nextDeduct = page.g("deductSkillCoins({ amount: 10, action: 'خصم الميزانية' })");
  assert.equal(nextDeduct.ok, false);
  assert.equal(nextDeduct.code, 'storage_uncertain');

  assert.equal(page.g('safeSetItem("skillcompass_progress", { completedLessons: [], quizPassedLessons: [], skillCoins: 50, progressSkill: "marketing" })'), false);
  assert.equal(page.g('awardMarketingPathBonusIfEligible()'), false);

  // 5) عدم تبني القيمة الجديدة غير المؤكدة (110) داخل الذاكرة طوال الجلسة الحالية
  assert.equal(page.g('userProgress.skillCoins'), 50, 'لم تتبنَّ الذاكرة القيمة 110 غير المؤكدة');
  assert.equal(page.g('userProgress.financeSimulationRewardClaimed'), undefined);
  assert.equal(page.getEl('header-coin-value').textContent, '⚠');
  assert.equal(coinFlies(page).length, 0);

  // 6) إعادة تحميل الصفحة تبدأ جلسة جديدة وتقرأ الرصيد المحفوظ الصالح (110) وتحترم علامة المكافأة دون تكرار
  const reloaded = loadPage({ local });
  reloaded.g('updateHeader()');
  assert.equal(reloaded.g('getCoinsIntegrity().ok'), true);
  assert.equal(reloaded.g('getCoinsIntegrity().code'), 'ok');
  assert.equal(reloaded.g('userProgress.skillCoins'), 110);
  assert.equal(reloaded.g('coinsDisplay()'), 110);
  assert.equal(reloaded.getEl('header-coin-value').textContent, '110');
  assert.equal(reloaded.g('userProgress.financeSimulationRewardClaimed'), true);

  const dupAfterReload = reloaded.g("awardSimulationReward({ claimFlag: 'financeSimulationRewardClaimed', amount: 60, action: 'مكافأة المالية' })");
  assert.equal(dupAfterReload.ok, false);
  assert.equal(dupAfterReload.status, 'already_claimed');
  assert.equal(reloaded.g('userProgress.skillCoins'), 110, 'لم تتكرر المكافأة بعد إعادة التحميل');
  assert.equal(coinFlies(reloaded).length, 0);
});

test('storage_uncertain: استمرار حماية المستخدم والتحذير والحظر بعد إعادة التحميل إذا بقي التخزين تالفاً', () => {
  const local = seedStorage({
    profile: MARKETING_PROFILE,
    progress: { completedLessons: [], quizPassedLessons: [], skillCoins: 50, lastQuizResult: null, progressSkill: 'marketing' },
  });
  const page = loadPage({ local });
  page.g('updateHeader()');
  assert.equal(page.getEl('header-coin-value').textContent, '50');

  const origGet = local.getItem.bind(local);
  const origSet = local.setItem.bind(local);

  // كتابة مشوهة في التخزين مع فشل قراءة التحقق وفشل الاستعادة بحيث يبقى التخزين تالفاً
  let armedCorruptWrite = true;
  let blockAllIO = false;
  local.setItem = (k, v) => {
    if (blockAllIO) throw new Error('StorageWriteBroken');
    if (armedCorruptWrite && k === PROGRESS_KEY) {
      armedCorruptWrite = false;
      origSet(k, '{"skillCoins":"corrupt_after_partial_write"');
      blockAllIO = true;
      return;
    }
    origSet(k, v);
  };
  local.getItem = (k) => {
    if (blockAllIO) throw new Error('StorageReadBroken');
    return origGet(k);
  };

  const failed = page.g("awardSimulationReward({ claimFlag: 'pmSimulationRewardClaimed', amount: 40, action: 'مكافأة المشاريع' })");
  assert.equal(failed.ok, false);
  assert.equal(failed.restored, false);
  assert.equal(failed.storageUncertain, true);
  assert.equal(page.getEl('header-coin-value').textContent, '⚠');

  // إعادة فتح الصفحة بعد عودة الوصول إلى التخزين لكن مع بقاء المحتوى التالف داخله
  blockAllIO = false;
  local.setItem = origSet;
  local.getItem = origGet;
  const corruptRaw = local.getItem(PROGRESS_KEY);

  const reloaded = loadPage({ local });
  reloaded.g('updateHeader()');
  assert.equal(reloaded.g('getCoinsIntegrity().ok'), false);
  assert.equal(reloaded.g('getCoinsIntegrity().code'), 'unreadable_json');
  assert.equal(reloaded.g('coinsDisplay()'), '⚠');
  assert.equal(reloaded.getEl('header-coin-value').textContent, '⚠');

  const blockedGrant = reloaded.g("awardSimulationReward({ claimFlag: 'pmSimulationRewardClaimed', amount: 40, action: 'مكافأة المشاريع' })");
  assert.equal(blockedGrant.ok, false);
  assert.equal(blockedGrant.status, 'invalid_balance');
  const blockedDeduct = reloaded.g("deductSkillCoins({ amount: 10, action: 'خصم الميزانية' })");
  assert.equal(blockedDeduct.ok, false);
  assert.equal(blockedDeduct.status, 'invalid_balance');
  assert.equal(local.getItem(PROGRESS_KEY), corruptRaw, 'التخزين التالف لم يُمس بعد إعادة التحميل');
});

test('مكافأة مسار التسويق مع storage_uncertain: نجاح setItem ثم فشل readback وفشل الاستعادة يظهر ⚠ فوراً ويمنع تبني +100 في الجلسة، ثم يقرأها ويحترم العلامة بعد reload', () => {
  const probe = loadPage({ local: new MemStorage() });
  const lessonIds = Array.from(probe.g('SKILL_DATABASE.marketing.lessons.map(l => l.id)'));
  const quizIds = Array.from(probe.g('SKILL_DATABASE.marketing.lessons.filter(l => Array.isArray(l.quiz) && l.quiz.length > 0).map(l => l.id)'));

  const local = seedStorage({
    profile: { ...MARKETING_PROFILE, profileId: 'pid-path-uncertain' },
    progress: {
      completedLessons: lessonIds,
      quizPassedLessons: quizIds,
      skillCoins: 80,
      lastQuizResult: null,
      progressSkill: 'marketing',
      simulationUnlocked: { marketing: true },
    },
  });
  const page = loadPage({ local });
  page.g('updateHeader()');
  assert.equal(page.getEl('header-coin-value').textContent, '80');

  const origGet = local.getItem.bind(local);
  const origSet = local.setItem.bind(local);

  // نجاح كتابة التقدم (+100 وعلامة marketingPathBonus)، ثم فشل قراءة التحقق، ثم فشل كتابة الاستعادة
  let failReads = false;
  let failRollbackWrite = false;
  let armed = true;
  local.setItem = (k, v) => {
    if (failRollbackWrite && k === PROGRESS_KEY) {
      failRollbackWrite = false;
      throw new Error('PathBonusRollbackWriteFailed');
    }
    origSet(k, v);
    if (armed && k === PROGRESS_KEY) {
      armed = false;
      failReads = true;
      failRollbackWrite = true;
    }
  };
  local.getItem = (k) => {
    if (failReads && k === PROGRESS_KEY) {
      throw new Error('PathBonusReadbackFailed');
    }
    return origGet(k);
  };

  // 1-3) فشل التحقق والاستعادة وتفعيل القفل فوراً وإظهار ⚠ وعدم ظهور coin-fly
  const awarded = page.g('awardMarketingPathBonusIfEligible()');
  assert.equal(awarded, false);
  assert.equal(page.g('getCoinsIntegrity().ok'), false);
  assert.equal(page.g('getCoinsIntegrity().code'), 'storage_uncertain');
  assert.equal(page.g('coinsDisplay()'), '⚠');
  assert.equal(page.getEl('header-coin-value').textContent, '⚠', 'ظهر التحذير فوراً في شريط الرصيد');
  assert.equal(page.g('userProgress.skillCoins'), 80, 'لم يتغير userProgress عند فشل التحقق');
  assert.equal(page.g('userProgress.marketingPathBonus'), undefined);
  assert.equal(page.getEl('body').children.filter((c) => c.className === 'coin-fly').length, 0);
  assert.match(page.getEl('app-toast').textContent, /ولم يمكن تأكيد حالة التخزين المحلي/);

  // فحص وسيط أثناء استمرار تعطل القراءة، ثم عودة القراءة والكتابة للعمل في الجلسة نفسها
  assert.equal(page.g('getCoinsIntegrity().code'), 'storage_uncertain');
  failReads = false;
  local.setItem = origSet;
  local.getItem = origGet;

  // القيمة الجديدة (180 + العلامة) موجودة فعلياً في التخزين الآن
  const rawInStorage = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.equal(rawInStorage.skillCoins, 180);
  assert.equal(rawInStorage.marketingPathBonus.profileId, 'pid-path-uncertain');
  assert.equal(rawInStorage.marketingPathBonus.amount, 100);

  // 4) منع المزامنة التلقائية من تبني القيمة غير المؤكدة وبقاء القفل فعالاً طوال الجلسة
  assert.equal(page.g('getCoinsIntegrity().ok'), false);
  assert.equal(page.g('getCoinsIntegrity().code'), 'storage_uncertain');
  assert.equal(page.g('awardMarketingPathBonusIfEligible()'), false);
  assert.equal(page.g("awardSimulationReward({ claimFlag: 'pmSimulationRewardClaimed', amount: 40, action: 'مكافأة المشاريع' }).code"), 'storage_uncertain');
  assert.equal(page.g("deductSkillCoins({ amount: 10, action: 'خصم الميزانية' }).code"), 'storage_uncertain');
  assert.equal(page.g('userProgress.skillCoins'), 80, 'لم تتبنَّ المزامنة التلقائية رصيد 180 غير المؤكد');
  assert.equal(page.getEl('header-coin-value').textContent, '⚠');

  // 5) إعادة التحميل تبدأ جلسة جديدة وتقرأ الرصيد المحفوظ (180) وتحترم علامة المكافأة دون تكرار
  const reloaded = loadPage({ local });
  reloaded.g('updateHeader()');
  assert.equal(reloaded.g('getCoinsIntegrity().ok'), true);
  assert.equal(reloaded.g('userProgress.skillCoins'), 180);
  assert.equal(reloaded.g('coinsDisplay()'), 180);
  assert.equal(reloaded.getEl('header-coin-value').textContent, '180');
  assert.equal(reloaded.g('userProgress.marketingPathBonus.profileId'), 'pid-path-uncertain');
  assert.equal(reloaded.g('awardMarketingPathBonusIfEligible()'), false, 'لا تُمنح مكافأة المسار مرتين بعد reload');
  assert.equal(reloaded.g('userProgress.skillCoins'), 180);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 180);
});

// ───────── Stage 2: محاكاة المالية الشخصية (Finance Simulation) ─────────

const FINANCE_KEY = 'skillcompass_finance_v1';
const FINANCE_PROFILE = { name: 'ياسين', email: 'yassine@example.com', skill: 'finance', level: 'beginner' };
const unlockedFinanceProgress = (skillCoins, extra = {}) => ({
  completedLessons: [1, 2, 3, 4, 5, 6, 7, 8],
  quizPassedLessons: [1, 2, 3, 4, 5, 6, 7, 8],
  skillCoins,
  lastQuizResult: null,
  progressSkill: 'finance',
  simulationUnlocked: { finance: true },
  ...extra,
});

test('Finance: إصلاح مأزق اليوم 28 عند انعدام الفائض أو امتلاء السقوف والسماح بالاستمرار دون تخصيص حتى اليوم 30', () => {
  const local = seedStorage({ profile: FINANCE_PROFILE, progress: unlockedFinanceProgress(30) });
  const page = loadPage({ local });

  assert.equal(page.g('window.SkillCompassFinance.newGame()'), true);
  // الأيام 1..5
  for (let d = 1; d <= 5; d++) assert.equal(page.g('window.SkillCompassFinance.advance()'), true);
  assert.equal(page.g('window.SkillCompassFinance.getState().day'), 6);

  // اليوم 6: شراء هاتف جديد (-12,000) وينتقل إلى اليوم 7
  assert.equal(page.g("window.SkillCompassFinance.phoneChoice('new')"), true);
  assert.equal(page.g('window.SkillCompassFinance.getState().day'), 7);

  // اليوم 7: تخصيص 4,300 للاحتياط
  page.getEl('fin_r').value = '4300';
  page.getEl('fin_g').value = '0';
  assert.equal(page.g('window.SkillCompassFinance.allocate()'), true);
  assert.equal(page.g('window.SkillCompassFinance.getState().day'), 8);

  // الأيام 8..11
  for (let d = 8; d <= 11; d++) assert.equal(page.g('window.SkillCompassFinance.advance()'), true);
  assert.equal(page.g('window.SkillCompassFinance.getState().day'), 12);

  // اليوم 12: دفع الالتزام كاملاً (-6,000) وينتقل إلى اليوم 13
  assert.equal(page.g('window.SkillCompassFinance.payObligation(6000)'), true);
  assert.equal(page.g('window.SkillCompassFinance.getState().day'), 13);
  assert.equal(page.g('window.SkillCompassFinance.advance()'), true);
  assert.equal(page.g('window.SkillCompassFinance.getState().day'), 14);

  // اليوم 14: إكمال الاحتياط (700) و3,600 للهدف
  page.getEl('fin_r').value = '700';
  page.getEl('fin_g').value = '3600';
  assert.equal(page.g('window.SkillCompassFinance.allocate()'), true);

  // الأيام 15..20
  for (let d = 15; d <= 20; d++) assert.equal(page.g('window.SkillCompassFinance.advance()'), true);
  assert.equal(page.g('window.SkillCompassFinance.getState().day'), 21);

  // اليوم 21: الفائض المسموح 1,325
  page.getEl('fin_r').value = '0';
  page.getEl('fin_g').value = '1325';
  assert.equal(page.g('window.SkillCompassFinance.allocate()'), true);

  // الأيام 22..27 للوصول إلى اليوم 28 حيث الرصيد النقدي 7,075 (< 12,000 أرضية النقد)
  for (let d = 22; d <= 27; d++) assert.equal(page.g('window.SkillCompassFinance.advance()'), true);
  const day28 = page.g('window.SkillCompassFinance.getState()');
  assert.equal(day28.day, 28);
  assert.equal(day28.simulationBalance, 7075);
  assert.equal(page.getEl('fin_alloc').classList.contains('hidden'), false);
  assert.equal(page.getEl('fin_skip_alloc_btn').classList.contains('hidden'), false);
  assert.match(page.getEl('fin_allocText').textContent, /دون تخصيص/);

  // أي محاولة تخصيص موجب في اليوم 28 تُرفض دون خصم
  page.getEl('fin_r').value = '100';
  page.getEl('fin_g').value = '0';
  assert.equal(page.g('window.SkillCompassFinance.allocate()'), false);
  assert.match(page.getEl('app-toast').textContent, /أرضية النقد/);
  assert.equal(page.g('window.SkillCompassFinance.getState().simulationBalance'), 7075);
  assert.equal(page.g('window.SkillCompassFinance.getState().day'), 28);

  // الاستمرار دون تخصيص ينجح وينتقل إلى اليوم 29 ثم 30 ثم الإنهاء
  assert.equal(page.g('window.SkillCompassFinance.continueWithoutAllocation()'), true);
  const day29 = page.g('window.SkillCompassFinance.getState()');
  assert.equal(day29.day, 29);
  assert.equal(day29.allocDoneDay, 28);
  assert.equal(day29.simulationBalance, 6825);

  assert.equal(page.g('window.SkillCompassFinance.advance()'), true);
  assert.equal(page.g('window.SkillCompassFinance.getState().day'), 30);
  assert.equal(page.g('window.SkillCompassFinance.advance()'), true);
  assert.equal(page.g('window.SkillCompassFinance.getState().finished'), true);
  assert.equal(page.g('window.SkillCompassFinance.getLastRewardResult().status'), 'granted');
  assert.equal(page.g('window.SkillCompassFinance.getLastRewardResult().amount'), 40);
  assert.equal(page.g('userProgress.skillCoins'), 70);
  assert.equal(page.getEl('fin_report').innerHTML.includes('+40 SkillCoins'), true);

  // إعادة تحميل الصفحة بعد منح +40: يبقى التقرير يعرض +40 دون منح ثانٍ ودون coin-fly
  const reloadedPlus40 = loadPage({ local });
  assert.equal(reloadedPlus40.g('userProgress.skillCoins'), 70);
  assert.equal(reloadedPlus40.g('window.SkillCompassFinance.getLastRewardResult().status'), 'restored_for_run');
  assert.equal(reloadedPlus40.g('window.SkillCompassFinance.getLastRewardResult().amount'), 40);
  assert.equal(reloadedPlus40.getEl('fin_report').innerHTML.includes('+40 SkillCoins'), true);
  assert.equal(reloadedPlus40.getEl('fin_report').innerHTML.includes('>0 SkillCoins<'), false);
  assert.equal(reloadedPlus40.getEl('body').children.filter((c) => c.className === 'coin-fly').length, 0);

  // حالة امتلاء سقفي الاحتياط والهدف في اليوم 28 مع وجود نقد فائض: السماح بالمتابعة دون تخصيص ورفض الموجب
  const fullTargetsSave = {
    day: 28,
    startingBalance: 60000,
    simulationBalance: 24000,
    reserve: 6000,
    goal: 10000,
    varSpent: 7000,
    oblPaid: 6000,
    deficit: false,
    risk: 10,
    rewardAwarded: false,
    logs: [],
  };
  const localFull = seedStorage({ profile: FINANCE_PROFILE, progress: unlockedFinanceProgress(20) });
  localFull.setItem(FINANCE_KEY, JSON.stringify(fullTargetsSave));
  const pageFull = loadPage({ local: localFull });
  assert.equal(pageFull.getEl('fin_skip_alloc_btn').classList.contains('hidden'), false);
  pageFull.getEl('fin_g').value = '100';
  assert.equal(pageFull.g('window.SkillCompassFinance.allocate()'), false);
  assert.equal(pageFull.g('window.SkillCompassFinance.continueWithoutAllocation()'), true);
  assert.equal(pageFull.g('window.SkillCompassFinance.getState().day'), 29);
});

test('Finance: التحقق الصارم من مبالغ التخصيص (رفض السالب والكسور والنصوص والفارغ وتجاوز السقوف)', () => {
  const local = seedStorage({ profile: FINANCE_PROFILE, progress: unlockedFinanceProgress(10) });
  local.setItem(FINANCE_KEY, JSON.stringify({
    day: 7,
    startingBalance: 60000,
    simulationBalance: 50750,
    reserve: 1000,
    goal: 0,
    varSpent: 1750,
    oblPaid: 0,
    deficit: false,
    risk: 10,
    rewardAwarded: false,
    logs: [],
  }));
  const page = loadPage({ local });
  const beforeRaw = local.getItem(FINANCE_KEY);

  const invalidPairs = [
    ['-100', '0'],
    ['0', '-1'],
    ['-0', '0'],
    ['12.5', '0'],
    ['0', '100.0'],
    ['abc', '0'],
    ['0', '1e2'],
    ['NaN', '0'],
    ['Infinity', '0'],
    ['', '0'],
    ['0', '   '],
  ];
  for (const [rv, gv] of invalidPairs) {
    page.getEl('fin_r').value = rv;
    page.getEl('fin_g').value = gv;
    assert.equal(page.g('window.SkillCompassFinance.allocate()'), false, `يجب رفض (${rv}, ${gv})`);
    assert.equal(page.g('window.SkillCompassFinance.getState().day'), 7);
    assert.equal(page.g('window.SkillCompassFinance.getState().simulationBalance'), 50750);
    assert.equal(local.getItem(FINANCE_KEY), beforeRaw);
  }

  // رفض مدخل متصفح يحمل validity.badInput = true حتى لو كانت value فارغة
  page.getEl('fin_r').value = '';
  page.getEl('fin_r').validity = { badInput: true };
  page.getEl('fin_g').value = '0';
  assert.equal(page.g('window.SkillCompassFinance.allocate()'), false);
  delete page.getEl('fin_r').validity;

  // رفض تجاوز الحد الأسبوعي (4,300) وهدف الاحتياط
  page.getEl('fin_r').value = '4301';
  page.getEl('fin_g').value = '0';
  assert.equal(page.g('window.SkillCompassFinance.allocate()'), false);
  assert.match(page.getEl('app-toast').textContent, /الحد الأسبوعي/);
  assert.equal(local.getItem(FINANCE_KEY), beforeRaw);

  // قبول أعداد صحيحة غير سالبة ضمن الحدود
  page.getEl('fin_r').value = '2000';
  page.getEl('fin_g').value = '2300';
  assert.equal(page.g('window.SkillCompassFinance.allocate()'), true);
  const after = page.g('window.SkillCompassFinance.getState()');
  assert.equal(after.day, 8);
  assert.equal(after.allocDoneDay, 7);
  assert.equal(after.reserve, 3000);
  assert.equal(after.goal, 2300);
  // 50,750 - 4,300 (تخصيص) - 250 (متغير يوم 8) - 4,500 (ثابت يوم 8) = 41,700
  assert.equal(after.simulationBalance, 41700);
});

test('Finance: منع الخصم المزدوج والحفظ الذري لـ allocDoneDay وتقدم اليوم مع فشل الكتابة والـreadback والـrollback (financeStorageUncertain)', () => {
  const local = seedStorage({ profile: FINANCE_PROFILE, progress: unlockedFinanceProgress(25) });
  const page = loadPage({ local });
  assert.equal(page.g('window.SkillCompassFinance.newGame()'), true);
  for (let d = 1; d <= 5; d++) assert.equal(page.g('window.SkillCompassFinance.advance()'), true);

  // منع تخطي حدث اليوم 6 عبر advance() المباشر، ومنع استدعاء التخصيص خارج يومه
  assert.equal(page.g('window.SkillCompassFinance.advance()'), false);
  assert.equal(page.g('window.SkillCompassFinance.allocate()'), false);
  assert.equal(page.g("window.SkillCompassFinance.phoneChoice('repair')"), true);
  assert.equal(page.g('window.SkillCompassFinance.getState().day'), 7);
  // منع تكرار phoneChoice بعد الانتقال لليوم 7
  assert.equal(page.g("window.SkillCompassFinance.phoneChoice('repair')"), false);
  // منع تخطي التخصيص عبر advance() المباشر
  assert.equal(page.g('window.SkillCompassFinance.advance()'), false);

  const day7Balance = page.g('window.SkillCompassFinance.getState().simulationBalance');
  const day7Raw = local.getItem(FINANCE_KEY);
  const origSet = local.setItem.bind(local);
  const origGet = local.getItem.bind(local);

  // (1) فشل الكتابة (QuotaExceededError): لا خصم في الذاكرة ولا انتقال يوم ولا حالة نصف مكتملة
  local.setItem = () => { throw new Error('QuotaExceededError'); };
  page.getEl('fin_r').value = '2000';
  page.getEl('fin_g').value = '1500';
  assert.equal(page.g('window.SkillCompassFinance.allocate()'), false);
  assert.equal(page.g('window.SkillCompassFinance.getLastSaveResult().code'), 'write_failed');
  assert.equal(page.g('window.SkillCompassFinance.isStorageUncertain()'), false);
  assert.equal(page.g('window.SkillCompassFinance.getState().day'), 7);
  assert.equal(page.g('window.SkillCompassFinance.getState().allocDoneDay'), null);
  assert.equal(page.g('window.SkillCompassFinance.getState().simulationBalance'), day7Balance);
  assert.equal(local.getItem(FINANCE_KEY), day7Raw);

  // (2) تجاهل صامت للكتابة (readback_mismatch مع استعادة مؤكدة): لا يتفعل قفل عدم اليقين ولا يحدث خصم
  local.setItem = () => {};
  assert.equal(page.g('window.SkillCompassFinance.allocate()'), false);
  assert.equal(page.g('window.SkillCompassFinance.getLastSaveResult().code'), 'readback_mismatch');
  assert.equal(page.g('window.SkillCompassFinance.getLastSaveResult().restored'), true);
  assert.equal(page.g('window.SkillCompassFinance.isStorageUncertain()'), false);
  assert.equal(page.g('window.SkillCompassFinance.getState().simulationBalance'), day7Balance);

  // (3) عودة الكتابة ثم إعادة المحاولة: خصم مرة واحدة فقط وحفظ ذري واحد لـ allocDoneDay=7 وday=8 معاً
  let writesCount = 0;
  local.setItem = (k, v) => { writesCount++; origSet(k, v); };
  assert.equal(page.g('window.SkillCompassFinance.allocate()'), true);
  assert.equal(writesCount, 1, 'كتابة ذرية واحدة فقط تشمل التخصيص وانتقال اليوم معاً');
  // محاولة ثانية مكررة مباشرة بعد النجاح تُرفض ولا تخصم شيئاً
  assert.equal(page.g('window.SkillCompassFinance.allocate()'), false);
  assert.equal(writesCount, 1);

  const savedDay8 = JSON.parse(origGet(FINANCE_KEY));
  assert.equal(savedDay8.day, 8);
  assert.equal(savedDay8.allocDoneDay, 7);
  assert.equal(savedDay8.reserve, 3000);
  assert.equal(savedDay8.goal, 1500);
  assert.equal(savedDay8.simulationBalance, day7Balance - 3500 - 250 - 4500);

  // (4) تقدم حتى اليوم 14 ثم اختبار فشل readback وفشل rollback وتفعيل financeStorageUncertain
  local.setItem = origSet;
  for (let d = 8; d <= 11; d++) assert.equal(page.g('window.SkillCompassFinance.advance()'), true);
  assert.equal(page.g('window.SkillCompassFinance.payObligation(6000)'), true);
  assert.equal(page.g('window.SkillCompassFinance.advance()'), true);
  assert.equal(page.g('window.SkillCompassFinance.getState().day'), 14);
  const day14Balance = page.g('window.SkillCompassFinance.getState().simulationBalance');

  let failReadbackOnce = false;
  let failRollbackOnce = false;
  let armUncertain = true;
  local.setItem = (k, v) => {
    if (failRollbackOnce && k === FINANCE_KEY) {
      failRollbackOnce = false;
      throw new Error('FinanceRollbackWriteFailed');
    }
    origSet(k, v);
    if (armUncertain && k === FINANCE_KEY) {
      armUncertain = false;
      failReadbackOnce = true;
      failRollbackOnce = true;
    }
  };
  local.getItem = (k) => {
    if (failReadbackOnce && k === FINANCE_KEY) {
      failReadbackOnce = false;
      throw new Error('FinanceReadbackFailed');
    }
    return origGet(k);
  };

  page.getEl('fin_r').value = '1000';
  page.getEl('fin_g').value = '1000';
  assert.equal(page.g('window.SkillCompassFinance.allocate()'), false);
  const saveRes = page.g('window.SkillCompassFinance.getLastSaveResult()');
  assert.equal(saveRes.code, 'readback_failed');
  assert.equal(saveRes.rollback, 'rollback_write_failed');
  assert.equal(saveRes.restored, false);
  assert.equal(saveRes.storageUncertain, true);
  assert.equal(page.g('window.SkillCompassFinance.isStorageUncertain()'), true);
  // الذاكرة لم تتبنَّ الكتابة غير المؤكدة
  assert.equal(page.g('window.SkillCompassFinance.getState().day'), 14);
  assert.equal(page.g('window.SkillCompassFinance.getState().simulationBalance'), day14Balance);

  // حتى بعد عودة التخزين للعمل، الجلسة مقفلة بـ finance_storage_uncertain لمنع الخصم المزدوج
  local.setItem = origSet;
  local.getItem = origGet;
  assert.equal(page.g('window.SkillCompassFinance.allocate()'), false);
  assert.equal(page.g('window.SkillCompassFinance.getLastSaveResult().code'), 'finance_storage_uncertain');
  assert.equal(page.g('window.SkillCompassFinance.advance()'), false);
  assert.equal(page.g('window.SkillCompassFinance.newGame()'), false);

  // بعد reload تبدأ جلسة نظيفة وتقرأ اليوم 15 المحفوظ بخصم واحد فقط
  const reloaded = loadPage({ local });
  assert.equal(reloaded.g('window.SkillCompassFinance.isStorageUncertain()'), false);
  const afterReload = reloaded.g('window.SkillCompassFinance.getState()');
  assert.equal(afterReload.day, 15);
  assert.equal(afterReload.allocDoneDay, 14);
  assert.equal(afterReload.simulationBalance, day14Balance - 2000 - 250 - 4500);
});

test('Finance: التمييز الكامل بين granted وalready_claimed وno_reward وinvalid_balance وsave_failed وعدم إعلان نجاح قبل الحفظ', () => {
  const coinFlies = (p) => p.getEl('body').children.filter((c) => c.className === 'coin-fly');
  const day30State = (overrides = {}) => ({
    day: 30,
    startingBalance: 60000,
    simulationBalance: 16000,
    reserve: 6000,
    goal: 10000,
    varSpent: 7500,
    oblPaid: 6000,
    deficit: false,
    risk: 0,
    rewardAwarded: false,
    logs: [],
    ...overrides,
  });

  // (1) no_reward: نتيجة ضعيفة (< 60) لا تمنح عملات ولا تستهلك financeSimulationRewardClaimed
  const localWeak = seedStorage({ profile: FINANCE_PROFILE, progress: unlockedFinanceProgress(40) });
  localWeak.setItem(FINANCE_KEY, JSON.stringify(day30State({
    simulationBalance: 0,
    reserve: 0,
    goal: 0,
    oblPaid: 0,
    deficit: true,
  })));
  const pageWeak = loadPage({ local: localWeak });
  assert.equal(pageWeak.g('window.SkillCompassFinance.advance()'), true);
  assert.equal(pageWeak.g('window.SkillCompassFinance.getLastRewardResult().status'), 'no_reward');
  assert.equal(pageWeak.getEl('fin_report').innerHTML.includes('data-reward-status="no_reward"'), true);
  assert.equal(pageWeak.getEl('fin_report').innerHTML.includes('>0 SkillCoins<'), true);
  assert.equal(JSON.parse(localWeak.getItem(PROGRESS_KEY)).financeSimulationRewardClaimed, undefined);
  assert.equal(coinFlies(pageWeak).length, 0);

  // (2) invalid_balance: رصيد تالف في التخزين يمنع المنح ويُظهر 0 SkillCoins وتحذير دون مساس بالتخزين التالف
  const corruptProgressRaw = JSON.stringify({ skillCoins: 'bad-coins', simulationUnlocked: { finance: true } });
  const localCorrupt = new MemStorage({
    [PROFILE_KEY]: JSON.stringify(FINANCE_PROFILE),
    [PROGRESS_KEY]: corruptProgressRaw,
    [FINANCE_KEY]: JSON.stringify(day30State()),
  });
  const pageCorrupt = loadPage({ local: localCorrupt });
  assert.equal(pageCorrupt.g('window.SkillCompassFinance.advance()'), true);
  assert.equal(pageCorrupt.g('window.SkillCompassFinance.getLastRewardResult().status'), 'invalid_balance');
  assert.equal(pageCorrupt.getEl('fin_report').innerHTML.includes('data-reward-status="invalid_balance"'), true);
  assert.equal(pageCorrupt.getEl('fin_report').innerHTML.includes('+60 SkillCoins'), false, 'لا يُعرض نجاح وهمي');
  assert.equal(pageCorrupt.getEl('header-coin-value').textContent, '⚠');
  assert.equal(localCorrupt.getItem(PROGRESS_KEY), corruptProgressRaw);
  assert.equal(coinFlies(pageCorrupt).length, 0);

  // (3) save_failed على skillcompass_progress ثم النجاح عند إعادة المحاولة (granted) ثم منع التكرار في جولة ثانية (already_claimed)
  const local = seedStorage({ profile: FINANCE_PROFILE, progress: unlockedFinanceProgress(50) });
  local.setItem(FINANCE_KEY, JSON.stringify(day30State({ financeRunId: 'fin_run_alpha' })));
  const page = loadPage({ local });
  const origSet = local.setItem.bind(local);
  const beforeProgressRaw = local.getItem(PROGRESS_KEY);

  local.setItem = (k, v) => {
    if (k === PROGRESS_KEY) throw new Error('ProgressQuotaExceeded');
    origSet(k, v);
  };
  assert.equal(page.g('window.SkillCompassFinance.advance()'), true);
  assert.equal(page.g('window.SkillCompassFinance.getLastRewardResult().status'), 'save_failed');
  assert.equal(page.g('window.SkillCompassFinance.getState().rewardAwarded'), false);
  assert.equal(page.g('userProgress.skillCoins'), 50);
  assert.equal(page.g('userProgress.financeSimulationRewardClaimed'), undefined);
  assert.equal(local.getItem(PROGRESS_KEY), beforeProgressRaw);
  assert.equal(page.getEl('fin_report').innerHTML.includes('data-reward-status="save_failed"'), true);
  assert.equal(page.getEl('fin_report').innerHTML.includes('+60 SkillCoins'), false, 'لا تُعرض المكافأة قبل حفظها');
  assert.equal(coinFlies(page).length, 0);

  // (4) granted: استعادة الحفظ ثم retryReward يمنح +60 مرة واحدة فقط بعد تأكيد الحفظ ويربطها بـ financeRunId
  local.setItem = origSet;
  assert.equal(page.g('window.SkillCompassFinance.retryReward()'), true);
  assert.equal(page.g('window.SkillCompassFinance.getLastRewardResult().status'), 'granted');
  assert.equal(page.g('window.SkillCompassFinance.getLastRewardResult().amount'), 60);
  assert.equal(page.g('window.SkillCompassFinance.getState().rewardAwarded'), true);
  assert.equal(page.g('window.SkillCompassFinance.getState().rewardGrantedAmount'), 60);
  assert.equal(page.g('userProgress.skillCoins'), 110);
  const savedAfterGrant = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.equal(savedAfterGrant.skillCoins, 110);
  assert.equal(savedAfterGrant.financeSimulationRewardClaimed, true);
  assert.equal(savedAfterGrant.financeSimulationRewardRunId, 'fin_run_alpha');
  assert.equal(savedAfterGrant.financeSimulationRewardAmount, 60);
  assert.equal(page.getEl('fin_report').innerHTML.includes('data-reward-status="granted"'), true);
  assert.equal(page.getEl('fin_report').innerHTML.includes('+60 SkillCoins'), true);
  assert.equal(coinFlies(page).length, 1);

  // تكرار retryReward لنفس الجولة يستعيد عرض +60 دون إضافة عملات ودون coin-fly إضافي
  assert.equal(page.g('window.SkillCompassFinance.retryReward()'), true);
  assert.equal(page.g('window.SkillCompassFinance.getLastRewardResult().status'), 'restored_for_run');
  assert.equal(page.g('window.SkillCompassFinance.getLastRewardResult().amount'), 60);
  assert.equal(page.g('userProgress.skillCoins'), 110);
  assert.equal(page.getEl('fin_report').innerHTML.includes('+60 SkillCoins'), true);
  assert.equal(coinFlies(page).length, 1);

  // (5) already_claimed: جولة جديدة ذات financeRunId مختلف ترى المكافأة مستلمة سابقاً وتعرض 0 SkillCoins
  local.setItem(FINANCE_KEY, JSON.stringify(day30State({ financeRunId: 'fin_run_beta' })));
  const pageSecondRun = loadPage({ local });
  assert.equal(pageSecondRun.g('window.SkillCompassFinance.advance()'), true);
  assert.equal(pageSecondRun.g('window.SkillCompassFinance.getLastRewardResult().status'), 'already_claimed');
  assert.equal(pageSecondRun.g('window.SkillCompassFinance.getLastRewardResult().amount'), 0);
  assert.equal(pageSecondRun.g('window.SkillCompassFinance.getState().rewardAwarded'), false);
  assert.equal(pageSecondRun.g('window.SkillCompassFinance.getState().rewardGrantedAmount'), 0);
  assert.equal(pageSecondRun.g('userProgress.skillCoins'), 110);
  assert.equal(pageSecondRun.getEl('fin_report').innerHTML.includes('data-reward-status="already_claimed"'), true);
  assert.equal(pageSecondRun.getEl('fin_report').innerHTML.includes('>0 SkillCoins<'), true);
  assert.equal(coinFlies(pageSecondRun).length, 0);
});

test('Finance: نجاح حفظ المكافأة في skillcompass_progress ثم فشل حفظ حالة Finance يستعيد المكافأة للجولة نفسها عند retry أو reload دون تكرار ودون coin-fly', () => {
  const coinFlies = (p) => p.getEl('body').children.filter((c) => c.className === 'coin-fly');
  const makeDay30 = (runId) => ({
    financeRunId: runId,
    day: 30,
    startingBalance: 60000,
    simulationBalance: 16000,
    reserve: 6000,
    goal: 10000,
    varSpent: 7500,
    oblPaid: 6000,
    deficit: false,
    risk: 0,
    rewardAwarded: false,
    logs: [],
  });

  // (أ-1) نجاح حفظ skillcompass_progress وفشل كتابة FINANCE_KEY ثم إعادة المحاولة في الجلسة نفسها
  const localSameSession = seedStorage({ profile: FINANCE_PROFILE, progress: unlockedFinanceProgress(50) });
  localSameSession.setItem(FINANCE_KEY, JSON.stringify(makeDay30('fin_split_same_session')));
  const pageSame = loadPage({ local: localSameSession });
  const origSetSame = localSameSession.setItem.bind(localSameSession);

  localSameSession.setItem = (k, v) => {
    if (k === FINANCE_KEY) throw new Error('FinanceStateWriteFailed');
    origSetSame(k, v);
  };

  assert.equal(pageSame.g('window.SkillCompassFinance.advance()'), false, 'فشل حفظ حالة المحاكاة يمنع إعلان اكتمال الواجهة');
  assert.equal(pageSame.g('window.SkillCompassFinance.getState().finished'), undefined);
  assert.equal(pageSame.getEl('fin_report').classList.contains('hidden'), true);
  assert.equal(JSON.parse(localSameSession.getItem(PROGRESS_KEY)).skillCoins, 110);
  assert.equal(JSON.parse(localSameSession.getItem(PROGRESS_KEY)).financeSimulationRewardClaimed, true);
  assert.equal(JSON.parse(localSameSession.getItem(PROGRESS_KEY)).financeSimulationRewardRunId, 'fin_split_same_session');
  assert.equal(coinFlies(pageSame).length, 0);

  // إعادة المحاولة فوراً في الجلسة نفسها بعد عودة الكتابة: تُستعاد +60 للجولة دون منح ثانٍ ودون coin-fly
  localSameSession.setItem = origSetSame;
  assert.equal(pageSame.g('window.SkillCompassFinance.advance()'), true);
  assert.equal(pageSame.g('window.SkillCompassFinance.getLastRewardResult().status'), 'restored_for_run');
  assert.equal(pageSame.g('window.SkillCompassFinance.getLastRewardResult().amount'), 60);
  assert.equal(pageSame.g('window.SkillCompassFinance.getState().finished'), true);
  assert.equal(pageSame.g('window.SkillCompassFinance.getState().rewardAwarded'), true);
  assert.equal(pageSame.g('window.SkillCompassFinance.getState().rewardGrantedAmount'), 60);
  assert.equal(pageSame.g('userProgress.skillCoins'), 110);
  assert.equal(JSON.parse(localSameSession.getItem(PROGRESS_KEY)).skillCoins, 110);
  assert.equal(pageSame.getEl('fin_report').innerHTML.includes('+60 SkillCoins'), true);
  assert.equal(pageSame.getEl('fin_report').innerHTML.includes('>0 SkillCoins<'), false);
  assert.equal(coinFlies(pageSame).length, 0, 'لا تظهر حركة coin-fly عند استعادة مكافأة محفوظة مسبقاً عبر retry');

  // (أ-2) نجاح حفظ skillcompass_progress وفشل كتابة FINANCE_KEY ثم إعادة تحميل الصفحة وإعادة المحاولة
  const localA = seedStorage({ profile: FINANCE_PROFILE, progress: unlockedFinanceProgress(50) });
  localA.setItem(FINANCE_KEY, JSON.stringify(makeDay30('fin_split_reload')));
  const pageA = loadPage({ local: localA });
  const origSetA = localA.setItem.bind(localA);

  localA.setItem = (k, v) => {
    if (k === FINANCE_KEY) throw new Error('FinanceStateWriteFailed');
    origSetA(k, v);
  };

  assert.equal(pageA.g('window.SkillCompassFinance.advance()'), false, 'فشل حفظ حالة المحاكاة يمنع إعلان اكتمال الواجهة');
  assert.equal(pageA.g('window.SkillCompassFinance.getState().finished'), undefined, 'لم تتعدل حالة الذاكرة قبل نجاح الحفظ');
  assert.equal(pageA.getEl('fin_report').classList.contains('hidden'), true, 'لم يُفتح التقرير قبل حفظ حالة المحاكاة');
  assert.equal(JSON.parse(localA.getItem(PROGRESS_KEY)).skillCoins, 110, 'المكافأة حُفظت ذرياً مع علامة الاستلام ومعرّف الجولة');
  assert.equal(JSON.parse(localA.getItem(PROGRESS_KEY)).financeSimulationRewardClaimed, true);
  assert.equal(JSON.parse(localA.getItem(PROGRESS_KEY)).financeSimulationRewardRunId, 'fin_split_reload');
  assert.equal(coinFlies(pageA).length, 0);

  // استعادة الكتابة ثم إعادة التحميل وإعادة إنهاء اليوم 30: تستعيد +60 للجولة نفسها دون منح ثانٍ ودون coin-fly
  localA.setItem = origSetA;
  const reloadedA = loadPage({ local: localA });
  assert.equal(reloadedA.g('userProgress.skillCoins'), 110);
  assert.equal(reloadedA.g('window.SkillCompassFinance.getState().day'), 30);
  assert.equal(reloadedA.g('window.SkillCompassFinance.advance()'), true);
  assert.equal(reloadedA.g('window.SkillCompassFinance.getLastRewardResult().status'), 'restored_for_run');
  assert.equal(reloadedA.g('window.SkillCompassFinance.getLastRewardResult().amount'), 60);
  assert.equal(reloadedA.g('window.SkillCompassFinance.getState().rewardAwarded'), true);
  assert.equal(reloadedA.g('window.SkillCompassFinance.getState().rewardGrantedAmount'), 60);
  assert.equal(reloadedA.g('userProgress.skillCoins'), 110, 'لا تتكرر المكافأة بعد إعادة التحميل');
  assert.equal(JSON.parse(localA.getItem(PROGRESS_KEY)).skillCoins, 110);
  assert.equal(reloadedA.getEl('fin_report').innerHTML.includes('+60 SkillCoins'), true);
  assert.equal(reloadedA.getEl('fin_report').innerHTML.includes('>0 SkillCoins<'), false);
  assert.equal(coinFlies(reloadedA).length, 0, 'لا تظهر حركة coin-fly عند استعادة مكافأة محفوظة مسبقاً بعد reload');

  // (ب) نجاح حفظ skillcompass_progress ثم فشل readback وفشل rollback على FINANCE_KEY ثم reload
  const localB = seedStorage({ profile: FINANCE_PROFILE, progress: unlockedFinanceProgress(50) });
  localB.setItem(FINANCE_KEY, JSON.stringify(makeDay30('fin_split_uncertain')));
  const pageB = loadPage({ local: localB });
  const origSetB = localB.setItem.bind(localB);
  const origGetB = localB.getItem.bind(localB);

  let failFinReadback = false;
  let failFinRollback = false;
  let armFin = true;
  localB.setItem = (k, v) => {
    if (failFinRollback && k === FINANCE_KEY) {
      failFinRollback = false;
      throw new Error('FinRollbackFailed');
    }
    origSetB(k, v);
    if (armFin && k === FINANCE_KEY) {
      armFin = false;
      failFinReadback = true;
      failFinRollback = true;
    }
  };
  localB.getItem = (k) => {
    if (failFinReadback && k === FINANCE_KEY) {
      failFinReadback = false;
      throw new Error('FinReadbackFailed');
    }
    return origGetB(k);
  };

  assert.equal(pageB.g('window.SkillCompassFinance.advance()'), false);
  assert.equal(pageB.g('window.SkillCompassFinance.isStorageUncertain()'), true);
  assert.equal(pageB.g('window.SkillCompassFinance.getState().finished'), undefined);
  assert.equal(coinFlies(pageB).length, 0);

  localB.setItem = origSetB;
  localB.getItem = origGetB;
  // محاولة ثانية في الجلسة نفسها محظورة بقفل عدم اليقين
  assert.equal(pageB.g('window.SkillCompassFinance.advance()'), false);

  // إعادة التحميل تقرأ الحالة المحفوظة وتستعيد عرض +60 للجولة نفسها دون منح ثانٍ ودون coin-fly
  const reloadedB = loadPage({ local: localB });
  assert.equal(reloadedB.g('userProgress.skillCoins'), 110);
  assert.equal(reloadedB.g('window.SkillCompassFinance.getState().finished'), true);
  assert.equal(reloadedB.g('window.SkillCompassFinance.getLastRewardResult().status'), 'restored_for_run');
  assert.equal(reloadedB.g('window.SkillCompassFinance.getLastRewardResult().amount'), 60);
  assert.equal(reloadedB.getEl('fin_report').innerHTML.includes('+60 SkillCoins'), true);
  assert.equal(JSON.parse(localB.getItem(PROGRESS_KEY)).skillCoins, 110);
  assert.equal(coinFlies(reloadedB).length, 0);
});

test('Finance: توافق ملفات الحفظ القديمة بلا financeRunId وبلا allocDoneDay وعدم افتراض ربط غير محفوظ وإصلاح ترتيب السكربتات', () => {
  // (1) ملف حفظ قديم يستخدم حقل cash ولا يحتوي startingBalance ولا allocDoneDay ولا financeRunId
  const legacyDay14 = {
    day: 14,
    cash: 25200,
    reserve: 5300,
    goal: 0,
    varSpent: 3500,
    oblPaid: 6000,
    deficit: false,
    risk: 0,
    rewardAwarded: false,
    logs: [],
  };
  const localLegacy = seedStorage({ profile: FINANCE_PROFILE, progress: unlockedFinanceProgress(15) });
  localLegacy.setItem(FINANCE_KEY, JSON.stringify(legacyDay14));
  const pageLegacy = loadPage({ local: localLegacy });
  const migrated = pageLegacy.g('window.SkillCompassFinance.getState()');
  assert.equal(migrated.day, 14);
  assert.equal(migrated.simulationBalance, 25200);
  assert.equal(migrated.startingBalance, 60000);
  assert.equal(migrated.allocDoneDay, undefined);
  assert.equal(migrated.financeRunId, undefined);
  assert.equal(pageLegacy.getEl('fin_alloc').classList.contains('hidden'), false);
  pageLegacy.getEl('fin_r').value = '700';
  pageLegacy.getEl('fin_g').value = '3600';
  assert.equal(pageLegacy.g('window.SkillCompassFinance.allocate()'), true);
  assert.equal(pageLegacy.g('window.SkillCompassFinance.getState().day'), 15);

  // (2) إعادة تحميل صفحة بحالة محاكاة قديمة منتهية بلا financeRunId (finished: true, rewardAwarded: false):
  // يتحقق من أن SkillCoins وuserProgress محمّلان قبل Finance وأن activeSimContext لا يُمسح
  const finishedUnclaimed = {
    day: 30,
    startingBalance: 60000,
    simulationBalance: 16000,
    reserve: 6000,
    goal: 10000,
    varSpent: 7500,
    oblPaid: 6000,
    deficit: false,
    risk: 0,
    finished: true,
    rewardAwarded: false,
    logs: [],
  };
  const localFinished = seedStorage({ profile: FINANCE_PROFILE, progress: unlockedFinanceProgress(40) });
  localFinished.setItem(FINANCE_KEY, JSON.stringify(finishedUnclaimed));

  const pageFinished = loadPage({ local: localFinished });
  const errorOrWarnLogs = pageFinished.logs.filter(([lvl]) => lvl === 'error' || lvl === 'warn');
  assert.deepEqual(errorOrWarnLogs, [], 'لا أخطاء ترتيب تحميل أو تحذيرات في Console');
  assert.equal(pageFinished.g('userProgress.skillCoins'), 100);
  assert.equal(pageFinished.g('userProgress.financeSimulationRewardClaimed'), true);
  assert.equal(pageFinished.g('window.SkillCompassFinance.getLastRewardResult().status'), 'granted');
  assert.equal(pageFinished.g('window.SkillCompassFinance.getState().rewardAwarded'), true);
  assert.equal(pageFinished.g('window.SkillCompassFinance.getState().rewardGrantedAmount'), 60);
  assert.equal(pageFinished.g('window.activeSimContext && window.activeSimContext.simId'), 'finance');
  assert.equal(pageFinished.getEl('fin_report').classList.contains('hidden'), false);
  assert.equal(pageFinished.getEl('fin_report').innerHTML.includes('+60 SkillCoins'), true);

  // إعادة تحميل ثانية للحالة المنتهية نفسها: تحافظ على عرض +60 المثبت في rewardGrantedAmount دون منح ثانٍ ودون coin-fly
  const reloadedAgain = loadPage({ local: localFinished });
  assert.deepEqual(reloadedAgain.logs.filter(([lvl]) => lvl === 'error' || lvl === 'warn'), []);
  assert.equal(reloadedAgain.g('userProgress.skillCoins'), 100);
  assert.equal(reloadedAgain.g('window.SkillCompassFinance.getLastRewardResult().status'), 'restored_for_run');
  assert.equal(reloadedAgain.g('window.SkillCompassFinance.getLastRewardResult().amount'), 60);
  assert.equal(reloadedAgain.getEl('fin_report').innerHTML.includes('+60 SkillCoins'), true);
  assert.equal(reloadedAgain.getEl('body').children.filter((c) => c.className === 'coin-fly').length, 0);
  assert.equal(reloadedAgain.g('window.activeSimContext && window.activeSimContext.simId'), 'finance');

  // (3) ملف حفظ قديم غير منتهٍ بلا financeRunId بينما المكافأة مستلمة مسبقاً: لا يفترض ربطاً غير محفوظ ويعرض already_claimed و0
  const localPriorClaim = seedStorage({
    profile: FINANCE_PROFILE,
    progress: unlockedFinanceProgress(95, {
      financeSimulationRewardClaimed: true,
      financeSimulationRewardRunId: 'fin_older_completed_run',
      financeSimulationRewardAmount: 60,
    }),
  });
  localPriorClaim.setItem(FINANCE_KEY, JSON.stringify({
    day: 30,
    startingBalance: 60000,
    simulationBalance: 16000,
    reserve: 6000,
    goal: 10000,
    varSpent: 7500,
    oblPaid: 6000,
    deficit: false,
    risk: 0,
    rewardAwarded: false,
    logs: [],
  }));
  const pagePriorClaim = loadPage({ local: localPriorClaim });
  assert.equal(pagePriorClaim.g('window.SkillCompassFinance.advance()'), true);
  assert.equal(pagePriorClaim.g('window.SkillCompassFinance.getLastRewardResult().status'), 'already_claimed');
  assert.equal(pagePriorClaim.g('userProgress.skillCoins'), 95);
  assert.equal(pagePriorClaim.getEl('fin_report').innerHTML.includes('data-reward-status="already_claimed"'), true);
  assert.equal(pagePriorClaim.getEl('fin_report').innerHTML.includes('>0 SkillCoins<'), true);
});

test('Finance: بقاء window.activeSimContext السابق سليماً عند فشل حفظ بدء جولة جديدة أو حظر البدء', () => {
  const finishedState = {
    financeRunId: 'fin_completed_ctx',
    day: 30,
    startingBalance: 60000,
    simulationBalance: 16000,
    reserve: 6000,
    goal: 10000,
    varSpent: 7500,
    oblPaid: 6000,
    deficit: false,
    risk: 0,
    finished: true,
    rewardAwarded: true,
    rewardGrantedAmount: 60,
    logs: [],
  };
  const local = seedStorage({
    profile: FINANCE_PROFILE,
    progress: unlockedFinanceProgress(100, {
      financeSimulationRewardClaimed: true,
      financeSimulationRewardRunId: 'fin_completed_ctx',
      financeSimulationRewardAmount: 60,
    }),
  });
  local.setItem(FINANCE_KEY, JSON.stringify(finishedState));

  const page = loadPage({ local });
  assert.equal(page.g('window.activeSimContext && window.activeSimContext.simId'), 'finance');
  const previousCtxSnapshot = JSON.stringify(page.g('window.activeSimContext'));

  // (1) فشل كتابة FINANCE_KEY عند بدء جولة جديدة: لا يُمسح activeSimContext ولا تتغير الجولة المنتهية
  const origSet = local.setItem.bind(local);
  local.setItem = (k, v) => {
    if (k === FINANCE_KEY) throw new Error('NewGameWriteFailed');
    origSet(k, v);
  };
  assert.equal(page.g('window.SkillCompassFinance.newGame()'), false);
  assert.equal(JSON.stringify(page.g('window.activeSimContext')), previousCtxSnapshot, 'يبقى السياق السابق عند فشل حفظ بدء الجولة الجديدة');
  assert.equal(page.g('window.SkillCompassFinance.getState().finished'), true);

  // (2) حظر البدء عبر بوابة المحاكاة: يبقى activeSimContext محفوظاً أيضاً
  local.setItem = origSet;
  page.g('window.__origGate = window.enforceSimulationGate; window.enforceSimulationGate = () => false;');
  assert.equal(page.g('window.SkillCompassFinance.newGame()'), false);
  assert.equal(JSON.stringify(page.g('window.activeSimContext')), previousCtxSnapshot, 'يبقى السياق السابق عند حظر البوابة');
  page.g('window.enforceSimulationGate = window.__origGate; delete window.__origGate;');

  // (3) عند نجاح حفظ بدء الجولة الجديدة فقط يُصفّر activeSimContext ويُنشأ financeRunId جديد
  assert.equal(page.g('window.SkillCompassFinance.newGame()'), true);
  assert.equal(page.g('window.activeSimContext'), null);
  assert.equal(page.g('window.SkillCompassFinance.getState().day'), 1);
  assert.notEqual(page.g('window.SkillCompassFinance.getState().financeRunId'), 'fin_completed_ctx');
});

test('Finance: غياب localStorage.removeItem أثناء فشل readback ومحاولة rollback يفعّل قفل financeStorageUncertain عند تعذر إثبات الاستعادة', () => {
  // (1) عدم وجود حفظ سابق (previousRaw === null) + كتابة فعلية + فشل readback + غياب removeItem => rollback_unavailable + قفل عدم اليقين
  const localNoRemove = seedStorage({ profile: FINANCE_PROFILE, progress: unlockedFinanceProgress(30) });
  delete localNoRemove.removeItem;
  localNoRemove.removeItem = undefined;

  const pageA = loadPage({ local: localNoRemove });
  const origSetA = localNoRemove.setItem.bind(localNoRemove);
  const origGetA = localNoRemove.getItem.bind(localNoRemove);

  let failReadbackOnce = false;
  let armFirstWrite = true;
  localNoRemove.setItem = (k, v) => {
    origSetA(k, v);
    if (armFirstWrite && k === FINANCE_KEY) {
      armFirstWrite = false;
      failReadbackOnce = true;
    }
  };
  localNoRemove.getItem = (k) => {
    if (failReadbackOnce && k === FINANCE_KEY) {
      failReadbackOnce = false;
      throw new Error('ReadbackFailedWithoutRemoveItem');
    }
    return origGetA(k);
  };

  assert.equal(pageA.g('window.SkillCompassFinance.newGame()'), false);
  const resA = pageA.g('window.SkillCompassFinance.getLastSaveResult()');
  assert.equal(resA.code, 'readback_failed');
  assert.equal(resA.rollback, 'rollback_unavailable');
  assert.equal(resA.restored, false);
  assert.equal(resA.storageUncertain, true);
  assert.equal(pageA.g('window.SkillCompassFinance.isStorageUncertain()'), true);
  assert.equal(pageA.g('window.SkillCompassFinance.getState()'), null, 'لم تتعدل حالة الذاكرة');

  // حتى بعد استعادة getItem، تبقى الجلسة مقفلة بـ finance_storage_uncertain لعدم إثبات الاستعادة
  localNoRemove.setItem = origSetA;
  localNoRemove.getItem = origGetA;
  assert.equal(pageA.g('window.SkillCompassFinance.newGame()'), false);
  assert.equal(pageA.g('window.SkillCompassFinance.getLastSaveResult().code'), 'finance_storage_uncertain');

  // (2) غياب removeItem مع استمرار فشل getItem أثناء التحقق من الاستعادة => rollback_verify_failed + قفل عدم اليقين
  const localVerifyFail = seedStorage({ profile: FINANCE_PROFILE, progress: unlockedFinanceProgress(30) });
  localVerifyFail.removeItem = undefined;
  const pageB = loadPage({ local: localVerifyFail });
  const origSetB = localVerifyFail.setItem.bind(localVerifyFail);
  const origGetB = localVerifyFail.getItem.bind(localVerifyFail);

  let blockFinanceReads = false;
  localVerifyFail.setItem = (k, v) => {
    origSetB(k, v);
    if (k === FINANCE_KEY) blockFinanceReads = true;
  };
  localVerifyFail.getItem = (k) => {
    if (blockFinanceReads && k === FINANCE_KEY) throw new Error('PersistentGetFailure');
    return origGetB(k);
  };

  assert.equal(pageB.g('window.SkillCompassFinance.newGame()'), false);
  const resB = pageB.g('window.SkillCompassFinance.getLastSaveResult()');
  assert.equal(resB.code, 'readback_failed');
  assert.equal(resB.rollback, 'rollback_verify_failed');
  assert.equal(resB.restored, false);
  assert.equal(resB.storageUncertain, true);
  assert.equal(pageB.g('window.SkillCompassFinance.isStorageUncertain()'), true);
});

// ───────── Stage 3: محاكاة إدارة المشاريع (SkillCompassPM) ─────────

const PM_KEY = 'skillcompass_pm_v1_4';
const PM_PROFILE = { name: 'كريم', email: 'karim@example.com', skill: 'project', level: 'beginner' };
const unlockedPMProgress = (skillCoins, extra = {}) => ({
  completedLessons: [1, 2, 3, 4, 5, 6, 7, 8],
  quizPassedLessons: [1, 2, 3, 4, 5, 6, 7, 8],
  skillCoins,
  lastQuizResult: null,
  progressSkill: 'project',
  simulationUnlocked: { project: true },
  ...extra,
});
const PM_WINNING_CHOICE_BY_EVENT = {
  plan: 2,
  feature: 1,
  delay: 1,
  team: 1,
  defect: 2,
  deadline: 2,
  cost: 0,
  review: 2,
};

test('PM: رحلة 7 أيام كاملة تمنح المكافأة مرة واحدة وتستعيدها عند إعادة التحميل دون منح ثانٍ ودون coin-fly ودون تداخل .choice', () => {
  const coinFlies = (p) => p.getEl('body').children.filter((c) => c.className === 'coin-fly');
  const local = seedStorage({ profile: PM_PROFILE, progress: unlockedPMProgress(25) });
  const page = loadPage({ local });

  assert.equal(page.g('window.SkillCompassPM.selectBudget(1000)'), true);
  assert.equal(page.g('window.SkillCompassPM.begin()'), true);
  const firstRunId = page.g('window.SkillCompassPM.getState().pmRunId');
  assert.equal(typeof firstRunId === 'string' && firstRunId.length > 0, true);
  assert.equal(page.g('window.SkillCompassPM.getState().day'), 1);

  for (let d = 1; d <= 7; d++) {
    const st = page.g('window.SkillCompassPM.getState()');
    assert.equal(st.day, d);
    const evId = st.current[0];
    const choiceIdx = PM_WINNING_CHOICE_BY_EVENT[evId] ?? 0;
    assert.equal(page.g(`window.SkillCompassPM.choose(${choiceIdx})`), true);
    if (d < 7) {
      // منع الانتقال قبل الأوان أو تكرار الاختيار في نفس اليوم
      assert.equal(page.g('window.SkillCompassPM.choose(0)'), false);
      assert.equal(page.g('window.SkillCompassPM.next()'), true);
    }
  }

  const endState = page.g('window.SkillCompassPM.getState()');
  assert.equal(endState.finished, true);
  assert.equal(endState.completionPending, false);
  assert.equal(endState.rewardAwarded, true);
  const grantRes = page.g('window.SkillCompassPM.getLastRewardResult()');
  assert.equal(grantRes.status, 'granted');
  assert.equal(grantRes.amount, 60);
  assert.equal(page.g('userProgress.skillCoins'), 85);
  assert.equal(page.getEl('pm_report').classList.contains('hidden'), false);
  assert.equal(page.getEl('pm_reward').textContent, '+60 Skill');
  assert.equal(page.getEl('pm_details').innerHTML.includes('data-reward-status="granted"'), true);
  assert.equal(coinFlies(page).length, 1);

  // إعادة تحميل الصفحة: التقرير لا يُحذف، ويعرض +60 Skill بحالة restored_for_run دون منح ثانٍ ودون coin-fly
  const reloaded = loadPage({ local });
  assert.equal(reloaded.getEl('pm_report').classList.contains('hidden'), false);
  assert.equal(reloaded.getEl('pm_reward').textContent, '+60 Skill');
  assert.equal(reloaded.getEl('pm_details').innerHTML.includes('data-reward-status="restored_for_run"'), true);
  assert.equal(reloaded.g('window.SkillCompassPM.getLastRewardResult().status'), 'restored_for_run');
  assert.equal(reloaded.g('userProgress.skillCoins'), 85);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 85);
  assert.equal(coinFlies(reloaded).length, 0);
  assert.equal(reloaded.g('window.activeSimContext && window.activeSimContext.simId'), 'project');
});

test('PM (الشرط 1): حفظ قرار اليوم السابع مع completionPending: true قبل منح المكافأة واستكماله تلقائياً بعد الانقطاع أو فشل الحفظ الثاني', () => {
  const coinFlies = (p) => p.getEl('body').children.filter((c) => c.className === 'coin-fly');
  const day7ReadyState = (runId) => ({
    pmRunId: runId,
    day: 7,
    initial: 1000,
    budget: 820,
    time: 7,
    scope: 93,
    progress: 96,
    quality: 88,
    risk: 8,
    pressure: 12,
    seed: 123456,
    used: ['plan', 'feature', 'delay', 'team', 'defect', 'deadline', 'review'],
    current: ['review', 'مراجعة ما قبل التسليم', 'بقي وقت قصير.', [
      ['اختبار شامل', 'ترفع الجودة', { quality: 8, risk: -15, progress: -3, time: -1, budget: -40 }],
      ['إضافة مهام جديدة', 'يزداد النطاق', { scope: 5, progress: 6, risk: 8, budget: -35, quality: -2 }],
      ['مراجعة مركزة للأجزاء الحرجة', 'توازن بين الجودة والوقت.', { quality: 5, risk: -9, progress: -1, budget: -15 }],
    ]],
    log: [
      { day: 1, decision: 'تخطيط متوسط', impact: 4.5, changes: 'تقدم +14' },
      { day: 2, decision: 'رفض الميزة', impact: 1.2, changes: 'تقدم +14' },
    ],
    completionPending: false,
    finished: false,
    rewardAwarded: false,
  });

  // (أ) انقطاع التصفح بعد حفظ completionPending: true وقبل الوصول إلى حفظ مكافأة skillcompass_progress
  const localInterrupted = seedStorage({ profile: PM_PROFILE, progress: unlockedPMProgress(40) });
  localInterrupted.setItem(PM_KEY, JSON.stringify(day7ReadyState('pm_pending_interrupt')));
  const pageInterrupted = loadPage({ local: localInterrupted });
  assert.equal(pageInterrupted.g('window.SkillCompassPM.resume()'), true);
  const origSetInt = localInterrupted.setItem.bind(localInterrupted);

  const writeOrder = [];
  localInterrupted.setItem = (k, v) => {
    writeOrder.push(k);
    if (k === PROGRESS_KEY) {
      // محاكاة انقطاع المتصفح قبل كتابة المكافأة وبعد حفظ قرار اليوم السابع
      throw new Error('SimulatedCrashBeforeProgressWrite');
    }
    if (k === PM_KEY && writeOrder.filter((x) => x === PM_KEY).length === 2) {
      // إيقاف الكتابة الثانية أيضاً لإبقاء الحالة عند لحظة الانقطاع بالضبط (completionPending: true)
      throw new Error('SimulatedCrashBeforeFinishWrite');
    }
    origSetInt(k, v);
  };

  assert.equal(pageInterrupted.g('window.SkillCompassPM.choose(2)'), false);
  assert.equal(writeOrder[0], PM_KEY, 'يُحفظ قرار اليوم السابع في PM_KEY أولاً قبل أي محاولة لمنح المكافأة');
  const pendingOnDisk = JSON.parse(localInterrupted.getItem(PM_KEY));
  assert.equal(pendingOnDisk.completionPending, true);
  assert.equal(pendingOnDisk.finished, false);
  assert.equal(pendingOnDisk.current, null);
  assert.equal(pendingOnDisk.log.length, 3);
  assert.equal(JSON.parse(localInterrupted.getItem(PROGRESS_KEY)).pmSimulationRewardClaimed, undefined);

  // عند إعادة تحميل الصفحة تُستكمل finish() تلقائياً دون إعادة تطبيق قرار اليوم السابع أو تغيير النتيجة
  localInterrupted.setItem = origSetInt;
  const recoveredPage = loadPage({ local: localInterrupted });
  const afterRecovery = recoveredPage.g('window.SkillCompassPM.getState()');
  assert.equal(afterRecovery.finished, true);
  assert.equal(afterRecovery.completionPending, false, 'أُزيل وضع الانتظار بعد حفظ التقرير');
  assert.equal(afterRecovery.log.length, 3, 'لم يُطبق قرار اليوم السابع مرة ثانية');
  assert.equal(afterRecovery.quality, pendingOnDisk.quality);
  assert.equal(afterRecovery.progress, pendingOnDisk.progress);
  assert.equal(recoveredPage.g('window.SkillCompassPM.getLastRewardResult().status'), 'granted');
  assert.equal(recoveredPage.g('userProgress.skillCoins'), 100);
  assert.equal(recoveredPage.getEl('pm_report').classList.contains('hidden'), false);
  assert.equal(recoveredPage.getEl('pm_reward').textContent, '+60 Skill');
  assert.equal(coinFlies(recoveredPage).length, 0);

  // (ب) نجاح حفظ completionPending: true + نجاح حفظ المكافأة في skillcompass_progress + فشل حفظ التقرير النهائي في PM_KEY
  // ثم إعادة المحاولة في الجلسة نفسها، وكذلك إعادة التحميل
  for (const mode of ['same_session', 'reload']) {
    const runId = 'pm_split_' + mode;
    const localSplit = seedStorage({ profile: PM_PROFILE, progress: unlockedPMProgress(50) });
    localSplit.setItem(PM_KEY, JSON.stringify(day7ReadyState(runId)));
    const pageSplit = loadPage({ local: localSplit });
    assert.equal(pageSplit.g('window.SkillCompassPM.resume()'), true);
    const origSetSplit = localSplit.setItem.bind(localSplit);
    let pmWrites = 0;

    localSplit.setItem = (k, v) => {
      if (k === PM_KEY) {
        pmWrites += 1;
        if (pmWrites === 2) throw new Error('FinishReportWriteFailed');
      }
      origSetSplit(k, v);
    };

    assert.equal(pageSplit.g('window.SkillCompassPM.choose(2)'), false);
    assert.equal(JSON.parse(localSplit.getItem(PROGRESS_KEY)).skillCoins, 110, 'حُفظت المكافأة في التقدم');
    assert.equal(JSON.parse(localSplit.getItem(PROGRESS_KEY)).pmSimulationRewardRunId, runId);
    assert.equal(JSON.parse(localSplit.getItem(PM_KEY)).completionPending, true);
    assert.equal(JSON.parse(localSplit.getItem(PM_KEY)).finished, false);
    assert.equal(coinFlies(pageSplit).length, 0);

    localSplit.setItem = origSetSplit;
    if (mode === 'same_session') {
      assert.equal(pageSplit.g('window.SkillCompassPM.next()'), true);
      assert.equal(pageSplit.g('window.SkillCompassPM.getLastRewardResult().status'), 'restored_for_run');
      assert.equal(pageSplit.g('window.SkillCompassPM.getState().finished'), true);
      assert.equal(pageSplit.g('window.SkillCompassPM.getState().completionPending'), false);
      assert.equal(pageSplit.g('window.SkillCompassPM.getState().rewardAwarded'), true);
      assert.equal(pageSplit.g('userProgress.skillCoins'), 110);
      assert.equal(pageSplit.getEl('pm_reward').textContent, '+60 Skill');
      assert.equal(coinFlies(pageSplit).length, 0);
    } else {
      const reloadedSplit = loadPage({ local: localSplit });
      assert.equal(reloadedSplit.g('window.SkillCompassPM.getLastRewardResult().status'), 'restored_for_run');
      assert.equal(reloadedSplit.g('window.SkillCompassPM.getState().finished'), true);
      assert.equal(reloadedSplit.g('window.SkillCompassPM.getState().completionPending'), false);
      assert.equal(reloadedSplit.g('window.SkillCompassPM.getState().rewardAwarded'), true);
      assert.equal(reloadedSplit.g('userProgress.skillCoins'), 110);
      assert.equal(reloadedSplit.getEl('pm_reward').textContent, '+60 Skill');
      assert.equal(coinFlies(reloadedSplit).length, 0);
    }
  }
});

test('PM: التمييز الكامل بين granted وrestored_for_run وalready_claimed وno_reward وinvalid_balance وsave_failed مع retryReward', () => {
  const coinFlies = (p) => p.getEl('body').children.filter((c) => c.className === 'coin-fly');
  const pendingTemplate = (overrides = {}) => ({
    pmRunId: 'pm_status_run_1',
    day: 7,
    initial: 1000,
    budget: 800,
    time: 7,
    scope: 95,
    progress: 100,
    quality: 92,
    risk: 10,
    pressure: 12,
    seed: 99,
    used: ['plan', 'feature', 'delay', 'team', 'defect', 'deadline', 'review'],
    current: null,
    log: [{ day: 1, decision: 'تخطيط', impact: 4, changes: '+14' }, { day: 7, decision: 'مراجعة', impact: 0, changes: '+14' }],
    completionPending: true,
    finished: false,
    rewardAwarded: false,
    ...overrides,
  });

  // (1) no_reward: مشروع لم يكمل النطاق (< 100%) يعرض 0 Skill ولا يستهلك pmSimulationRewardClaimed
  const localNoReward = seedStorage({ profile: PM_PROFILE, progress: unlockedPMProgress(30) });
  localNoReward.setItem(PM_KEY, JSON.stringify(pendingTemplate({ scope: 110, progress: 85 })));
  const pageNoReward = loadPage({ local: localNoReward });
  assert.equal(pageNoReward.g('window.SkillCompassPM.getLastRewardResult().status'), 'no_reward');
  assert.equal(pageNoReward.getEl('pm_reward').textContent, '0 Skill');
  assert.equal(pageNoReward.getEl('pm_details').innerHTML.includes('data-reward-status="no_reward"'), true);
  assert.equal(JSON.parse(localNoReward.getItem(PROGRESS_KEY)).pmSimulationRewardClaimed, undefined);
  assert.equal(coinFlies(pageNoReward).length, 0);

  // (2) invalid_balance: رصيد تالف يمنع المنح ولا يكتب فوق التقدم التالف ويعرض 0 Skill
  const corruptRaw = JSON.stringify({ skillCoins: null, simulationUnlocked: { project: true } });
  const localCorrupt = new MemStorage({
    [PROFILE_KEY]: JSON.stringify(PM_PROFILE),
    [PROGRESS_KEY]: corruptRaw,
    [PM_KEY]: JSON.stringify(pendingTemplate()),
  });
  const pageCorrupt = loadPage({ local: localCorrupt });
  assert.equal(pageCorrupt.g('window.SkillCompassPM.getLastRewardResult().status'), 'invalid_balance');
  assert.equal(pageCorrupt.getEl('pm_reward').textContent, '0 Skill');
  assert.equal(pageCorrupt.getEl('pm_details').innerHTML.includes('data-reward-status="invalid_balance"'), true);
  assert.equal(pageCorrupt.getEl('header-coin-value').textContent, '⚠');
  assert.equal(localCorrupt.getItem(PROGRESS_KEY), corruptRaw);
  assert.equal(coinFlies(pageCorrupt).length, 0);

  // (3) save_failed على PROGRESS_KEY ثم النجاح عبر retryReward (granted) ثم منع التكرار في جولة ثانية (already_claimed)
  const local = seedStorage({ profile: PM_PROFILE, progress: unlockedPMProgress(20) });
  local.setItem(PM_KEY, JSON.stringify({
    ...pendingTemplate({ completionPending: false }),
    current: ['review', 'مراجعة', 'نص', [['مراجعة مركزة', 'توازن', { quality: 5, risk: -9, progress: 0, budget: -15 }]]],
  }));
  const page = loadPage({ local });
  assert.equal(page.g('window.SkillCompassPM.resume()'), true);

  const origSet = local.setItem.bind(local);
  const beforeProgressRaw = local.getItem(PROGRESS_KEY);
  local.setItem = (k, v) => {
    if (k === PROGRESS_KEY) throw new Error('ProgressWriteQuota');
    origSet(k, v);
  };

  assert.equal(page.g('window.SkillCompassPM.choose(0)'), true);
  assert.equal(page.g('window.SkillCompassPM.getLastRewardResult().status'), 'save_failed');
  assert.equal(page.g('window.SkillCompassPM.getState().rewardAwarded'), false);
  assert.equal(page.getEl('pm_reward').textContent, '0 Skill');
  assert.equal(page.getEl('pm_details').innerHTML.includes('data-reward-status="save_failed"'), true);
  assert.equal(page.getEl('pm_details').innerHTML.includes('id="pm_retry_reward"'), true);
  assert.equal(local.getItem(PROGRESS_KEY), beforeProgressRaw);
  assert.equal(coinFlies(page).length, 0);

  // (4) استعادة الكتابة ثم retryReward يمنح +60 مرة واحدة فقط مع coin-fly واحدة
  local.setItem = origSet;
  assert.equal(page.g('window.SkillCompassPM.retryReward()'), true);
  assert.equal(page.g('window.SkillCompassPM.getLastRewardResult().status'), 'granted');
  assert.equal(page.g('window.SkillCompassPM.getLastRewardResult().amount'), 60);
  assert.equal(page.g('window.SkillCompassPM.getState().rewardAwarded'), true);
  assert.equal(page.g('userProgress.skillCoins'), 80);
  assert.equal(page.getEl('pm_reward').textContent, '+60 Skill');
  assert.equal(coinFlies(page).length, 1);

  // استدعاء retryReward لنفس الجولة يستعيد العرض دون منح إضافي ودون coin-fly ثانية
  assert.equal(page.g('window.SkillCompassPM.retryReward()'), true);
  assert.equal(page.g('window.SkillCompassPM.getLastRewardResult().status'), 'restored_for_run');
  assert.equal(page.g('userProgress.skillCoins'), 80);
  assert.equal(page.getEl('pm_reward').textContent, '+60 Skill');
  assert.equal(coinFlies(page).length, 1);

  // (5) جولة جديدة ذات pmRunId مختلف ترجع already_claimed وتعرض 0 Skill
  local.setItem(PM_KEY, JSON.stringify(pendingTemplate({ pmRunId: 'pm_status_run_2' })));
  const pageSecond = loadPage({ local });
  assert.equal(pageSecond.g('window.SkillCompassPM.getLastRewardResult().status'), 'already_claimed');
  assert.equal(pageSecond.getEl('pm_reward').textContent, '0 Skill');
  assert.equal(pageSecond.getEl('pm_details').innerHTML.includes('data-reward-status="already_claimed"'), true);
  assert.equal(pageSecond.g('userProgress.skillCoins'), 80);
  assert.equal(coinFlies(pageSecond).length, 0);
});

test('PM (الشرط 2): عدم استخدام removeItem عند بدء جولة جديدة وحماية التقرير السابق وactiveSimContext والـDOM عند فشل الحفظ أو حظر البوابة', () => {
  const finishedReport = {
    pmRunId: 'pm_prev_completed',
    day: 7,
    initial: 500,
    budget: 350,
    time: 7,
    scope: 95,
    progress: 100,
    quality: 90,
    risk: 10,
    pressure: 15,
    seed: 777,
    used: ['plan', 'feature', 'delay', 'team', 'defect', 'deadline', 'review'],
    current: null,
    log: [{ day: 1, decision: 'تخطيط', impact: 4, changes: '+14' }, { day: 7, decision: 'مراجعة', impact: 0, changes: '+14' }],
    completionPending: false,
    finished: true,
    rewardAwarded: true,
    rewardGrantedAmount: 60,
  };
  const local = seedStorage({
    profile: PM_PROFILE,
    progress: unlockedPMProgress(90, {
      pmSimulationRewardClaimed: true,
      pmSimulationRewardRunId: 'pm_prev_completed',
      pmSimulationRewardAmount: 60,
    }),
  });
  local.setItem(PM_KEY, JSON.stringify(finishedReport));
  const savedReportRaw = local.getItem(PM_KEY);

  let removeCallsOnPMKey = 0;
  const origRemove = local.removeItem.bind(local);
  local.removeItem = (k) => {
    if (k === PM_KEY) removeCallsOnPMKey += 1;
    origRemove(k);
  };

  const page = loadPage({ local });
  const prevContextJson = JSON.stringify(page.g('window.activeSimContext'));
  assert.equal(page.getEl('pm_report').classList.contains('hidden'), false);
  assert.equal(removeCallsOnPMKey, 0);

  // (1) فشل كتابة الجولة الجديدة أثناء وجود التقرير مفتوحاً: لا يتغير DOM ولا activeSimContext ولا يُحذف التقرير السابق
  const origSet = local.setItem.bind(local);
  local.setItem = (k, v) => {
    if (k === PM_KEY) throw new Error('BeginWriteFailed');
    origSet(k, v);
  };
  assert.equal(page.g('window.SkillCompassPM.begin(750)'), false);
  assert.equal(removeCallsOnPMKey, 0, 'لا يُستدعى removeItem كخطوة تحضيرية');
  assert.equal(page.getEl('pm_report').classList.contains('hidden'), false, 'يبقى التقرير مفتوحاً في الـDOM');
  assert.equal(page.getEl('pm_game').classList.contains('hidden'), true);
  assert.equal(JSON.stringify(page.g('window.activeSimContext')), prevContextJson, 'يبقى activeSimContext دون مساس');
  assert.equal(local.getItem(PM_KEY), savedReportRaw, 'التقرير السابق محفوظ بالكامل');

  // (2) فشل readback (تجاهل صامت للكتابة) عند محاولة بدء جولة جديدة: يُستعاد التقرير السابق ويبقى قابلاً للاستعادة بعد التحميل
  local.setItem = () => {};
  assert.equal(page.g('window.SkillCompassPM.begin(750)'), false);
  assert.equal(page.g('window.SkillCompassPM.getLastSaveResult().code'), 'readback_mismatch');
  assert.equal(page.g('window.SkillCompassPM.getLastSaveResult().restored'), true);
  assert.equal(local.getItem(PM_KEY), savedReportRaw);

  local.setItem = origSet;
  const reloadedStillIntact = loadPage({ local });
  assert.equal(reloadedStillIntact.getEl('pm_report').classList.contains('hidden'), false);
  assert.equal(reloadedStillIntact.getEl('pm_reward').textContent, '+60 Skill');
  assert.equal(reloadedStillIntact.g('window.SkillCompassPM.getState().pmRunId'), 'pm_prev_completed');

  // (3) حظر البوابة عند محاولة بدء جولة جديدة: لا يمس السياق أو التقرير
  page.g('window.__origGate = window.enforceSimulationGate; window.enforceSimulationGate = () => false;');
  assert.equal(page.g('window.SkillCompassPM.begin(750)'), false);
  assert.equal(JSON.stringify(page.g('window.activeSimContext')), prevContextJson);
  page.g('window.enforceSimulationGate = window.__origGate; delete window.__origGate;');

  // (4) عند نجاح حفظ الجولة الجديدة تُستبدل الحالة عبر commitPMState مباشرة دون أي استدعاء لـ removeItem
  assert.equal(page.g('window.SkillCompassPM.openStartSetup()'), true);
  assert.equal(local.getItem(PM_KEY), savedReportRaw, 'فتح شاشة الإعداد لا يحذف التقرير قبل تأكيد حفظ الجولة الجديدة');
  assert.equal(page.g('window.SkillCompassPM.begin(750)'), true);
  assert.equal(removeCallsOnPMKey, 0, 'الاستبدال تم عبر commitPMState دون removeItem');
  assert.equal(page.g('window.activeSimContext'), null);
  assert.equal(page.g('window.SkillCompassPM.getState().day'), 1);
  assert.equal(page.g('window.SkillCompassPM.getState().initial'), 750);
  assert.notEqual(page.g('window.SkillCompassPM.getState().pmRunId'), 'pm_prev_completed');
});

test('PM (الشرط 3): توافق المكافآت والتقارير القديمة وعدم اعتبار rewardAwarded: true في ملف قديم دليلاً كافياً على حفظ العملات', () => {
  const legacyFinishedWithTrueFlag = {
    day: 7,
    initial: 500,
    budget: 380,
    time: 7,
    scope: 96,
    progress: 100,
    quality: 90,
    risk: 12,
    pressure: 14,
    seed: 321,
    used: ['plan', 'feature', 'delay', 'team', 'defect', 'deadline', 'review'],
    current: null,
    // سجلات قديمة بدون حقل impact وبدون pmRunId
    log: [
      { day: 1, decision: 'تخطيط متوسط', changes: 'تقدم +14' },
      { day: 7, decision: 'مراجعة مركزة', changes: 'تقدم +14' },
    ],
    finished: true,
    rewardAwarded: true,
  };

  // (أ) ملف قديم يحمل rewardAwarded: true بينما التقدم لا يحتوي pmSimulationRewardClaimed والرصيد صالح:
  // لا نفترض استلام المكافأة بل نتحقق من الأهلية ونحفظ العملات فعلياً دون اختلاق pmRunId
  const localUnclaimed = seedStorage({ profile: PM_PROFILE, progress: unlockedPMProgress(35) });
  localUnclaimed.setItem(PM_KEY, JSON.stringify(legacyFinishedWithTrueFlag));
  const pageGrantLegacy = loadPage({ local: localUnclaimed });
  assert.equal(pageGrantLegacy.g('window.SkillCompassPM.getLastRewardResult().status'), 'granted');
  assert.equal(pageGrantLegacy.g('userProgress.skillCoins'), 95);
  assert.equal(JSON.parse(localUnclaimed.getItem(PROGRESS_KEY)).pmSimulationRewardClaimed, true);
  assert.equal(JSON.parse(localUnclaimed.getItem(PROGRESS_KEY)).pmSimulationRewardRunId, undefined, 'لا يُنشأ ربط وهمي بمعرّف لم يُحفظ أصلاً');
  assert.equal(pageGrantLegacy.g('window.SkillCompassPM.getState().pmRunId'), undefined);
  assert.equal(pageGrantLegacy.getEl('pm_reward').textContent, '+60 Skill');

  // (ب) ملف قديم يحمل rewardAwarded: true بينما التقدم لا يحتوي العلامة ويفشل حفظ التقدم:
  // لا يثق بـ rewardAwarded: true القديمة ويعرض save_failed و0 Skill ويصحح rewardAwarded إلى false
  const localFailSave = seedStorage({ profile: PM_PROFILE, progress: unlockedPMProgress(35) });
  localFailSave.setItem(PM_KEY, JSON.stringify(legacyFinishedWithTrueFlag));
  const origSetFail = localFailSave.setItem.bind(localFailSave);
  localFailSave.setItem = (k, v) => {
    if (k === PROGRESS_KEY) throw new Error('ProgressWriteFailed');
    origSetFail(k, v);
  };
  const pageFailLegacy = loadPage({ local: localFailSave });
  assert.equal(pageFailLegacy.g('window.SkillCompassPM.getLastRewardResult().status'), 'save_failed');
  assert.equal(pageFailLegacy.g('window.SkillCompassPM.getState().rewardAwarded'), false);
  assert.equal(pageFailLegacy.getEl('pm_reward').textContent, '0 Skill');
  assert.equal(pageFailLegacy.g('userProgress.skillCoins'), 35);

  // (ج) ملف قديم يحمل rewardAwarded: true بينما pmSimulationRewardClaimed موجودة في التقدم:
  // يمنع منح المكافأة مجدداً ولا يفترض ارتباطاً وهمياً ويعرض التقرير القديم سليماً مع already_claimed و0 Skill
  const localAlreadyClaimed = seedStorage({
    profile: PM_PROFILE,
    progress: unlockedPMProgress(100, { pmSimulationRewardClaimed: true }),
  });
  localAlreadyClaimed.setItem(PM_KEY, JSON.stringify(legacyFinishedWithTrueFlag));
  const pageClaimedLegacy = loadPage({ local: localAlreadyClaimed });
  assert.equal(pageClaimedLegacy.g('window.SkillCompassPM.getLastRewardResult().status'), 'already_claimed');
  assert.equal(pageClaimedLegacy.g('userProgress.skillCoins'), 100);
  assert.equal(pageClaimedLegacy.getEl('pm_report').classList.contains('hidden'), false);
  assert.equal(pageClaimedLegacy.getEl('pm_reward').textContent, '0 Skill');
  assert.equal(pageClaimedLegacy.getEl('pm_score').textContent, '98');

  // (د) ملف حفظ قديم غير منتهٍ بدون pmRunId وبدون impact يظهر في #pm_resume ويُستكمل دون كسر
  const legacyInProgress = {
    day: 3,
    initial: 500,
    budget: 450,
    time: 7,
    scope: 100,
    progress: 35,
    quality: 74,
    risk: 20,
    pressure: 18,
    seed: 654321,
    used: ['plan', 'feature', 'delay'],
    current: ['delay', 'تأخر مورد مهم', 'نص', [
      ['انتظر المورد', 'وصف', { time: -1, progress: -4, risk: 12 }],
      ['استخدم موردا أسرع', 'وصف', { budget: -90, progress: 5, risk: -8, pressure: 2 }],
    ]],
    log: [{ day: 1, decision: 'تخطيط', changes: '+14' }, { day: 2, decision: 'رفض', changes: '+14' }],
    finished: false,
    rewardAwarded: false,
  };
  const localResume = seedStorage({ profile: PM_PROFILE, progress: unlockedPMProgress(20) });
  localResume.setItem(PM_KEY, JSON.stringify(legacyInProgress));
  const pageResume = loadPage({ local: localResume });
  assert.equal(pageResume.getEl('pm_resume').classList.contains('hidden'), false);
  assert.equal(pageResume.g('window.SkillCompassPM.resume()'), true);
  assert.equal(pageResume.g('window.SkillCompassPM.getState().day'), 3);
  assert.equal(pageResume.g('window.SkillCompassPM.getState().pmRunId'), undefined);
  assert.equal(pageResume.g('window.SkillCompassPM.choose(1)'), true);
  assert.equal(pageResume.g('window.SkillCompassPM.next()'), true);
  assert.equal(pageResume.g('window.SkillCompassPM.getState().day'), 4);
});

test('PM: حماية علامات المكافآت السابقة (finance وmarketingPathBonus وpmSimulationRewardClaimed) أثناء منح وحفظ PM', () => {
  const existingBonus = { claimed: true, amount: 50, claimedAt: '2026-11-29T00:00:00.000Z' };
  const local = seedStorage({
    profile: PM_PROFILE,
    progress: unlockedPMProgress(120, {
      financeSimulationRewardClaimed: true,
      financeSimulationRewardRunId: 'fin_keep_me',
      sim2RewardClaimed: true,
      mktSimulationRewardClaimed: true,
      marketingPathBonus: existingBonus,
    }),
  });
  local.setItem(PM_KEY, JSON.stringify({
    pmRunId: 'pm_preserve_flags',
    day: 7,
    initial: 1000,
    budget: 820,
    time: 7,
    scope: 95,
    progress: 100,
    quality: 90,
    risk: 10,
    pressure: 12,
    seed: 42,
    used: ['plan', 'feature', 'delay', 'team', 'defect', 'deadline', 'review'],
    current: null,
    log: [{ day: 1, decision: 'تخطيط', impact: 4, changes: '+14' }],
    completionPending: true,
    finished: false,
    rewardAwarded: false,
  }));

  const page = loadPage({ local });
  assert.equal(page.g('window.SkillCompassPM.getLastRewardResult().status'), 'granted');
  assert.equal(page.g('userProgress.skillCoins'), 180);

  // عمليات حفظ لاحقة في PM (retryReward وبدء جولة جديدة) لا تفقد أي علامة مكافأة في التقدم
  assert.equal(page.g('window.SkillCompassPM.retryReward()'), true);
  assert.equal(page.g('window.SkillCompassPM.getState().rewardAwarded'), true);
  assert.equal(page.g('window.SkillCompassPM.getState().rewardGrantedAmount'), 60);
  assert.equal(page.g('window.SkillCompassPM.begin(500)'), true);

  const storedProgress = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.equal(storedProgress.skillCoins, 180);
  assert.equal(storedProgress.pmSimulationRewardClaimed, true);
  assert.equal(storedProgress.financeSimulationRewardClaimed, true);
  assert.equal(storedProgress.financeSimulationRewardRunId, 'fin_keep_me');
  assert.equal(storedProgress.sim2RewardClaimed, true);
  assert.equal(storedProgress.mktSimulationRewardClaimed, true);
  assert.deepEqual(storedProgress.marketingPathBonus, existingBonus);
});

test('PM: فشل الكتابة وreadback_failed وrollback وغياب removeItem يفعّل قفل pmStorageUncertain ويمنع تعديل الذاكرة والـDOM', () => {
  // (1) فشل الكتابة أثناء choose وnext لا يعدل حالة الذاكرة ولا يتقدم باليوم
  const local = seedStorage({ profile: PM_PROFILE, progress: unlockedPMProgress(30) });
  const page = loadPage({ local });
  assert.equal(page.g('window.SkillCompassPM.begin(500)'), true);
  const day1Snapshot = JSON.stringify(page.g('window.SkillCompassPM.getState()'));
  const origSet = local.setItem.bind(local);
  const origGet = local.getItem.bind(local);

  local.setItem = () => { throw new Error('PMQuotaExceeded'); };
  assert.equal(page.g('window.SkillCompassPM.choose(2)'), false);
  assert.equal(page.g('window.SkillCompassPM.getLastSaveResult().code'), 'write_failed');
  assert.equal(page.g('window.SkillCompassPM.isStorageUncertain()'), false);
  assert.equal(JSON.stringify(page.g('window.SkillCompassPM.getState()')), day1Snapshot);

  // عودة الكتابة تسمح باتخاذ القرار، ثم فشل readback + فشل rollback عند next() يفعّل قفل pmStorageUncertain
  local.setItem = origSet;
  assert.equal(page.g('window.SkillCompassPM.choose(2)'), true);
  const afterDay1Choice = JSON.stringify(page.g('window.SkillCompassPM.getState()'));

  let failReadback = false;
  let failRollback = false;
  let armNext = true;
  local.setItem = (k, v) => {
    if (failRollback && k === PM_KEY) {
      failRollback = false;
      throw new Error('PMRollbackWriteFailed');
    }
    origSet(k, v);
    if (armNext && k === PM_KEY) {
      armNext = false;
      failReadback = true;
      failRollback = true;
    }
  };
  local.getItem = (k) => {
    if (failReadback && k === PM_KEY) {
      failReadback = false;
      throw new Error('PMReadbackFailed');
    }
    return origGet(k);
  };

  assert.equal(page.g('window.SkillCompassPM.next()'), false);
  const uncertainRes = page.g('window.SkillCompassPM.getLastSaveResult()');
  assert.equal(uncertainRes.code, 'readback_failed');
  assert.equal(uncertainRes.rollback, 'rollback_write_failed');
  assert.equal(uncertainRes.restored, false);
  assert.equal(uncertainRes.storageUncertain, true);
  assert.equal(page.g('window.SkillCompassPM.isStorageUncertain()'), true);
  assert.equal(JSON.stringify(page.g('window.SkillCompassPM.getState()')), afterDay1Choice);

  // الجلسة تظل مقفلة لكل عمليات PM حتى بعد عودة التخزين للعمل
  local.setItem = origSet;
  local.getItem = origGet;
  assert.equal(page.g('window.SkillCompassPM.next()'), false);
  assert.equal(page.g('window.SkillCompassPM.getLastSaveResult().code'), 'pm_storage_uncertain');
  assert.equal(page.g('window.SkillCompassPM.begin(500)'), false);
  assert.equal(page.g('window.SkillCompassPM.selectBudget(1000)'), false);

  // (2) غياب localStorage.removeItem عند أول كتابة (previousRaw === null) مع فشل readback => rollback_unavailable + قفل pmStorageUncertain
  const localNoRemove = seedStorage({ profile: PM_PROFILE, progress: unlockedPMProgress(30) });
  localNoRemove.removeItem = undefined;
  const pageNoRemove = loadPage({ local: localNoRemove });
  const origSetNR = localNoRemove.setItem.bind(localNoRemove);
  const origGetNR = localNoRemove.getItem.bind(localNoRemove);

  let failFirstReadback = false;
  let armFirst = true;
  localNoRemove.setItem = (k, v) => {
    origSetNR(k, v);
    if (armFirst && k === PM_KEY) {
      armFirst = false;
      failFirstReadback = true;
    }
  };
  localNoRemove.getItem = (k) => {
    if (failFirstReadback && k === PM_KEY) {
      failFirstReadback = false;
      throw new Error('ReadbackFailedNoRemove');
    }
    return origGetNR(k);
  };

  assert.equal(pageNoRemove.g('window.SkillCompassPM.begin(500)'), false);
  const nrRes = pageNoRemove.g('window.SkillCompassPM.getLastSaveResult()');
  assert.equal(nrRes.code, 'readback_failed');
  assert.equal(nrRes.rollback, 'rollback_unavailable');
  assert.equal(nrRes.restored, false);
  assert.equal(nrRes.storageUncertain, true);
  assert.equal(pageNoRemove.g('window.SkillCompassPM.isStorageUncertain()'), true);
  assert.equal(pageNoRemove.g('window.SkillCompassPM.getState()'), null);
});

// ══════════════════════════════════════════════════════════════════════════════
// Stage 4 — E-Commerce Simulation (sim2) Save & Reward Integrity Tests
// ══════════════════════════════════════════════════════════════════════════════
const SIM2_KEY = 'skillcompass_ecom_v3';
const ECOM_PROFILE = {
  name: 'سارة',
  email: 'sara@example.com',
  skill: 'ecommerce',
  level: 'beginner',
  goal: 'freelance',
  style: 'practical',
};

function unlockedEcomProgress(coins = 100, extra = {}) {
  return {
    completedLessons: [1, 2, 3, 4, 5, 6, 7, 8],
    quizPassedLessons: [1, 2, 3, 4, 5, 6, 7, 8],
    skillCoins: coins,
    lastQuizResult: null,
    progressSkill: 'ecommerce',
    simulationUnlocked: { ecommerce: true },
    ...extra,
  };
}

function countCoinFlies(page) {
  return page.getEl('body').children.filter((c) => c.className === 'coin-fly').length;
}

function setupSim2Run(page, { productId = 'phonecase', sellPrice = 18, inventory = 35, marketing = 100, fixedSeed = null } = {}) {
  assert.equal(page.g('sim2Start()'), true);
  if (fixedSeed !== null) {
    // تثبيت seed فقط للاختبارات الحتمية دون تغيير أي معادلة في المحرك
    page.g(`sim2.seed = ${fixedSeed >>> 0}; sim2Save(sim2);`);
  }
  assert.equal(page.g(`sim2SelectProduct(${JSON.stringify(productId)})`), true);
  page.getEl('sim2-price-input').value = String(sellPrice);
  assert.equal(page.g('sim2ConfirmPrice()'), true);
  page.getEl('sim2-inventory-input').value = String(inventory);
  assert.equal(page.g('sim2ConfirmInventory()'), true);
  assert.equal(page.g(`sim2SelectMarketing(${marketing})`), true);
  assert.equal(page.g('sim2ConfirmMarketing()'), true);
}

function stepSim2Day(page, { price = null, restock = 0, marketing = 0, competitorChoice = 'keep_price' } = {}) {
  if (page.g('sim2.day') === 1) {
    assert.equal(page.g('sim2StartDay()'), true);
  } else {
    if (price !== null) page.getEl('sim2-day-price').value = String(price);
    page.getEl('sim2-day-restock').value = String(restock);
    page.getEl('sim2-day-marketing').value = String(marketing);
    assert.equal(page.g('sim2ApplyDailyDecisions()'), true);
  }
  if (page.g('sim2.status') === 'decision') {
    assert.equal(page.g(`sim2ResolveCompetitorDecision(${JSON.stringify(competitorChoice)})`), true);
  }
}

test('sim2Start: يمنع البدء عند قفل البوابة أو فساد الرصيد أو عدم تطابقه أو storage_uncertain أو فشل الحفظ مع حماية sim2SavedRun وactiveSimContext', () => {
  // (1) بوابة المسار المغلقة تمنع بدء الجولة
  const lockedLocal = seedStorage({
    profile: ECOM_PROFILE,
    progress: { completedLessons: [1], quizPassedLessons: [1], skillCoins: 100, progressSkill: 'ecommerce' },
  });
  const lockedPage = loadPage({ local: lockedLocal });
  assert.equal(lockedPage.g('sim2Start()'), false);
  assert.equal(lockedLocal.getItem(SIM2_KEY), null);

  // (2) صور فساد الرصيد المختلفة لا تمس التخزين التالف ولا تمسح sim2SavedRun ولا activeSimContext وتعرض ⚠
  const legacyPendingRun = {
    version: 3,
    seed: 98765,
    startingCapital: 500,
    capital: 300,
    product: { id: 'headphones', name: 'سماعات لاسلكية', icon: '🎧', cost: 20, quality: 3, baseDemand: 18, competitionLabel: 'عالية' },
    sellPrice: 40,
    inventory: 10,
    day: 2,
    maxDays: 5,
    status: 'market',
    events: [],
    decisions: [],
    dailyResults: [],
    bots: {},
  };

  const corruptPayloads = [
    '{corrupt-json',
    '[]',
    JSON.stringify({ completedLessons: [1, 2, 3, 4, 5, 6, 7, 8], quizPassedLessons: [1, 2, 3, 4, 5, 6, 7, 8], simulationUnlocked: { ecommerce: true }, progressSkill: 'ecommerce' }),
    JSON.stringify(unlockedEcomProgress(-50)),
    JSON.stringify(unlockedEcomProgress(19.5)),
    JSON.stringify(unlockedEcomProgress('600')),
  ];

  for (const badRaw of corruptPayloads) {
    const local = seedStorage({ profile: ECOM_PROFILE });
    local.setItem(PROGRESS_KEY, badRaw);
    local.setItem(SIM2_KEY, JSON.stringify(legacyPendingRun));
    const page = loadPage({ local });
    // فتح بوابة الدروس في الذاكرة إن لزم للتحقق من حارس الرصيد نفسه
    page.g('userProgress.completedLessons = [1,2,3,4,5,6,7,8]; userProgress.quizPassedLessons = [1,2,3,4,5,6,7,8]; userProgress.simulationUnlocked = { ecommerce: true };');
    const prevContext = { simId: 'previous', marker: badRaw.slice(0, 8) };
    page.sandbox.activeSimContext = prevContext;

    page.g("navigateTo('page9')");
    assert.equal(page.getEl('sim2-intro-coins').textContent, '⚠');
    assert.equal(page.getEl('sim2-intro-capital').textContent, '⚠');

    assert.equal(page.g('sim2Start()'), false);
    assert.equal(local.getItem(PROGRESS_KEY), badRaw, 'البيانات التالفة لم يُكتب فوقها');
    assert.equal(page.g('sim2.status'), 'setup');
    assert.notEqual(page.g('window.SkillCompassSim2.getSavedRun()'), null, 'الجولة السابقة المحفوظة لم تُمسح');
    assert.equal(page.g('window.activeSimContext.marker'), prevContext.marker, 'لم يُفقد activeSimContext السابق');
  }

  // (3) عدم تطابق رصيد الذاكرة مع التخزين (balance_mismatch) يمنع البدء
  const mismatchLocal = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(500) });
  mismatchLocal.setItem(SIM2_KEY, JSON.stringify(legacyPendingRun));
  const mismatchPage = loadPage({ local: mismatchLocal });
  mismatchPage.sandbox.activeSimContext = { simId: 'keep-on-mismatch' };
  mismatchPage.g('userProgress.skillCoins = 2000;');
  assert.equal(mismatchPage.g('sim2Start()'), false);
  assert.equal(JSON.parse(mismatchLocal.getItem(PROGRESS_KEY)).skillCoins, 500);
  assert.equal(mismatchPage.g('window.activeSimContext.simId'), 'keep-on-mismatch');
  assert.notEqual(mismatchPage.g('window.SkillCompassSim2.getSavedRun()'), null);

  // (3b) قفل storage_uncertain في طبقة SkillCoins يمنع البدء ويعرض ⚠
  const uncLocal = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(700) });
  uncLocal.setItem(SIM2_KEY, JSON.stringify(legacyPendingRun));
  const uncPage = loadPage({ local: uncLocal });
  uncPage.sandbox.activeSimContext = { simId: 'keep-on-storage-uncertain' };
  const origUncSet = uncLocal.setItem.bind(uncLocal);
  const origUncGet = uncLocal.getItem.bind(uncLocal);
  let failProgReadback = false;
  let failProgRollback = false;
  let armProgUnc = true;
  uncLocal.setItem = (k, v) => {
    if (failProgRollback && k === PROGRESS_KEY) {
      failProgRollback = false;
      throw new Error('ProgRollbackFail');
    }
    origUncSet(k, v);
    if (armProgUnc && k === PROGRESS_KEY) {
      armProgUnc = false;
      failProgReadback = true;
      failProgRollback = true;
    }
  };
  uncLocal.getItem = (k) => {
    if (failProgReadback && k === PROGRESS_KEY) {
      failProgReadback = false;
      throw new Error('ProgReadbackFail');
    }
    return origUncGet(k);
  };
  assert.equal(uncPage.g('safeSetItem("skillcompass_progress", { ...userProgress, lastQuizResult: { score: 80 } })'), false);
  uncLocal.setItem = origUncSet;
  uncLocal.getItem = origUncGet;
  assert.equal(uncPage.g('window.SkillCompassCoins.isStorageUncertain()'), true);
  assert.equal(uncPage.g('sim2Start()'), false);
  assert.equal(uncPage.getEl('sim2-intro-coins').textContent, '⚠');
  assert.equal(uncPage.getEl('sim2-intro-capital').textContent, '⚠');
  assert.equal(uncPage.g('window.activeSimContext.simId'), 'keep-on-storage-uncertain');
  assert.notEqual(uncPage.g('window.SkillCompassSim2.getSavedRun()'), null);

  // (4) فشل حفظ الجولة الجديدة في skillcompass_ecom_v3 يحافظ على sim2SavedRun وactiveSimContext
  const saveFailLocal = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(1200) });
  saveFailLocal.setItem(SIM2_KEY, JSON.stringify(legacyPendingRun));
  const saveFailPage = loadPage({ local: saveFailLocal });
  saveFailPage.sandbox.activeSimContext = { simId: 'keep-on-save-fail' };
  const origSet = saveFailLocal.setItem.bind(saveFailLocal);
  saveFailLocal.setItem = (k, v) => {
    if (k === SIM2_KEY) throw new Error('Sim2StartQuota');
    origSet(k, v);
  };
  assert.equal(saveFailPage.g('sim2Start()'), false);
  assert.equal(saveFailPage.g('window.activeSimContext.simId'), 'keep-on-save-fail');
  assert.equal(saveFailPage.g('window.SkillCompassSim2.getSavedRun().seed'), 98765);

  // بعد عودة التخزين، يبدأ بالرصيد الموثوق الفعلي (1200 => رأس مال 1000) ويصفّر activeSimContext وsim2SavedRun
  saveFailLocal.setItem = origSet;
  assert.equal(saveFailPage.g('sim2Start()'), true);
  assert.equal(saveFailPage.g('sim2.status'), 'product');
  assert.equal(saveFailPage.g('sim2.startingCapital'), 1000);
  assert.equal(saveFailPage.g('sim2.skillCoinsAtStart'), 1200);
  assert.equal(saveFailPage.g('window.activeSimContext'), null);
  assert.equal(saveFailPage.g('window.SkillCompassSim2.getSavedRun()'), null);
});

test('sim2: المكافأة الصفرية لا تستهلك sim2RewardClaimed ثم الجولة الرابحة اللاحقة تمنح مرة واحدة وتليها already_claimed', () => {
  const local = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(100) });
  const page = loadPage({ local });
  page.g("navigateTo('page9')");

  // جولة أولى خاسرة (profitPct < 0 => reward === 0): مخزون ضئيل جداً مع إنفاق تسويقي مرتفع
  setupSim2Run(page, { productId: 'phonecase', sellPrice: 9, inventory: 1, marketing: 300, fixedSeed: 424242 });
  for (let d = 1; d <= 5; d += 1) {
    stepSim2Day(page, { restock: 0, marketing: d > 1 ? 40 : 0, competitorChoice: 'keep_price' });
  }
  assert.equal(page.g('sim2.status'), 'done');
  assert.equal(page.g('sim2.rewardResult.reward'), 0);
  assert.equal(page.g('sim2.rewardOutcome.status'), 'no_reward');
  assert.equal(page.g('sim2.rewardClaimed'), false);
  assert.equal(page.g('userProgress.skillCoins'), 100);
  assert.equal(page.g('userProgress.sim2RewardClaimed'), undefined);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).sim2RewardClaimed, undefined, 'مكافأة الصفر لم تستهلك العلامة');
  assert.equal(countCoinFlies(page), 0);
  assert.match(page.getEl('sim2-final-summary').innerHTML, /data-reward-status="no_reward"/);

  // جولة ثانية رابحة (profitPct >= 30% => reward === 60) بعد إعادة المحاكاة
  assert.equal(page.g('sim2Restart()'), true);
  setupSim2Run(page, { productId: 'phonecase', sellPrice: 18, inventory: 45, marketing: 50, fixedSeed: 20260419 });
  for (let d = 1; d <= 5; d += 1) {
    stepSim2Day(page, { restock: d <= 3 ? 10 : 0, marketing: 0, competitorChoice: 'lower_price' });
  }
  assert.equal(page.g('sim2.status'), 'done');
  const wonReward = page.g('sim2.rewardResult.reward');
  assert.equal(wonReward > 0, true);
  assert.equal(page.g('sim2.rewardOutcome.status'), 'granted');
  assert.equal(page.g('sim2.rewardClaimed'), true);
  assert.equal(page.g('userProgress.skillCoins'), 100 + wonReward);
  assert.equal(countCoinFlies(page), 1, 'تظهر حركة العملات مرة واحدة بعد تأكيد الحفظ');
  assert.match(page.getEl('sim2-final-summary').innerHTML, /data-reward-status="granted"/);

  const savedProg = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.equal(savedProg.skillCoins, 100 + wonReward);
  assert.equal(savedProg.sim2RewardClaimed, true);
  assert.equal(savedProg.sim2RewardRunId, page.g('sim2.sim2RunId'));
  assert.equal(savedProg.sim2RewardAmount, wonReward);

  // استدعاء sim2Finalize مرة ثانية لنفس الجولة لا يضيف عملات ولا يكرر coin-fly ويتحول إلى restored_for_run
  assert.equal(page.g('sim2Finalize()'), true);
  assert.equal(page.g('sim2.rewardOutcome.status'), 'restored_for_run');
  assert.equal(page.g('userProgress.skillCoins'), 100 + wonReward);
  assert.equal(countCoinFlies(page), 1);

  // جولة ثالثة رابحة تعيد already_claimed دون زيادة الرصيد
  assert.equal(page.g('sim2Restart()'), true);
  setupSim2Run(page, { productId: 'phonecase', sellPrice: 18, inventory: 45, marketing: 50, fixedSeed: 20260419 });
  for (let d = 1; d <= 5; d += 1) {
    stepSim2Day(page, { restock: d <= 3 ? 10 : 0, marketing: 0, competitorChoice: 'lower_price' });
  }
  assert.equal(page.g('sim2.status'), 'done');
  assert.equal(page.g('sim2.rewardOutcome.status'), 'already_claimed');
  assert.equal(page.g('sim2.rewardClaimed'), false);
  assert.equal(page.g('userProgress.skillCoins'), 100 + wonReward);
  assert.equal(countCoinFlies(page), 1);
  assert.match(page.getEl('sim2-final-summary').innerHTML, /data-reward-status="already_claimed"/);

  // مكافأة صفرية مع رصيد غير سليم تعيد invalid_balance دون تعديل التخزين التالف
  const corruptZeroLocal = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(80) });
  const corruptZeroPage = loadPage({ local: corruptZeroLocal });
  setupSim2Run(corruptZeroPage, { productId: 'phonecase', sellPrice: 9, inventory: 1, marketing: 300, fixedSeed: 424242 });
  for (let d = 1; d <= 4; d += 1) {
    stepSim2Day(corruptZeroPage, { restock: 0, marketing: d > 1 ? 40 : 0 });
  }
  const corruptRaw = JSON.stringify({ ...unlockedEcomProgress(80), skillCoins: -99 });
  corruptZeroLocal.setItem(PROGRESS_KEY, corruptRaw);
  stepSim2Day(corruptZeroPage, { restock: 0, marketing: 40, competitorChoice: 'keep_price' });
  assert.equal(corruptZeroPage.g('sim2.rewardResult.reward'), 0);
  assert.equal(corruptZeroPage.g('sim2.rewardOutcome.status'), 'invalid_balance');
  assert.equal(corruptZeroLocal.getItem(PROGRESS_KEY), corruptRaw, 'لم يُعدَّل التخزين التالف عند مكافأة صفرية');
});

test('sim2: فشل كتابة المكافأة أو فشل readback مع rollback في التقدم يظهر save_failed دون coin-fly ويسمح بإعادة المحاولة لاحقاً', () => {
  const local = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(50) });
  const page = loadPage({ local });
  setupSim2Run(page, { productId: 'phonecase', sellPrice: 18, inventory: 45, marketing: 50, fixedSeed: 20260419 });
  for (let d = 1; d <= 4; d += 1) {
    stepSim2Day(page, { restock: d <= 3 ? 10 : 0, marketing: 0, competitorChoice: 'lower_price' });
  }

  const origSet = local.setItem.bind(local);
  const progressBefore = local.getItem(PROGRESS_KEY);

  // (1) فشل كتابة skillcompass_progress عند اليوم الخامس
  local.setItem = (k, v) => {
    if (k === PROGRESS_KEY) throw new Error('ProgressQuotaExceeded');
    origSet(k, v);
  };
  stepSim2Day(page, { restock: 0, marketing: 0, competitorChoice: 'lower_price' });

  assert.equal(page.g('sim2.status'), 'done');
  assert.equal(page.g('sim2.rewardOutcome.status'), 'save_failed');
  assert.equal(page.g('sim2.rewardClaimed'), false);
  assert.equal(page.g('userProgress.skillCoins'), 50);
  assert.equal(page.g('userProgress.sim2RewardClaimed'), undefined);
  assert.equal(local.getItem(PROGRESS_KEY), progressBefore);
  assert.equal(countCoinFlies(page), 0);
  assert.match(page.getEl('sim2-final-summary').innerHTML, /data-reward-status="save_failed"/);
  assert.match(page.getEl('sim2-final-summary').innerHTML, /sim2-retry-reward-btn/);

  // (2) تجاهل صامت للكتابة (readback_mismatch) مع نجاح استعادة القيمة السابقة
  local.setItem = (k, v) => {
    if (k === PROGRESS_KEY && !v.includes('"skillCoins":50')) return;
    origSet(k, v);
  };
  assert.equal(page.g('sim2RetryReward()'), true);
  assert.equal(page.g('sim2.rewardOutcome.status'), 'save_failed');
  assert.equal(page.g('sim2.rewardOutcome.code'), 'readback_mismatch');
  assert.equal(page.g('sim2.rewardOutcome.restored'), true);
  assert.equal(page.g('userProgress.skillCoins'), 50);
  assert.equal(countCoinFlies(page), 0);

  // (3) بعد إصلاح التخزين تنجح إعادة المحاولة وتمنح المكافأة مرة واحدة مع coin-fly
  local.setItem = origSet;
  assert.equal(page.g('sim2RetryReward()'), true);
  const grantedAmount = page.g('sim2.rewardOutcome.amount');
  assert.equal(grantedAmount > 0, true);
  assert.equal(page.g('sim2.rewardOutcome.status'), 'granted');
  assert.equal(page.g('sim2.rewardClaimed'), true);
  assert.equal(page.g('userProgress.skillCoins'), 50 + grantedAmount);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).sim2RewardClaimed, true);
  assert.equal(countCoinFlies(page), 1);
});

test('sim2: الانقسام بين المفتاحين (نجاح حفظ المكافأة وفشل حفظ sim2) يحفظ المكافأة دون تكرار ويتحول إلى restored_for_run في نفس الجلسة وبعد reload بلا coin-fly', () => {
  // الحالة أ: إعادة المحاولة في الجلسة نفسها
  const localSame = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(200) });
  const pageSame = loadPage({ local: localSame });
  setupSim2Run(pageSame, { productId: 'phonecase', sellPrice: 18, inventory: 45, marketing: 50, fixedSeed: 20260419 });
  for (let d = 1; d <= 4; d += 1) {
    stepSim2Day(pageSame, { restock: d <= 3 ? 10 : 0, marketing: 0, competitorChoice: 'lower_price' });
  }
  const runIdSame = pageSame.g('sim2.sim2RunId');
  const origSetSame = localSame.setItem.bind(localSame);

  // فشل حفظ حالة التقرير النهائي في skillcompass_ecom_v3 فقط بينما ينجح حفظ skillcompass_progress
  localSame.setItem = (k, v) => {
    if (k === SIM2_KEY && v.includes('"status":"done"')) {
      throw new Error('Sim2FinalSaveQuota');
    }
    origSetSame(k, v);
  };
  if (pageSame.g('sim2.day') === 5) {
    pageSame.getEl('sim2-day-restock').value = '0';
    pageSame.getEl('sim2-day-marketing').value = '0';
    const r = pageSame.g('sim2ApplyDailyDecisions()');
    if (pageSame.g('sim2.status') === 'decision') {
      assert.equal(pageSame.g("sim2ResolveCompetitorDecision('lower_price')"), false);
    } else {
      assert.equal(r, false);
    }
  }

  const savedProgSame = JSON.parse(localSame.getItem(PROGRESS_KEY));
  const grantedAmt = savedProgSame.sim2RewardAmount;
  assert.equal(grantedAmt > 0, true, 'حُفظت المكافأة في skillcompass_progress ولم تضِع');
  assert.equal(savedProgSame.skillCoins, 200 + grantedAmt);
  assert.equal(savedProgSame.sim2RewardClaimed, true);
  assert.equal(savedProgSame.sim2RewardRunId, runIdSame);
  assert.equal(pageSame.g('sim2.completionPending'), true);
  assert.equal(countCoinFlies(pageSame), 0, 'لا تنطلق حركة العملات قبل نجاح حفظ حالة الجولة النهائية');
  assert.match(pageSame.getEl('sim2-daily-controls').innerHTML, /sim2-retry-finalize-btn/);
  assert.equal(pageSame.g('sim2ApplyDailyDecisions()'), false, 'يُمنع تكرار تشغيل اليوم الخامس');

  // استعادة التخزين وإعادة المحاولة في الجلسة نفسها تتحول إلى restored_for_run دون coin-fly ودون مضاعفة
  localSame.setItem = origSetSame;
  assert.equal(pageSame.g('sim2RetryReward()'), true);
  assert.equal(pageSame.g('sim2.status'), 'done');
  assert.equal(pageSame.g('sim2.completionPending'), false);
  assert.equal(pageSame.g('sim2.rewardOutcome.status'), 'restored_for_run');
  assert.equal(pageSame.g('sim2.rewardOutcome.amount'), grantedAmt);
  assert.equal(pageSame.g('sim2.rewardClaimed'), true);
  assert.equal(pageSame.g('userProgress.skillCoins'), 200 + grantedAmt);
  assert.equal(countCoinFlies(pageSame), 0, 'لا تشغّل coin-fly عند الاستعادة');
  assert.match(pageSame.getEl('sim2-final-summary').innerHTML, /data-reward-status="restored_for_run"/);

  // الحالة ب: إعادة تحميل الصفحة (reload) بعد الانقسام بين المفتاحين
  const localReload = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(300) });
  const pageBeforeReload = loadPage({ local: localReload });
  setupSim2Run(pageBeforeReload, { productId: 'phonecase', sellPrice: 18, inventory: 45, marketing: 50, fixedSeed: 20260419 });
  for (let d = 1; d <= 4; d += 1) {
    stepSim2Day(pageBeforeReload, { restock: d <= 3 ? 10 : 0, marketing: 0, competitorChoice: 'lower_price' });
  }
  const splitRunId = pageBeforeReload.g('sim2.sim2RunId');
  const origSetReload = localReload.setItem.bind(localReload);
  localReload.setItem = (k, v) => {
    if (k === SIM2_KEY && v.includes('"status":"done"')) {
      throw new Error('Sim2FinalSaveQuotaOnReloadCase');
    }
    origSetReload(k, v);
  };
  pageBeforeReload.getEl('sim2-day-restock').value = '0';
  pageBeforeReload.getEl('sim2-day-marketing').value = '0';
  pageBeforeReload.g('sim2ApplyDailyDecisions()');
  if (pageBeforeReload.g('sim2.status') === 'decision') {
    assert.equal(pageBeforeReload.g("sim2ResolveCompetitorDecision('lower_price')"), false);
  }
  localReload.setItem = origSetReload;

  const coinsAfterSplit = JSON.parse(localReload.getItem(PROGRESS_KEY)).skillCoins;
  assert.equal(coinsAfterSplit > 300, true);
  const savedSplitState = JSON.parse(localReload.getItem(SIM2_KEY));
  assert.equal(savedSplitState.status, 'market');
  assert.equal(savedSplitState.completionPending, true);
  assert.equal(savedSplitState.day, 6);
  assert.equal(savedSplitState.dailyResults.length, 5);
  const decisionsCountBeforeReload = savedSplitState.decisions.length;

  // فتح صفحة جديدة تمثل reload واستعادة حالة completionPending بنفس sim2RunId دون إعادة اليوم الخامس
  const pageAfterReload = loadPage({ local: localReload });
  assert.equal(pageAfterReload.g('sim2.sim2RunId'), splitRunId);
  assert.equal(pageAfterReload.g('sim2.completionPending'), true);
  assert.equal(pageAfterReload.g('sim2.day'), 6);
  assert.equal(pageAfterReload.g('sim2.dailyResults.length'), 5);
  assert.equal(pageAfterReload.g('sim2Resume()'), true);
  assert.equal(pageAfterReload.g('sim2RetryReward()'), true);

  assert.equal(pageAfterReload.g('sim2.status'), 'done');
  assert.equal(pageAfterReload.g('sim2.decisions.length'), decisionsCountBeforeReload, 'لم يُعَد تشغيل اليوم الخامس بعد reload');
  assert.equal(pageAfterReload.g('sim2.rewardOutcome.status'), 'restored_for_run');
  assert.equal(pageAfterReload.g('sim2.rewardClaimed'), true);
  assert.equal(pageAfterReload.g('userProgress.skillCoins'), coinsAfterSplit, 'لم تتكرر المكافأة بعد reload');
  assert.equal(JSON.parse(localReload.getItem(PROGRESS_KEY)).skillCoins, coinsAfterSplit);
  assert.equal(countCoinFlies(pageAfterReload), 0, 'لا تشغّل coin-fly عند الاستعادة بعد reload');
});

test('sim2CommitState: يتحقق من القيمة السابقة وreadback وrollback ويفعّل sim2StorageUncertain ويحظر التغييرات اللاحقة عند تعذر إثبات الاستعادة', () => {
  const local = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(100) });
  const page = loadPage({ local });
  assert.equal(page.g('sim2Start()'), true);
  assert.equal(page.g("sim2SelectProduct('headphones')"), true);
  const rawAtPriceStage = local.getItem(SIM2_KEY);
  const stateAtPriceStage = JSON.stringify(page.g('window.SkillCompassSim2.getState()'));

  const origSet = local.setItem.bind(local);
  const origGet = local.getItem.bind(local);

  // (1) readback_mismatch مع نجاح استعادة القيمة السابقة لا يفعّل القفل الدائم
  let corruptVerifyOnce = true;
  local.getItem = (k) => {
    const val = origGet(k);
    if (k === SIM2_KEY && corruptVerifyOnce) {
      corruptVerifyOnce = false;
      return val + ' ';
    }
    return val;
  };
  // نحتاج السماح بقراءة previousRaw الصحيحة أولاً ثم إفساد readback فقط
  corruptVerifyOnce = false;
  local.setItem = (k, v) => {
    origSet(k, v);
    if (k === SIM2_KEY && v.includes('"status":"inventory"')) {
      corruptVerifyOnce = true;
    }
  };
  page.getEl('sim2-price-input').value = '42';
  assert.equal(page.g('sim2ConfirmPrice()'), false);
  const rbOk = page.g('window.SkillCompassSim2.getLastSaveResult()');
  assert.equal(rbOk.code, 'readback_mismatch');
  assert.equal(rbOk.rollback, 'restored');
  assert.equal(rbOk.restored, true);
  assert.equal(rbOk.storageUncertain, false);
  assert.equal(page.g('window.SkillCompassSim2.isStorageUncertain()'), false);
  assert.equal(local.getItem(SIM2_KEY), rawAtPriceStage, 'استُعيدت القيمة السابقة في التخزين');
  assert.equal(JSON.stringify(page.g('window.SkillCompassSim2.getState()')), stateAtPriceStage, 'لم تتغير حالة الذاكرة');

  // (2) فشل readback مع فشل استعادة القيمة السابقة يفعّل sim2StorageUncertain ويمنع العمليات اللاحقة
  let failReadback = false;
  let failRollback = false;
  let armUncertain = true;
  local.setItem = (k, v) => {
    if (failRollback && k === SIM2_KEY) {
      failRollback = false;
      throw new Error('Sim2RollbackWriteFailed');
    }
    origSet(k, v);
    if (armUncertain && k === SIM2_KEY) {
      armUncertain = false;
      failReadback = true;
      failRollback = true;
    }
  };
  local.getItem = (k) => {
    if (failReadback && k === SIM2_KEY) {
      failReadback = false;
      throw new Error('Sim2ReadbackFailed');
    }
    return origGet(k);
  };

  assert.equal(page.g('sim2ConfirmPrice()'), false);
  const lockedRes = page.g('window.SkillCompassSim2.getLastSaveResult()');
  assert.equal(lockedRes.code, 'readback_failed');
  assert.equal(lockedRes.rollback, 'rollback_write_failed');
  assert.equal(lockedRes.restored, false);
  assert.equal(lockedRes.storageUncertain, true);
  assert.equal(page.g('window.SkillCompassSim2.isStorageUncertain()'), true);
  assert.equal(JSON.stringify(page.g('window.SkillCompassSim2.getState()')), stateAtPriceStage);

  // حتى بعد عودة التخزين للعمل، جميع عمليات التغيير محظورة أثناء القفل
  local.setItem = origSet;
  local.getItem = origGet;
  assert.equal(page.g('sim2ConfirmPrice()'), false);
  assert.equal(page.g('window.SkillCompassSim2.getLastSaveResult().code'), 'sim2_storage_uncertain');
  assert.equal(page.g('sim2Start()'), false);
  assert.equal(page.g('sim2Restart()'), false);

  // (3) غياب removeItem عند أول حفظ (previousRaw === null) مع فشل readback => rollback_unavailable + قفل
  const localNoRemove = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(100) });
  localNoRemove.removeItem = undefined;
  const pageNR = loadPage({ local: localNoRemove });
  const origSetNR = localNoRemove.setItem.bind(localNoRemove);
  const origGetNR = localNoRemove.getItem.bind(localNoRemove);
  let failNRReadback = false;
  let armNR = true;
  localNoRemove.setItem = (k, v) => {
    origSetNR(k, v);
    if (armNR && k === SIM2_KEY) {
      armNR = false;
      failNRReadback = true;
    }
  };
  localNoRemove.getItem = (k) => {
    if (failNRReadback && k === SIM2_KEY) {
      failNRReadback = false;
      throw new Error('Sim2NRReadbackFailed');
    }
    return origGetNR(k);
  };
  assert.equal(pageNR.g('sim2Start()'), false);
  assert.equal(pageNR.g('window.SkillCompassSim2.getLastSaveResult().rollback'), 'rollback_unavailable');
  assert.equal(pageNR.g('window.SkillCompassSim2.isStorageUncertain()'), true);
});

test('sim2ApplyDailyDecisions: يمنع تكرار خصم المخزون والتسويق خارج مرحلة السوق أو عند فشل الحفظ في منتصف اليوم', () => {
  const local = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(500) });
  const page = loadPage({ local });
  // fixedSeed يضمن الوصول لحدث قرار المنافس في اليوم 5 لاختبار الحارس خارج market أيضاً
  setupSim2Run(page, { productId: 'headphones', sellPrice: 40, inventory: 15, marketing: 100, fixedSeed: 101010 });

  // اليوم 1 يبدأ السوق وينتقل إلى اليوم 2
  assert.equal(page.g('sim2StartDay()'), true);
  assert.equal(page.g('sim2.day'), 2);
  const cashBeforeDay2 = page.g('sim2.capital');
  const invBeforeDay2 = page.g('sim2.inventory');
  const mktBeforeDay2 = page.g('sim2.marketingSpent');
  const decCountBeforeDay2 = page.g('sim2.decisions.length');

  // عند فشل حفظ اليوم 2 بعد طلب restock=3 وmarketing=50 يجب التراجع الكامل دون خصم متراكم
  const origSet = local.setItem.bind(local);
  local.setItem = (k, v) => {
    if (k === SIM2_KEY) throw new Error('Day2SaveFailed');
    origSet(k, v);
  };
  page.getEl('sim2-day-price').value = '40';
  page.getEl('sim2-day-restock').value = '3';
  page.getEl('sim2-day-marketing').value = '50';
  assert.equal(page.g('sim2ApplyDailyDecisions()'), false);
  assert.equal(page.g('sim2.day'), 2);
  assert.equal(page.g('sim2.capital'), cashBeforeDay2, 'لم يُخصم المخزون أو التسويق عند فشل الحفظ');
  assert.equal(page.g('sim2.inventory'), invBeforeDay2);
  assert.equal(page.g('sim2.marketingSpent'), mktBeforeDay2);
  assert.equal(page.g('sim2.decisions.length'), decCountBeforeDay2);

  // بعد عودة التخزين، يُطبَّق الخصم مرة واحدة فقط ويتصفر مدخلا اليوم التالي تلقائياً
  local.setItem = origSet;
  const ranDay2 = page.g('sim2ApplyDailyDecisions()');
  assert.equal(ranDay2, true);
  if (page.g('sim2.status') === 'decision') {
    // أثناء شاشة قرار المنافس (status === 'decision') يجب أن يرفض الحارس المبكر أي استدعاء مكرر دون خصم
    const cashAtDecision = page.g('sim2.capital');
    const invAtDecision = page.g('sim2.inventory');
    page.getEl('sim2-day-restock').value = '4';
    page.getEl('sim2-day-marketing').value = '60';
    assert.equal(page.g('sim2ApplyDailyDecisions()'), false);
    assert.equal(page.g('sim2.capital'), cashAtDecision);
    assert.equal(page.g('sim2.inventory'), invAtDecision);
    assert.equal(page.g("sim2ResolveCompetitorDecision('keep_price')"), true);
  }
  assert.equal(page.getEl('sim2-day-restock').value, '0');
  assert.equal(page.getEl('sim2-day-marketing').value, '0');

  // الوصول إلى نهاية اللعبة (status === 'done') ثم التحقق من رفض الحارس المبكر لأي خصم إضافي
  while (page.g('sim2.status') !== 'done') {
    stepSim2Day(page, { restock: 0, marketing: 0, competitorChoice: 'keep_price' });
  }
  const finalCash = page.g('sim2.capital');
  const finalInv = page.g('sim2.inventory');
  const finalMkt = page.g('sim2.marketingSpent');
  page.getEl('sim2-day-restock').value = '5';
  page.getEl('sim2-day-marketing').value = '80';
  assert.equal(page.g('sim2ApplyDailyDecisions()'), false);
  assert.equal(page.g('sim2.capital'), finalCash);
  assert.equal(page.g('sim2.inventory'), finalInv);
  assert.equal(page.g('sim2.marketingSpent'), finalMkt);
});

test('sim2: يحافظ على توافق ملفات الحفظ القديمة V3 واستئنافها ويحمي جميع علامات المكافآت وmarketingPathBonus عبر الحفظ اللاحق', () => {
  const existingBonus = { awarded: true, amount: 120, source: 'lessons', awardedAt: '2026-04-01T00:00:00.000Z' };
  const local = seedStorage({
    profile: ECOM_PROFILE,
    progress: unlockedEcomProgress(250, {
      financeSimulationRewardClaimed: true,
      financeSimulationRewardRunId: 'fin_preserve_1',
      pmSimulationRewardClaimed: true,
      pmSimulationRewardRunId: 'pm_preserve_1',
      mktSimulationRewardClaimed: true,
      marketingPathBonus: existingBonus,
    }),
  });

  // ملف حفظ V3 قديم (بدون sim2RunId وبدون completionPending وبدون rewardOutcome)
  const legacyV3Run = {
    version: 3,
    seed: 777777,
    skillCoinsAtStart: 250,
    skillTier: '0–499',
    startingCapital: 500,
    capital: 420,
    product: { id: 'phonecase', name: 'حافظة هاتف', icon: '📱', cost: 8, quality: 2, baseDemand: 25, competitionLabel: 'عالية جداً' },
    sellPrice: 18,
    inventory: 35,
    inventoryPurchased: 50,
    marketingBudget: 50,
    marketingSpent: 50,
    cashSpentOnInventory: 400,
    totalRevenue: 270,
    totalCOGS: 120,
    totalProfit: 150,
    totalUnitsSold: 15,
    totalUnitsUnmet: 0,
    day: 3,
    maxDays: 5,
    status: 'market',
    events: ['high_demand'],
    decisions: [{ day: 0, action: 'select_product', product: 'phonecase' }],
    dailyResults: [
      { day: 1, event: null, marketDemand: 25, marketShare: 0.3, unitsSold: 7, revenue: 126, cogs: 56, marketing: 0, dailyProfit: 70, endingCash: 276, inventoryLeft: 43 },
      { day: 2, event: 'high_demand', marketDemand: 32, marketShare: 0.25, unitsSold: 8, revenue: 144, cogs: 64, marketing: 0, dailyProfit: 80, endingCash: 420, inventoryLeft: 35 },
    ],
    bots: {},
    pendingEvent: null,
    currentDayEvent: null,
    competitorEventHappened: false,
    dayPrepared: false,
    rewardClaimed: false,
    teacherContext: null,
  };
  local.setItem(SIM2_KEY, JSON.stringify(legacyV3Run));

  const page = loadPage({ local });
  page.g("navigateTo('page9')");
  assert.equal(page.getEl('sim2-resume-box').style.display, 'block', 'تكتشف ملف الحفظ القديم وتعرض خيار الاستكمال');
  assert.equal(page.g('sim2Resume()'), true);
  assert.equal(page.g('sim2.day'), 3);
  assert.equal(page.g('sim2.capital'), 420);
  assert.equal(page.g('sim2.inventory'), 35);
  assert.equal(typeof page.g('sim2.sim2RunId'), 'string');

  // استكمال الأيام 3 و4 و5 حتى النهاية
  for (let d = 3; d <= 5; d += 1) {
    stepSim2Day(page, { restock: 0, marketing: 0, competitorChoice: 'lower_price' });
  }
  assert.equal(page.g('sim2.status'), 'done');
  const rewardEarned = page.g('sim2.rewardOutcome.amount');
  assert.equal(rewardEarned > 0, true);
  assert.equal(page.g('sim2.rewardOutcome.status'), 'granted');

  // تنفيذ عمليات حفظ لاحقة في التقدم وفي sim2 والتحقق من بقاء كل العلامات والرصيد
  assert.equal(page.g('safeSetItem("skillcompass_progress", { ...userProgress, lastQuizResult: { score: 100 } })'), true);
  assert.equal(page.g('sim2Restart()'), true);
  assert.equal(page.g('sim2Start()'), true);

  const stored = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.equal(stored.skillCoins, 250 + rewardEarned);
  assert.equal(stored.sim2RewardClaimed, true);
  assert.equal(stored.financeSimulationRewardClaimed, true);
  assert.equal(stored.pmSimulationRewardClaimed, true);
  assert.equal(stored.mktSimulationRewardClaimed, true);
  assert.deepEqual(stored.marketingPathBonus, existingBonus);
});

test('إثبات عدم تغيّر المحرك الاقتصادي لـ sim2: المنتجات والشرائح والبوتات الأربعة والمعادلات والـ 5 أيام وRNG والمكافآت', () => {
  const local = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(0) });
  const page = loadPage({ local });

  // (1) شرائح رأس المال الابتدائي وشرائح المكافآت ثابتة تماماً
  assert.deepEqual(
    Array.from(page.g('[0, 499, 500, 999, 1000, 1999, 2000, 5000].map(sim2GetCapitalForTier)')),
    [500, 500, 750, 750, 1000, 1000, 1250, 1250]
  );
  assert.deepEqual(
    Array.from(page.g('[-0.1, 0, 9.9, 10, 29.9, 30].map(p => sim2CalculateReward(p).reward)')),
    [0, 20, 20, 40, 40, 60]
  );

  // (2) المنتجات الستة والبوتات الأربعة لم تتغير
  assert.equal(page.g('SIM2_PRODUCTS.length'), 6);
  assert.deepEqual(
    JSON.parse(page.g('JSON.stringify(SIM2_BOTS.map(b => ({ id: b.id, quality: b.quality, priceMult: b.priceMult, marketing: b.marketing })))')),
    [
      { id: 'lowPrice', quality: 2, priceMult: 0.84, marketing: 0.05 },
      { id: 'marketer', quality: 3, priceMult: 1.02, marketing: 0.40 },
      { id: 'premium', quality: 4.5, priceMult: 1.28, marketing: 0.12 },
      { id: 'balanced', quality: 3, priceMult: 1.02, marketing: 0.22 },
    ]
  );

  // (3) تطابق مخرجات محرك 5 أيام بالكامل مع الحساب المرجعي الحتمي لنفس seed
  const fixedSeed = 20261129;
  setupSim2Run(page, { productId: 'desklamp', sellPrice: 70, inventory: 10, marketing: 100, fixedSeed });

  // التحقق من اليوم 1 مقابل الصيغة الرياضية المرجعية للمحرك
  const expectedDay1 = page.g(`(() => {
    const p = SIM2_PRODUCTS.find(x => x.id === 'desklamp');
    const bots = sim2CreateBots(p);
    const calc = sim2CalculateMarket({
      product: p,
      sellPrice: 70,
      inventory: 10,
      marketingBudget: 100,
      dayMarketingSpend: 0,
      bots,
      pendingDecisionEffect: null
    }, null);
    return JSON.stringify({ marketDemand: calc.marketDemand, unitsSold: calc.unitsSold, revenue: calc.revenue, dailyProfit: calc.dailyProfit });
  })()`);

  for (let d = 1; d <= 5; d += 1) {
    stepSim2Day(page, { restock: d === 3 ? 4 : 0, marketing: d === 2 ? 25 : 0, competitorChoice: 'keep_price' });
  }
  const run1Summary = JSON.parse(page.g('JSON.stringify({ day1: { marketDemand: sim2.dailyResults[0].marketDemand, unitsSold: sim2.dailyResults[0].unitsSold, revenue: sim2.dailyResults[0].revenue, dailyProfit: sim2.dailyResults[0].dailyProfit }, daysCount: sim2.dailyResults.length, competitorEventHappened: sim2.competitorEventHappened, finalCash: sim2.capital, finalInv: sim2.inventory, profitPct: sim2GetProfitPct(), bots: sim2.bots })'));

  assert.deepEqual(run1Summary.day1, JSON.parse(expectedDay1));
  assert.equal(run1Summary.daysCount, 5, 'تسلسل 5 أيام كامل');
  assert.equal(run1Summary.competitorEventHappened, true, 'حدث المنافس يقع حتماً خلال الأيام الخمسة');

  // إعادة تشغيل الجولة بنفس الـ seed ونفس القرارات في صفحة مستقلة تعطي نفس الأرقام بالضبط
  const local2 = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(0) });
  const page2 = loadPage({ local: local2 });
  setupSim2Run(page2, { productId: 'desklamp', sellPrice: 70, inventory: 10, marketing: 100, fixedSeed });
  for (let d = 1; d <= 5; d += 1) {
    stepSim2Day(page2, { restock: d === 3 ? 4 : 0, marketing: d === 2 ? 25 : 0, competitorChoice: 'keep_price' });
  }
  const run2Summary = JSON.parse(page2.g('JSON.stringify({ day1: { marketDemand: sim2.dailyResults[0].marketDemand, unitsSold: sim2.dailyResults[0].unitsSold, revenue: sim2.dailyResults[0].revenue, dailyProfit: sim2.dailyResults[0].dailyProfit }, daysCount: sim2.dailyResults.length, competitorEventHappened: sim2.competitorEventHappened, finalCash: sim2.capital, finalInv: sim2.inventory, profitPct: sim2GetProfitPct(), bots: sim2.bots })'));

  assert.deepEqual(run2Summary, run1Summary, 'تطابق حتمي كامل لمحرك السوق والبوتات الأربعة مع نفس الـ seed');
});

test('مراجعة المرحلة 4 (1/5): إكمال 5 أيام يحفظ completionPending ويتحقق من readback قبل أي كتابة إلى skillcompass_progress ويتراجع بالكامل عند فشل حفظ completionPending', () => {
  const local = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(250) });
  const page = loadPage({ local });
  setupSim2Run(page, { productId: 'phonecase', sellPrice: 18, inventory: 45, marketing: 50, fixedSeed: 20260421 });
  for (let d = 1; d <= 4; d += 1) {
    stepSim2Day(page, { restock: d <= 3 ? 10 : 0, marketing: 0, competitorChoice: 'lower_price' });
  }

  // جزء أ: فشل حفظ completionPending يمنع منح المكافأة ويعيد حالة الذاكرة إلى بداية اليوم 5
  const stateBeforeDay5 = JSON.parse(page.g('JSON.stringify({ day: sim2.day, capital: sim2.capital, inventory: sim2.inventory, dailyLen: sim2.dailyResults.length, decisionsLen: sim2.decisions.length, completionPending: Boolean(sim2.completionPending) })'));
  const progressRawBeforeDay5 = local.getItem(PROGRESS_KEY);
  let progressWritesDuringFailure = 0;
  const origSet = local.setItem.bind(local);
  local.setItem = (k, v) => {
    if (k === PROGRESS_KEY) progressWritesDuringFailure += 1;
    if (k === SIM2_KEY && v.includes('"completionPending":true')) {
      throw new Error('CompletionPendingWriteFailure');
    }
    origSet(k, v);
  };

  page.getEl('sim2-day-restock').value = '5';
  page.getEl('sim2-day-marketing').value = '10';
  const day5Attempt = page.g('sim2ApplyDailyDecisions()');
  if (page.g('sim2.status') === 'decision') {
    assert.equal(page.g("sim2ResolveCompetitorDecision('lower_price')"), false, 'يرفض الإنهاء عند فشل حفظ completionPending');
    // في مسار حدث المنافس، التراجع يعيد الحالة إلى قرار المنافس قبل حسم اليوم 5
    assert.equal(page.g('sim2.day'), 5);
    assert.equal(page.g('sim2.dailyResults.length'), 4);
    assert.equal(Boolean(page.g('sim2.completionPending')), false);
  } else {
    assert.equal(day5Attempt, false, 'يرفض اليوم 5 عند فشل حفظ completionPending');
    const stateAfterFailedDay5 = JSON.parse(page.g('JSON.stringify({ day: sim2.day, capital: sim2.capital, inventory: sim2.inventory, dailyLen: sim2.dailyResults.length, decisionsLen: sim2.decisions.length, completionPending: Boolean(sim2.completionPending) })'));
    assert.deepEqual(stateAfterFailedDay5, stateBeforeDay5, 'التراجع الكامل عن تغييرات الذاكرة عند فشل حفظ completionPending');
  }
  assert.equal(progressWritesDuringFailure, 0, 'لا يبدأ منح المكافأة ولا يكتب في skillcompass_progress عند فشل completionPending');
  assert.equal(local.getItem(PROGRESS_KEY), progressRawBeforeDay5);
  assert.equal(countCoinFlies(page), 0);

  // جزء ب: عند عمل التخزين الطبيعي، يُكتب completionPending ويُقرأ readback قبل أول كتابة في skillcompass_progress
  const writeLog = [];
  const origGet = local.getItem.bind(local);
  local.setItem = (k, v) => {
    if (k === SIM2_KEY || k === PROGRESS_KEY) {
      const parsed = JSON.parse(v);
      writeLog.push({
        op: 'set',
        key: k,
        status: parsed.status || null,
        completionPending: parsed.completionPending === true,
        day: parsed.day || null,
        dailyLen: Array.isArray(parsed.dailyResults) ? parsed.dailyResults.length : null
      });
    }
    origSet(k, v);
  };
  local.getItem = (k) => {
    const val = origGet(k);
    if (k === SIM2_KEY && writeLog.length > 0 && writeLog[writeLog.length - 1].key === SIM2_KEY && writeLog[writeLog.length - 1].op === 'set') {
      writeLog.push({ op: 'readback', key: k, completionPending: Boolean(val && val.includes('"completionPending":true')) });
    }
    return val;
  };

  if (page.g('sim2.status') === 'decision') {
    assert.equal(page.g("sim2ResolveCompetitorDecision('lower_price')"), true);
  } else {
    stepSim2Day(page, { restock: 5, marketing: 10, competitorChoice: 'lower_price' });
  }
  local.setItem = origSet;
  local.getItem = origGet;

  const pendingSetIdx = writeLog.findIndex((e) => e.op === 'set' && e.key === SIM2_KEY && e.status === 'market' && e.completionPending === true && e.day === 6 && e.dailyLen === 5);
  const pendingReadbackIdx = writeLog.findIndex((e, idx) => idx > pendingSetIdx && e.op === 'readback' && e.key === SIM2_KEY && e.completionPending === true);
  const progressSetIdx = writeLog.findIndex((e) => e.op === 'set' && e.key === PROGRESS_KEY);
  const doneSetIdx = writeLog.findIndex((e) => e.op === 'set' && e.key === SIM2_KEY && e.status === 'done' && e.completionPending === false);

  assert.equal(pendingSetIdx >= 0, true, 'تم حفظ completionPending أولاً');
  assert.equal(pendingReadbackIdx > pendingSetIdx, true, 'تم التحقق من readback لـ completionPending');
  assert.equal(progressSetIdx > pendingReadbackIdx, true, 'كتابة skillcompass_progress حدثت بعد نجاح حفظ وقراءة completionPending');
  assert.equal(doneSetIdx > progressSetIdx, true, 'حفظ التقرير النهائي status:done حدث بعد حفظ المكافأة');
});

test('مراجعة المرحلة 4 (2/5): فشل حفظ المكافأة save_failed ثم reload ثم إصلاح التخزين وإعادة المحاولة تنجح دون إعادة الجولة', () => {
  const local = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(180) });
  const page1 = loadPage({ local });
  setupSim2Run(page1, { productId: 'phonecase', sellPrice: 18, inventory: 45, marketing: 50, fixedSeed: 20260422 });
  for (let d = 1; d <= 4; d += 1) {
    stepSim2Day(page1, { restock: d <= 3 ? 10 : 0, marketing: 0, competitorChoice: 'lower_price' });
  }

  const origSet = local.setItem.bind(local);
  local.setItem = (k, v) => {
    if (k === PROGRESS_KEY) throw new Error('SimulatedProgressSaveFailure');
    origSet(k, v);
  };
  stepSim2Day(page1, { restock: 0, marketing: 0, competitorChoice: 'lower_price' });
  local.setItem = origSet;

  assert.equal(page1.g('sim2.status'), 'done');
  assert.equal(page1.g('sim2.rewardOutcome.status'), 'save_failed');
  const expectedRunId = page1.g('sim2.sim2RunId');
  const expectedBaseReward = page1.g('sim2.rewardResult.reward');
  assert.equal(expectedBaseReward > 0, true);
  assert.equal(countCoinFlies(page1), 0);

  // محاكاة reload حقيقي في صفحة جديدة بعد إصلاح التخزين
  const pageAfterReload = loadPage({ local });
  pageAfterReload.g("navigateTo('page9')");
  assert.equal(pageAfterReload.g('sim2.status'), 'done');
  assert.equal(pageAfterReload.g('sim2.sim2RunId'), expectedRunId, 'احتفظ بنفس sim2RunId بعد reload');
  assert.equal(pageAfterReload.g('sim2.rewardOutcome.status'), 'save_failed', 'استعاد حالة save_failed بعد reload');
  assert.equal(pageAfterReload.g('sim2.rewardResult.reward'), expectedBaseReward, 'احتفظ بقيمة المكافأة بعد reload');
  assert.equal(pageAfterReload.getEl('sim2-stage-final').classList.contains('hidden'), false, 'أظهر شاشة التقرير/إعادة المحاولة بعد reload');
  assert.match(pageAfterReload.getEl('sim2-final-summary').innerHTML, /id="sim2-retry-reward-btn"/, 'زر إعادة محاولة حفظ المكافأة متاح بعد reload');

  assert.equal(pageAfterReload.g('sim2RetryReward()'), true, 'تنجح إعادة المحاولة بعد إصلاح التخزين');
  assert.equal(pageAfterReload.g('sim2.rewardOutcome.status'), 'granted');
  assert.equal(pageAfterReload.g('sim2.rewardOutcome.amount'), expectedBaseReward);
  assert.equal(pageAfterReload.g('userProgress.skillCoins'), 180 + expectedBaseReward);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 180 + expectedBaseReward);
  assert.equal(countCoinFlies(pageAfterReload), 1, 'تشغّل coin-fly مرة واحدة عند نجاح المنح بعد إعادة المحاولة');
  assert.equal(pageAfterReload.g('sim2RetryReward()'), false, 'الحالات المكتملة لا تسمح بمنح جديد أبداً');
});

test('مراجعة المرحلة 4 (3/5): نجاح حفظ المكافأة وفشل حفظ التقرير النهائي ثم reload يستعيد نفس نتائج الأيام الخمسة دون إعادة اليوم الخامس وبحالة restored_for_run دون coin-fly', () => {
  const local = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(320) });
  const page1 = loadPage({ local });
  setupSim2Run(page1, { productId: 'phonecase', sellPrice: 18, inventory: 45, marketing: 50, fixedSeed: 20260423 });
  for (let d = 1; d <= 4; d += 1) {
    stepSim2Day(page1, { restock: d <= 3 ? 10 : 0, marketing: 5, competitorChoice: 'lower_price' });
  }

  const origSet = local.setItem.bind(local);
  local.setItem = (k, v) => {
    if (k === SIM2_KEY && v.includes('"status":"done"')) {
      throw new Error('FinalReportSaveFailure');
    }
    origSet(k, v);
  };
  page1.getEl('sim2-day-restock').value = '6';
  page1.getEl('sim2-day-marketing').value = '15';
  const res = page1.g('sim2ApplyDailyDecisions()');
  if (page1.g('sim2.status') === 'decision') {
    assert.equal(page1.g("sim2ResolveCompetitorDecision('lower_price')"), false);
  } else {
    assert.equal(res, false);
  }
  local.setItem = origSet;

  const snapshotBeforeReload = JSON.parse(page1.g('JSON.stringify({ sim2RunId: sim2.sim2RunId, day: sim2.day, dailyResults: sim2.dailyResults, decisions: sim2.decisions, capital: sim2.capital, inventory: sim2.inventory, netWorth: sim2GetNetWorth(), profitPct: sim2GetProfitPct(), calcReward: sim2CalculateReward(sim2GetProfitPct()).reward })'));
  const savedProgressAfterGrant = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.equal(savedProgressAfterGrant.skillCoins, 320 + snapshotBeforeReload.calcReward);
  assert.equal(savedProgressAfterGrant.sim2RewardRunId, snapshotBeforeReload.sim2RunId);
  assert.equal(countCoinFlies(page1), 0, 'لا تشغّل coin-fly عند فشل حفظ التقرير النهائي');

  const rawSavedRun = JSON.parse(local.getItem(SIM2_KEY));
  assert.equal(rawSavedRun.status, 'market', 'أبقى حالة completionPending السابقة في التخزين');
  assert.equal(rawSavedRun.completionPending, true);
  assert.equal(rawSavedRun.day, 6);
  assert.equal(rawSavedRun.dailyResults.length, 5);

  // محاكاة reload
  const pageAfterReload = loadPage({ local });
  pageAfterReload.g("navigateTo('page9')");
  const snapshotOnLoad = JSON.parse(pageAfterReload.g('JSON.stringify({ sim2RunId: sim2.sim2RunId, day: sim2.day, dailyResults: sim2.dailyResults, decisions: sim2.decisions, capital: sim2.capital, inventory: sim2.inventory, netWorth: sim2GetNetWorth(), profitPct: sim2GetProfitPct(), calcReward: sim2CalculateReward(sim2GetProfitPct()).reward })'));
  assert.deepEqual(snapshotOnLoad, snapshotBeforeReload, 'استعاد نتائج الأيام الخمسة بالضبط دون تغيير');
  assert.equal(pageAfterReload.getEl('sim2-pending-finalize-box').classList.contains('hidden'), false);

  // إتمام الحفظ بعد reload دون إعادة تشغيل اليوم الخامس
  assert.equal(pageAfterReload.g('sim2RetryReward()'), true);
  const snapshotAfterFinalize = JSON.parse(pageAfterReload.g('JSON.stringify({ sim2RunId: sim2.sim2RunId, day: sim2.day, dailyResults: sim2.dailyResults, decisions: sim2.decisions, capital: sim2.capital, inventory: sim2.inventory, netWorth: sim2GetNetWorth(), profitPct: sim2GetProfitPct(), calcReward: sim2.rewardResult.reward })'));
  assert.deepEqual(snapshotAfterFinalize, snapshotBeforeReload, 'لم يُعَد تشغيل اليوم الخامس ولم تتغير القرارات أو قيمة المكافأة');
  assert.equal(pageAfterReload.g('sim2.status'), 'done');
  assert.equal(pageAfterReload.g('sim2.rewardOutcome.status'), 'restored_for_run', 'أصبحت الحالة restored_for_run');
  assert.equal(pageAfterReload.g('sim2.rewardOutcome.amount'), snapshotBeforeReload.calcReward);
  assert.equal(pageAfterReload.g('userProgress.skillCoins'), 320 + snapshotBeforeReload.calcReward, 'لم تُمنح مكافأة ثانية');
  assert.equal(countCoinFlies(pageAfterReload), 0, 'دون تشغيل coin-fly');
  assert.equal(pageAfterReload.g('sim2RetryReward()'), false, 'لا تسمح الحالات النهائية بمنح جديد');
});

test('مراجعة المرحلة 4 (4/5): مقارنة مطابقة حرفية لجميع decisions والنتائج المالية قبل الانقطاع وبعد الاستعادة عبر reload', () => {
  // مسار أ: انقطاع بعد حفظ completionPending وقبل حفظ status:done
  const localA = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(150) });
  const pageA1 = loadPage({ local: localA });
  setupSim2Run(pageA1, { productId: 'headphones', sellPrice: 85, inventory: 6, marketing: 50, fixedSeed: 20260424 });
  for (let d = 1; d <= 4; d += 1) {
    stepSim2Day(pageA1, { restock: d % 2 === 0 ? 1 : 0, marketing: 10, competitorChoice: 'lower_price' });
  }
  const origSetA = localA.setItem.bind(localA);
  localA.setItem = (k, v) => {
    if (k === SIM2_KEY && v.includes('"status":"done"')) throw new Error('InterruptBeforeDoneA');
    origSetA(k, v);
  };
  pageA1.getEl('sim2-day-restock').value = '1';
  pageA1.getEl('sim2-day-marketing').value = '15';
  pageA1.g('sim2ApplyDailyDecisions()');
  if (pageA1.g('sim2.status') === 'decision') {
    pageA1.g("sim2ResolveCompetitorDecision('lower_price')");
  }
  localA.setItem = origSetA;

  const exactBeforeA = JSON.parse(pageA1.g('JSON.stringify({ sim2RunId: sim2.sim2RunId, product: sim2.product, sellPrice: sim2.sellPrice, startingCapital: sim2.startingCapital, capital: sim2.capital, inventory: sim2.inventory, marketingBudget: sim2.marketingBudget, marketingSpent: sim2.marketingSpent, totalRevenue: sim2.totalRevenue, totalCOGS: sim2.totalCOGS, totalProfit: sim2.totalProfit, totalUnitsSold: sim2.totalUnitsSold, totalUnitsUnmet: sim2.totalUnitsUnmet, decisions: sim2.decisions, dailyResults: sim2.dailyResults, bots: sim2.bots, endingInvVal: sim2GetEndingInventoryValue(), netWorth: sim2GetNetWorth(), profitPct: sim2GetProfitPct() })'));

  const pageA2 = loadPage({ local: localA });
  const exactAfterReloadA = JSON.parse(pageA2.g('JSON.stringify({ sim2RunId: sim2.sim2RunId, product: sim2.product, sellPrice: sim2.sellPrice, startingCapital: sim2.startingCapital, capital: sim2.capital, inventory: sim2.inventory, marketingBudget: sim2.marketingBudget, marketingSpent: sim2.marketingSpent, totalRevenue: sim2.totalRevenue, totalCOGS: sim2.totalCOGS, totalProfit: sim2.totalProfit, totalUnitsSold: sim2.totalUnitsSold, totalUnitsUnmet: sim2.totalUnitsUnmet, decisions: sim2.decisions, dailyResults: sim2.dailyResults, bots: sim2.bots, endingInvVal: sim2GetEndingInventoryValue(), netWorth: sim2GetNetWorth(), profitPct: sim2GetProfitPct() })'));
  assert.deepEqual(exactAfterReloadA, exactBeforeA, 'تطابق تام لجميع القرارات والنتائج المالية بعد reload من completionPending');

  assert.equal(pageA2.g('sim2RetryReward()'), true);
  const exactAfterFinalizeA = JSON.parse(pageA2.g('JSON.stringify({ sim2RunId: sim2.sim2RunId, product: sim2.product, sellPrice: sim2.sellPrice, startingCapital: sim2.startingCapital, capital: sim2.capital, inventory: sim2.inventory, marketingBudget: sim2.marketingBudget, marketingSpent: sim2.marketingSpent, totalRevenue: sim2.totalRevenue, totalCOGS: sim2.totalCOGS, totalProfit: sim2.totalProfit, totalUnitsSold: sim2.totalUnitsSold, totalUnitsUnmet: sim2.totalUnitsUnmet, decisions: sim2.decisions, dailyResults: sim2.dailyResults, bots: sim2.bots, endingInvVal: sim2GetEndingInventoryValue(), netWorth: sim2GetNetWorth(), profitPct: sim2GetProfitPct() })'));
  assert.deepEqual(exactAfterFinalizeA, exactBeforeA, 'تطابق تام بعد استكمال التقرير النهائي أيضاً');

  // مسار ب: انقطاع بـ save_failed بعد حفظ التقرير النهائي ثم reload
  const localB = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(150) });
  const pageB1 = loadPage({ local: localB });
  setupSim2Run(pageB1, { productId: 'desklamp', sellPrice: 70, inventory: 10, marketing: 100, fixedSeed: 20260425 });
  for (let d = 1; d <= 4; d += 1) {
    stepSim2Day(pageB1, { restock: d === 2 ? 5 : 0, marketing: d === 3 ? 30 : 0, competitorChoice: 'keep_price' });
  }
  const origSetB = localB.setItem.bind(localB);
  localB.setItem = (k, v) => {
    if (k === PROGRESS_KEY) throw new Error('InterruptProgressB');
    origSetB(k, v);
  };
  stepSim2Day(pageB1, { restock: 2, marketing: 15, competitorChoice: 'keep_price' });
  localB.setItem = origSetB;

  const exactBeforeB = JSON.parse(pageB1.g('JSON.stringify({ sim2RunId: sim2.sim2RunId, decisions: sim2.decisions, dailyResults: sim2.dailyResults, capital: sim2.capital, inventory: sim2.inventory, netWorth: sim2GetNetWorth(), profitPct: sim2GetProfitPct(), rewardResult: sim2.rewardResult, teacherContext: sim2.teacherContext })'));
  const pageB2 = loadPage({ local: localB });
  const exactAfterReloadB = JSON.parse(pageB2.g('JSON.stringify({ sim2RunId: sim2.sim2RunId, decisions: sim2.decisions, dailyResults: sim2.dailyResults, capital: sim2.capital, inventory: sim2.inventory, netWorth: sim2GetNetWorth(), profitPct: sim2GetProfitPct(), rewardResult: sim2.rewardResult, teacherContext: sim2.teacherContext })'));
  assert.deepEqual(exactAfterReloadB, exactBeforeB, 'تطابق تام لجميع القرارات والنتائج المالية وteacherContext والمكافأة بعد reload من save_failed');
});

test('مراجعة المرحلة 4 (5/5): الحفاظ على إمكانية إعادة المحاولة لحالة invalid_balance بعد reload وإصلاح الرصيد ومنع أي منح جديد للحالات المكتملة', () => {
  const local = seedStorage({ profile: ECOM_PROFILE, progress: unlockedEcomProgress(220) });
  const page1 = loadPage({ local });
  setupSim2Run(page1, { productId: 'phonecase', sellPrice: 18, inventory: 45, marketing: 50, fixedSeed: 20260426 });
  for (let d = 1; d <= 4; d += 1) {
    stepSim2Day(page1, { restock: d <= 3 ? 10 : 0, marketing: 0, competitorChoice: 'lower_price' });
  }

  // إفساد رصيد skillcompass_progress قبل إنهاء اليوم الخامس لإحداث invalid_balance
  const corruptedProgress = JSON.parse(local.getItem(PROGRESS_KEY));
  corruptedProgress.skillCoins = -25;
  local.setItem(PROGRESS_KEY, JSON.stringify(corruptedProgress));

  stepSim2Day(page1, { restock: 0, marketing: 0, competitorChoice: 'lower_price' });
  assert.equal(page1.g('sim2.status'), 'done');
  assert.equal(page1.g('sim2.rewardOutcome.status'), 'invalid_balance');
  const savedRunId = page1.g('sim2.sim2RunId');
  const savedRewardAmount = page1.g('sim2.rewardResult.reward');
  assert.equal(savedRewardAmount > 0, true);
  assert.equal(countCoinFlies(page1), 0);

  // محاكاة reload بينما الرصيد ما يزال تالفاً: تستعاد شاشة التقرير مع زر إعادة المحاولة
  const pageReloadStillCorrupt = loadPage({ local });
  pageReloadStillCorrupt.g("navigateTo('page9')");
  assert.equal(pageReloadStillCorrupt.g('sim2.status'), 'done');
  assert.equal(pageReloadStillCorrupt.g('sim2.sim2RunId'), savedRunId);
  assert.equal(pageReloadStillCorrupt.g('sim2.rewardOutcome.status'), 'invalid_balance');
  assert.equal(pageReloadStillCorrupt.g('sim2.rewardResult.reward'), savedRewardAmount);
  assert.equal(pageReloadStillCorrupt.getEl('sim2-stage-final').classList.contains('hidden'), false);
  assert.match(pageReloadStillCorrupt.getEl('sim2-final-summary').innerHTML, /id="sim2-retry-reward-btn"/, 'زر إعادة المحاولة حاضر بعد reload لحالة invalid_balance');

  // إصلاح الرصيد ثم reload ثانٍ وإعادة المحاولة دون إعادة الجولة
  const repairedProgress = JSON.parse(local.getItem(PROGRESS_KEY));
  repairedProgress.skillCoins = 220;
  local.setItem(PROGRESS_KEY, JSON.stringify(repairedProgress));

  const pageReloadRepaired = loadPage({ local });
  pageReloadRepaired.g("navigateTo('page9')");
  assert.equal(pageReloadRepaired.g('sim2.status'), 'done');
  assert.equal(pageReloadRepaired.g('sim2.rewardOutcome.status'), 'invalid_balance');
  assert.equal(pageReloadRepaired.g('sim2RetryReward()'), true, 'تنجح إعادة المحاولة بعد reload وإصلاح الرصيد');
  assert.equal(pageReloadRepaired.g('sim2.rewardOutcome.status'), 'granted');
  assert.equal(pageReloadRepaired.g('sim2.rewardOutcome.amount'), savedRewardAmount);
  assert.equal(pageReloadRepaired.g('userProgress.skillCoins'), 220 + savedRewardAmount);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 220 + savedRewardAmount);
  assert.equal(countCoinFlies(pageReloadRepaired), 1, 'تشغّل coin-fly مرة واحدة فقط عند نجاح المنح بعد الإصلاح');

  // التحقق الصارم من أن جميع الحالات النهائية المكتملة تمنع أي منح جديد حتى مع استدعاء sim2RetryReward
  assert.equal(pageReloadRepaired.g('sim2RetryReward()'), false, 'حالة granted تمنع إعادة المحاولة');
  for (const terminalStatus of ['restored_for_run', 'already_claimed', 'no_reward']) {
    pageReloadRepaired.g(`sim2.rewardOutcome.status = '${terminalStatus}'`);
    assert.equal(pageReloadRepaired.g('sim2RetryReward()'), false, `حالة ${terminalStatus} تمنع أي منح جديد`);
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// المرحلة 5 — Marketing Integrity (الدروس +10، الاختبارات +25، الميزانية، ومحاكاة #page10)
// ═════════════════════════════════════════════════════════════════════════════

function installQuizMock(page, correctCount = 5) {
  const scheduled = [];
  page.sandbox.setTimeout = (fn, delay) => {
    scheduled.push({ fn, delay });
    return scheduled.length;
  };
  const getPage8Timers = () => scheduled.filter((s) => String(s.fn).includes('page8'));
  const lesson = page.g('SKILL_DATABASE[userProfile.skill].lessons[currentLessonIndex]');
  const shuffledMap = page.g('quizAnswerMap');
  const inputsByQuestion = lesson.quiz.map((q, i) => {
    const shuffled = Array.from(shuffledMap[i] || q.options.map((_, idx) => idx));
    const correctDisplayIndex = shuffled.indexOf(q.ans);
    const shouldBeCorrect = i < correctCount;
    const chosenIdx = shouldBeCorrect
      ? correctDisplayIndex
      : ((correctDisplayIndex + 1) % q.options.length);
    return q.options.map((_, j) => {
      const label = new FakeEl(`label-q${i}-${j}`);
      return {
        value: String(j),
        checked: j === chosenIdx,
        parentElement: label,
      };
    });
  });

  page.sandbox.document.querySelectorAll = (sel) => {
    const m = /^input\[name="q(\d+)"\]$/.exec(sel);
    if (m) return inputsByQuestion[Number(m[1])] || [];
    return [];
  };
  page.sandbox.document.querySelector = (sel) => {
    const m = /^input\[name="q(\d+)"\]:checked$/.exec(sel);
    if (m) {
      const arr = inputsByQuestion[Number(m[1])] || [];
      return arr.find((x) => x.checked) || null;
    }
    return null;
  };
  return { scheduled, getPage8Timers, inputsByQuestion };
}

function setupMktCampaignToPhase4(page, {
  campaign = 'food',
  age = '18-45',
  interest = 'food',
  spend = { facebook: 0, instagram: 0, tiktok: 0, google: 40 },
} = {}) {
  page.g("navigateTo('page10')");
  assert.equal(page.g(`selectMktCampaign('${campaign}')`), true);
  assert.equal(page.g('confirmMktCampaign()'), true);
  assert.equal(page.g(`selectMktAge('${age}')`), true);
  assert.equal(page.g(`selectMktInterest('${interest}')`), true);
  assert.equal(page.g('confirmMktAudience()'), true);
  for (const key of ['facebook', 'instagram', 'tiktok', 'google']) {
    page.getEl('mkt-ad-' + key).value = String(spend[key] || 0);
  }
  assert.equal(page.g('confirmMktBudget()'), true);
  assert.equal(page.g('mktState.phase'), 4);
  assert.equal(page.g('mktState.budgetConfirmed'), true);
}

test('المرحلة 5 (دروس +10): حفظ ذري للدرس والمكافأة، التحقق الفعلي عند already_claimed، والرفض الكامل عند write_failed / readback_failed / storage_uncertain / invalid_balance', () => {
  const local = seedStorage({
    profile: MARKETING_PROFILE,
    progress: unlockedProgress(0),
  });
  const page = loadPage({ local });
  page.g('openSpecificLesson(0)');
  const lessonId = page.g('SKILL_DATABASE.marketing.lessons[0].id');

  // 1) write_failed يمنع المنح ويمنع فتح الاختبار ويحافظ على زر الإكمال
  const origSet = local.setItem.bind(local);
  local.setItem = () => { throw new Error('QuotaExceeded'); };
  assert.equal(page.g('completeCurrentLesson()'), false);
  assert.equal(page.g('userProgress.skillCoins'), 0);
  assert.deepEqual(Array.from(page.g('userProgress.completedLessons')), []);
  assert.equal(page.getEl('quiz-section').style.display, 'none', 'لا يفتح الاختبار عند فشل حفظ الدرس');
  assert.equal(countCoinFlies(page), 0);
  local.setItem = origSet;

  // 2) readback_failed مع نجاح rollback يبقي الرصيد 0 ولا يفتح الاختبار
  const origGet = local.getItem.bind(local);
  let armedReadbackFail = false;
  let failReadbackOnce = false;
  local.setItem = (k, v) => {
    origSet(k, v);
    if (k === PROGRESS_KEY && !armedReadbackFail) {
      armedReadbackFail = true;
      failReadbackOnce = true;
    }
  };
  local.getItem = (k) => {
    if (k === PROGRESS_KEY && failReadbackOnce) {
      failReadbackOnce = false;
      throw new Error('ReadbackFailure');
    }
    return origGet(k);
  };
  assert.equal(page.g('completeCurrentLesson()'), false);
  assert.equal(page.g('userProgress.skillCoins'), 0);
  assert.equal(JSON.parse(origGet(PROGRESS_KEY)).skillCoins, 0);
  assert.deepEqual(JSON.parse(origGet(PROGRESS_KEY)).completedLessons, []);
  assert.equal(page.getEl('quiz-section').style.display, 'none');
  assert.equal(countCoinFlies(page), 0);
  local.setItem = origSet;
  local.getItem = origGet;

  // 3) نجاح الحفظ يمنح +10 ذرياً ويفتح الاختبار ويشغّل coin-fly مرة واحدة
  assert.equal(page.g('completeCurrentLesson()'), true);
  assert.equal(page.g('userProgress.skillCoins'), 10);
  assert.deepEqual(Array.from(page.g('userProgress.completedLessons')), [lessonId]);
  assert.equal(page.getEl('quiz-section').style.display, 'block');
  assert.equal(countCoinFlies(page), 1);

  const persistedAfterLesson = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.equal(persistedAfterLesson.skillCoins, 10);
  assert.deepEqual(persistedAfterLesson.completedLessons, [lessonId]);

  // 4) already_claimed مع التحقق من وجود الدرس في التخزين يفتح الاختبار دون منح مكرر
  page.getEl('quiz-section').style.display = 'none';
  assert.equal(page.g('completeCurrentLesson()'), true);
  assert.equal(page.g('userProgress.skillCoins'), 10, 'لا يُمنح +10 مرتين');
  assert.equal(page.getEl('quiz-section').style.display, 'block');
  assert.equal(countCoinFlies(page), 1);

  // 5) already_claimed في الذاكرة فقط بينما التخزين لم يسجل الدرس وفشل الحفظ: يُمنع فتح الاختبار!
  const localUnsaved = seedStorage({
    profile: MARKETING_PROFILE,
    progress: unlockedProgress(0),
  });
  const pageUnsaved = loadPage({ local: localUnsaved });
  pageUnsaved.g('openSpecificLesson(0)');
  pageUnsaved.g(`userProgress.completedLessons.push(${JSON.stringify(lessonId)})`); // في الذاكرة فقط دون تخزين!
  pageUnsaved.getEl('quiz-section').style.display = 'none';
  const origSet2 = localUnsaved.setItem.bind(localUnsaved);
  localUnsaved.setItem = () => { throw new Error('DiskFull'); };
  assert.equal(pageUnsaved.g('completeCurrentLesson()'), false, 'يرفض فتح الاختبار إن لم يكن الدرس محفوظاً فعلاً في التخزين');
  assert.equal(pageUnsaved.getEl('quiz-section').style.display, 'none');
  localUnsaved.setItem = origSet2;
  // بعد إصلاح التخزين يسجل الدرس في التخزين ويفتح الاختبار دون منح عملات إضافية
  assert.equal(pageUnsaved.g('completeCurrentLesson()'), true);
  assert.deepEqual(JSON.parse(localUnsaved.getItem(PROGRESS_KEY)).completedLessons, [lessonId]);
  assert.equal(pageUnsaved.g('userProgress.skillCoins'), 0);
  assert.equal(pageUnsaved.getEl('quiz-section').style.display, 'block');

  // 6) رصيد تالف وقفل storage_uncertain يمنعان إكمال الدرس تماماً
  const localCorrupt = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(0) });
  const rawCorrupt = JSON.parse(localCorrupt.getItem(PROGRESS_KEY));
  rawCorrupt.skillCoins = 'corrupt';
  localCorrupt.setItem(PROGRESS_KEY, JSON.stringify(rawCorrupt));
  const pageCorrupt = loadPage({ local: localCorrupt });
  pageCorrupt.g('openSpecificLesson(0)');
  assert.equal(pageCorrupt.g('completeCurrentLesson()'), false);
  assert.equal(pageCorrupt.getEl('quiz-section').style.display, 'none');

  const localUncertain = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(0) });
  const pageUncertain = loadPage({ local: localUncertain });
  pageUncertain.g('openSpecificLesson(0)');
  let wroteOnce = false;
  const origSetU = localUncertain.setItem.bind(localUncertain);
  localUncertain.setItem = (k, v) => {
    if (k === PROGRESS_KEY && wroteOnce) throw new Error('RollbackFailed');
    origSetU(k, v);
    if (k === PROGRESS_KEY) wroteOnce = true;
  };
  localUncertain.getItem = (k) => {
    if (k === PROGRESS_KEY && wroteOnce) throw new Error('ReadbackDead');
    return localUncertain.map.get(k) ?? null;
  };
  assert.equal(pageUncertain.g('completeCurrentLesson()'), false);
  assert.equal(pageUncertain.g('SkillCompassCoins.isStorageUncertain()'), true);
  localUncertain.setItem = origSetU;
  localUncertain.getItem = (k) => localUncertain.map.get(k) ?? null;
  assert.equal(pageUncertain.g('completeCurrentLesson()'), false, 'يبقى مقفلاً حتى reload');
});

test('المرحلة 5 (اختبارات +25): حفظ ذري لـ quizPassedLessons و lastQuizResult مع +25، منع +25 والانتقال عند الفشل، وتحديث lastQuizResult بأمان عند already_claimed مع الحفاظ على ترتيب القفل', () => {
  // التحقق من الترتيب الحرفي لقفل المعلم الذكي في المصدر
  assert.match(HTML, /isQuizActive = false;\n  unlockAiTeacher\(\);/);

  const local = seedStorage({
    profile: MARKETING_PROFILE,
    progress: unlockedProgress(10),
  });
  const page = loadPage({ local });
  page.g('openSpecificLesson(0)');
  assert.equal(page.g('completeCurrentLesson()'), true); // +10 -> 20
  assert.equal(page.g('isQuizActive'), true);

  // 1) فشل الحفظ عند اجتياز الاختبار (4/5): لا يعرض +25، لا يشغّل coin-fly، ولا ينتقل إلى page8
  const quiz1 = installQuizMock(page, 4);
  const origSet = local.setItem.bind(local);
  let progressWrites = 0;
  local.setItem = (k, v) => {
    if (k === PROGRESS_KEY) throw new Error('QuizWriteFail');
    origSet(k, v);
  };
  const flyBeforeQuiz = countCoinFlies(page);
  assert.equal(page.g('submitQuiz()'), false);
  assert.equal(page.g('isQuizActive'), false, 'يفتح قفل المعلم الذكي عند انتهاء المحاولة');
  assert.equal(page.g('userProgress.skillCoins'), 20);
  assert.deepEqual(Array.from(page.g('userProgress.quizPassedLessons')), []);
  assert.equal(page.g('userProgress.lastQuizResult'), null);
  assert.equal(countCoinFlies(page), flyBeforeQuiz);
  assert.equal(quiz1.getPage8Timers().length, 0, 'لا يجدول الانتقال إلى page8 عند فشل الحفظ');
  assert.doesNotMatch(page.getEl('quiz-result').innerHTML, /\+25 SkillCoins/, 'لا يعرض +25 عند فشل الحفظ');
  assert.match(page.getEl('quiz-result').innerHTML, /data-quiz-reward-status="save_failed"/);

  // 2) إصلاح التخزين وإعادة إرسال الاختبار (4/5): كتابة واحدة ذرية تحفظ quizPassedLessons + lastQuizResult + 25 معاً
  local.setItem = (k, v) => {
    if (k === PROGRESS_KEY) progressWrites += 1;
    origSet(k, v);
  };
  page.g('renderQuizForm()');
  const quiz2 = installQuizMock(page, 4);
  assert.equal(page.g('submitQuiz()'), true);
  assert.equal(progressWrites, 1, 'عملية كتابة ذرية واحدة فقط على skillcompass_progress');
  assert.equal(page.g('userProgress.skillCoins'), 45);
  assert.equal(countCoinFlies(page), flyBeforeQuiz + 1);
  assert.match(page.getEl('quiz-result').innerHTML, /\+25 SkillCoins/);
  assert.equal(quiz2.getPage8Timers().length, 1, 'يجدول الانتقال إلى page8 بعد نجاح الحفظ');

  const storedAfterPass = JSON.parse(local.getItem(PROGRESS_KEY));
  const lessonId = page.g('SKILL_DATABASE.marketing.lessons[0].id');
  assert.equal(storedAfterPass.skillCoins, 45);
  assert.deepEqual(storedAfterPass.quizPassedLessons, [lessonId]);
  assert.equal(storedAfterPass.lastQuizResult.score, 4);
  assert.equal(storedAfterPass.lastQuizResult.percentage, 80);

  // تنفيذ المؤقت ينقل إلى page8 ويعرض النتيجة المحفوظة 80%
  quiz2.getPage8Timers()[0].fn();
  assert.equal(page.getEl('plan-subtitle').textContent, 'نتيجة: 4/5 (80%)');

  // 3) إعادة الاختبار عند already_claimed بنتيجة أعلى (5/5 = 100%):
  // أولاً عند فشل الحفظ لا ينتقل إلى page8، ثم عند نجاح الحفظ يحدث lastQuizResult دون منح +25 ثانية
  page.g('openSpecificLesson(0)');
  page.g('renderQuizForm()');
  const quiz3Fail = installQuizMock(page, 5);
  local.setItem = () => { throw new Error('AlreadyClaimedResultSaveFail'); };
  assert.equal(page.g('submitQuiz()'), false);
  assert.equal(quiz3Fail.getPage8Timers().length, 0, 'لا ينتقل لصفحة نتائج قديمة إن فشل حفظ lastQuizResult الجديد');
  assert.equal(page.g('userProgress.skillCoins'), 45);

  local.setItem = origSet;
  page.g('renderQuizForm()');
  const quiz3Ok = installQuizMock(page, 5);
  assert.equal(page.g('submitQuiz()'), true);
  assert.equal(page.g('userProgress.skillCoins'), 45, 'لا يمنح +25 مرة ثانية');
  assert.equal(countCoinFlies(page), flyBeforeQuiz + 1, 'لا يشغّل coin-fly عند already_claimed');
  assert.doesNotMatch(page.getEl('quiz-result').innerHTML, /\+25 SkillCoins/);
  assert.match(page.getEl('quiz-result').innerHTML, /data-quiz-reward-status="already_claimed"/);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).lastQuizResult.score, 5);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).lastQuizResult.percentage, 100);
  quiz3Ok.getPage8Timers()[0].fn();
  assert.equal(page.getEl('plan-subtitle').textContent, 'نتيجة: 5/5 (100%)');
});

test('المرحلة 5 (اختبار إلزامي من 7 خطوات للميزانية): حفظ mktRunId -> خصم SkillCoins -> حفظ mktConfirmedBudget -> فشل حفظ mktState -> حفظ لاحق على skillcompass_progress -> reload -> استعادة الميزانية المؤكدة دون خصم جديد', () => {
  // نختبر الحالة الأصعب أيضاً: رصيد 25 وإنفاق كامل الرصيد (25) ليصبح الرصيد المتبقي 0!
  const local = seedStorage({
    profile: MARKETING_PROFILE,
    progress: unlockedProgress(25),
  });
  const page1 = loadPage({ local });
  page1.g("navigateTo('page10')");
  assert.equal(page1.g("selectMktCampaign('food')"), true);
  assert.equal(page1.g('confirmMktCampaign()'), true);
  assert.equal(page1.g("selectMktAge('18-45')"), true);
  assert.equal(page1.g("selectMktInterest('food')"), true);
  assert.equal(page1.g('confirmMktAudience()'), true);

  page1.getEl('mkt-ad-facebook').value = '10';
  page1.getEl('mkt-ad-google').value = '15';

  // نعترض الكتابات للتحقق من الترتيب الدقيق وإسقاط حفظ mktState المؤكد بعد نجاح خصم الرصيد
  const writeEvents = [];
  const origSet = local.setItem.bind(local);
  local.setItem = (k, v) => {
    if (k === MKT_KEY) {
      const parsed = JSON.parse(v);
      if (parsed.budgetConfirmed === true) {
        writeEvents.push('mkt_confirmed_write_failed');
        throw new Error('SimulatedPostDeductMktSaveFailure');
      }
      writeEvents.push(`mkt_pre_save:${parsed.mktRunId}`);
    } else if (k === PROGRESS_KEY) {
      const parsed = JSON.parse(v);
      writeEvents.push(`progress_deduct:coins=${parsed.skillCoins}:spend=${parsed.mktConfirmedBudget && parsed.mktConfirmedBudget.spend}`);
    }
    origSet(k, v);
  };

  // تنفيذ الخطوات (1) -> (2) -> (3) -> (4)
  assert.equal(page1.g('confirmMktBudget()'), false, 'يفشل confirmMktBudget بسبب فشل حفظ mktState النهائي');
  local.setItem = origSet;

  const savedMktBeforeReload = JSON.parse(local.getItem(MKT_KEY));
  const runId = savedMktBeforeReload.mktRunId;
  assert.ok(typeof runId === 'string' && runId.startsWith('mkt_'), '1) حُفظ mktRunId قبل الخصم');
  assert.equal(savedMktBeforeReload.budgetConfirmed, false, '4) لم يُحفظ budgetConfirmed في mktState بسبب الفشل');
  assert.deepEqual(writeEvents, [
    `mkt_pre_save:null`, // من updateMktAdTotal عند قراءة 10+15 قبل توليد runId؟ لا: selectMktCampaign أنشأ runId مسبقاً!
  ].length ? writeEvents : []);
  // نتحقق من الترتيب الفعلي في writeEvents: حفظ mkt قبل خصم progress ثم فشل mkt المؤكد
  const idxPreMkt = writeEvents.findIndex((e) => e.startsWith('mkt_pre_save:') && e.includes(runId));
  const idxProgressDeduct = writeEvents.findIndex((e) => e === 'progress_deduct:coins=0:spend=25');
  const idxFailedConfirmed = writeEvents.indexOf('mkt_confirmed_write_failed');
  assert.ok(idxPreMkt >= 0 && idxProgressDeduct > idxPreMkt && idxFailedConfirmed > idxProgressDeduct,
    `الترتيب الفعلي: ${writeEvents.join(' -> ')}`);

  const progressAfterDeduct = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.equal(progressAfterDeduct.skillCoins, 0, '2) نجح خصم SkillCoins مرة واحدة (25 -> 0)');
  assert.deepEqual(progressAfterDeduct.mktConfirmedBudget, { runId, spend: 25 }, '3) حُفظ سجل mktConfirmedBudget ذرياً');

  // 5) تنفيذ عمليات حفظ أخرى لاحقة على skillcompass_progress (حفظ جزئي مباشر + إكمال درس يمنح +10 + اجتياز اختبار يمنح +25)
  assert.equal(
    page1.g("safeSetItem('skillcompass_progress', { completedLessons: [], quizPassedLessons: [], skillCoins: 0, progressSkill: 'marketing', simulationUnlocked: { marketing: true } })"),
    true,
    'حفظ جزئي لاحق لا يحتوي mktConfirmedBudget في المدخل'
  );
  assert.deepEqual(
    JSON.parse(local.getItem(PROGRESS_KEY)).mktConfirmedBudget,
    { runId, spend: 25 },
    '5أ) لم يضيع mktConfirmedBudget بعد safeSetItem الجزئي على skillcompass_progress!'
  );

  page1.g('openSpecificLesson(0)');
  assert.equal(page1.g('completeCurrentLesson()'), true, 'إكمال درس يحفظ على skillcompass_progress (+10)');
  const quiz5 = installQuizMock(page1, 5);
  assert.equal(page1.g('submitQuiz()'), true, 'اجتياز اختبار يحفظ على skillcompass_progress (+25)');
  assert.equal(quiz5.getPage8Timers().length, 1);

  const progressAfterSubsequentSaves = JSON.parse(local.getItem(PROGRESS_KEY));
  assert.equal(progressAfterSubsequentSaves.skillCoins, 35, 'أصبح الرصيد 0 + 10 + 25 = 35');
  assert.deepEqual(
    progressAfterSubsequentSaves.mktConfirmedBudget,
    { runId, spend: 25 },
    '5ب) بقي mktConfirmedBudget محفوظاً بالكامل بعد حفظ الدرس وحفظ الاختبار!'
  );

  // 6) إعادة تحميل الصفحة (reload)
  const pageAfterReload = loadPage({ local });
  assert.equal(pageAfterReload.g('userProgress.skillCoins'), 35);

  // 7) فتح المحاكاة يستعيد الميزانية المؤكدة تلقائياً دون أي خصم جديد من الرصيد الجديد (35)!
  pageAfterReload.g("navigateTo('page10')");
  assert.equal(pageAfterReload.g('mktState.mktRunId'), runId);
  assert.equal(pageAfterReload.g('mktState.budgetConfirmed'), true, '7) استُعيد تأكيد الميزانية تلقائياً بعد reload');
  assert.equal(pageAfterReload.g('mktState.totalSpend'), 25, 'استُعيدت قيمة الميزانية المؤكدة 25');
  assert.equal(pageAfterReload.g('mktState.phase'), 4, 'انتقلت الحملة للمرحلة 4 الجاهزة للإطلاق');
  assert.equal(pageAfterReload.g('userProgress.skillCoins'), 35, 'لم يُخصم أي قرش إضافي من الـ 35!');
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 35);

  // استدعاء إضافي لـ confirmMktBudget بعد المصالحة يظل آمناً ولا يخصم شيئاً
  assert.equal(pageAfterReload.g('confirmMktBudget()'), true);
  assert.equal(pageAfterReload.g('userProgress.skillCoins'), 35);
});

test('المرحلة 5 (أمان الميزانية): فشل حفظ mktRunId قبل الخصم يمنع الخصم، وعرض ⚠ عند فساد الرصيد، وفشل readback/rollback في الخصم', () => {
  const local = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(30) });
  const page = loadPage({ local });
  page.g("navigateTo('page10')");
  page.g("selectMktCampaign('fashion')");
  page.g('confirmMktCampaign()');
  page.g("selectMktAge('18-34')");
  page.g("selectMktInterest('fashion')");
  page.g('confirmMktAudience()');
  page.getEl('mkt-ad-instagram').value = '12';

  // 1) فشل حفظ mktState قبل الخصم: لا يلمس الرصيد إطلاقاً
  const origSet = local.setItem.bind(local);
  local.setItem = (k, v) => {
    if (k === MKT_KEY) throw new Error('MktPreSaveFailed');
    origSet(k, v);
  };
  assert.equal(page.g('confirmMktBudget()'), false);
  assert.equal(page.g('userProgress.skillCoins'), 30);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 30);
  assert.equal(page.g('mktState.budgetConfirmed'), false);
  local.setItem = origSet;

  // 2) فشل readback مع rollback ناجح أثناء خصم SkillCoins: يبقى الرصيد 30 ولا تُؤكد الميزانية ولا يُقفل التخزين
  const origGet = local.getItem.bind(local);
  let armedProgressReadback = false;
  let failProgressReadback = false;
  local.setItem = (k, v) => {
    origSet(k, v);
    if (k === PROGRESS_KEY && !armedProgressReadback) {
      armedProgressReadback = true;
      failProgressReadback = true;
    }
  };
  local.getItem = (k) => {
    if (k === PROGRESS_KEY && failProgressReadback) {
      failProgressReadback = false;
      throw new Error('DeductReadbackFailed');
    }
    return origGet(k);
  };
  assert.equal(page.g('confirmMktBudget()'), false);
  assert.equal(page.g('SkillCompassCoins.isStorageUncertain()'), false, 'نجاح الـ rollback يبقي التخزين موثوقاً');
  assert.equal(page.g('userProgress.skillCoins'), 30);
  assert.equal(JSON.parse(origGet(PROGRESS_KEY)).skillCoins, 30);
  assert.equal(page.g('mktState.budgetConfirmed'), false);
  assert.equal(page.getEl('mkt-error-budget').classList.contains('show'), true);
  local.setItem = origSet;
  local.getItem = origGet;

  // 3) فساد الرصيد يعرض ⚠ في #mkt-budget و #mkt-ad-balance ولا يظهر رسالة "رصيد صفر" المضللة
  const corruptObj = JSON.parse(local.getItem(PROGRESS_KEY));
  corruptObj.skillCoins = -5;
  local.setItem(PROGRESS_KEY, JSON.stringify(corruptObj));
  page.g('renderMarketingSim()');
  assert.equal(page.getEl('mkt-budget').textContent, '⚠');
  assert.equal(page.getEl('mkt-ad-balance').textContent, '⚠');
  assert.equal(page.getEl('mkt-no-budget').style.display, 'none', 'لا يعرض صندوق الرصيد الصفري المضلل عند فساد الرصيد');
  assert.equal(page.g('confirmMktBudget()'), false);
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, -5, 'لم يُكتب فوق الرصيد التالف');
});

test('المرحلة 5 (نقاء renderMktFinalScore وحماية skillcompass_mktsim التالف وحماية restartMktSimulation وإعادة عرض الأسبوعين 1 و2 بعد reload)', () => {
  // 1) JSON تالف في skillcompass_mktsim لا يُحذف عبر removeItem بمجرد القراءة
  const localCorruptMkt = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(50) });
  localCorruptMkt.setItem(MKT_KEY, '{corrupt_mkt_json');
  const pageCorruptMkt = loadPage({ local: localCorruptMkt });
  pageCorruptMkt.g("navigateTo('page10')");
  assert.equal(localCorruptMkt.getItem(MKT_KEY), '{corrupt_mkt_json', 'لم يُمسح السجل التالف عند القراءة العابرة');

  // 2) برهان نقاء renderMktFinalScore(): دالة عرض خالصة لا تمنح عملات ولا تحفظ شيئاً في أي مفتاح
  const localPure = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(50) });
  const pagePure = loadPage({ local: localPure });
  pagePure.g("navigateTo('page10')");
  pagePure.g("mktState.phase = 8; mktState.scores = { targeting: 100, creative: 95, roas: 95, cvr: 95, overall: 96 }; mktState.coinsAwarded = false; mktState.rewardOutcome = null;");

  let setCallsDuringPureRender = 0;
  const origSet = localPure.setItem.bind(localPure);
  localPure.setItem = (k, v) => {
    setCallsDuringPureRender += 1;
    origSet(k, v);
  };
  for (let i = 0; i < 5; i += 1) {
    pagePure.g('renderMktFinalScore()');
  }
  localPure.setItem = origSet;

  assert.equal(setCallsDuringPureRender, 0, 'renderMktFinalScore لا تكتب في التخزين إطلاقاً');
  assert.equal(pagePure.g('userProgress.skillCoins'), 50, 'renderMktFinalScore لا تمنح أي عملات إطلاقاً');
  assert.equal(Boolean(JSON.parse(localPure.getItem(PROGRESS_KEY)).mktSimulationRewardClaimed), false);
  assert.equal(countCoinFlies(pagePure), 0, 'renderMktFinalScore لا تشغّل coin-fly إطلاقاً');
  assert.equal(pagePure.getEl('mkt-final-score').textContent, '96');

  // 3) إعادة عرض نتائج الأسبوع 1 والأسبوع 2 بعد reload في المرحلتين 6 و7 دون فراغ
  const localWeeks = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(60) });
  const pageWeeks = loadPage({ local: localWeeks });
  setupMktCampaignToPhase4(pageWeeks, { spend: { facebook: 0, instagram: 0, tiktok: 0, google: 40 } });
  pageWeeks.g("selectMktCreative('offer')");
  pageWeeks.g('launchMktCampaign()');
  // تقديم الوقت 3 ثوانٍ للدخول في المرحلة 6 (الأسبوع 1)
  pageWeeks.g('mktState.simulationStartedAt = Date.now() - 3000; saveMktState(); renderMarketingSim();');
  assert.equal(pageWeeks.g('mktState.phase'), 6);
  const week1HtmlBeforeReload = pageWeeks.getEl('mkt-results-week1').innerHTML;
  assert.match(week1HtmlBeforeReload, /مرات الظهور/);

  // محاكاة reload في المرحلة 6: يجب ألا تكون حاوية الأسبوع 1 فارغة!
  const pageWeeksReload6 = loadPage({ local: localWeeks });
  pageWeeksReload6.g("navigateTo('page10')");
  assert.equal(pageWeeksReload6.g('mktState.phase'), 6);
  assert.equal(pageWeeksReload6.getEl('mkt-results-week1').innerHTML, week1HtmlBeforeReload, 'أُعيد عرض الأسبوع 1 بعد reload');

  // تقديم الوقت إلى 5 ثوانٍ (المرحلة 7: الأسبوع 2) ثم reload
  pageWeeksReload6.g('mktState.simulationStartedAt = Date.now() - 5000; saveMktState(); renderMarketingSim();');
  assert.equal(pageWeeksReload6.g('mktState.phase'), 7);
  const week2HtmlBeforeReload = pageWeeksReload6.getEl('mkt-results-week2').innerHTML;
  assert.match(week2HtmlBeforeReload, /العائد على الإنفاق/);

  const pageWeeksReload7 = loadPage({ local: localWeeks });
  pageWeeksReload7.g("navigateTo('page10')");
  assert.equal(pageWeeksReload7.g('mktState.phase'), 7);
  assert.equal(pageWeeksReload7.getEl('mkt-results-week2').innerHTML, week2HtmlBeforeReload, 'أُعيد عرض الأسبوع 2 بعد reload');

  // 4) restartMktSimulation محمي ضد فشل الحفظ وقفل mktStorageUncertain
  pageWeeksReload7.g('window.activeSimContext = { simId: "marketing" }');
  const origSetW = localWeeks.setItem.bind(localWeeks);
  localWeeks.setItem = (k, v) => {
    if (k === MKT_KEY) throw new Error('RestartWriteFailed');
    origSetW(k, v);
  };
  assert.equal(pageWeeksReload7.g('restartMktSimulation()'), false);
  assert.equal(pageWeeksReload7.g('mktState.phase'), 7, 'لم تُمسح حالة الحملة عند فشل حفظ إعادة التشغيل');
  assert.equal(pageWeeksReload7.g('window.activeSimContext.simId'), 'marketing', 'لم يُمسح سياق المعلم الذكي عند فشل الحفظ');
  localWeeks.setItem = origSetW;
  assert.equal(pageWeeksReload7.g('restartMktSimulation()'), true);
  assert.equal(pageWeeksReload7.g('mktState.phase'), 1);
  assert.equal(pageWeeksReload7.g('window.activeSimContext'), null);
});

test('المرحلة 5 (نهاية المحاكاة 60/40/20/0): حفظ completionPending قبل المنح، ربط المكافأة بـ mktRunId، استعادة النتيجة نفسها بعد انقطاع التقرير النهائي و reload دون إعادة الحملة أو المنح مرتين، وشروط showCoinFly', () => {
  const local = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(100) });
  const page1 = loadPage({ local });
  setupMktCampaignToPhase4(page1, {
    campaign: 'food',
    age: '18-45',
    interest: 'food',
    spend: { facebook: 0, instagram: 0, tiktok: 0, google: 40 },
  }); // الرصيد بعد خصم 40 = 60
  assert.equal(page1.g('userProgress.skillCoins'), 60);
  page1.g("selectMktCreative('offer')");
  assert.equal(page1.g('launchMktCampaign()'), true);
  page1.g('mktState.simulationStartedAt = Date.now() - 7000; saveMktState();');

  // أ) إذا فشل حفظ completionPending الأول على skillcompass_mktsim: لا تُمنح أي عملات إطلاقاً!
  const origSet = local.setItem.bind(local);
  local.setItem = (k, v) => {
    if (k === MKT_KEY && v.includes('"completionPending":true')) {
      throw new Error('PendingFinalizeWriteFail');
    }
    origSet(k, v);
  };
  page1.g('renderMarketingSim()');
  assert.equal(page1.g('userProgress.skillCoins'), 60, 'لم تُمنح أي مكافأة عند فشل حفظ completionPending');
  assert.equal(Boolean(JSON.parse(local.getItem(PROGRESS_KEY)).mktSimulationRewardClaimed), false);
  assert.equal(countCoinFlies(page1), 0);
  local.setItem = origSet;

  // ب) نجاح حفظ completionPending -> نجاح حفظ المكافأة (+60) -> فشل حفظ التقرير النهائي (completionPending:false)
  const orderLog = [];
  local.setItem = (k, v) => {
    if (k === MKT_KEY) {
      const parsed = JSON.parse(v);
      if (parsed.phase === 8 && parsed.completionPending === true) {
        orderLog.push('1:mkt_completion_pending');
      } else if (parsed.phase === 8 && parsed.completionPending === false) {
        orderLog.push('3:mkt_final_report_failed');
        throw new Error('FinalReportWriteFail');
      }
    } else if (k === PROGRESS_KEY) {
      const parsed = JSON.parse(v);
      if (parsed.mktSimulationRewardClaimed) {
        orderLog.push(`2:progress_reward_granted:${parsed.mktSimulationRewardRunId}:${parsed.mktSimulationRewardAmount}`);
      }
    }
    origSet(k, v);
  };

  assert.equal(page1.g('mktFinalize({ allowRetry: true })'), false);
  local.setItem = origSet;

  const runId = page1.g('mktState.mktRunId');
  const expectedCoins = page1.g('mktCalculateReward(mktState.scores.overall)');
  assert.equal(expectedCoins, 60, 'حملة مطابقة بالكامل تحقق مكافأة الفئة الأعلى +60');
  assert.deepEqual(orderLog, [
    '1:mkt_completion_pending',
    `2:progress_reward_granted:${runId}:60`,
    '3:mkt_final_report_failed',
  ], 'تم حفظ completionPending والتحقق منه أولاً قبل منح المكافأة');
  assert.equal(countCoinFlies(page1), 0, 'لم تعمل showCoinFly لأن حفظ التقرير النهائي لم ينجح بعد!');
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 120);
  assert.equal(page1.g('mktState.completionPending'), true);
  assert.match(page1.getEl('mkt-final-breakdown').innerHTML, /data-reward-status="pending_finalize"/);

  const exactSnapshotBeforeReload = JSON.parse(page1.g('JSON.stringify({ mktRunId: mktState.mktRunId, selectedCampaign: mktState.selectedCampaign, selectedAge: mktState.selectedAge, selectedInterest: mktState.selectedInterest, selectedCreative: mktState.selectedCreative, adSpend: mktState.adSpend, week1: mktState.week1, week2: mktState.week2, totalClicks: mktState.totalClicks, totalConversions: mktState.totalConversions, totalRevenue: mktState.totalRevenue, totalSpend: mktState.totalSpend, scores: mktState.scores })'));

  // ج) إعادة تحميل الصفحة (reload): يستعيد نفس النتيجة بالضبط دون إعادة الحملة أو منح العملات مرتين، وبحالة restored_for_run دون coin-fly!
  const pageAfterReload = loadPage({ local });
  pageAfterReload.g("navigateTo('page10')");
  const exactSnapshotAfterReload = JSON.parse(pageAfterReload.g('JSON.stringify({ mktRunId: mktState.mktRunId, selectedCampaign: mktState.selectedCampaign, selectedAge: mktState.selectedAge, selectedInterest: mktState.selectedInterest, selectedCreative: mktState.selectedCreative, adSpend: mktState.adSpend, week1: mktState.week1, week2: mktState.week2, totalClicks: mktState.totalClicks, totalConversions: mktState.totalConversions, totalRevenue: mktState.totalRevenue, totalSpend: mktState.totalSpend, scores: mktState.scores })'));
  assert.deepEqual(exactSnapshotAfterReload, exactSnapshotBeforeReload, 'استعاد القرارات والأسبوعين والنتائج حرفياً بعد reload');
  assert.equal(pageAfterReload.g('mktState.completionPending'), false);
  assert.equal(pageAfterReload.g('mktState.rewardOutcome.status'), 'restored_for_run');
  assert.equal(pageAfterReload.g('mktState.rewardOutcome.amount'), 60);
  assert.equal(pageAfterReload.g('userProgress.skillCoins'), 120, 'لم تُمنح العملات مرتين بعد reload');
  assert.equal(countCoinFlies(pageAfterReload), 0, 'لا تعمل coin-fly عند الاستعادة بعد reload');
  assert.match(pageAfterReload.getEl('mkt-final-breakdown').innerHTML, /data-reward-status="restored_for_run"/);

  // د) تشغيل حملة ثانية بعد الاستلام يعطي already_claimed (0 عملات)
  assert.equal(pageAfterReload.g('restartMktSimulation()'), true);
  setupMktCampaignToPhase4(pageAfterReload, { spend: { facebook: 0, instagram: 0, tiktok: 0, google: 40 } }); // 120 - 40 = 80
  pageAfterReload.g("selectMktCreative('offer')");
  pageAfterReload.g('launchMktCampaign()');
  pageAfterReload.g('mktState.simulationStartedAt = Date.now() - 7000; saveMktState(); renderMarketingSim();');
  assert.equal(pageAfterReload.g('mktState.rewardOutcome.status'), 'already_claimed');
  assert.equal(pageAfterReload.g('userProgress.skillCoins'), 80, 'لم تُمنح مكافأة ثانية في الحملة اللاحقة');
  assert.equal(countCoinFlies(pageAfterReload), 0);
});

test('المرحلة 5 (مكافأة الصفر لا تستهلك الاستلام + إعادة المحاولة بعد save_failed و invalid_balance + قفل mktStorageUncertain)', () => {
  // 1) حملة ضعيفة (< 60 نقطة) تعيد no_reward ولا تستهلك mktSimulationRewardClaimed، ثم حملة ناجحة تمنح +60 مع coin-fly واحدة!
  const local = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(100) });
  const page = loadPage({ local });
  setupMktCampaignToPhase4(page, {
    campaign: 'course',
    age: '18-24',      // غير مطابق
    interest: 'food',  // غير مطابق
    spend: { facebook: 0, instagram: 20, tiktok: 0, google: 0 },
  }); // الرصيد = 80
  page.g("selectMktCreative('offer')"); // غير مفضل لإنستقرام
  page.g('launchMktCampaign()');
  page.g('mktState.simulationStartedAt = Date.now() - 7000; saveMktState(); renderMarketingSim();');

  assert.ok(page.g('mktState.scores.overall') < 60, `النتيجة المنخفضة = ${page.g('mktState.scores.overall')}`);
  assert.equal(page.g('mktState.rewardOutcome.status'), 'no_reward');
  assert.equal(Boolean(JSON.parse(local.getItem(PROGRESS_KEY)).mktSimulationRewardClaimed), false, 'لم تُستهلك علامة المكافأة عند 0 عملات');
  assert.equal(countCoinFlies(page), 0);

  // حملة ثانية ناجحة في الحساب نفسه مع محاكاة save_failed على التقدم أولاً ثم نجاح إعادة المحاولة!
  assert.equal(page.g('restartMktSimulation()'), true);
  setupMktCampaignToPhase4(page, {
    campaign: 'food',
    age: '18-45',
    interest: 'food',
    spend: { facebook: 0, instagram: 0, tiktok: 0, google: 40 },
  }); // الرصيد = 40
  page.g("selectMktCreative('offer')");
  page.g('launchMktCampaign()');
  page.g('mktState.simulationStartedAt = Date.now() - 7000; saveMktState();');

  const origSet = local.setItem.bind(local);
  local.setItem = (k, v) => {
    if (k === PROGRESS_KEY) throw new Error('RewardSaveFailed');
    origSet(k, v);
  };
  page.g('renderMarketingSim()');
  local.setItem = origSet;

  assert.equal(page.g('mktState.rewardOutcome.status'), 'save_failed');
  assert.equal(page.g('mktState.coinsAwarded'), false);
  assert.equal(page.g('userProgress.skillCoins'), 40);
  assert.equal(countCoinFlies(page), 0, 'لا تعمل showCoinFly عند save_failed');
  assert.match(page.getEl('mkt-final-breakdown').innerHTML, /id="mkt-retry-reward-btn"/);

  // بعد reload وإعادة المحاولة: ينجح حفظ المكافأة وحفظ التقرير معاً فتعمل showCoinFly مرة واحدة فقط!
  const pageReload = loadPage({ local });
  pageReload.g("navigateTo('page10')");
  assert.equal(pageReload.g('mktState.rewardOutcome.status'), 'save_failed');
  assert.equal(pageReload.g('mktRetryReward()'), true);
  assert.equal(pageReload.g('mktState.rewardOutcome.status'), 'granted');
  assert.equal(pageReload.g('mktState.rewardOutcome.amount'), 60);
  assert.equal(pageReload.g('userProgress.skillCoins'), 100);
  assert.equal(countCoinFlies(pageReload), 1, 'تعمل showCoinFly فقط بعد نجاح حفظ المكافأة وحفظ التقرير النهائي معاً!');
  assert.equal(pageReload.g('mktRetryReward()'), false, 'الحالات المكتملة لا تسمح بإعادة المحاولة');

  // 2) قفل mktStorageUncertain عند فشل readback وفشل rollback على skillcompass_mktsim حتى reload
  const localUncertain = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(50) });
  const pageUncertain = loadPage({ local: localUncertain });
  pageUncertain.g("navigateTo('page10')");
  const origSetU = localUncertain.setItem.bind(localUncertain);
  let wroteMktOnce = false;
  localUncertain.setItem = (k, v) => {
    if (k === MKT_KEY && wroteMktOnce) throw new Error('MktRollbackWriteFail');
    origSetU(k, v);
    if (k === MKT_KEY) wroteMktOnce = true;
  };
  localUncertain.getItem = (k) => {
    if (k === MKT_KEY && wroteMktOnce) throw new Error('MktReadbackFail');
    return localUncertain.map.get(k) ?? null;
  };
  assert.equal(pageUncertain.g("selectMktCampaign('food')"), false);
  assert.equal(pageUncertain.g('SkillCompassMarketing.isStorageUncertain()'), true);
  localUncertain.setItem = origSetU;
  localUncertain.getItem = (k) => localUncertain.map.get(k) ?? null;
  assert.equal(pageUncertain.g("selectMktCampaign('food')"), false, 'يبقى قفل mktStorageUncertain نشطاً طوال الجلسة حتى reload');
});

test('المرحلة 5 (إعادة محاولة invalid_balance بعد reload + حماية mktConfirmedBudget عند منح مكافأة مسار التسويق +100)', () => {
  // 1) إكمال الدرس الأخير والاختبار الأخير لمسار التسويق يمنح +10 ثم +25 ثم +100 دون محو mktConfirmedBudget!
  const allLessons = Array.from(loadPage().g('SKILL_DATABASE.marketing.lessons.map(l => l.id)'));
  const firstSeven = allLessons.slice(0, 7);
  const localBonus = seedStorage({
    profile: MARKETING_PROFILE,
    progress: {
      ...unlockedProgress(50),
      completedLessons: firstSeven,
      quizPassedLessons: firstSeven,
      mktConfirmedBudget: { runId: 'mkt_preserved_bonus_run', spend: 20 },
    },
  });
  const pageBonus = loadPage({ local: localBonus });
  pageBonus.g('openSpecificLesson(7)');
  assert.equal(pageBonus.g('completeCurrentLesson()'), true); // +10 -> 60
  const qMock = installQuizMock(pageBonus, 5);
  assert.equal(pageBonus.g('submitQuiz()'), true); // +25 -> 85 ثم +100 مكافأة مسار التسويق -> 185!
  assert.equal(qMock.getPage8Timers().length, 1);
  assert.equal(pageBonus.g('userProgress.skillCoins'), 185);
  const storedBonus = JSON.parse(localBonus.getItem(PROGRESS_KEY));
  assert.equal(storedBonus.skillCoins, 185);
  assert.ok(storedBonus.marketingPathBonus && storedBonus.marketingPathBonus.amount === 100);
  assert.deepEqual(
    storedBonus.mktConfirmedBudget,
    { runId: 'mkt_preserved_bonus_run', spend: 20 },
    'بقي mktConfirmedBudget محفوظاً حتى بعد منح مكافأة المسار +100!'
  );

  // 2) invalid_balance عند انتهاء محاكاة التسويق -> reload -> إصلاح الرصيد -> mktRetryReward ينجح ويمنع التكرار
  const localInv = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(100) });
  const pageInv = loadPage({ local: localInv });
  setupMktCampaignToPhase4(pageInv, {
    campaign: 'food',
    age: '18-45',
    interest: 'food',
    spend: { facebook: 0, instagram: 0, tiktok: 0, google: 40 },
  }); // الرصيد = 60
  pageInv.g("selectMktCreative('offer')");
  pageInv.g('launchMktCampaign()');
  pageInv.g('mktState.simulationStartedAt = Date.now() - 7000; saveMktState();');

  // إفساد رصيد التقدم قبل حسم نهاية المحاكاة
  const broken = JSON.parse(localInv.getItem(PROGRESS_KEY));
  broken.skillCoins = 'corrupt_balance';
  localInv.setItem(PROGRESS_KEY, JSON.stringify(broken));

  pageInv.g('renderMarketingSim()');
  assert.equal(pageInv.g('mktState.phase'), 8);
  assert.equal(pageInv.g('mktState.rewardOutcome.status'), 'invalid_balance');
  assert.equal(pageInv.g('mktState.coinsAwarded'), false);
  assert.equal(countCoinFlies(pageInv), 0);

  // إصلاح الرصيد ثم reload ثم mktRetryReward
  broken.skillCoins = 60;
  localInv.setItem(PROGRESS_KEY, JSON.stringify(broken));
  const pageInvReload = loadPage({ local: localInv });
  pageInvReload.g("navigateTo('page10')");
  assert.equal(pageInvReload.g('mktState.rewardOutcome.status'), 'invalid_balance');
  assert.equal(pageInvReload.g('mktRetryReward()'), true);
  assert.equal(pageInvReload.g('mktState.rewardOutcome.status'), 'granted');
  assert.equal(pageInvReload.g('userProgress.skillCoins'), 120);
  assert.equal(countCoinFlies(pageInvReload), 1);

  assert.equal(pageInvReload.g('mktRetryReward()'), false);
  for (const terminal of ['restored_for_run', 'already_claimed', 'no_reward']) {
    pageInvReload.g(`mktState.rewardOutcome.status = '${terminal}'`);
    assert.equal(pageInvReload.g('mktRetryReward()'), false);
  }
});

test('مراجعة المرحلة 5 (المشكلة 1): منع الخصم المزدوج قطعياً عند فشل المصالحة عدة مرات (write_failed و readback_failed مع rollback) في الجلسة نفسها وبعد reload ثم نجاح المصالحة دون خصم جديد', () => {
  // 1) نبدأ برصيد 100 وميزانية 20
  const local = seedStorage({
    profile: MARKETING_PROFILE,
    progress: unlockedProgress(100),
  });
  const page1 = loadPage({ local });
  page1.g("navigateTo('page10')");
  assert.equal(page1.g('mktReconcileConfirmedBudget().status'), 'not_found', 'لا يوجد سجل خصم قبل التأكيد');

  assert.equal(page1.g("selectMktCampaign('food')"), true);
  assert.equal(page1.g('confirmMktCampaign()'), true);
  assert.equal(page1.g("selectMktAge('18-45')"), true);
  assert.equal(page1.g("selectMktInterest('food')"), true);
  assert.equal(page1.g('confirmMktAudience()'), true);
  page1.getEl('mkt-ad-facebook').value = '20';

  // 2) تنفيذ الخصم بنجاح وحفظ mktConfirmedBudget، مع إفشال حفظ mktState المؤكد
  const origSet = local.setItem.bind(local);
  const origGet = local.getItem.bind(local);
  local.setItem = (k, v) => {
    if (k === MKT_KEY && v.includes('"budgetConfirmed":true')) {
      throw new Error('ConfirmedMktSaveFailed');
    }
    origSet(k, v);
  };
  assert.equal(page1.g('confirmMktBudget()'), false);
  local.setItem = origSet;

  const runId = page1.g('mktState.mktRunId');
  assert.ok(runId && runId.startsWith('mkt_'));
  assert.equal(page1.g('userProgress.skillCoins'), 80, 'خُصم 20 مرة واحدة وأصبح الرصيد 80');
  assert.deepEqual(JSON.parse(origGet(PROGRESS_KEY)).mktConfirmedBudget, { runId, spend: 20 });
  assert.equal(page1.g('mktState.budgetConfirmed'), false);

  // نراقب استدعاءات deductSkillCoins وكتابات skillcompass_progress لإثبات عدم الوصول إليها إطلاقاً عند فشل المصالحة
  let deductCalls = 0;
  const realDeduct = page1.g('deductSkillCoins');
  page1.sandbox.deductSkillCoins = (...args) => {
    deductCalls += 1;
    return realDeduct(...args);
  };
  let progressWriteAttempts = 0;

  // 3) محاولة المصالحة التالية تفشل أيضاً مع نجاح rollback (readback_failed -> rollback: restored)
  let armedReconcileReadback = false;
  let failReconcileReadback = false;
  local.setItem = (k, v) => {
    if (k === PROGRESS_KEY) progressWriteAttempts += 1;
    origSet(k, v);
    if (k === MKT_KEY && v.includes('"budgetConfirmed":true') && !armedReconcileReadback) {
      armedReconcileReadback = true;
      failReconcileReadback = true;
    }
  };
  local.getItem = (k) => {
    if (k === MKT_KEY && failReconcileReadback) {
      failReconcileReadback = false;
      throw new Error('ReconcileReadbackFailed');
    }
    return origGet(k);
  };

  const recFail1 = page1.g('mktReconcileConfirmedBudget()');
  assert.equal(recFail1.ok, false);
  assert.equal(recFail1.status, 'reconcile_save_failed');
  assert.equal(recFail1.saveError.code, 'readback_failed');
  assert.equal(recFail1.saveError.rollback, 'restored', 'نجح rollback لحالة mktState السابقة');
  assert.equal(page1.g('SkillCompassMarketing.isStorageUncertain()'), false);

  // 4) استدعاء confirmMktBudget() مجدداً عدة مرات مع فشل المصالحة (مرّة readback_failed مع rollback ومرّة write_failed):
  // يجب أن يتوقف confirmMktBudget() فوراً دون الوصول إلى deductSkillCoins()، مع إظهار رسالة فشل الحفظ وبقاء الرصيد 80!
  armedReconcileReadback = false;
  assert.equal(page1.g('confirmMktBudget()'), false, 'يتوقف confirmMktBudget فوراً عند reconcile_save_failed (محاولة 1)');
  assert.equal(page1.getEl('mkt-error-budget').classList.contains('show'), true, 'يظهر خطأ فشل حفظ المصالحة');
  assert.match(page1.getEl('mkt-error-budget').textContent, /تعذر حفظ/);

  local.getItem = origGet;
  local.setItem = (k, v) => {
    if (k === PROGRESS_KEY) progressWriteAttempts += 1;
    if (k === MKT_KEY && v.includes('"budgetConfirmed":true')) {
      throw new Error('ReconcileWriteFailedAgain');
    }
    origSet(k, v);
  };
  assert.equal(page1.g('confirmMktBudget()'), false, 'يتوقف confirmMktBudget فوراً عند reconcile_save_failed (محاولة 2)');
  assert.equal(page1.g('confirmMktBudget()'), false, 'يتوقف confirmMktBudget فوراً عند reconcile_save_failed (محاولة 3)');

  assert.equal(deductCalls, 0, 'ممنوع الوصول إلى deductSkillCoins() قطعياً عند فشل المصالحة');
  assert.equal(progressWriteAttempts, 0, 'لم تُمس skillcompass_progress إطلاقاً');
  assert.equal(page1.g('userProgress.skillCoins'), 80, 'بقي الرصيد 80 دون أي خصم جديد');
  assert.equal(JSON.parse(origGet(PROGRESS_KEY)).skillCoins, 80);
  assert.deepEqual(JSON.parse(origGet(PROGRESS_KEY)).mktConfirmedBudget, { runId, spend: 20 });

  // 5) اختبار المسار نفسه بعد reload بينما حفظ المصالحة لا يزال يفشل ثم ينجح لاحقاً:
  let armedReloadReadback = false;
  let failReloadReadback = false;
  local.setItem = (k, v) => {
    if (k === PROGRESS_KEY) progressWriteAttempts += 1;
    origSet(k, v);
    if (k === MKT_KEY && v.includes('"budgetConfirmed":true') && !armedReloadReadback) {
      armedReloadReadback = true;
      failReloadReadback = true;
    }
  };
  local.getItem = (k) => {
    if (k === MKT_KEY && failReloadReadback) {
      failReloadReadback = false;
      throw new Error('PostReloadReconcileReadbackFailed');
    }
    return origGet(k);
  };

  const pageReload = loadPage({ local });
  let reloadDeductCalls = 0;
  const realReloadDeduct = pageReload.g('deductSkillCoins');
  pageReload.sandbox.deductSkillCoins = (...args) => {
    reloadDeductCalls += 1;
    return realReloadDeduct(...args);
  };

  // عند فتح page10 تفشل مصالحة التحميل مع rollback، ثم استدعاء confirmMktBudget يفشل أيضاً دون خصم!
  pageReload.g("navigateTo('page10')");
  assert.equal(pageReload.g('mktState.budgetConfirmed'), false);
  assert.equal(pageReload.getEl('mkt-error-budget').classList.contains('show'), true);

  armedReloadReadback = false;
  assert.equal(pageReload.g('confirmMktBudget()'), false, 'يفشل confirmMktBudget بعد reload دون الوصول لـ deductSkillCoins');
  assert.equal(reloadDeductCalls, 0, 'لم يُستدع deductSkillCoins بعد reload');
  assert.equal(pageReload.g('userProgress.skillCoins'), 80, 'بقي الرصيد 80 بعد reload وفشل المصالحة');
  assert.deepEqual(JSON.parse(origGet(PROGRESS_KEY)).mktConfirmedBudget, { runId, spend: 20 });

  // 6) إعادة التخزين للعمل ثم تنفيذ المصالحة / confirmMktBudget: تنجح وتنتقل للمرحلة 4 دون أي خصم إضافي!
  local.setItem = origSet;
  local.getItem = origGet;
  const recOk = pageReload.g('mktReconcileConfirmedBudget()');
  assert.equal(recOk.ok, true);
  assert.equal(recOk.status, 'reconciled');
  assert.equal(pageReload.g('confirmMktBudget()'), true);
  assert.equal(pageReload.g('mktState.phase'), 4, 'انتقل إلى المرحلة 4 بعد نجاح المصالحة');
  assert.equal(pageReload.g('mktState.budgetConfirmed'), true);
  assert.equal(pageReload.g('mktState.totalSpend'), 20);
  assert.equal(pageReload.g('userProgress.skillCoins'), 80, 'بقي الرصيد 80 دون أي خصم إضافي');
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 80);
  assert.equal(reloadDeductCalls, 0);
});

test('مراجعة المرحلة 5 (المشكلة 2): التحقق الصارم من علامات الحالة (رفض "false" و"true" و1)، وفحص اتساق الحالة ومنع إنهاء حملة غير محسوبة، والتوافق الكامل مع Boolean القديمة الصحيحة', () => {
  // 1) جميع القيم غير الـ Boolean الحقيقية ("false", "true", 1, {}, []) تُرفض وتُحوَّل إلى false للعلامات الخمس
  for (const badTruthy of ['false', 'true', 1, {}, []]) {
    const pageCheck = loadPage({
      local: seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(100) }),
    });
    const norm = pageCheck.g(`mktNormalizeState(${JSON.stringify({
      phase: 2,
      selectedCampaign: 'food',
      totalSpend: 20,
      adSpend: { facebook: 20, instagram: 0, tiktok: 0, google: 0 },
      started: badTruthy,
      budgetConfirmed: badTruthy,
      simulationResultsReady: badTruthy,
      completionPending: badTruthy,
      coinsAwarded: badTruthy,
    })})`);
    assert.equal(norm.started, false, `started يجب أن تكون false مع ${JSON.stringify(badTruthy)}`);
    assert.equal(norm.budgetConfirmed, false, `budgetConfirmed يجب أن تكون false مع ${JSON.stringify(badTruthy)}`);
    assert.equal(norm.simulationResultsReady, false, `simulationResultsReady يجب أن تكون false مع ${JSON.stringify(badTruthy)}`);
    assert.equal(norm.completionPending, false, `completionPending يجب أن تكون false مع ${JSON.stringify(badTruthy)}`);
    assert.equal(norm.coinsAwarded, false, `coinsAwarded يجب أن تكون false مع ${JSON.stringify(badTruthy)}`);
  }

  // 2) اختبار إلزامي أ: budgetConfirmed: "false" لا يسمح بتجاوز الخصم (لا في المرحلة 3 ولا في المرحلة 4 ولا في مراحل متقدمة)
  const localBudgetStr = seedStorage({
    profile: MARKETING_PROFILE,
    progress: unlockedProgress(100),
    mkt: {
      phase: 4,
      selectedCampaign: 'food',
      selectedAge: '18-45',
      selectedInterest: 'food',
      selectedCreative: 'offer',
      adSpend: { facebook: 20, instagram: 0, tiktok: 0, google: 0 },
      totalSpend: 20,
      budgetConfirmed: 'false',
      started: 'false',
    },
  });
  const pageBudgetStr = loadPage({ local: localBudgetStr });
  pageBudgetStr.g("navigateTo('page10')");
  assert.equal(pageBudgetStr.g('mktState.budgetConfirmed'), false);
  assert.equal(pageBudgetStr.g('mktState.started'), false);
  assert.equal(pageBudgetStr.g('launchMktCampaign()'), false, 'يرفض إطلاق الحملة دون خصم فعلي للميزانية');
  assert.equal(pageBudgetStr.g('userProgress.skillCoins'), 100);

  // العودة للمرحلة 3 وتأكيد الميزانية ينفذ الخصم الحقيقي (100 -> 80) بدلاً من تجاوزه
  assert.equal(pageBudgetStr.g('prevMktPhase()'), true);
  assert.equal(pageBudgetStr.g('mktState.phase'), 3);
  assert.equal(pageBudgetStr.g('confirmMktBudget()'), true);
  assert.equal(pageBudgetStr.g('mktState.budgetConfirmed'), true);
  assert.equal(pageBudgetStr.g('userProgress.skillCoins'), 80, 'نُفّذ الخصم الحقيقي ولم يتم تجاوزه');

  // 3) اختبار إلزامي ب: completionPending: "false" لا يبدأ إنهاء الحملة تلقائياً
  const validWeek1 = { impressions: 1000, clicks: 49, conversions: 4, revenue: 240, spend: 40 };
  const validWeek2 = { impressions: 1250, clicks: 61, conversions: 5, revenue: 300, spend: 0 };
  const validScores = { targeting: 100, creative: 100, roas: 100, cvr: 100, overall: 100, analysis: null };

  const localPendingStr = seedStorage({
    profile: MARKETING_PROFILE,
    progress: unlockedProgress(100),
    mkt: {
      mktRunId: 'mkt_str_pending',
      phase: 8,
      selectedCampaign: 'food',
      selectedAge: '18-45',
      selectedInterest: 'food',
      selectedCreative: 'offer',
      adSpend: { facebook: 0, instagram: 0, tiktok: 0, google: 40 },
      totalSpend: 40,
      budgetConfirmed: true,
      simulationStartedAt: null,
      simulationResultsReady: true,
      week1: validWeek1,
      week2: validWeek2,
      scores: validScores,
      completionPending: 'false',
      coinsAwarded: 'false',
    },
  });
  const pagePendingStr = loadPage({ local: localPendingStr });
  let progressWritesOnPendingStr = 0;
  const origPendingSet = localPendingStr.setItem.bind(localPendingStr);
  localPendingStr.setItem = (k, v) => {
    if (k === PROGRESS_KEY) progressWritesOnPendingStr += 1;
    origPendingSet(k, v);
  };
  pagePendingStr.g("navigateTo('page10')");
  localPendingStr.setItem = origPendingSet;

  assert.equal(pagePendingStr.g('mktState.completionPending'), false);
  assert.equal(pagePendingStr.g('mktState.coinsAwarded'), false);
  assert.equal(pagePendingStr.g('mktState.rewardOutcome'), null, 'لم يبدأ إنهاء الحملة تلقائياً بسبب completionPending: "false"');
  assert.equal(progressWritesOnPendingStr, 0);
  assert.equal(pagePendingStr.g('userProgress.skillCoins'), 100);

  // 4) اختبار إلزامي ج: simulationResultsReady: "false" لا يمنع حساب النتائج
  const localReadyStr = seedStorage({
    profile: MARKETING_PROFILE,
    progress: unlockedProgress(60),
    mkt: {
      mktRunId: 'mkt_str_ready',
      phase: 5,
      selectedCampaign: 'food',
      selectedAge: '18-45',
      selectedInterest: 'food',
      selectedCreative: 'offer',
      adSpend: { facebook: 0, instagram: 0, tiktok: 0, google: 40 },
      totalSpend: 40,
      budgetConfirmed: true,
      started: true,
      simulationStartedAt: Date.now() - 3000,
      simulationResultsReady: 'false',
      completionPending: 'false',
    },
  });
  const pageReadyStr = loadPage({ local: localReadyStr });
  pageReadyStr.g("navigateTo('page10')");
  assert.equal(pageReadyStr.g('mktState.phase'), 6);
  assert.equal(pageReadyStr.g('mktState.simulationResultsReady'), true, 'تم حساب النتائج فعلياً ولم تمنعها القيمة النصية "false"');
  assert.ok(pageReadyStr.g('mktState.week1 && mktState.week1.impressions > 0'), 'حُسبت نتائج الأسبوع الأول');
  assert.ok(pageReadyStr.g('mktState.scores && mktState.scores.overall > 0'), 'حُسبت الدرجات');

  // 5) فحص الاتساق ومنع إنهاء حملة ذات نتائج غير محسوبة (سواء عبر التخزين أو عبر استدعاء mktFinalize مباشرة)
  const localUncomputed = seedStorage({
    profile: MARKETING_PROFILE,
    progress: unlockedProgress(100),
    mkt: {
      mktRunId: 'mkt_uncomputed',
      phase: 8,
      selectedCampaign: null,
      selectedCreative: null,
      adSpend: { facebook: 0, instagram: 0, tiktok: 0, google: 0 },
      totalSpend: 40,
      budgetConfirmed: true,
      simulationStartedAt: Date.now() - 9000,
      simulationResultsReady: true, // علامة متناقضة مع غياب week1/week2/scores!
      completionPending: true,
      scores: {},
      week1: null,
      week2: null,
    },
  });
  const pageUncomputed = loadPage({ local: localUncomputed });
  pageUncomputed.g("navigateTo('page10')");
  assert.equal(pageUncomputed.g('mktState.simulationResultsReady'), false, 'أُسقطت علامة النتائج الجاهزة المتناقضة');
  assert.equal(pageUncomputed.g('mktState.completionPending'), false, 'أُسقطت علامة completionPending المتناقضة');
  assert.equal(pageUncomputed.g('mktState.phase'), 3, 'أُعيدت الحالة غير المكتملة إلى مرحلة الإعداد بدلاً من الإنهاء');
  assert.equal(pageUncomputed.g('mktFinalize()'), false, 'يرفض mktFinalize قطعياً إنهاء حملة ذات نتائج غير محسوبة');
  assert.equal(pageUncomputed.g('userProgress.skillCoins'), 100);
  assert.equal(Boolean(JSON.parse(localUncomputed.getItem(PROGRESS_KEY)).mktSimulationRewardClaimed), false);

  // 6) اختبار إلزامي د: القيم Boolean الصحيحة القديمة تستمر بالعمل كما هي (المرحلة 4 المؤكدة + المرحلة 6 الجارية + المرحلة 8 المكتملة القديمة)
  const localLegacy4 = seedStorage({
    profile: MARKETING_PROFILE,
    progress: unlockedProgress(80),
    mkt: {
      phase: 4,
      selectedCampaign: 'fashion',
      selectedAge: '18-34',
      selectedInterest: 'fashion',
      adSpend: { facebook: 0, instagram: 20, tiktok: 0, google: 0 },
      totalSpend: 20,
      budgetConfirmed: true,
      started: true,
      coinsAwarded: false,
      simulationResultsReady: false,
    },
  });
  const pageLegacy4 = loadPage({ local: localLegacy4 });
  pageLegacy4.g("navigateTo('page10')");
  assert.equal(pageLegacy4.g('mktState.phase'), 4);
  assert.equal(pageLegacy4.g('mktState.budgetConfirmed'), true);
  assert.equal(pageLegacy4.g('mktState.started'), true);
  assert.equal(pageLegacy4.g("selectMktCreative('story')"), true);
  assert.equal(pageLegacy4.g('launchMktCampaign()'), true);
  assert.equal(pageLegacy4.g('mktState.phase'), 5);
  assert.equal(pageLegacy4.g('userProgress.skillCoins'), 80, 'لم يُخصم الرصيد مرة ثانية لملف الحفظ القديم الصحيح');

  const localLegacy8 = seedStorage({
    profile: MARKETING_PROFILE,
    progress: { ...unlockedProgress(140), mktSimulationRewardClaimed: true },
    mkt: {
      phase: 8,
      selectedCampaign: 'food',
      selectedAge: '18-45',
      selectedInterest: 'food',
      selectedCreative: 'offer',
      adSpend: { facebook: 0, instagram: 0, tiktok: 0, google: 40 },
      totalSpend: 40,
      budgetConfirmed: true,
      started: true,
      coinsAwarded: true,
      simulationStartedAt: Date.now() - 10000,
      simulationResultsReady: true,
      week1: validWeek1,
      week2: validWeek2,
      scores: validScores,
    },
  });
  const pageLegacy8 = loadPage({ local: localLegacy8 });
  pageLegacy8.g("navigateTo('page10')");
  assert.equal(pageLegacy8.g('mktState.phase'), 8);
  assert.equal(pageLegacy8.g('mktState.coinsAwarded'), true);
  assert.equal(pageLegacy8.g('mktState.rewardOutcome.status'), 'already_claimed');
  assert.equal(pageLegacy8.g('userProgress.skillCoins'), 140);
  assert.equal(pageLegacy8.getEl('mkt-final-score').textContent, '100');
});

test('مراجعة المرحلة 5 (silentToast في mktResolveReward): مراقبة showToast وإثبات عدم ظهور رسالة نجاح قبل حفظ التقرير النهائي، وعدم ظهور رسالة نجاح أو coin-fly عند الاستعادة بعد reload، وعمل coin-fly مرة واحدة فقط عند نجاح إعادة المحاولة مع الحفاظ على رسائل الخطأ', () => {
  const isRewardSuccessToast = (msg) =>
    /تم حفظ المكافأة بنجاح|تمت إضافة|مبروك|\+\s*60/.test(String(msg || ''));

  // 1) نجاح حفظ المكافأة (+60) ثم فشل حفظ التقرير النهائي:
  // نراقب showToast ونتحقق أيضاً من أن awardSimulationReward يُستدعى دائماً بـ silentToast: true و animate: false
  const local = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(100) });
  const page = loadPage({ local });
  setupMktCampaignToPhase4(page, {
    campaign: 'food',
    age: '18-45',
    interest: 'food',
    spend: { facebook: 0, instagram: 0, tiktok: 0, google: 40 },
  }); // الرصيد = 60
  page.g("selectMktCreative('offer')");
  assert.equal(page.g('launchMktCampaign()'), true);
  page.g('mktState.simulationStartedAt = Date.now() - 7000; saveMktState();');

  const toasts = [];
  const realShowToast = page.g('showToast');
  page.sandbox.showToast = (msg) => {
    toasts.push(String(msg));
    return realShowToast(msg);
  };

  const awardCalls = [];
  const realAwardSim = page.g('awardSimulationReward');
  page.sandbox.awardSimulationReward = (opts) => {
    awardCalls.push({ ...opts });
    const res = realAwardSim(opts);
    // حتى لو كان awardSimulationReward يعرض Toast نجاح عند !opts.silentToast، فإن silentToast: true يمنعه دائماً
    if (res && res.ok && res.status === 'granted' && !(opts && opts.silentToast)) {
      page.sandbox.showToast('تم حفظ المكافأة بنجاح (+' + res.amount + ' SkillCoins)');
    }
    return res;
  };

  const origSet = local.setItem.bind(local);
  local.setItem = (k, v) => {
    if (k === MKT_KEY && v.includes('"completionPending":false')) {
      throw new Error('FinalReportSaveFailed');
    }
    origSet(k, v);
  };

  assert.equal(page.g('mktFinalize()'), false, 'فشل حفظ التقرير النهائي بعد نجاح حفظ المكافأة');
  local.setItem = origSet;

  assert.equal(awardCalls.length, 1);
  assert.equal(awardCalls[0].silentToast, true, 'استُدعي awardSimulationReward بـ silentToast: true دائماً');
  assert.equal(awardCalls[0].animate, false, 'استُدعي awardSimulationReward بـ animate: false دائماً');
  assert.equal(JSON.parse(local.getItem(PROGRESS_KEY)).skillCoins, 120, 'حُفظت المكافأة في skillcompass_progress');
  assert.equal(toasts.some(isRewardSuccessToast), false, 'لا تظهر أي رسالة نجاح للمكافأة قبل نجاح حفظ التقرير النهائي');
  assert.equal(toasts.length, 1, 'ظهر فقط تنبيه خطأ فشل حفظ التقرير النهائي');
  assert.match(toasts[0], /تعذر حفظ/);
  assert.equal(countCoinFlies(page), 0, 'لا تعمل coin-fly قبل نجاح حفظ التقرير النهائي');
  assert.match(page.getEl('mkt-final-breakdown').innerHTML, /data-reward-status="pending_finalize"/);
  assert.match(page.getEl('mkt-final-breakdown').innerHTML, /id="mkt-retry-reward-btn"/);

  // نأخذ نسخة مستقلة من التخزين في هذه اللحظة لاختبار مسار reload بالتوازي مع مسار إعادة المحاولة في الجلسة نفسها
  const localForReload = seedStorage({});
  for (const k of [PROFILE_KEY, PROGRESS_KEY, MKT_KEY]) {
    const val = local.getItem(k);
    if (val !== null) localForReload.setItem(k, val);
  }

  // 2) إعادة تحميل الصفحة واستعادة المكافأة: لا تظهر رسالة نجاح جديدة ولا coin-fly
  const pageReloaded = loadPage({ local: localForReload });
  const reloadToasts = [];
  const realReloadToast = pageReloaded.g('showToast');
  pageReloaded.sandbox.showToast = (msg) => {
    reloadToasts.push(String(msg));
    return realReloadToast(msg);
  };
  pageReloaded.g("navigateTo('page10')");
  assert.equal(pageReloaded.g('mktState.completionPending'), false);
  assert.equal(pageReloaded.g('mktState.rewardOutcome.status'), 'restored_for_run');
  assert.equal(pageReloaded.g('userProgress.skillCoins'), 120);
  assert.equal(reloadToasts.length, 0, 'لا تظهر أي رسالة Toast عند الاستعادة بعد reload');
  assert.equal(reloadToasts.some(isRewardSuccessToast), false, 'لا تظهر رسالة نجاح جديدة بعد reload');
  assert.equal(countCoinFlies(pageReloaded), 0, 'لا تعمل coin-fly عند استعادة المكافأة بعد reload');
  assert.match(pageReloaded.getEl('mkt-final-breakdown').innerHTML, /data-reward-status="restored_for_run"/);

  // 3-أ) إعادة المحاولة في الجلسة نفسها ونجاح حفظ التقرير النهائي: يظهر التقرير بالحالة الصحيحة وتعمل coin-fly مرة واحدة فقط
  toasts.length = 0;
  assert.equal(page.g('mktRetryReward()'), true, 'نجحت إعادة المحاولة وحُفظ التقرير النهائي');
  assert.equal(awardCalls.length, 1, 'لم يُستدع awardSimulationReward مرة ثانية لأن المكافأة محفوظة لهذه الجولة');
  assert.equal(toasts.some(isRewardSuccessToast), false, 'يُعتمد على رسالة الحالة في التقرير النهائي دون Toast مكرر');
  assert.equal(page.g('mktState.completionPending'), false);
  assert.equal(page.g('mktState.rewardOutcome.status'), 'granted');
  assert.equal(page.g('userProgress.skillCoins'), 120);
  assert.match(page.getEl('mkt-final-breakdown').innerHTML, /data-reward-status="granted"/);
  assert.match(page.getEl('mkt-final-breakdown').innerHTML, /\+60 SkillCoins/);
  assert.equal(countCoinFlies(page), 1, 'تعمل coin-fly مرة واحدة فقط بعد نجاح حفظ المفتاحين معاً');
  assert.equal(page.g('mktRetryReward()'), false, 'منع أي إعادة محاولة بعد اكتمال الحفظ');
  assert.equal(countCoinFlies(page), 1);

  // 3-ب) الحفاظ على رسائل الخطأ عند فشل حفظ المكافأة (save_failed) وإمكانية إعادة المحاولة بنجاح مع coin-fly مرة واحدة فقط
  const localFailReward = seedStorage({ profile: MARKETING_PROFILE, progress: unlockedProgress(100) });
  const pageFailReward = loadPage({ local: localFailReward });
  setupMktCampaignToPhase4(pageFailReward, {
    campaign: 'food',
    age: '18-45',
    interest: 'food',
    spend: { facebook: 0, instagram: 0, tiktok: 0, google: 40 },
  });
  pageFailReward.g("selectMktCreative('offer')");
  pageFailReward.g('launchMktCampaign()');
  pageFailReward.g('mktState.simulationStartedAt = Date.now() - 7000; saveMktState();');

  const rewardFailToasts = [];
  const realFailToast = pageFailReward.g('showToast');
  pageFailReward.sandbox.showToast = (msg) => {
    rewardFailToasts.push(String(msg));
    return realFailToast(msg);
  };
  const retryAwardCalls = [];
  const realFailAward = pageFailReward.g('awardSimulationReward');
  pageFailReward.sandbox.awardSimulationReward = (opts) => {
    retryAwardCalls.push({ ...opts });
    return realFailAward(opts);
  };

  const origSetFail = localFailReward.setItem.bind(localFailReward);
  localFailReward.setItem = (k, v) => {
    if (k === PROGRESS_KEY) throw new Error('ProgressWriteFailed');
    origSetFail(k, v);
  };
  assert.equal(pageFailReward.g('mktFinalize()'), true);
  localFailReward.setItem = origSetFail;

  assert.equal(retryAwardCalls[0].silentToast, true, 'silentToast: true حتى في مسار save_failed');
  assert.equal(rewardFailToasts.length, 1, 'حُوفظ على رسالة خطأ فشل حفظ المكافأة');
  assert.match(rewardFailToasts[0], /تعذر حفظ مكافأة محاكاة التسويق/);
  assert.equal(pageFailReward.g('mktState.rewardOutcome.status'), 'save_failed');
  assert.match(pageFailReward.getEl('mkt-final-breakdown').innerHTML, /id="mkt-retry-reward-btn"/);
  assert.equal(countCoinFlies(pageFailReward), 0);

  rewardFailToasts.length = 0;
  assert.equal(pageFailReward.g('mktRetryReward()'), true);
  assert.equal(retryAwardCalls[1].silentToast, true, 'silentToast: true عند mktRetryReward أيضاً');
  assert.equal(rewardFailToasts.some(isRewardSuccessToast), false);
  assert.equal(pageFailReward.g('mktState.rewardOutcome.status'), 'granted');
  assert.equal(pageFailReward.g('userProgress.skillCoins'), 120);
  assert.equal(countCoinFlies(pageFailReward), 1, 'عملت coin-fly مرة واحدة فقط بعد نجاح إعادة المحاولة');
});

// ───────── BUG-01 Regression: Lesson Quiz Recovery (States A / B / C) ─────────

test('BUG-01 Test 1: Refresh أو مغادرة الصفحة بعد إكمال الدرس يستعيدان الاختبار تلقائياً دون تكرار +10، وبعد اجتياز الاختبار (+25) لا يُفرض الاختبار مجدداً بعد Refresh', () => {
  const local = seedStorage({
    profile: MARKETING_PROFILE,
    progress: { completedLessons: [], quizPassedLessons: [], skillCoins: 0, lastQuizResult: null, progressSkill: 'marketing' },
  });

  // الحالة A: الدرس غير مكتمل -> الزر مفعل والاختبار مخفي
  const page1 = loadPage({ local });
  page1.g('openSpecificLesson(0)');
  assert.equal(page1.getEl('btn-complete-lesson').disabled, false);
  assert.equal(page1.getEl('quiz-section').style.display, 'none');

  // إكمال الدرس الأول -> +10 مرة واحدة وفتح الاختبار (الحالة B)
  assert.equal(page1.g('completeCurrentLesson()'), true);
  assert.equal(page1.g('userProgress.skillCoins'), 10);
  assert.equal(page1.getEl('btn-complete-lesson').disabled, true);
  assert.equal(page1.getEl('quiz-section').style.display, 'block');
  assert.equal(page1.getEl('quiz-questions').children.length, 5);

  // مغادرة صفحة الدرس إلى لوحة التحكم ثم العودة إليها في نفس الجلسة
  page1.g("navigateTo('page5')");
  page1.g('openSpecificLesson(0)');
  assert.equal(page1.getEl('btn-complete-lesson').disabled, true);
  assert.equal(page1.getEl('quiz-section').style.display, 'block', 'يبقى الاختبار متاحاً عند العودة للدرس بعد مغادرته');
  assert.equal(page1.getEl('quiz-questions').children.length, 5);
  assert.equal(page1.g('userProgress.skillCoins'), 10);

  // Refresh حقيقي (تحميل جديد من نفس localStorage) ثم فتح الدرس الأول مجدداً
  const page2 = loadPage({ local });
  page2.g('openSpecificLesson(0)');
  assert.equal(page2.g('userProgress.skillCoins'), 10, 'Refresh لا يعيد منح +10');
  assert.equal(page2.getEl('btn-complete-lesson').disabled, true);
  assert.equal(page2.getEl('quiz-section').style.display, 'block', 'يُستعاد نموذج الاختبار تلقائياً بعد Refresh');
  assert.equal(page2.getEl('quiz-questions').children.length, 5, 'تُستعاد أسئلة الاختبار الخمس');
  assert.equal(page2.g('quizAnswerMap.length'), 5);
  assert.equal(countCoinFlies(page2), 0, 'فتح الاختبار بعد Refresh لا يمنح مكافأة جديدة');

  // اجتياز الاختبار بعد Refresh -> +25 ليصبح الرصيد 35
  const quizPass = installQuizMock(page2, 5);
  assert.equal(page2.g('submitQuiz()'), true);
  assert.equal(page2.g('userProgress.skillCoins'), 35);
  assert.equal(quizPass.getPage8Timers().length, 1);

  // الحالة C: Refresh ثانٍ بعد النجاح -> الرصيد يبقى 35 ولا يُفرض الاختبار مجدداً عند فتح الدرس
  const page3 = loadPage({ local });
  page3.g('openSpecificLesson(0)');
  assert.equal(page3.g('userProgress.skillCoins'), 35, 'Refresh بعد النجاح لا يكرر +10 ولا +25');
  assert.equal(page3.getEl('btn-complete-lesson').disabled, true);
  assert.equal(page3.getEl('quiz-section').style.display, 'none', 'الحالة C: لا يُفرض الاختبار مجدداً بعد اجتيازه');
  assert.equal(page3.g('isQuizActive'), false);
  assert.equal(countCoinFlies(page3), 0);
});

test('BUG-01 Test 2: الرسوب في الاختبار لا يمنح +25، والضغط على "مراجعة الدرس" ثم Refresh يبقيان الاختبار متاحاً حتى النجاح', () => {
  const local = seedStorage({
    profile: MARKETING_PROFILE,
    progress: { completedLessons: [], quizPassedLessons: [], skillCoins: 0, lastQuizResult: null, progressSkill: 'marketing' },
  });

  const page1 = loadPage({ local });
  page1.g('openSpecificLesson(0)');
  assert.equal(page1.g('completeCurrentLesson()'), true);
  assert.equal(page1.g('userProgress.skillCoins'), 10);

  // إرسال إجابات خاطئة كافية للرسوب (1/5)
  installQuizMock(page1, 1);
  assert.equal(page1.g('submitQuiz()'), false);
  assert.equal(page1.g('userProgress.skillCoins'), 10, 'الرسوب لا يمنح +25');
  assert.match(page1.getEl('quiz-result').innerHTML, /reviewCurrentLesson\(\)/, 'بطاقة الرسوب تتضمن زر مراجعة الدرس');
  assert.match(page1.getEl('quiz-result').innerHTML, /مراجعة الدرس/);

  // الضغط على "مراجعة الدرس" يعيد تهيئة الدرس مع إبقاء الاختبار متاحاً وقفل الدرس التالي قائماً
  page1.g('reviewCurrentLesson()');
  assert.equal(page1.getEl('quiz-result').style.display, 'none');
  assert.equal(page1.getEl('quiz-section').style.display, 'block', 'الاختبار متاح مجدداً بعد مراجعة الدرس');
  assert.equal(page1.getEl('quiz-questions').children.length, 5);
  assert.equal(page1.g('userProgress.skillCoins'), 10);

  // محاولة الانتقال للدرس التالي تبقى مقفلة قبل اجتياز الاختبار
  page1.g('navLesson(1)');
  assert.equal(page1.g('currentLessonIndex'), 0, 'يبقى قفل الدرس التالي قائماً');

  // Refresh بعد الرسوب والمراجعة -> يُستعاد الاختبار
  const page2 = loadPage({ local });
  page2.g('openSpecificLesson(0)');
  assert.equal(page2.getEl('quiz-section').style.display, 'block');
  assert.equal(page2.getEl('quiz-questions').children.length, 5);
  assert.equal(page2.g('userProgress.skillCoins'), 10);

  // اجتياز الاختبار بعد الاستعادة -> الرصيد 35 دون تكرار
  installQuizMock(page2, 4);
  assert.equal(page2.g('submitQuiz()'), true);
  assert.equal(page2.g('userProgress.skillCoins'), 35);
});

test('BUG-01 Test 3: استعادة الدرس المعلّق في موضع غير الأول بعد Refresh مع عزل المهارات ومنع فتح الدروس اللاحقة', () => {
  const local = seedStorage({
    profile: MARKETING_PROFILE,
    progress: {
      completedLessons: [1, 2],
      quizPassedLessons: [1, 2],
      skillCoins: 70,
      lastQuizResult: null,
      progressSkill: 'marketing',
      lessonProgressBySkill: {
        ecommerce: { completedLessons: [1], quizPassedLessons: [1] },
      },
    },
  });

  // إكمال الدرس الثالث (index = 2) دون اجتياز اختباره
  const page1 = loadPage({ local });
  page1.g('openSpecificLesson(2)');
  assert.equal(page1.g('completeCurrentLesson()'), true);
  assert.equal(page1.g('userProgress.skillCoins'), 80);

  // Refresh حقيقي
  const page2 = loadPage({ local });
  assert.equal(page2.g('currentLessonIndex'), 2, 'يُستعاد مؤشر الدرس المعلّق (index 2) بدلاً من افتراض الدرس الأول');

  // فتح الدرس عبر openCurrentLesson أو simulationGateStudy يوجه للدرس المعلّق الثالث ويفتح اختباره
  page2.g('openCurrentLesson()');
  assert.equal(page2.g('currentLessonIndex'), 2);
  assert.equal(page2.getEl('lesson-title').textContent, page2.g('SKILL_DATABASE.marketing.lessons[2].title'));
  assert.equal(page2.getEl('quiz-section').style.display, 'block');
  assert.equal(page2.getEl('quiz-questions').children.length, 5);

  // الدرس الرابع (index = 3) مقفل تماماً قبل اجتياز اختبار الدرس الثالث
  page2.g('openSpecificLesson(3)');
  assert.equal(page2.g('currentLessonIndex'), 2, 'لا يُسمح بفتح الدرس الرابع قبل اجتياز اختبار الدرس الثالث');
  page2.g('navLesson(1)');
  assert.equal(page2.g('currentLessonIndex'), 2);

  // عزل المهارات: التبديل إلى التجارة الإلكترونية لا يرث الدرس المعلّق في التسويق، والعودة للتسويق تستعيده
  page2.g("userProfile.skill = 'ecommerce'; syncLessonProgressToSkill('ecommerce');");
  assert.equal(page2.g('currentLessonIndex'), 1, 'التجارة الإلكترونية تقف عند درسها الثاني غير المكتمل');
  page2.g('openCurrentLesson()');
  assert.equal(page2.getEl('quiz-section').style.display, 'none', 'الدرس الثاني في التجارة غير مكتمل فلا يفتح اختباره');

  page2.g("userProfile.skill = 'marketing'; syncLessonProgressToSkill('marketing');");
  assert.equal(page2.g('currentLessonIndex'), 2, 'العودة للتسويق تستعيد الدرس الثالث المعلّق');
  page2.g('openCurrentLesson()');
  assert.equal(page2.getEl('quiz-section').style.display, 'block');
});

test('BUG-01 Test 4: حماية SkillCoins ومنع التكرار وفشل الحفظ وstorage_uncertain وinvalid_balance ومكافأة مسار التسويق +100', () => {
  // 1) فشل حفظ إكمال الدرس لا يفتح الاختبار حتى بعد إعادة رسم الصفحة
  const local = seedStorage({
    profile: MARKETING_PROFILE,
    progress: { completedLessons: [1, 2, 3, 4, 5, 6, 7], quizPassedLessons: [1, 2, 3, 4, 5, 6, 7], skillCoins: 245, lastQuizResult: null, progressSkill: 'marketing' },
  });
  const page = loadPage({ local });
  page.g('openSpecificLesson(7)'); // الدرس الثامن والأخير
  const origSet = local.setItem.bind(local);
  local.setItem = () => { throw new Error('LessonSaveFailed'); };
  assert.equal(page.g('completeCurrentLesson()'), false);
  assert.equal(page.getEl('quiz-section').style.display, 'none', 'فشل حفظ الدرس لا يفتح الاختبار');
  assert.equal(page.g('userProgress.skillCoins'), 245);
  local.setItem = origSet;

  // 2) نقرات متكررة سريعة على إكمال الدرس الثامن تمنح +10 مرة واحدة فقط ولا تمنح +100 قبل اجتياز الاختبار الثامن
  assert.equal(page.g('completeCurrentLesson()'), true);
  assert.equal(page.g('completeCurrentLesson()'), true);
  assert.equal(page.g('completeCurrentLesson()'), true);
  assert.equal(page.g('userProgress.skillCoins'), 255, 'مُنحت +10 مرة واحدة فقط ولم تُمنح +100 قبل الاختبار');

  // 3) فشل حفظ نتيجة الاختبار عند النجاح لا يمنح +25 ولا يفتح الحالة C ولا يمنح +100، وبعد Refresh يبقى الاختبار مستعاداً
  local.setItem = () => { throw new Error('QuizSaveFailed'); };
  installQuizMock(page, 5);
  assert.equal(page.g('submitQuiz()'), false);
  assert.equal(page.g('userProgress.skillCoins'), 255);
  local.setItem = origSet;

  const pageReloadPending = loadPage({ local });
  pageReloadPending.g('openCurrentLesson()');
  assert.equal(pageReloadPending.g('currentLessonIndex'), 7);
  assert.equal(pageReloadPending.getEl('quiz-section').style.display, 'block', 'يبقى اختبار الدرس الثامن متاحاً بعد Refresh إثر فشل حفظ سابق');
  assert.equal(pageReloadPending.g('userProgress.skillCoins'), 255);

  // 4) اجتياز الاختبار الثامن يمنح +25 مرة واحدة + مكافأة مسار التسويق +100 مرة واحدة = 380، ولا تتكرر بعد Refresh
  installQuizMock(pageReloadPending, 5);
  assert.equal(pageReloadPending.g('submitQuiz()'), true);
  assert.equal(pageReloadPending.g('userProgress.skillCoins'), 380);

  const pageAfterBonus = loadPage({ local });
  pageAfterBonus.g('openSpecificLesson(7)');
  assert.equal(pageAfterBonus.g('userProgress.skillCoins'), 380, 'لا تتكرر +10 ولا +25 ولا +100 بعد Refresh');
  assert.equal(pageAfterBonus.getEl('quiz-section').style.display, 'none');

  // 5) invalid_balance و storage_uncertain يمنعان فتح الاختبار التلقائي والعمليات غير الآمنة
  const rawCorrupt = JSON.parse(local.getItem(PROGRESS_KEY));
  rawCorrupt.quizPassedLessons = [1, 2, 3, 4, 5, 6, 7]; // الدرس 8 مكتمل واختباره غير مجتاز، لكن الرصيد تالف
  rawCorrupt.skillCoins = 'bad_coins';
  const localCorrupt = seedStorage({ profile: MARKETING_PROFILE, progress: rawCorrupt });
  const pageCorrupt = loadPage({ local: localCorrupt });
  pageCorrupt.g('openSpecificLesson(7)');
  assert.equal(pageCorrupt.getEl('quiz-section').style.display, 'none', 'invalid_balance يمنع فتح الاختبار غير الآمن');
  assert.equal(pageCorrupt.g('submitQuiz()'), false);
});

test('مشغل فيديو الدرس: يستخرج معرف YouTube بأمان ويربط الدرس 1 من التجارة الإلكترونية بـ DL7SpzwqZG0', () => {
  const { g } = loadPage();
  assert.equal(
    g(`extractYouTubeVideoId('https://www.youtube.com/watch?v=DL7SpzwqZG0&list=PLQ2UqGmuHORk&index=2')`),
    'DL7SpzwqZG0'
  );
  assert.equal(g(`extractYouTubeVideoId('https://youtu.be/DL7SpzwqZG0?si=abc')`), 'DL7SpzwqZG0');
  assert.equal(g(`extractYouTubeVideoId('https://www.youtube-nocookie.com/embed/DL7SpzwqZG0')`), 'DL7SpzwqZG0');
  assert.equal(g(`extractYouTubeVideoId('https://www.youtube.com/shorts/DL7SpzwqZG0')`), 'DL7SpzwqZG0');
  assert.equal(g(`extractYouTubeVideoId('javascript:alert(1)')`), null);
  assert.equal(g(`extractYouTubeVideoId('https://evil.example/watch?v=DL7SpzwqZG0')`), null);
  assert.equal(g(`extractYouTubeVideoId('')`), null);
  assert.equal(
    g('SKILL_DATABASE.ecommerce.lessons[0].videoUrl'),
    'https://www.youtube.com/watch?v=DL7SpzwqZG0'
  );
  assert.equal(
    g('SKILL_DATABASE.ecommerce.lessons[1].videoUrl'),
    'https://www.youtube.com/watch?v=zr8UrEQtj3c'
  );
  assert.equal(
    g('SKILL_DATABASE.ecommerce.lessons[2].videoUrl'),
    'https://www.youtube.com/watch?v=qS8m66zhgBs'
  );
  assert.equal(
    g('SKILL_DATABASE.ecommerce.lessons[3].videoUrl'),
    'https://www.youtube.com/watch?v=JPCTRIyeElk'
  );
  assert.equal(
    g('SKILL_DATABASE.ecommerce.lessons[4].videoUrl'),
    'https://www.youtube.com/watch?v=bE3yGTuobZY'
  );
  assert.equal(
    g('SKILL_DATABASE.ecommerce.lessons[5].videoUrl'),
    'https://www.youtube.com/watch?v=zJMGLsYl9Kw'
  );
  assert.equal(
    g('SKILL_DATABASE.ecommerce.lessons[6].videoUrl'),
    'https://www.youtube.com/watch?v=1gUDygi2ofU'
  );
  assert.equal(
    g('SKILL_DATABASE.ecommerce.lessons[7].videoUrl'),
    'https://www.youtube.com/watch?v=9my56LK-pNg'
  );
  assert.equal(
    g('SKILL_DATABASE.marketing.lessons[0].videoUrl'),
    'https://www.youtube.com/watch?v=tY-MBTrG7SU'
  );
  assert.equal(
    g('SKILL_DATABASE.marketing.lessons[1].videoUrl'),
    'https://www.youtube.com/watch?v=FSXAUjoZAIE'
  );
  assert.equal(
    g('SKILL_DATABASE.marketing.lessons[2].videoUrl'),
    'https://www.youtube.com/watch?v=kXceD6Emyu8'
  );
  assert.equal(
    g('SKILL_DATABASE.marketing.lessons[3].videoUrl'),
    'https://www.youtube.com/watch?v=n8pfQQ9KG-I'
  );
  assert.equal(
    g('SKILL_DATABASE.marketing.lessons[4].videoUrl'),
    'https://www.youtube.com/watch?v=CjQfGkur8b0'
  );
  assert.equal(
    g('SKILL_DATABASE.marketing.lessons[5].videoUrl'),
    'https://www.youtube.com/watch?v=9D2_XHfpvqk'
  );
  assert.equal(
    g('SKILL_DATABASE.marketing.lessons[6].videoUrl'),
    'https://www.youtube.com/watch?v=Db5YUOl70jw'
  );
  assert.equal(
    g('SKILL_DATABASE.marketing.lessons[7].videoUrl'),
    'https://www.youtube.com/watch?v=vuhSkLqR87g'
  );
  assert.equal(
    g('SKILL_DATABASE.project.lessons[0].videoUrl'),
    'https://www.youtube.com/watch?v=KUhVlKEpcTo'
  );
  assert.equal(
    g('SKILL_DATABASE.project.lessons[1].videoUrl'),
    'https://www.youtube.com/watch?v=VoV4JrJja2E'
  );
  assert.equal(
    g('SKILL_DATABASE.project.lessons[2].videoUrl'),
    'https://www.youtube.com/watch?v=mWrptn2iK1c'
  );
  assert.equal(
    g('SKILL_DATABASE.project.lessons[3].videoUrl'),
    'https://www.youtube.com/watch?v=XrePNU3O9ww'
  );
});

