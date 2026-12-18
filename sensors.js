/*
 * Страница датчиков SatContact — sensors.html (задача 5-04). Ссылки из меню нет, в кеш service worker
 * (PRECACHE_URLS) страница не входит.
 *
 * Что меряет: две ленты ориентации Chrome — deviceorientationabsolute («с компасом») и deviceorientation
 * («обычная», гироскоп без компаса): идут ли, частоту, флаг absolute, курс оси камеры по каждой и разность
 * курсов; уход гироскопа в покое; Generic Sensor API; WebXR immersive-ar; частоту кадров страницы.
 * Итог — файл JSON на телефон. Место наблюдателя страница не спрашивает и в файл не пишет.
 * Опыт «WebXR: удержание» (задача 5-22): держит ли ARCore курс при поворотах, рывках и со временем — отметки
 * прицелом на один далёкий предмет; пишутся поза ARCore в каждом кадре, обе ленты и скорость поворота.
 *
 * Матрица — по соглашению AR (docs/ar.md, «Матрица ориентации»): R = Rz(α)·Rx(β)·Ry(γ) (устройство → мир),
 * хранится Rᵀ по строкам; ось камеры в мире = R·(0, 0, −1) = −(m6, m7, m8), курс — atan2(−m6, −m7).
 * Курс по alpha не берётся: у телефона, который держат стоймя, alpha «раздувается» от наклона.
 *
 * Ядро расчётов — window.SatSensors, без DOM. Его же исполняет в Node прибор tools/stage5/sensors-check.
 */
(function (root) {
  'use strict';

  var FORMAT = 'satcontact-sensors';
  var FORMAT_VERSION = 1;
  var PAGE_VERSION = '2';   // 2 — опыт «WebXR: удержание» и скорость поворота (задача 5-22)
  var DEG = Math.PI / 180;
  var RAD = 180 / Math.PI;

  /*
   * Пороги расчёта. Доводы — tools/stage5/sensors-check/README.md, раздел «Пороги».
   * Chrome шлёт событие ориентации, только когда угол сдвинулся на 0,1° и больше: у неподвижного телефона событий
   * бывает мало, и последнее значение ленты действует до следующего события. Поэтому обе ленты снимаются на сетку
   * gridMs «последним известным значением», а не сводятся в пары по близости событий.
   */
  var LIMITS = {
    camElDeg: 70,          // ось камеры круче ±70° к горизонту — курс по ней не считается (телефон лежит)
    gridMs: 100,           // сетка: состояние обеих лент каждые 0,1 с
    jumpDeg: 1,            // скачок: разность изменилась больше чем на 1° за 2 с
    jumpWindowMs: 2000,
    driftWindowMs: 60000,  // уход — медиана изменений разности за 60 с (на коротком замере — за треть его)
    edgeMs: 10000,         // «в начале» и «в конце» замера — медиана за 10 с
    moveTiltDeg: 2,        // телефон двигали: наклон по обычной ленте ушёл больше чем на 2°
    moveYawDeg: 3          // … или поворот по обычной ленте больше 3° за 2 с
  };

  /* ---------- углы и матрица ---------- */
  function wrap360(x) { x = x % 360; return x < 0 ? x + 360 : x; }
  function wrap180(x) { return wrap360(x + 180) - 180; }

  /** Rᵀ (мир → устройство) по строкам для R = Rz(α)·Rx(β)·Ry(γ); углы в градусах. */
  function orientationMatrix(alpha, beta, gamma) {
    var a = alpha * DEG, b = beta * DEG, g = gamma * DEG;
    var ca = Math.cos(a), sa = Math.sin(a);
    var cb = Math.cos(b), sb = Math.sin(b);
    var cg = Math.cos(g), sg = Math.sin(g);
    return [
      ca * cg - sa * sb * sg, sa * cg + ca * sb * sg, -cb * sg,
      -sa * cb, ca * cb, sb,
      ca * sg + sa * sb * cg, sa * sg - ca * sb * cg, cb * cg
    ];
  }

  /** Ось камеры в мире −(m6, m7, m8): курс 0…360 (0 — север, 90 — восток) и высота над горизонтом, градусы. */
  function cameraAxis(m) {
    var x = -m[6], y = -m[7], z = -m[8];
    return { az: wrap360(Math.atan2(x, y) * RAD), el: Math.asin(Math.max(-1, Math.min(1, z))) * RAD };
  }

  /**
   * Поворот вокруг отвеса между двумя ориентациями: на сколько градусов курс по A больше курса по B
   * (R_A ≈ Rz(−d)·R_B). Берётся из полной матрицы M = R_A·R_Bᵀ и не зависит от того, как лежит телефон:
   * годится и тогда, когда ось камеры смотрит вниз и курса по ней нет. m — это Rᵀ, поэтому R[i][k] = m[3k + i].
   */
  function yawDiff(mA, mB) {
    var M00 = mA[0] * mB[0] + mA[3] * mB[3] + mA[6] * mB[6];
    var M01 = mA[0] * mB[1] + mA[3] * mB[4] + mA[6] * mB[7];
    var M10 = mA[1] * mB[0] + mA[4] * mB[3] + mA[7] * mB[6];
    var M11 = mA[1] * mB[1] + mA[4] * mB[4] + mA[7] * mB[7];
    return Math.atan2(M01 - M10, M00 + M11) * RAD;
  }

  /** Разность курсов a − b, приведённая к −180…180° (переход 359° → 1° — это 2°, а не −358°). */
  function courseDiff(a, b) { return wrap180(a - b); }

  /** Углы события → матрица, курс и высота оси камеры. */
  function eventPose(alpha, beta, gamma) {
    var m = orientationMatrix(alpha, beta, gamma);
    var axis = cameraAxis(m);
    return { m: m, course: axis.az, el: axis.el };
  }

  /* ---------- запись лент ---------- */
  /** Лента одного вида за замер: время события (мс от начала замера) и углы. */
  function FeedLog() {
    this.t = []; this.a = []; this.b = []; this.g = [];
    this.empty = 0;                                  // события без углов (alpha = null)
    this.flags = { yes: 0, no: 0, none: 0 };         // event.absolute: true / false / нет поля
    this.seed = null;                                // значение ленты на начало замера (последнее событие до него)
  }
  FeedLog.prototype.push = function (tMs, evt) {
    if (evt.alpha == null || evt.beta == null || evt.gamma == null) { this.empty++; return false; }
    this.t.push(tMs); this.a.push(+evt.alpha); this.b.push(+evt.beta); this.g.push(+evt.gamma);
    if (evt.absolute === true) this.flags.yes++;
    else if (evt.absolute === false) this.flags.no++;
    else this.flags.none++;
    return true;
  };

  /**
   * Замер. kind: 'rest' (покой), 'record' (запись), 'magnet' (магнит), 'xr' (опыт WebXR).
   * opts: plannedMs, t0 (мс, та же шкала, что event.timeStamp), startedAt (ISO), phases [{id, fromMs, toMs}].
   */
  function Session(kind, opts) {
    this.kind = kind;
    this.plannedMs = opts.plannedMs;
    this.t0 = opts.t0;
    this.startedAt = opts.startedAt || null;
    this.phases = opts.phases || null;
    this.abs = new FeedLog();
    this.rel = new FeedLog();
    this.marks = [];          // {tMs, what}: страница уходила с экрана и возвращалась
    this.fps = [];            // кадров страницы за каждую секунду замера
    this.endMs = null;
    this.completed = false;
    this.stopped = false;
    this.extra = {};
  }
  /** Событие ленты: feed 'abs' или 'rel'; tMs — время события на шкале t0 (обычно event.timeStamp). */
  Session.prototype.onEvent = function (feed, evt, tMs) {
    var t = tMs - this.t0;
    if (!(t >= 0)) return false;
    return (feed === 'abs' ? this.abs : this.rel).push(t, evt);
  };
  /** Значение ленты на начало замера — последнее событие до него: оно действует, пока не придёт новое. */
  Session.prototype.seed = function (feed, evt) {
    if (!evt || evt.alpha == null || evt.beta == null || evt.gamma == null) return;
    (feed === 'abs' ? this.abs : this.rel).seed = { a: +evt.alpha, b: +evt.beta, g: +evt.gamma, absolute: evt.absolute };
  };
  Session.prototype.mark = function (tMs, what) { this.marks.push({ tMs: round(tMs - this.t0, 1), what: what }); };
  Session.prototype.finish = function (endMs, completed) {
    this.endMs = endMs;
    this.completed = !!completed;
    this.stopped = !completed;
  };

  /* ---------- расчёт ---------- */
  function round(x, d) { var k = Math.pow(10, d); return Math.round(x * k) / k; }
  function sortNum(arr) { return arr.slice().sort(function (p, q) { return p - q; }); }
  function quantile(sorted, q) {
    if (!sorted.length) return null;
    var i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  }
  function median(arr) { return quantile(sortNum(arr), 0.5); }

  /**
   * Частота ленты за замер. rateHz — событий в секунду за весь замер (у неподвижного телефона их мало: Chrome
   * шлёт событие при сдвиге угла от 0,1°); flowHz — частота по медиане промежутков, то есть пока углы меняются
   * (это частота самого датчика). status: 'ok' | 'empty' (только пустые события) | 'none' (событий нет).
   */
  function feedStats(log, endMs) {
    var n = log.t.length;
    var s = {
      events: n, emptyEvents: log.empty,
      absolute: log.flags.yes && !log.flags.no ? 'true' : log.flags.no && !log.flags.yes ? 'false'
        : log.flags.yes || log.flags.no ? 'mixed' : n ? 'none' : null,
      flags: { yes: log.flags.yes, no: log.flags.no, none: log.flags.none },
      rateHz: endMs > 0 ? round(n / (endMs / 1000), 2) : null, flowHz: null, intervalMs: null,
      firstMs: n ? round(log.t[0], 1) : null, lastMs: n ? round(log.t[n - 1], 1) : null, seeded: !!log.seed
    };
    if (n >= 2) {
      var iv = [];
      for (var i = 1; i < n; i++) iv.push(log.t[i] - log.t[i - 1]);
      iv = sortNum(iv);
      var med = quantile(iv, 0.5);
      s.flowHz = med > 0 ? round(1000 / med, 1) : null;
      s.intervalMs = { median: round(med, 2), p95: round(quantile(iv, 0.95), 2), max: round(iv[iv.length - 1], 1) };
    }
    s.status = n === 0 ? (log.empty ? 'empty' : 'none') : 'ok';
    return s;
  }

  /**
   * Обе ленты на сетке gridMs: в каждый момент — последнее событие каждой ленты (или её значение на начало
   * замера). Для момента, где известны обе: курс и высота оси камеры по каждой ленте, разность по оси камеры
   * (dCam; null, если ось камеры у одной из лент круче camElDeg) и разность по повороту вокруг отвеса (dYaw).
   */
  function sampleFeeds(abs, rel, endMs) {
    var step = LIMITS.gridMs, n = Math.max(1, Math.floor(endMs / step) + 1);
    var out = [];
    var ia = -1, ir = -1;
    var pa = abs.seed ? eventPose(abs.seed.a, abs.seed.b, abs.seed.g) : null;
    var pr = rel.seed ? eventPose(rel.seed.a, rel.seed.b, rel.seed.g) : null;
    for (var k = 0; k < n; k++) {
      var t = k * step, ja = ia, jr = ir;
      while (ja + 1 < abs.t.length && abs.t[ja + 1] <= t) ja++;
      while (jr + 1 < rel.t.length && rel.t[jr + 1] <= t) jr++;
      if (ja !== ia) { ia = ja; pa = eventPose(abs.a[ia], abs.b[ia], abs.g[ia]); }
      if (jr !== ir) { ir = jr; pr = eventPose(rel.a[ir], rel.b[ir], rel.g[ir]); }
      if (!pa || !pr) continue;
      var camOk = Math.abs(pa.el) <= LIMITS.camElDeg && Math.abs(pr.el) <= LIMITS.camElDeg;
      out.push({
        t: t,
        courseAbs: pa.course, courseRel: pr.course, elAbs: pa.el, elRel: pr.el,
        dCam: camOk ? courseDiff(pa.course, pr.course) : null,
        dYaw: yawDiff(pa.m, pr.m)
      });
    }
    return out;
  }

  /**
   * Ряд на сетке gridMs от начала замера: каждое значение (разность, градусы) берётся ближайшим к предыдущему —
   * без скачков через ±180°, затем среднее по ячейке (у точек sampleFeeds — по одной на ячейку). Пустая ячейка — null.
   */
  function gridSeries(pairs, key, endMs) {
    var step = LIMITS.gridMs;
    var n = Math.max(1, Math.floor(endMs / step) + 1);
    var sum = new Array(n).fill(0), cnt = new Array(n).fill(0);
    var prev = null;
    for (var k = 0; k < pairs.length; k++) {
      var v = pairs[k][key];
      if (v == null) continue;
      var u = prev === null ? v : prev + wrap180(v - prev);
      prev = u;
      var idx = Math.floor(pairs[k].t / step);
      if (idx < 0 || idx >= n) continue;
      sum[idx] += u; cnt[idx]++;
    }
    var vals = new Array(n), filled = 0;
    for (var q = 0; q < n; q++) { vals[q] = cnt[q] ? sum[q] / cnt[q] : null; if (cnt[q]) filled++; }
    return { stepMs: step, v: vals, filled: filled };
  }

  function valuesIn(grid, fromMs, toMs) {
    var out = [];
    var a = Math.max(0, Math.ceil(fromMs / grid.stepMs)), b = Math.min(grid.v.length - 1, Math.floor((toMs - 1e-9) / grid.stepMs));
    for (var i = a; i <= b; i++) if (grid.v[i] != null) out.push(grid.v[i]);
    return out;
  }
  function firstLast(grid) {
    var f = -1, l = -1;
    for (var i = 0; i < grid.v.length; i++) if (grid.v[i] != null) { if (f < 0) f = i; l = i; }
    return { f: f, l: l };
  }

  /**
   * Уход: медиана изменений за окно (°/мин) — окна, задевшие скачок (jumps), не берутся; наклон прямой МНК и
   * изменение «конец − начало» — по всем точкам, со скачками; средние по минутам.
   */
  function driftOf(grid, jumps) {
    var fl = firstLast(grid);
    if (fl.f < 0 || fl.l - fl.f < 2) return null;
    var step = grid.stepMs, v = grid.v;
    var spanMs = (fl.l - fl.f) * step;
    var winMs = spanMs >= 3 * LIMITS.driftWindowMs ? LIMITS.driftWindowMs : Math.max(step, Math.round(spanMs / 3 / step) * step);
    var k = Math.round(winMs / step);
    var slopes = [], skipped = 0;
    var spans = (jumps || []).map(function (j) { return [j.fromS * 1000, j.toS * 1000]; });
    for (var i = fl.f; i + k <= fl.l; i++) {
      if (v[i] == null || v[i + k] == null) continue;
      var a = i * step, b = (i + k) * step, hit = false;
      for (var s = 0; s < spans.length; s++) if (a <= spans[s][1] && b >= spans[s][0]) { hit = true; break; }
      if (hit) { skipped++; continue; }
      slopes.push((v[i + k] - v[i]) / (winMs / 60000));
    }
    var sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
    for (var j = fl.f; j <= fl.l; j++) {
      if (v[j] == null) continue;
      var x = j * step / 60000;
      sx += x; sy += v[j]; sxx += x * x; sxy += x * v[j]; n++;
    }
    var den = n * sxx - sx * sx;
    var edge = Math.min(LIMITS.edgeMs, spanMs / 3);
    var startVals = valuesIn(grid, fl.f * step, fl.f * step + edge);
    var endVals = valuesIn(grid, fl.l * step - edge + step, fl.l * step + step);
    var start = startVals.length ? median(startVals) : v[fl.f];
    var end = endVals.length ? median(endVals) : v[fl.l];
    var perMinute = [];
    for (var m0 = 0; m0 * 60000 < (fl.l + 1) * step; m0++) {
      var mv = valuesIn(grid, m0 * 60000, (m0 + 1) * 60000);
      perMinute.push(mv.length ? round(mv.reduce(function (p, q) { return p + q; }, 0) / mv.length - start, 3) : null);
    }
    return {
      degPerMin: slopes.length ? round(median(slopes), 4) : null,
      windowS: winMs / 1000, windows: slopes.length, windowsSkipped: skipped,
      lsDegPerMin: den > 0 ? round((n * sxy - sx * sy) / den, 4) : null,
      startDeg: round(wrap180(start), 3),
      endDeg: round(wrap180(end), 3),
      totalDeg: round(end - start, 3),
      spanS: round(spanMs / 1000, 1),
      perMinuteDeg: perMinute
    };
  }

  /** Насколько разность меняется за окно wMs: доли 50 / 95 / 99 % и наибольшее, градусы. */
  function changeStats(grid, wMs) {
    var k = Math.round(wMs / grid.stepMs), d = [];
    for (var i = 0; i + k < grid.v.length; i++) {
      if (grid.v[i] != null && grid.v[i + k] != null) d.push(Math.abs(grid.v[i + k] - grid.v[i]));
    }
    if (!d.length) return null;
    d = sortNum(d);
    return {
      windowS: wMs / 1000, n: d.length,
      p50: round(quantile(d, 0.5), 3), p95: round(quantile(d, 0.95), 3), p99: round(quantile(d, 0.99), 3),
      max: round(d[d.length - 1], 3)
    };
  }

  /**
   * Скачки: окна jumpWindowMs, где разность изменилась больше чем на jumpDeg. Соседние окна — один скачок;
   * его время — середина окна с наибольшим изменением, размер — это изменение со знаком.
   */
  function findJumps(grid) {
    var k = Math.round(LIMITS.jumpWindowMs / grid.stepMs), v = grid.v, out = [], cur = null;
    for (var i = 0; i + k < v.length; i++) {
      if (v[i] == null || v[i + k] == null) continue;
      var d = v[i + k] - v[i];
      if (Math.abs(d) <= LIMITS.jumpDeg) continue;
      if (cur && i <= cur.lastI + k) {
        cur.lastI = i;
        if (Math.abs(d) > Math.abs(cur.size)) { cur.size = d; cur.bestI = i; }
      } else {
        cur = { firstI: i, lastI: i, bestI: i, size: d };
        out.push(cur);
      }
    }
    return out.map(function (e) {
      return { atS: round((e.bestI + k / 2) * grid.stepMs / 1000, 1), sizeDeg: round(e.size, 2),
        fromS: round(e.firstI * grid.stepMs / 1000, 1), toS: round((e.lastI + k) * grid.stepMs / 1000, 1) };
    });
  }

  /**
   * Двигали ли телефон: наклон и поворот по обычной ленте относительно её первого события; поворот — на сетке
   * последним известным значением (событий у неподвижного телефона мало).
   */
  function motionOf(rel, endMs) {
    var n = rel.t.length;
    if (n < 2) return null;
    var m0 = orientationMatrix(rel.a[0], rel.b[0], rel.g[0]);
    var step = LIMITS.gridMs, nb = Math.max(1, Math.floor(endMs / step) + 1);
    var tiltMax = 0, v = new Array(nb).fill(null), prev = null, j = 0;
    for (var k = 0; k < nb; k++) {
      while (j < n && rel.t[j] <= k * step) {
        var m = orientationMatrix(rel.a[j], rel.b[j], rel.g[j]);
        // отвес в осях телефона — третий столбец Rᵀ: (m2, m5, m8)
        var c = m[2] * m0[2] + m[5] * m0[5] + m[8] * m0[8];
        var tilt = Math.acos(Math.max(-1, Math.min(1, c))) * RAD;
        if (tilt > tiltMax) tiltMax = tilt;
        var y = yawDiff(m, m0);
        prev = prev === null ? y : prev + wrap180(y - prev);
        j++;
      }
      v[k] = prev;
    }
    var ch = changeStats({ stepMs: step, v: v }, LIMITS.jumpWindowMs);
    var yaw2s = ch ? ch.max : 0;
    return { tiltMaxDeg: round(tiltMax, 2), yawChange2sDeg: round(yaw2s, 2),
      moved: tiltMax > LIMITS.moveTiltDeg || yaw2s > LIMITS.moveYawDeg };
  }

  /** Можно ли сравнивать ленты. */
  function controlOf(fa, fr, nSamples) {
    if (fa.status === 'none' || fa.status === 'empty') return { state: 'abs-missing', text: 'лента с компасом не идёт — разности нет' };
    if (fr.status === 'none' || fr.status === 'empty') return { state: 'rel-missing', text: 'обычная лента не идёт — разности нет' };
    if (fr.flags.yes > fr.flags.no) {
      return { state: 'unavailable', text: 'контроль недоступен: обычная лента приходит с absolute = true — это та же лента с компасом, разность всегда около нуля' };
    }
    if (!nSamples) return { state: 'no-samples', text: 'обе ленты ни разу не были известны одновременно — разности нет' };
    return { state: 'ok', text: 'обе ленты идут' };
  }

  function phaseOf(phases, id) {
    if (!phases) return null;
    for (var i = 0; i < phases.length; i++) if (phases[i].id === id) return phases[i];
    return null;
  }

  /** Магнит: разность до магнита, наибольший отход при магните, сдвиг после того, как магнит убран. */
  function magnetOf(grid, phases) {
    var still = phaseOf(phases, 'still'), mag = phaseOf(phases, 'magnet'), after = phaseOf(phases, 'after');
    if (!still || !mag || !after) return null;
    var base = valuesIn(grid, still.fromMs + (still.toMs - still.fromMs) / 3, still.toMs);
    if (!base.length) return null;
    var b = median(base);
    var during = valuesIn(grid, mag.fromMs, mag.toMs), dev = 0;
    for (var i = 0; i < during.length; i++) if (Math.abs(during[i] - b) > Math.abs(dev)) dev = during[i] - b;
    var aft = valuesIn(grid, after.fromMs + (after.toMs - after.fromMs) / 2, after.toMs);
    return { baselineDeg: round(wrap180(b), 3), maxDevDeg: round(dev, 3), residualDeg: aft.length ? round(median(aft) - b, 3) : null };
  }

  function diffOf(samples, key, endMs, session) {
    var defined = 0;
    for (var i = 0; i < samples.length; i++) if (samples[i][key] != null) defined++;
    var res = { definedShare: samples.length ? round(defined / samples.length, 4) : 0 };
    if (!defined) {
      res.reason = key === 'dCam' ? 'ось камеры круче ' + LIMITS.camElDeg + '° к горизонту (телефон лежит) — курс по ней не определён' : 'разности нет';
      return res;
    }
    var grid = gridSeries(samples, key, endMs);
    res.jumps = findJumps(grid);
    res.drift = driftOf(grid, res.jumps);
    res.change1s = changeStats(grid, 1000);
    res.change2s = changeStats(grid, 2000);
    if (session.kind === 'magnet') res.magnet = magnetOf(grid, session.phases);
    return res;
  }

  /** Итог замера — то, что страница показывает и пишет в файл. */
  function analyze(session) {
    var endMs = session.endMs != null ? session.endMs : session.plannedMs;
    var fa = feedStats(session.abs, endMs), fr = feedStats(session.rel, endMs);
    var samples = sampleFeeds(session.abs, session.rel, endMs);
    var control = controlOf(fa, fr, samples.length);
    var out = {
      kind: session.kind,
      plannedS: round(session.plannedMs / 1000, 1),
      durationS: round(endMs / 1000, 1),
      completed: session.completed, stopped: session.stopped,
      interrupted: session.marks.some(function (mk) { return mk.what === 'hidden'; }),
      feeds: { abs: fa, rel: fr },
      control: control.state, controlText: control.text,
      samples: samples.length
    };
    if (samples.length) {
      var el = sortNum(samples.map(function (p) { return p.elRel; }));
      out.camElDeg = { min: round(el[0], 2), median: round(quantile(el, 0.5), 2), max: round(el[el.length - 1], 2) };
      out.diff = { cam: diffOf(samples, 'dCam', endMs, session), yaw: diffOf(samples, 'dYaw', endMs, session) };
    } else {
      out.diff = null;
    }
    if (session.kind === 'rest' || session.kind === 'magnet') out.motion = motionOf(session.rel, endMs);
    if (session.fps.length) {
      var f = sortNum(session.fps);
      out.fps = { median: quantile(f, 0.5), min: f[0] };
    }
    return out;
  }

  /* ---------- файл итога ---------- */
  function compactLog(log) {
    return {
      t: log.t.map(function (x) { return round(x, 2); }),
      a: log.a.map(function (x) { return round(x, 4); }),
      b: log.b.map(function (x) { return round(x, 4); }),
      g: log.g.map(function (x) { return round(x, 4); }),
      empty: log.empty,
      flags: { yes: log.flags.yes, no: log.flags.no, none: log.flags.none },
      seed: log.seed ? { a: round(log.seed.a, 4), b: round(log.seed.b, 4), g: round(log.seed.g, 4), absolute: log.seed.absolute } : null
    };
  }

  function sessionRecord(s) {
    return {
      kind: s.kind, startedAt: s.startedAt, plannedMs: s.plannedMs, endMs: s.endMs != null ? round(s.endMs, 1) : null,
      completed: s.completed, stopped: s.stopped, phases: s.phases, marks: s.marks, fps: s.fps,
      extra: s.extra, summary: s.summary || analyze(s),
      feeds: { abs: compactLog(s.abs), rel: compactLog(s.rel) }
    };
  }

  /** Всё, что уходит в файл. Места наблюдателя здесь нет и быть не должно. */
  function buildReport(st) {
    return {
      format: FORMAT, formatVersion: FORMAT_VERSION, pageVersion: PAGE_VERSION,
      savedAt: st.savedAt || null,
      site: st.site || null,
      device: st.device || null,
      permission: st.permission || null,
      generic: st.generic || null,
      xr: st.xr || null,
      frames: st.frames || null,
      limits: LIMITS,
      tests: (st.tests || []).map(sessionRecord)
    };
  }

  /* ======================================================================================================
     Опыт «WebXR: удержание» (задача 5-22) — запись и расчёт, без DOM
     ====================================================================================================== */
  /*
   * Владелец держит прицел (центр панели поверх картинки WebXR) на одном и том же далёком предмете и жмёт
   * «Отметка» — до и после обычных поворотов, рывков, взгляда в небо и просто со временем. У источника, который
   * держит курс, курс на предмет от отметки к отметке не меняется. Источников три: ARCore (поза вида WebXR), лента
   * без компаса и лента с компасом. Считаются только изменения от первой отметки: ни место, ни север не нужны.
   * Определения и доводы порогов — tools/stage5/sensors-check/README.md, раздел «WebXR: удержание».
   */
  var HOLD = {
    markWindowMs: 300,   // значение отметки — медиана по кадрам за 0,3 с до нажатия: само нажатие толкает телефон
    timeEveryS: 30,      // шаг «со временем»: отметка раз в полминуты
    projEvery: 300,      // матрица проекции пишется в первых 5 кадрах с положением, затем в каждом 300-м
    gapMs: 250           // пропуск положения: кадров с положением не было дольше 0,25 с
  };
  /* Шаги опыта: подсказка на экране и вид отметки, которой шаг кончается. Последний шаг повторяется до конца. */
  var HOLD_STEPS = [
    { id: 'base1', kind: 'base', hint: 'Наведите прицел на далёкий предмет и нажмите «Отметка».' },
    { id: 'base2', kind: 'base', hint: 'Отведите телефон чуть в сторону, снова наведите на предмет — «Отметка».' },
    { id: 'base3', kind: 'base', hint: 'Ещё раз: отведите, наведите на предмет — «Отметка».' },
    { id: 'turn1', kind: 'turn', hint: 'Плавно поверните телефон влево на четверть оборота и вернитесь к предмету — «Отметка».' },
    { id: 'turn2', kind: 'turn', hint: 'Плавно поверните вправо на четверть оборота и вернитесь к предмету — «Отметка».' },
    { id: 'turn3', kind: 'turn', hint: 'Плавно обернитесь назад и вернитесь к предмету — «Отметка».' },
    { id: 'jerk1', kind: 'jerk', hint: 'Резко крутаните телефон влево-вправо и вернитесь к предмету — «Отметка».' },
    { id: 'jerk2', kind: 'jerk', hint: 'Резко обернитесь всем телом, как при входе с балкона, и вернитесь к предмету — «Отметка».' },
    { id: 'jerk3', kind: 'jerk', hint: 'Ещё раз резко крутаните телефон и вернитесь к предмету — «Отметка».' },
    { id: 'sky1', kind: 'sky', hint: 'Поднимите телефон в небо — в кадре только небо — на 5 секунд, вернитесь к предмету — «Отметка».' },
    { id: 'sky2', kind: 'sky', hint: 'Ещё раз: 5 секунд только небо, вернитесь к предмету — «Отметка».' },
    { id: 'time', kind: 'time', hint: 'Держите телефон в руке как обычно. Раз в полминуты наводите на предмет — «Отметка».' }
  ];

  /**
   * Запись опыта. opts: plannedMs, t0 (мс, шкала performance.now()), startedAt (ISO), steps (по умолчанию HOLD_STEPS).
   * Времена в методах — на шкале t0; в записи — мс от начала опыта.
   */
  function HoldRun(opts) {
    this.plannedMs = opts.plannedMs;
    this.t0 = opts.t0;
    this.at = opts.startedAt || null;
    this.steps = opts.steps || HOLD_STEPS;
    this.rec = { t: [], has: [], emu: [], q: [], p: [] };              // кадры WebXR
    this.rot = { t: [], a: [], b: [], g: [], empty: 0, intervalMs: null };   // devicemotion.rotationRate, °/с
    this.resets = [];            // события reset опорного пространства
    this.marks = [];             // отметки: {n, tMs, frame, step, kind, cancelled}
    this.proj = [];              // матрицы проекции вида
    this.projCount = 0;
    this.poseFrames = 0;
    this.stepIndex = 0;          // шаг, подсказка которого сейчас на экране
    this.cross = null;           // где прицел на панели: {nx, ny} в долях −1…1 от центра
    this.endMs = null;
    this.endedBy = null;
  }
  /** Кадр WebXR: pose — XRViewerPose или null (положения нет). Возвращает 'ok' | 'emulated' | 'none'. */
  HoldRun.prototype.frame = function (tAbs, pose, view, viewport) {
    var r = this.rec;
    r.t.push(round(tAbs - this.t0, 1));
    r.has.push(pose ? 1 : 0);
    r.emu.push(pose && pose.emulatedPosition ? 1 : 0);
    if (!pose) { r.q.push(null); r.p.push(null); return 'none'; }
    var o = pose.transform.orientation, p = pose.transform.position;
    r.q.push([round(o.x, 5), round(o.y, 5), round(o.z, 5), round(o.w, 5)]);
    r.p.push([round(p.x, 4), round(p.y, 4), round(p.z, 4)]);
    this.poseFrames++;
    if (view) this.projection(view, viewport);
    return pose.emulatedPosition ? 'emulated' : 'ok';
  };
  /** Матрица проекции вида (её Chrome берёт у ARCore): по ней — угол вида и луч прицела. */
  HoldRun.prototype.projection = function (view, viewport) {
    var m = view.projectionMatrix;
    if (!m || m.length < 16 || !(m[0] > 0) || !(m[5] > 0)) return;
    this.projCount++;
    if (this.projCount > 5 && this.projCount % HOLD.projEvery) return;
    this.proj.push({ frame: this.rec.t.length - 1, viewport: viewport ? [viewport.width, viewport.height] : null,
      m: Array.prototype.slice.call(m, 0, 16).map(function (v) { return round(v, 6); }) });
  };
  /** Сброс слежения (событие reset опорного пространства); transform — сдвиг системы координат, если браузер его дал. */
  HoldRun.prototype.reset = function (tAbs, transform) {
    var e = { tMs: round(tAbs - this.t0, 1), frame: this.rec.t.length - 1 };
    if (transform && transform.orientation && transform.position) {
      var o = transform.orientation, p = transform.position;
      e.q = [round(o.x, 5), round(o.y, 5), round(o.z, 5), round(o.w, 5)];
      e.p = [round(p.x, 4), round(p.y, 4), round(p.z, 4)];
    }
    this.resets.push(e);
  };
  /** Скорость поворота (devicemotion.rotationRate: alpha, beta, gamma — вокруг осей x, y, z телефона, °/с). */
  HoldRun.prototype.rotation = function (tAbs, rate, intervalMs) {
    var t = tAbs - this.t0, m = this.rot;
    if (!(t >= 0)) return false;
    if (!rate || rate.alpha == null || rate.beta == null || rate.gamma == null) { m.empty++; return false; }
    m.t.push(round(t, 1)); m.a.push(round(+rate.alpha, 2)); m.b.push(round(+rate.beta, 2)); m.g.push(round(+rate.gamma, 2));
    if (m.intervalMs == null && typeof intervalMs === 'number' && isFinite(intervalMs)) m.intervalMs = round(intervalMs, 2);
    return true;
  };
  /** Отметка: прицел на предмете. Получает номер, время, последний записанный кадр и вид шага, что был на экране. */
  HoldRun.prototype.mark = function (tAbs) {
    var st = this.steps[this.stepIndex];
    var mk = { n: this.marks.length + 1, tMs: round(tAbs - this.t0, 1), frame: this.rec.t.length - 1,
      step: st.id, kind: st.kind, cancelled: false };
    this.marks.push(mk);
    if (this.stepIndex < this.steps.length - 1) this.stepIndex++;
    return mk;
  };
  /** Отменить последнюю неотменённую отметку: она остаётся в записи с пометкой, шаг возвращается к ней. */
  HoldRun.prototype.undo = function () {
    for (var i = this.marks.length - 1; i >= 0; i--) {
      var mk = this.marks[i];
      if (mk.cancelled) continue;
      mk.cancelled = true;
      for (var k = 0; k < this.steps.length; k++) if (this.steps[k].id === mk.step) this.stepIndex = k;
      return mk;
    }
    return null;
  };
  HoldRun.prototype.count = function () {
    var n = 0;
    for (var i = 0; i < this.marks.length; i++) if (!this.marks[i].cancelled) n++;
    return n;
  };
  /** Время последней неотменённой отметки, мс от начала опыта (0 — отметок ещё нет). */
  HoldRun.prototype.lastMarkMs = function () {
    for (var i = this.marks.length - 1; i >= 0; i--) if (!this.marks[i].cancelled) return this.marks[i].tMs;
    return 0;
  };
  HoldRun.prototype.finish = function (tAbs, endedBy) {
    this.endMs = round(tAbs - this.t0, 1);
    this.endedBy = endedBy || null;
  };

  /**
   * Запись опыта для файла. feedSession — замер с лентами этого опыта: с ним в запись ложится и итог (summary);
   * итог считается по лентам в том виде, в каком они уйдут в файл, — разбор на ПК видит те же числа.
   */
  function holdRecord(run, feedSession) {
    var h = {
      kind: 'hold', at: run.at, plannedS: round(run.plannedMs / 1000, 1), endMs: run.endMs, endedBy: run.endedBy,
      frames: run.rec.t.length, cross: run.cross || { nx: 0, ny: 0 },
      steps: run.steps.map(function (s) { return { id: s.id, kind: s.kind }; }),
      marks: run.marks, resets: run.resets, proj: run.proj, rec: run.rec, rot: run.rot
    };
    if (feedSession) h.summary = holdSummary(h, { abs: compactLog(feedSession.abs), rel: compactLog(feedSession.rel) });
    return h;
  }

  /** Первый индекс возрастающего ряда, где значение больше x (или длина ряда). */
  function firstAfter(arr, x) {
    var lo = 0, hi = arr.length;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (arr[mid] > x) hi = mid; else lo = mid + 1; }
    return lo;
  }
  /** Поворот вектора v кватернионом q = [x, y, z, w] (у позы вида: оси вида → опорное пространство WebXR). */
  function quatRotate(q, v) {
    var l = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]) || 1;
    var x = q[0] / l, y = q[1] / l, z = q[2] / l, w = q[3] / l;
    var tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
    return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
  }
  /**
   * Луч прицела в осях вида (x вправо, y вверх, −z вперёд): точка панели (nx, ny) в долях −1…1 от центра по матрице
   * проекции m (по столбцам): x = (nx + m8) / m0, y = (ny + m9) / m5, z = −1. Матрицы нет — ось вида −z.
   */
  function crossRay(m, cross) {
    if (!m) return [0, 0, -1];
    var x = ((cross && cross.nx) || 0) + m[8], y = ((cross && cross.ny) || 0) + m[9];
    x /= m[0]; y /= m[5];
    var l = Math.sqrt(x * x + y * y + 1);
    return [x / l, y / l, -1 / l];
  }
  /**
   * Курс и высота луча прицела по позе WebXR. Опорное пространство local: y — вверх (по отвесу), нуль курса — ось −z,
   * курс растёт к оси +x (по часовой стрелке, если смотреть сверху, — как у компаса). Сам нуль произволен.
   */
  function xrAim(q, ray) {
    var d = quatRotate(q, ray);
    return { az: wrap360(Math.atan2(d[0], -d[2]) * RAD), el: Math.asin(Math.max(-1, Math.min(1, d[1]))) * RAD };
  }
  /** Значение ленты в момент t: её последнее событие не позже t; до первого события — значение на начало замера. */
  function feedAt(log, t) {
    var i = firstAfter(log.t, t) - 1;
    if (i >= 0) return eventPose(log.a[i], log.b[i], log.g[i]);
    return log.seed ? eventPose(log.seed.a, log.seed.b, log.seed.g) : null;
  }
  /** Углы ряда — к первому значению без перехода через ±180° (359° и 1° — соседи). */
  function nearFirst(vals) { return vals.map(function (v) { return vals[0] + wrap180(v - vals[0]); }); }
  /** Наибольшая скорость поворота (модуль rotationRate, °/с) среди событий позже fromMs и не позже toMs. */
  function maxRotation(rot, fromMs, toMs) {
    var best = null;
    for (var i = firstAfter(rot.t, fromMs); i < rot.t.length && rot.t[i] <= toMs; i++) {
      var w = Math.sqrt(rot.a[i] * rot.a[i] + rot.b[i] * rot.b[i] + rot.g[i] * rot.g[i]);
      if (best === null || w > best) best = w;
    }
    return best;
  }
  /**
   * Значение отметки в момент tMs: медианы по кадрам окна (позже tMs − markWindowMs и не позже tMs). По ARCore —
   * курс и высота луча прицела и положение телефона (только кадры с положением); по лентам — курс оси камеры
   * (значение ленты в моменты тех же кадров). steady — размах курса ARCore в окне: держали ли телефон неподвижно.
   */
  function holdMarkValue(h, feeds, tMs, ray) {
    var r = h.rec, i0 = firstAfter(r.t, tMs - HOLD.markWindowMs), i1 = firstAfter(r.t, tMs);
    var az = [], el = [], px = [], py = [], pz = [], times = [];
    for (var i = i0; i < i1; i++) {
      times.push(r.t[i]);
      if (!r.has[i] || !r.q[i]) continue;
      var a = xrAim(r.q[i], ray);
      az.push(a.az); el.push(a.el);
      if (r.p[i]) { px.push(r.p[i][0]); py.push(r.p[i][1]); pz.push(r.p[i][2]); }
    }
    if (!times.length) times.push(tMs);
    var out = { frames: i1 - i0, poseFrames: az.length, xr: null, xrEl: null, pos: null, steady: null, abs: null, rel: null };
    if (az.length) {
      var u = nearFirst(az);
      out.xr = wrap360(median(u));
      out.xrEl = median(el);
      out.steady = Math.max.apply(null, u) - Math.min.apply(null, u);
      if (px.length) out.pos = [median(px), median(py), median(pz)];
    }
    ['abs', 'rel'].forEach(function (f) {
      var log = feeds && feeds[f], c = [];
      if (!log || !log.t) return;
      for (var k = 0; k < times.length; k++) { var pose = feedAt(log, times[k]); if (pose) c.push(pose.course); }
      if (c.length) out[f] = wrap360(median(nearFirst(c)));
    });
    return out;
  }
  /** Наклон прямой МНК по точкам [минуты, градусы], °/мин; меньше двух точек или нулевой размах времени — null. */
  function slopeOf(pts) {
    var n = pts.length, sx = 0, sy = 0, sxx = 0, sxy = 0;
    if (n < 2) return null;
    for (var i = 0; i < n; i++) { sx += pts[i][0]; sy += pts[i][1]; sxx += pts[i][0] * pts[i][0]; sxy += pts[i][0] * pts[i][1]; }
    var den = n * sxx - sx * sx;
    return den > 1e-12 ? (n * sxy - sx * sy) / den : null;
  }

  /**
   * Итог опыта по записи h (holdRecord) и лентам feeds = {abs, rel} (FeedLog или то же из файла).
   * Отметки: изменение курса на предмет от опорной (первой неотменённой с положением ARCore) — dXr, dRel, dAbs,
   * градусы, «+» — курс по источнику вырос (метка, привязанная к этому источнику, уехала бы от предмета влево).
   * Между соседними отметками: наибольшая скорость поворота, кадры без положения, сбросы. Сдвиг телефона от опорной
   * отметки, метры: lateral — вправо поперёк линии на предмет, along — к предмету, up — вверх.
   */
  function holdSummary(h, feeds) {
    var r = h.rec, n = r.t.length, i;
    var s = {
      frames: n, durationS: n ? round(r.t[n - 1] / 1000, 1) : 0,
      fps: n > 1 && r.t[n - 1] > r.t[0] ? round((n - 1) / ((r.t[n - 1] - r.t[0]) / 1000), 1) : null
    };
    // кадры без положения; пропуск — от последнего кадра с положением до следующего кадра с положением
    var lost = 0, emu = 0, gaps = 0, longest = 0, runStart = -1;
    for (i = 0; i <= n; i++) {
      var has = i < n && !!r.has[i];
      if (i < n && !has) { lost++; if (runStart < 0) runStart = i; }
      if (i < n && r.emu[i]) emu++;
      if ((has || i === n) && runStart >= 0) {
        var gFrom = runStart > 0 ? r.t[runStart - 1] : r.t[runStart], gTo = i < n ? r.t[i] : r.t[n - 1];
        if (gTo - gFrom > HOLD.gapMs) gaps++;
        if (gTo - gFrom > longest) longest = gTo - gFrom;
        runStart = -1;
      }
    }
    s.noPose = { frames: lost, gaps: gaps, longestS: round(longest / 1000, 2) };
    s.emulated = emu;
    s.resets = (h.resets || []).length;
    var m = h.proj && h.proj.length ? h.proj[0].m : null;
    s.projection = m ? {
      fovHorizontalDeg: round((Math.atan((m[8] + 1) / m[0]) - Math.atan((m[8] - 1) / m[0])) * RAD, 2),
      fovVerticalDeg: round((Math.atan((m[9] + 1) / m[5]) - Math.atan((m[9] - 1) / m[5])) * RAD, 2),
      viewport: h.proj[0].viewport, samples: h.proj.length
    } : null;
    var ray = crossRay(m, h.cross);
    var rot = h.rot, rn = rot.t.length, top = rn ? maxRotation(rot, -Infinity, Infinity) : null;
    s.rotation = {
      events: rn, emptyEvents: rot.empty,
      rateHz: rn > 1 && rot.t[rn - 1] > rot.t[0] ? round((rn - 1) / ((rot.t[rn - 1] - rot.t[0]) / 1000), 1) : null,
      maxDegS: top == null ? null : round(top, 1)
    };

    var valid = (h.marks || []).filter(function (mk) { return !mk.cancelled; });
    var vals = valid.map(function (mk) { return holdMarkValue(h, feeds, mk.tMs, ray); });
    var refI = 0;
    for (i = 0; i < vals.length; i++) if (vals[i].xr != null) { refI = i; break; }
    var ref = vals.length ? vals[refI] : null;
    var change = function (v, key) { return v[key] != null && ref[key] != null ? round(wrap180(v[key] - ref[key]), 3) : null; };
    var prevT = 0;
    s.marks = valid.map(function (mk, k) {
      var v = vals[k], lostHere = 0, resetsHere = 0, j;
      for (j = firstAfter(r.t, prevT); j < n && r.t[j] <= mk.tMs; j++) if (!r.has[j]) lostHere++;
      for (j = 0; j < (h.resets || []).length; j++) if (h.resets[j].tMs > prevT && h.resets[j].tMs <= mk.tMs) resetsHere++;
      var top2 = maxRotation(rot, prevT, mk.tMs);
      var row = {
        n: mk.n, kind: mk.kind, step: mk.step, tS: round(mk.tMs / 1000, 2), pose: v.xr != null,
        dXr: change(v, 'xr'), dRel: change(v, 'rel'), dAbs: change(v, 'abs'),
        dEl: v.xrEl != null && ref.xrEl != null ? round(v.xrEl - ref.xrEl, 3) : null,
        steadyDeg: v.steady != null ? round(v.steady, 3) : null,
        sinceS: round((mk.tMs - prevT) / 1000, 2),
        maxRotDegS: top2 == null ? null : round(top2, 1),
        noPoseFrames: lostHere, resets: resetsHere, shiftM: null
      };
      if (v.pos && ref.pos && ref.xr != null) {
        var A = ref.xr * DEG, dx = v.pos[0] - ref.pos[0], dy = v.pos[1] - ref.pos[1], dz = v.pos[2] - ref.pos[2];
        row.shiftM = { lateral: round(dx * Math.cos(A) + dz * Math.sin(A), 3), along: round(dx * Math.sin(A) - dz * Math.cos(A), 3), up: round(dy, 3) };
      }
      prevT = mk.tMs;
      return row;
    });
    s.validMarks = valid.length;
    s.cancelledMarks = (h.marks || []).length - valid.length;
    s.refMark = valid.length ? valid[refI].n : null;

    // по видам шагов: размах изменения от опорной отметки и наибольшее изменение за шаг (от предыдущей отметки)
    s.byKind = {};
    s.trend = {};
    s.timeTrend = {};
    ['dXr', 'dRel', 'dAbs'].forEach(function (key) {
      var prevV = null, pts = [], firstTime = -1;
      s.marks.forEach(function (mk) {
        var v = mk[key];
        if (v == null) return;
        var kd = s.byKind[mk.kind] = s.byKind[mk.kind] || {};
        var e = kd[key] = kd[key] || { n: 0, min: v, max: v, stepMax: null };
        e.n++;
        if (v < e.min) e.min = v;
        if (v > e.max) e.max = v;
        if (prevV != null) {
          var d = round(wrap180(v - prevV), 3);
          if (e.stepMax == null || Math.abs(d) > Math.abs(e.stepMax)) e.stepMax = d;
        }
        prevV = v;
        if (mk.kind === 'time' && firstTime < 0) firstTime = pts.length;
        pts.push([mk.tS / 60, v]);
      });
      var all = slopeOf(pts);
      s.trend[key] = all == null ? null : round(all, 3);
      // «со временем»: отметки шага time и одна перед ними
      var calm = firstTime < 0 ? null : slopeOf(pts.slice(Math.max(0, firstTime - 1)));
      s.timeTrend[key] = calm == null ? null : round(calm, 3);
    });
    return s;
  }

  var Core = {
    FORMAT: FORMAT, FORMAT_VERSION: FORMAT_VERSION, PAGE_VERSION: PAGE_VERSION, LIMITS: LIMITS,
    HOLD: HOLD, HOLD_STEPS: HOLD_STEPS, HoldRun: HoldRun, holdRecord: holdRecord, holdSummary: holdSummary,
    holdMarkValue: holdMarkValue, quatRotate: quatRotate, crossRay: crossRay, xrAim: xrAim, feedAt: feedAt,
    maxRotation: maxRotation,
    wrap360: wrap360, wrap180: wrap180, orientationMatrix: orientationMatrix, cameraAxis: cameraAxis,
    yawDiff: yawDiff, courseDiff: courseDiff, eventPose: eventPose,
    FeedLog: FeedLog, Session: Session,
    feedStats: feedStats, sampleFeeds: sampleFeeds, gridSeries: gridSeries, driftOf: driftOf,
    changeStats: changeStats, findJumps: findJumps, motionOf: motionOf, controlOf: controlOf,
    magnetOf: magnetOf, analyze: analyze, compactLog: compactLog, buildReport: buildReport,
    quantile: quantile, median: median, round: round
  };
  root.SatSensors = Core;

  /* ======================================================================================================
     Страница (только в браузере)
     ====================================================================================================== */
  if (typeof document === 'undefined' || !root.document) return;

  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(location.search);
  function intParam(name, def, min, max) {
    var v = parseInt(params.get(name), 10);
    return isFinite(v) && v >= min && v <= max ? v : def;
  }
  // Длительности можно сократить в адресе (?rest=30&magnet=15&prep=0&xrs=6) — для проверки страницы на ПК.
  var REST_S = intParam('rest', 600, 5, 3600);
  var MAGNET_S = intParam('magnet', 60, 6, 600);
  var PREP_S = intParam('prep', 10, 0, 60);
  var XR_S = intParam('xrs', 30, 6, 120);
  var XR_ROOM_S = Math.round(XR_S / 3);
  // длительность опыта «WebXR: удержание»: кнопками 3–5 мин; ?holds=20 — для проверки страницы на ПК
  var HOLD_S = intParam('holds', 0, 5, 600);
  var MOBILE = /Android|iPhone|iPad|Mobi/i.test(navigator.userAgent);
  // встроенный браузер приложения (WebView: мессенджер и т. п.) — файл там обычно не скачивается
  var WEBVIEW = /; wv\)/.test(navigator.userAgent);

  var state = {
    sensorsOn: false, startedPerf: null,
    permission: { api: null, absolute: null, relative: null, motion: null },
    absSupported: 'ondeviceorientationabsolute' in window,
    live: { abs: newLive(), rel: newLive() },
    motion: { count: 0, empty: 0, recent: [], last: null },   // devicemotion: скорость поворота
    tests: [], run: null, busy: null,
    sink: null,          // замер, в который сейчас пишутся события лент (Session) или null
    rotSink: null,       // опыт, в который сейчас пишется скорость поворота (HoldRun) или null
    xrSession: null, xrCancel: null,
    hold: null,          // идущий опыт «WebXR: удержание»: {run, pose, flashUntil, confirmUntil, down, byButton}
    holdSeconds: HOLD_S || 300,
    generic: null, xr: { support: null, experiments: [], holds: [] },
    frames: { perSecond: [], count: 0, secStart: 0 },
    device: null, site: null,
    wake: null, wakeInfo: null,
    savedCount: 0, unsaved: false,
    recSeconds: 30
  };
  function newLive() { return { count: 0, empty: 0, recent: [], last: null }; }

  /* ---------- числа словами ---------- */
  function num(x, d) {
    if (x == null || !isFinite(x)) return '—';
    var s = (+x).toFixed(d == null ? 1 : d).replace('.', ',');
    return s.charAt(0) === '-' ? '−' + s.slice(1) : s;
  }
  function signed(x, d) { return x > 0 ? '+' + num(x, d) : num(x, d); }
  function mmss(s) { s = Math.max(0, Math.ceil(s)); return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
  function durWord(s) { return s >= 60 && s % 60 === 0 ? (s / 60) + ' мин' : s + ' с'; }
  function setText(id, text) { var el = $(id); if (el && el.textContent !== text) el.textContent = text; }

  /* ---------- ленты ---------- */
  function eventTime(e) {
    var now = performance.now();
    var t = e.timeStamp;
    // timeStamp события — на шкале performance.now(); иная шкала (старые браузеры) — берём время прихода
    return typeof t === 'number' && Math.abs(t - now) < 60000 ? t : now;
  }
  function onFeed(feed, e) {
    var live = state.live[feed];
    var t = eventTime(e);
    if (state.sink) state.sink.onEvent(feed, e, t);   // пустые события замер тоже считает
    if (e.alpha == null || e.beta == null || e.gamma == null) { live.empty++; return; }
    live.count++;
    live.recent.push(t);
    while (live.recent.length && live.recent[0] < t - 2000) live.recent.shift();
    live.last = { t: t, alpha: e.alpha, beta: e.beta, gamma: e.gamma, absolute: e.absolute };
  }
  function onAbs(e) { onFeed('abs', e); }
  function onRel(e) { onFeed('rel', e); }
  /** devicemotion: скорость поворота телефона (rotationRate, °/с) — по ней видно рывки. */
  function onMotion(e) {
    var mo = state.motion, rr = e.rotationRate;
    var t = eventTime(e);
    if (state.rotSink) state.rotSink.rotation(t, rr, e.interval);
    if (!rr || rr.alpha == null || rr.beta == null || rr.gamma == null) { mo.empty++; return; }
    mo.count++;
    mo.recent.push(t);
    while (mo.recent.length && mo.recent[0] < t - 2000) mo.recent.shift();
    mo.last = { t: t, w: Math.sqrt(rr.alpha * rr.alpha + rr.beta * rr.beta + rr.gamma * rr.gamma) };
  }

  async function askPermission(DOE, absolute) {
    try { return String(await DOE.requestPermission(absolute)); } catch (e) { return 'ошибка: ' + e.name + ' — ' + e.message; }
  }

  /** Разрешение и слушатели. Зовётся из нажатия: разрешение браузер даёт только по жесту. */
  async function ensureSensors() {
    if (state.sensorsOn) return;
    state.sensorsOn = true;
    state.startedPerf = performance.now();
    // Слушатели — сразу и при любом ответе: события пойдут, как только браузер их даст; при отказе страница
    // честно покажет, что событий нет
    if (state.absSupported) window.addEventListener('deviceorientationabsolute', onAbs);
    window.addEventListener('deviceorientation', onRel);
    window.addEventListener('devicemotion', onMotion);
    var p = state.permission;
    var DOE = window.DeviceOrientationEvent;
    // Разрешение на devicemotion (в Chrome для Android вызов есть с версии 152 — по таблице MDN) спрашивается тем же
    // нажатием, сразу за запросом лент и до первого ожидания; события идут и без него, ответ пишется в файл
    var DME = window.DeviceMotionEvent;
    var askMotion = function () {
      if (!DME) { p.motion = 'нет DeviceMotionEvent'; return null; }
      if (typeof DME.requestPermission !== 'function') { p.motion = 'запрос не нужен'; return null; }
      try {
        return Promise.resolve(DME.requestPermission()).then(String, function (e) { return 'ошибка: ' + e.name + ' — ' + e.message; });
      } catch (e) {
        return Promise.resolve('ошибка: ' + e.name + ' — ' + e.message);
      }
    };
    var motionAsk = null;
    if (!DOE) { p.api = 'нет DeviceOrientationEvent'; motionAsk = askMotion(); }
    else if (typeof DOE.requestPermission !== 'function') { p.api = 'запрос не нужен'; motionAsk = askMotion(); }
    else {
      p.api = 'есть';
      var absAsk = askPermission(DOE, true);
      motionAsk = askMotion();
      p.absolute = await absAsk;
      if (p.absolute !== 'granted') p.relative = await askPermission(DOE, false);
    }
    if (motionAsk) p.motion = await motionAsk;
    state.startedPerf = performance.now();
    state.unsaved = true;
    $('btnStart').disabled = true;
    $('btnStart').textContent = permissionDenied() ? 'Нет доступа к датчикам' : 'Датчики включены';
    setText('startNote', permissionWords());
    $('btnSave').disabled = false;
    setButtons();
  }
  function permissionDenied() {
    var p = state.permission;
    return p.api === 'есть' && p.absolute !== 'granted' && p.relative !== 'granted';
  }
  function permissionWords() {
    var p = state.permission;
    if (permissionDenied()) {
      return 'Браузер не дал доступа к датчикам движения (ответ: ' + p.absolute + '). ' + (MOBILE
        ? 'Разрешите их: значок слева от адреса → «Разрешения» или «Настройки сайта» → «Датчики движения» → «Разрешить», затем обновите страницу.'
        : 'На компьютере так и должно быть.');
    }
    if (p.api === 'есть') {
      var s = 'Разрешение на датчики: с компасом — ' + p.absolute;
      if (p.relative) s += ', без компаса — ' + p.relative;
      return s + '.';
    }
    return p.api === 'запрос не нужен' ? 'Браузер не спрашивает разрешения на датчики.' : 'В браузере нет DeviceOrientationEvent.';
  }

  /*
   * Лента «идёт», если от неё было хоть одно событие: Chrome шлёт событие, только когда угол сдвинулся на 0,1° и
   * больше, и у неподвижного телефона их может не быть секундами — последнее значение действует дальше.
   */
  function feedWord(feed, now) {
    var live = state.live[feed];
    if (!state.sensorsOn) return '—';
    if (feed === 'abs' && !state.absSupported) return 'нет в браузере';
    if (live.last && now - live.last.t < 1000) return 'да';
    if (live.last) return 'да (углы не менялись ' + mmss((now - live.last.t) / 1000) + ')';
    if (now - state.startedPerf < 3000) return 'ждём…';
    return live.empty ? 'нет: события пустые (' + live.empty + ')' : 'нет: событий нет (если телефон неподвижен — пошевелите его)';
  }
  function liveRate(feed, now) {
    var r = state.live[feed].recent, n = 0;
    for (var i = 0; i < r.length; i++) if (r[i] >= now - 2000) n++;
    return n / 2;
  }
  function livePose(feed) {
    var l = state.live[feed].last;
    return l ? eventPose(l.alpha, l.beta, l.gamma) : null;
  }

  function renderLive() {
    var now = performance.now();
    var going = { abs: false, rel: false };
    ['abs', 'rel'].forEach(function (f) {
      var P = f === 'abs' ? 'fAbs' : 'fRel';
      var word = feedWord(f, now);
      going[f] = !!state.live[f].last;
      setText(P + 'Go', word);
      setText(P + 'Hz', state.sensorsOn ? num(liveRate(f, now), 0) : '—');
      var l = state.live[f].last;
      setText(P + 'Flag', l ? String(l.absolute) : '—');
      setText(P + 'Ang', l ? num(l.alpha, 1) + ' / ' + num(l.beta, 1) + ' / ' + num(l.gamma, 1) : '—');
      var pose = livePose(f, now);
      var camOk = pose && Math.abs(pose.el) <= LIMITS.camElDeg;
      setText(P + 'Course', pose ? (camOk ? num(pose.course, 1) + '°' : 'не определён') : '—');
      setText(P + 'El', pose ? num(pose.el, 1) + '°' : '—');
    });
    var pa = livePose('abs', now), pr = livePose('rel', now);
    if (pa && pr) {
      var camOk = Math.abs(pa.el) <= LIMITS.camElDeg && Math.abs(pr.el) <= LIMITS.camElDeg;
      setText('dCam', camOk ? signed(courseDiff(pa.course, pr.course), 2) + '°' : 'не определена');
      setText('dYaw', signed(yawDiff(pa.m, pr.m), 2) + '°');
    } else {
      setText('dCam', '—'); setText('dYaw', '—');
    }
    setText('feedsNote', feedsNote(now, going, pa, pr));
    setText('mRate', motionWord(now));
  }
  function motionWord(now) {
    var mo = state.motion;
    if (!state.sensorsOn) return '—';
    if (!mo.last) return now - state.startedPerf < 3000 ? 'ждём…' : (mo.empty ? 'нет: события пустые (' + mo.empty + ')' : 'нет: событий нет');
    var n = 0;
    for (var i = 0; i < mo.recent.length; i++) if (mo.recent[i] >= now - 2000) n++;
    return 'идёт, ' + num(n / 2, 0) + ' в секунду, сейчас ' + num(mo.last.w, 0) + ' °/с';
  }

  function feedsNote(now, going, pa, pr) {
    if (!state.sensorsOn) return 'Нажмите «Включить датчики».';
    if (now - state.startedPerf < 3000 && !going.abs && !going.rel) return 'Ждём события датчиков…';
    if (!going.abs && !going.rel) {
      return 'Лент нет: браузер не отдаёт углы ориентации' + (permissionDenied() ? ' (нет разрешения — см. выше)' : '') +
        (MOBILE ? '. На телефоне так быть не должно: замеры пока бесполезны.' : '. На компьютере так и должно быть.');
    }
    if (!going.abs) return 'Идёт только обычная лента: ленты с компасом нет — разность курсов не посчитать.';
    if (!going.rel) return 'Идёт только лента с компасом: обычной ленты нет — разность курсов не посчитать.';
    var lr = state.live.rel.last;
    if (lr && lr.absolute === true) {
      return 'Обычная лента приходит с absolute = true: это та же лента с компасом, контроль разностью недоступен.';
    }
    var s = 'Обе ленты идут.';
    if (pa && pr && (Math.abs(pa.el) > LIMITS.camElDeg || Math.abs(pr.el) > LIMITS.camElDeg)) {
      s += ' Телефон лежит: ось камеры смотрит почти отвесно, курс по ней не определён — для замеров поставьте телефон стоймя.';
    }
    return s;
  }

  /* ---------- экран не гаснет во время замера ---------- */
  async function holdWake() {
    if (state.wake) return;
    if (!('wakeLock' in navigator)) { state.wakeInfo = 'нет в браузере'; return; }
    try {
      var lock = await navigator.wakeLock.request('screen');
      if (!state.run) { lock.release().catch(function () { /* уже снят */ }); return; }   // замер уже снят
      state.wake = lock;
      state.wakeInfo = 'взят';
      lock.addEventListener('release', function () {
        if (state.wake === lock) state.wake = null;
        // браузер снял запрет при видимой странице — взять заново, пока идёт замер
        if (state.run && !document.hidden) holdWake();
      });
    } catch (e) {
      state.wakeInfo = 'отказ: ' + e.name;
    }
  }
  function releaseWake() {
    var lock = state.wake;
    state.wake = null;
    if (lock) lock.release().catch(function () { /* уже снят */ });
  }
  function wakeWords() {
    if (state.wake) return 'Экран не погаснет, пока идёт замер.';
    if (state.wakeInfo && state.wakeInfo !== 'взят') {
      return 'Экран может погаснуть (запрет: ' + state.wakeInfo + ') — тогда замер прервётся. Поставьте в настройках телефона отключение экрана через 10 минут или позже.';
    }
    return '';
  }
  document.addEventListener('visibilitychange', function () {
    if (state.sink) state.sink.mark(performance.now(), document.hidden ? 'hidden' : 'visible');
    // Страница уходила с экрана (погас экран, свернули): события в это время не идут — замер честно
    // заканчивается как прерванный, его надо повторить
    if (!document.hidden && state.run && state.run.session) {
      setText('testsNote', 'Замер «' + TESTS[state.run.kind].title + '» прерван: страница уходила с экрана. Повторите его.');
      finishRun(false);
    }
  });

  /* ---------- замеры ---------- */
  var TESTS = {
    rest: { title: 'Покой', prepHint: 'Поставьте телефон стоймя (прислоните к стене, книге или кружке) и уберите руки.',
      hint: 'Не трогайте телефон. Экран будет гореть.' },
    record: { title: 'Запись', prepHint: 'Возьмите телефон как в AR.',
      hint: 'Медленно поводите телефоном: на небо, вправо-влево, наклоните вбок. В конце — подержите неподвижно.' },
    magnet: { title: 'Магнит', prepHint: 'Поставьте телефон, как в замере покоя, и уберите руки.' },
    xr: { title: 'Ленты во время опыта WebXR' },
    xrhold: { title: 'Ленты во время опыта «WebXR: удержание»' }
  };
  var MAGNET_HINTS = {
    still: 'Не трогайте телефон.',
    magnet: 'Поднесите магнит или ключи к телефону (на 2–5 см) и держите, телефон не трогайте.',
    after: 'Уберите магнит подальше. Телефон не трогайте.'
  };

  async function startTest(kind, seconds) {
    if (state.busy) return;
    state.busy = 'test';
    setButtons();
    await ensureSensors();
    var prep = kind === 'record' ? Math.min(3, PREP_S) : PREP_S;
    state.run = { kind: kind, seconds: seconds, prepUntil: performance.now() + prep * 1000, session: null };
    setButtons();
    setText('testsNote', '');
    $('runBox').hidden = false;
    setText('runTitle', TESTS[kind].title + ', ' + durWord(seconds));
    await holdWake();
    tickRun();
  }

  function beginSession(run) {
    var t0 = performance.now();
    var plannedMs = run.seconds * 1000;
    var phases = null;
    if (run.kind === 'magnet') {
      var third = plannedMs / 3;
      phases = [{ id: 'still', fromMs: 0, toMs: third }, { id: 'magnet', fromMs: third, toMs: 2 * third },
        { id: 'after', fromMs: 2 * third, toMs: plannedMs }];
    }
    run.session = new Core.Session(run.kind, { plannedMs: plannedMs, t0: t0, startedAt: new Date().toISOString(), phases: phases });
    // последнее значение каждой ленты действует и в начале замера, пока не придёт новое событие
    ['abs', 'rel'].forEach(function (f) { run.session.seed(f, state.live[f].last); });
    run.session.extra.wakeLock = state.wakeInfo;
    run.fpsMark = state.frames.perSecond.length;
    state.sink = run.session;
  }

  function tickRun() {
    var run = state.run;
    if (!run) return;
    var now = performance.now();
    if (!run.session) {
      setText('runWake', wakeWords());
      if (now < run.prepUntil) {
        setText('runHint', TESTS[run.kind].prepHint);
        setText('runTime', 'начало через ' + mmss((run.prepUntil - now) / 1000));
        setText('runLive', '');
        return;
      }
      if (!state.live.abs.last && !state.live.rel.last) {
        // ни одного события ни от одной ленты — замер бесполезен, не тратить на него время
        cancelRun('Замер не начат: датчики не прислали ни одного события. ' +
          (permissionDenied() ? 'Нет разрешения на датчики движения — см. вверху страницы.' : 'Проверьте, что страница открыта в Chrome.'));
        return;
      }
      beginSession(run);
    }
    setText('runWake', wakeWords());
    var s = run.session;
    var el = now - s.t0;
    // кадры страницы за прошедшие секунды замера
    while (run.fpsMark < state.frames.perSecond.length) s.fps.push(state.frames.perSecond[run.fpsMark++]);
    if (el >= s.plannedMs) { finishRun(true); return; }
    var hint = TESTS[run.kind].hint;
    if (run.kind === 'magnet') {
      for (var i = 0; i < s.phases.length; i++) {
        if (el >= s.phases[i].fromMs && el < s.phases[i].toMs) { hint = MAGNET_HINTS[s.phases[i].id]; run.phase = s.phases[i].id; }
      }
    }
    setText('runHint', hint);
    setText('runTime', 'осталось ' + mmss((s.plannedMs - el) / 1000));
    var pa = livePose('abs', now), pr = livePose('rel', now);
    var d = '—';
    if (pa && pr) {
      var camOk = Math.abs(pa.el) <= LIMITS.camElDeg && Math.abs(pr.el) <= LIMITS.camElDeg;
      d = (camOk ? signed(courseDiff(pa.course, pr.course), 2) + '°' : 'по оси камеры не определена') +
        ' (по повороту ' + signed(yawDiff(pa.m, pr.m), 2) + '°)';
    }
    setText('runLive', 'Разность курсов: ' + d + ' · событий: ' + s.abs.t.length + ' и ' + s.rel.t.length);
  }

  function finishRun(completed) {
    var run = state.run;
    if (!run) return;
    state.run = null;
    state.sink = null;
    if (run.session) {
      var s = run.session;
      s.finish(Math.min(performance.now() - s.t0, s.plannedMs), completed);
      s.summary = analyze(s);
      state.tests.push(s);
      state.unsaved = true;
    }
    releaseWake();
    $('runBox').hidden = true;
    state.busy = null;
    setButtons();
    renderResults();
  }
  /** Снять замер до его начала (отсчёт ещё шёл): ничего не записывается. */
  function cancelRun(note) {
    state.run = null;
    state.sink = null;
    releaseWake();
    $('runBox').hidden = true;
    state.busy = null;
    setButtons();
    setText('testsNote', note || '');
  }

  /* ---------- итоги словами ---------- */
  function flagWord(fs) {
    return fs.absolute === null ? '' : ' (absolute = ' + fs.absolute + ')';
  }
  function feedLine(name, fs) {
    if (fs.status === 'none') return name + ': не идёт (событий нет)';
    if (fs.status === 'empty') return name + ': не идёт (события пустые: ' + fs.emptyEvents + ')';
    return name + ': событий ' + fs.events + ' (' + num(fs.rateHz, 1) + ' в секунду' +
      (fs.flowHz != null ? ', пока углы меняются — ' + num(fs.flowHz, 0) + ' Гц' : '') + ')' + flagWord(fs) +
      (fs.intervalMs && fs.intervalMs.max > 1000 ? '; углы не менялись до ' + num(fs.intervalMs.max / 1000, 1) + ' с' : '');
  }
  function diffLines(label, d, kind) {
    var out = [];
    if (!d || d.reason) { out.push(label + ': ' + (d ? d.reason : 'нет')); return out; }
    var dr = d.drift;
    if (kind !== 'magnet' && dr) {
      out.push(label + ': в начале ' + num(dr.startDeg, 2) + '°, уход ' + signed(dr.degPerMin, 3) + '°/мин' +
        ' (за ' + mmss(dr.spanS) + ' ' + signed(dr.totalDeg, 2) + '°)');
    }
    if (d.change1s && d.change2s) {
      out.push('  изменение за 1 с: 95 % до ' + num(d.change1s.p95, 2) + '°, наибольшее ' + num(d.change1s.max, 2) +
        '°; за 2 с: 95 % до ' + num(d.change2s.p95, 2) + '°, наибольшее ' + num(d.change2s.max, 2) + '°');
    }
    if (kind === 'magnet' && d.magnet) {
      out.push('  до магнита ' + num(d.magnet.baselineDeg, 2) + '°; с магнитом отход до ' + signed(d.magnet.maxDevDeg, 2) +
        '°; после — сдвиг ' + signed(d.magnet.residualDeg, 2) + '°');
    } else if (d.jumps) {
      out.push('  скачков больше ' + LIMITS.jumpDeg + '° за 2 с: ' + (d.jumps.length ? d.jumps.slice(0, 5).map(function (j) {
        return mmss(j.atS) + ' (' + signed(j.sizeDeg, 1) + '°)';
      }).join(', ') + (d.jumps.length > 5 ? ' и ещё ' + (d.jumps.length - 5) : '') : 'нет'));
    }
    return out;
  }
  function describe(sm) {
    var lines = [];
    var head = TESTS[sm.kind] ? TESTS[sm.kind].title : sm.kind;
    lines.push(head + ' · ' + mmss(sm.durationS) + (sm.completed ? '' : ' · остановлен') +
      (sm.interrupted ? ' · страница уходила с экрана' : ''));
    lines.push(feedLine('С компасом', sm.feeds.abs));
    lines.push(feedLine('Обычная', sm.feeds.rel));
    if (sm.control !== 'ok') lines.push('Внимание: ' + sm.controlText);
    if (sm.diff) {
      lines = lines.concat(diffLines('Разность по оси камеры', sm.diff.cam, sm.kind));
      lines = lines.concat(diffLines('Разность по повороту', sm.diff.yaw, sm.kind));
      if (sm.camElDeg) lines.push('Высота оси камеры: ' + num(sm.camElDeg.median, 0) + '° (от ' + num(sm.camElDeg.min, 0) + ' до ' + num(sm.camElDeg.max, 0) + '°)');
    }
    if (sm.motion) lines.push('Телефон двигали: ' + (sm.motion.moved ? 'да' : 'нет') + ' (наклон до ' + num(sm.motion.tiltMaxDeg, 1) + '°)');
    return lines;
  }
  function renderResults() {
    var box = $('results');
    box.textContent = '';
    if (state.savedCount && state.unsaved) setText('saveNote', 'Есть новые замеры или проверки — сохраните файл ещё раз (новый файл будет содержать всё).');
    if (!state.tests.length) { box.textContent = 'Замеров ещё нет.'; return; }
    state.tests.forEach(function (s) {
      var card = document.createElement('div');
      card.className = 'card';
      describe(s.summary).forEach(function (line, i) {
        var p = document.createElement(i === 0 ? 'h3' : 'p');
        p.textContent = line;
        card.appendChild(p);
      });
      box.appendChild(card);
    });
  }

  /* ---------- Generic Sensor API ---------- */
  var GENERIC = ['AbsoluteOrientationSensor', 'RelativeOrientationSensor', 'Magnetometer'];
  async function checkGeneric() {
    if (state.busy) return;
    state.busy = 'generic';
    setButtons();
    setText('gNote', 'Проверка идёт 5 с…');
    var res = { at: new Date().toISOString(), seconds: 5, permissions: {}, sensors: {} };
    var names = ['accelerometer', 'gyroscope', 'magnetometer'];
    for (var i = 0; i < names.length; i++) {
      try { res.permissions[names[i]] = (await navigator.permissions.query({ name: names[i] })).state; }
      catch (e) { res.permissions[names[i]] = 'не спросить: ' + e.name; }
    }
    var running = [];
    GENERIC.forEach(function (name) {
      var C = window[name];
      var r = { present: typeof C === 'function', readings: 0, rateHz: null, error: null, sample: null };
      res.sensors[name] = r;
      if (!r.present) return;
      var ts = [], sensor;
      try {
        sensor = new C({ frequency: 60 });
      } catch (e) {
        r.error = e.name + ': ' + e.message;
        return;
      }
      sensor.addEventListener('reading', function () {
        r.readings++;
        if (typeof sensor.timestamp === 'number') ts.push(sensor.timestamp);
        if (sensor.quaternion) r.sample = Array.prototype.map.call(sensor.quaternion, function (x) { return round(x, 5); });
        else if (sensor.x != null) r.sample = [round(sensor.x, 3), round(sensor.y, 3), round(sensor.z, 3)];
      });
      sensor.addEventListener('error', function (ev) {
        var er = ev.error || {};
        r.error = (er.name || 'Error') + ': ' + (er.message || '');
      });
      try { sensor.start(); } catch (e) { r.error = e.name + ': ' + e.message; }
      running.push({ sensor: sensor, ts: ts, r: r });
    });
    await new Promise(function (ok) { setTimeout(ok, res.seconds * 1000); });
    running.forEach(function (x) {
      try { x.sensor.stop(); } catch (e) { /* уже остановлен */ }
      var n = x.ts.length;
      if (n >= 2 && x.ts[n - 1] > x.ts[0]) x.r.rateHz = round((n - 1) / ((x.ts[n - 1] - x.ts[0]) / 1000), 1);
    });
    state.generic = res;
    state.unsaved = true;
    $('btnSave').disabled = false;
    state.busy = null;
    setButtons();
    renderGeneric();
    renderResults();
  }
  function genericWord(r) {
    if (!r) return '—';
    if (!r.present) return 'нет в браузере';
    if (r.readings > 0) return 'есть, ' + (r.rateHz != null ? num(r.rateHz, 0) + ' Гц' : 'показания идут') + ' (' + r.readings + ' показаний)' +
      (r.error ? '; ошибка: ' + r.error : '');
    if (r.error) return 'есть, но не запустился: ' + r.error;
    return 'есть, но показаний не было';
  }
  function renderGeneric() {
    var g = state.generic;
    var present = GENERIC.map(function (n) { return typeof window[n] === 'function'; });
    setText('gAbs', g ? genericWord(g.sensors.AbsoluteOrientationSensor) : (present[0] ? 'есть (не проверен)' : 'нет в браузере'));
    setText('gRel', g ? genericWord(g.sensors.RelativeOrientationSensor) : (present[1] ? 'есть (не проверен)' : 'нет в браузере'));
    setText('gMag', g ? genericWord(g.sensors.Magnetometer) : (present[2] ? 'есть (не проверен)' : 'нет в браузере'));
    if (g) {
      var p = g.permissions;
      setText('gNote', 'Разрешения: accelerometer — ' + p.accelerometer + ', gyroscope — ' + p.gyroscope + ', magnetometer — ' + p.magnetometer + '.');
    }
  }

  /* ---------- WebXR ---------- */
  async function checkXrSupport() {
    var xr = state.xr;
    xr.secureContext = !!window.isSecureContext;
    if (!navigator.xr) { xr.support = 'нет navigator.xr'; renderXr(); return; }
    try {
      xr.immersiveAr = !!(await navigator.xr.isSessionSupported('immersive-ar'));
      xr.support = xr.immersiveAr ? 'поддерживается' : 'не поддерживается';
    } catch (e) {
      xr.support = 'ошибка проверки: ' + e.name + ' — ' + e.message;
    }
    renderXr();
  }
  function renderXr() {
    var xr = state.xr;
    setText('xrSupport', 'WebXR immersive-ar: ' + (xr.support || 'проверяем…') + (xr.secureContext === false ? ' (страница не по https)' : ''));
    var last = xr.experiments[xr.experiments.length - 1];
    setText('xrResult', last ? xrWords(last) : '');
    var lastHold = xr.holds[xr.holds.length - 1], holdText = '';
    if (lastHold) {
      try { holdText = holdWords(lastHold, xr.holds.length); }
      catch (e) { holdText = 'Опыт «WebXR: удержание» записан, итог словами не построен (' + e.message + '). Сохраните файл.'; }
    }
    setText('holdResult', holdText);
    setButtons();
  }
  function share(n, d) { return d ? num(100 * n / d, 0) + ' %' : '—'; }
  function xrWords(x) {
    if (x.error) return 'Опыт WebXR не удался: ' + x.error;
    var s = 'Опыт WebXR: ' + mmss(x.durationS) + ', кадров ' + x.frames + ' (' + num(x.fps, 0) + ' в секунду)';
    (x.phases || []).forEach(function (p) {
      s += '. ' + (p.id === 'room' ? 'Комната' : 'Небо') + ': положение есть в ' + share(p.withPose, p.frames) +
        ' кадров, только поворот — в ' + share(p.emulated, p.frames) +
        (p.camElFeedDeg != null ? ', высота оси камеры по ленте ' + num(p.camElFeedDeg, 0) + '°' : '');
    });
    if (x.projection) {
      s += '. Угол вида WebXR (матрица проекции ARCore): по вертикали ' + num(x.projection.fovVerticalDeg, 1) +
        '°, по горизонтали ' + num(x.projection.fovHorizontalDeg, 1) + '°';
    }
    return s + '. Сбросов слежения: ' + x.resets + '.' + (x.endedBy === 'user' ? ' Закончено вручную.' : '');
  }

  async function runXr() {
    // Датчики уже включены (кнопка до того закрыта): requestSession — первый вызов нажатия, иначе Chrome может
    // отказать в сессии без жеста пользователя
    if (state.busy || !state.xr.immersiveAr || !state.sensorsOn) return;
    state.busy = 'xr';
    setButtons();
    var x = { at: new Date().toISOString(), plannedS: XR_S, roomS: XR_ROOM_S, frames: 0, resets: 0, endedBy: null, error: null,
      domOverlay: null, rec: { t: [], has: [], emu: [], q: [], p: [] } };
    var overlay = $('xrOverlay');
    overlay.hidden = false;
    var session = null, ended = false, t0 = 0, timer = null;
    var feedSession = null;
    function done() {
      if (ended) return;
      ended = true;
      if (timer) clearInterval(timer);
      overlay.hidden = true;
      state.xrSession = null;
      state.xrCancel = null;
      if (state.sink === feedSession) state.sink = null;
      if (feedSession) {
        feedSession.finish(Math.min(performance.now() - feedSession.t0, x.plannedS * 1000), x.endedBy === 'timer');
        feedSession.summary = analyze(feedSession);
        state.tests.push(feedSession);
      }
      summarizeXr(x, feedSession);
      state.xr.experiments.push(x);
      state.unsaved = true;
      state.busy = null;
      renderXr();
      renderResults();
    }
    // Сессия может не открыться долго (например, Chrome ставит «Сервисы Google Play для AR»): «Закончить» в
    // оверлее тогда отменяет опыт, чтобы страница не осталась закрытой оверлеем
    state.xrCancel = function () { x.error = 'отменено: сессия WebXR так и не открылась'; done(); };
    try {
      session = await navigator.xr.requestSession('immersive-ar', {
        requiredFeatures: ['local'], optionalFeatures: ['dom-overlay'], domOverlay: { root: overlay }
      });
      if (ended) { session.end().catch(function () { /* уже закрыта */ }); return; }   // опыт отменён, пока ждали
      state.xrCancel = null;
      state.xrSession = session;
      x.domOverlay = session.domOverlayState ? session.domOverlayState.type : null;
      var canvas = document.createElement('canvas');
      var gl = canvas.getContext('webgl', { xrCompatible: true, alpha: true });
      if (gl && gl.makeXRCompatible) await gl.makeXRCompatible();
      session.updateRenderState({ baseLayer: new XRWebGLLayer(session, gl) });
      var space = await session.requestReferenceSpace('local');
      space.addEventListener('reset', function () { x.resets++; });
      session.addEventListener('end', function () { if (!x.endedBy) x.endedBy = 'user'; done(); });
      t0 = performance.now();
      // ленты во время опыта пишутся замером 'xr': по ним видно, куда смотрела камера
      feedSession = new Core.Session('xr', { plannedMs: x.plannedS * 1000, t0: t0, startedAt: x.at,
        phases: [{ id: 'room', fromMs: 0, toMs: x.roomS * 1000 }, { id: 'sky', fromMs: x.roomS * 1000, toMs: x.plannedS * 1000 }] });
      state.sink = feedSession;
      var onFrame = function (time, frame) {
        if (ended) return;
        session.requestAnimationFrame(onFrame);
        var layer = session.renderState.baseLayer;
        gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        var pose = frame.getViewerPose(space);
        if (pose && pose.views && pose.views.length) recordProjection(x, pose.views[0], layer);
        var t = performance.now() - t0;
        x.frames++;
        x.rec.t.push(round(t, 1));
        x.rec.has.push(pose ? 1 : 0);
        x.rec.emu.push(pose && pose.emulatedPosition ? 1 : 0);
        if (pose) {
          var o = pose.transform.orientation, p = pose.transform.position;
          x.rec.q.push([round(o.x, 5), round(o.y, 5), round(o.z, 5), round(o.w, 5)]);
          x.rec.p.push([round(p.x, 4), round(p.y, 4), round(p.z, 4)]);
        } else {
          x.rec.q.push(null); x.rec.p.push(null);
        }
        setText('xrPose', pose ? (pose.emulatedPosition ? 'положение: только поворот' : 'положение: есть') : 'положение: нет');
      };
      session.requestAnimationFrame(onFrame);
      timer = setInterval(function () {
        var el = (performance.now() - t0) / 1000;
        setText('xrPhase', el < x.roomS ? 'Наведите камеру на комнату или землю.' : 'Наведите камеру на небо: в кадре — только небо.');
        setText('xrTime', 'осталось ' + mmss(x.plannedS - el));
        if (el >= x.plannedS) { x.endedBy = 'timer'; session.end().catch(function () { done(); }); }
      }, 250);
    } catch (e) {
      if (!x.error) x.error = e.name + ': ' + e.message;
      if (session) { try { session.end().catch(function () { /* уже закрыта */ }); } catch (er) { /* уже закрыта */ } }
      done();
    }
  }

  /**
   * Угол обзора вида WebXR по матрице проекции (XRView.projectionMatrix: её Chrome берёт у ARCore — данные камеры из
   * самого телефона; задача 5-10, опыт для владельца). Перспективная матрица по столбцам: m0 = 2n/(r−l), m5 = 2n/(t−b),
   * m8 = (r+l)/(r−l), m9 = (t+b)/(t−b) — отсюда тангенсы краёв вида. Пишутся первые 5 кадров с положением, затем раз
   * в 30 кадров; в итоге опыта — медиана. Вид заполняет экран: в портрете угол по вертикали — угол камеры ARCore по
   * длинной стороне кадра, если экран вытянут сильнее кадра камеры (обрезка как object-fit: cover).
   */
  function recordProjection(x, view, layer) {
    var p = view.projectionMatrix;
    if (!p || p.length < 16 || !(p[0] > 0) || !(p[5] > 0)) return;
    x.projCount = (x.projCount || 0) + 1;
    if (x.projCount > 5 && x.projCount % 30) return;
    var vp = layer && layer.getViewport ? layer.getViewport(view) : null;
    var tl = (p[8] - 1) / p[0], tr = (p[8] + 1) / p[0], tb = (p[9] - 1) / p[5], tt = (p[9] + 1) / p[5];
    (x.proj = x.proj || []).push({
      fovH: round((Math.atan(tr) - Math.atan(tl)) * RAD, 3),
      fovV: round((Math.atan(tt) - Math.atan(tb)) * RAD, 3),
      viewport: vp ? [vp.width, vp.height] : null,
      fxPx: vp ? round(p[0] * vp.width / 2, 2) : null,
      fyPx: vp ? round(p[5] * vp.height / 2, 2) : null,
      m: Array.prototype.slice.call(p, 0, 16).map(function (v) { return round(v, 6); })
    });
  }

  /** Итог опыта WebXR по фазам: доля кадров с положением и «только поворот», высота оси камеры по ленте и по WebXR. */
  function summarizeXr(x, feedSession) {
    if (x.proj && x.proj.length) {
      x.projection = {
        fovHorizontalDeg: round(median(x.proj.map(function (q) { return q.fovH; })), 2),
        fovVerticalDeg: round(median(x.proj.map(function (q) { return q.fovV; })), 2),
        viewport: x.proj[0].viewport, samples: x.proj.length
      };
    }
    var n = x.rec.t.length;
    x.durationS = n ? round(x.rec.t[n - 1] / 1000, 1) : 0;
    x.fps = n > 1 && x.rec.t[n - 1] > 0 ? round((n - 1) / (x.rec.t[n - 1] / 1000), 1) : null;
    var phases = [{ id: 'room', fromMs: 0, toMs: x.roomS * 1000 }, { id: 'sky', fromMs: x.roomS * 1000, toMs: x.plannedS * 1000 + 1 }];
    x.phases = phases.map(function (ph) {
      var r = { id: ph.id, frames: 0, withPose: 0, emulated: 0, camElXrDeg: null, camElFeedDeg: null };
      var elXr = [];
      for (var i = 0; i < n; i++) {
        if (x.rec.t[i] < ph.fromMs || x.rec.t[i] >= ph.toMs) continue;
        r.frames++;
        if (x.rec.has[i]) {
          r.withPose++;
          if (x.rec.emu[i]) r.emulated++;
          var q = x.rec.q[i];
          // взгляд камеры в WebXR — ось −z: её подъём над горизонтом (ось y вверх)
          var fy = -2 * (q[1] * q[2] - q[3] * q[0]);
          elXr.push(Math.asin(Math.max(-1, Math.min(1, fy))) * RAD);
        }
      }
      if (elXr.length) r.camElXrDeg = round(median(elXr), 1);
      if (feedSession) {
        var els = [];
        for (var k = 0; k < feedSession.rel.t.length; k++) {
          var t = feedSession.rel.t[k];
          if (t < ph.fromMs || t >= ph.toMs) continue;
          els.push(eventPose(feedSession.rel.a[k], feedSession.rel.b[k], feedSession.rel.g[k]).el);
        }
        if (els.length) r.camElFeedDeg = round(median(els), 1);
      }
      return r;
    });
  }

  /* ---------- WebXR: удержание (задача 5-22) ---------- */
  /** Где прицел на панели: доли −1…1 от её центра (x вправо, y вверх). Прицел стоит в центре панели — ждём 0 и 0. */
  function holdCross(overlay) {
    var o = overlay.getBoundingClientRect(), c = $('holdCross').getBoundingClientRect();
    if (!(o.width > 0) || !(o.height > 0)) return null;
    return {
      nx: round(2 * (c.left + c.width / 2 - o.left) / o.width - 1, 4),
      ny: round(1 - 2 * (c.top + c.height / 2 - o.top) / o.height, 4),
      overlay: [round(o.width, 1), round(o.height, 1)], window: [window.innerWidth, window.innerHeight],
      dpr: window.devicePixelRatio || 1
    };
  }
  /** Надписи панели опыта: подсказка шага, остаток времени, есть ли положение, счётчик отметок. */
  function holdPaint(now) {
    var hs = state.hold;
    if (!hs) return;
    var run = hs.run;
    if (!run) {
      setText('holdStep', 'Открываем камеру… Если Chrome спросит разрешение — разрешите.');
      setText('holdInfo', '');
      setText('holdMark', 'Отметка');
      $('holdMark').disabled = true;
      $('holdUndo').disabled = true;
      setText('holdEnd', 'Отмена');
      return;
    }
    var el = now - run.t0, n = run.count();
    var st = run.steps[run.stepIndex];
    var hint;
    if (!run.poseFrames) {
      hint = 'Ждём положение: медленно поводите телефоном по предметам вокруг.';
    } else if (st.kind === 'time') {
      var wait = HOLD.timeEveryS * 1000 - (el - run.lastMarkMs());
      hint = wait > 0 ? st.hint + ' Следующая — через ' + mmss(wait / 1000) + '.' : 'Пора: наведите прицел на предмет — «Отметка».';
    } else {
      hint = 'Шаг ' + (run.stepIndex + 1) + ' из ' + run.steps.length + '. ' + st.hint;
    }
    setText('holdStep', hint);
    setText('holdInfo', 'осталось ' + mmss((run.plannedMs - el) / 1000) + ' · положение: ' +
      (hs.pose === 'ok' ? 'есть' : hs.pose === 'emulated' ? 'только поворот' : 'нет'));
    $('holdInfo').classList.toggle('bad', hs.pose !== 'ok');
    var flash = now < hs.flashUntil;
    setText('holdMark', (flash ? '✓ ' : '') + 'Отметка' + (n ? ' · ' + n : ''));
    $('holdMark').classList.toggle('on', flash);
    $('holdMark').disabled = !run.poseFrames;
    $('holdUndo').disabled = !n;
    setText('holdEnd', now < hs.confirmUntil ? 'Точно закончить?' : 'Закончить');
  }
  function holdPress(e) {
    var hs = state.hold;
    if (!hs || !hs.run || !hs.run.poseFrames) return;
    // Отметка берётся по касанию (pointerdown): оно раньше, чем click, и ближе к мигу, когда прицел был на предмете.
    // click того же нажатия пропускается; click без касания (клавиатура, подмена на ПК) — тоже отметка.
    if (e.type === 'pointerdown') hs.down = true;
    else if (hs.down) { hs.down = false; return; }
    var now = performance.now();
    hs.run.cross = holdCross($('holdOverlay')) || hs.run.cross;
    hs.run.mark(eventTime(e));
    hs.flashUntil = now + 500;
    holdPaint(now);
  }
  function holdUndoPress() {
    var hs = state.hold;
    if (!hs || !hs.run) return;
    hs.run.undo();
    hs.flashUntil = 0;
    holdPaint(performance.now());
  }
  function holdEndPress() {
    var hs = state.hold, now = performance.now();
    // идущий опыт — переспросить (случайное нажатие стоило бы пяти минут); сессии ещё нет — отмена сразу
    if (hs && hs.run && !(now < hs.confirmUntil)) { hs.confirmUntil = now + 3000; holdPaint(now); return; }
    if (hs) hs.byButton = true;
    if (state.xrSession) state.xrSession.end().catch(function () { /* уже закрыта */ });
    else if (state.xrCancel) state.xrCancel();
  }

  async function runHold() {
    // Как у опыта выше: датчики уже включены (кнопка до того закрыта), requestSession — первый вызов нажатия
    if (state.busy || !state.xr.immersiveAr || !state.sensorsOn) return;
    state.busy = 'hold';
    setButtons();
    var plannedS = state.holdSeconds, at = new Date().toISOString();
    var info = { error: null, domOverlay: null, wakeLock: null, features: null };
    var overlay = $('holdOverlay');
    var hs = state.hold = { run: null, pose: 'none', flashUntil: 0, confirmUntil: 0, down: false, byButton: false };
    holdPaint(performance.now());
    overlay.hidden = false;
    var session = null, ended = false, timer = null, run = null, feedSession = null, endedBy = null, lock = null;
    function done() {
      if (ended) return;
      ended = true;
      if (timer) clearInterval(timer);
      overlay.hidden = true;
      overlay.classList.remove('live');
      state.xrSession = null;
      state.xrCancel = null;
      state.hold = null;
      if (feedSession && state.sink === feedSession) state.sink = null;
      if (run && state.rotSink === run) state.rotSink = null;
      if (lock) lock.release().catch(function () { /* уже снят */ });
      var h;
      if (run) {
        var now = performance.now();
        run.finish(now, endedBy || (hs.byButton ? 'button' : 'session'));
        feedSession.finish(now - feedSession.t0, run.endedBy === 'timer');
        feedSession.summary = analyze(feedSession);
        // расчёт итога не должен стоить записи: упал — сырые кадры и отметки всё равно ложатся в файл, их разберёт ПК
        try {
          h = Core.holdRecord(run, feedSession);
        } catch (e) {
          h = Core.holdRecord(run);
          if (!info.error) info.error = 'итог на странице не посчитан (' + e.name + ': ' + e.message + ')';
        }
        h.feedsTest = state.tests.length;        // номер замера с лентами этого опыта в списке tests (с нуля)
        state.tests.push(feedSession);
      } else {
        h = { kind: 'hold', at: at, plannedS: plannedS, frames: 0, marks: [] };
      }
      h.error = info.error;
      h.domOverlay = info.domOverlay;
      h.wakeLock = info.wakeLock;
      h.features = info.features;
      state.xr.holds.push(h);
      state.unsaved = true;
      state.busy = null;
      renderXr();
      renderResults();
    }
    // Сессия может не открыться долго (Chrome ставит «Сервисы Google Play для AR»): «Отмена» на панели снимает опыт
    state.xrCancel = function () { info.error = 'отменено: сессия WebXR так и не открылась'; done(); };
    try {
      session = await navigator.xr.requestSession('immersive-ar', {
        requiredFeatures: ['local'], optionalFeatures: ['dom-overlay'], domOverlay: { root: overlay }
      });
      if (ended) { session.end().catch(function () { /* уже закрыта */ }); return; }   // опыт отменён, пока ждали
      state.xrCancel = null;
      state.xrSession = session;
      session.addEventListener('end', done);
      info.domOverlay = session.domOverlayState ? session.domOverlayState.type : null;
      info.features = session.enabledFeatures ? Array.prototype.slice.call(session.enabledFeatures) : null;
      if (!info.domOverlay) {
        // Панели поверх картинки нет: на экране была бы одна камера, без прицела и кнопок, — вслепую опыт не идёт
        info.error = 'панель поверх картинки не открылась (dom-overlay): без прицела и кнопок опыт не идёт';
        session.end().then(done, done);
        return;
      }
      // сессия открыта: фон панели — прозрачный (под ней картинка камеры); до того он тёмный и закрывает страницу
      overlay.classList.add('live');
      var canvas = document.createElement('canvas');
      var gl = canvas.getContext('webgl', { xrCompatible: true, alpha: true });
      if (gl && gl.makeXRCompatible) await gl.makeXRCompatible();
      session.updateRenderState({ baseLayer: new XRWebGLLayer(session, gl) });
      var space = await session.requestReferenceSpace('local');
      if (ended) return;
      space.addEventListener('reset', function (ev) { if (run) run.reset(performance.now(), ev.transform); });
      // Сессия и сама держит экран включённым (по исходнику Chromium, на телефоне не проверено); запрет гашения —
      // страховка: отказ опыту не мешает
      if (navigator.wakeLock && navigator.wakeLock.request) {
        navigator.wakeLock.request('screen').then(function (l) {
          info.wakeLock = 'взят';
          if (ended) l.release().catch(function () { /* уже снят */ }); else lock = l;
        }, function (e) { info.wakeLock = 'отказ: ' + e.name; });
      } else {
        info.wakeLock = 'нет в браузере';
      }
      var t0 = performance.now();
      run = hs.run = new Core.HoldRun({ plannedMs: plannedS * 1000, t0: t0, startedAt: at });
      run.cross = holdCross(overlay);
      // ленты во время опыта пишутся замером 'xrhold', скорость поворота — в сам опыт
      feedSession = new Core.Session('xrhold', { plannedMs: plannedS * 1000, t0: t0, startedAt: at });
      ['abs', 'rel'].forEach(function (f) { feedSession.seed(f, state.live[f].last); });
      state.sink = feedSession;
      state.rotSink = run;
      var onFrame = function (time, frame) {
        if (ended) return;
        session.requestAnimationFrame(onFrame);
        var layer = session.renderState.baseLayer;
        if (gl && layer) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
        var pose = frame.getViewerPose(space);
        var view = pose && pose.views && pose.views.length ? pose.views[0] : null;
        hs.pose = run.frame(performance.now(), pose, view, view && layer && layer.getViewport ? layer.getViewport(view) : null);
      };
      session.requestAnimationFrame(onFrame);
      timer = setInterval(function () {
        var now = performance.now();
        // сначала конец по времени: ошибка в надписях не должна оставить сессию открытой
        if (now - t0 >= plannedS * 1000 && !endedBy) { endedBy = 'timer'; session.end().then(done, done); }
        holdPaint(now);
      }, 200);
      holdPaint(performance.now());
    } catch (e) {
      if (!info.error) info.error = e.name + ': ' + e.message;
      if (session) { try { session.end().catch(function () { /* уже закрыта */ }); } catch (er) { /* уже закрыта */ } }
      done();
    }
  }

  /** Итог опыта «WebXR: удержание» словами — коротко; подробный разбор файла — на ПК (hold-analyze.js). */
  function holdWords(h, count) {
    var head = 'Опыт «WebXR: удержание»' + (count > 1 ? ' № ' + count : '');
    var s = h.summary;
    if (!s && h.rec) return head + ': запись есть (кадров ' + h.frames + ', отметок ' + h.marks.length + '), но ' + (h.error || 'итог не посчитан') + '. Сохраните файл: разбор — на ПК.';
    if (!s) return head + ' не удался: ' + (h.error || 'сессия не открылась') + '.';
    var range = function (key) {
      var lo = null, hi = null;
      s.marks.forEach(function (mk) {
        var v = mk[key];
        if (v == null) return;
        if (lo === null || v < lo) lo = v;
        if (hi === null || v > hi) hi = v;
      });
      if (lo === null) return 'нет данных';
      // округлить до печати: иначе −0,04 выходит как «−0,0», а +0,04 — как «+0,0»
      return 'от ' + signed(round(lo, 1) || 0, 1) + ' до ' + signed(round(hi, 1) || 0, 1) + '°';
    };
    var blind = s.marks.filter(function (mk) { return !mk.pose; }).length;
    var text = head + ': ' + mmss(s.durationS) + ', кадров ' + s.frames + (s.fps != null ? ' (' + num(s.fps, 0) + ' в секунду)' : '') +
      '; без положения — ' + s.noPose.frames + (s.noPose.frames ? ' (самый долгий пропуск ' + num(s.noPose.longestS, 1) + ' с)' : '') +
      '; сбросов слежения — ' + s.resets + '. Отметок: ' + s.validMarks + (s.cancelledMarks ? ' (отменено ' + s.cancelledMarks + ')' : '') +
      (blind ? ', из них без положения ARCore — ' + blind : '') + '. ';
    text += s.validMarks >= 2
      ? 'Курс на предмет от первой отметки: по ARCore — ' + range('dXr') + '; по ленте без компаса — ' + range('dRel') +
        '; по ленте с компасом — ' + range('dAbs') + '. '
      : 'Для вывода нужны хотя бы две отметки. ';
    text += 'Скорость поворота: ' + (s.rotation.events ? 'до ' + num(s.rotation.maxDegS, 0) + ' °/с' : 'событий devicemotion не было') + '. ';
    text += h.endedBy === 'timer' ? 'Закончен по времени.' : h.endedBy === 'button' ? 'Закончен кнопкой.' : 'Сессия закрылась сама.';
    if (h.error) text += ' Ошибка: ' + h.error + '.';
    return text + ' Сохраните файл: подробный разбор — на ПК.';
  }

  /* ---------- кадры страницы ---------- */
  function frameLoop(ts) {
    var fr = state.frames;
    if (!fr.secStart) fr.secStart = ts;
    fr.count++;
    if (ts - fr.secStart >= 1000) {
      fr.perSecond.push(round(fr.count * 1000 / (ts - fr.secStart), 1));
      if (fr.perSecond.length > 7200) fr.perSecond.shift();
      fr.count = 0;
      fr.secStart = ts;
    }
    requestAnimationFrame(frameLoop);
  }
  function framesSummary() {
    var p = state.frames.perSecond;
    if (!p.length) return null;
    var s = p.slice().sort(function (a, b) { return a - b; });
    return { seconds: p.length, median: quantile(s, 0.5), p5: quantile(s, 0.05), min: s[0], last: p.slice(-600) };
  }

  /* ---------- версия сайта, телефон, браузер ---------- */
  async function loadSiteVersion() {
    try {
      var r = await fetch('sw.js', { cache: 'no-store' });
      var text = await r.text();
      var m = /const CACHE_VERSION = '([^']+)'/.exec(text);
      state.site = { cacheVersion: m ? m[1] : null, path: location.pathname };
    } catch (e) {
      state.site = { cacheVersion: null, error: e.name, path: location.pathname };
    }
    setText('iSite', state.site.cacheVersion || 'не узнать');
  }
  async function loadDevice() {
    var d = { userAgent: navigator.userAgent, screen: { w: screen.width, h: screen.height, dpr: window.devicePixelRatio || 1 } };
    var ua = navigator.userAgentData;
    if (ua) {
      d.mobile = ua.mobile; d.platform = ua.platform;
      try {
        var h = await ua.getHighEntropyValues(['model', 'platformVersion', 'fullVersionList']);
        d.model = h.model || null;
        d.platformVersion = h.platformVersion || null;
        d.browsers = (h.fullVersionList || []).map(function (b) { return b.brand + ' ' + b.version; });
      } catch (e) {
        d.uaDataError = e.name;
      }
    }
    state.device = d;
    var chrome = (d.browsers || []).filter(function (b) { return /Chrome|Edge|Opera|Samsung/i.test(b) && !/Not/.test(b); });
    var m = /Chrome\/([\d.]+)/.exec(d.userAgent);
    setText('iPhone', d.model || (/Android/.test(d.userAgent) ? 'не узнать' : 'не телефон'));
    setText('iOs', d.platformVersion ? (d.platform || '') + ' ' + d.platformVersion : (d.platform || '—'));
    setText('iBrowser', chrome.length ? chrome.join(', ') : (m ? 'Chrome ' + m[1] : '—'));
    setText('iScreen', d.screen.w + '×' + d.screen.h + ', плотность ' + num(d.screen.dpr, 2));
  }

  /* ---------- сохранение ---------- */
  function fileName() {
    var d = new Date();
    var p = function (x) { return ('0' + x).slice(-2); };
    var model = state.device && state.device.model ? state.device.model.replace(/[^A-Za-z0-9_-]+/g, '') : '';
    return 'sensors-' + (model ? model + '-' : '') + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' +
      p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '.json';
  }
  function save() {
    var report = buildReport({
      savedAt: new Date().toISOString(), site: state.site, device: state.device,
      permission: Object.assign({ absSupported: state.absSupported, sensorsOn: state.sensorsOn,
        liveEvents: { abs: state.live.abs.count, rel: state.live.rel.count, motion: state.motion.count },
        liveEmpty: { abs: state.live.abs.empty, rel: state.live.rel.empty, motion: state.motion.empty } }, state.permission),
      generic: state.generic, xr: state.xr, frames: framesSummary(), tests: state.tests
    });
    var name = fileName();
    var body = JSON.stringify(report);
    var blob = new Blob([body], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name; a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 4000);
    state.savedCount++;
    state.unsaved = false;
    setText('saveNote', 'Файл ' + name + ' (' + num(body.length / 1024, 0) + ' КБ) — в «Загрузках» телефона. Перешлите его. Места в нём нет.');
  }

  /* ---------- кнопки ---------- */
  function setButtons() {
    var busy = !!state.busy;
    ['btnRest', 'btnRecord', 'btnMagnet', 'btnGeneric'].forEach(function (id) { $(id).disabled = busy; });
    $('btnXr').disabled = busy || !state.xr.immersiveAr || !state.sensorsOn;
    $('btnHold').disabled = busy || !state.xr.immersiveAr || !state.sensorsOn;
    $('btnStop').disabled = !state.run || state.busy !== 'test';
  }
  function setHoldSeconds(s) {
    state.holdSeconds = s;
    Array.prototype.forEach.call(document.querySelectorAll('[data-hold]'), function (b) {
      b.classList.toggle('on', +b.getAttribute('data-hold') === s);
    });
    setText('btnHold', 'WebXR: удержание, ' + durWord(s));
  }
  function setRecSeconds(s) {
    state.recSeconds = s;
    Array.prototype.forEach.call(document.querySelectorAll('[data-rec]'), function (b) {
      b.classList.toggle('on', +b.getAttribute('data-rec') === s);
    });
    setText('btnRecord', 'Запись ' + durWord(s));
  }

  function init() {
    setText('btnRest', 'Покой, ' + durWord(REST_S));
    setText('btnMagnet', 'Магнит, ' + durWord(MAGNET_S));
    setText('magnetNote', 'По желанию. Нужен магнит или связка ключей. Первая треть — не трогать, вторая — поднести магнит, последняя — убрать (страница подскажет).');
    setText('xrNote', 'Сначала нажмите «Включить датчики» вверху. Камера откроется на весь экран. Первые ' + XR_ROOM_S +
      ' с наведите её на комнату или землю, потом ' + (XR_S - XR_ROOM_S) + ' с — на небо, чтобы в кадре было только небо. Опыт закончится сам.');
    setText('btnXr', 'Опыт WebXR, ' + durWord(XR_S));
    setText('holdNote', 'Держит ли AR самого Chrome (ARCore) курс. Сначала «Включить датчики» вверху. Встаньте так, чтобы был ' +
      'виден далёкий предмет — угол дома, мачта, труба, от 300 м. Камера откроется на весь экран с прицелом в центре: ' +
      'наводите прицел на этот предмет и жмите «Отметка» — страница подскажет, что делать между отметками ' +
      '(повороты, рывки, взгляд в небо, просто держать). Стойте на одном месте.');
    if (WEBVIEW) {
      setText('webviewNote', 'Страница открыта во встроенном браузере приложения, а не в Chrome: файл здесь может не сохраниться. ' +
        'Откройте её в Chrome (меню ⋮ → «Открыть в Chrome» или скопируйте адрес в Chrome).');
      $('webviewNote').hidden = false;
    }
    setText('iPage', PAGE_VERSION + ' (формат файла ' + FORMAT_VERSION + ')');
    setText('iSecure', window.isSecureContext ? 'да' : 'нет');
    $('btnStart').addEventListener('click', function () { ensureSensors(); });
    $('btnRest').addEventListener('click', function () { startTest('rest', REST_S); });
    $('btnRecord').addEventListener('click', function () { startTest('record', state.recSeconds); });
    $('btnMagnet').addEventListener('click', function () { startTest('magnet', MAGNET_S); });
    $('btnStop').addEventListener('click', function () {
      if (state.run && !state.run.session) { cancelRun('Замер отменён до начала.'); return; }
      finishRun(false);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-rec]'), function (b) {
      b.addEventListener('click', function () { setRecSeconds(+b.getAttribute('data-rec')); });
    });
    $('btnGeneric').addEventListener('click', checkGeneric);
    $('btnXr').addEventListener('click', runXr);
    $('xrEnd').addEventListener('click', function () {
      // «Закончить» в оверлее WebXR: 'end' сессии запишет, что опыт закончен вручную; сессии ещё нет — отмена
      if (state.xrSession) state.xrSession.end().catch(function () { /* уже закрыта */ });
      else if (state.xrCancel) state.xrCancel();
    });
    $('btnHold').addEventListener('click', runHold);
    Array.prototype.forEach.call(document.querySelectorAll('[data-hold]'), function (b) {
      b.addEventListener('click', function () { if (!state.busy) setHoldSeconds(+b.getAttribute('data-hold')); });
    });
    $('holdMark').addEventListener('pointerdown', holdPress);
    $('holdMark').addEventListener('click', holdPress);
    $('holdUndo').addEventListener('click', holdUndoPress);
    $('holdEnd').addEventListener('click', holdEndPress);
    $('btnSave').addEventListener('click', save);
    window.addEventListener('beforeunload', function (e) {
      // Спросить «уйти со страницы?», если есть несохранённые замеры. Без касания страницы Chrome такой вопрос
      // не показывает и пишет ошибку в консоль — тогда и не просим.
      var touched = !navigator.userActivation || navigator.userActivation.hasBeenActive;
      if (touched && state.unsaved && (state.tests.length || state.generic || state.xr.experiments.length || state.xr.holds.length)) { e.preventDefault(); e.returnValue = ''; }
    });
    setRecSeconds(30);
    setHoldSeconds(state.holdSeconds);
    setButtons();
    renderGeneric();
    renderResults();
    requestAnimationFrame(frameLoop);
    setInterval(function () {
      renderLive();
      tickRun();
      var p = state.frames.perSecond;
      setText('iFps', p.length ? num(p[p.length - 1], 0) : '—');
    }, 200);
    checkXrSupport();
    loadSiteVersion();
    loadDevice();
    renderLive();
  }
  init();
})(typeof window !== 'undefined' ? window : this);
