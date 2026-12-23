/*
 * sensor-log.js — журнал датчиков и «отметки» для проверки AR SatContact на телефоне по USB (задача 5-02).
 * НЕ часть сайта. Запускается из консоли DevTools (edge://inspect → inspect) на странице сайта,
 * открытой на телефоне; работает и на ПК вместе с ar-pc-shim.js.
 *
 * Как загрузить (страница открыта с ПК через проброс порта, http://localhost:<порт>/satcontact/):
 *   var s = document.createElement('script'); s.src = '/shim/sensor-log.js'; document.head.appendChild(s);
 * На опубликованном сайте (https) файла /shim/ нет: вставить в консоль весь текст этого файла.
 *
 * Что умеет (всё — из консоли):
 *   arLog.info()            — модель телефона, версии Android и Chrome, экран, камера, строка GPS, кеши;
 *   arLog.mark('ровно')     — отметка: средние alpha/beta/gamma за последние 0,5 с и что из них следует:
 *                              курс «как считает версия 1.2» (360 − alpha), курс оси камеры по полной
 *                              матрице, высота оси камеры, наклон вбок; печатает таблицу отметок и разности
 *                              с первой отметкой;
 *   arLog.record(10)        — записать поток событий ориентации 10 секунд (обе ленты);
 *   arLog.state()           — что сейчас рисует AR: курс камеры по матрице AR и поправка AR
 *                              (калибровка + склонение) = курс по матрице AR − курс оси камеры по датчику;
 *   arLog.snap('имя.png')   — снимок: кадр камеры + линии + метки одной картинкой, сохранить на ПК;
 *   arLog.save('имя.json')  — сохранить отметки, записи и сведения на ПК (POST /__save/, сервер serve.py);
 *   arLog.camera()          — опыт «Камера» (задача 5-10): дорожка камеры AR, список камер, снимок takePhoto() и
 *                              числа его EXIF (сам снимок не сохраняется) — отметка «camera-probe»;
 *   copy(arLog.json())      — то же в буфер обмена ПК (работает только в консоли DevTools).
 * Каждое нажатие «Зафиксировать» в AR записывается отметкой само (метка 'fix:<тело>').
 * С задачи 5-07 каждая отметка (и «Снимок») пишет обе ленты отдельно — feeds.absolute (deviceorientationabsolute, с
 * компасом) и feeds.relative (deviceorientation, без компаса): alpha, beta, gamma, absolute, курс и высота оси камеры —
 * и режим AR (ar: гироскоп или компас, поправки обеих лент с последнего «Зафиксировать»). У отметок 'fix:' и 'hold:'
 * (нажатие кнопки компаса) поле arAfter — режим и поправки сразу после нажатия. Разбор пар калибровок —
 * tasks/5-07-work/pairs.js.
 * С задачи 5-21 — непрерывная запись (поле track в сохранённом файле, arLog.track()): пока открыт экран AR, не реже
 * 10 раз в секунду пишется строка — обе ленты (alpha, beta, gamma), наибольшая за шаг скорость поворота телефона
 * (devicemotion.rotationRate), режим AR и состояние защиты от рывков (SatContactAr.getHold().guard). Хранятся последние
 * 20 минут. Отметки, калибровки, «↻ Калиб.», кнопка компаса и срабатывание защиты привязаны к записи: track.events и
 * поле trackAt у отметки — время от начала записи и номер строки. Места, целей калибровки и времени суток в записи нет.
 * Разбор рывков — tasks/5-21-work/jerks.js.
 * С задачи 5-23 — раздел gyro сохранённого файла (arLog.gyro()): рядом с каждой строкой непрерывной записи — все события
 * devicemotion этого шага (rotationRate: alpha, beta, gamma и время события до 0,1 мс), курс своего гироскопа сайта
 * (без поправки калибровки), какая лента рисует картинку и состояние своего гироскопа; события: старт своего гироскопа
 * (его поза), скачок ленты без компаса (переключение), сверка осей, потеря позы, учение ухода. По этому разделу свой
 * гироскоп складывается заново (tools/stage5/sv-checks/task-5-23/scripts/regyro.js). Мест, целей и времени суток в нём нет.
 * С задачи 5-24 — раздел zoom сохранённого файла (arLog.zoom()): лупа AR во времени. На каждом шаге непрерывной записи
 * сверяется лупа сайта (SatContactAr.getCamera().zoom): ступень, зум камеры по настройке дорожки, запрошенный зум камеры,
 * увеличение на экране, работает ли зум камеры; первый шаг после входа в AR и каждая перемена — событие с t и n строки
 * записи. Мест, целей и времени суток в нём нет. «Снимок» учитывает увеличение картинки на экране (лупа 4×).
 * С задачи 5-08 — угол экрана (телефон боком): у каждой отметки и «Снимка» поле screenAngle (screen.orientation.angle, как его
 * берёт AR: SatContactAr.getHints().screenAngle), в camera — угол кадра AR; поворот экрана при открытом AR — событие
 * screen-turn непрерывной записи (from — прежний угол, null — первый шаг после входа в AR, если телефон уже боком; to — новый;
 * w, h — окно, CSS px).
 * С задачи 5-28 — метка цели «по компасу» до калибровки: у отметки и «Снимка», сделанных в панели калибровки, пока сайт
 * показывает на картинке метку выбранной цели и стрелку к ней, — поле calibView (byCompass: true, сдвиг метки от прицела
 * offDeg, «разница» строки панели deltaDeg, показана ли стрелка и куда — arrow, arrowDirDeg); только относительные числа.
 * «Снимок» до калибровки показывает метку и стрелку (холст AR — как после калибровки). Поля кадра AR (arMatrix, camera,
 * arCameraAz, arCorrection) у отметки — по-прежнему только от кадров после калибровки: кадры панели калибровки в них не идут.
 * С задачи 5-15 — раздел satcam сохранённого файла (arLog.satcam()): приём данных помощника «Камера SatContact» сайтом.
 * События хранит сам сайт (SatContactAr.getHelper().events, последние 20, без времени): помощник открывает сайт адресом без
 * ?arlog=1, и журнала в этот миг на странице нет — он забирает события при сохранении. receive — данные приняты (номер
 * приёма, версия помощника, модель телефона, метки камер) или отказ с причиной; apply — данные применены к открытой камере
 * (ключ камеры, угол, каким вариантом и чем взят) или отказ с причиной; reset — человек сбросил угол камеры. Из передачи в
 * журнал идут только данные камер, модель телефона и версия помощника — известные сайту поля; самой строки передачи нет.
 *
 * Без консоли: если тег скрипта дописан в копию (make_copy.py --inject-log), открыть на телефоне адрес
 * с ?arlog=1 — слева на экране появятся кнопки «Отметка N», «Снимок», «Камера» (опыт 5-10), «Сохранить». То же из консоли:
 * arLog.panel().
 */
(function () {
  'use strict';
  if (window.arLog) { console.log('arLog уже загружен'); return; }
  // Тег, дописанный в копию index.html (make_copy.py --inject-log), молчит, пока в адресе нет ?arlog=1
  var cs = document.currentScript;
  var wantPanel = /[?&]arlog=1(&|$)/.test(location.search);
  if (cs && cs.dataset && cs.dataset.when === 'arlog' && !wantPanel) return;

  var DEG = Math.PI / 180, RAD = 180 / Math.PI;
  var BUF_MS = 3000;
  var abs = [], rel = [];           // последние события: {t, a, b, g}
  var counts = { abs: 0, rel: 0, absNull: 0, relNull: 0, since: Date.now() };
  var marks = [], records = [], fixes = 0;
  var recording = null;
  var tap = { calls: 0, last: null, pendingSnap: null };
  var perm = {};

  function norm360(a) { return ((a % 360) + 360) % 360; }
  function norm180(a) { a = norm360(a); return a >= 180 ? a - 360 : a; }
  function r3(v) { return v == null ? null : Math.round(v * 1000) / 1000; }
  function clamp1(v) { return v > 1 ? 1 : (v < -1 ? -1 : v); }

  // Что следует из углов события (R = Rz(alpha)·Rx(beta)·Ry(gamma), ось камеры = −z устройства)
  function derive(a, b, g) {
    var al = a * DEG, be = b * DEG, ga = g * DEG;
    var ca = Math.cos(al), sa = Math.sin(al), cb = Math.cos(be), sb = Math.sin(be), cg = Math.cos(ga), sg = Math.sin(ga);
    var fx = -(cg * sa * sb + ca * sg), fy = -(sa * sg - ca * cg * sb), fz = -(cb * cg);
    var R20 = -cb * sg, R21 = sb;
    return {
      headingOld: norm360(360 - a),                          // курс камеры, как его берёт ar.js 1.2 при «Зафиксировать»
      headingAxis: norm360(Math.atan2(fx, fy) * RAD),        // курс оси камеры по полной матрице
      elevAxis: Math.asin(clamp1(fz)) * RAD,                 // высота оси камеры над горизонтом
      roll: Math.atan2(-R20, R21) * RAD                      // наклон вбок вокруг оси камеры (плюс — по часовой)
    };
  }

  function onAbs(e) {
    counts.abs++;
    if (e.alpha == null) { counts.absNull++; return; }
    var s = { t: Date.now(), a: e.alpha, b: e.beta || 0, g: e.gamma || 0, absolute: !!e.absolute };
    abs.push(s);
    track.step.na++;
    stepFeedRate('wa', feedRate('abs', s));
    while (abs.length && s.t - abs[0].t > BUF_MS) abs.shift();
    if (recording) recording.abs.push([s.t - recording.t0, r3(s.a), r3(s.b), r3(s.g)]);
  }
  function onRel(e) {
    counts.rel++;
    if (e.alpha == null) { counts.relNull++; return; }
    var s = { t: Date.now(), a: e.alpha, b: e.beta || 0, g: e.gamma || 0, absolute: !!e.absolute };
    rel.push(s);
    track.step.nr++;
    stepFeedRate('wr', feedRate('rel', s));
    while (rel.length && s.t - rel[0].t > BUF_MS) rel.shift();
    if (recording) recording.rel.push([s.t - recording.t0, r3(s.a), r3(s.b), r3(s.g)]);
  }

  /* ---------- непрерывная запись (задача 5-21) ----------
   * Пока открыт экран AR, каждые TRACK_STEP_MS пишется строка: последние углы обеих лент и сколько их событий пришло за
   * шаг, наибольшая за шаг скорость поворота (длина вектора devicemotion.rotationRate, °/с) и число таких событий,
   * режим AR, состояние защиты от рывков. Кольцо — последние TRACK_KEEP_MS. Строка — числа через запятую в порядке
   * TRACK_COLS (пусто — значения нет): так файл в несколько раз короче. В записи только время от её начала: ни места,
   * ни целей калибровки (Солнце, Луна, ориентир), ни времени суток. */
  var TRACK_STEP_MS = 80;                    // шаг записи: 12,5 раза в секунду (не реже 10)
  var TRACK_KEEP_MS = 20 * 60 * 1000;        // кольцо: последние 20 минут (не меньше 15)
  var TRACK_CAP = Math.ceil(TRACK_KEEP_MS / TRACK_STEP_MS);
  var TRACK_EVENTS_MAX = 2000;
  // t — мс от начала записи; aa, ab, ag — углы ленты с компасом (deviceorientationabsolute), na — её событий за шаг,
  // wa — наибольшая за шаг скорость поворота по самой этой ленте, °/с; ra, rb, rg, nr, wr — то же у ленты без компаса
  // (deviceorientation); w — наибольшая скорость поворота за шаг по гироскопу (devicemotion.rotationRate), °/с, nm —
  // событий devicemotion с числами скорости за шаг; mode — 0 до калибровки, 1 гироскоп, 2 компас; g — защита, сумма:
  // 1 сработала, 2 строка о рывке на экране, 4 скорость от devicemotion, 8 скорость запасным путём (по лентам),
  // 16 показана строка расхождения лент; gmax — наибольшая скорость после «Зафиксировать» по счёту сайта, °/с;
  // div — расхождение лент по счёту сайта «компас − гироскоп», °
  var TRACK_COLS = ['t', 'aa', 'ab', 'ag', 'na', 'wa', 'ra', 'rb', 'rg', 'nr', 'wr', 'w', 'nm', 'mode', 'g', 'gmax', 'div'];
  function newStep() { return { na: 0, nr: 0, nm: 0, w: null, wa: null, wr: null }; }
  var track = { t0: null, rows: new Array(TRACK_CAP), head: 0, size: 0, written: 0, events: [], open: false,
                step: newStep(), motion: { events: 0, rated: 0 }, tripped: false };
  function r1(v) { return Math.round(v * 10) / 10; }
  function r2(v) { return Math.round(v * 100) / 100; }

  // Скорость поворота по самой ленте — тем же счётом, что запасной путь защиты сайта: полный угол поворота между
  // нынешним положением ленты и самым свежим из прежних не моложе TRACK_FEED_BASE_MS, делённый на время между ними
  // (null — такого прежнего положения ещё нет). У неподвижного телефона событий ленты нет (порог Chrome 0,1°).
  var TRACK_FEED_BASE_MS = 100;
  var trail = { abs: [], rel: [] };
  function rotM(a, b, g) {
    var al = a * DEG, be = b * DEG, ga = g * DEG;
    var ca = Math.cos(al), sa = Math.sin(al), cb = Math.cos(be), sb = Math.sin(be), cg = Math.cos(ga), sg = Math.sin(ga);
    return [ca * cg - sa * sb * sg, -cb * sa, cg * sa * sb + ca * sg, cg * sa + ca * sb * sg, ca * cb, sa * sg - ca * cg * sb, -cb * sg, sb, cb * cg];
  }
  function feedRate(key, s) {
    var tr = trail[key], m = rotM(s.a, s.b, s.g);
    while (tr.length > 1 && s.t - tr[1].t >= TRACK_FEED_BASE_MS) tr.shift();
    var ref = (tr.length && s.t - tr[0].t >= TRACK_FEED_BASE_MS) ? tr[0] : null;
    tr.push({ t: s.t, m: m });
    if (!ref) return null;
    var sum = 0;
    for (var i = 0; i < 9; i++) sum += ref.m[i] * m[i];
    return Math.acos(clamp1((sum - 1) / 2)) * RAD / ((s.t - ref.t) / 1000);
  }
  function stepFeedRate(col, w) {
    if (w != null && (track.step[col] == null || w > track.step[col])) track.step[col] = w;
  }

  // Скорость поворота телефона: длина вектора rotationRate, °/с (null — чисел в событии нет)
  function onMotion(e) {
    track.motion.events++;
    var r = e.rotationRate, sum = 0, n = 0;
    if (r) [r.alpha, r.beta, r.gamma].forEach(function (v) { if (typeof v === 'number' && isFinite(v)) { sum += v * v; n++; } });
    if (!n) return;
    track.motion.rated++;
    var w = Math.sqrt(sum);
    track.step.nm++;
    if (track.step.w == null || w > track.step.w) track.step.w = w;
    if (n === 3) gyroMotion(e, r);
  }

  /* ---------- раздел gyro (задача 5-23): rotationRate целиком и свой гироскоп сайта ----------
   * Пока открыт AR, к каждой строке непрерывной записи — строка gyro с тем же t: oh — курс оси камеры своего гироскопа
   * сайта без поправки калибровки (SatContactAr.getHold().own.heading), pf — лента картинки (0 — нет, 1 — без компаса,
   * 2 — с компасом, 3 — свой гироскоп), st — состояние своего гироскопа (сумма: 1 идёт, 2 оси сошлись, 4 оси не сошлись,
   * 8 поза потеряна, 16 подсказка «точность падает» на экране, 32 ведёт с каждой калибровки), rr — события devicemotion
   * шага: «T a b g» через «;», T — время события (event.timeStamp, без него — Date.now()) от первого события записи в
   * десятых долях мс; у первого события шага — полное, у следующих — прирост от прошлого события; a, b, g — rotationRate
   * alpha, beta, gamma, °/с (до 0,01). Кольцо — то же, что у непрерывной записи. */
  var GYRO_COLS = ['t', 'oh', 'pf', 'st', 'rr'];
  var gyro = { rows: new Array(TRACK_CAP), head: 0, size: 0, written: 0, events: [], ts0: null, lastT: null,
               step: [], empty: 0, prev: null };
  function eventT(e) {
    var t = e && e.timeStamp;
    return (typeof t === 'number' && isFinite(t) && t > 0) ? t : Date.now();
  }
  function gyroMotion(e, r) {
    if (!track.open) return;
    var t = eventT(e);
    if (gyro.ts0 == null) gyro.ts0 = t;
    var T = Math.round((t - gyro.ts0) * 10);
    var head = gyro.step.length ? T - gyro.lastT : T;
    gyro.lastT = T;
    gyro.step.push(head + ' ' + r2(r.alpha) + ' ' + r2(r.beta) + ' ' + r2(r.gamma));
  }
  function gyroEvent(kind, extra) {
    var ref = trackRef();
    if (!ref) return;
    var ev = { t: ref.t, n: ref.n, kind: kind };
    if (extra) Object.keys(extra).forEach(function (k) { ev[k] = extra[k]; });
    gyro.events.push(ev);
    if (gyro.events.length > TRACK_EVENTS_MAX) gyro.events.shift();
  }
  var FEED_CODE = { relative: 1, absolute: 2, own: 3 };
  /** Шаг раздела gyro (зовёт trackStep, когда AR открыт): строка и события по переменам getHold().own. */
  function gyroStep(now, h) {
    var o = h && h.own ? h.own : null, p = gyro.prev;
    if (o) {
      if (o.start && (!p || !p.start || p.start.seq !== o.start.seq)) {
        gyroEvent('own-start', { seq: o.start.seq, a: r3(o.start.alpha), b: r3(o.start.beta), g: r3(o.start.gamma),
          ts: o.start.ts != null && gyro.ts0 != null ? Math.round((o.start.ts - gyro.ts0) * 10) : null,
          drift: r3(o.start.drift * 60) });
      }
      if (p && o.jumps > p.jumps && o.jump) {
        gyroEvent('own-switch', { deg: r2(o.jump.deg), peak: o.jump.peak != null ? r1(o.jump.peak) : null,
          limit: o.jump.limit != null ? r2(o.jump.limit) : null, lead: o.leading ? 1 : 0 });
      }
      if (!p || p.axes !== o.axes) {
        var ar = o.axesResult;
        gyroEvent('own-axes', { state: o.axes, cos: ar ? r3(ar.cos) : null, scale: ar ? r3(ar.scale) : null, n: ar ? ar.n : null });
      }
      if (o.lost && (!p || !p.lost || p.lost.at !== o.lost.at)) gyroEvent('own-lost', { gapMs: o.lost.gapMs });
      if (p && o.driftLast && (!p.driftLast || o.driftN !== p.driftN || p.driftLast.e !== o.driftLast.e)) {
        gyroEvent('own-drift', { e: r2(o.driftLast.e), dtS: r1(o.driftLast.dtS), rate: r2(o.driftLast.rate * 60),
          used: o.driftLast.used ? 1 : 0, drift: r2(o.drift) });
      }
      // уход ленты без компаса (по нему — срок предупреждения) и почему свой гироскоп не идёт
      if (p && o.relLast && (!p.relLast || o.relN !== p.relN || p.relLast.e !== o.relLast.e)) {
        gyroEvent('rel-drift', { e: r2(o.relLast.e), dtS: r1(o.relLast.dtS), rate: r2(o.relLast.rate * 60),
          used: o.relLast.used ? 1 : 0, drift: r2(o.relDrift) });
      }
      if (!p || p.why !== o.why) gyroEvent('own-why', { why: o.why });
      // 5-25: лента уходит быстро — свой гироскоп ведёт с калибровки (уход ленты по двум учениям подряд)
      if (o.fast && (!p || !p.fast || p.fast.at !== o.fast.at)) {
        gyroEvent('own-lead', { why: o.leadWhy, rate: r2(o.fast.rate), deg: r2(o.fast.deg), dtS: r1(o.fast.dtS),
          rel: o.fast.relE != null ? r2(o.fast.relE) : null, own: o.fast.ownE != null ? r2(o.fast.ownE) : null });
      }
    }
    gyro.prev = o;
    var st = o ? (o.running ? 1 : 0) + (o.axes === 'ok' ? 2 : 0) + (o.axes === 'mismatch' ? 4 : 0) + (o.lost ? 8 : 0) +
      (o.hint && o.hint.shown ? 16 : 0) + (o.sticky ? 32 : 0) : '';
    var row = [now - track.t0, o && o.heading != null ? r2(o.heading) : '', h ? (FEED_CODE[h.feed] || 0) : '', st,
      gyro.step.join(';')].join(',');
    gyro.step = [];
    if (gyro.size < TRACK_CAP) { gyro.rows[(gyro.head + gyro.size) % TRACK_CAP] = row; gyro.size++; }
    else { gyro.rows[gyro.head] = row; gyro.head = (gyro.head + 1) % TRACK_CAP; }
    gyro.written++;
  }
  /** Раздел gyro как он ляжет в файл. */
  function gyroData() {
    var rows = [];
    for (var i = 0; i < gyro.size; i++) rows.push(gyro.rows[(gyro.head + i) % TRACK_CAP]);
    return {
      version: 1, stepMs: TRACK_STEP_MS, keepMs: TRACK_KEEP_MS, cols: GYRO_COLS,
      about: 'строка — поля через запятую в порядке cols, рядом со строкой track с тем же t; oh — курс оси камеры своего ' +
        'гироскопа сайта без поправки калибровки, град; pf — лента картинки: 0 нет, 1 без компаса, 2 с компасом, 3 свой ' +
        'гироскоп; st — свой гироскоп, сумма: 1 идёт, 2 оси сошлись, 4 оси не сошлись, 8 поза потеряна, 16 подсказка ' +
        '«точность падает», 32 ведёт с каждой калибровки; rr — события devicemotion шага через «;»: «T a b g», T — время ' +
        'события от первого события записи в десятых долях мс (у первого события шага полное, дальше прирост), a b g — ' +
        'rotationRate alpha beta gamma, град/с. events: own-start (a b g — поза старта, ts — время прошлого события ' +
        'devicemotion в тех же единицах, drift — вычитаемый уход, град/мин), own-switch (deg — скачок ленты без компаса, ' +
        'peak — наибольшая скорость перед ним, limit — порог), own-axes, own-lost, own-drift (уход своего гироскопа), ' +
        'rel-drift (уход ленты без компаса, по нему срок предупреждения), own-lead (why rel-fast — свой гироскоп ведёт с ' +
        'калибровки: уход ленты по двум учениям подряд rate град/мин, deg град за dtS с; rel и own — ошибка ленты и своего ' +
        'гироскопа на последнем промежутке, град), own-why (почему свой гироскоп не идёт: ' +
        'no-calibration, no-rotation-rate, no-relative, relative-absolute, axes, gap; пусто — идёт; axes-pending — идёт, оси ' +
        'сверяются)',
      written: gyro.written, dropped: gyro.written - gyro.size, events: gyro.events.slice(), rows: rows
    };
  }

  /* ---------- раздел zoom (задача 5-24): лупа AR во времени ----------
   * На каждом шаге непрерывной записи (AR открыт) читается SatContactAr.getCamera().zoom; первый шаг после входа в AR и
   * каждая перемена — событие { t, n, kind, m, c, cr, s, z, sup }: t и n — как у строки записи этого шага; kind — 'open'
   * (первый шаг после входа) | 'change'; m — ступень лупы (1, 2, 4); c — зум камеры по настройке дорожки, во сколько раз от
   * исходного; cr — запрошенный зум камеры (c ≠ cr — камера ещё не приняла); s — увеличение картинки на экране; z — всего (с
   * ним рисуются метки); sup — 1 зум камеры работает, 0 — нет (у камеры его нет или отказ). Числа до 0,01. На коде без
   * лупы событий нет. */
  var zoomLog = { events: [], prev: null, open: false };
  function zoomNow() {
    var z = null;
    try { var c = window.SatContactAr && window.SatContactAr.getCamera ? window.SatContactAr.getCamera() : null; z = c && c.zoom ? c.zoom : null; } catch (err) { z = null; }
    if (!z) return null;
    return { m: z.magnifier, c: r2(z.camera), cr: z.cameraRequested != null ? r2(z.cameraRequested) : null, s: r2(z.screen),
             z: r2(z.total), sup: z.cameraZoomSupported ? 1 : 0 };
  }
  /** Шаг раздела zoom (зовёт trackStep, когда AR открыт, до записи строки шага): событие при входе и при перемене. */
  function zoomStep(now) {
    var cur = zoomNow();
    if (!cur) return;
    var p = zoomLog.prev, first = !zoomLog.open;
    zoomLog.open = true;
    if (!first && p && ['m', 'c', 'cr', 's', 'z', 'sup'].every(function (k) { return p[k] === cur[k]; })) return;
    zoomLog.prev = cur;
    var ev = { t: now - track.t0, n: track.written, kind: first ? 'open' : 'change' };
    Object.keys(cur).forEach(function (k) { ev[k] = cur[k]; });
    zoomLog.events.push(ev);
    if (zoomLog.events.length > TRACK_EVENTS_MAX) zoomLog.events.shift();
  }
  /** Раздел zoom как он ляжет в файл. */
  function zoomData() {
    return {
      version: 1, stepMs: TRACK_STEP_MS,
      about: 'лупа AR: событие на первом шаге после входа в AR (kind open) и при каждой перемене (change); t, n — как у ' +
        'строки track этого шага; m — ступень лупы; c — зум камеры по настройке дорожки (во сколько раз от исходного); cr — ' +
        'запрошенный зум камеры (c не равен cr — камера ещё не приняла); s — увеличение картинки на экране; z — всего, с ним ' +
        'рисуются метки; sup — 1 зум камеры работает, 0 нет',
      events: zoomLog.events.slice()
    };
  }

  /* ---------- раздел satcam (задача 5-15): приём данных помощника «Камера SatContact» ----------
   * Сайт сам хранит последние события приёма (ar.js, satcamEvent): журнал их только забирает — SatContactAr.getHelper().
   * Событие: seq — номер по порядку; kind — 'receive' (ok, receipt — номер приёма, app, mk, md, sdk, perm, cams — метки
   * камер по данным, withFov — номера камер с углами; при отказе — code и reason словами) | 'apply' (ok, receipt, key — ключ
   * камеры «метка|длинная×короткая», frameRate потока; принято — n, fov — угол, by: img | cr | vs0, q, match: size | ratio,
   * variant { w, h, fps, buf }, note; отказ — code и reason) | 'reset' (key, receipt). Времени в событиях нет.
   * На коде сайта без приёма (до 5-15) раздел есть, site: false. */
  var SATCAM_EVENT_KEYS = ['seq', 'kind', 'ok', 'receipt', 'code', 'reason', 'app', 'mk', 'md', 'sdk', 'perm', 'cams', 'withFov',
    'key', 'frameRate', 'n', 'fov', 'by', 'q', 'match', 'variant', 'note'];
  function satcamData() {
    var h = null;
    try { h = window.SatContactAr && window.SatContactAr.getHelper ? window.SatContactAr.getHelper() : null; } catch (err) { h = null; }
    var out = {
      version: 1,
      about: 'приём данных помощника «Камера SatContact» сайтом: события хранит сайт (последние 20, без времени), журнал их ' +
        'забирает при сохранении. receive — данные приняты или отказ (code, reason); apply — применены к камере key (fov — ' +
        'угол по длинной стороне потока, by — чем взят: img картинка, cr ответ камеры с урезом, vs0 ответ камеры без ' +
        'стабилизации; variant — контрольный кадр) или отказ; reset — угол камеры сброшен человеком',
      site: !!h
    };
    if (!h) return out;
    out.receipt = h.receipt;
    out.has = !!h.has;
    out.app = h.app;
    out.dev = h.dev ? { mk: h.dev.mk, md: h.dev.md, sdk: h.dev.sdk } : null;
    out.cameras = (h.cameras || []).slice();
    out.applied = h.applied || {};
    out.reset = h.reset || {};
    out.key = h.key;
    out.pending = !!h.pending;
    out.last = h.last || null;
    // события — только известные поля
    out.events = (h.events || []).map(function (e) {
      var ev = {};
      SATCAM_EVENT_KEYS.forEach(function (k) { if (e && e[k] !== undefined) ev[k] = e[k]; });
      return ev;
    });
    return out;
  }

  /* ---------- метка цели «по компасу» до калибровки (задача 5-28) ----------
   * В панели калибровки сайт рисует на картинке метку выбранной цели там, где она по компасу, и стрелку из прицела к ней
   * (SatContactAr.getHints().calibView). Отметка и «Снимок», сделанные в это время, несут поле calibView:
   * { byCompass: true — метка показана «по компасу», offDeg — её сдвиг от прицела, градусы, deltaDeg — «разница» строки
   * панели (со знаком), arrow — показана ли стрелка, arrowDirDeg — куда она смотрит на экране (0 — вправо, 90 — вверх) }.
   * Только относительные числа: ни азимута цели, ни курса. Метки нет (цель не выбрана, компас молчит, калибровка уже
   * сделана) или код сайта прежний — поля нет. */
  function calibViewNow() {
    try {
      var h = window.SatContactAr && window.SatContactAr.getHints ? window.SatContactAr.getHints() : null;
      var c = h && h.calibView;
      if (!c || !c.byCompass) return null;
      return { byCompass: true, offDeg: r3(c.offDeg), deltaDeg: r3(c.deltaDeg), arrow: !!c.arrow,
               arrowDirDeg: c.arrow && c.dirDeg != null ? r3(c.dirDeg) : null };
    } catch (err) { return null; }
  }

  /* ---------- угол экрана (задача 5-08) ----------
   * Угол — как его берёт AR (SatContactAr.getHints().screenAngle); у кода без него — screen.orientation.angle. На каждом шаге
   * непрерывной записи (AR открыт) — событие screen-turn, если угол сменился; на первом шаге после входа — если телефон уже
   * боком (from: null). */
  var screenLog = { prev: null };
  function screenAngleNow() {
    try {
      var h = window.SatContactAr && window.SatContactAr.getHints ? window.SatContactAr.getHints() : null;
      if (h && typeof h.screenAngle === 'number') return h.screenAngle;
    } catch (err) { /* нет — ниже */ }
    var so = window.screen && window.screen.orientation;
    return so && typeof so.angle === 'number' ? so.angle : null;
  }
  function screenStep() {
    var a = screenAngleNow();
    if (a == null) return;
    var p = screenLog.prev;
    screenLog.prev = a;
    if (p === a || (p === null && a === 0)) return;
    trackEvent('screen-turn', { from: p, to: a, w: window.innerWidth, h: window.innerHeight });
  }

  /** Привязка к записи: время от её начала и число уже записанных строк (следующая строка получит этот номер). */
  function trackRef() {
    return track.t0 == null ? null : { t: Date.now() - track.t0, n: track.written };
  }
  function trackEvent(kind, extra) {
    var ref = trackRef();
    if (!ref) return null;
    var ev = { t: ref.t, n: ref.n, kind: kind };
    if (extra) Object.keys(extra).forEach(function (k) { ev[k] = extra[k]; });
    track.events.push(ev);
    if (track.events.length > TRACK_EVENTS_MAX) track.events.shift();
    return ev;
  }
  /** Вид отметки по началу подписи — в записи остаётся только он (в подписи «Снимка» — дата и время). */
  function markKind(label) {
    var l = String(label || '');
    return /^fix:/.test(l) ? 'fix' : /^hold:/.test(l) ? 'hold' : /^snap:/.test(l) ? 'snap' : /^camera-probe/.test(l) ? 'camera' : 'mark';
  }

  function trackStep() {
    var av = document.getElementById('arView');
    var open = !!av && !av.hidden;
    var now = Date.now();
    if (open !== track.open) {
      track.open = open;
      if (open && track.t0 == null) track.t0 = now;
      trackEvent(open ? 'ar-open' : 'ar-close');
      if (!open) zoomLog.open = false;          // 5-24: следующий вход — снова событие open раздела zoom
      if (!open) screenLog.prev = null;         // 5-08: следующий вход — угол заново (боком — событие с from: null)
    }
    var st = track.step;
    track.step = newStep();
    if (!open) return;
    zoomStep(now);                  // 5-24: лупа — событие с номером строки этого шага
    screenStep();                   // 5-08: поворот экрана — событие screen-turn
    var a = abs.length ? abs[abs.length - 1] : null, r = rel.length ? rel[rel.length - 1] : null;
    var h = null;
    try { h = window.SatContactAr && window.SatContactAr.getHold ? window.SatContactAr.getHold() : null; } catch (err) { h = null; }
    var g = h && h.guard ? h.guard : null;
    var bits = '';
    if (h) {
      bits = (g && g.tripped ? 1 : 0) + (g && g.shown ? 2 : 0) + (g && g.source === 'motion' ? 4 : 0) +
        (g && g.source === 'feed' ? 8 : 0) + (h.warn && h.warn.shown ? 16 : 0);
    }
    var tripped = !!(g && g.tripped);
    if (tripped && !track.tripped) {
      trackEvent('guard', { rate: g.trip ? r1(g.trip.rate) : null, source: g.trip ? g.trip.source : null });
    }
    track.tripped = tripped;
    var row = [now - track.t0,
      a ? r2(a.a) : '', a ? r2(a.b) : '', a ? r2(a.g) : '', st.na, st.wa == null ? '' : r1(st.wa),
      r ? r2(r.a) : '', r ? r2(r.b) : '', r ? r2(r.g) : '', st.nr, st.wr == null ? '' : r1(st.wr),
      st.w == null ? '' : r1(st.w), st.nm,
      h ? (h.mode === 'gyro' ? 1 : h.mode === 'compass' ? 2 : 0) : '', bits,
      g && g.max != null ? r1(g.max) : '', h && h.warn && h.warn.value != null ? r2(h.warn.value) : ''].join(',');
    if (track.size < TRACK_CAP) { track.rows[(track.head + track.size) % TRACK_CAP] = row; track.size++; }
    else { track.rows[track.head] = row; track.head = (track.head + 1) % TRACK_CAP; }
    track.written++;
    gyroStep(now, h);               // 5-23: строка раздела gyro с тем же t
  }

  /** Непрерывная запись как она ляжет в файл: строки по порядку (самая старая — первая) и события. */
  function trackData() {
    var rows = [];
    for (var i = 0; i < track.size; i++) rows.push(track.rows[(track.head + i) % TRACK_CAP]);
    var g = null;
    try { g = window.SatContactAr && window.SatContactAr.getHold ? window.SatContactAr.getHold().guard : null; } catch (err) { g = null; }
    return {
      version: 1, stepMs: TRACK_STEP_MS, keepMs: TRACK_KEEP_MS, cols: TRACK_COLS,
      about: 'строка — числа через запятую в порядке cols, пусто — значения нет; t — мс от начала записи; aa, ab, ag — ' +
        'углы ленты с компасом, na — её событий за шаг, wa — наибольшая за шаг скорость поворота по самой ленте, ' +
        'град/с; ra, rb, rg, nr, wr — то же у ленты без компаса; w — наибольшая скорость поворота за шаг по гироскопу ' +
        '(devicemotion.rotationRate), град/с, nm — событий с числами скорости; mode — 0 до калибровки, ' +
        '1 гироскоп, 2 компас; g — защита, сумма: 1 сработала, 2 строка о рывке на экране, 4 скорость от devicemotion, ' +
        '8 скорость по лентам, 16 строка расхождения лент; gmax — наибольшая скорость после «Зафиксировать», град/с; ' +
        'div — расхождение лент «компас − гироскоп», град. events: n — номер строки (с начала записи), kind — ar-open, ' +
        'ar-close, fix, recalib, hold, mark, snap, camera, guard, screen-turn (5-08: поворот экрана; from, to — угол экрана, ' +
        'градусы, from null — первый шаг после входа, телефон уже боком; w, h — окно, CSS px); mark — номер отметки в marks',
      written: track.written, dropped: track.written - track.size, open: track.open,
      limitDps: g ? g.limitDps : null,
      motion: { events: track.motion.events, rated: track.motion.rated, permission: g && g.motion ? g.motion.permission : null },
      events: track.events.slice(), rows: rows
    };
  }

  // Среднее по последним ms миллисекундам (углы — через синус и косинус)
  function mean(buf, ms) {
    var now = Date.now(), n = 0, sa = 0, ca = 0, sb = 0, cb = 0, sg = 0, cg = 0;
    for (var i = buf.length - 1; i >= 0; i--) {
      if (now - buf[i].t > ms) break;
      n++;
      sa += Math.sin(buf[i].a * DEG); ca += Math.cos(buf[i].a * DEG);
      sb += Math.sin(buf[i].b * DEG); cb += Math.cos(buf[i].b * DEG);
      sg += Math.sin(buf[i].g * DEG); cg += Math.cos(buf[i].g * DEG);
    }
    if (!n) return null;
    return { n: n, a: norm360(Math.atan2(sa, ca) * RAD), b: Math.atan2(sb, cb) * RAD, g: Math.atan2(sg, cg) * RAD };
  }

  function rateHz(buf) {
    if (buf.length < 2) return 0;
    var dt = (buf[buf.length - 1].t - buf[0].t) / 1000;
    return dt > 0 ? (buf.length - 1) / dt : 0;
  }

  // Углы «сейчас»: среднее за 0,5 с, а если за это время событий не было — последнее присланное значение.
  // Chrome шлёт событие ориентации только при сдвиге угла от 0,1° (находка задачи 5-04): у неподвижного телефона
  // событий может не быть секундами, но последнее значение и есть нынешнее с точностью 0,1°.
  function current(buf) {
    var m = mean(buf, 500);
    if (m) { m.staleMs = 0; return m; }
    if (!buf.length) return null;
    var s = buf[buf.length - 1];
    return { n: 1, a: s.a, b: s.b, g: s.g, staleMs: Date.now() - s.t };
  }

  // Задача 5-07: одна лента в отметке — углы «сейчас» (как current), absolute последнего события, курс и высота оси камеры
  function feedRec(buf) {
    var m = current(buf);
    if (!m) return null;
    var d = derive(m.a, m.b, m.g);
    var last = buf[buf.length - 1];
    return { alpha: r3(m.a), beta: r3(m.b), gamma: r3(m.g), absolute: last ? !!last.absolute : null,
             headingAxis: r3(d.headingAxis), elevAxis: r3(d.elevAxis), roll: r3(d.roll), samples: m.n, staleMs: m.staleMs };
  }
  // Задача 5-07: режим AR после калибровки — чем держится картинка и поправки обеих лент с нажатия «Зафиксировать»
  // (SatContactAr.getHold; на коде до 5-07 его нет — null)
  function holdInfo() {
    var A = window.SatContactAr;
    var h = null;
    try { h = A && A.getHold ? A.getHold() : null; } catch (err) { return { error: String(err) }; }
    if (!h) return null;
    var c = h.calib;
    return { mode: h.mode, pref: h.pref, reason: h.reason, feed: h.feed, calibState: h.calibState, available: h.available,
             relativeIsCompass: h.relativeIsCompass,
             calib: c ? { absolute: r3(c.absolute), relative: r3(c.relative), declination: r3(c.declination), at: c.at } : null,
             warn: { shown: h.warn.shown, value: r3(h.warn.value) },
             // 5-21: защита от рывков (на коде до 5-21 её нет — null)
             guard: h.guard ? { tripped: h.guard.tripped, shown: h.guard.shown, rate: r3(h.guard.rate), source: h.guard.source,
               max: r3(h.guard.max), maxSource: h.guard.maxSource, limitDps: h.guard.limitDps,
               trip: h.guard.trip ? { rate: r3(h.guard.trip.rate), source: h.guard.trip.source, at: h.guard.trip.at } : null,
               motion: h.guard.motion } : null,
             // 5-23: свой гироскоп (на коде до 5-23 его нет — null); курс — без поправки калибровки
             own: h.own ? { axes: h.own.axes, running: h.own.running, why: h.own.why, leading: h.own.leading,
               sticky: h.own.sticky, heading: r3(h.own.heading), jumps: h.own.jumps,
               drift: r3(h.own.drift), driftN: h.own.driftN, relDrift: r3(h.own.relDrift), relN: h.own.relN,
               hint: h.own.hint ? h.own.hint.shown : null, hintKind: h.own.hint ? h.own.hint.kind : null,
               // 5-25: почему ведёт ('jump' | 'rel-fast'; на коде до 5-25 — undefined) и срок жёлтой строки, с
               leadWhy: h.own.leadWhy, hintAfter: h.own.hint ? r3(h.own.hint.after) : null,
               calib: c && c.own != null ? r3(c.own) : null } : null };
  }

  function mark(label) {
    var m = current(abs);
    var src = 'deviceorientationabsolute';
    if (!m) { m = current(rel); src = 'deviceorientation'; }
    if (!m) {
      console.warn('arLog: событий ориентации ещё не было. Всего получено: абсолютных ' +
        counts.abs + ', обычных ' + counts.rel);
      return null;
    }
    var d = derive(m.a, m.b, m.g);
    var rec = {
      label: String(label || ('отметка ' + (marks.length + 1))), time: new Date().toISOString(), source: src, samples: m.n,
      alpha: r3(m.a), beta: r3(m.b), gamma: r3(m.g),
      headingOld: r3(d.headingOld), headingAxis: r3(d.headingAxis), elevAxis: r3(d.elevAxis), roll: r3(d.roll),
      staleMs: m.staleMs,  // > 0: событий за 0,5 с не было, взято последнее значение (возраст, мс)
      // 5-07: обе ленты отдельно (лента с компасом — deviceorientationabsolute, без компаса — deviceorientation) и режим AR
      feeds: { absolute: feedRec(abs), relative: feedRec(rel) },
      ar: holdInfo(),
      // 5-08: угол экрана в миг отметки (null — браузер угла не даёт)
      screenAngle: screenAngleNow(),
      // 5-21: место отметки в непрерывной записи — время от её начала и номер строки (null — AR ещё не открывали).
      // Имя trackAt, а не track: у отметки «Камера» поле track — дорожка камеры (его читает tasks/5-19-work/logread.py)
      trackAt: trackRef()
    };
    trackEvent(markKind(rec.label), { mark: marks.length });
    var st = state();
    if (st && st.arCameraAz != null) {
      rec.arCameraAz = st.arCameraAz; rec.arCameraEl = st.arCameraEl; rec.arCorrection = st.arCorrection;
      rec.arCorrectionFeed = st.arCorrectionFeed;   // 5-07: против какой ленты посчитана поправка AR
      rec.feed = st.feed; rec.camera = st.camera; rec.arMatrix = st.arMatrix;
      if (st.landmarkScreen) rec.landmarkScreen = st.landmarkScreen;
    }
    if (st && st.targets) rec.targets = st.targets;          // где сайт считает Солнце, Луну и ориентир сейчас
    if (st && st.landmark) rec.landmark = st.landmark;
    if (st && st.landmarkFix) rec.landmarkFix = st.landmarkFix;
    // 5-28: отметка (и «Снимок») в панели калибровки, когда на картинке показана метка цели «по компасу»
    var cvw = calibViewNow();
    if (cvw) rec.calibView = cvw;
    marks.push(rec);
    table();
    return rec;
  }

  function table() {
    var first = marks[0];
    var rows = marks.map(function (m) {
      return {
        'отметка': m.label,
        'alpha': m.alpha, 'beta': m.beta, 'gamma': m.gamma,
        'курс 1.2 (360−alpha)': m.headingOld,
        'курс оси камеры': m.headingAxis,
        'высота оси': m.elevAxis,
        'наклон вбок': m.roll,
        'Δ курс 1.2 от первой': r3(norm180(m.headingOld - first.headingOld)),
        'Δ курс оси от первой': r3(norm180(m.headingAxis - first.headingAxis)),
        'Δ высота от первой': r3(m.elevAxis - first.elevAxis)
      };
    });
    if (console.table) console.table(rows); else console.log(JSON.stringify(rows, null, 1));
    return rows;
  }

  function record(seconds) {
    seconds = seconds || 10;
    if (recording) { console.warn('arLog: запись уже идёт'); return null; }
    recording = { label: 'запись ' + (records.length + 1), time: new Date().toISOString(), t0: Date.now(), seconds: seconds, abs: [], rel: [] };
    console.log('arLog: пишу ' + seconds + ' с…');
    return new Promise(function (res) {
      setTimeout(function () {
        var r = recording;
        recording = null;
        r.absHz = r3(r.abs.length / seconds);
        r.relHz = r3(r.rel.length / seconds);
        records.push(r);
        console.log('arLog: записано событий: абсолютных ' + r.abs.length + ' (' + r.absHz + ' в секунду), обычных ' +
          r.rel.length + ' (' + r.relHz + ' в секунду)');
        res({ label: r.label, abs: r.abs.length, rel: r.rel.length, absHz: r.absHz, relHz: r.relHz });
      }, seconds * 1000);
    });
  }

  // Подслушать рендер AR (не меняя его): матрица кадра и список спутников
  function installTap() {
    var r = window.SatContactArRender;
    if (!r || !r.draw || r.draw.__arLogTap) return !!(r && r.draw);
    var origDraw = r.draw;
    var wrapped = function (params) {
      var res = origDraw.apply(this, arguments);
      try {
        tap.calls++;
        var m = params && params.orientationMatrix;
        // с задачи 5-05 (v32) угол обзора один — по длинной стороне кадра потока; фокус в px отдаёт getView()
        var view = r.getView ? r.getView() : null;
        // 5-28: кадр панели калибровки (метка цели «по компасу») — не кадр показа: поля кадра AR у отметки (arMatrix, camera,
        // arCameraAz, поправка) — по-прежнему только от кадров после калибровки; о метке «по компасу» говорит поле calibView
        var lastShown = tap.last, calibFrame = !!(params && params.mode === 'calibrating');
        tap.last = { time: Date.now(), mode: params.mode, focusedId: params.focusedId,
                     fovLongDeg: params.fovLongDeg, streamWidth: params.streamWidth, streamHeight: params.streamHeight,
                     focalPx: view ? view.focalPx : null, viewWidth: view ? view.width : null, viewHeight: view ? view.height : null,
                     matrix: m ? Array.prototype.slice.call(m) : null, satellites: (params.satellites || []).length,
                     // 5-24: во сколько раз картинка кадра крупнее обычной (лупа: зум камеры × увеличение на экране)
                     zoom: params.zoom > 0 ? params.zoom : 1,
                     // с 5-06: метка ориентира этого кадра — { azimuth, elevation, x, y, visible } в px холста
                     landmarkScreen: r.getLandmark ? r.getLandmark() : null,
                     // 5-08: угол экрана кадра (телефон боком — метки в осях экрана); старый код угла не передаёт — 0
                     screenAngle: typeof params.screenAngle === 'number' ? params.screenAngle : 0 };
        if (calibFrame) tap.last = lastShown;
        if (tap.pendingSnap) { var job = tap.pendingSnap; tap.pendingSnap = null; job(composite()); }
      } catch (err) { tap.error = String(err); }
      return res;
    };
    wrapped.__arLogTap = true;
    r.draw = wrapped;
    return true;
  }

  function state() {
    installTap();
    var out = {
      arState: window.SatContactAr ? window.SatContactAr.getState() : null,
      focusedId: window.SatContactAr ? window.SatContactAr.getFocusedId() : null,
      drawCalls: tap.calls
    };
    var m = current(abs), msrc = 'absolute';
    if (!m) { m = current(rel); msrc = 'relative'; }
    if (m) {
      var d = derive(m.a, m.b, m.g);
      out.sensor = { source: msrc, alpha: r3(m.a), beta: r3(m.b), gamma: r3(m.g), headingAxis: r3(d.headingAxis),
                     elevAxis: r3(d.elevAxis), roll: r3(d.roll), staleMs: m.staleMs };
    }
    // 5-07: обе ленты и режим удержания AR
    out.feeds = { absolute: feedRec(abs), relative: feedRec(rel) };
    out.ar = holdInfo();
    // Цели калибровки, как их сейчас считает сайт (v32: Солнце, Луна; с 5-06 — ориентир)
    try {
      var A = window.SatContactAr;
      if (A && A.getCalibTargets) {
        out.targets = A.getCalibTargets().map(function (t) {
          return { id: t.id, azimuth: r3(t.azimuth), elevation: r3(t.elevation), available: t.available,
                   distance: t.distance != null ? Math.round(t.distance) : undefined, block: t.block || undefined };
        });
      }
      if (A && A.getLandmark) out.landmark = A.getLandmark();
      if (A && A.getLandmarkFix) out.landmarkFix = A.getLandmarkFix();
    } catch (err) { out.targetsError = String(err); }
    if (tap.last && tap.last.matrix && Date.now() - tap.last.time < 2000) {
      var mm = tap.last.matrix;
      var az = norm360(Math.atan2(-mm[6], -mm[7]) * RAD);
      out.arCameraAz = r3(az);
      out.arCameraEl = r3(Math.asin(clamp1(-mm[8])) * RAD);
      out.camera = { fovLongDeg: tap.last.fovLongDeg, stream: [tap.last.streamWidth, tap.last.streamHeight],
                     focalPx: r3(tap.last.focalPx), view: [tap.last.viewWidth, tap.last.viewHeight],
                     zoom: r3(tap.last.zoom), magnifier: zoomNow(),     // 5-24: лупа кадра (фокус уже × zoom) и её состояние
                     screenAngle: tap.last.screenAngle };               // 5-08: угол экрана кадра
      out.feed = window.SatContactAr && window.SatContactAr.getSensorState ? window.SatContactAr.getSensorState().feed : null;
      out.satellitesInFrame = tap.last.satellites;
      // Матрица кадра AR (Rᵀ, построчно) и место метки ориентира на экране — по ним начальник считает настоящий угол
      // обзора камеры: поворот между снимками известен из матрицы, а положение предмета на снимке — из картинки.
      out.arMatrix = mm.map(function (v) { return Math.round(v * 1e6) / 1e6; });
      if (tap.last.landmarkScreen) {
        var ls = tap.last.landmarkScreen;
        out.landmarkScreen = { x: r3(ls.x), y: r3(ls.y), visible: ls.visible, azimuth: r3(ls.azimuth), elevation: r3(ls.elevation) };
      }
      // 5-07: поправка AR = калибровка + магнитное склонение (их сумма) — против курса той ленты, что рисует картинку
      // (после калибровки обычно лента без компаса, feed = 'relative'); прежде бралась всегда лента с компасом
      var pic = out.feed === 'relative' ? current(rel) : (out.feed === 'absolute' ? current(abs) : null);
      // 5-23: картинку рисует свой гироскоп — его углы (getHold().own.angles)
      if (out.feed === 'own') {
        var oa = null;
        try { oa = window.SatContactAr.getHold().own.angles; } catch (err) { oa = null; }
        pic = oa ? { a: oa.alpha, b: oa.beta, g: oa.gamma } : null;
      }
      if (pic) {
        out.arCorrection = r3(norm180(az - derive(pic.a, pic.b, pic.g).headingAxis));
        out.arCorrectionFeed = out.feed;
      } else if (out.sensor) {
        out.arCorrection = r3(norm180(az - out.sensor.headingAxis));
        out.arCorrectionFeed = out.sensor.source;
      }
      // Где цель относительно центра кадра AR: Δ = цель − ось камеры по матрице AR. Если центр кадра (прицел)
      // наведён на Солнце, Δаз и Δэл — ошибка картинки AR в этом направлении.
      if (out.targets) {
        out.targets.forEach(function (t) {
          if (t.azimuth == null) return;
          t.dAz = r3(norm180(t.azimuth - out.arCameraAz));
          if (t.elevation != null) t.dEl = r3(t.elevation - out.arCameraEl);
        });
      }
    } else {
      out.note = 'AR сейчас не рисует (панель калибровки или AR закрыт): матрицы кадра нет';
    }
    return out;
  }

  /** Увеличение видео на экране (лупа, transform: scale вокруг центра): 1 — без увеличения. */
  function videoScreenScale(v) {
    var k = NaN;
    try {
      var m = /^matrix\(([^,]+),/.exec(getComputedStyle(v).transform || '');
      if (m) k = parseFloat(m[1]);
    } catch (err) { k = NaN; }
    if (!(k > 0)) { var m2 = /scale\(([^)]+)\)/.exec((v.style && v.style.transform) || ''); k = m2 ? parseFloat(m2[1]) : 1; }
    return k > 0 && isFinite(k) ? k : 1;
  }

  function composite() {
    var c2 = document.getElementById('arCanvas');
    var cg = document.getElementById('arCanvasGL');
    var v = document.getElementById('arVideo');
    var r = c2 ? c2.getBoundingClientRect() : { width: innerWidth, height: innerHeight };
    var out = document.createElement('canvas');
    out.width = Math.max(2, Math.round(r.width));
    out.height = Math.max(2, Math.round(r.height));
    var ctx = out.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, out.width, out.height);
    try {
      if (v && v.videoWidth) {
        var s = Math.max(out.width / v.videoWidth, out.height / v.videoHeight);   // как object-fit: cover
        s *= videoScreenScale(v);   // 5-24: лупа увеличивает картинку на экране вокруг центра (transform: scale)
        var dw = v.videoWidth * s, dh = v.videoHeight * s;
        ctx.drawImage(v, (out.width - dw) / 2, (out.height - dh) / 2, dw, dh);
      }
      if (cg && cg.width) ctx.drawImage(cg, 0, 0, out.width, out.height);
      if (c2 && c2.width) ctx.drawImage(c2, 0, 0, out.width, out.height);
    } catch (err) { tap.compositeError = String(err); }
    return out;
  }

  async function snap(name) {
    installTap();
    var canvas = await new Promise(function (res) {
      var done = false;
      tap.pendingSnap = function (c) { if (!done) { done = true; res(c); } };
      setTimeout(function () { if (!done) { done = true; tap.pendingSnap = null; res(composite()); } }, 1200);
    });
    // Снимок сам записывает отметку «snap:<имя>»: как стоял телефон, матрица кадра AR и где метка ориентира
    name = name || ('snap-' + Date.now() + '.png');
    var sm = mark('snap:' + name);
    var blob = await new Promise(function (res) { canvas.toBlob(res, 'image/png'); });
    var out = { width: canvas.width, height: canvas.height, bytes: blob ? blob.size : 0, mark: sm ? sm.label : null };
    if (blob) out.saved = await post(name, blob);
    return out;
  }

  async function info() {
    var out = {
      time: new Date().toISOString(),
      url: location.origin + location.pathname,
      userAgent: navigator.userAgent,
      isSecureContext: window.isSecureContext,
      screen: { width: screen.width, height: screen.height, dpr: window.devicePixelRatio, innerWidth: innerWidth, innerHeight: innerHeight,
                orientation: (screen.orientation && screen.orientation.type) || null },
      standalone: window.matchMedia && window.matchMedia('(display-mode: standalone)').matches,
      events: { absolute: counts.abs, absoluteNull: counts.absNull, absoluteHz: r3(rateHz(abs)),
                relative: counts.rel, relativeNull: counts.relNull, relativeHz: r3(rateHz(rel)),
                hasAbsoluteEvent: 'ondeviceorientationabsolute' in window },
      requestPermission: perm,
      wakeLock: 'wakeLock' in navigator,
      gpsRow: ['arGpsIndicator', 'arGpsCoords', 'arGpsAge'].map(function (id) { var e = document.getElementById(id); return e ? e.textContent.trim() : null; }),
      camera: window.SatContactAr && window.SatContactAr.getCamera ? window.SatContactAr.getCamera() : null,  // с 5-05 (v32)
      // с 5-10: модель камеры AR целиком — угол и откуда он, ключ камеры, какая камера открыта и почему (choice),
      // лупа, состояние хранения углов (fovStore). Поле camera ниже заменяется настройками дорожки — это не затирается.
      arCamera: window.SatContactAr && window.SatContactAr.getCamera ? window.SatContactAr.getCamera() : null,
      fov: window.SatContactAr && window.SatContactAr.getFov ? window.SatContactAr.getFov() : null           // версия 1.2
    };
    try {
      if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
        var h = await navigator.userAgentData.getHighEntropyValues(['model', 'platform', 'platformVersion', 'fullVersionList']);
        out.device = { model: h.model, platform: h.platform, platformVersion: h.platformVersion,
                       browsers: (h.fullVersionList || []).map(function (b) { return b.brand + ' ' + b.version; }) };
      }
    } catch (err) { out.deviceError = String(err); }
    try {
      var v = document.getElementById('arVideo');
      var tr = v && v.srcObject ? v.srcObject.getVideoTracks()[0] : null;
      if (tr) {
        var s = tr.getSettings();
        out.camera = { label: tr.label, width: s.width, height: s.height, frameRate: s.frameRate, facingMode: s.facingMode,
                       aspectRatio: s.aspectRatio, zoom: s.zoom, elementWidth: v.clientWidth, elementHeight: v.clientHeight,
                       videoWidth: v.videoWidth, videoHeight: v.videoHeight };
      } else {
        out.camera = 'AR не открыт — камера не включена';
      }
    } catch (err) { out.cameraError = String(err); }
    try { out.cacheNames = await caches.keys(); } catch (err) { out.cacheNames = String(err); }
    try {
      var names = ['geolocation', 'camera', 'accelerometer', 'gyroscope', 'magnetometer'];
      out.permissions = {};
      for (var i = 0; i < names.length; i++) {
        try { out.permissions[names[i]] = (await navigator.permissions.query({ name: names[i] })).state; }
        catch (e2) { out.permissions[names[i]] = 'нет ответа'; }
      }
    } catch (err) { /* нет Permissions API */ }
    console.log(JSON.stringify(out, null, 1));
    return out;
  }

  async function data() {
    var d = { info: await info(), marks: marks, records: records, fixesSeen: fixes, state: state(), track: trackData(),
             gyro: gyroData() };
    d.zoom = zoomData();            // 5-24: лупа во времени
    d.satcam = satcamData();        // 5-15: приём данных помощника «Камера SatContact»
    return d;
  }

  // Сохранить файлом на самом телефоне (тестовый сайт в интернете: сервера serve.py нет)
  function download(name, body) {
    try {
      var blob = body instanceof Blob ? body : new Blob([body], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = name; a.style.display = 'none';
      document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 4000);
      return { status: 200, text: 'файл скачан на телефон: ' + name, where: 'phone' };
    } catch (err) {
      return { status: 0, text: 'не скачался: ' + err };
    }
  }

  async function post(name, body) {
    var local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
    if (!local) return download(name, body);
    try {
      var r = await fetch('/__save/' + encodeURIComponent(name), { method: 'POST', body: body });
      return { status: r.status, text: (await r.text()).trim() };
    } catch (err) {
      return { status: 0, text: 'не сохранилось (' + err + '): страница открыта не с сервера serve.py — возьми copy(arLog.json())' };
    }
  }

  var lastJson = '';
  async function save(name) {
    var d = await data();
    lastJson = JSON.stringify(d, null, 1);
    var res = await post(name || ('arlog-' + Date.now() + '.json'), lastJson);
    console.log('arLog: ' + JSON.stringify(res));
    return res;
  }

  // Отметка на каждое нажатие «Зафиксировать» (до того, как его обработает сайт)
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('#arCalibFixBtn') : null;
    if (!t || t.disabled) return;
    fixes++;
    // v32: кнопки целей .ar-view__calib-target[data-calib-target]; версия 1.2: .ar-view__phase2-body[data-body]
    var sel = document.querySelector('.ar-view__calib-target.selected, .ar-view__phase2-body.selected');
    var fm = mark('fix:' + (sel ? (sel.dataset.calibTarget || sel.dataset.body) : '?'));
    if (fm) say('калибровка «' + fm.label.slice(4) + '» записана в журнал; следующая ваша — Отметка ' + (manualMarks + 1));
    // 5-07: отметка делается до обработки нажатия сайтом; поправки обеих лент этого нажатия и режим — сразу после него
    if (fm) setTimeout(function () { fm.arAfter = holdInfo(); }, 0);
  }, true);
  // 5-07: нажатие кнопки компаса («К компасу» / «Без компаса») — отметка «hold:<режим до>», режим после — arAfter
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('#arHoldBtn') : null;
    if (!t) return;
    var h = holdInfo();
    var hm = mark('hold:' + (h && h.mode ? h.mode : '?'));
    if (hm) setTimeout(function () { hm.arAfter = holdInfo(); }, 0);
  }, true);

  // 5-23: быстрая перекалибровка (кнопка «↻ <цель>» подсказки «точность падает») — отметка 'fix:quick-<цель>' до обработки
  // нажатия сайтом, режим и поправки после него — arAfter
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('#arQuickRecalBtn') : null;
    if (!t || t.disabled) return;
    fixes++;
    var h = null;
    try { h = window.SatContactAr.getHold(); } catch (err) { h = null; }
    var target = h && h.own && h.own.hint ? h.own.hint.target : null;
    var fm = mark('fix:quick-' + (target || '?'));
    if (fm) setTimeout(function () { fm.arAfter = holdInfo(); }, 0);
  }, true);

  // 5-21: нажатие «↻ Калиб.» — событие непрерывной записи (отметки не делает)
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('#arRecalibBtn') : null;
    if (t) trackEvent('recalib');
  }, true);

  window.addEventListener('deviceorientationabsolute', onAbs);
  window.addEventListener('deviceorientation', onRel);
  // 5-21: скорость поворота и шаг непрерывной записи. Разрешения журнал не просит (его просит сайт при входе в AR).
  window.addEventListener('devicemotion', onMotion);
  setInterval(trackStep, TRACK_STEP_MS);

  // Разрешение на датчики журнал сам не просит: с v32 его просит сайт при входе в AR, и чужой запрос без
  // нажатия мог бы испортить проверку входа. Только отмечаем, есть ли функция.
  ['DeviceOrientationEvent', 'DeviceMotionEvent'].forEach(function (name) {
    var C = window[name];
    perm[name] = (C && typeof C.requestPermission === 'function') ? 'функция есть (журнал не вызывает)' : 'функции requestPermission нет';
  });
  installTap();

  /* ---------- опыт «Камера» (задача 5-10): что браузер говорит о камере AR и что в EXIF снимка ----------
   * Только по кнопке: снимок takePhoto() на ~0,5 с прерывает картинку AR. Сам снимок не сохраняется — только числа EXIF
   * (фокус в мм, фокус в пересчёте на 35 мм, размер снимка, производитель и модель) и что из них следует для угла.
   * Остальное: метка, настройки, возможности и ограничения дорожки камеры AR; список камер (метки, без номеров
   * устройств); модель камеры AR (SatContactAr.getCamera()). Итог — отметка «camera-probe» в журнале. */
  function exifRational(dv, at, le) {
    var n = dv.getUint32(at, le), d = dv.getUint32(at + 4, le);
    return d ? n / d : null;
  }

  /** Записи одного IFD TIFF: { тег: значение } (ASCII, SHORT, LONG, RATIONAL — что нужно для угла камеры). */
  function exifIfd(dv, tiff, ifdOff, le) {
    var out = {};
    if (tiff + ifdOff + 2 > dv.byteLength) return out;
    var count = dv.getUint16(tiff + ifdOff, le);
    for (var i = 0; i < count; i++) {
      var e = tiff + ifdOff + 2 + i * 12;
      if (e + 12 > dv.byteLength) break;
      var tag = dv.getUint16(e, le), type = dv.getUint16(e + 2, le), n = dv.getUint32(e + 4, le);
      var valAt = e + 8, size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 }[type] || 0;
      if (size * n > 4) valAt = tiff + dv.getUint32(e + 8, le);
      if (valAt + size * n > dv.byteLength) continue;
      if (type === 2) {
        var s = '';
        for (var k = 0; k < n; k++) { var ch = dv.getUint8(valAt + k); if (!ch) break; s += String.fromCharCode(ch); }
        out[tag] = s.trim();
      } else if (type === 3) out[tag] = dv.getUint16(valAt, le);
      else if (type === 4) out[tag] = dv.getUint32(valAt, le);
      else if (type === 5) out[tag] = exifRational(dv, valAt, le);
    }
    return out;
  }

  /** Разбор JPEG: размер кадра (SOF) и нужные теги EXIF. */
  function parseJpegExif(buf) {
    var dv = new DataView(buf), out = {};
    if (dv.byteLength < 4 || dv.getUint16(0) !== 0xFFD8) return { error: 'не JPEG' };
    var off = 2;
    while (off + 4 <= dv.byteLength && dv.getUint8(off) === 0xFF) {
      var marker = dv.getUint8(off + 1);
      if (marker === 0xD9 || marker === 0xDA) break;          // конец или начало данных картинки
      var len = dv.getUint16(off + 2);
      if (marker === 0xE1 && off + 10 <= dv.byteLength && dv.getUint32(off + 4) === 0x45786966) {   // «Exif»
        var tiff = off + 10, le = dv.getUint16(tiff) === 0x4949;
        if (dv.getUint16(tiff + 2, le) === 42) {
          var ifd0 = exifIfd(dv, tiff, dv.getUint32(tiff + 4, le), le);
          out.make = ifd0[0x010F] || null;
          out.model = ifd0[0x0110] || null;
          out.orientation = ifd0[0x0112] || null;
          if (ifd0[0x8769]) {
            var ex = exifIfd(dv, tiff, ifd0[0x8769], le);
            out.focalLengthMm = ex[0x920A] != null ? ex[0x920A] : null;
            out.focalLength35mm = ex[0xA405] != null ? ex[0xA405] : null;
            out.digitalZoomRatio = ex[0xA404] != null ? ex[0xA404] : null;
            out.pixelX = ex[0xA002] || null;
            out.pixelY = ex[0xA003] || null;
            out.focalPlaneXRes = ex[0xA20E] || null;
            out.focalPlaneYRes = ex[0xA20F] || null;
            out.focalPlaneUnit = ex[0xA210] || null;
          }
        }
      }
      if ((marker >= 0xC0 && marker <= 0xC3) || (marker >= 0xC5 && marker <= 0xC7) || (marker >= 0xC9 && marker <= 0xCB) ||
          (marker >= 0xCD && marker <= 0xCF)) {
        out.height = dv.getUint16(off + 5);
        out.width = dv.getUint16(off + 7);
      }
      off += 2 + len;
    }
    return out;
  }

  /** Угол по длинной стороне снимка из EXIF: по фокусу в пересчёте на 35 мм (диагональ 43,27 мм) и по размеру матрицы. */
  function exifFov(ex) {
    var res = {};
    var L = Math.max(ex.width || 0, ex.height || 0), S = Math.min(ex.width || 0, ex.height || 0);
    if (ex.focalLength35mm > 0) {
      var diag = 2 * Math.atan(43.267 / 2 / ex.focalLength35mm);
      res.diagonalDeg = r3(diag * RAD);
      if (L > 0 && S > 0) res.longSideDeg = r3(2 * Math.atan(Math.tan(diag / 2) * L / Math.sqrt(L * L + S * S)) * RAD);
    }
    var unitMm = { 2: 25.4, 3: 10, 4: 1, 5: 0.001 }[ex.focalPlaneUnit];
    var px = Math.max(ex.pixelX || 0, ex.pixelY || 0) || L;
    var res2 = ex.pixelX >= ex.pixelY ? ex.focalPlaneXRes : ex.focalPlaneYRes;
    if (ex.focalLengthMm > 0 && unitMm && res2 > 0 && px > 0) {
      var sensorLongMm = px / res2 * unitMm;
      res.sensorLongMm = r3(sensorLongMm);
      res.longSideBySensorDeg = r3(2 * Math.atan(sensorLongMm / 2 / ex.focalLengthMm) * RAD);
    }
    return res;
  }

  async function cameraProbe() {
    var out = { label: 'camera-probe', time: new Date().toISOString() };
    var v = document.getElementById('arVideo');
    var tr = v && v.srcObject && v.srcObject.getVideoTracks ? v.srcObject.getVideoTracks()[0] : null;
    out.trackAt = trackRef();       // 5-21: место в непрерывной записи; out.track ниже — дорожка камеры
    trackEvent('camera', { mark: marks.length });
    if (!tr) { out.error = 'AR не открыт — камера не включена'; marks.push(out); return out; }
    out.track = { label: tr.label, settings: tr.getSettings ? tr.getSettings() : null,
      capabilities: tr.getCapabilities ? tr.getCapabilities() : null, constraints: tr.getConstraints ? tr.getConstraints() : null };
    try {
      var devs = await navigator.mediaDevices.enumerateDevices();
      out.devices = devs.filter(function (d) { return d.kind === 'videoinput'; }).map(function (d) { return d.label; });
    } catch (err) { out.devicesError = String(err); }
    try { out.arCamera = window.SatContactAr && window.SatContactAr.getCamera ? window.SatContactAr.getCamera() : null; } catch (err) { out.arCameraError = String(err); }
    if (typeof window.ImageCapture !== 'function') {
      out.photoError = 'ImageCapture нет в этом браузере';
    } else {
      var ic = new window.ImageCapture(tr);
      try { out.photoCapabilities = await ic.getPhotoCapabilities(); } catch (err) { out.photoCapabilitiesError = String(err); }
      try { out.photoSettings = await ic.getPhotoSettings(); } catch (err) { out.photoSettingsError = String(err); }
      var blob = null;
      try { blob = await ic.takePhoto({ fillLightMode: 'off' }); }
      catch (err) {
        out.photoFirstError = String(err);
        try { blob = await ic.takePhoto(); } catch (err2) { out.photoError = String(err2); }
      }
      if (blob) {
        out.photo = { type: blob.type, bytes: blob.size };
        try {
          out.exif = parseJpegExif(await blob.arrayBuffer());
          out.exifFov = exifFov(out.exif);
        } catch (err) { out.exifError = String(err); }
      }
    }
    // угол AR сейчас и что дал бы EXIF — для сравнения с замером угла на снимках (phone-analysis/fovfit.py)
    var arFov = out.arCamera ? out.arCamera.fovLongDeg : null;
    out.summary = 'камера ' + (tr.label || '?') + '; AR ' + (arFov != null ? arFov + '°' : '—') +
      (out.exif && !out.exif.error ? '; EXIF: ' + (out.exif.focalLengthMm != null ? r3(out.exif.focalLengthMm) + ' мм' : 'фокуса нет') +
        (out.exif.focalLength35mm ? ', ' + out.exif.focalLength35mm + ' мм экв.' : ', экв. нет') +
        (out.exifFov && out.exifFov.longSideDeg ? ' → по длинной стороне снимка ' + out.exifFov.longSideDeg + '°' : '') +
        (out.exifFov && out.exifFov.longSideBySensorDeg ? ' (по матрице ' + out.exifFov.longSideBySensorDeg + '°)' : '') : '; снимка нет: ' +
        (out.photoError || out.exifError || '?'));
    marks.push(out);
    return out;
  }

  /* ---------- кнопки на экране телефона (адрес с ?arlog=1 или arLog.panel()) ---------- */
  var panelEl = null, statusEl = null, markBtn = null, liveEl = null;
  var manualMarks = 0;   // только нажатия кнопки «Отметка»; записи «Зафиксировать» номер не занимают

  function stamp() {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  function say(text) { if (statusEl) statusEl.textContent = text; }

  function panel() {
    if (panelEl) return 'панель уже показана';
    panelEl = document.createElement('div');
    panelEl.id = 'arLogPanel';
    // Под кнопкой «Назад», у левого края; до середины экрана (там прицел) не доходит, сворачивается кнопкой «Журнал»
    panelEl.style.cssText = 'position:fixed;left:6px;top:64px;z-index:99998;display:flex;flex-direction:column;gap:4px;' +
      'max-width:138px;font:12px sans-serif';
    var toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.textContent = 'Журнал ▾';
    toggle.style.cssText = 'padding:4px 8px;border-radius:8px;border:1px solid rgba(255,255,255,0.35);' +
      'background:rgba(0,0,0,0.45);color:#cfd8dc;font:11px sans-serif;text-align:left';
    toggle.addEventListener('click', function (e) {
      e.stopPropagation();
      var hide = toggle.textContent.indexOf('▾') >= 0;
      Array.prototype.forEach.call(panelEl.children, function (c) { if (c !== toggle) c.style.display = hide ? 'none' : ''; });
      toggle.textContent = hide ? 'Журнал ▸' : 'Журнал ▾';
    });
    panelEl.appendChild(toggle);
    function btn(text, fn) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.style.cssText = 'padding:5px 8px;border-radius:8px;border:1px solid rgba(255,255,255,0.5);' +
        'background:rgba(0,0,0,0.55);color:#fff;font:12px sans-serif;text-align:left';
      b.addEventListener('click', function (e) { e.stopPropagation(); fn(); });
      panelEl.appendChild(b);
      return b;
    }
    markBtn = btn('Отметка 1', function () {
      var m = mark('отметка ' + (manualMarks + 1));
      if (!m) { say('датчики молчат'); return; }
      manualMarks++;
      say('Отметка ' + manualMarks + ': курс 1.2 ' + m.headingOld.toFixed(1) + '°, по оси ' + m.headingAxis.toFixed(1) +
        '°, высота ' + m.elevAxis.toFixed(1) + '°, наклон ' + m.roll.toFixed(1) + '°' +
        (m.arCorrection != null ? ', поправка AR ' + m.arCorrection.toFixed(2) + '°' : '') +
        (m.staleMs > 2000 ? ' (телефон неподвижен: взято последнее значение)' : ''));
      markBtn.textContent = 'Отметка ' + (manualMarks + 1);
    });
    btn('Снимок', function () {
      say('снимаю…');
      snap('arsnap-' + stamp() + '.png').then(function (r) {
        say((r.saved && r.saved.status === 200 ? (r.saved.where === 'phone' ? r.saved.text : 'снимок сохранён на ПК') :
          'снимок не сохранён: ' + (r.saved ? r.saved.text : 'нет кадра')) +
          (r.mark ? '; положение телефона записано в журнал' : '; положение не записано: датчики не прислали углов'));
      });
    });
    btn('Камера', function () {
      say('камера: снимок и EXIF… (картинка на миг замрёт)');
      cameraProbe().then(function (r) {
        say(r.error ? 'камера: ' + r.error : 'камера записана в журнал: ' + r.summary);
      }, function (err) { say('камера: не вышло — ' + err); });
    });
    btn('Сохранить', function () {
      say('сохраняю…');
      var name = 'arlog-' + stamp() + '.json';
      save(name).then(function (r) {
        say(r.status === 200 ? (r.where === 'phone' ? r.text : 'сохранено на ПК: ' + name) : 'не сохранено: ' + r.text);
      });
    });
    statusEl = document.createElement('div');
    statusEl.style.cssText = 'padding:4px 6px;border-radius:6px;background:rgba(0,0,0,0.55);color:#9effa0;font:10px monospace';
    statusEl.textContent = 'журнал датчиков включён';
    panelEl.appendChild(statusEl);
    // Живая строка: наклон, высота и курс оси камеры сейчас; после калибровки — поправка AR и где Солнце, Луна и
    // ориентир относительно центра кадра. Обновляется сама, отметку не записывает.
    liveEl = document.createElement('div');
    liveEl.id = 'arLogLive';
    liveEl.style.cssText = 'padding:4px 6px;border-radius:6px;background:rgba(0,0,0,0.55);color:#fff;font:11px monospace;' +
      'white-space:pre-line';
    panelEl.appendChild(liveEl);
    document.body.appendChild(panelEl);
    setInterval(updateLive, 300);
    updateLive();
    return 'панель показана';
  }

  var TARGET_NAMES = { sun: 'Солнце', moon: 'Луна', landmark: 'Ориентир' };
  function f1(v) { return (v < 0 ? '−' : '') + Math.abs(v).toFixed(1); }

  // 5-25: свой гироскоп в живой строке — словами, без кодов (владелец 20.12 прочёл «нет (no-calibration), оси …» как
  // «оси нет»); в файле журнала коды остаются (own-why, own-axes).
  var OWN_WHY_WORDS = {
    'no-calibration': 'ждёт калибровки',
    'gap': 'датчик замолкал — ждёт калибровки',
    'axes': 'оси не сошлись — выключен',
    'no-rotation-rate': 'нет данных гироскопа — выключен',
    'no-relative': 'нет ленты без компаса — выключен',
    'relative-absolute': 'лента без компаса с компасом — выключен'
  };
  var OWN_LEAD_WORDS = { 'rel-fast': 'лента уходит быстро', 'jump': 'лента скакнула' };
  /** Строка о своём гироскопе для живой строки: что он делает, оси, уход, скачки — по-русски. */
  function ownLiveText(ow) {
    var head;
    if (ow.leading) head = 'ведёт' + (OWN_LEAD_WORDS[ow.leadWhy] ? ' (' + OWN_LEAD_WORDS[ow.leadWhy] + ')' : '');
    else if (ow.running) head = 'сверка (картинку ведёт лента)';
    else head = OWN_WHY_WORDS[ow.why] || 'не идёт';
    // оси — пока о них есть что сказать: выключен не из-за осей (нет гироскопа, нет ленты) — про оси молчим
    var off = ow.why === 'axes' || ow.why === 'no-rotation-rate' || ow.why === 'no-relative' || ow.why === 'relative-absolute';
    var axes = off ? '' : ow.axes === 'ok' ? ', оси сошлись' : ow.axes === 'mismatch' ? ', оси не сошлись' : ', оси сверяются';
    return 'свой гироскоп: ' + head + axes +
      (ow.driftN ? ', уход ' + f1(ow.drift) + ' °/мин' : '') + (ow.relN ? ', лента уходит ' + f1(ow.relDrift) + ' °/мин' : '') +
      (ow.jumps ? ', скачков ленты ' + ow.jumps : '');
  }

  function updateLive() {
    if (!liveEl) return;
    var st;
    try { st = state(); } catch (err) { liveEl.textContent = 'ошибка: ' + err; return; }
    var s = st.sensor;
    if (!s) { liveEl.textContent = 'датчики ещё не прислали углов'; return; }
    var lines = ['наклон ' + f1(s.roll) + '°', 'высота ' + f1(s.elevAxis) + '°', 'курс ' + s.headingAxis.toFixed(1) + '°'];
    if (s.staleMs > 2000) lines.push('(углы не менялись ' + Math.round(s.staleMs / 1000) + ' с)');
    // 5-07: чем держится картинка. Строка есть сразу после входа в AR, если у сайта есть удержание по ленте без компаса
    // (SatContactAr.getHold, код 5-07): до калибровки — «до калибровки», после — «гироскоп» или «компас»
    if (st.ar) {
      lines.push('режим AR: ' + (st.ar.mode === 'gyro' ? 'гироскоп' : st.ar.mode === 'compass' ? 'компас' : 'до калибровки') +
        (st.ar.mode && st.ar.reason ? ' (' + st.ar.reason + ')' : ''));
    }
    // 5-21: скорость поворота по счёту сайта и защита от рывков; сколько записано непрерывной записи
    var gd = st.ar && st.ar.guard;
    if (gd) {
      lines.push('поворот ' + (gd.rate != null ? Math.round(gd.rate) : '—') + ' °/с' + (gd.max != null ? ', наиб. ' + Math.round(gd.max) : '') +
        (gd.source === 'feed' ? ' (по лентам)' : ''));
      if (gd.tripped) lines.push('защита: сработала' + (gd.trip ? ' на ' + Math.round(gd.trip.rate) + ' °/с' : ''));
    }
    // 5-23: свой гироскоп — оси, ведёт ли картинку, выученный уход; 5-25 — словами, без кодов
    var ow = st.ar && st.ar.own;
    if (ow) lines.push(ownLiveText(ow));
    // 5-24: лупа — ступень, зум камеры по дорожке и увеличение на экране (только когда лупа не 1× или камера не в 1×)
    var zl = zoomNow();
    if (zl && (zl.m > 1 || zl.c !== 1 || zl.s !== 1)) {
      lines.push('лупа ' + zl.m + '× (камера ' + String(zl.c).replace('.', ',') + '×' + (zl.cr != null && zl.cr !== zl.c ? ' → ' + String(zl.cr).replace('.', ',') : '') +
        ', экран ' + String(zl.s).replace('.', ',') + '×' + (zl.sup ? '' : ', зум камеры не работает') + ')');
    }
    if (track.t0 != null) lines.push('запись ' + Math.round(track.size * TRACK_STEP_MS / 1000) + ' с');
    if (st.arCorrection != null) {
      lines.push('поправка AR ' + f1(st.arCorrection) + '°');
      (st.targets || []).forEach(function (t) {
        if (t.dAz == null || (t.id !== 'landmark' && !t.available)) return;
        lines.push((TARGET_NAMES[t.id] || t.id) + ': Δаз ' + f1(t.dAz) + '°' + (t.id !== 'landmark' && t.dEl != null ? ' Δэл ' + f1(t.dEl) + '°' : ''));
      });
    }
    liveEl.textContent = lines.join('\n');
  }

  if (wantPanel) {
    if (document.body) panel(); else document.addEventListener('DOMContentLoaded', panel);
  }

  window.arLog = {
    info: info, mark: mark, table: table, record: record, state: state, snap: snap, save: save, data: data, panel: panel,
    camera: cameraProbe, _parseJpegExif: parseJpegExif, _exifFov: exifFov,
    track: trackData,
    gyro: gyroData,
    zoom: zoomData,
    satcam: satcamData,
    json: function () { return lastJson || JSON.stringify({ marks: marks, records: records }, null, 1); },
    clear: function () {
      marks.length = 0; records.length = 0;
      track.head = 0; track.size = 0; track.written = 0; track.events = []; track.t0 = track.open ? Date.now() : null;
      gyro.head = 0; gyro.size = 0; gyro.written = 0; gyro.events = []; gyro.step = []; gyro.prev = null;
      zoomLog.events = []; zoomLog.prev = null; zoomLog.open = false; screenLog.prev = null;
      return 'очищено';
    },
    _derive: derive
  };
  console.log('arLog загружен. Команды: arLog.info(), arLog.mark("ровно"), arLog.record(10), arLog.state(), ' +
    'arLog.snap("имя.png"), arLog.save("имя.json")');
})();
