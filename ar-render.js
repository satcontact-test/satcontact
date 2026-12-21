/**
 * SatContact — Модуль 3: AR-рендерер (WebGL orbit lines + Canvas2D overlay)
 * Единый Real 3D пайплайн для до 30 спутников.
 */
(function () {
  'use strict';

  var DEG = Math.PI / 180;

  /* ====== DOM / контексты ====== */
  var canvasGL, gl;
  var canvas2D, ctx;
  var width = 0, height = 0, dpr = 1;
  var lastFocalPx = 0;              // фокус последнего нарисованного кадра, px холста
  var lastScreenAngle = 0;          // угол экрана последнего кадра (screen.orientation.angle), градусы
  var webglAvailable = false;

  /* ====== AR-палитра: неоновые цвета, alpha=1.0 для контраста на любом фоне ====== */
  var AR_PALETTE = [
    { orbit: 'rgb(180, 255, 0)',   marker: '#b4ff00' },   // неоново-зелёный
    { orbit: 'rgb(255, 0, 200)',   marker: '#ff00c8' },   // фуксия
    { orbit: 'rgb(255, 165, 0)',   marker: '#ffa500' },   // электрик-оранжевый
    { orbit: 'rgb(0, 255, 255)',   marker: '#00ffff' },   // циан
    { orbit: 'rgb(190, 50, 255)',  marker: '#be32ff' },   // неоновый фиолет
    { orbit: 'rgb(255, 255, 0)',   marker: '#ffff00' },   // жёлтый
    { orbit: 'rgb(255, 80, 80)',   marker: '#ff5050' },   // ярко-красный
    { orbit: 'rgb(0, 220, 140)',   marker: '#00dc8c' },   // изумрудный
    { orbit: 'rgb(0, 160, 255)',   marker: '#00a0ff' },   // ярко-голубой
    { orbit: 'rgb(255, 105, 180)', marker: '#ff69b4' }    // ярко-розовый
  ];
  var PALETTE = [];

  /* ====== Константы отрисовки ====== */
  var MARKER_SIZE = 26;
  var HIT_RADIUS = 34;
  var LABEL_FONT = '13px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

  /* ====== Состояние маркеров для hit-test ====== */
  var lastMarkerPositions = [];
  // метка ориентира последнего кадра: { azimuth, elevation, x, y, visible } или null
  var lastLandmark = null;
  var LANDMARK_COLOR = '#ff9100';

  /* ====== Подсказки (задача 5-08): горизонт, стороны света, метка тела калибровки, подписи ====== */
  var LABEL_MARGIN = 4;             // подпись метки не ближе к краю экрана, px
  var LABEL_HALF_H = 8;             // половина высоты строки подписи (шрифт 13 px), px
  var HORIZON_COLOR = 'rgba(255,255,255,0.55)';
  var HORIZON_SHADE = 'rgba(0,0,0,0.45)';
  var HORIZON_TICK_DEG = 10;        // риски горизонта через столько градусов азимута
  var HORIZON_LETTERS = ['С', 'СВ', 'В', 'ЮВ', 'Ю', 'ЮЗ', 'З', 'СЗ'];   // через 45°, от севера по часовой
  var LETTER_FONT_MAIN = 'bold 16px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  var LETTER_FONT_MID = 'bold 12px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  // Метка тела калибровки (Солнце или Луна после калибровки по нему): кольцо с четырьмя рисками снаружи — середина пустая,
  // настоящее тело в кадре не закрывается; вид другой, чем у меток спутников (значок) и ориентира (ромб с чертой).
  var BODY_RING_R = 20;
  var BODY_STYLE = {
    sun: { color: '#ffd54a', label: 'Солнце' },
    moon: { color: '#d6e0ff', label: 'Луна' }
  };
  // Стрелка из прицела (уточнение 2 карточки 5-08, решение владельца 21.12.2026): от круга прицела (радиус 30 px) к спутнику
  // в фокусе — туда, куда повернуть телефон; длина — полная × sin угла между осью камеры и спутником (по оси — точки нет, от
  // 90° и за спиной — полная). Полная — ARROW_MAX_PX, но в этом направлении не дальше, чем стрелка с подписью угла уходит
  // от строк и кнопок поверх холста (params.arrowRects — меряет ar.js) и от края холста; не влезает подпись — стрелка без
  // неё; не влезает и наконечник — стрелки нет. Конец — красный, как у стрелки компаса; за концом — угол до спутника.
  var ARROW_R0_PX = 34;             // начало стрелки — сразу за кругом прицела
  var ARROW_MAX_PX = 64;            // полная длина, px
  var ARROW_BAND_PX = 7;            // полуширина стрелки с обводкой (наконечник — 6 px)
  var ARROW_TEXT_GAP_PX = 16;       // центр подписи угла — на столько за острием
  var ARROW_HEAD_PX = 12;           // длина наконечника
  var ARROW_HEAD_COLOR = '#ff3b30';
  var ARROW_SHAFT_COLOR = 'rgba(255,255,255,0.9)';
  var ARROW_FONT = 'bold 13px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  // подсказки последнего кадра — только для чтения (getHints): горизонт, буквы, риски, метка тела, подписи меток, стрелка
  var lastHints = null;
  var lastLabel = null;             // подпись последней нарисованной метки (drawMarker) или null

  /* ====== WebGL: шейдеры, программа, буферы ====== */
  var glProgram = null;
  var glVBO = null;
  var uOrientation, uFocal, uResolution, uColor, uAlpha, uPixelOffset;
  var aAzEl;
  var MAX_POINTS = 30 * 130;
  var orbitSegments = [];

  /* ==========================================================================
     WebGL Шейдеры (inline)
     ========================================================================== */
  var VERT_SRC = [
    'attribute vec2 a_azEl;',
    'uniform mat3 u_orientation;',
    'uniform float u_focal;',
    'uniform vec2 u_resolution;',
    'uniform vec2 u_pixelOffset;',
    'varying float v_behind;',
    'void main() {',
    '  float az = a_azEl.x * 0.017453292519943295;',
    '  float el = a_azEl.y * 0.017453292519943295;',
    '  float cosEl = cos(el);',
    '  vec3 world = vec3(cosEl * sin(az), cosEl * cos(az), sin(el));',
    '  mat3 R = u_orientation;',
    '  /* R^T row-major в JS → column-major в GLSL = R → dot(R[col_i], world) = (R^T · world)[i] */',
    '  vec3 cam = vec3(dot(R[0], world), dot(R[1], world), dot(R[2], world));',
    '  float cz = -cam.z;',
    '  v_behind = step(cz, 0.01);',
    '  if (cz <= 0.01) {',
    '    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);',
    '    return;',
    '  }',
    '  /* один фокус на обе оси — тот же, что в projectReal3D: метки и линии не расходятся */',
    '  float ndcX = (cam.x / cz) * u_focal / (u_resolution.x * 0.5);',
    '  float ndcY = (cam.y / cz) * u_focal / (u_resolution.y * 0.5);',
    '  gl_Position = vec4(ndcX + u_pixelOffset.x / u_resolution.x * 2.0,',
    '                     ndcY + u_pixelOffset.y / u_resolution.y * 2.0, 0.0, 1.0);',
    '}'
  ].join('\n');

  var FRAG_SRC = [
    'precision mediump float;',
    'uniform vec4 u_color;',
    'uniform float u_alpha;',
    'varying float v_behind;',
    'void main() {',
    '  if (v_behind > 0.5) discard;',
    '  gl_FragColor = vec4(u_color.rgb, u_color.a * u_alpha);',
    '}'
  ].join('\n');

  /* ==========================================================================
     WebGL: инициализация
     ========================================================================== */
  function compileShader(type, src) {
    var shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error('AR Shader error:', gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  function initGL(canvasElement) {
    canvasGL = canvasElement;
    if (!canvasGL) return false;
    try {
      gl = canvasGL.getContext('webgl', { alpha: true, premultipliedAlpha: false, antialias: true })
        || canvasGL.getContext('experimental-webgl', { alpha: true, premultipliedAlpha: false, antialias: true });
    } catch (_) { gl = null; }
    if (!gl) return false;

    var vs = compileShader(gl.VERTEX_SHADER, VERT_SRC);
    var fs = compileShader(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) { gl = null; return false; }

    glProgram = gl.createProgram();
    gl.attachShader(glProgram, vs);
    gl.attachShader(glProgram, fs);
    gl.linkProgram(glProgram);
    if (!gl.getProgramParameter(glProgram, gl.LINK_STATUS)) {
      console.error('AR Program link error:', gl.getProgramInfoLog(glProgram));
      gl = null;
      return false;
    }

    aAzEl = gl.getAttribLocation(glProgram, 'a_azEl');
    uOrientation = gl.getUniformLocation(glProgram, 'u_orientation');
    uFocal = gl.getUniformLocation(glProgram, 'u_focal');
    uResolution = gl.getUniformLocation(glProgram, 'u_resolution');
    uColor = gl.getUniformLocation(glProgram, 'u_color');
    uAlpha = gl.getUniformLocation(glProgram, 'u_alpha');
    uPixelOffset = gl.getUniformLocation(glProgram, 'u_pixelOffset');

    glVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, glVBO);
    gl.bufferData(gl.ARRAY_BUFFER, MAX_POINTS * 2 * 4, gl.DYNAMIC_DRAW);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    return true;
  }

  function destroyGL() {
    if (gl && glVBO) gl.deleteBuffer(glVBO);
    if (gl && glProgram) gl.deleteProgram(glProgram);
    glVBO = null;
    glProgram = null;
    gl = null;
  }

  /* ==========================================================================
     Камера: один фокус в пикселях холста на обе оси (квадратный пиксель)
     ========================================================================== */
  /**
   * Фокус камеры в пикселях холста.
   * fovLongDeg — угол обзора камеры по длинной стороне кадра видеопотока.
   * Видео растянуто на холст с обрезкой (object-fit: cover): масштаб s — больший из двух отношений сторон,
   * длинная сторона потока на экране — её размер, умноженный на s (часть кадра может уйти за край холста).
   * Размер потока ещё неизвестен (0) — кадр считается совпадающим с холстом.
   */
  function computeFocalPx(viewW, viewH, streamW, streamH, fovLongDeg) {
    if (!(streamW > 0 && streamH > 0)) { streamW = viewW; streamH = viewH; }
    var s = Math.max(viewW / streamW, viewH / streamH);
    return (Math.max(streamW, streamH) * s / 2) / Math.tan((fovLongDeg / 2) * DEG);
  }

  /**
   * Угол обзора по длинной стороне кадра потока, градусы, по фокусу focalPx (px холста) — обратный расчёт к
   * computeFocalPx. Фокус в px кадра потока — с viewW = streamW, viewH = streamH.
   */
  function fovLongFromFocalPx(viewW, viewH, streamW, streamH, focalPx) {
    // при угле 90° тангенс половины угла равен 1: фокус равен половине длинной стороны кадра на экране
    var half = computeFocalPx(viewW, viewH, streamW, streamH, 90);
    return 2 * Math.atan(half / focalPx) / DEG;
  }

  /* ==========================================================================
     Фокус камеры по повороту телефона и смещению точки в кадре — чистая функция (без страницы и состояния):
     для самокалибровки угла обзора по видео и гироскопу и для разбора замеров с телефона.
     ========================================================================== */
  /** Остаток модели на паре при фокусе f: [dx, dy] px или null, если точка оказалась за камерой. */
  function focalPairResidual(q, p1, p2, f) {
    // направление на точку в положении 1 (ось камеры — −z устройства), затем в положении 2: Q·v1
    var x = p1[0] / f, y = p1[1] / f;
    var wx = q[0] * x + q[1] * y - q[2];
    var wy = q[3] * x + q[4] * y - q[5];
    var wz = q[6] * x + q[7] * y - q[8];
    var cz = -wz;
    if (!(cz > 0.01)) return null;
    return [f * wx / cz - p2[0], f * wy / cz - p2[1]];
  }

  function focalCost(qs, pairs, f) {
    var c = 0;
    for (var i = 0; i < pairs.length; i++) {
      var r = focalPairResidual(qs[i], pairs[i].p1, pairs[i].p2, f);
      if (!r) return Infinity;
      c += r[0] * r[0] + r[1] * r[1];
    }
    return c;
  }

  /** Вещественные корни a3·u³ + a2·u² + a1·u + a0 = 0. */
  function realCubicRoots(a3, a2, a1, a0) {
    if (!(Math.abs(a3) > 1e-300)) {
      if (!(Math.abs(a2) > 1e-300)) return Math.abs(a1) > 1e-300 ? [-a0 / a1] : [];
      var d = a1 * a1 - 4 * a2 * a0;
      if (d < 0) return [];
      return [(-a1 + Math.sqrt(d)) / (2 * a2), (-a1 - Math.sqrt(d)) / (2 * a2)];
    }
    var a = a2 / a3, b = a1 / a3, c = a0 / a3;
    var p = b - a * a / 3, q = 2 * a * a * a / 27 - a * b / 3 + c;
    var disc = q * q / 4 + p * p * p / 27;
    if (Math.abs(p) < 1e-300) return [Math.cbrt(-q) - a / 3];
    if (disc > 0) {
      var sq = Math.sqrt(disc);
      return [Math.cbrt(-q / 2 + sq) + Math.cbrt(-q / 2 - sq) - a / 3];
    }
    var m = 2 * Math.sqrt(-p / 3);
    var phi = Math.acos(Math.max(-1, Math.min(1, 3 * q / (p * m))));
    return [0, 1, 2].map(function (k) { return m * Math.cos((phi - 2 * Math.PI * k) / 3) - a / 3; });
  }

  /** Минимум остатка золотым сечением на отрезке [x0, x3]: { f, c }. */
  function refineFocal(qs, pairs, x0, x3) {
    var g = (Math.sqrt(5) - 1) / 2;
    var x1 = x3 - g * (x3 - x0), x2 = x0 + g * (x3 - x0);
    var c1 = focalCost(qs, pairs, x1), c2 = focalCost(qs, pairs, x2);
    for (var it = 0; it < 200 && (x3 - x0) > 1e-12 * x3; it++) {
      if (c1 <= c2) { x3 = x2; x2 = x1; c2 = c1; x1 = x3 - g * (x3 - x0); c1 = focalCost(qs, pairs, x1); }
      else { x0 = x1; x1 = x2; c1 = c2; x2 = x0 + g * (x3 - x0); c2 = focalCost(qs, pairs, x2); }
    }
    var f = (x0 + x3) / 2;
    return { f: f, c: focalCost(qs, pairs, f) };
  }

  /**
   * Фокус камеры, px, по парам наблюдений одной далёкой точки до и после поворота телефона.
   * pairs: [{ m1, m2, p1, p2 }]:
   *   m1, m2 — ориентация телефона в двух положениях в соглашении AR: Rᵀ (мир → устройство) построчно, как
   *            orientationMatrix в ar.js; обе — из одной ленты (её ноль курса в поворот не входит);
   *   p1, p2 — место точки на картинке в этих положениях: [x, y] px от центра кадра, x вправо, y вверх
   *            (p1 = [0, 0] — точка была в прицеле).
   * Модель — точечная камера: направление на точку в положении 1 — (x1/f, y1/f, −1), в положении 2 — Q·v1, Q = m2·m1ᵀ,
   * место — f·(vx/−vz, vy/−vz). Фокус — наименьшие квадраты остатка по обеим осям всех пар: если у всех пар
   * p1 = [0, 0], ответ в одну формулу. Иначе у остатка бывает несколько ям, а настоящая — узкая; кандидаты: на каждой
   * оси пары уравнение квадратное по f (α·f² + β·f + γ = 0), минимум суммы их квадратов — корни кубического уравнения
   * (на точных данных среди них есть ответ), плюс ямы мелкой логарифмической сетки; каждый кандидат уточняется золотым
   * сечением по настоящему остатку, берётся наименьший.
   * opts: { minPx, maxPx } — пределы поиска (по умолчанию 30…30000 px).
   * → { focalPx, rmsPx — средний остаток на ось, n — пар } или null (пар нет, точка нигде не сдвинулась, решения нет).
   */
  function estimateFocalPx(pairs, opts) {
    if (!pairs || !pairs.length) return null;
    opts = opts || {};
    var lo = opts.minPx > 0 ? opts.minPx : 30, hi = opts.maxPx > lo ? opts.maxPx : 30000;
    var qs = [], centered = true, sxy = 0, suu = 0;
    for (var i = 0; i < pairs.length; i++) {
      var a = pairs[i].m1, b = pairs[i].m2;
      // Q = m2 · m1ᵀ (построчно)
      var q = new Array(9);
      for (var r = 0; r < 3; r++) {
        for (var c = 0; c < 3; c++) q[r * 3 + c] = b[r * 3] * a[c * 3] + b[r * 3 + 1] * a[c * 3 + 1] + b[r * 3 + 2] * a[c * 3 + 2];
      }
      qs.push(q);
      var p1 = pairs[i].p1, p2 = pairs[i].p2;
      if (p1[0] !== 0 || p1[1] !== 0) centered = false;
      // точка из прицела: v1 = (0, 0, −1), место во втором положении = f·(u, t)
      var cz = q[8];
      if (cz > 0.01) {
        var u = -q[2] / cz, t = -q[5] / cz;
        sxy += p2[0] * u + p2[1] * t;
        suu += u * u + t * t;
      }
    }
    var f;
    if (centered) {
      if (!(suu > 1e-12)) return null;
      f = sxy / suu;
      if (!(f >= lo && f <= hi)) return null;
    } else {
      var cands = [];
      // кандидаты из кубического уравнения (f = S·u: числа одного порядка)
      var S = 1000, A3 = 0, A2 = 0, A1 = 0, A0 = 0;
      for (var j = 0; j < pairs.length; j++) {
        var qj = qs[j], x1 = pairs[j].p1[0], y1 = pairs[j].p1[1], x2 = pairs[j].p2[0], y2 = pairs[j].p2[1];
        var ax = qj[0] * x1 + qj[1] * y1, ay = qj[3] * x1 + qj[4] * y1, az = qj[6] * x1 + qj[7] * y1;
        // w = Q·(x1, y1, −f) = a − f·(q2, q5, q8); x2·(f·q8 − az) = f·(ax − f·q2) — и так же по y
        var axes = [[qj[2], x2 * qj[8] - ax, -x2 * az], [qj[5], y2 * qj[8] - ay, -y2 * az]];
        for (var e = 0; e < 2; e++) {
          var a2 = axes[e][0] * S * S, a1 = axes[e][1] * S, a0 = axes[e][2];
          A3 += 2 * a2 * a2; A2 += 3 * a2 * a1; A1 += a1 * a1 + 2 * a2 * a0; A0 += a1 * a0;
        }
      }
      realCubicRoots(A3, A2, A1, A0).forEach(function (u) {
        var fu = u * S;
        if (fu >= lo && fu <= hi) cands.push([fu * 0.97, fu * 1.03]);
      });
      // и ямы мелкой логарифмической сетки
      var steps = 1200, prev = Infinity, cur = focalCost(qs, pairs, lo), pits = [];
      for (var k = 0; k <= steps; k++) {
        var next = k < steps ? focalCost(qs, pairs, lo * Math.pow(hi / lo, (k + 1) / steps)) : Infinity;
        if (isFinite(cur) && cur <= prev && cur <= next) pits.push({ k: k, c: cur });
        prev = cur; cur = next;
      }
      pits.sort(function (p, q2) { return p.c - q2.c; }).slice(0, 5).forEach(function (p) {
        cands.push([lo * Math.pow(hi / lo, Math.max(0, p.k - 1) / steps), lo * Math.pow(hi / lo, Math.min(steps, p.k + 1) / steps)]);
      });
      var best = null;
      cands.forEach(function (iv) {
        var rf = refineFocal(qs, pairs, Math.max(lo, iv[0]), Math.min(hi, iv[1]));
        if (isFinite(rf.c) && (best === null || rf.c < best.c)) best = rf;
      });
      if (!best) return null;
      f = best.f;
      // точка нигде не сдвинулась — фокус не определён (наклон остатка по фокусу ничтожен)
      var cf = focalCost(qs, pairs, f), cs = focalCost(qs, pairs, f * 1.01);
      if (!(Math.abs(cs - cf) > 1e-12)) return null;
    }
    var cost = focalCost(qs, pairs, f);
    if (!isFinite(cost)) return null;
    return { focalPx: f, rmsPx: Math.sqrt(cost / (2 * pairs.length)), n: pairs.length };
  }

  /* ==========================================================================
     Проекция Real 3D (JS — для Canvas2D маркеров + WebGL fallback)
     ========================================================================== */
  function projectReal3D(satAz, satEl, orientationMatrix, focalPx, w, h) {
    var azR = satAz * DEG;
    var elR = satEl * DEG;
    var cosEl = Math.cos(elR);

    var ex = cosEl * Math.sin(azR);
    var ey = cosEl * Math.cos(azR);
    var ez = Math.sin(elR);

    var m = orientationMatrix;
    /* v_cam = M · v_world, где M = R^T (world→device) хранится row-major в ar.js */
    var dx = m[0] * ex + m[1] * ey + m[2] * ez;
    var dy = m[3] * ex + m[4] * ey + m[5] * ez;
    var dz = m[6] * ex + m[7] * ey + m[8] * ez;

    var cz = -dz;
    if (cz <= 0.01) return { x: 0, y: 0, visible: false };

    var x = w / 2 + (dx / cz) * focalPx;
    var y = h / 2 - (dy / cz) * focalPx;
    var visible = x > -100 && x < w + 100 && y > -100 && y < h + 100;
    return { x: x, y: y, visible: visible };
  }

  /**
   * Матрица экрана по матрице устройства (задача 5-08, Р3.6). Матрица ориентации из ar.js — Rᵀ (мир → устройство)
   * построчно, в осях телефона в его естественном (портретном) положении: события датчиков ориентации идут в этих осях,
   * как бы ни был повёрнут экран. Если телефон повернули боком, браузер поворачивает картинку на angleDeg
   * (screen.orientation.angle: на сколько градусов телефон повёрнут против часовой от естественного положения), и оси
   * экрана — оси телефона, повёрнутые вокруг оси камеры: x экрана = cos·x − sin·y телефона, y экрана = sin·x + cos·y
   * (при 90°: вправо по экрану — к низу телефона, вверх по экрану — к его правому краю). Ось камеры (третья строка) не
   * меняется: курс и высота оси камеры, калибровка и звуковой прицел от угла экрана не зависят. angleDeg = 0 — та же
   * матрица (тот же объект).
   */
  function screenMatrixOf(m, angleDeg) {
    var a = +angleDeg || 0;
    if (!m || a % 360 === 0) return m;
    var c = Math.cos(a * DEG), s = Math.sin(a * DEG);
    var out = new Float64Array(9);
    for (var k = 0; k < 3; k++) {
      out[k] = c * m[k] - s * m[3 + k];
      out[3 + k] = s * m[k] + c * m[3 + k];
      out[6 + k] = m[6 + k];
    }
    return out;
  }

  /**
   * Где точка (az, el) относительно кадра и куда повернуть к ней телефон (задача 5-08) — чистая функция.
   * m — матрица экрана (screenMatrixOf), focalPx — фокус, w × h — холст, px.
   * → { inFrame — центр точки на холсте, x, y — место на холсте (null — точка за камерой), dirDeg — направление
   *     поворота на экране: градусы от «вправо» против часовой стрелки (ось y экрана — вверх); перед камерой это
   *     направление от центра экрана к точке, за спиной — кратчайший поворот оси камеры к точке; в обоих случаях —
   *     составляющая направления на точку поперёк оси камеры в осях экрана (крен и угол экрана в ней уже учтены);
   *     точно по оси или точно за спиной (поперечной составляющей нет) — null; offDeg — угол между осью камеры и
   *     точкой, градусы (0 — точка в прицеле, 180 — точно за спиной) }
   */
  function aimHint(az, el, m, focalPx, w, h) {
    var a = az * DEG, e = el * DEG, ce = Math.cos(e);
    var ex = ce * Math.sin(a), ey = ce * Math.cos(a), ez = Math.sin(e);
    var dx = m[0] * ex + m[1] * ey + m[2] * ez;
    var dy = m[3] * ex + m[4] * ey + m[5] * ez;
    var dz = m[6] * ex + m[7] * ey + m[8] * ez;
    var cz = -dz;
    var out = { inFrame: false, x: null, y: null, dirDeg: null, offDeg: Math.acos(Math.max(-1, Math.min(1, cz))) / DEG };
    if (cz > 0.01) {
      out.x = w / 2 + (dx / cz) * focalPx;
      out.y = h / 2 - (dy / cz) * focalPx;
      out.inFrame = out.x >= 0 && out.x <= w && out.y >= 0 && out.y <= h;
    }
    if (Math.sqrt(dx * dx + dy * dy) > 1e-9) out.dirDeg = Math.atan2(dy, dx) / DEG;
    return out;
  }

  function isOrientationMatrixValid(m) {
    if (!m || m.length < 9) return false;
    var sum = 0;
    for (var i = 0; i < 9; i++) sum += Math.abs(m[i]);
    return sum > 0.01;
  }

  /**
   * Угловое отклонение направления на спутник от оптической оси камеры.
   * Forward в мире = R·(0,0,−1) = −(Row2 of R^T) = −(m6, m7, m8).
   */
  function computeAimingAngularErrorDeg(satAz, satEl, orientationMatrix) {
    if (!isOrientationMatrixValid(orientationMatrix)) return null;
    var azR = satAz * DEG;
    var elR = satEl * DEG;
    var cosEl = Math.cos(elR);
    var ex = cosEl * Math.sin(azR);
    var ey = cosEl * Math.cos(azR);
    var ez = Math.sin(elR);
    var m = orientationMatrix;
    var fx = -m[6];
    var fy = -m[7];
    var fz = -m[8];
    var flen = Math.sqrt(fx * fx + fy * fy + fz * fz);
    if (flen < 1e-6) return null;
    fx /= flen;
    fy /= flen;
    fz /= flen;
    var dot = ex * fx + ey * fy + ez * fz;
    if (dot > 1) dot = 1;
    else if (dot < -1) dot = -1;
    return Math.acos(dot) / DEG;
  }

  /* ==========================================================================
     Обновление VBO из данных траекторий Worker
     ========================================================================== */
  function updateTrajectories(allTrajectories) {
    orbitSegments = [];
    if (!allTrajectories) return;

    var floats = [];
    var offset = 0;
    var ids = Object.keys(allTrajectories);

    for (var i = 0; i < ids.length; i++) {
      var pts = allTrajectories[ids[i]];
      if (!pts || pts.length < 2) continue;
      var count = Math.min(pts.length, 130);
      for (var j = 0; j < count; j++) {
        floats.push(pts[j].az, pts[j].el);
      }
      orbitSegments.push({ noradId: ids[i], offset: offset, count: count });
      offset += count;
    }

    if (webglAvailable && gl && glVBO) {
      var data = new Float32Array(floats);
      gl.bindBuffer(gl.ARRAY_BUFFER, glVBO);
      if (data.length <= MAX_POINTS * 2) {
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
      } else {
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      }
    }
  }

  /* ==========================================================================
     Рисование: иконка спутника (из map-render.js)
     ========================================================================== */
  function drawSatelliteIcon(cx, cy, size, fillColor, strokeColor) {
    var half = size / 2;
    var bw = size * 0.3;
    var bh = size * 0.5;

    ctx.save();
    ctx.translate(cx, cy);

    ctx.fillStyle = fillColor;
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.2;
    ctx.lineJoin = 'round';

    ctx.fillRect(-bw / 2, -bh / 2, bw, bh);
    ctx.strokeRect(-bw / 2, -bh / 2, bw, bh);

    var pw = size * 0.38;
    var ph = size * 0.22;
    ctx.fillRect(-half, -ph / 2, pw, ph);
    ctx.strokeRect(-half, -ph / 2, pw, ph);
    ctx.fillRect(half - pw, -ph / 2, pw, ph);
    ctx.strokeRect(half - pw, -ph / 2, pw, ph);

    ctx.beginPath();
    ctx.arc(0, -bh / 2 - size * 0.12, size * 0.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.restore();
  }

  /* ==========================================================================
     Цвет спутника: место его номера в наборе AR (params.noradIds) → цвет палитры.
     Один и тот же у метки и у линии — сколько бы спутников ни было над горизонтом и в каком бы
     порядке ни пришли линии из Worker. Набор не передан — порядок меток, затем линий.
     ========================================================================== */
  function buildColorIndex(params) {
    var index = {};
    var n = 0;
    var add = function (id) {
      var key = String(id);
      if (!Object.prototype.hasOwnProperty.call(index, key)) index[key] = n++;
    };
    if (Array.isArray(params.noradIds)) {
      params.noradIds.forEach(add);
    } else {
      (params.satellites || []).forEach(function (s) { add(s.noradId); });
      orbitSegments.forEach(function (seg) { add(seg.noradId); });
    }
    return index;
  }

  /** Цвет спутника по номеру или null, если спутника в наборе нет (его линию не рисуем). */
  function paletteFor(colorIndex, noradId) {
    var key = String(noradId);
    if (!Object.prototype.hasOwnProperty.call(colorIndex, key)) return null;
    return PALETTE[colorIndex[key] % PALETTE.length] || PALETTE[0];
  }

  /* ==========================================================================
     Рисование Canvas2D: маркер + подпись (без shadowBlur для glow)
     ========================================================================== */
  /** Подпись метки: долгота по TLE, название, дистанция, возраст набора TLE; в фокусе — долгота и название в скобках. */
  function composeLabel(lon, name, dist, age, isFocused) {
    var label = (lon ? lon + ' ' : '') + name;
    var text = isFocused ? '[' + label + ']' + (dist ? ' (' + dist + ')' : '') : label + (dist ? '  (' + dist + ')' : '');
    if (age) text += '  ' + age;
    return text;
  }

  /**
   * Подпись метки так, чтобы она целиком была на экране (задача 5-08, Р3.12). Справа от значка, как раньше; не влезает
   * справа — слева от значка; не влезает и там — сначала убирается дистанция, потом укорачивается название (многоточие),
   * по ту сторону значка, где места больше. Долгота по TLE и возраст набора TLE не убираются никогда (решения владельца
   * 07.12 и 08.12.2026). Если и так не влезает (значок у середины узкого экрана), подпись сдвигается внутрь экрана, пусть
   * и поверх значка. → { text, x — левый край, y — середина строки, width, cut — 'none' | 'dist' | 'name', side }.
   */
  function fitLabel(sat, x, y, sz, isFocused) {
    ctx.font = LABEL_FONT;
    var lon = sat.lonText || '';
    var name = String(sat.name || sat.noradId);
    var dist = sat.distance ? Math.round(sat.distance) + ' \u043A\u043C' : '';
    var age = sat.ageText || '';
    var gap = sz / 2 + 6;
    var lo = LABEL_MARGIN, hi = width - LABEL_MARGIN;
    var roomR = hi - (x + gap), roomL = (x - gap) - lo;
    var text = composeLabel(lon, name, dist, age, isFocused);
    var tw = ctx.measureText(text).width;
    var out = { text: text, width: tw, cut: 'none', side: 'right', x: x + gap, y: y };
    if (tw > roomR) {
      if (tw <= roomL) {
        out.side = 'left';
        out.x = x - gap - tw;
      } else {
        var room = Math.max(roomR, roomL);
        if (room < 60) room = hi - lo;           // по обе стороны значка тесно — подпись поверх значка
        out.side = roomR >= roomL ? 'right' : 'left';
        if (dist) {
          text = composeLabel(lon, name, '', age, isFocused);
          tw = ctx.measureText(text).width;
          out.cut = 'dist';
        }
        if (tw > room) {
          out.cut = 'name';
          var n = name.length - 1;
          for (; n >= 1; n--) {
            text = composeLabel(lon, name.slice(0, n).replace(/\s+$/, '') + '\u2026', '', age, isFocused);
            tw = ctx.measureText(text).width;
            if (tw <= room) break;
          }
        }
        out.text = text;
        out.width = tw;
        out.x = out.side === 'right' ? x + gap : x - gap - tw;
      }
    }
    // внутрь экрана по ширине и по высоте
    out.x = Math.max(lo, Math.min(out.x, hi - out.width));
    out.y = Math.max(LABEL_MARGIN + LABEL_HALF_H, Math.min(y, height - LABEL_MARGIN - LABEL_HALF_H));
    return out;
  }

  /**
   * Значок спутника и подпись. Подпись — только у метки, чей центр на экране (у значка, ушедшего за край, подписи нет:
   * её нечем было бы привязать); подпись целиком на экране (fitLabel). Подпись — в lastLabel ({ text, x, y, width, cut,
   * side } или null): её берёт drawOverlay для подсказок.
   */
  function drawMarker(x, y, sat, pal, isFocused) {
    var sz = isFocused ? MARKER_SIZE + 4 : MARKER_SIZE;

    drawSatelliteIcon(x, y, sz, pal.marker, 'rgba(255,255,255,0.7)');

    lastLabel = null;
    if (!(x >= 0 && x <= width && y >= 0 && y <= height)) return null;
    var lb = fitLabel(sat, x, y, sz, isFocused);
    lastLabel = lb;

    ctx.font = LABEL_FONT;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.shadowColor = 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = 4;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 1;
    ctx.fillText(lb.text, lb.x, lb.y);
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    return lb;
  }

  /* ==========================================================================
     Горизонт и стороны света (задача 5-08, Р3.2): линия высоты 0°, риски через HORIZON_TICK_DEG азимута, буквы через 45°.
     Строятся той же матрицей экрана и фокусом, что метки: идут за курсом картинки (лентой, что её ведёт, с поправкой
     калибровки), за креном и за поворотом экрана. Горизонт у точечной камеры — прямая: точки экрана (x вправо, y вверх от
     центра), где луч горизонтален: up·(x/f, y/f, −1) = 0, up — «вверх» мира в осях экрана (третий столбец матрицы).
     ========================================================================== */
  function drawHorizon(m, focalPx) {
    var ua = m[2], ub = m[5], uc = m[8];
    var nl = Math.sqrt(ua * ua + ub * ub);
    var out = { line: null, ticks: [], letters: [] };
    if (nl < 1e-6) return out;                 // ось камеры по отвесу: горизонт бесконечно далеко
    // ближайшая к центру точка прямой ua·x + ub·y = f·uc и направление вдоль неё — на холсте (y вниз)
    var px = width / 2 + ua * focalPx * uc / (nl * nl), py = height / 2 - ub * focalPx * uc / (nl * nl);
    var dx = -ub / nl, dy = -ua / nl;
    // отрезок прямой внутри холста: t от и до
    var t0 = -Infinity, t1 = Infinity;
    var clip = function (p, d, lo, hi) {
      if (Math.abs(d) < 1e-12) return p >= lo && p <= hi;
      var a = (lo - p) / d, b = (hi - p) / d;
      if (a > b) { var tmp = a; a = b; b = tmp; }
      t0 = Math.max(t0, a); t1 = Math.min(t1, b);
      return true;
    };
    if (!clip(px, dx, 0, width) || !clip(py, dy, 0, height) || !(t1 > t0)) return out;
    var x1 = px + t0 * dx, y1 = py + t0 * dy, x2 = px + t1 * dx, y2 = py + t1 * dy;
    out.line = { x1: x1, y1: y1, x2: x2, y2: y2 };

    ctx.save();
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = HORIZON_SHADE;
    ctx.stroke();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = HORIZON_COLOR;
    ctx.stroke();

    // нормаль к горизонту на холсте — к небу: вдоль неё up·луч растёт
    var nx = ua / nl, ny = -ub / nl;
    for (var az = 0; az < 360; az += HORIZON_TICK_DEG) {
      if (az % 45 === 0) continue;             // на 0, 90, 180, 270° — буквы
      var p = aimHint(az, 0, m, focalPx, width, height);
      if (!p.inFrame) continue;
      var len = az % 30 === 0 ? 6 : 3.5;
      ctx.beginPath();
      ctx.moveTo(p.x - nx * len, p.y - ny * len);
      ctx.lineTo(p.x + nx * len, p.y + ny * len);
      ctx.lineWidth = 3;
      ctx.strokeStyle = HORIZON_SHADE;
      ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = HORIZON_COLOR;
      ctx.stroke();
      out.ticks.push({ az: az, x: p.x, y: p.y });
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (var i = 0; i < 8; i++) {
      var q = aimHint(i * 45, 0, m, focalPx, width, height);
      if (!q.inFrame) continue;
      var main = i % 2 === 0;
      // тёмный кружок под буквой — линия горизонта под ней прерывается
      ctx.beginPath();
      ctx.arc(q.x, q.y, main ? 11 : 9, 0, 2 * Math.PI);
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.fill();
      ctx.font = main ? LETTER_FONT_MAIN : LETTER_FONT_MID;
      ctx.fillStyle = main ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.8)';
      ctx.fillText(HORIZON_LETTERS[i], q.x, q.y);
      out.letters.push({ text: HORIZON_LETTERS[i], az: i * 45, x: q.x, y: q.y });
    }
    ctx.restore();
    return out;
  }

  /** Прямоугольник [l, t, r, b] задевает строку или кнопку rects или выходит за холст (с полем LABEL_MARGIN). */
  function boxBlocked(l, t, r, b, rects) {
    if (l < LABEL_MARGIN || t < LABEL_MARGIN || r > width - LABEL_MARGIN || b > height - LABEL_MARGIN) return true;
    for (var i = 0; i < rects.length; i++) {
      var q = rects[i];
      if (l < q.r && q.l < r && t < q.b && q.t < b) return true;
    }
    return false;
  }

  /**
   * Полная длина стрелки в направлении (ux, uy) (холст, y вниз), px: наибольшая L от 0 до ARROW_MAX_PX (шаг 2 px), при
   * которой стрелка от ARROW_R0_PX до ARROW_R0_PX + L (полоса ±ARROW_BAND_PX) и — если text — подпись угла шириной tw (и
   * вторая строка шириной nw) за острием не задевают rects и не выходят за холст; и так для каждой меньшей длины (стрелка
   * короче — подпись ближе к прицелу). → L или −1 (не влезает даже при L = 0).
   */
  function arrowFit(ux, uy, tw, nw, rects, text) {
    var cx = width / 2, cy = height / 2, full = -1;
    var halfW = Math.max(tw, nw || 0) / 2 + 2;
    for (var L = 0; L <= ARROW_MAX_PX; L += 2) {
      var ok = true;
      for (var d = ARROW_R0_PX; ok && d <= ARROW_R0_PX + L + 0.001; d += 4) {
        var x = cx + ux * d, y = cy + uy * d;
        if (boxBlocked(x - ARROW_BAND_PX, y - ARROW_BAND_PX, x + ARROW_BAND_PX, y + ARROW_BAND_PX, rects)) ok = false;
      }
      if (ok) {
        var xe = cx + ux * (ARROW_R0_PX + L), ye = cy + uy * (ARROW_R0_PX + L);
        if (boxBlocked(xe - ARROW_BAND_PX, ye - ARROW_BAND_PX, xe + ARROW_BAND_PX, ye + ARROW_BAND_PX, rects)) ok = false;
      }
      if (ok && text) {
        var tx = cx + ux * (ARROW_R0_PX + L + ARROW_TEXT_GAP_PX), ty = cy + uy * (ARROW_R0_PX + L + ARROW_TEXT_GAP_PX);
        if (boxBlocked(tx - halfW, ty - 9, tx + halfW, ty + 9 + (nw ? 16 : 0), rects)) ok = false;
      }
      if (!ok) break;
      full = L;
    }
    return full;
  }

  /**
   * Стрелка из прицела к точке (уточнение 2 карточки 5-08). h — aimHint точки: направление dirDeg (составляющая
   * направления на точку поперёк оси камеры в осях экрана — крен и поворот экрана в ней учтены; за спиной — кратчайший
   * поворот), угол offDeg. Длина — full × sin(offDeg), от 90° — full; full — arrowFit в этом направлении (строки и кнопки
   * rects не задевать); короче 2 px (точка почти по оси) — не рисуется. name — подпись второй строкой (стрелка к ближайшему
   * спутнику в обзоре). → { dirDeg, offDeg, len, full, fit: 'text' | 'no-text' | 'none', x0, y0, x1, y1, text, name } —
   * x0, y0 — начало стрелки, x1, y1 — её конец (острие), px холста; fit: 'no-text' — подпись не влезла, 'none' — не влезла
   * и сама стрелка.
   */
  function drawAimArrow(h, rects, name) {
    var ux = h.dirDeg == null ? 0 : Math.cos(h.dirDeg * DEG), uy = h.dirDeg == null ? 0 : -Math.sin(h.dirDeg * DEG);   // холст: y вниз
    var label = Math.round(h.offDeg) + '°';
    ctx.font = ARROW_FONT;
    var tw = ctx.measureText(label).width;
    ctx.font = LABEL_FONT;
    var nw = name ? ctx.measureText(name).width : 0;
    rects = rects || [];
    var fit = 'text';
    // полная длина не короче наконечника: короче — направление глазом не прочесть (замер «AR на ПК»: в низком окне со
    // строками предупреждений стрелка с подписью влезала только в 2 px)
    var full = arrowFit(ux, uy, tw, nw, rects, true);
    if (full < ARROW_HEAD_PX) { fit = 'no-text'; full = arrowFit(ux, uy, 0, 0, rects, false); }
    if (fit === 'no-text' && full < ARROW_HEAD_PX) fit = 'none';
    var s = h.offDeg >= 90 ? 1 : Math.sin(h.offDeg * DEG);
    var len = Math.max(0, full) * s;
    var out = { dirDeg: h.dirDeg, offDeg: h.offDeg, len: len, full: full, fit: fit, x0: null, y0: null, x1: null, y1: null,
      text: null, name: name || null };
    if (h.dirDeg == null || len < 2 || fit === 'none') { out.len = 0; return out; }
    var cx = width / 2, cy = height / 2;
    var x0 = cx + ux * ARROW_R0_PX, y0 = cy + uy * ARROW_R0_PX;
    var x1 = cx + ux * (ARROW_R0_PX + len), y1 = cy + uy * (ARROW_R0_PX + len);
    var hl = Math.min(ARROW_HEAD_PX, len), hw = 6;
    var bx = x1 - ux * hl, by = y1 - uy * hl;            // основание наконечника
    var px = -uy, py = ux;                                 // поперёк стрелки
    out.x0 = x0; out.y0 = y0; out.x1 = x1; out.y1 = y1;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // древко (если наконечник короче всей стрелки)
    if (len > hl + 0.5) {
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(bx, by);
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.stroke();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = ARROW_SHAFT_COLOR;
      ctx.stroke();
    }
    // наконечник — красный
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(bx + px * hw, by + py * hw);
    ctx.lineTo(bx - px * hw, by - py * hw);
    ctx.lineTo(x1, y1);
    ctx.fillStyle = ARROW_HEAD_COLOR;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.stroke();
    if (fit !== 'text') { ctx.restore(); return out; }
    // угол до точки — за концом стрелки (внутри холста)
    out.text = label;
    ctx.font = ARROW_FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.shadowColor = 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = 4;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 1;
    var tx = x1 + ux * ARROW_TEXT_GAP_PX, ty = y1 + uy * ARROW_TEXT_GAP_PX;
    tx = Math.max(LABEL_MARGIN + tw / 2, Math.min(tx, width - LABEL_MARGIN - tw / 2));
    ty = Math.max(LABEL_MARGIN + LABEL_HALF_H, Math.min(ty, height - LABEL_MARGIN - LABEL_HALF_H));
    ctx.fillText(out.text, tx, ty);
    out.textX = tx; out.textY = ty;
    if (name) {
      ctx.font = LABEL_FONT;
      var nw = ctx.measureText(name).width;
      var nx = Math.max(LABEL_MARGIN + nw / 2, Math.min(tx, width - LABEL_MARGIN - nw / 2));
      ctx.fillText(name, nx, Math.min(ty + 16, height - LABEL_MARGIN - LABEL_HALF_H));
    }
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.restore();
    return out;
  }

  /* ==========================================================================
     Метка тела калибровки (задача 5-08, Р3.3): после калибровки по Солнцу или Луне — где это тело по картинке AR.
     Кольцо радиусом BODY_RING_R и четыре риски снаружи; середина пустая — настоящее тело в кадре видно. Если тело в кадре
     не в кольце — картинка ушла: столько и ошибается AR.
     ========================================================================== */
  function drawBodyMarker(x, y, id) {
    var st = BODY_STYLE[id] || BODY_STYLE.sun;
    var r = BODY_RING_R;
    ctx.save();
    ctx.lineCap = 'round';
    var pass = function (lw, color) {
      ctx.lineWidth = lw;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 2 * Math.PI);
      ctx.stroke();
      for (var k = 0; k < 4; k++) {
        var a = (45 + 90 * k) * DEG;
        ctx.beginPath();
        ctx.moveTo(x + Math.cos(a) * (r + 3), y + Math.sin(a) * (r + 3));
        ctx.lineTo(x + Math.cos(a) * (r + 10), y + Math.sin(a) * (r + 10));
        ctx.stroke();
      }
    };
    pass(4, 'rgba(0,0,0,0.6)');
    pass(2, st.color);
    ctx.font = LABEL_FONT;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = st.color;
    ctx.shadowColor = 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = 4;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 1;
    var tw = ctx.measureText(st.label).width;
    var lx = Math.max(LABEL_MARGIN, Math.min(x + r + 8, width - LABEL_MARGIN - tw));
    ctx.fillText(st.label, lx, Math.max(LABEL_MARGIN + LABEL_HALF_H, y - r - 6));
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.restore();
  }

  /* ==========================================================================
     Метка ориентира (после калибровки по нему): ромб в точке и вертикальная черта — по ней видно, совпал ли
     азимут метки с предметом; высота метки — где был прицел при «Зафиксировать».
     ========================================================================== */
  function drawLandmarkMarker(x, y, label) {
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y - 34);
    ctx.lineTo(x, y - 10);
    ctx.moveTo(x, y + 10);
    ctx.lineTo(x, y + 34);
    ctx.moveTo(x, y - 8);
    ctx.lineTo(x + 8, y);
    ctx.lineTo(x, y + 8);
    ctx.lineTo(x - 8, y);
    ctx.lineTo(x, y - 8);
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = LANDMARK_COLOR;
    ctx.stroke();
    if (label) {
      ctx.font = LABEL_FONT;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = LANDMARK_COLOR;
      ctx.shadowColor = 'rgba(0,0,0,0.9)';
      ctx.shadowBlur = 4;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 1;
      ctx.fillText(label, x + 12, y - 22);
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
    }
    ctx.restore();
  }

  /* ==========================================================================
     Canvas2D fallback: orbit lines (when WebGL unavailable)
     ========================================================================== */
  function drawOrbitLineFallback(points, orientationMatrix, focalPx, color) {
    if (!points || points.length < 2) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.globalAlpha = 1.0;

    ctx.beginPath();
    var started = false;
    for (var i = 0; i < points.length; i++) {
      var p = projectReal3D(points[i].az, points[i].el, orientationMatrix, focalPx, width, height);
      if (!p.visible) { started = false; continue; }
      if (!started) { ctx.moveTo(p.x, p.y); started = true; }
      else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  /* ==========================================================================
     WebGL: отрисовка орбитных линий
     ========================================================================== */
  function drawGLOrbits(params, focalPx, colorIndex) {
    if (!gl || !glProgram) return;

    var om = params.orientationMatrix;
    if (!isOrientationMatrixValid(om)) return;

    gl.viewport(0, 0, canvasGL.width, canvasGL.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(glProgram);

    gl.uniformMatrix3fv(uOrientation, false, new Float32Array([
      om[0], om[1], om[2],
      om[3], om[4], om[5],
      om[6], om[7], om[8]
    ]));

    gl.uniform1f(uFocal, focalPx);
    gl.uniform2f(uResolution, width, height);

    gl.bindBuffer(gl.ARRAY_BUFFER, glVBO);
    gl.enableVertexAttribArray(aAzEl);
    gl.vertexAttribPointer(aAzEl, 2, gl.FLOAT, false, 0, 0);

    var focusedId = params.focusedId;
    var isFocusMode = params.mode === 'focus' && focusedId;

    var OUTLINE_OFFSETS = [
      [-1, 0], [1, 0], [0, -1], [0, 1],
      [-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7]
    ];

    for (var i = 0; i < orbitSegments.length; i++) {
      var seg = orbitSegments[i];
      if (isFocusMode && seg.noradId !== focusedId) continue;

      var pal = paletteFor(colorIndex, seg.noradId);
      if (!pal) continue;           // линия спутника, которого уже нет в наборе (до прихода новых линий)
      var rgb = parseColor(pal.orbit);

      gl.lineWidth(1);
      gl.uniform1f(uAlpha, 1.0);

      for (var k = 0; k < OUTLINE_OFFSETS.length; k++) {
        gl.uniform2f(uPixelOffset, OUTLINE_OFFSETS[k][0], OUTLINE_OFFSETS[k][1]);
        gl.uniform4f(uColor, 0, 0, 0, 0.6);
        gl.drawArrays(gl.LINE_STRIP, seg.offset, seg.count);
      }

      gl.uniform2f(uPixelOffset, 0, 0);
      gl.uniform4f(uColor, rgb[0], rgb[1], rgb[2], 1.0);
      gl.drawArrays(gl.LINE_STRIP, seg.offset, seg.count);
    }

    gl.disableVertexAttribArray(aAzEl);
  }

  var colorCache = {};
  function parseColor(rgbaStr) {
    if (colorCache[rgbaStr]) return colorCache[rgbaStr];
    var m = rgbaStr.match(/[\d.]+/g);
    if (!m || m.length < 3) return [1, 1, 1];
    var result = [parseFloat(m[0]) / 255, parseFloat(m[1]) / 255, parseFloat(m[2]) / 255];
    colorCache[rgbaStr] = result;
    return result;
  }

  /* ==========================================================================
     Canvas2D overlay: маркеры + подписи
     ========================================================================== */
  function drawOverlay(params, focalPx, colorIndex) {
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    lastLandmark = null;

    var sats = params.satellites || [];
    var om = params.orientationMatrix;
    var focusedId = params.focusedId;
    var isFocusMode = params.mode === 'focus' && focusedId;
    var hasMatrix = isOrientationMatrixValid(om);

    if (!hasMatrix) return;

    lastMarkerPositions = [];
    var hints = { screenAngle: params.screenAngle || 0, horizon: null, ticks: [], letters: [], body: null, labels: [],
      arrow: null };
    lastHints = hints;

    // 5-08: горизонт и стороны света — под метками и линиями
    var hz = drawHorizon(om, focalPx);
    hints.horizon = hz.line;
    hints.ticks = hz.ticks;
    hints.letters = hz.letters;

    // In fallback mode (no WebGL), draw orbit lines on Canvas2D
    if (!webglAvailable) {
      var allTrajs = params.allTrajectories || {};
      var ids = Object.keys(allTrajs);
      for (var t = 0; t < ids.length; t++) {
        if (isFocusMode && ids[t] !== focusedId) continue;
        var linePal = paletteFor(colorIndex, ids[t]);
        if (!linePal) continue;
        drawOrbitLineFallback(allTrajs[ids[t]], om, focalPx, linePal.orbit);
      }
    }

    // 5-08 (уточнение 2): стрелка из прицела — под метками. В фокусе — к спутнику в фокусе, если он над горизонтом (в
    // наборе кадра; под горизонтом стрелки нет — строка восхода в ar.js). В обзоре — к ближайшему спутнику над горизонтом
    // с его именем, только когда в кадре нет ни одной метки (центр метки на холсте).
    var aimFor = null, aimName = null, aimId = null;
    if (isFocusMode) {
      for (var fi = 0; fi < sats.length; fi++) {
        if (sats[fi].noradId === focusedId) { aimFor = aimHint(sats[fi].azimuth, sats[fi].elevation, om, focalPx, width, height); aimId = focusedId; break; }
      }
    } else if (sats.length) {
      var best = null, anyIn = false;
      for (var ni = 0; ni < sats.length; ni++) {
        var hh = aimHint(sats[ni].azimuth, sats[ni].elevation, om, focalPx, width, height);
        if (hh.inFrame) { anyIn = true; break; }
        if (!best || hh.offDeg < best.h.offDeg) best = { h: hh, sat: sats[ni] };
      }
      if (!anyIn && best) {
        aimFor = best.h;
        aimId = best.sat.noradId;
        var nm = String(best.sat.name || best.sat.noradId);
        aimName = nm.length > 16 ? nm.slice(0, 15).replace(/\s+$/, '') + '\u2026' : nm;
      }
    }
    if (aimFor) {
      hints.arrow = drawAimArrow(aimFor, params.arrowRects, aimName);
      hints.arrow.noradId = aimId;
      hints.arrow.mode = isFocusMode ? 'focus' : 'nearest';
      hints.arrow.inFrame = aimFor.inFrame;
    }

    for (var i = 0; i < sats.length; i++) {
      var sat = sats[i];
      if (isFocusMode && sat.noradId !== focusedId) continue;

      var sp = projectReal3D(sat.azimuth, sat.elevation, om, focalPx, width, height);
      if (sp.visible) {
        var isFocused = (sat.noradId === focusedId);
        drawMarker(sp.x, sp.y, sat, paletteFor(colorIndex, sat.noradId) || PALETTE[0], isFocused);
        lastMarkerPositions.push({ noradId: sat.noradId, x: sp.x, y: sp.y });
        var lb = lastLabel;           // подпись этой метки (drawMarker) или null
        if (lb) hints.labels.push({ noradId: sat.noradId, text: lb.text, x: lb.x, y: lb.y, width: lb.width, cut: lb.cut, side: lb.side });
      }
    }

    // 5-08: метка тела калибровки — Солнце или Луна после калибровки по нему (та же проекция, что у меток)
    var cb = params.calibBody;
    if (cb && isFinite(cb.azimuth) && isFinite(cb.elevation)) {
      var bp = projectReal3D(cb.azimuth, cb.elevation, om, focalPx, width, height);
      hints.body = { id: cb.id, azimuth: cb.azimuth, elevation: cb.elevation, x: bp.x, y: bp.y, visible: bp.visible };
      if (bp.visible) drawBodyMarker(bp.x, bp.y, cb.id);
    }

    // Метка ориентира — та же проекция, что у меток спутников (и в обзоре, и в фокусе)
    var lm = params.landmark;
    if (lm && isFinite(lm.azimuth) && isFinite(lm.elevation)) {
      var lp = projectReal3D(lm.azimuth, lm.elevation, om, focalPx, width, height);
      lastLandmark = { azimuth: lm.azimuth, elevation: lm.elevation, x: lp.x, y: lp.y, visible: lp.visible };
      if (lp.visible) drawLandmarkMarker(lp.x, lp.y, lm.label);
    }
  }

  /* ==========================================================================
     Hit-test
     ========================================================================== */
  function hitTest(x, y) {
    for (var i = 0; i < lastMarkerPositions.length; i++) {
      var m = lastMarkerPositions[i];
      var dx = x - m.x;
      var dy = y - m.y;
      if (dx * dx + dy * dy < HIT_RADIUS * HIT_RADIUS) {
        return m.noradId;
      }
    }
    return null;
  }

  /* ==========================================================================
     Resize
     ========================================================================== */
  function onResize() {
    dpr = window.devicePixelRatio || 1;

    if (canvas2D) {
      var rect2d = canvas2D.getBoundingClientRect();
      width = rect2d.width;
      height = rect2d.height;
      canvas2D.width = width * dpr;
      canvas2D.height = height * dpr;
      if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    if (canvasGL) {
      var rectGL = canvasGL.getBoundingClientRect();
      canvasGL.width = rectGL.width * dpr;
      canvasGL.height = rectGL.height * dpr;
    }
  }

  /* ==========================================================================
     Public API
     ========================================================================== */
  function init(canvasGLEl, canvas2DEl) {
    canvas2D = canvas2DEl;
    if (canvas2D) {
      ctx = canvas2D.getContext('2d');
    }

    PALETTE = AR_PALETTE;

    webglAvailable = initGL(canvasGLEl);
    if (!webglAvailable) {
      console.warn('ar-render: WebGL unavailable, using Canvas2D fallback for orbit lines');
    }

    onResize();
    window.addEventListener('resize', onResize);
  }

  function destroy() {
    window.removeEventListener('resize', onResize);
    lastMarkerPositions = [];
    lastLandmark = null;
    lastHints = null;
    orbitSegments = [];
    lastFocalPx = 0;
    lastScreenAngle = 0;
    destroyGL();
    canvas2D = null;
    ctx = null;
    canvasGL = null;
  }

  function draw(params) {
    if (!params) return;

    // Фокус считается заново в каждом кадре — по нынешним размерам холста и видеопотока:
    // смена размера окна или потока сразу попадает и в метки, и в линии.
    // zoom — во сколько раз картинка сейчас крупнее обычной (лупа: зум камеры × увеличение на экране): фокус × zoom.
    var zoom = params.zoom > 0 && isFinite(params.zoom) ? params.zoom : 1;
    var focalPx = computeFocalPx(width, height, params.streamWidth, params.streamHeight, params.fovLongDeg) * zoom;
    if (!(focalPx > 0) || !isFinite(focalPx)) return;
    lastFocalPx = focalPx;

    // 5-08 (Р3.6): экран повёрнут (телефон боком) — метки, линии и подсказки рисуются в осях экрана. screenAngle —
    // screen.orientation.angle, его читает ar.js в каждом кадре; 0 — та же матрица, что прежде.
    var angle = isFinite(params.screenAngle) ? +params.screenAngle : 0;
    lastScreenAngle = angle;
    var sm = screenMatrixOf(params.orientationMatrix, angle);
    if (sm !== params.orientationMatrix) params = Object.assign({}, params, { orientationMatrix: sm });

    var colorIndex = buildColorIndex(params);
    if (webglAvailable) {
      drawGLOrbits(params, focalPx, colorIndex);
    }
    drawOverlay(params, focalPx, colorIndex);
  }

  function clear() {
    if (gl) {
      gl.viewport(0, 0, canvasGL.width, canvasGL.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    if (ctx) {
      ctx.clearRect(0, 0, width, height);
    }
    lastMarkerPositions = [];
    lastLandmark = null;
    lastHints = null;
  }

  window.SatContactArRender = {
    init: init,
    destroy: destroy,
    draw: draw,
    clear: clear,
    hitTest: hitTest,
    updateTrajectories: updateTrajectories,
    computeAimingAngularErrorDeg: computeAimingAngularErrorDeg,
    // только для чтения: размер холста и фокус последнего кадра (px холста); 5-08 — угол экрана этого кадра (градусы)
    getView: function () { return { width: width, height: height, focalPx: lastFocalPx, screenAngle: lastScreenAngle }; },
    // только для чтения (задача 5-08): подсказки последнего кадра — { screenAngle, horizon: { x1, y1, x2, y2 } | null,
    // ticks: [{ az, x, y }], letters: [{ text, az, x, y }], body: { id, azimuth, elevation, x, y, visible } | null,
    // labels: [{ noradId, text, x, y, width, cut, side }], arrow: стрелка из прицела { mode: 'focus' | 'nearest', noradId,
    // dirDeg, offDeg, len, full, fit, x0, y0, x1, y1, text, textX, textY, name, inFrame } | null } в px холста (x подписи — левый
    // край) или null
    getHints: function () { return lastHints ? JSON.parse(JSON.stringify(lastHints)) : null; },
    // только для чтения: метки последнего кадра — [{ noradId, x, y }] в px холста
    getMarkers: function () {
      return lastMarkerPositions.map(function (m) { return { noradId: m.noradId, x: m.x, y: m.y }; });
    },
    // только для чтения: метка ориентира последнего кадра — { azimuth, elevation, x, y, visible } в px холста или null
    getLandmark: function () { return lastLandmark ? Object.assign({}, lastLandmark) : null; },
    // чистые функции модели камеры (без состояния): фокус в px холста — та же формула, что у меток и линий; угол по
    // фокусу; фокус по повороту телефона и смещению точки в кадре (для самокалибровки угла и разбора замеров)
    computeFocalPx: computeFocalPx,
    fovLongFromFocalPx: fovLongFromFocalPx,
    estimateFocalPx: estimateFocalPx,
    // 5-08, чистые функции: матрица экрана по матрице устройства и углу экрана; где точка относительно кадра и куда к ней
    // повернуть телефон (для подсказок и панели калибровки)
    screenMatrixOf: screenMatrixOf,
    aimHint: aimHint
  };
})();
