'use strict';
// اختبارات متصفح حقيقية (Chromium عبر Playwright) — تعمل محلياً وفي QA V6 CI:
//   node --test e2e/qa-browser.test.cjs
// تخدم الملفات من خادم محلي على 127.0.0.1، وتُحجب كل الطلبات الخارجية (لا شبكة ولا مفاتيح).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright');

// يفحص الاحتواء بمقارنة حدود المجلد، لا بمجرد startsWith الذي يرفض أسماء داخلية مثل "..cache".
function isPathInside(basePath, targetPath) {
  const rel = path.relative(basePath, targetPath);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

// يحدد هل الوجهة الحقيقية (بعد حل الروابط الرمزية) داخل جذر المشروع الحقيقي.
function isInsideRoot(p) {
  return isPathInside(fs.realpathSync(ROOT), p);
}

// طلب خام إلى الخادم المحلي (المسار كما هو بلا تطبيع) ويعيد الحالة والمحتوى
function getRaw(rawPath) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: rawPath }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

const ROOT = path.join(__dirname, '..');
// لقطات الشاشة اختيارية: تُكتب فقط إذا حُدّد QA_SHOTS_DIR (لا تُنشأ داخل المستودع)
const SHOTS = process.env.QA_SHOTS_DIR || '';
const VIEWPORTS = [
  { name: 'phone-390x844', width: 390, height: 844 },
  { name: 'desktop-1440x900', width: 1440, height: 900 },
];
const RAW_PASSWORD = 'Hunter2-Raw-Pass';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };

let server, base;
let browserP;
const getBrowser = () => (browserP ||= chromium.launch());

test.before(async () => {
  // جذر المشروع الحقيقي (بعد حل أي روابط رمزية في مسار المشروع نفسه)
  const ROOT_REAL = fs.realpathSync(ROOT);
  server = http.createServer((req, res) => {
    const notFound = () => { res.writeHead(404); res.end('not found'); };
    // المسار الخام بدون تطبيع URL (حتى لا تختفي محاولات ../)، ثم فك الترميز
    let urlPath;
    try {
      urlPath = decodeURIComponent(req.url.split('?')[0]);
    } catch {
      res.writeHead(400); res.end('bad request'); return;
    }
    // (1) تحقق نصي: المسار المنطقي يجب أن يقع داخل ROOT
    const file = path.resolve(ROOT, urlPath === '/' ? 'index.html' : '.' + urlPath);
    if (!isPathInside(ROOT, file)) return notFound();
    if (!fs.existsSync(file)) return notFound();
    // (2) تحقق الوجهة الحقيقية: الروابط الرمزية تُحل هنا، ويجب أن تبقى الوجهة داخل جذر المشروع الحقيقي
    let real;
    try {
      real = fs.realpathSync(file);
    } catch {
      return notFound();
    }
    if (!isPathInside(ROOT_REAL, real)) return notFound();
    if (fs.statSync(real).isDirectory()) return notFound();
    res.writeHead(200, { 'content-type': TYPES[path.extname(real)] || 'application/octet-stream' });
    fs.createReadStream(real).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
});

test.after(async () => {
  if (browserP) await (await browserP).close();
  if (server) server.close();
});

// يفتح صفحة جديدة بعرض محدد ويسجل كل الأخطاء: Console وpageerror وفشل تحميل الملفات المحلية.
async function openPage(vp) {
  const browser = await getBrowser();
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, locale: 'ar' });
  const page = await context.newPage();
  const report = { consoleIssues: [], externalConsoleIssues: [], pageErrors: [], localFailures: [], blockedExternal: [], allConsole: [] };
  page.on('console', (msg) => {
    const text = msg.text();
    report.allConsole.push(`${msg.type()}: ${text}`);
    if (msg.type() === 'error' || msg.type() === 'warning') {
      const loc = msg.location().url || '';
      if (loc && !loc.startsWith(base)) {
        report.externalConsoleIssues.push({ url: loc, type: msg.type(), message: text });
      } else {
        report.consoleIssues.push(`${msg.type()}: ${text}`);
      }
    }
  });
  page.on('pageerror', (err) => report.pageErrors.push(String(err && err.message)));
  page.on('requestfailed', (req) => {
    if (req.url().startsWith(base)) report.localFailures.push(`${req.url()} ${req.failure() && req.failure().errorText}`);
  });
  page.on('response', (res) => {
    if (res.url().startsWith(base) && res.status() >= 400) report.localFailures.push(`${res.status()} ${res.url()}`);
  });
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(base)) return route.continue();
    report.blockedExternal.push(url);
    return route.abort();
  });
  await page.goto(base + '/index.html', { waitUntil: 'load' });
  return { context, page, report };
}

// يكتب بيانات localStorage ثم يعيد تحميل الصفحة ليقرأها السكربت كما يحدث لمستخدم حقيقي.
async function seedAndReload(page, items) {
  await page.evaluate((entries) => {
    localStorage.clear();
    sessionStorage.clear();
    for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
  }, items);
  await page.reload({ waitUntil: 'load' });
}

const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const shot = (page, name) => (SHOTS ? page.screenshot({ path: path.join(SHOTS, `${name}.png`), scale: 'device' }) : null);
const ALLOWED_BLOCKED_EXTERNAL_HOSTS = new Set(['fonts.googleapis.com', 'images.unsplash.com']);

function assertExternalRequestsAllowed(report) {
  const unexpectedRequests = report.blockedExternal.filter((raw) => {
    try { return !ALLOWED_BLOCKED_EXTERNAL_HOSTS.has(new URL(raw).hostname); }
    catch { return true; }
  });
  assert.deepEqual(unexpectedRequests, [], 'unexpected blocked external request host');

  const unexpectedConsole = report.externalConsoleIssues.filter((issue) => {
    try { return !ALLOWED_BLOCKED_EXTERNAL_HOSTS.has(new URL(issue.url).hostname); }
    catch { return true; }
  });
  assert.deepEqual(unexpectedConsole, [], 'unexpected external console issue host');
}

const expectClean = (report) => {
  assert.deepEqual(report.pageErrors, [], 'pageerror');
  assert.deepEqual(report.consoleIssues, [], 'console errors/warnings');
  assert.deepEqual(report.localFailures, [], 'local file load failures');
  assertExternalRequestsAllowed(report);
};
const mktIds = (page) => page.evaluate(() => SKILL_DATABASE.marketing.lessons.map((l) => l.id));

for (const vp of VIEWPORTS) {
  test(`[${vp.name}] التسجيل الجديد دون كلمة مرور، وفحص Console`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      // الوصول إلى نموذج التسجيل عبر الدالة نفسها التي يستدعيها زر «إنشاء حساب» في الصفحة 3
      await page.evaluate(() => navigateTo('page4'));
      await page.waitForSelector('#reg-name', { state: 'visible' });
      assert.equal(await page.locator('#reg-password').count(), 0, 'لا يوجد حقل كلمة مرور');
      assert.equal(await page.locator('input[type="password"]').count(), 0);
      assert.match(await page.locator('#page4').innerText(), /ليس حساباً آمناً/);
      assert.equal(await page.locator('#page4 button', { hasText: 'Google' }).first().isDisabled(), true);
      assert.equal(await noOverflow(page), true, 'لا تمرير أفقي');
      await shot(page, `${vp.name}-register`);

      await page.fill('#reg-name', 'سارة');
      await page.fill('#reg-email', 'sara@example.com');
      await page.click('text=إنشاء الملف المحلي');
      await page.waitForTimeout(300);

      const stored = await page.evaluate(() => ({
        profile: localStorage.getItem('skillcompass_profile'),
        sessionCount: sessionStorage.length,
        all: Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])),
      }));
      const profile = JSON.parse(stored.profile);
      assert.equal(profile.name, 'سارة');
      assert.equal(profile.email, 'sara@example.com');
      assert.equal(Object.prototype.hasOwnProperty.call(profile, 'password'), false);
      assert.equal(stored.sessionCount, 0, 'sessionStorage فارغ');
      for (const v of Object.values(stored.all)) assert.equal(String(v).includes(RAW_PASSWORD), false);
      assert.equal(report.allConsole.some((l) => l.includes(RAW_PASSWORD)), false);
      expectClean(report);
    } finally {
      await context.close();
    }
  });

  test(`[${vp.name}] تحديث الملف المحلي لا يصفر التقدم أو SkillCoins`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      const progress = {
        completedLessons: [2, 4], quizPassedLessons: [2], skillCoins: 40,
        lastQuizResult: { score: 8 }, progressSkill: 'marketing',
        lessonProgressBySkill: { ecommerce: { completedLessons: [7], quizPassedLessons: [7] } },
        simulationUnlocked: { marketing: true },
      };
      await seedAndReload(page, {
        skillcompass_profile: { name: 'سارة', email: 'sara@example.com', skill: 'marketing', level: 'beginner', password: RAW_PASSWORD },
        skillcompass_progress: progress,
      });
      await page.evaluate(() => navigateTo('page4'));
      await page.fill('#reg-name', 'سارة الجديدة');
      await page.fill('#reg-email', 'sara.new@example.com');
      // تغيير البريد يتطلب موافقة صريحة (هوية الملف): نوافق هنا صراحة
      page.once('dialog', (d) => d.accept());
      await page.click('text=إنشاء الملف المحلي');
      await page.waitForSelector('#page5.active', { state: 'visible' });

      const saved = await page.evaluate(() => ({
        profile: JSON.parse(localStorage.getItem('skillcompass_profile')),
        progress: JSON.parse(localStorage.getItem('skillcompass_progress')),
        coins: userProgress.skillCoins,
      }));
      assert.equal(saved.profile.name, 'سارة الجديدة');
      assert.equal(saved.profile.email, 'sara.new@example.com');
      assert.equal(Object.prototype.hasOwnProperty.call(saved.profile, 'password'), false);
      assert.deepEqual(saved.progress, progress, 'تحديث الملف لا يغيّر أي حقل في التقدم');
      assert.equal(saved.coins, 40);
      expectClean(report);
    } finally {
      await context.close();
    }
  });

  test(`[${vp.name}] Migration لملف قديم يحتوي password مع الحفاظ على التقدم وSkillCoins`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      const progress = JSON.stringify({ completedLessons: [1, 2], quizPassedLessons: [1], skillCoins: 35, lastQuizResult: null });
      await seedAndReload(page, {
        skillcompass_profile: { name: 'سارة', email: 'sara@example.com', skill: 'marketing', level: 'beginner', password: RAW_PASSWORD },
        skillcompass_progress: progress,
      });
      const r = await page.evaluate(() => ({
        profile: JSON.parse(localStorage.getItem('skillcompass_profile')),
        progress: JSON.parse(localStorage.getItem('skillcompass_progress')),
        coins: userProgress.skillCoins,
        completed: userProgress.completedLessons,
        legacyCompleted: userProgress.legacyUnassignedProgress.completedLessons,
        legacyPassed: userProgress.legacyUnassignedProgress.quizPassedLessons,
        all: Object.values(Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)]))).join('\n'),
      }));
      assert.equal(Object.prototype.hasOwnProperty.call(r.profile, 'password'), false);
      assert.equal(r.profile.name, 'سارة');
      assert.equal(r.profile.email, 'sara@example.com');
      assert.equal(r.profile.skill, 'marketing');
      assert.deepEqual(r.progress.completedLessons, [], 'التقدم غير المنسوب لا يُمنح تلقائياً لمهارة');
      assert.deepEqual(r.progress.quizPassedLessons, []);
      assert.deepEqual(r.legacyCompleted, [1, 2], 'التقدم القديم محفوظ للاستعادة لاحقاً');
      assert.deepEqual(r.legacyPassed, [1]);
      assert.equal(r.progress.skillCoins, 35);
      assert.equal(r.coins, 35);
      assert.deepEqual(r.completed, []);
      assert.equal(r.all.includes(RAW_PASSWORD), false);
      assert.equal(report.allConsole.some((l) => l.includes(RAW_PASSWORD)), false);
      expectClean(report);
    } finally {
      await context.close();
    }
  });

  test(`[${vp.name}] رحلة التسويق: رصيد صفر ← الدروس ← كسب العملات ← العودة ← خصم مرة واحدة ← متابعة`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      await seedAndReload(page, {
        skillcompass_profile: { name: 'سارة', email: 'sara@example.com', skill: 'marketing', level: 'beginner' },
        skillcompass_progress: { completedLessons: [], quizPassedLessons: [], skillCoins: 0, lastQuizResult: null, simulationUnlocked: { marketing: true } },
      });
      await page.evaluate(() => navigateTo('page10'));

      // المرحلتان 1 و2 بالنقر
      await page.locator('.product-card').first().click();
      await page.click('text=تأكيد الاختيار');
      await page.locator('#mkt-age-options .option-card').first().click();
      await page.locator('#mkt-interest-options .option-card').first().click();
      await page.click('text=تأكيد الاستهداف');

      // 1) رصيد صفر في المرحلة 3
      assert.equal(await page.locator('#mkt-no-budget').isVisible(), true);
      assert.match(await page.locator('#mkt-no-budget-title').innerText(), /0 SkillCoins/);
      assert.equal(await noOverflow(page), true, 'لا تمرير أفقي في بطاقة الرصيد صفر');
      await shot(page, `${vp.name}-marketing-zero-balance`);

      // 2) محاولة التأكيد برصيد صفر
      await page.fill('#mkt-ad-facebook', '5');
      await page.click('#mkt-confirm-budget');
      assert.match(await page.locator('#mkt-error-budget').innerText(), /رصيدك الحالي 0 SkillCoins/);
      assert.equal(await page.evaluate(() => userProgress.skillCoins), 0);

      // 3) الذهاب إلى الدروس
      await page.click('#mkt-go-lessons');
      assert.equal(await page.evaluate(() => document.getElementById('page6').classList.contains('active')), true);
      assert.ok((await page.locator('#lesson-title').innerText()).trim().length > 0);

      // 4) كسب العملات من درس حقيقي
      await page.click('#btn-complete-lesson');
      assert.equal(await page.evaluate(() => userProgress.skillCoins), 10);

      // 5) العودة للمحاكاة: الرسالة تختفي والرصيد يتحدث واختيارات الإنفاق محفوظة
      await page.evaluate(() => navigateTo('page10'));
      assert.equal(await page.locator('#mkt-no-budget').isVisible(), false);
      assert.equal(await page.locator('#mkt-budget').innerText(), '10');
      assert.equal(await page.inputValue('#mkt-ad-facebook'), '5');

      // 6) إنفاق أعلى من الرصيد: يُرفض
      await page.fill('#mkt-ad-facebook', '6');
      await page.fill('#mkt-ad-instagram', '5');
      await page.click('#mkt-confirm-budget');
      assert.match(await page.locator('#mkt-error-budget').innerText(), /لا يمكن أن يتجاوز الإنفاق/);
      assert.equal(await page.evaluate(() => userProgress.skillCoins), 10);

      // 7) إنفاق ضمن الرصيد: خصم واحد
      await page.fill('#mkt-ad-facebook', '4');
      await page.fill('#mkt-ad-instagram', '6');
      await page.click('#mkt-confirm-budget');
      assert.equal(await page.evaluate(() => userProgress.skillCoins), 0);
      assert.equal(await page.locator('#mkt-phase-4').isVisible(), true);

      // 8) تأكيد متكرر ثم إعادة تحميل: لا خصم ثانٍ
      await page.evaluate(() => { confirmMktBudget(); mktState.phase = 3; saveMktState(); renderMarketingSim(); });
      await page.click('#mkt-confirm-budget');
      await page.reload({ waitUntil: 'load' });
      await page.evaluate(() => navigateTo('page10'));
      assert.equal(await page.evaluate(() => userProgress.skillCoins), 0, 'الخصم مرة واحدة فقط');
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('skillcompass_progress')).skillCoins), 0);

      // 9) متابعة المحاكاة: اختيار أسلوب الإعلان وإطلاقها
      await page.locator('#mkt-creative-options .option-card').first().click();
      await page.click('text=إطلاق الحملة');
      await page.waitForSelector('#mkt-phase-8', { state: 'visible', timeout: 20000 });
      await shot(page, `${vp.name}-marketing-finished`);

      expectClean(report);
    } finally {
      await context.close();
    }
  });

  test(`[${vp.name}] Refresh حقيقي: الإنفاق 5 و3 يعود، ثم درس (+10) وتأكيد يخصم 8 فيبقى 2`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      await seedAndReload(page, {
        skillcompass_profile: { name: 'سارة', email: 'sara@example.com', skill: 'marketing', level: 'beginner' },
        skillcompass_progress: { completedLessons: [], quizPassedLessons: [], skillCoins: 0, lastQuizResult: null, simulationUnlocked: { marketing: true } },
      });
      // 1) افتح المحاكاة برصيد صفر وصل إلى المرحلة 3
      await page.evaluate(() => navigateTo('page10'));
      await page.locator('.product-card').first().click();
      await page.click('text=تأكيد الاختيار');
      await page.locator('#mkt-age-options .option-card').first().click();
      await page.locator('#mkt-interest-options .option-card').first().click();
      await page.click('text=تأكيد الاستهداف');
      assert.equal(await page.locator('#mkt-no-budget').isVisible(), true);

      // 2) أدخل 5 في Facebook و3 في Instagram  3) تأكد من الحفظ
      await page.fill('#mkt-ad-facebook', '5');
      await page.fill('#mkt-ad-instagram', '3');
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('skillcompass_mktsim')).adSpend);
      assert.equal(saved.facebook, 5);
      assert.equal(saved.instagram, 3);

      // 4) Refresh حقيقي للمتصفح  5) افتح المحاكاة مجدداً
      await page.reload({ waitUntil: 'load' });
      await page.evaluate(() => navigateTo('page10'));

      // 6) القيم 5 و3 عادت (الحقول كانت ستظهر 0 لولا الاستعادة)
      assert.equal(await page.inputValue('#mkt-ad-facebook'), '5');
      assert.equal(await page.inputValue('#mkt-ad-instagram'), '3');
      assert.equal(await page.locator('#mkt-phase-3').isVisible(), true);

      // 7) اجتز درساً واكسب 10 SkillCoins
      await page.evaluate(() => goToMarketingLessons());
      await page.click('#btn-complete-lesson');
      assert.equal(await page.evaluate(() => userProgress.skillCoins), 10);

      // 8) ارجع إلى الميزانية وتأكد من بقاء القيم
      await page.evaluate(() => navigateTo('page10'));
      assert.equal(await page.inputValue('#mkt-ad-facebook'), '5');
      assert.equal(await page.inputValue('#mkt-ad-instagram'), '3');
      assert.equal(await page.locator('#mkt-budget').innerText(), '10');

      // 9) أكمل التأكيد: 10 - (5+3) = 2، خصم واحد
      await page.click('#mkt-confirm-budget');
      assert.equal(await page.evaluate(() => userProgress.skillCoins), 2);
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('skillcompass_progress')).skillCoins), 2);
      assert.equal(await page.evaluate(() => mktState.totalSpend), 8);
      assert.equal(await page.locator('#mkt-phase-4').isVisible(), true);
      assert.equal(await noOverflow(page), true);
      expectClean(report);
    } finally {
      await context.close();
    }
  });

  test(`[${vp.name}] اكتمال جميع دروس التسويق: لا عودة إلى الدرس الأول ورسالة واضحة`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      const ids = await mktIds(page);
      await seedAndReload(page, {
        skillcompass_profile: { name: 'سارة', email: 'sara@example.com', skill: 'marketing', level: 'beginner' },
        skillcompass_progress: { completedLessons: ids, quizPassedLessons: ids, skillCoins: 0, lastQuizResult: null, progressSkill: 'marketing', simulationUnlocked: { marketing: true } },
      });
      await page.evaluate(() => { navigateTo('page10'); mktState.phase = 3; saveMktState(); renderMarketingSim(); });
      assert.equal(await page.locator('#mkt-go-lessons').isVisible(), false);
      assert.match(await page.locator('#mkt-no-budget-text').innerText(), /اجتزت جميع دروس التسويق/);
      assert.equal(await noOverflow(page), true);
      await shot(page, `${vp.name}-marketing-all-passed`);

      await page.evaluate(() => goToMarketingLessons());
      assert.equal(await page.evaluate(() => document.getElementById('page6').classList.contains('active')), false);
      assert.match(await page.locator('#app-toast').innerText(), /اجتزت جميع دروس التسويق/);
      // مكافأة إكمال مسار التسويق (100) تُمنح مرة واحدة عند تحميل الصفحة لمن أكمل المسار قبل التحديث
      assert.equal(await page.evaluate(() => userProgress.skillCoins), 100);
      expectClean(report);
    } finally {
      await context.close();
    }
  });
}

// يمرّ بالويزارد الحقيقي (4 خطوات بالنقر) ويختار المهارة المطلوبة، ثم يصل إلى صفحة المسار.
async function runWizard(page, skill) {
  await page.evaluate(() => navigateTo('page2'));
  // الويزارد يبقى على خطوته الأخيرة عند العودة (سلوك الصفحة الحالي): نرجع بزر «السابق» كما يفعل المستخدم
  for (let i = 0; i < 4; i++) {
    const current = await page.evaluate(() => [...document.querySelectorAll('[id^="step-"]')].findIndex((e) => getComputedStyle(e).display !== 'none') + 1);
    if (current === 1) break;
    await page.locator(`#step-${current} button`, { hasText: 'السابق' }).click();
  }
  await page.locator('#step-1 .option-card').first().click();
  await page.locator('#step-1 button', { hasText: 'التالي' }).click();
  await page.locator(`#step-2 .option-card[onclick*="'${skill}'"]`).click();
  await page.locator('#step-2 button', { hasText: 'التالي' }).click();
  await page.locator('#step-3 .option-card').first().click();
  await page.locator('#step-3 button', { hasText: 'التالي' }).click();
  await page.locator('#step-4 .option-card').first().click();
  await page.click('text=عرض المسار التعليمي');
  await page.waitForSelector('#page3.active', { state: 'visible' });
}

for (const vp of VIEWPORTS) {
  test(`[${vp.name}] تبديل المهارة عبر الويزارد: تقدم كل مهارة يبقى منفصلاً والعملات محفوظة بعد Refresh`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      const ecomIds = [1, 2, 3, 4, 5, 6, 7, 8];
      await seedAndReload(page, {
        skillcompass_profile: { name: 'سارة', email: 'sara@example.com', skill: 'ecommerce', level: 'beginner' },
        skillcompass_progress: { completedLessons: ecomIds, quizPassedLessons: ecomIds, skillCoins: 40, lastQuizResult: null, progressSkill: 'ecommerce' },
      });

      // 1) التبديل إلى التسويق: لا اجتياز موروث، والمحاكاة مقفلة
      await runWizard(page, 'marketing');
      assert.deepEqual(await page.evaluate(() => userProgress.quizPassedLessons), []);
      await page.evaluate(() => navigateTo('page10'));
      assert.equal(await page.evaluate(() => document.getElementById('page10').classList.contains('active')), false, 'بوابة التسويق مقفلة');
      assert.equal(await page.evaluate(() => userProgress.skillCoins), 40);

      // 2) درس تسويق حقيقي: +10
      await page.evaluate(() => goToMarketingLessons());
      await page.click('#btn-complete-lesson');
      assert.equal(await page.evaluate(() => userProgress.skillCoins), 50);

      // 3) العودة إلى التجارة: تقدمها كما كان
      await runWizard(page, 'ecommerce');
      assert.deepEqual(await page.evaluate(() => userProgress.quizPassedLessons), ecomIds);
      assert.deepEqual(await page.evaluate(() => userProgress.completedLessons), ecomIds);
      assert.equal(await page.evaluate(() => userProgress.skillCoins), 50);

      // 4) Refresh ثم التسويق: تقدم التسويق (درس واحد مكتمل) محفوظ ولم يتسرب منه شيء
      await page.reload({ waitUntil: 'load' });
      const afterReload = await page.evaluate(() => ({ skill: userProfile.skill, active: userProgress.progressSkill, passed: userProgress.quizPassedLessons, coins: userProgress.skillCoins }));
      assert.equal(afterReload.skill, 'ecommerce');
      assert.equal(afterReload.active, 'ecommerce');
      assert.deepEqual(afterReload.passed, ecomIds);
      assert.equal(afterReload.coins, 50);
      await runWizard(page, 'marketing');
      assert.deepEqual(await page.evaluate(() => userProgress.completedLessons), [1], 'درس التسويق المكتمل محفوظ');
      assert.deepEqual(await page.evaluate(() => userProgress.quizPassedLessons), []);
      assert.equal(await page.evaluate(() => userProgress.skillCoins), 50);
      expectClean(report);
    } finally {
      await context.close();
    }
  });

  test(`[${vp.name}] بيانات تقدم تالفة: التطبيق يحمّل ويعمل والعملات لا تضيع`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      await seedAndReload(page, {
        skillcompass_profile: { name: 'سارة', email: 'sara@example.com', skill: 'marketing', level: 'beginner' },
        skillcompass_progress: { completedLessons: null, quizPassedLessons: 'x', skillCoins: 40, progressSkill: 'marketing', lessonProgressBySkill: 'bad' },
      });
      assert.equal(await page.evaluate(() => userProgress.skillCoins), 40);
      assert.equal(await page.locator('#header-coin-value').innerText(), '40');
      await page.evaluate(() => navigateTo('page5'));
      assert.equal(await page.evaluate(() => document.getElementById('page5').classList.contains('active')), true);
      expectClean(report);
    } finally {
      await context.close();
    }
  });

  test(`[${vp.name}] رحلة المالية الشخصية: 30 يوماً كاملة مع تجاوز اليوم 28 دون فائض ومنح المكافأة مرة واحدة بعد Refresh`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      const finIds = [1, 2, 3, 4, 5, 6, 7, 8];
      await seedAndReload(page, {
        skillcompass_profile: { name: 'ياسين', email: 'yassine@example.com', skill: 'finance', level: 'beginner' },
        skillcompass_progress: {
          completedLessons: finIds,
          quizPassedLessons: finIds,
          skillCoins: 30,
          lastQuizResult: null,
          progressSkill: 'finance',
          simulationUnlocked: { finance: true },
        },
      });

      await page.evaluate(() => navigateTo('page12'));
      await page.click('#fin_start button');

      // الأيام 1..5 بالنقر الحقيقي
      for (let d = 1; d <= 5; d++) {
        await page.click('#fin_choices button');
      }
      // اليوم 6: شراء هاتف جديد (-12,000) لخفض السيولة قبل اليوم 28
      await page.locator('#fin_choices button', { hasText: 'شراء هاتف جديد' }).click();

      // اليوم 7: تخصيص 4,300 للاحتياط
      await page.fill('#fin_r', '4300');
      await page.fill('#fin_g', '0');
      await page.click('#fin_alloc_btn');

      // الأيام 8..11
      for (let d = 8; d <= 11; d++) {
        await page.click('#fin_choices button');
      }
      // اليوم 12: دفع الالتزام كاملاً
      await page.locator('#fin_choices button', { hasText: 'دفع كامل' }).click();
      // اليوم 13
      await page.click('#fin_choices button');

      // اليوم 14: تخصيص 700 للاحتياط و3,600 للهدف
      await page.fill('#fin_r', '700');
      await page.fill('#fin_g', '3600');
      await page.click('#fin_alloc_btn');

      // الأيام 15..20
      for (let d = 15; d <= 20; d++) {
        await page.click('#fin_choices button');
      }

      // اليوم 21: تخصيص 1,325 للهدف
      await page.fill('#fin_r', '0');
      await page.fill('#fin_g', '1325');
      await page.click('#fin_alloc_btn');

      // الأيام 22..27 وصولاً إلى اليوم 28 (النقد 7,075 تحت أرضية 12,000)
      for (let d = 22; d <= 27; d++) {
        await page.click('#fin_choices button');
      }

      assert.equal(await page.locator('#fin_day').innerText(), '28');
      assert.equal(await page.locator('#fin_skip_alloc_btn').isVisible(), true);
      assert.equal(await noOverflow(page), true, 'لا تمرير أفقي في شاشة اليوم 28');
      await page.click('#fin_skip_alloc_btn');

      // اليوم 29 ثم اليوم 30 ثم الإنهاء
      assert.equal(await page.locator('#fin_day').innerText(), '29');
      await page.click('#fin_choices button');
      assert.equal(await page.locator('#fin_day').innerText(), '30');
      await page.click('#fin_choices button');

      await page.waitForSelector('#fin_report:not(.hidden)', { state: 'visible' });
      assert.equal(await page.locator('#fin-reward-value').innerText(), '+40 SkillCoins');
      assert.equal(await page.locator('#fin-reward-status').getAttribute('data-reward-status'), 'granted');
      assert.equal(await page.locator('#header-coin-value').innerText(), '70');
      assert.equal(await noOverflow(page), true, 'لا تمرير أفقي في تقرير النهاية');
      const firstRunId = await page.evaluate(() => window.SkillCompassFinance.getState().financeRunId);
      assert.equal(typeof firstRunId === 'string' && firstRunId.length > 0, true);

      // Refresh حقيقي للمتصفح على حالة انتهاء المحاكاة: يحافظ على +40 لهذه الجولة دون منح ثانٍ ودون coin-fly
      await page.reload({ waitUntil: 'load' });
      await page.evaluate(() => navigateTo('page12'));
      assert.equal(await page.locator('#fin_report').isVisible(), true);
      assert.equal(await page.locator('#fin-reward-status').getAttribute('data-reward-status'), 'restored_for_run');
      assert.equal(await page.locator('#fin-reward-value').innerText(), '+40 SkillCoins');
      assert.equal(await page.locator('.coin-fly').count(), 0, 'لا تظهر حركة coin-fly عند استعادة مكافأة بعد Refresh');
      assert.equal(await page.evaluate(() => userProgress.skillCoins), 70, 'لا تتكرر المكافأة بعد Refresh');
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('skillcompass_progress')).skillCoins), 70);
      assert.equal(await page.evaluate(() => window.activeSimContext && window.activeSimContext.simId), 'finance');

      // بدء محاولة جديدة يخفي التقرير القديم ويعيد اليوم 1 بمعرّف جولة جديد ويصفّر activeSimContext
      await page.click('#fin-new-game-btn');
      assert.equal(await page.locator('#fin_report').isVisible(), false);
      assert.equal(await page.locator('#fin_day').innerText(), '1');
      assert.equal(await page.evaluate(() => window.activeSimContext), null);
      const secondRunId = await page.evaluate(() => window.SkillCompassFinance.getState().financeRunId);
      assert.notEqual(secondRunId, firstRunId);
      expectClean(report);
    } finally {
      await context.close();
    }
  });

  test(`[${vp.name}] رحلة إدارة المشاريع: 7 أيام كاملة ومنح المكافأة مرة واحدة واستعادتها بعد Refresh وحماية التقرير السابق قبل بدء جولة جديدة`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      const pmIds = [1, 2, 3, 4, 5, 6, 7, 8];
      await seedAndReload(page, {
        skillcompass_profile: { name: 'كريم', email: 'karim@example.com', skill: 'project', level: 'beginner' },
        skillcompass_progress: {
          completedLessons: pmIds,
          quizPassedLessons: pmIds,
          skillCoins: 25,
          lastQuizResult: null,
          progressSkill: 'project',
          simulationUnlocked: { project: true },
        },
      });

      await page.evaluate(() => navigateTo('page11'));
      await page.click('#page11 .pm-option[data-b="1000"]');
      await page.click('#pm_startBtn');

      const winningChoiceMap = {
        plan: 2,
        feature: 1,
        delay: 1,
        team: 1,
        defect: 2,
        deadline: 2,
        cost: 0,
        review: 2,
      };

      for (let d = 1; d <= 7; d++) {
        const evId = await page.evaluate(() => window.SkillCompassPM.getState().current[0]);
        const idx = winningChoiceMap[evId] ?? 0;
        await page.click(`#pm_event .choice[data-i="${idx}"]`);
        if (d < 7) {
          await page.click('#pm_event #next');
        }
      }

      await page.waitForSelector('#pm_report:not(.hidden)', { state: 'visible' });
      assert.equal(await page.locator('#pm_reward').innerText(), '+60 Skill');
      assert.equal(await page.locator('#pm_reward_status').getAttribute('data-reward-status'), 'granted');
      assert.equal(await page.locator('#header-coin-value').innerText(), '85');
      assert.equal(await noOverflow(page), true, 'لا تمرير أفقي في تقرير إدارة المشاريع');

      const firstPMState = await page.evaluate(() => window.SkillCompassPM.getState());
      assert.equal(firstPMState.finished, true);
      assert.equal(firstPMState.completionPending, false);
      assert.equal(typeof firstPMState.pmRunId === 'string' && firstPMState.pmRunId.length > 0, true);

      // Refresh حقيقي للمتصفح: التقرير لا يُمسح ويحافظ على +60 Skill دون منح ثانٍ ودون coin-fly
      await page.reload({ waitUntil: 'load' });
      await page.evaluate(() => navigateTo('page11'));
      assert.equal(await page.locator('#pm_report').isVisible(), true);
      assert.equal(await page.locator('#pm_reward_status').getAttribute('data-reward-status'), 'restored_for_run');
      assert.equal(await page.locator('#pm_reward').innerText(), '+60 Skill');
      assert.equal(await page.locator('.coin-fly').count(), 0, 'لا تظهر حركة coin-fly بعد Refresh');
      assert.equal(await page.evaluate(() => userProgress.skillCoins), 85);
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('skillcompass_progress')).skillCoins), 85);
      assert.equal(await page.evaluate(() => window.activeSimContext && window.activeSimContext.simId), 'project');

      // فتح إعداد محاكاة جديدة لا يحذف التقرير المحفوظ قبل نجاح بدء الجولة الجديدة
      await page.click('#pm_again');
      assert.equal(await page.locator('#pm_start').isVisible(), true);
      assert.equal(
        await page.evaluate(() => JSON.parse(localStorage.getItem('skillcompass_pm_v1_4')).pmRunId),
        firstPMState.pmRunId
      );

      // النقر على ابدأ المشروع يستبدل الحالة ذرياً بجولة جديدة في اليوم 1 ويصفّر activeSimContext
      await page.click('#pm_startBtn');
      assert.equal(await page.locator('#pm_game').isVisible(), true);
      assert.equal(await page.locator('#pm_dayBadge').innerText(), 'اليوم 1 / 7');
      assert.equal(await page.evaluate(() => window.activeSimContext), null);
      const secondRunId = await page.evaluate(() => window.SkillCompassPM.getState().pmRunId);
      assert.notEqual(secondRunId, firstPMState.pmRunId);
      expectClean(report);
    } finally {
      await context.close();
    }
  });

  test(`[${vp.name}] رحلة التجارة الإلكترونية (sim2): استئناف جولة غير مكتملة بعد Refresh ومنح المكافأة مرة واحدة ومنع تكرارها في جولة لاحقة`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      const ecomIds = [1, 2, 3, 4, 5, 6, 7, 8];
      await seedAndReload(page, {
        skillcompass_profile: { name: 'سارة', email: 'sara@example.com', skill: 'ecommerce', level: 'beginner' },
        skillcompass_progress: {
          completedLessons: ecomIds,
          quizPassedLessons: ecomIds,
          skillCoins: 500,
          lastQuizResult: null,
          progressSkill: 'ecommerce',
          simulationUnlocked: { ecommerce: true },
        },
      });

      const playDays = async (fromDay, toDay) => {
        for (let d = fromDay; d <= toDay; d += 1) {
          if (await page.locator('#sim2-stage-market').isVisible()) {
            const restockVal = d <= 3 ? '8' : '0';
            await page.fill('#sim2-day-restock', restockVal);
            await page.fill('#sim2-day-marketing', '0');
            await page.click('#sim2-daily-controls button.btn-primary');
          }
          if (await page.locator('#sim2-stage-decision').isVisible()) {
            await page.locator('#sim2-decision-options button').first().click();
          }
        }
      };

      await page.evaluate(() => navigateTo('page9'));
      assert.equal(await page.locator('#sim2-intro-coins').innerText(), '500');
      assert.equal(await page.locator('#sim2-intro-capital').innerText(), '750');
      await page.click('#sim2-new-start-btn');

      // اختيار حافظة هاتف (cost=8)، سعر 18، مخزون 45، تسويق 50
      await page.locator('#sim2-product-grid .option-card').nth(1).click();
      await page.fill('#sim2-price-input', '18');
      await page.click('#sim2-price-confirm');
      await page.fill('#sim2-inventory-input', '45');
      await page.click('#sim2-inventory-confirm');
      await page.locator('#sim2-marketing-options .option-card').nth(1).click();
      await page.click('#sim2-stage-marketing button.btn-primary');

      // تشغيل أول يومين ثم Refresh حقيقي واستئناف الجولة المحفوظة
      await playDays(1, 2);
      const runIdBeforeReload = await page.evaluate(() => window.SkillCompassSim2.getState().sim2RunId);
      assert.equal(typeof runIdBeforeReload === 'string' && runIdBeforeReload.length > 0, true);

      await page.reload({ waitUntil: 'load' });
      await page.evaluate(() => navigateTo('page9'));
      assert.equal(await page.locator('#sim2-resume-box').isVisible(), true);
      await page.locator('#sim2-resume-box button').first().click();
      assert.equal(await page.evaluate(() => window.SkillCompassSim2.getState().sim2RunId), runIdBeforeReload);
      assert.equal(await page.evaluate(() => window.SkillCompassSim2.getState().day), 3);

      // إكمال الأيام 3..5 حتى التقرير النهائي
      await playDays(3, 5);
      await page.waitForSelector('#sim2-stage-final', { state: 'visible' });
      assert.equal(await page.locator('#sim2-reward-status').getAttribute('data-reward-status'), 'granted');
      const grantedAmount = await page.evaluate(() => window.SkillCompassSim2.getState().rewardOutcome.amount);
      assert.equal(grantedAmount > 0, true);
      assert.equal(await page.locator('#header-coin-value').innerText(), String(500 + grantedAmount));
      assert.equal(await page.evaluate(() => window.activeSimContext && window.activeSimContext.simId), 'ecommerce');
      assert.equal(await noOverflow(page), true, 'لا تمرير أفقي في شاشة نهاية التجارة الإلكترونية');

      // Refresh بعد اكتمال الجولة ثم لعب جولة ثانية كاملة للتحقق من already_claimed وعدم تكرار المكافأة أو coin-fly
      await page.reload({ waitUntil: 'load' });
      await page.evaluate(() => navigateTo('page9'));
      assert.equal(await page.locator('#sim2-resume-box').isVisible(), false);
      assert.equal(await page.locator('#sim2-intro-coins').innerText(), String(500 + grantedAmount));
      await page.click('#sim2-new-start-btn');
      await page.locator('#sim2-product-grid .option-card').nth(1).click();
      await page.fill('#sim2-price-input', '18');
      await page.click('#sim2-price-confirm');
      await page.fill('#sim2-inventory-input', '45');
      await page.click('#sim2-inventory-confirm');
      await page.locator('#sim2-marketing-options .option-card').nth(1).click();
      await page.click('#sim2-stage-marketing button.btn-primary');
      await playDays(1, 5);

      await page.waitForSelector('#sim2-stage-final', { state: 'visible' });
      assert.equal(await page.locator('#sim2-reward-status').getAttribute('data-reward-status'), 'already_claimed');
      assert.equal(await page.locator('.coin-fly').count(), 0, 'لا تظهر حركة عملات في الجولة المكررة');
      assert.equal(await page.evaluate(() => userProgress.skillCoins), 500 + grantedAmount);
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('skillcompass_progress')).skillCoins), 500 + grantedAmount);
      expectClean(report);
    } finally {
      await context.close();
    }
  });

  test(`[${vp.name}] استعادة التجارة الإلكترونية (sim2) بعد Refresh حقيقي لحالات completionPending وinvalid_balance دون إعادة اليوم الخامس`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      const ecomIds = [1, 2, 3, 4, 5, 6, 7, 8];
      await seedAndReload(page, {
        skillcompass_profile: { name: 'سارة', email: 'sara@example.com', skill: 'ecommerce', level: 'beginner' },
        skillcompass_progress: {
          completedLessons: ecomIds,
          quizPassedLessons: ecomIds,
          skillCoins: 400,
          lastQuizResult: null,
          progressSkill: 'ecommerce',
          simulationUnlocked: { ecommerce: true },
        },
      });

      const playDays = async (fromDay, toDay) => {
        for (let d = fromDay; d <= toDay; d += 1) {
          if (await page.locator('#sim2-stage-market').isVisible()) {
            await page.fill('#sim2-day-restock', d <= 3 ? '8' : '0');
            await page.fill('#sim2-day-marketing', '0');
            await page.click('#sim2-daily-controls button.btn-primary');
          }
          if (await page.locator('#sim2-stage-decision').isVisible()) {
            await page.locator('#sim2-decision-options button').first().click();
          }
        }
      };

      // 1) سيناريو نجاح حفظ المكافأة وفشل حفظ التقرير النهائي ثم Refresh حقيقي
      await page.evaluate(() => navigateTo('page9'));
      await page.click('#sim2-new-start-btn');
      await page.locator('#sim2-product-grid .option-card').nth(1).click();
      await page.fill('#sim2-price-input', '18');
      await page.click('#sim2-price-confirm');
      await page.fill('#sim2-inventory-input', '45');
      await page.click('#sim2-inventory-confirm');
      await page.locator('#sim2-marketing-options .option-card').nth(1).click();
      await page.click('#sim2-stage-marketing button.btn-primary');

      await playDays(1, 4);
      await page.evaluate(() => {
        const origSet = Storage.prototype.setItem;
        window.__origSetSim2 = origSet;
        Storage.prototype.setItem = function (k, v) {
          if (k === 'skillcompass_ecom_v3' && String(v).includes('"status":"done"')) {
            throw new Error('BrowserFinalSaveFailure');
          }
          return origSet.call(this, k, v);
        };
      });
      await playDays(5, 5);
      await page.evaluate(() => {
        if (window.__origSetSim2) Storage.prototype.setItem = window.__origSetSim2;
      });

      const beforeReloadSnap = await page.evaluate(() => ({
        runId: window.SkillCompassSim2.getState().sim2RunId,
        dailyResults: window.SkillCompassSim2.getState().dailyResults,
        decisions: window.SkillCompassSim2.getState().decisions,
        coinsInStorage: JSON.parse(localStorage.getItem('skillcompass_progress')).skillCoins,
      }));
      assert.equal(beforeReloadSnap.dailyResults.length, 5);
      assert.equal(beforeReloadSnap.coinsInStorage > 400, true);
      assert.equal(await page.locator('.coin-fly').count(), 0);
      assert.equal(report.consoleIssues.some((m) => m.includes('[Sim2]') && m.includes('write_failed')), true);
      report.consoleIssues.length = 0;

      await page.reload({ waitUntil: 'load' });
      await page.evaluate(() => navigateTo('page9'));
      assert.equal(await page.locator('#sim2-pending-finalize-box').isVisible(), true);
      await page.click('#sim2-retry-finalize-btn');
      await page.waitForSelector('#sim2-stage-final', { state: 'visible' });
      assert.equal(await page.locator('#sim2-reward-status').getAttribute('data-reward-status'), 'restored_for_run');
      assert.equal(await page.locator('.coin-fly').count(), 0, 'لا تظهر coin-fly عند الاستعادة بعد Refresh');
      const afterReloadSnap = await page.evaluate(() => ({
        runId: window.SkillCompassSim2.getState().sim2RunId,
        dailyResults: window.SkillCompassSim2.getState().dailyResults,
        decisions: window.SkillCompassSim2.getState().decisions,
        coinsInStorage: JSON.parse(localStorage.getItem('skillcompass_progress')).skillCoins,
      }));
      assert.deepEqual(afterReloadSnap, beforeReloadSnap, 'تطابق تام للنتائج والقرارات والرصيد بعد Refresh');
      assert.equal(await noOverflow(page), true);
      expectClean(report);

      // 2) سيناريو invalid_balance ثم Refresh حقيقي ثم إصلاح الرصيد وإعادة المحاولة دون إعادة الجولة
      await seedAndReload(page, {
        skillcompass_profile: { name: 'سارة', email: 'sara@example.com', skill: 'ecommerce', level: 'beginner' },
        skillcompass_progress: {
          completedLessons: ecomIds,
          quizPassedLessons: ecomIds,
          skillCoins: 250,
          lastQuizResult: null,
          progressSkill: 'ecommerce',
          simulationUnlocked: { ecommerce: true },
        },
      });
      await page.evaluate(() => navigateTo('page9'));
      await page.click('#sim2-new-start-btn');
      await page.locator('#sim2-product-grid .option-card').nth(1).click();
      await page.fill('#sim2-price-input', '18');
      await page.click('#sim2-price-confirm');
      await page.fill('#sim2-inventory-input', '45');
      await page.click('#sim2-inventory-confirm');
      await page.locator('#sim2-marketing-options .option-card').nth(1).click();
      await page.click('#sim2-stage-marketing button.btn-primary');
      await playDays(1, 4);

      await page.evaluate(() => {
        const p = JSON.parse(localStorage.getItem('skillcompass_progress'));
        p.skillCoins = -10;
        localStorage.setItem('skillcompass_progress', JSON.stringify(p));
      });
      await playDays(5, 5);
      await page.waitForSelector('#sim2-stage-final', { state: 'visible' });
      assert.equal(await page.locator('#sim2-reward-status').getAttribute('data-reward-status'), 'invalid_balance');
      const expectedRetryReward = await page.evaluate(() => window.SkillCompassSim2.getState().rewardResult.reward);
      assert.equal(expectedRetryReward > 0, true);
      assert.equal(report.consoleIssues.some((m) => m.includes('[SkillCoins]') && m.includes('negative')), true);
      report.consoleIssues.length = 0;

      // إصلاح الرصيد ثم Refresh حقيقي: شاشة التقرير تظل حاضرة مع زر إعادة المحاولة
      await page.evaluate(() => {
        const p = JSON.parse(localStorage.getItem('skillcompass_progress'));
        p.skillCoins = 250;
        localStorage.setItem('skillcompass_progress', JSON.stringify(p));
      });
      await page.reload({ waitUntil: 'load' });
      await page.evaluate(() => navigateTo('page9'));
      assert.equal(await page.locator('#sim2-stage-final').isVisible(), true);
      assert.equal(await page.locator('#sim2-reward-status').getAttribute('data-reward-status'), 'invalid_balance');
      await page.click('#sim2-retry-reward-btn');
      assert.equal(await page.locator('#sim2-reward-status').getAttribute('data-reward-status'), 'granted');
      assert.equal(await page.locator('#header-coin-value').innerText(), String(250 + expectedRetryReward));
      assert.equal(await noOverflow(page), true);
      expectClean(report);
    } finally {
      await context.close();
    }
  });
}

for (const vp of VIEWPORTS) {
  test(`[${vp.name}] المرحلة 5: الدروس (+10) والاختبارات (+25) وسلسلة الـ 7 خطوات لـ mktConfirmedBudget عبر حفظ لاحق و Refresh حقيقي`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      await seedAndReload(page, {
        skillcompass_profile: { name: 'سارة', email: 'sara@example.com', skill: 'marketing', level: 'beginner' },
        skillcompass_progress: {
          completedLessons: [],
          quizPassedLessons: [],
          skillCoins: 0,
          lastQuizResult: null,
          progressSkill: 'marketing',
          simulationUnlocked: { marketing: true },
        },
      });

      // 1) الدرس الأول: فشل الحفظ يمنع +10 ويمنع فتح الاختبار، ثم نجاح الحفظ يمنح +10 ويفتح الاختبار
      await page.evaluate(() => openSpecificLesson(0));
      await page.waitForSelector('#page6.active', { state: 'visible' });

      await page.evaluate(() => {
        window.__origSetItemMkt = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) {
          if (k === 'skillcompass_progress') throw new Error('LessonSaveFailed');
          return window.__origSetItemMkt.call(this, k, v);
        };
      });
      await page.evaluate(() => completeCurrentLesson());
      assert.equal(await page.locator('#header-coin-value').innerText(), '0');
      assert.equal(await page.locator('#quiz-section').isVisible(), false, 'لا يفتح الاختبار عند فشل حفظ الدرس');
      assert.equal(report.consoleIssues.some((m) => m.includes('[SkillCoins]') && m.includes('write_failed')), true);
      report.consoleIssues.length = 0;

      await page.evaluate(() => {
        Storage.prototype.setItem = window.__origSetItemMkt;
      });
      await page.evaluate(() => completeCurrentLesson());
      assert.equal(await page.locator('#header-coin-value').innerText(), '10');
      assert.equal(await page.locator('#quiz-section').isVisible(), true);

      // 2) الاختبار الأول: فشل الحفظ لا يعرض +25 ولا ينتقل إلى page8، ثم نجاح الحفظ يمنح +25 ذرياً مع lastQuizResult
      const selectAllCorrectAnswers = async () => {
        await page.evaluate(() => {
          const lesson = SKILL_DATABASE[userProfile.skill].lessons[currentLessonIndex];
          lesson.quiz.forEach((q, i) => {
            const correctDisplayIdx = quizAnswerMap[i].indexOf(q.ans);
            const radio = document.querySelector(`input[name="q${i}"][value="${correctDisplayIdx}"]`);
            if (radio) radio.click();
          });
        });
      };
      await selectAllCorrectAnswers();

      await page.evaluate(() => {
        Storage.prototype.setItem = function (k, v) {
          if (k === 'skillcompass_progress') throw new Error('QuizSaveFailed');
          return window.__origSetItemMkt.call(this, k, v);
        };
      });
      await page.evaluate(() => submitQuiz());
      const failedQuizText = await page.locator('#quiz-result').innerText();
      assert.equal(failedQuizText.includes('+25 SkillCoins'), false, 'لا يعرض +25 عند فشل الحفظ');
      assert.equal(await page.locator('#header-coin-value').innerText(), '10');
      await page.waitForTimeout(2200);
      assert.equal(await page.locator('#page6.active').isVisible(), true, 'لم ينتقل إلى page8 عند فشل حفظ الاختبار');
      assert.equal(report.consoleIssues.some((m) => m.includes('[SkillCoins]') && m.includes('write_failed')), true);
      report.consoleIssues.length = 0;

      await page.evaluate(() => {
        Storage.prototype.setItem = window.__origSetItemMkt;
        renderQuizForm();
      });
      await selectAllCorrectAnswers();
      await page.evaluate(() => submitQuiz());
      assert.match(await page.locator('#quiz-result').innerText(), /\+25 SkillCoins/);
      assert.equal(await page.locator('#header-coin-value').innerText(), '35');
      await page.waitForSelector('#page8.active', { state: 'visible', timeout: 5000 });
      assert.match(await page.locator('#plan-subtitle').innerText(), /100%/);

      // 3) سلسلة الـ 7 خطوات الإلزامية لـ mktConfirmedBudget في المتصفح الحقيقي:
      // الرصيد الآن 35 — نخصص كامل الرصيد (35) في الحملة، ونسقط حفظ mktState المؤكد بعد نجاح خصم الرصيد!
      await page.evaluate(() => navigateTo('page10'));
      await page.waitForSelector('#mkt-phase-1', { state: 'visible' });
      await page.locator('#mkt-campaigns-grid .product-card').nth(1).click(); // food
      await page.locator('#mkt-phase-1 button.btn-primary').click();
      await page.locator('#mkt-age-options .option-card', { hasText: '18-45' }).click();
      await page.locator('#mkt-interest-options .option-card').nth(1).click(); // food
      await page.locator('#mkt-phase-2 button.btn-primary').click();
      await page.waitForSelector('#mkt-phase-3', { state: 'visible' });

      await page.fill('#mkt-ad-facebook', '15');
      await page.fill('#mkt-ad-google', '20');
      await page.evaluate(() => {
        Storage.prototype.setItem = function (k, v) {
          if (k === 'skillcompass_mktsim' && v.includes('"budgetConfirmed":true')) {
            throw new Error('PostDeductMktSaveFailed');
          }
          return window.__origSetItemMkt.call(this, k, v);
        };
      });

      const budgetOk = await page.evaluate(() => confirmMktBudget());
      assert.equal(budgetOk, false);
      assert.equal(report.consoleIssues.some((m) => m.includes('[MarketingSim]') && m.includes('write_failed')), true);
      report.consoleIssues.length = 0;

      await page.evaluate(() => {
        Storage.prototype.setItem = window.__origSetItemMkt;
      });

      // التحقق من الخطوات 1-4 في التخزين
      const midSnap = await page.evaluate(() => ({
        mkt: JSON.parse(localStorage.getItem('skillcompass_mktsim')),
        progress: JSON.parse(localStorage.getItem('skillcompass_progress')),
      }));
      assert.ok(midSnap.mkt.mktRunId && midSnap.mkt.mktRunId.startsWith('mkt_'));
      assert.equal(midSnap.mkt.budgetConfirmed, false);
      assert.equal(midSnap.progress.skillCoins, 0, 'خُصم الرصيد مرة واحدة (35 -> 0)');
      assert.deepEqual(midSnap.progress.mktConfirmedBudget, { runId: midSnap.mkt.mktRunId, spend: 35 });

      // الخطوة 5: تنفيذ حفظ آخر على skillcompass_progress (إكمال الدرس الثاني +10) والتأكد من بقاء mktConfirmedBudget!
      await page.evaluate(() => openSpecificLesson(1));
      await page.evaluate(() => completeCurrentLesson());
      assert.equal(await page.locator('#header-coin-value').innerText(), '10');
      const afterSecondLesson = await page.evaluate(() => JSON.parse(localStorage.getItem('skillcompass_progress')));
      assert.deepEqual(
        afterSecondLesson.mktConfirmedBudget,
        { runId: midSnap.mkt.mktRunId, spend: 35 },
        'بقي سجل mktConfirmedBudget محفوظاً بعد حفظ لاحق على skillcompass_progress'
      );

      // الخطوتان 6 و7: Refresh حقيقي ثم فتح #page10 يستعيد الميزانية المؤكدة دون خصم جديد!
      await page.reload({ waitUntil: 'load' });
      await page.evaluate(() => navigateTo('page10'));
      await page.waitForSelector('#mkt-phase-4', { state: 'visible' });
      const reconciled = await page.evaluate(() => ({
        phase: mktState.phase,
        budgetConfirmed: mktState.budgetConfirmed,
        totalSpend: mktState.totalSpend,
        coins: userProgress.skillCoins,
      }));
      assert.deepEqual(reconciled, {
        phase: 4,
        budgetConfirmed: true,
        totalSpend: 35,
        coins: 10,
      });
      assert.equal(await page.locator('#header-coin-value').innerText(), '10');
      assert.equal(await noOverflow(page), true);
      expectClean(report);
    } finally {
      await context.close();
    }
  });

  test(`[${vp.name}] المرحلة 5: نهاية محاكاة التسويق (#page10) عبر الانقطاع الجزئي و Refresh حقيقي وبوابة showCoinFly وإعادة محاولة save_failed`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      const mktIds = await page.evaluate(() => SKILL_DATABASE.marketing.lessons.map((l) => l.id));

      // 1) انقطاع حفظ التقرير النهائي بعد حفظ completionPending ومنح المكافأة (+60): لا coin-fly، وبعد Refresh تستعاد نفس النتيجة بحالة restored_for_run دون منح ثانٍ
      await seedAndReload(page, {
        skillcompass_profile: { name: 'سارة', email: 'sara@example.com', skill: 'marketing', level: 'beginner' },
        skillcompass_progress: {
          completedLessons: [],
          quizPassedLessons: [],
          skillCoins: 100,
          lastQuizResult: null,
          progressSkill: 'marketing',
          simulationUnlocked: { marketing: true },
        },
      });
      await page.evaluate(() => navigateTo('page10'));
      await page.locator('#mkt-campaigns-grid .product-card').nth(1).click(); // food
      await page.locator('#mkt-phase-1 button.btn-primary').click();
      await page.locator('#mkt-age-options .option-card', { hasText: '18-45' }).click();
      await page.locator('#mkt-interest-options .option-card').nth(1).click(); // food
      await page.locator('#mkt-phase-2 button.btn-primary').click();
      await page.fill('#mkt-ad-google', '40');
      await page.evaluate(() => updateMktAdTotal());
      await page.click('#mkt-confirm-budget'); // الرصيد = 60
      await page.locator('#mkt-creative-options .option-card').nth(0).click(); // offer

      // نعترض حفظ التقرير النهائي (phase:8 && completionPending:false) ليفشل بعد نجاح منح المكافأة
      await page.evaluate(() => {
        window.__origSetItemMkt2 = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) {
          if (k === 'skillcompass_mktsim' && v.includes('"phase":8') && v.includes('"completionPending":false')) {
            throw new Error('MktFinalReportSaveFailed');
          }
          return window.__origSetItemMkt2.call(this, k, v);
        };
      });

      await page.locator('#mkt-phase-4 button.btn-primary').click();
      // نقدم مؤقت البداية لتسريع الاختبار مع الحفاظ على المرور الفعلي بـ resumeMktSimulation
      await page.evaluate(() => {
        mktState.simulationStartedAt = Date.now() - 7000;
        window.__origSetItemMkt2.call(localStorage, 'skillcompass_mktsim', JSON.stringify(mktState));
        renderMarketingSim();
      });

      await page.waitForSelector('#mkt-phase-8', { state: 'visible' });
      assert.equal(await page.locator('#mkt-reward-status').getAttribute('data-reward-status'), 'pending_finalize');
      assert.equal(await page.locator('.coin-fly').count(), 0, 'لا تعمل showCoinFly قبل نجاح حفظ التقرير النهائي');
      assert.equal(report.consoleIssues.some((m) => m.includes('[MarketingSim]') && m.includes('write_failed')), true);
      report.consoleIssues.length = 0;

      const snapBeforeReload = await page.evaluate(() => ({
        mktRunId: mktState.mktRunId,
        scores: mktState.scores,
        week1: mktState.week1,
        week2: mktState.week2,
        totalRevenue: mktState.totalRevenue,
        coins: JSON.parse(localStorage.getItem('skillcompass_progress')).skillCoins,
      }));
      assert.equal(snapBeforeReload.coins, 120);

      // Refresh حقيقي (يعيد Storage.prototype.setItem السليم تلقائياً) ثم فتح #page10
      await page.reload({ waitUntil: 'load' });
      await page.evaluate(() => navigateTo('page10'));
      await page.waitForSelector('#mkt-phase-8', { state: 'visible' });
      assert.equal(await page.locator('#mkt-reward-status').getAttribute('data-reward-status'), 'restored_for_run');
      assert.equal(await page.locator('.coin-fly').count(), 0, 'لا تعمل coin-fly عند الاستعادة بعد Refresh');

      const snapAfterReload = await page.evaluate(() => ({
        mktRunId: mktState.mktRunId,
        scores: mktState.scores,
        week1: mktState.week1,
        week2: mktState.week2,
        totalRevenue: mktState.totalRevenue,
        coins: JSON.parse(localStorage.getItem('skillcompass_progress')).skillCoins,
      }));
      assert.deepEqual(snapAfterReload, snapBeforeReload, 'تطابق تام للنتائج والدرجات والرصيد دون إعادة الحملة أو المنح مرتين');
      assert.equal(await noOverflow(page), true);
      expectClean(report);

      // 2) فشل حفظ المكافأة save_failed ثم Refresh حقيقي ثم زر إعادة المحاولة ينجح ويشغّل coin-fly مرة واحدة
      await seedAndReload(page, {
        skillcompass_profile: { name: 'سارة', email: 'sara@example.com', skill: 'marketing', level: 'beginner' },
        skillcompass_progress: {
          completedLessons: [],
          quizPassedLessons: [],
          skillCoins: 80,
          lastQuizResult: null,
          progressSkill: 'marketing',
          simulationUnlocked: { marketing: true },
        },
      });
      await page.evaluate(() => navigateTo('page10'));
      await page.locator('#mkt-campaigns-grid .product-card').nth(1).click();
      await page.locator('#mkt-phase-1 button.btn-primary').click();
      await page.locator('#mkt-age-options .option-card', { hasText: '18-45' }).click();
      await page.locator('#mkt-interest-options .option-card').nth(1).click();
      await page.locator('#mkt-phase-2 button.btn-primary').click();
      await page.fill('#mkt-ad-google', '40');
      await page.evaluate(() => updateMktAdTotal());
      await page.click('#mkt-confirm-budget'); // الرصيد = 40
      await page.locator('#mkt-creative-options .option-card').nth(0).click();
      await page.locator('#mkt-phase-4 button.btn-primary').click();

      await page.evaluate(() => {
        window.__origSetItemMkt3 = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) {
          if (k === 'skillcompass_progress') throw new Error('RewardWriteFail');
          return window.__origSetItemMkt3.call(this, k, v);
        };
        mktState.simulationStartedAt = Date.now() - 7000;
        window.__origSetItemMkt3.call(localStorage, 'skillcompass_mktsim', JSON.stringify(mktState));
        renderMarketingSim();
      });

      await page.waitForSelector('#mkt-phase-8', { state: 'visible' });
      assert.equal(await page.locator('#mkt-reward-status').getAttribute('data-reward-status'), 'save_failed');
      assert.equal(await page.locator('.coin-fly').count(), 0);
      assert.equal(report.consoleIssues.some((m) => m.includes('[SkillCoins]') && m.includes('write_failed')), true);
      report.consoleIssues.length = 0;

      await page.reload({ waitUntil: 'load' });
      await page.evaluate(() => navigateTo('page10'));
      await page.waitForSelector('#mkt-phase-8', { state: 'visible' });
      assert.equal(await page.locator('#mkt-reward-status').getAttribute('data-reward-status'), 'save_failed');
      await page.click('#mkt-retry-reward-btn');
      assert.equal(await page.locator('#mkt-reward-status').getAttribute('data-reward-status'), 'granted');
      assert.equal(await page.locator('#header-coin-value').innerText(), '100');
      assert.equal(await page.locator('.coin-fly').count(), 1, 'تعمل coin-fly مرة واحدة بعد نجاح حفظ المكافأة والتقرير معاً');
      assert.equal(await noOverflow(page), true);
      expectClean(report);
    } finally {
      await context.close();
    }
  });

  test(`[${vp.name}] مراجعة المرحلة 5: منع الخصم المزدوج عند فشل المصالحة المتكرر (مع rollback وبعد Refresh) والتحقق الصارم من العلامات المنطقية`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      await seedAndReload(page, {
        skillcompass_profile: { name: 'سارة', email: 'sara@example.com', skill: 'marketing', level: 'beginner' },
        skillcompass_progress: {
          completedLessons: [],
          quizPassedLessons: [],
          skillCoins: 100,
          lastQuizResult: null,
          progressSkill: 'marketing',
          simulationUnlocked: { marketing: true },
        },
      });

      // 1) رصيد 100 وميزانية 20: نجاح الخصم وحفظ mktConfirmedBudget ثم فشل حفظ mktState المؤكد
      await page.evaluate(() => navigateTo('page10'));
      await page.locator('#mkt-campaigns-grid .product-card').nth(1).click();
      await page.locator('#mkt-phase-1 button.btn-primary').click();
      await page.locator('#mkt-age-options .option-card', { hasText: '18-45' }).click();
      await page.locator('#mkt-interest-options .option-card').nth(1).click();
      await page.locator('#mkt-phase-2 button.btn-primary').click();
      await page.fill('#mkt-ad-facebook', '20');
      await page.evaluate(() => updateMktAdTotal());

      await page.evaluate(() => {
        window.__origSet = Storage.prototype.setItem;
        window.__origGet = Storage.prototype.getItem;
        Storage.prototype.setItem = function (k, v) {
          if (k === 'skillcompass_mktsim' && v.includes('"budgetConfirmed":true')) {
            throw new Error('InitialConfirmedSaveFailed');
          }
          return window.__origSet.call(this, k, v);
        };
      });

      assert.equal(await page.evaluate(() => confirmMktBudget()), false);
      assert.equal(await page.locator('#header-coin-value').innerText(), '80', 'خُصم 20 مرة واحدة فقط (100 -> 80)');
      report.consoleIssues.length = 0;

      // 2) محاولة مصالحة تالية تفشل عبر readback_failed مع نجاح rollback، ثم confirmMktBudget يتوقف فوراً دون أي خصم إضافي!
      await page.evaluate(() => {
        let armed = false;
        let failOnce = false;
        Storage.prototype.setItem = function (k, v) {
          window.__origSet.call(this, k, v);
          if (k === 'skillcompass_mktsim' && v.includes('"budgetConfirmed":true') && !armed) {
            armed = true;
            failOnce = true;
          }
        };
        Storage.prototype.getItem = function (k) {
          if (k === 'skillcompass_mktsim' && failOnce) {
            failOnce = false;
            throw new Error('ReconcileReadbackFailed');
          }
          return window.__origGet.call(this, k);
        };
      });

      const recStatus = await page.evaluate(() => mktReconcileConfirmedBudget());
      assert.equal(recStatus.status, 'reconcile_save_failed');
      assert.equal(recStatus.saveError.rollback, 'restored');

      // إعادة تسليح الفشل واستدعاء confirmMktBudget مجدداً
      await page.evaluate(() => {
        Storage.prototype.setItem = function (k, v) {
          if (k === 'skillcompass_mktsim' && v.includes('"budgetConfirmed":true')) {
            throw new Error('SecondReconcileWriteFailed');
          }
          return window.__origSet.call(this, k, v);
        };
        Storage.prototype.getItem = window.__origGet;
      });
      assert.equal(await page.evaluate(() => confirmMktBudget()), false);
      assert.equal(await page.locator('#mkt-error-budget').isVisible(), true);
      assert.equal(await page.locator('#header-coin-value').innerText(), '80', 'بقي الرصيد 80 دون خصم مزدوج');
      report.consoleIssues.length = 0;

      // 3) Refresh حقيقي (يعيد التخزين للعمل) ثم فتح #page10 ينجح في المصالحة وينتقل للمرحلة 4 برصيد 80!
      await page.reload({ waitUntil: 'load' });
      await page.evaluate(() => navigateTo('page10'));
      await page.waitForSelector('#mkt-phase-4', { state: 'visible' });
      assert.equal(await page.locator('#header-coin-value').innerText(), '80');
      assert.equal(await page.evaluate(() => mktState.budgetConfirmed), true);
      assert.equal(await page.evaluate(() => mktState.totalSpend), 20);

      // 4) التحقق الصارم من العلامات النصية ("false") عبر Refresh حقيقي
      await page.evaluate(() => {
        const raw = JSON.parse(localStorage.getItem('skillcompass_mktsim'));
        raw.phase = 5;
        raw.selectedCreative = 'offer';
        raw.simulationStartedAt = Date.now() - 3000;
        raw.simulationResultsReady = 'false';
        raw.completionPending = 'false';
        localStorage.setItem('skillcompass_mktsim', JSON.stringify(raw));
      });
      await page.reload({ waitUntil: 'load' });
      await page.evaluate(() => navigateTo('page10'));
      await page.waitForSelector('#mkt-phase-6', { state: 'visible' });
      const afterStrictReload = await page.evaluate(() => ({
        phase: mktState.phase,
        simulationResultsReady: mktState.simulationResultsReady,
        completionPending: mktState.completionPending,
        hasWeek1: Boolean(mktState.week1 && mktState.week1.impressions > 0),
        coins: userProgress.skillCoins,
      }));
      assert.deepEqual(afterStrictReload, {
        phase: 6,
        simulationResultsReady: true,
        completionPending: false,
        hasWeek1: true,
        coins: 80,
      });
      assert.equal(await noOverflow(page), true);
      expectClean(report);
    } finally {
      await context.close();
    }
  });

  test(`[${vp.name}] مراجعة المرحلة 5 (silentToast): مراقبة showToast عند انقطاع حفظ التقرير النهائي وإعادة المحاولة والاستعادة بعد Refresh`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      await page.addInitScript(() => {
        window.__capturedToasts = [];
        window.addEventListener('DOMContentLoaded', () => {
          const origToast = window.showToast;
          if (typeof origToast === 'function') {
            window.showToast = function (msg) {
              window.__capturedToasts.push(String(msg));
              return origToast.apply(this, arguments);
            };
          }
        });
      });

      await seedAndReload(page, {
        skillcompass_profile: { name: 'سارة', email: 'sara@example.com', skill: 'marketing', level: 'beginner' },
        skillcompass_progress: {
          completedLessons: [],
          quizPassedLessons: [],
          skillCoins: 100,
          lastQuizResult: null,
          progressSkill: 'marketing',
          simulationUnlocked: { marketing: true },
        },
      });

      // إعداد حملة غذائية متطابقة (+60) حتى نهاية الأسبوع الثاني
      await page.evaluate(() => navigateTo('page10'));
      await page.locator('#mkt-campaigns-grid .product-card').nth(1).click();
      await page.locator('#mkt-phase-1 button.btn-primary').click();
      await page.locator('#mkt-age-options .option-card', { hasText: '18-45' }).click();
      await page.locator('#mkt-interest-options .option-card').nth(1).click();
      await page.locator('#mkt-phase-2 button.btn-primary').click();
      await page.fill('#mkt-ad-google', '40');
      await page.evaluate(() => updateMktAdTotal());
      await page.click('#mkt-confirm-budget');
      await page.locator('#mkt-creative-options .option-card').nth(0).click();
      await page.locator('#mkt-phase-4 button.btn-primary').click();

      // 1) نجاح حفظ المكافأة (+60) ثم فشل حفظ التقرير النهائي: لا تظهر أي رسالة نجاح للمكافأة ولا coin-fly
      const splitSnapshot = await page.evaluate(() => {
        window.__capturedToasts.length = 0;
        const origAward = window.awardSimulationReward;
        window.__awardSilentFlags = [];
        window.awardSimulationReward = function (opts) {
          window.__awardSilentFlags.push(Boolean(opts && opts.silentToast));
          const res = origAward.apply(this, arguments);
          if (res && res.ok && res.status === 'granted' && !(opts && opts.silentToast)) {
            window.showToast('تم حفظ المكافأة بنجاح (+' + res.amount + ' SkillCoins)');
          }
          return res;
        };
        const origSet = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) {
          if (k === 'skillcompass_mktsim' && v.includes('"phase":8') && v.includes('"completionPending":false')) {
            throw new Error('FinalReportWriteFail');
          }
          return origSet.call(this, k, v);
        };
        mktState.simulationStartedAt = Date.now() - 7000;
        saveMktState();
        renderMarketingSim();
        Storage.prototype.setItem = origSet;
        return {
          toasts: [...window.__capturedToasts],
          silentFlags: [...window.__awardSilentFlags],
          progressRaw: localStorage.getItem('skillcompass_progress'),
          mktRaw: localStorage.getItem('skillcompass_mktsim'),
        };
      });

      assert.deepEqual(splitSnapshot.silentFlags, [true], 'استُدعي awardSimulationReward بـ silentToast: true');
      assert.equal(
        splitSnapshot.toasts.some((m) => /تم حفظ المكافأة بنجاح|تمت إضافة|مبروك|\+\s*60/.test(m)),
        false,
        'لم تظهر أي رسالة نجاح للمكافأة قبل حفظ التقرير النهائي'
      );
      assert.equal(splitSnapshot.toasts.some((m) => /تعذر حفظ/.test(m)), true, 'بقي تنبيه خطأ فشل الحفظ ظاهراً');
      assert.equal(await page.locator('#mkt-reward-status').getAttribute('data-reward-status'), 'pending_finalize');
      assert.equal(await page.locator('.coin-fly').count(), 0);
      report.consoleIssues.length = 0;

      // 2) إعادة المحاولة في الجلسة نفسها ونجاح حفظ التقرير النهائي: يظهر التقرير بالحالة الصحيحة وتعمل coin-fly مرة واحدة فقط
      await page.evaluate(() => { window.__capturedToasts.length = 0; });
      await page.click('#mkt-retry-reward-btn');
      assert.equal(await page.locator('#mkt-reward-status').getAttribute('data-reward-status'), 'granted');
      assert.equal(await page.locator('#header-coin-value').innerText(), '120');
      assert.equal(await page.locator('.coin-fly').count(), 1, 'عملت coin-fly مرة واحدة فقط بعد نجاح حفظ المفتاحين');
      const retryToasts = await page.evaluate(() => [...window.__capturedToasts]);
      assert.equal(retryToasts.length, 0);

      // 3) إعادة نفس لقطة الانقطاع ثم Refresh واستعادة المكافأة: لا تظهر رسالة نجاح جديدة ولا coin-fly
      await page.evaluate(({ pRaw, mRaw }) => {
        localStorage.setItem('skillcompass_progress', pRaw);
        localStorage.setItem('skillcompass_mktsim', mRaw);
      }, { pRaw: splitSnapshot.progressRaw, mRaw: splitSnapshot.mktRaw });

      await page.reload({ waitUntil: 'load' });
      await page.evaluate(() => {
        window.__capturedToasts.length = 0;
        navigateTo('page10');
      });
      await page.waitForSelector('#mkt-phase-8', { state: 'visible' });
      const reloadToasts = await page.evaluate(() => [...window.__capturedToasts]);
      assert.equal(reloadToasts.length, 0, 'لا تظهر أي رسالة نجاح جديدة بعد Refresh واستعادة المكافأة');
      assert.equal(await page.locator('#mkt-reward-status').getAttribute('data-reward-status'), 'restored_for_run');
      assert.equal(await page.locator('.coin-fly').count(), 0, 'لا تعمل coin-fly عند الاستعادة بعد Refresh');
      assert.equal(await page.locator('#header-coin-value').innerText(), '120');
      assert.equal(await noOverflow(page), true);
      expectClean(report);
    } finally {
      await context.close();
    }
  });

  test(`[${vp.name}] BUG-01 Test 1 & 2: استعادة اختبار الدرس بعد Refresh أو المغادرة أو الرسوب ثم "مراجعة الدرس" دون تكرار المكافآت`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      await seedAndReload(page, {
        skillcompass_profile: { name: 'نور', email: 'nour.bug01@example.invalid', skill: 'marketing', level: 'beginner' },
        skillcompass_progress: {
          completedLessons: [],
          quizPassedLessons: [],
          skillCoins: 0,
          lastQuizResult: null,
          progressSkill: 'marketing',
        },
      });

      const answerQuizViaUI = async (correctCount) => {
        const chosenValues = await page.evaluate((count) => {
          const skill = SKILL_DATABASE[userProfile.skill];
          const lesson = skill.lessons[currentLessonIndex];
          return lesson.quiz.map((q, i) => {
            const correctIdx = quizAnswerMap[i].indexOf(q.ans);
            return i < count ? correctIdx : ((correctIdx + 1) % q.options.length);
          });
        }, correctCount);
        for (let qi = 0; qi < chosenValues.length; qi++) {
          await page.locator(`#quiz-questions label.quiz-option:has(input[name="q${qi}"][value="${chosenValues[qi]}"])`).click();
        }
        await page.click('#quiz-form button.btn-primary');
      };

      // فتح الدرس الأول من لوحة التحكم بالنقر الحقيقي (الحالة A)
      await page.click('#header-dashboard-btn');
      await page.waitForSelector('#page5.active', { state: 'visible' });
      await page.locator('#dash-lessons-list .lesson-card').first().click();
      await page.waitForSelector('#page6.active', { state: 'visible' });
      assert.equal(await page.locator('#quiz-section').isVisible(), false);
      assert.equal(await page.locator('#btn-complete-lesson').isDisabled(), false);

      // إكمال الدرس الأول -> +10 مرة واحدة وفتح الاختبار (الحالة B)
      await page.click('#btn-complete-lesson');
      assert.equal(await page.locator('#header-coin-value').innerText(), '10');
      assert.equal(await page.locator('#btn-complete-lesson').isDisabled(), true);
      assert.equal(await page.locator('#quiz-section').isVisible(), true);

      // مغادرة الدرس إلى لوحة التحكم ثم العودة إليه قبل حل الاختبار
      await page.locator('#page6 button', { hasText: '← لوحة التحكم' }).click();
      await page.waitForSelector('#page5.active', { state: 'visible' });
      await page.locator('#dash-lessons-list .lesson-card').first().click();
      await page.waitForSelector('#page6.active', { state: 'visible' });
      assert.equal(await page.locator('#quiz-section').isVisible(), true, 'الاختبار متاح عند العودة للدرس بعد مغادرته');
      assert.equal(await page.locator('#header-coin-value').innerText(), '10');

      // Refresh حقيقي للمتصفح ثم فتح الدرس الأول مجدداً -> الاختبار وأسئلته مستعادة والرصيد لا يزال 10
      await page.reload({ waitUntil: 'load' });
      await page.click('#header-dashboard-btn');
      await page.waitForSelector('#page5.active', { state: 'visible' });
      await page.locator('#dash-lessons-list .lesson-card').first().click();
      await page.waitForSelector('#page6.active', { state: 'visible' });
      assert.equal(await page.locator('#quiz-section').isVisible(), true, 'استعادة الاختبار تلقائياً بعد Refresh');
      assert.equal(await page.locator('#quiz-questions > div').count(), 5, 'ظهور أسئلة الاختبار الخمس بعد Refresh');
      assert.equal(await page.locator('#header-coin-value').innerText(), '10', 'Refresh لا يكرر مكافأة الدرس');
      assert.equal(await page.locator('.coin-fly').count(), 0);

      // Test 2: إرسال إجابات خاطئة للرسوب (1/5) -> لا مكافأة -> الضغط على "مراجعة الدرس" -> الاختبار متاح مجدداً -> Refresh -> لا يزال متاحاً
      await answerQuizViaUI(1);
      assert.equal(await page.locator('#quiz-result').isVisible(), true);
      assert.equal(await page.locator('#header-coin-value').innerText(), '10', 'الرسوب لا يمنح +25');
      await page.locator('#quiz-result button', { hasText: 'مراجعة الدرس' }).click();
      assert.equal(await page.locator('#quiz-result').isVisible(), false);
      assert.equal(await page.locator('#quiz-section').isVisible(), true, 'الاختبار متاح مجدداً بعد مراجعة الدرس');
      assert.equal(await page.locator('#quiz-questions label.quiz-option.wrong').count(), 0, 'نموذج اختبار نظيف للمحاولة الجديدة');

      await page.reload({ waitUntil: 'load' });
      await page.click('#header-dashboard-btn');
      await page.waitForSelector('#page5.active', { state: 'visible' });
      await page.locator('#dash-lessons-list .lesson-card').first().click();
      await page.waitForSelector('#page6.active', { state: 'visible' });
      assert.equal(await page.locator('#quiz-section').isVisible(), true, 'استعادة الاختبار بعد Refresh تالٍ للمراجعة');
      assert.equal(await page.locator('#header-coin-value').innerText(), '10');

      // اجتياز الاختبار (5/5) -> الرصيد يصبح 35
      await answerQuizViaUI(5);
      await page.waitForSelector('#page8.active', { state: 'visible', timeout: 6000 });
      assert.equal(await page.locator('#header-coin-value').innerText(), '35');

      // الحالة C: Refresh بعد النجاح -> الرصيد يبقى 35 ولا يُفرض الاختبار مرة أخرى عند فتح الدرس
      await page.reload({ waitUntil: 'load' });
      await page.click('#header-dashboard-btn');
      await page.waitForSelector('#page5.active', { state: 'visible' });
      await page.locator('#dash-lessons-list .lesson-card').first().click();
      await page.waitForSelector('#page6.active', { state: 'visible' });
      assert.equal(await page.locator('#header-coin-value').innerText(), '35');
      assert.equal(await page.locator('#btn-complete-lesson').isDisabled(), true);
      assert.equal(await page.locator('#quiz-section').isVisible(), false, 'لا يُفرض الاختبار مجدداً بعد اجتيازه');
      assert.equal(await page.locator('.coin-fly').count(), 0);
      assert.equal(await noOverflow(page), true);
      expectClean(report);
    } finally {
      await context.close();
    }
  });

  test(`[${vp.name}] BUG-01 Test 3 & 4: استعادة درس معلّق في موضع غير الأول ومنع فتح الدروس اللاحقة وحماية SkillCoins عند النقر السريع وفشل الحفظ`, async () => {
    const { context, page, report } = await openPage(vp);
    try {
      await seedAndReload(page, {
        skillcompass_profile: { name: 'آدم', email: 'adam.bug01@example.invalid', skill: 'marketing', level: 'beginner' },
        skillcompass_progress: {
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

      // فتح الدرس الثالث (index = 2) والنقر السريع المتكرر على إكمال الدرس -> +10 مرة واحدة فقط (70 -> 80)
      await page.click('#header-dashboard-btn');
      await page.waitForSelector('#page5.active', { state: 'visible' });
      await page.locator('#dash-lessons-list .lesson-card').nth(2).click();
      await page.waitForSelector('#page6.active', { state: 'visible' });
      await page.evaluate(() => {
        const btn = document.getElementById('btn-complete-lesson');
        for (let i = 0; i < 5; i++) btn.click();
      });
      assert.equal(await page.locator('#header-coin-value').innerText(), '80', 'النقر السريع يمنح +10 مرة واحدة فقط');
      assert.equal(await page.locator('#quiz-section').isVisible(), true);

      // Refresh حقيقي قبل اجتياز اختبار الدرس الثالث -> يُستعاد currentLessonIndex = 2 والاختبار مفتوح والدروس اللاحقة مقفلة
      await page.reload({ waitUntil: 'load' });
      assert.equal(await page.evaluate(() => currentLessonIndex), 2, 'استعادة مؤشر الدرس الثالث المعلّق بعد Refresh');

      await page.click('#header-dashboard-btn');
      await page.waitForSelector('#page5.active', { state: 'visible' });
      assert.equal(
        await page.evaluate(() => document.querySelectorAll('#dash-lessons-list .lesson-card')[3].classList.contains('locked')),
        true,
        'الدرس الرابع يبقى مقفلاً قبل اجتياز اختبار الدرس الثالث'
      );
      await page.locator('#dash-lessons-list .lesson-card').nth(3).click();
      assert.equal(await page.locator('#page5.active').isVisible(), true, 'رفض فتح الدرس الرابع المقفل');

      // العودة للدرس الثالث المعلّق عبر بوابة الدراسة (simulationGateStudy) أو البطاقة -> يفتح الدرس الثالث واختباره مباشرة
      await page.click('[data-simulation-gate="page10"] .sim-gate-link');
      await page.waitForSelector('#page6.active', { state: 'visible' });
      assert.equal(await page.evaluate(() => currentLessonIndex), 2);
      assert.equal(await page.locator('#quiz-section').isVisible(), true);
      assert.equal(await page.locator('#header-coin-value').innerText(), '80');

      // Test 4: فشل حفظ نتيجة الاختبار يمنع منح +25 ويمنع فتح الدرس الرابع، وبعد الإصلاح ينجح المنح مرة واحدة (80 -> 105)
      const selectAllCorrect = async () => {
        const vals = await page.evaluate(() => {
          const lesson = SKILL_DATABASE[userProfile.skill].lessons[currentLessonIndex];
          return lesson.quiz.map((q, i) => quizAnswerMap[i].indexOf(q.ans));
        });
        for (let qi = 0; qi < vals.length; qi++) {
          await page.locator(`#quiz-questions label.quiz-option:has(input[name="q${qi}"][value="${vals[qi]}"])`).click();
        }
      };
      await selectAllCorrect();
      await page.evaluate(() => {
        window.__origSetBug01 = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) {
          if (k === 'skillcompass_progress') throw new Error('SimulatedQuizWriteFail');
          return window.__origSetBug01.call(this, k, v);
        };
      });
      await page.click('#quiz-form button.btn-primary');
      assert.equal(await page.locator('#header-coin-value').innerText(), '80', 'لا يُمنح +25 عند فشل الحفظ');
      assert.equal(report.consoleIssues.some((m) => m.includes('[SkillCoins]') && m.includes('write_failed')), true);
      report.consoleIssues.length = 0;

      // الدرس الرابع لا يزال مقفلاً بعد فشل الحفظ
      await page.locator('#page6 button', { hasText: 'الدرس التالي →' }).click();
      assert.equal(await page.evaluate(() => currentLessonIndex), 2);

      // استعادة التخزين والضغط على إعادة فتح الدرس عبر reviewCurrentLesson ثم النجاح -> 105، وإعادة الاختبار already_claimed تبقيه 105
      await page.evaluate(() => { Storage.prototype.setItem = window.__origSetBug01; });
      await page.evaluate(() => reviewCurrentLesson());
      assert.equal(await page.locator('#quiz-section').isVisible(), true);
      await selectAllCorrect();
      await page.click('#quiz-form button.btn-primary');
      await page.waitForSelector('#page8.active', { state: 'visible', timeout: 6000 });
      assert.equal(await page.locator('#header-coin-value').innerText(), '105');

      // حالة already_claimed عند الضغط على إعادة الاختبار في page8
      await page.click('#page8 button[onclick="retakeQuiz()"]');
      await page.waitForSelector('#page6.active', { state: 'visible' });
      await page.waitForSelector('#quiz-section', { state: 'visible', timeout: 5000 });
      await selectAllCorrect();
      await page.click('#quiz-form button.btn-primary');
      await page.waitForSelector('#page8.active', { state: 'visible', timeout: 6000 });
      assert.equal(await page.locator('#header-coin-value').innerText(), '105', 'already_claimed لا يكرر +25');
      assert.equal(await noOverflow(page), true);
      expectClean(report);
    } finally {
      await context.close();
    }
  });
}

test('خادم الاختبار يرفض أي مسار يتجاوز مجلد المشروع (404) حتى لو كان الملف موجوداً', async () => {
  // ملف حقيقي خارج ROOT: الرفض يجب أن يأتي من التحقق وليس من عدم وجود الملف
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-outside-'));
  const outsideFile = path.join(outsideDir, 'secret.txt');
  fs.writeFileSync(outsideFile, 'outside-root');
  const rel = path.relative(ROOT, outsideFile).split(path.sep).join('/');
  const attempts = ['/' + rel, '/' + rel.replace(/\.\./g, '%2e%2e'), '/%2e%2e/' + path.basename(outsideDir) + '/secret.txt'];
  try {
    for (const raw of attempts) {
      const status = await new Promise((resolve, reject) => {
        const req = http.get({ host: '127.0.0.1', port: server.address().port, path: raw }, (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        });
        req.on('error', reject);
      });
      assert.equal(status, 404, `expected 404 for ${raw}`);
    }
    // تحقق سلبي: المسار الداخلي المشروع يعمل
    const ok = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: server.address().port, path: '/index.html' }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject);
    });
    assert.equal(ok, 200);
    assert.equal(server.address().address, '127.0.0.1', 'الخادم مربوط بـ127.0.0.1');
  } finally {
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('الروابط الرمزية: رابط داخل المشروع يشير إلى ملف خارجه يُرفض (404) دون كشف محتواه', async () => {
  // الملف الخارجي موجود فعلاً، والرفض يجب أن يأتي من التحقق من الوجهة الحقيقية
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-outside-'));
  const outsideFile = path.join(outsideDir, 'secret.txt');
  const SECRET = 'SECRET-OUTSIDE-CONTENT-' + Date.now();
  fs.writeFileSync(outsideFile, SECRET);
  const innerDir = fs.mkdtempSync(path.join(ROOT, 'qa-symlink-'));
  const linkFile = path.join(innerDir, 'link.txt');
  const linkDir = path.join(innerDir, 'linked-dir');
  try {
    assert.equal(fs.existsSync(outsideFile), true, 'الملف الخارجي موجود فعلاً');
    fs.symlinkSync(outsideFile, linkFile);
    fs.symlinkSync(outsideDir, linkDir);
    assert.equal(isInsideRoot(fs.realpathSync(linkFile)), false, 'الوجهة الحقيقية خارج المشروع');

    const relOf = (p) => '/' + path.relative(ROOT, p).split(path.sep).join('/');
    for (const raw of [relOf(linkFile), relOf(path.join(linkDir, 'secret.txt'))]) {
      const { status, body } = await getRaw(raw);
      assert.equal(status, 404, `expected 404 for symlink ${raw}`);
      assert.equal(body.includes(SECRET), false, 'لا يُكشف محتوى الملف الخارجي');
    }
  } finally {
    fs.rmSync(innerDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('الروابط الرمزية داخل المشروع تبقى مسموحة، والمسارات التقليدية المرفوضة ما زالت مرفوضة', async () => {
  const innerDir = fs.mkdtempSync(path.join(ROOT, 'qa-symlink-ok-'));
  const target = path.join(ROOT, 'index.html');
  const innerLink = path.join(innerDir, 'page-link.html');
  try {
    fs.symlinkSync(target, innerLink);
    const ok = await getRaw('/' + path.relative(ROOT, innerLink).split(path.sep).join('/'));
    assert.equal(ok.status, 200, 'رابط داخلي مسموح');
    assert.match(ok.body, /<html/i);

    const home = await getRaw('/index.html');
    assert.equal(home.status, 200);
    for (const bad of ['/../package.json', '/%2e%2e/package.json', '/..%2f..%2fpackage.json', '//etc/passwd', '/%2e%2e%2f%2e%2e%2fetc%2fpasswd']) {
      const r = await getRaw(bad);
      assert.notEqual(r.status, 200, `must reject ${bad}`);
    }
  } finally {
    fs.rmSync(innerDir, { recursive: true, force: true });
  }
});

test('الطلبات الخارجية المحجوبة تقتصر على النطاقات المسموح بها', async () => {
  const { context, page, report } = await openPage(VIEWPORTS[0]);
  try {
    await page.waitForTimeout(500);
    assertExternalRequestsAllowed(report);
    console.log('allowed blocked external hosts:', JSON.stringify([...new Set(report.blockedExternal.map((raw) => new URL(raw).hostname))]));
    expectClean(report);
  } finally {
    await context.close();
  }
});

// =====================
// BUG-04: Assessment Wizard Reset & Keyboard Accessibility
// =====================

test('BUG-04 Test A: إعادة فتح التقييم لمسار مهارة جديد يبدأ من الخطوة 1 دون بقايا سابقة', async () => {
  const { context, page, report } = await openPage(VIEWPORTS[1]);
  try {
    // 1) إكمال التقييم الأول من الصفحة الرئيسية حتى صفحة المسار ثم التسجيل ودخول الجلسة
    await page.click('#page1 button.btn-primary');
    await page.waitForSelector('#page2.active', { state: 'visible' });

    await page.locator(`#step-1 .option-card[onclick*="'entrepreneur'"]`).click();
    await page.locator('#step-1 button', { hasText: 'التالي' }).click();
    await page.locator(`#step-2 .option-card[onclick*="'ecommerce'"]`).click();
    await page.locator('#step-2 button', { hasText: 'التالي' }).click();
    await page.locator(`#step-3 .option-card[onclick*="'beginner'"]`).click();
    await page.locator('#step-3 button', { hasText: 'التالي' }).click();
    // تحفيز رسالة خطأ الخطوة 4 قبل الاختيار للتحقق من عدم بقاء أي خطأ لاحقاً
    await page.click('text=عرض المسار التعليمي');
    assert.equal(await page.locator('#error-step4').evaluate((e) => e.classList.contains('show')), true);
    await page.locator(`#step-4 .option-card[onclick*="'video'"]`).click();
    await page.click('text=عرض المسار التعليمي');
    await page.waitForSelector('#page3.active', { state: 'visible' });

    await page.click('#page3 button.btn-primary');
    await page.waitForSelector('#page4.active', { state: 'visible' });
    await page.fill('#reg-name', 'سارة فحص');
    await page.fill('#reg-email', 'sara.bug04@example.com');
    await page.click('text=إنشاء الملف المحلي');
    await page.waitForSelector('#page5.active', { state: 'visible' });

    // 2) فتح مسار مهارة آخر من لوحة التحكم (simulationGateStudy -> startNewAssessment)
    await page.click('[data-simulation-gate="page10"] .sim-gate-link');
    await page.waitForSelector('#page2.active', { state: 'visible' });

    const resetState = await page.evaluate(() => ({
      currentStep,
      wizardSelections: { ...wizardSelections },
      step1Visible: getComputedStyle(document.getElementById('step-1')).display !== 'none',
      step2Visible: getComputedStyle(document.getElementById('step-2')).display !== 'none',
      step3Visible: getComputedStyle(document.getElementById('step-3')).display !== 'none',
      step4Visible: getComputedStyle(document.getElementById('step-4')).display !== 'none',
      dots: [...document.querySelectorAll('#wizard-steps .step-dot')].map((d) => ({
        active: d.classList.contains('active'),
        completed: d.classList.contains('completed'),
      })),
      selectedCount: document.querySelectorAll('#page2 .option-card.selected').length,
      pressedTrueCount: document.querySelectorAll('#page2 .option-card[aria-pressed="true"]').length,
      shownErrorsCount: document.querySelectorAll('#page2 .error-msg.show').length,
    }));

    assert.equal(resetState.currentStep, 1);
    assert.deepEqual(resetState.wizardSelections, {});
    assert.equal(resetState.step1Visible, true);
    assert.equal(resetState.step2Visible, false);
    assert.equal(resetState.step3Visible, false);
    assert.equal(resetState.step4Visible, false);
    assert.deepEqual(resetState.dots, [
      { active: true, completed: false },
      { active: false, completed: false },
      { active: false, completed: false },
      { active: false, completed: false },
    ]);
    assert.equal(resetState.selectedCount, 0);
    assert.equal(resetState.pressedTrueCount, 0);
    assert.equal(resetState.shownErrorsCount, 0);
    await shot(page, 'bug04-testA-reopened-step1');

    // 3) إكمال التقييم الجديد بالكامل لمسار التسويق الرقمي بمستوى متوسط
    await page.locator(`#step-1 .option-card[onclick*="'career'"]`).click();
    await page.locator('#step-1 button', { hasText: 'التالي' }).click();
    await page.locator(`#step-2 .option-card[onclick*="'marketing'"]`).click();
    await page.locator('#step-2 button', { hasText: 'التالي' }).click();
    await page.locator(`#step-3 .option-card[onclick*="'intermediate'"]`).click();
    await page.locator('#step-3 button', { hasText: 'التالي' }).click();
    await page.locator(`#step-4 .option-card[onclick*="'interactive'"]`).click();
    await page.click('text=عرض المسار التعليمي');
    await page.waitForSelector('#page3.active', { state: 'visible' });
    assert.match(await page.locator('#path-summary').innerText(), /التسويق الرقمي/);
    assert.equal(await page.evaluate(() => userProfile.skill), 'marketing');

    // 4) التحقق أيضاً من مسار openPlacementTest لمستخدم متوسط يطلب مهارة مختلفة
    await page.evaluate(() => openPlacementTest('project'));
    await page.waitForSelector('#page2.active', { state: 'visible' });
    assert.equal(await page.evaluate(() => currentStep), 1);
    assert.equal(await page.locator('#step-1').isVisible(), true);
    assert.equal(await page.locator('#step-4').isVisible(), false);
    assert.equal(await page.locator('#page2 .option-card.selected').count(), 0);

    expectClean(report);
  } finally {
    await context.close();
  }
});

test('BUG-04 Test B: زر «← تعديل الاختيارات» في الصفحة 3 يحافظ على جميع الاختيارات والخطوة الحالية', async () => {
  const { context, page, report } = await openPage(VIEWPORTS[1]);
  try {
    await page.click('#page1 button.btn-primary');
    await page.waitForSelector('#page2.active', { state: 'visible' });

    await page.locator(`#step-1 .option-card[onclick*="'career'"]`).click();
    await page.locator('#step-1 button', { hasText: 'التالي' }).click();
    await page.locator(`#step-2 .option-card[onclick*="'project'"]`).click();
    await page.locator('#step-2 button', { hasText: 'التالي' }).click();
    await page.locator(`#step-3 .option-card[onclick*="'intermediate'"]`).click();
    await page.locator('#step-3 button', { hasText: 'التالي' }).click();
    await page.locator(`#step-4 .option-card[onclick*="'interactive'"]`).click();
    await page.click('text=عرض المسار التعليمي');
    await page.waitForSelector('#page3.active', { state: 'visible' });

    // الضغط على «← تعديل الاختيارات» يجب ألا يصفر الويزارد أو يعيده قسراً للخطوة 1
    await page.locator('#page3 button', { hasText: 'تعديل الاختيارات' }).click();
    await page.waitForSelector('#page2.active', { state: 'visible' });

    const preserved = await page.evaluate(() => ({
      currentStep,
      wizardSelections: { ...wizardSelections },
      step4Visible: getComputedStyle(document.getElementById('step-4')).display !== 'none',
      step1Visible: getComputedStyle(document.getElementById('step-1')).display !== 'none',
      selectedValues: [...document.querySelectorAll('#page2 .option-card.selected')].map((el) => el.getAttribute('onclick')),
      pressedTrueValues: [...document.querySelectorAll('#page2 .option-card[aria-pressed="true"]')].map((el) => el.getAttribute('onclick')),
    }));

    assert.equal(preserved.currentStep, 4);
    assert.equal(preserved.step4Visible, true);
    assert.equal(preserved.step1Visible, false);
    assert.deepEqual(preserved.wizardSelections, {
      goal: 'career',
      skill: 'project',
      level: 'intermediate',
      style: 'interactive',
    });
    assert.equal(preserved.selectedValues.length, 4);
    assert.deepEqual(preserved.selectedValues, preserved.pressedTrueValues);

    // الرجوع عبر «السابق» يؤكد بقاء التحديد في كل خطوة
    await page.locator('#step-4 button', { hasText: 'السابق' }).click();
    assert.equal(await page.locator(`#step-3 .option-card[onclick*="'intermediate'"]`).evaluate((e) => e.classList.contains('selected') && e.getAttribute('aria-pressed') === 'true'), true);
    await page.locator('#step-3 button', { hasText: 'السابق' }).click();
    assert.equal(await page.locator(`#step-2 .option-card[onclick*="'project'"]`).evaluate((e) => e.classList.contains('selected') && e.getAttribute('aria-pressed') === 'true'), true);
    await page.locator('#step-2 button', { hasText: 'السابق' }).click();
    assert.equal(await page.locator(`#step-1 .option-card[onclick*="'career'"]`).evaluate((e) => e.classList.contains('selected') && e.getAttribute('aria-pressed') === 'true'), true);
    await shot(page, 'bug04-testB-edit-selections-preserved');

    expectClean(report);
  } finally {
    await context.close();
  }
});

test('BUG-04 Test C: الوصول الكامل بلوحة المفاتيح لبطاقات التقييم الـ15 دون قفز تمرير الصفحة', async () => {
  const { context, page, report } = await openPage({ name: 'short-viewport', width: 900, height: 480 });
  try {
    await page.click('#page1 button.btn-primary');
    await page.waitForSelector('#page2.active', { state: 'visible' });

    const a11yInventory = await page.evaluate(() => {
      const wizardCards = [...document.querySelectorAll('#page2 .option-card')];
      const mktCards = [...document.querySelectorAll('#page10 .option-card')];
      return {
        wizardCardCount: wizardCards.length,
        allHaveTabindex: wizardCards.every((c) => c.getAttribute('tabindex') === '0'),
        allHaveRoleButton: wizardCards.every((c) => c.getAttribute('role') === 'button'),
        allDefaultAriaFalse: wizardCards.every((c) => c.getAttribute('aria-pressed') === 'false'),
        mktCardsUntouched: mktCards.every((c) => !c.hasAttribute('onkeydown')),
      };
    });
    assert.deepEqual(a11yInventory, {
      wizardCardCount: 15,
      allHaveTabindex: true,
      allHaveRoleButton: true,
      allDefaultAriaFalse: true,
      mktCardsUntouched: true,
    });

    // الانتقال بمفتاح Tab حتى تصل البؤرة إلى البطاقة الأولى في الخطوة 1
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      const onFirstCard = await page.evaluate(() => {
        const first = document.querySelector('#step-1 .option-card');
        return document.activeElement === first;
      });
      if (onFirstCard) break;
    }

    const focusCheck = await page.evaluate(() => {
      const first = document.querySelector('#step-1 .option-card');
      const cs = getComputedStyle(first);
      return {
        isActive: document.activeElement === first,
        matchesFocusVisible: first.matches(':focus-visible'),
        outlineStyle: cs.outlineStyle,
        outlineWidth: cs.outlineWidth,
      };
    });
    assert.equal(focusCheck.isActive, true, 'البطاقة الأولى استقبلت التركيز عبر Tab');
    assert.equal(focusCheck.matchesFocusVisible, true);
    assert.equal(focusCheck.outlineStyle, 'solid');
    assert.notEqual(focusCheck.outlineWidth, '0px');

    // التفعيل بمفتاح Enter على البطاقة الأولى
    await page.keyboard.press('Enter');
    assert.deepEqual(
      await page.evaluate(() => [...document.querySelectorAll('#step-1 .option-card')].map((c) => ({
        selected: c.classList.contains('selected'),
        pressed: c.getAttribute('aria-pressed'),
      }))),
      [
        { selected: true, pressed: 'true' },
        { selected: false, pressed: 'false' },
        { selected: false, pressed: 'false' },
        { selected: false, pressed: 'false' },
      ]
    );
    await shot(page, 'bug04-testC-keyboard-focus-and-enter');

    // الانتقال عبر Tab للبطاقة الثانية وتفعيلها بمفتاح Space مع التحقق من عدم حدوث قفز تمرير
    await page.keyboard.press('Tab');
    const canScroll = await page.evaluate(() => {
      window.scrollTo(0, 20);
      return { scrollBefore: window.scrollY, maxScroll: document.documentElement.scrollHeight - window.innerHeight };
    });
    assert.equal(canScroll.maxScroll > 20, true, 'الصفحة قابلة للتمرير لاختبار منع قفز Space بصدق');
    await page.keyboard.press('Space');

    const afterSpace = await page.evaluate(() => ({
      scrollAfter: window.scrollY,
      goalSelection: wizardSelections.goal,
      cards: [...document.querySelectorAll('#step-1 .option-card')].map((c) => ({
        selected: c.classList.contains('selected'),
        pressed: c.getAttribute('aria-pressed'),
      })),
    }));
    assert.equal(afterSpace.scrollAfter, canScroll.scrollBefore, 'مفتاح Space لم يسبب تمرير الصفحة');
    assert.equal(afterSpace.goalSelection, 'career');
    assert.deepEqual(afterSpace.cards, [
      { selected: false, pressed: 'false' },
      { selected: true, pressed: 'true' },
      { selected: false, pressed: 'false' },
      { selected: false, pressed: 'false' },
    ]);

    expectClean(report);
  } finally {
    await context.close();
  }
});

test('BUG-04 Test D: فتح المعالج والتنقل داخله دون إكماله لا يمس userProfile أو التقدم أو SkillCoins أو المهارات الأخرى', async () => {
  const { context, page, report } = await openPage(VIEWPORTS[1]);
  try {
    await seedAndReload(page, {
      skillcompass_profile: {
        id: 'prof-bug04-integrity',
        name: 'أمين',
        email: 'amine@example.com',
        goal: 'entrepreneur',
        skill: 'ecommerce',
        level: 'beginner',
        style: 'video',
      },
      skillcompass_progress: {
        completedLessons: [1, 2],
        quizPassedLessons: [1, 2],
        skillCoins: 75,
        lastQuizResult: null,
        progressSkill: 'ecommerce',
        lessonProgressBySkill: {
          finance: { completedLessons: [25], quizPassedLessons: [25] },
        },
      },
    });
    await page.evaluate(() => navigateTo('page5'));
    await page.waitForSelector('#page5.active', { state: 'visible' });

    const beforeSnapshot = await page.evaluate(() => ({
      profileMem: JSON.parse(JSON.stringify(userProfile)),
      progressMem: JSON.parse(JSON.stringify(userProgress)),
      profileStorage: JSON.parse(localStorage.getItem('skillcompass_profile')),
      progressStorage: JSON.parse(localStorage.getItem('skillcompass_progress')),
    }));

    // فتح المعالج لمسار مختلف والتنقل بين الخطوات واختيار قيم مؤقتة دون الضغط على «عرض المسار التعليمي»
    await page.click('[data-simulation-gate="page10"] .sim-gate-link');
    await page.waitForSelector('#page2.active', { state: 'visible' });
    await page.locator(`#step-1 .option-card[onclick*="'knowledge'"]`).click();
    await page.locator('#step-1 button', { hasText: 'التالي' }).click();
    await page.locator(`#step-2 .option-card[onclick*="'marketing'"]`).click();
    await page.locator('#step-2 button', { hasText: 'التالي' }).click();
    await page.locator(`#step-3 .option-card[onclick*="'advanced'"]`).click();
    await page.locator('#step-3 button', { hasText: 'السابق' }).click();
    await page.evaluate(() => navigateTo('page5'));
    await page.waitForSelector('#page5.active', { state: 'visible' });

    const afterSnapshot = await page.evaluate(() => ({
      profileMem: JSON.parse(JSON.stringify(userProfile)),
      progressMem: JSON.parse(JSON.stringify(userProgress)),
      profileStorage: JSON.parse(localStorage.getItem('skillcompass_profile')),
      progressStorage: JSON.parse(localStorage.getItem('skillcompass_progress')),
    }));

    assert.deepEqual(afterSnapshot.profileMem, beforeSnapshot.profileMem);
    assert.deepEqual(afterSnapshot.progressMem, beforeSnapshot.progressMem);
    assert.deepEqual(afterSnapshot.profileStorage, beforeSnapshot.profileStorage);
    assert.deepEqual(afterSnapshot.progressStorage, beforeSnapshot.progressStorage);
    assert.equal(afterSnapshot.progressMem.skillCoins, 75);
    assert.deepEqual(afterSnapshot.progressMem.completedLessons, [1, 2]);
    assert.deepEqual(afterSnapshot.progressMem.lessonProgressBySkill, {
      finance: { completedLessons: [25], quizPassedLessons: [25] },
    });

    expectClean(report);
  } finally {
    await context.close();
  }
});

test('حماية حصة المعلم الذكي اليومية (5 أسئلة/يوم + تهدئة 15 ثانية) دون المساس بالأزرار السريعة المجانية', async () => {
  const { context, page, report } = await openPage(VIEWPORTS[1]);
  try {
    let apiCalls = 0;
    let nextReply = { status: 200, body: { allowed: true, answer: 'إجابة تعليمية تجريبية من Gemini' } };

    await page.route('**/api/ai-teacher', async (route) => {
      apiCalls++;
      await route.fulfill({
        status: nextReply.status,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(nextReply.body),
      });
    });

    await seedAndReload(page, {
      skillcompass_profile: {
        id: 'prof-quota-e2e',
        name: 'سارة',
        email: 'sara@example.com',
        goal: 'entrepreneur',
        skill: 'ecommerce',
        level: 'beginner',
        style: 'video',
      },
      skillcompass_progress: {
        completedLessons: [],
        quizPassedLessons: [],
        skillCoins: 20,
        lastQuizResult: null,
        progressSkill: 'ecommerce',
      },
    });

    await page.evaluate(() => openSpecificLesson(0));
    await page.waitForSelector('#page6.active', { state: 'visible' });
    assert.match(await page.locator('#ai-teacher-quota-info').innerText(), /5 \/ 5/);

    // 1) خطأ مزوّد أو سؤال مرفوض النطاق لا يخصمان من الحصة اليومية للطالب
    nextReply = { status: 200, body: { error: 'ai_unavailable' } };
    await page.fill('#ai-teacher-question', 'كيف أحسب سعر بيع يغطي كل التكاليف؟');
    await page.click('#ai-teacher-submit-btn');
    await page.waitForFunction(() => document.getElementById('ai-teacher-response').textContent !== 'جاري التفكير...');
    assert.equal(apiCalls, 1);
    assert.match(await page.locator('#ai-teacher-quota-info').innerText(), /5 \/ 5/);

    nextReply = { status: 200, body: { allowed: false, message: 'هذا السؤال خارج نطاق الدرس.' } };
    await page.click('#ai-teacher-submit-btn');
    await page.waitForFunction(() => document.getElementById('ai-teacher-response').textContent !== 'جاري التفكير...');
    assert.equal(apiCalls, 2);
    assert.match(await page.locator('#ai-teacher-quota-info').innerText(), /5 \/ 5/);

    // 2) إجابة ناجحة تخصم سؤالاً واحداً (4 / 5) وتفعّل مهلة التهدئة 15 ثانية
    nextReply = { status: 200, body: { allowed: true, answer: 'السعر يساوي التكلفة مقسومة على واحد ناقص الهامش.' } };
    await page.click('#ai-teacher-submit-btn');
    await page.waitForFunction(() => document.getElementById('ai-teacher-response').textContent !== 'جاري التفكير...');
    assert.equal(apiCalls, 3);
    assert.match(await page.locator('#ai-teacher-response').innerText(), /السعر يساوي التكلفة/);
    assert.match(await page.locator('#ai-teacher-quota-info').innerText(), /4 \/ 5/);

    // ضغطة ثانية فورية خلال مهلة الـ 15 ثانية لا ترسل أي طلب للشبكة
    await page.click('#ai-teacher-submit-btn');
    assert.equal(apiCalls, 3, 'التهدئة منعت إرسال طلب مكرر');
    assert.match(await page.locator('#ai-teacher-response').innerText(), /يرجى الانتظار/);

    // 3) عند استنفاد الأسئلة الـ 5 لليوم الحالي: لا يُرسل أي طلب للشبكة، وتبقى أزرار المساعد السريعة فعالة مجاناً
    await page.evaluate(() => {
      const today = getAiTeacherTodayKey();
      localStorage.setItem('skillcompass_ai_quota_v1', JSON.stringify({ date: today, used: 5, cooldownUntil: 0 }));
      updateAiTeacherQuotaUI();
    });
    assert.match(await page.locator('#ai-teacher-quota-info').innerText(), /0 \/ 5/);
    await page.click('#ai-teacher-submit-btn');
    assert.equal(apiCalls, 3, 'الحصة اليومية المنتهية لم ترسل أي استدعاء API');
    assert.match(await page.locator('#ai-teacher-response').innerText(), /استنفدت حصتك اليومية/);

    await page.locator('.ai-buttons button').first().click();
    assert.equal(await page.locator('#ai-response').evaluate((e) => e.classList.contains('show')), true);

    expectClean(report);
  } finally {
    await context.close();
  }
});

test('مشغل فيديو الدروس: تشغيل عند الضغط في الدرس 1 من التجارة الإلكترونية وإيقاف تلقائي عند الخروج', async () => {
  const { context, page, report } = await openPage(VIEWPORTS[1]);
  try {
    // اعتراض طلب embed محلياً للتحقق من تشغيل المشغل دون اعتماد على الشبكة الخارجية
    let embedRequested = '';
    await page.route('https://www.youtube-nocookie.com/**', async (route) => {
      embedRequested = route.request().url();
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html><body>mock youtube player</body></html>',
      });
    });

    await seedAndReload(page, {
      skillcompass_profile: {
        id: 'prof-video-e2e',
        name: 'كريم',
        email: 'karim@example.com',
        goal: 'entrepreneur',
        skill: 'ecommerce',
        level: 'beginner',
        style: 'video',
      },
      skillcompass_progress: {
        completedLessons: [1, 2],
        quizPassedLessons: [1, 2],
        skillCoins: 70,
        lastQuizResult: null,
        progressSkill: 'ecommerce',
      },
    });

    // 1) فتح الدرس 1 يعرض بطاقة التشغيل دون أي طلب خارجي مسبق
    await page.evaluate(() => openSpecificLesson(0));
    await page.waitForSelector('#page6.active', { state: 'visible' });
    assert.equal(embedRequested, '', 'لا يُحمّل iframe قبل ضغط الطالب');
    assert.equal(await page.locator('#lesson-video-play-btn').isVisible(), true);
    assert.equal(
      await page.locator('#lesson-video-external-link').getAttribute('href'),
      'https://www.youtube.com/watch?v=DL7SpzwqZG0'
    );

    // 2) الضغط على زر التشغيل يركّب iframe بـ youtube-nocookie و referrerpolicy الصحيحة
    await page.click('#lesson-video-play-btn');
    await page.waitForSelector('#lesson-video-iframe', { state: 'attached' });
    assert.equal(
      await page.locator('#lesson-video-iframe').getAttribute('src'),
      'https://www.youtube-nocookie.com/embed/DL7SpzwqZG0?autoplay=1&rel=0'
    );
    assert.equal(
      await page.locator('#lesson-video-iframe').getAttribute('referrerpolicy'),
      'strict-origin-when-cross-origin'
    );
    assert.match(embedRequested, /youtube-nocookie\.com\/embed\/DL7SpzwqZG0/);

    // 3) الخروج إلى لوحة التحكم يوقف المشغل ويزيل الـ iframe فوراً
    await page.evaluate(() => navigateTo('page5'));
    await page.waitForSelector('#page5.active', { state: 'visible' });
    assert.equal(await page.locator('#lesson-video-iframe').count(), 0, 'توقف الفيديو عند مغادرة صفحة الدرس');

    // 4) الدرس 2 مربوط بـ zr8UrEQtj3c، وأول درس غير مربوط بعد يعرض رسالة التجهيز بنظافة
    await page.evaluate(() => openSpecificLesson(1));
    await page.waitForSelector('#page6.active', { state: 'visible' });
    assert.equal(
      await page.locator('#lesson-video-external-link').getAttribute('href'),
      'https://www.youtube.com/watch?v=zr8UrEQtj3c'
    );

    const emptyIdx = await page.evaluate(() => SKILL_DATABASE.ecommerce.lessons.findIndex((l) => !l.videoUrl));
    if (emptyIdx >= 0) {
      await page.evaluate((idx) => {
        currentLessonIndex = idx;
        renderLessonPage();
      }, emptyIdx);
      assert.equal(await page.locator('#lesson-video-play-btn').count(), 0);
      assert.match(await page.locator('#lesson-video').innerText(), /قيد التجهيز/);
    }

    expectClean(report);
  } finally {
    await context.close();
  }
});

