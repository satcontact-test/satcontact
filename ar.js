/**
 * SatContact — Модуль 3: AR-трекер (Оркестратор)
 * Камера, сенсоры: компасный режим (DeviceOrientation + WMM),
 * координаты из SatContactGps, калибровка по Солнцу, Луне и ориентиру на карте, аудио-прицел.
 */
(function () {
  'use strict';

  /* ====== Константы ====== */
  const DEG = Math.PI / 180;
  const RAD = 180 / Math.PI;
  const SLOW_LOOP_MS = 1000;
  const AUDIO_MIN_HZ = 20;
  const AUDIO_MAX_HZ = 900;
  const AUDIO_MAX_OFFSET_DEG = 90;
  // Угол обзора камеры по длинной стороне кадра, пока настоящий неизвестен: середина между камерами
  // с фокусом 24 и 28 мм в пересчёте (71,6° и 63,4°). Фокус в пикселях считает ar-render.js (computeFocalPx).
  const DEFAULT_FOV_LONG_DEG = 67.5;
  // Угол обзора, известный для камеры (источник — поле source: заводские данные телефона и т. п.), хранится в
  // браузере телефона отдельно от версий сайта, в двух копиях (раздел «Угол обзора камеры» ниже). Ключ камеры — её
  // метка и размер кадра потока (длинная × короткая сторона). Нет записи — DEFAULT_FOV_LONG_DEG.
  const FOV_STORE_KEY = 'satcontact_ar_fov';          // localStorage: постоянный, без версии сайта
  const FOV_STORE_FORMAT = 1;                         // версия формата записи (не сайта)
  const FOV_IDB_NAME = 'satcontact-camera';           // своя база IndexedDB (не база плиток карты)
  const FOV_IDB_STORE = 'fov';
  const FOV_IDB_RECORD = 'cameras';
  const FOV_MIN_DEG = 30;               // угол вне этих пределов — ошибка: не записывается и не читается
  const FOV_MAX_DEG = 130;
  // Камера. Chrome на Android по facingMode 'environment' открывает заднюю камеру с наибольшим номером (так он строит
  // список камер), а главная задняя по правилам Android — с наименьшим (CDD 2.2.7.2: «primary rear-facing camera is the
  // rear-facing camera with the lowest camera ID»). Номер — в метке камеры: «camera N, facing back» (Chrome; до 2025 года
  // «camera2 N, …»), «Camera N, Facing back, Orientation 90» (Firefox). Метки другого вида — выбор не трогается.
  const BACK_CAMERA_LABEL_RE = /^camera2?\s*(\d+),\s*facing back(?:,\s*orientation\s*\d+)?$/i;
  const CAMERA_STORE_KEY = 'satcontact_ar_camera';   // главная задняя камера прошлого входа: { deviceId, label }
  // Лупа — в панели калибровки и после «Зафиксировать», при показе спутников (5-24): ступени увеличения. Зум самой камеры —
  // не больше CAMERA_ZOOM_MAX (на Samsung с 3× телефон может переключить объектив, и центр кадра сдвинется), остальное —
  // увеличение картинки на экране вокруг центра.
  const MAGNIFIER_STEPS = [1, 2, 4];
  const CAMERA_ZOOM_MAX = 2;
  // Данные помощника «Камера SatContact» (задача 5-15; договор — android-helper/FORMAT.md, версия 1): помощник для Android
  // открывает сайт адресом с «#satcam=v1.<данные>.<CRC-32>»; по ним считается настоящий угол обзора камеры (раздел «Данные
  // помощника» ниже).
  const SATCAM_KEY = 'satcam';
  const SATCAM_VERSION = 1;
  const SATCAM_MAX_URL = 8000;                        // предел длины адреса с данными (FORMAT.md §2)
  const SATCAM_MIN_SCORE = 0.6;                       // с такой меры сходства картинок угол по картинке берётся (§4.6)
  const SATCAM_RATIO_TOL = 0.01;                      // «то же отношение сторон» потока и контрольного кадра — до 1 % (§4.3)
  const SATCAM_STORE_KEY = 'satcontact_ar_satcam';    // localStorage: принятые данные; постоянный ключ без версии сайта
  const SATCAM_STORE_FORMAT = 1;                      // версия формата записи (не сайта и не передачи)
  const SATCAM_EVENTS_MAX = 20;                       // столько последних событий приёма хранится для журнала
  const SATCAM_MAX_CAMS = 16;                         // пределы чужого ввода: камер, вариантов угла у камеры, знаков в строке
  const SATCAM_MAX_VARIANTS = 24;
  const SATCAM_TEXT_MAX = 40;
  const SATCAM_NOTICE_MS = 15000;                     // полоса «данные приняты / не приняты» вне AR гаснет сама
  const SATCAM_FACING = { b: 'back', f: 'front', e: 'external' };
  const SATCAM_LABEL_RE = /^camera (\d+), facing (back|front|external)(, infrared)?$/;   // метка камеры Chrome 158
  const SATCAM_BY_WORDS = { img: 'по сравнению картинок', cr: 'по ответу камеры', vs0: 'по ответу камеры, картинкой не проверен' };
  // Ссылка на помощника — только на Android и только со страниц этих двух сайтов: другой адрес возврата помощник не примет
  // (android-helper, ReturnOrigin.kt). Помощника на телефоне нет — Chrome откроет страницу сайта о нём.
  const SATCAM_ORIGINS = ['https://astropapa-prog.github.io', 'https://satcontact-test.github.io'];
  const SATCAM_PACKAGE = 'io.github.astropapa_prog.satcam';
  const SATCAM_HELPER_PAGE = '/satcontact/camera-helper.html';
  // Карточка угла камеры (layoutFovCard), px холста: её верх без верхней строки фокуса, зазор до соседей, отступ от краёв,
  // зона прицела вокруг центра и черта прицела ориентира над центром, наименьшая ширина, сколько строк текста видно сразу;
  // окно не выше FOV_CARD_LOW_PX — телефон боком (как @media (max-height: 520px)). Ниже карточки: в высоком окне — кнопки
  // правой панели, в низком — панель калибровки и строки HUD.
  const FOV_CARD_TOP_PX = 52;
  const FOV_CARD_GAP_PX = 6;
  const FOV_CARD_SIDE_PX = 12;
  const FOV_CARD_AIM_PX = 52;
  const FOV_CARD_BAR_PX = 108;
  const FOV_CARD_MIN_W_PX = 140;
  const FOV_CARD_LINES = 2;
  const FOV_CARD_LOW_PX = 520;
  const FOV_CARD_RIGHT_IDS = ['arRecalibBtn', 'arZoomBtn', 'arSoundToggle'];
  const FOV_CARD_BELOW_IDS = ['arCalibPanel', 'arGpsStatusRow', 'arHoldRow', 'arJerkWarn', 'arHoldWarn', 'arDriftRow', 'arTelemetryRow'];
  const CELESTIAL_ELEVATION_THRESHOLD = 1;
  const CELESTIAL_AVAILABILITY_INTERVAL_MS = 10000;
  const ABSOLUTE_FEED_WAIT_MS = 3000;   // сколько ждать углов от ленты с компасом, прежде чем взять обычную
  const SENSOR_SILENCE_MS = 8000;       // столько без единого события — и человеку говорится, что датчики молчат
  // Строка расхождения лент после калибровки (Р2.7): курс оси камеры по ленте с компасом и по ленте без компаса, каждый
  // со своей поправкой с того же нажатия, разошлись. Порог — по замерам 5-20: без поломок расхождение до ~1,25°
  // (лента без компаса после поворотов ±30–40° — до 0,48°, огрубление двух лент — до 0,54°, крен 10° — 0,13°);
  // компас даёт больше (POCO 0,45° на градус крена, рывки Samsung ~6°, магнит 5°). Сверяется только у почти неподвижного
  // телефона: при повороте события двух лент приходят в разные моменты.
  const HOLD_WARN_ON_DEG = 2;           // показать строку
  const HOLD_WARN_OFF_DEG = 1;          // снять строку
  const HOLD_STILL_DEG = 1;             // «почти неподвижен»: ось камеры (по ленте без компаса) сдвинулась меньше чем на 1°
  const HOLD_SAMPLE_MS = 800;           // … между двумя сверками не чаще, чем через столько (такт slowLoop — 1 с)
  // Защита от рывков (задача 5-21). После «Зафиксировать» AR следит за скоростью поворота телефона: после резкого
  // поворота лента без компаса может потерять курс и больше его не вернуть (проба 18.12.2026: POCO — на 15–60°).
  // Скорость выше порога — человеку говорится перекалиброваться. Порог — оценка по двум записям WebXR 15.12 по 30 с
  // (скорость там — по ARCore): POCO сбился на ~21° при повороте до ~208 °/с (выше 120 °/с — 0,57 с), Samsung — на
  // 13–17° при рывке ~725 °/с, а при 183–205 °/с ушёл на 5,7° и вернулся; обычные движения в тех же записях — до
  // ~50 °/с — ленты не сбивали. Окончательное значение — по непрерывной записи владельца (журнал тестового сайта,
  // ?arlog=1).
  const JERK_RATE_DPS = 120;            // порог скорости поворота, °/с
  const JERK_GRACE_MS = 400;            // столько после «Зафиксировать» скорость не считается: нажатие пальцем и вибрация
  // Откуда скорость: devicemotion.rotationRate (гироскоп; Chrome шлёт 60 раз в секунду). Где его нет или числа пустые —
  // запасной путь по лентам ориентации: угол поворота между положениями ленты, разнесёнными не меньше чем на
  // JERK_FEED_BASE_MS, делённый на время между ними; берётся каждая из двух лент. Оговорки запасного пути: Chrome шлёт
  // событие ленты только при сдвиге от 0,1° и огрубляет углы до 0,1° (на базе 100 мс это до ~3 °/с — порогу не мешает);
  // короткий пик усредняется (запись 15.12, POCO: 168 °/с против 208 по ARCore); поворот, которого лента не заметила,
  // по ней не виден (запись 15.12, Samsung: лента без компаса — 51 °/с при 725 °/с по ARCore, лента с компасом —
  // 170 °/с) — поэтому смотрятся обе ленты. Скачок самого компаса на 12° и больше за 0,1 с запасной путь тоже сочтёт
  // рывком: по лентам его от поворота не отличить.
  const JERK_FEED_BASE_MS = 100;
  const JERK_MOTION_FRESH_MS = 1000;    // rotationRate «есть», пока событие с числами было не раньше, чем столько назад
  // Свой гироскоп (задача 5-23). Сайт сам складывает devicemotion.rotationRate в полную ориентацию телефона; наклон
  // подтягивается к силе тяжести ленты без компаса, курс — только свой. Числа — по записям WebXR 19.12.2026 (разбор —
  // tasks/5-23-work/data1.js, data2.js, выводы там же): у POCO лента без компаса на обычных поворотах 70–110 °/с скачет
  // относительно своего гироскопа на 5–11° (на рывках — на 64–84°), у Samsung на поворотах до 150 °/с — нет; лента
  // запаздывает против гироскопа на 0–15 мс (сверке не мешает). Свой гироскоп уходит ровно: POCO −5,5…−9,4 °/мин
  // (смещение нуля; от отметки до 3° — около 20 с), Samsung около −0,7 °/мин. Оси rotationRate у Chrome на Android:
  // alpha — вокруг x телефона, beta — вокруг y, gamma — вокруг z (оба телефона, масштаб 0,98–1,0); у других браузеров
  // может быть иначе — поэтому оси сверяются с лентой на первых поворотах, не сошлось — свой гироскоп не используется.
  const OWN_TILT_K = 1;                 // 1/с: как быстро наклон своего гироскопа идёт к силе тяжести ленты без компаса
  const OWN_MAX_GAP_MS = 250;           // событий devicemotion не было дольше (у телефонов — до 50 мс) — поза потеряна
  const OWN_AXES_DEG = 90;              // сверка осей: столько поворота по гироскопу в годных окнах…
  const OWN_AXES_MIN_WIN = 12;          // … и не меньше стольких окон — и решение
  const OWN_AXES_COS = 0.9;             // … направления поворота по ленте и по гироскопу совпадают не хуже (косинус)
  const OWN_AXES_SCALE_MIN = 0.8;       // … и масштаб «лента / гироскоп» в этих пределах (POCO 0,89, Samsung 0,99;
  const OWN_AXES_SCALE_MAX = 1.25;      //     радианы вместо градусов дали бы 57, нули — 0)
  // 5-25: окно сверки выбирается по углу поворота, а не по скорости: прежде окно годилось только от 15 °/с, и при медленных
  // поворотах (проба лупы POCO 20.12: половина времени — до 3 °/с) сверка шла дольше 100 с после калибровки, а до неё
  // свой гироскоп не видит скачков ленты и не учит уход. Теперь окно — от самого позднего события ленты, после которого
  // гироскоп повернулся на OWN_AXES_WIN_DEG, но не короче OWN_AXES_WIN_MIN_MS и не длиннее OWN_AXES_WIN_MAX_MS; скорость в
  // окне — не больше OWN_AXES_RATE_MAX. Решение — прежнее (медиана окон, косинус, масштаб, знак каждой оси).
  const OWN_AXES_WIN_MIN_MS = 100;      // окно сверки — поворот ленты между двумя её событиями через столько…
  const OWN_AXES_WIN_MAX_MS = 1000;     // … но не дальше
  const OWN_AXES_WIN_DEG = 1.5;         // окно годится, когда гироскоп (для молчащего гироскопа — лента) повернулся на …°
  const OWN_AXES_RATE_MAX = 150;        // … со скоростью не больше … °/с
  const OWN_AXES_AXIS_DEG = 15;         // по оси, вокруг которой набралось столько поворота, …
  const OWN_AXES_AXIS_MIN = 0.5;        // … масштаб «лента / гироскоп» не меньше этого (перевёрнутый знак — минус)
  // Выбор ленты после калибровки: по умолчанию картинку ведёт лента без компаса; если она скакнула относительно своего
  // гироскопа на HOLD_JUMP_DEG и больше — ведёт свой гироскоп (до выхода из AR: у такого телефона лента скачет и дальше,
  // а ровный уход у неё тот же, что у своего гироскопа — POCO). Сверка — в спокойные моменты (скорость ниже
  // HOLD_QUIET_DPS последние HOLD_QUIET_MS). После поворота быстрее HOLD_COMPARE_MAX_DPS сам свой гироскоп может
  // потерять градусы (Samsung: 297 °/с — 4,2°, 702 °/с — 9,4°; POCO: 472–691 °/с — 1–2°), поэтому порог там выше на
  // HOLD_JUMP_FAST_K градуса за каждый °/с сверх (297 °/с — 9,4°, 702 °/с — 21,6°), а меньший сдвиг — опора сверки
  // заново: кто потерял, неизвестно, о рывке говорит защита 5-21. У POCO лента на рывках ушла на 24° (275 °/с), 82°
  // (472 °/с), 73° (691 °/с) — это порог видит. Опора идёт за разностью с постоянной времени HOLD_JUMP_TRACK_S: ровный
  // уход одной из лент — не скачок (смещение нуля гироскопа до 0,4 °/с даёт отставание опоры 0,4 · 5 = 2°), а скачок
  // за один поворот видит первая же спокойная сверка после него.
  const HOLD_JUMP_DEG = 5;              // порог скачка ленты без компаса (оценка стратега; данные 19.12: скачки POCO 5–11°)
  const HOLD_COMPARE_MAX_DPS = 150;
  const HOLD_JUMP_FAST_K = 0.03;
  const HOLD_QUIET_DPS = 30;
  const HOLD_QUIET_MS = 250;
  // Сверка идёт и в миг события гироскопа (с последними углами ленты), если лента присылала событие не раньше
  // OWN_REL_FRESH_MS назад или телефон неподвижен (скорость ниже OWN_STILL_DPS последние OWN_STILL_MS): Chrome шлёт событие
  // ленты, только когда угол сдвинулся на 0,1°, — у неподвижного телефона последние углы и есть нынешние.
  const OWN_REL_FRESH_MS = 300;
  const OWN_STILL_DPS = 2;
  const OWN_STILL_MS = 500;
  const HOLD_JUMP_TRACK_S = 5;
  // Честность при любой ленте (уточнение 1 карточки): предупреждение — строка «точность падает» (или «сверьте точность»)
  // с кнопкой быстрой перекалибровки на ту же цель — приходит, когда ожидаемая ошибка картинки дойдёт до HOLD_WARN_DEG,
  // какая бы лента её ни вела.
  // - Ведёт свой гироскоп: через HOLD_HINT_S после калибровки (при уходе POCO 5,5–9,4 °/мин это 1,8–3,1°; разбор: от
  //   отметки за 15–25 с — медиана 2,7°); уход выучен — через HOLD_WARN_DEG / |остаток ухода на прошлом учении|, от
  //   HOLD_HINT_S до HOLD_HINT_LEARNED_S (поправка ухода по прошлому промежутку оставила за 45–70 с медиану 1,0°, 13 из 15
  //   пар до 2°; но уход POCO за минуты меняется с −5,5 до −9 °/мин, а промах прицела портит учение — прогон по записи:
  //   при сроке 60 с были отметки с ошибкой 5–7° без предупреждения, при 40 с — нет). 5-25: так — после первого учения;
  //   с двух учений срок по ожидаемому остатку, до OWN_HINT_MAX_S (ниже).
  // - Ведёт лента без компаса: её уход сайт узнаёт только по перекалибровке — до неё у POCO и Samsung он неразличим
  //   (у POCO лента уходит так же, как свой гироскоп, −6…−9 °/мин без скачков; у Samsung — около 0,7 °/мин). Поэтому
  //   первый раз — «Сверьте точность» через HOLD_HINT_S; дальше — по выученному уходу ленты: HOLD_WARN_DEG / |уход|,
  //   но не раньше HOLD_HINT_S и не позже HOLD_WARN_MAX_S (уход меньше HOLD_WARN_MIN_DPM считается равным ему).
  const HOLD_HINT_S = 20;
  const HOLD_HINT_LEARNED_S = 40;
  const HOLD_WARN_DEG = 2.5;
  const HOLD_WARN_MIN_DPM = 0.5;
  const HOLD_WARN_MAX_S = 300;
  // Уход курса учится по двум калибровкам подряд: на сколько лента ушла от цели, делённое на время между ними. Свой
  // гироскоп свой уход дальше вычитает; у ленты без компаса уход назначает срок предупреждения (среднее из последних трёх),
  // а два учения подряд решают, не вести ли картинку своему гироскопу (5-25, ниже). Только если между калибровками не меньше
  // OWN_DRIFT_MIN_S (прицел рукой ±0,5° на 20 с — ±1,5 °/мин), не больше OWN_DRIFT_MAX_S, поворотов быстрее
  // HOLD_COMPARE_MAX_DPS не было (у ленты — и скачков) и уход не больше OWN_DRIFT_MAX_DPM (больше — прицел мимо цели).
  const OWN_DRIFT_MIN_S = 20;
  const OWN_DRIFT_MAX_S = 600;
  const OWN_DRIFT_MAX_DPM = 15;
  const OWN_DRIFT_GAIN = 0.5;           // со второго учения уход своего гироскопа поправляется на половину найденного остатка
  // 5-25: лента без компаса уходит быстро — свой гироскоп ведёт картинку с калибровки, не дожидаясь скачка ленты (POCO:
  // лента без компаса — тот же гироскоп без вычета ухода, −4,5…−12 °/мин). Три условия, все при калибровке:
  // - уход ленты по двум учениям подряд (сумма ошибок на сумму времени) — от OWN_FAST_DPM °/мин и от OWN_FAST_DEG в сумме.
  //   Промах прицела на средней калибровке в сумме пропадает, одно учение он подделывает (запись Samsung 19.12, промах
  //   1,5° — −5,4 °/мин). Промахи не через раз (0, +d, 0, −d…) пара не гасит: на краях пары до 2·1,5° = 3°, и у Samsung
  //   лента сама уходит до 2,4 °/мин (≈2° за пару) — поэтому от 5° в сумме;
  // - на последнем промежутке (своё учение — этой калибровки и не первое, пара — свежая) свой гироскоп лучше ленты: по
  //   величине ошибки — на OWN_FAST_BETTER_DEG и больше, или лента ушла от своего гироскопа в сторону своего ухода (знак
  //   пары) на OWN_FAST_APART_DEG и больше. Промах прицела этой калибровки входит в обе ошибки одинаково: сравнение по
  //   величинам он сдвигает (промах против ухода ленты делает свой «не лучше» — проверяющий, круг 2: проба лупы 20.12 без
  //   нажатия на 84,1 с — переход на калибровку позже, в миг «↻» 4,7° вместо 1,65°), а разность r.e − d.e — нет. Одна
  //   разность Samsung не держит (её даёт и сдвиг своего от прежнего промаха): с порогом 1° — 1 из 36 вариантов с
  //   промахами, поэтому — «или» с большим порогом: у Samsung разность до 2,0° (промахи ±1,5° не через раз), у POCO 2,3–3,7° (подставной 2,3–3,5°, проба лупы 3,7°);
  // - оси сошлись.
  // Решение — до выхода из AR (как после скачка). Прогон (tasks/5-25-work/): POCO 20.12, проба лупы — ведёт с калибровки 3
  // (пара −5,7 °/мин и 6,0°; лента −2,7°, свой −0,3° на последнем промежутке); «что было бы» без одного-двух нажатий — 51
  // вариант — с той же калибровки, что код без сравнения (2978790); подставной POCO проверяющего (36 вариантов, нажатия по
  // жёлтой строке, промахи ±1°) — после второй «↻» 21, третьей 10, четвёртой 5 (пара к второй-третьей меньше 5°); Samsung —
  // ни разу: журналы 20.12, записи 19.12 во всех режимах и с промахами ±1 и ±1,5° не через раз (36 вариантов; код без
  // сравнения — 16 из 36, с одной разностью от 1° — 1, с одним сравнением по величинам — 0).
  const OWN_FAST_DPM = 3;
  const OWN_FAST_DEG = 5;
  const OWN_FAST_BETTER_DEG = 1;
  const OWN_FAST_APART_DEG = 3;
  // 5-25: срок жёлтой строки, когда ведёт свой гироскоп и уход выучен не раз, — HOLD_WARN_DEG / ожидаемый остаток ухода
  // (наибольший из двух последних учений), от HOLD_HINT_S до OWN_HINT_MAX_S. Предел — по прогону «что было бы»
  // (tasks/5-25-work/, журналы POCO 20.12 без одного-двух нажатий, 51 вариант): уход нового кода меняется от учения к учению
  // (остатки −0,5, +3,8, −1,8, −3,4, −2,9 °/мин в пробе лупы), и после спокойных учений ошибка доходит до 3° через 47–50 с;
  // при пределе 45 с — ни разу до строки (оценка в миг строки до 2,9°), при 50 и 60 с — 3 раза. Честность важнее редкости.
  // После поворота быстрее HOLD_COMPARE_MAX_DPS с калибровки и если на этой калибровке уход не учился (остаток давний) —
  // правило 5-23 (не позже HOLD_HINT_LEARNED_S): остаток учился на промежутках без быстрых поворотов, после рывка и давний
  // он ничего не обещает.
  const OWN_HINT_MAX_S = 45;
  const ORBITS_RETRY_MS = 5000;         // как часто повторять загрузку орбит, пока их нет
  // Калибровка по ориентиру на карте. Пороги — по точности места (accuracy GPS-сервиса, метры), а не по слову «gps»:
  // ошибка азимута на ориентир ≈ atan(ошибка места / расстояние до ориентира).
  const LANDMARK_ACC_GOOD_M = 20;       // место точнее — норма; хуже — предупреждение (20 м на 1 км — 1,15°)
  const LANDMARK_ACC_MAX_M = 100;       // хуже — по метке на карте калибровать нельзя (100 м на 1 км — 5,7°; «по сети» — ±5 км)
  const LANDMARK_NEAR_M = 1000;         // ориентир ближе — предупреждение: ошибка азимута растёт
  const LANDMARK_SHIFT_M = 5;           // сдвиг снимка или места для оценки близкого ориентира (5 м на 300 м — 0,95°)
  const LANDMARK_MOVE_M = 50;           // ушли от места выбора дальше — ориентир не предлагается
  const LIVE_DELTA_MS = 100;            // живая разность в панели калибровки обновляется не чаще
  // Восход спутника в фокусе, пока он под горизонтом (задача 5-08, Р3.3): первый миг, когда высота станет ≥ 0, — расчёт
  // положений tle.js (computeSatellite) на RISE_SEARCH_H часов вперёд с шагом RISE_STEP_LEO_S у спутников с периодом до
  // RISE_LEO_PERIOD_MIN (низкие: пролёт над горизонтом — минуты) и RISE_STEP_S у остальных, затем делением пополам до 1 с.
  // Поиск идёт кусками по RISE_CHUNK шагов (следующий кусок — таймером), чтобы картинка не замирала. Место сдвинулось
  // дальше RISE_MOVE_KM — ищется заново.
  const RISE_SEARCH_H = 24;
  const RISE_STEP_LEO_S = 20;
  const RISE_STEP_S = 60;
  const RISE_LEO_PERIOD_MIN = 225;
  const RISE_CHUNK = 300;
  const RISE_MOVE_KM = 10;
  // Вид «до калибровки» (задача 5-28, решение владельца 22.12.2026): в панели калибровки на картинке камеры — метка
  // выбранной цели там, где она по компасу (пунктир, полупрозрачная, подпись «… — по компасу»; рисует ar-render.js), и
  // стрелка из прицела к ней, как к спутнику, с тем же числом «разницы», что в строке панели. Стрелки и слов в строке
  // панели (5-27) больше нет. В панели калибровки картинку ведёт компас, а он может ошибаться на десятки градусов (проба
  // владельца 22.12.2026: 24–31° и гуляет) — расхождение метки с настоящей целью видно глазами.
  // Правило показа стрелки — с задачи 5-27: от кадра не зависит (с лупой 4× кадр — ±5°, меньше ошибки компаса); видна, пока
  // расчётное место цели дальше CALIB_HINT_FAR_DEG от оси камеры, пропадает ближе CALIB_HINT_NEAR_DEG (между ними — как
  // была: без мигания на границе; ближе направление от шума компаса скачет) — то есть «по компасу цель у прицела».
  const CALIB_HINT_FAR_DEG = 4;
  const CALIB_HINT_NEAR_DEG = 3;
  // Зона прицела калибровки, px от центра экрана, — по style.css (.ar-view__calib-crosshair--sun, --moon, --landmark): круг с
  // чертами (r) и, у ориентира, длинная вертикальная черта. Стрелка из прицела начинается за этой зоной, подпись метки в неё
  // не ставится: там человек смотрит на настоящую цель.
  const CALIB_AIM_ZONE = {
    sun: { r: 52 },                                     // круг 80 px и черты на 12 px за ним
    moon: { r: 50 },                                    // круг 80 px и черты на 10 px за ним
    landmark: { r: 32, barHalfW: 1, barHalfH: 108 }     // круг 36 px, поперечная черта ±32 px, вертикальная ±108 px
  };
  const CALIB_CAPTIONS = { sun: 'Солнце — по компасу', moon: 'Луна — по компасу', landmark: 'Ориентир — по компасу' };

  /* ====== DOM ====== */
  let elVideo, elCanvas, elCanvasGL, elBack, elShowAll;
  let elSoundToggle;
  let elTelemetryRow, elTelAz, elTelEl, elTelDist;
  let elFallback, elFallbackBack, elCrosshair, elCalibCrosshair;
  let elCalibPanel;
  let calibTargetButtons = [];      // кнопки целей калибровки в панели (разметка: data-calib-target)
  let elCalibFixBtn, elCalibNoTargets;
  let elCalibSensorStatus, elCalibFeedNote;
  let elCalibDelta;                 // живая разность «азимут цели − курс камеры» до «Зафиксировать»
  let elCalibLandmarkRow, elCalibLandmarkInfo, elCalibLandmarkWarn, elCalibLandmarkEdit, elCalibLandmarkSteer;
  let elRecalibBtn;
  let elHoldRow, elHoldText, elHoldBtn, elHoldWarn;   // после калибровки: чем держится картинка, кнопка компаса, расхождение
  let elJerkWarn;                   // строка защиты от рывков: «после резкого поворота метки могли сбиться»
  let elDriftRow, elDriftText, elQuickRecalBtn;   // 5-23: «точность падает» и быстрая перекалибровка на ту же цель
  let elArGpsIndicator, elArGpsCoords, elArGpsSrc, elArGpsAge, elArGpsNetBtn;
  let magnifierButtons = [];        // кнопки лупы: в панели калибровки и при показе спутников (одна ступень на обе)
  let elViewZoomBtn;                // 5-24: лупа при показе спутников — в правой панели, видна после «Зафиксировать»
  let elFocusNote, elFocusRise, elFocusObs;   // 5-08: верхняя строка фокуса — восход и возраст наблюдения McCants

  /* ====== Состояние ====== */
  let active = false;
  let arSession = 0;                // номер входа в AR: запоздавший ответ прошлого входа новый не трогает
  let orbitsState = 'idle';         // орбиты (TLE) этого входа: 'idle' | 'loading' | 'ready' | 'failed' | 'retrying'
  let orbitsRetryAt = 0;
  let wakeLock = null;              // действующий запрет гасить экран (WakeLockSentinel)
  let wakeLockPending = false;
  let state = 'overview';           // 'overview' | 'focus'
  let focusedNoradId = null;
  let currentNoradIds = [];
  let currentNoradIdToName = {};
  let initialNoradIds = [];
  let initialNoradIdToName = {};
  let showAllActive = false;
  let cameraStream = null;

  /* ====== Камера: выбор, угол обзора, лупа ====== */
  let cameraInfo = null;            // какая камера открыта и почему (для журнала: getCamera)
  let fovStore = null;              // хранение углов камер: обе копии, общий документ, что восстановлено (loadFovStore)
  let magnifier = 1;                // ступень лупы
  // Зум камеры: есть ли он, исходное значение (вид «1×»), предел, последнее запрошенное; screen — увеличение на экране
  let zoomState = { supported: false, base: 1, max: 1, requested: 1, screen: 1 };
  // Данные помощника «Камера SatContact» (5-15): состояние приёма на этой странице (satcamState) и разметка угла камеры —
  // кнопка в верхней полосе, карточка угла
  let satcam = null;
  let elFovBtn, elFovCard, elFovCardBody, elFovCardText, elFovCardNote, elFovCardActions, elFovConfirm, elFovConfirmText;
  let elFovResetBtn, elFovResetYes, elFovResetNo, elFovCloseBtn;

  /* ====== Сенсоры ====== */
  // feed — какая лента ориентации рисует картинку: 'absolute' (с компасом), 'relative' (обычная, без компаса), 'own'
  // (свой гироскоп, задача 5-23) или null (углов ещё нет); alpha, beta, gamma — её последние углы
  let sensorState = { alpha: 0, beta: 0, gamma: 0, feed: null, timestamp: 0 };
  let sensorReady = false;
  let sensorAccess = 'pending';     // 'pending' — ждём углов; 'denied' — браузер отказал; 'silent' — событий нет
  // Последние углы каждой ленты, какая бы из них ни рисовала картинку: { alpha, beta, gamma, absolute, t } или null —
  // событий ещё не было. Тишина ленты — не её отсутствие: Chrome шлёт событие, только когда угол сдвинулся от 0,1°.
  // own — углы своего гироскопа (после «Зафиксировать»), в том же виде.
  let feedAngles = { absolute: null, relative: null, own: null };
  // Обычная лента пришла с absolute = true: телефон не дал «игрового» датчика, и Chrome отдаёт в deviceorientation
  // ленту с компасом (5-17). Тогда удержание без компаса недоступно.
  let relativeIsCompass = false;
  let relativeAllowedAt = 0;        // с какого момента обычную ленту можно взять вместо ленты с компасом
  let feedTimerId = null;
  let silenceTimerId = null;
  let orientationMatrix = new Float64Array(9); // 3x3 rotation matrix
  const headingMatrix = new Float64Array(9);   // матрица без поправки — только для курса при калибровке
  let calibrationDelta = 0;         // поправка курса ленты, что рисует картинку, градусы
  let magneticDeclination = 0;

  /* ====== Удержание картинки после калибровки ======
     «Зафиксировать» считает поправку для каждой ленты по одной позе (holdCalib). Потом картинку ведёт лента без компаса
     (режим 'gyro'): наклон телефона её не сбивает. Кнопка «К компасу» переводит картинку на ленту с компасом с её
     поправкой с того же нажатия (режим 'compass'), «Без компаса» — обратно. Ленты без компаса нет (или она с компасом) —
     режим 'compass', как до задачи 5-07; ленты с компасом нет — 'gyro' без кнопки. */
  let holdCalib = null;             // { absolute, relative — поправки (null — у ленты не было углов), trueAzimuth, declination, at }
  let holdMode = null;              // 'gyro' | 'compass' после калибровки; null — до неё
  let holdPref = 'gyro';            // выбор человека кнопкой; держится до выхода из AR
  let holdReason = '';              // почему кнопки нет: 'no-relative' | 'relative-absolute' (нет ленты без компаса), 'no-compass'
  // Строка расхождения лент: показана ли, последнее расхождение (компас − гироскоп, градусы), прошлая поза для «неподвижен»
  let holdWarn = { shown: false, value: null, sample: null };

  /* ====== Защита от рывков после калибровки ======
     tripped — сработала: скорость поворота после «Зафиксировать» дошла до JERK_RATE_DPS; держится до новой калибровки.
     rate, source — последняя скорость (°/с) и откуда она: 'motion' — devicemotion.rotationRate, 'feed' — запасной путь
     по лентам ориентации. max, maxSource — наибольшая скорость после «Зафиксировать». trip — { rate, source, at }. */
  let jerk = { tripped: false, rate: null, source: null, max: null, maxSource: null, trip: null };
  // devicemotion: ответ на запрос разрешения ('none' — спрашивать нечем), число событий, из них с числами скорости,
  // время последнего события с числами
  let motionState = { permission: 'none', events: 0, rated: 0, at: 0 };
  // запасной путь: последние положения каждой ленты [{ t, m }] — опора не моложе JERK_FEED_BASE_MS и всё после неё
  let feedTrail = { absolute: [], relative: [] };

  /* ====== Свой гироскоп (задача 5-23): третья лента 'own' ======
     Поза R (телефон → мир, построчно, без поправки калибровки) идёт с «Зафиксировать» — старт с позы ленты без компаса
     в этот миг — и складывается из rotationRate; её углы — feedAngles.own (как у события ленты). Сверка осей идёт с
     входа в AR. Остальное — newOwnState(). */
  let own = newOwnState();
  let ownSticky = false;            // в этом входе в AR лента без компаса уже скакала: свой гироскоп ведёт с каждой калибровки
  let lastCalibTarget = null;       // цель последней калибровки ('sun' | 'moon' | 'landmark'; null — подруливание без ориентира)
  // предупреждение: видно ли, есть ли кнопка цели, через сколько секунд после калибровки, вид ('falling' — «точность
  // падает», 'check' — «сверьте точность»: уход ленты ещё не известен), какая лента ведёт
  let driftHint = { shown: false, quick: false, after: null, kind: null, feed: null };
  let driftHintTimerId = null;      // таймер на миг, когда предупреждение станет нужным (медленный цикл — раз в секунду)

  /* ====== Калибровочная машина состояний ====== */
  let calibState = 'calibrating';  // 'calibrating' | 'rendering'
  let selectedCalibTarget = null;  // ключ CALIB_TARGETS: 'sun' | 'moon' | 'landmark'
  let celestialAvailTimerId = null;
  let lastLiveDeltaAt = 0;

  /* ====== Ориентир для калибровки «по карте» ======
     Живёт, пока открыта страница: выход из AR его не сбрасывает, в хранилище браузера он не пишется.
     { kind: 'point', lat, lon, from, at, sourceId } — метка на снимке карты (азимут считается от нынешнего места);
     { kind: 'azimuth', azimuth, from, at } — азимут ориентира числом (от географического севера).
     from — место, откуда ориентир выбран: { lat, lon, accuracy, source }; у азимута числом, введённого без места, —
     null до первого появившегося места (bindLandmarkPlace). */
  let landmark = null;
  // После калибровки по ориентиру — где рисовать его метку: { azimuth, elevation, distance }; высота — где была ось
  // камеры (прицел) в момент нажатия «Зафиксировать».
  let landmarkFix = null;

  /* ====== Подсказки (задача 5-08) ====== */
  // Метка тела калибровки: после калибровки по Солнцу или Луне — { id, azimuth, elevation } этого тела сейчас (медленный
  // цикл); после калибровки по ориентиру и до калибровки — null (у ориентира своя метка, landmarkFix).
  let calibBody = null;
  // Восход спутника в фокусе под горизонтом: { noradId, lat, lon, geo, status: 'searching' | 'rise' | 'none', riseMs,
  // startedMs } или null; riseToken — номер поиска (запоздавший кусок прошлого поиска новый не трогает).
  let riseState = null;
  let riseToken = 0;
  let riseTimerId = null;
  let arrowSpacePx = null;          // свободное место вокруг прицела для стрелки, px (measureArrowSpace); null — неизвестно
  let arrowRects = [];              // видимые строки и кнопки поверх холста — [{ l, t, r, b }] в px холста (для стрелки)
  let calibHintOn = false;          // стрелка из прицела к метке цели до калибровки сейчас показана (правило 5-27)
  // 5-28: строка разности при её последнем обновлении — { id, azimuth, elevation, delta, deltaText } или null (строки нет);
  // метка цели до калибровки берёт место цели отсюда, а число при стрелке — тот же текст deltaText: одно значение с одним
  // тактом обновления
  let calibLine = null;
  // 5-28: что показано в последнем кадре панели калибровки — { offDeg, deltaDeg, arrow, dirDeg } или null (метки нет); для
  // журнала
  let calibViewInfo = null;
  let calibViewBlank = true;        // холст панели калибровки сейчас чист (показывать нечего — кадр не перерисовывается)
  let calibPanelTop = null;         // верх панели калибровки при последнем замере места для стрелки, px
  let rendererReady = false;        // рендер создан (с 5-28 — при входе в AR: он рисует и панель калибровки)

  /* ====== Аудио ====== */
  let audioCtx = null;
  let oscillator = null;
  let gainNode = null;
  let soundEnabled = false;

  /* ====== Циклы ====== */
  let slowLoopId = null;
  let rafId = null;
  let renderingStarted = false;

  /* ====== Данные ====== */
  let visibleSatellites = [];       // [{ noradId, azimuth, elevation, distance, height }]
  let allTrajectories = {};         // noradId → [{ az, el }] from Worker
  let prevPositions = {};           // noradId → { az, el, time }
  let currentPositions = {};        // noradId → { az, el, time }
  let tickPositions = {};           // noradId → { azimuth, elevation, distance } последнего такта, и под горизонтом
  let trajectoryTimerId = null;     // ~1.3s Worker request timer
  const TRAJECTORY_INTERVAL_MS = 1300;

  let arNetBtnFeedbackTimerId = null;

  /* ==========================================================================
     WMM-2025 (упрощённая модель, сферические гармоники до степени 5)
     Коэффициенты IGRF-13/WMM-2025 (g,h) в нТ; достаточно для ~0.5° точности
     ========================================================================== */
  const WMM_COEFFS = [
    //  n, m,     gnm,     hnm
    [1, 0, -29352.0,      0.0],
    [1, 1,  -1453.0,   4653.0],
    [2, 0,  -2500.0,      0.0],
    [2, 1,   2997.0,  -2992.0],
    [2, 2,   1592.0,   -560.0],
    [3, 0,   1382.0,      0.0],
    [3, 1,  -2381.0,    -82.0],
    [3, 2,   1236.0,    241.0],
    [3, 3,    525.0,   -543.0],
    [4, 0,    903.0,      0.0],
    [4, 1,    809.0,    282.0],
    [4, 2,     86.0,   -158.0],
    [4, 3,   -310.0,    199.0],
    [4, 4,     48.0,   -350.0],
    [5, 0,   -235.0,      0.0],
    [5, 1,    363.0,     47.0],
    [5, 2,    187.0,    208.0],
    [5, 3,   -141.0,   -121.0],
    [5, 4,    -78.0,    -37.0],
    [5, 5,     53.0,     46.0]
  ];

  function getMagneticDeclination(latDeg, lonDeg, altKm) {
    const R = 6371.2;
    const r = R + (altKm || 0);
    const ratio = R / r;
    const theta = (90 - latDeg) * DEG;
    const phi = lonDeg * DEG;
    const ct = Math.cos(theta);
    const st = Math.sin(theta);

    let Br = 0, Bt = 0, Bp = 0;

    for (let i = 0; i < WMM_COEFFS.length; i++) {
      const [n, m, gnm, hnm] = WMM_COEFFS[i];
      const rn = Math.pow(ratio, n + 2);
      const Pnm = assocLegendre(n, m, ct, st);
      const dPnm = dAssocLegendre(n, m, ct, st);
      const cosmph = Math.cos(m * phi);
      const sinmph = Math.sin(m * phi);
      const gcos_hsin = gnm * cosmph + hnm * sinmph;
      const gsin_hcos = -gnm * sinmph + hnm * cosmph;

      Br += (n + 1) * rn * gcos_hsin * Pnm;
      Bt += -rn * gcos_hsin * dPnm;
      if (st > 1e-10) {
        Bp += -rn * m * gsin_hcos * Pnm / st;
      }
    }

    const Bx = -Bt;
    const By = Bp;
    return Math.atan2(By, Bx) * RAD;
  }

  function assocLegendre(n, m, ct, st) {
    // Schmidt quasi-normalized associated Legendre polynomials
    var Smm = 1;
    for (var i = 1; i <= m; i++) Smm *= st * (i === 1 ? 1 : Math.sqrt((2 * i - 1) / (2 * i)));
    if (n === m) return Smm;
    var prev = Smm;
    var curr = ct * Math.sqrt(2 * m + 1) * Smm;
    if (n === m + 1) return curr;
    for (var l = m + 2; l <= n; l++) {
      var fn = Math.sqrt(l * l - m * m);
      var next = ((2 * l - 1) * ct * curr - Math.sqrt((l - 1) * (l - 1) - m * m) * prev) / fn;
      prev = curr;
      curr = next;
    }
    return curr;
  }

  function dAssocLegendre(n, m, ct, st) {
    if (st < 1e-10) return 0;
    var Snm = assocLegendre(n, m, ct, st);
    if (n === m) return n * ct * Snm / st;
    var Sn1m = assocLegendre(n - 1, m, ct, st);
    return (n * ct * Snm - Math.sqrt(n * n - m * m) * Sn1m) / st;
  }

  /* ==========================================================================
     Астрономические формулы: Солнце и Луна → AZ/EL
     ========================================================================== */
  function julianDate(date) {
    return date.getTime() / 86400000 + 2440587.5;
  }

  function julianCenturies(date) {
    return (julianDate(date) - 2451545.0) / 36525.0;
  }

  function localSiderealTime(date, lonDeg) {
    const T = julianCenturies(date);
    let gmst = 280.46061837 + 360.98564736629 * (julianDate(date) - 2451545.0) +
               0.000387933 * T * T;
    gmst = ((gmst % 360) + 360) % 360;
    return ((gmst + lonDeg) % 360 + 360) % 360;
  }

  function raDecToAzEl(raDeg, decDeg, observer, date) {
    const lst = localSiderealTime(date, observer.longitude);
    const ha = ((lst - raDeg) % 360 + 360) % 360;
    const haR = ha * DEG;
    const decR = decDeg * DEG;
    const latR = observer.latitude * DEG;

    const sinAlt = Math.sin(decR) * Math.sin(latR) + Math.cos(decR) * Math.cos(latR) * Math.cos(haR);
    const alt = Math.asin(sinAlt);

    const cosA = (Math.sin(decR) - sinAlt * Math.sin(latR)) / (Math.cos(alt) * Math.cos(latR));
    let az = Math.acos(Math.max(-1, Math.min(1, cosA))) * RAD;
    if (Math.sin(haR) > 0) az = 360 - az;

    return { azimuth: az, elevation: alt * RAD };
  }

  function getSunAzEl(observer, date) {
    const T = julianCenturies(date);
    const L0 = (280.46646 + 36000.76983 * T) % 360;
    const M = (357.52911 + 35999.05029 * T) % 360;
    const Mr = M * DEG;
    const C = (1.914602 - 0.004817 * T) * Math.sin(Mr) +
              0.019993 * Math.sin(2 * Mr) + 0.000289 * Math.sin(3 * Mr);
    const sunLon = (L0 + C) % 360;
    const omega = (125.04 - 1934.136 * T) % 360;
    const lambda = sunLon - 0.00569 - 0.00478 * Math.sin(omega * DEG);
    const epsilon = 23.439291 - 0.013004 * T;
    const lambdaR = lambda * DEG;
    const epsR = epsilon * DEG;
    const ra = Math.atan2(Math.cos(epsR) * Math.sin(lambdaR), Math.cos(lambdaR)) * RAD;
    const dec = Math.asin(Math.sin(epsR) * Math.sin(lambdaR)) * RAD;
    return raDecToAzEl(((ra % 360) + 360) % 360, dec, observer, date);
  }

  /**
   * Луна с места наблюдателя (задача 5-29): главные члены ряда Луны — долгота, широта и расстояние (Meeus, «Astronomical
   * Algorithms», гл. 47) — и сдвиг из-за того, что наблюдатель стоит на поверхности Земли, а не в её центре (параллакс, до 1°
   * по высоте). Против NASA Horizons — до 0,02°. Рефракции нет, как и у Солнца.
   * Всё нужное — внутри функции: приборы проверки берут её текст целиком.
   */
  function getMoonAzEl(observer, date) {
    // множители D, M, M', F; затем долгота (10⁻⁶ градуса, синус) и расстояние (м, косинус)
    const LON_DIST = [
      [0, 0, 1, 0, 6288774, -20905355], [2, 0, -1, 0, 1274027, -3699111], [2, 0, 0, 0, 658314, -2955968],
      [0, 0, 2, 0, 213618, -569925], [0, 1, 0, 0, -185116, 48888], [0, 0, 0, 2, -114332, -3149],
      [2, 0, -2, 0, 58793, 246158], [2, -1, -1, 0, 57066, -152138], [2, 0, 1, 0, 53322, -170733],
      [2, -1, 0, 0, 45758, -204586], [0, 1, -1, 0, -40923, -129620], [1, 0, 0, 0, -34720, 108743],
      [0, 1, 1, 0, -30383, 104755], [2, 0, 0, -2, 15327, 10321], [0, 0, 1, 2, -12528, 0],
      [0, 0, 1, -2, 10980, 79661], [4, 0, -1, 0, 10675, -34782], [0, 0, 3, 0, 10034, -23210],
      [4, 0, -2, 0, 8548, -21636], [2, 1, -1, 0, -7888, 24208], [2, 1, 0, 0, -6766, 30824],
      [1, 0, -1, 0, -5163, -8379], [1, 1, 0, 0, 4987, -16675], [2, -1, 1, 0, 4036, -12831],
      [2, 0, 2, 0, 3994, -10445], [4, 0, 0, 0, 3861, -11650], [2, 0, -3, 0, 3665, 14403],
      [0, 1, -2, 0, -2689, -7003], [2, 0, -1, 2, -2602, 0], [2, -1, -2, 0, 2390, 10056], [1, 0, 1, 0, -2348, 6322],
      [2, -2, 0, 0, 2236, -9884], [0, 1, 2, 0, -2120, 5751], [0, 2, 0, 0, -2069, 0], [2, -2, -1, 0, 2048, -4950],
      [2, 0, 1, -2, -1773, 4130], [2, 0, 0, 2, -1595, 0], [4, -1, -1, 0, 1215, -3958], [0, 0, 2, 2, -1110, 0]
    ];
    // множители D, M, M', F; затем широта (10⁻⁶ градуса, синус)
    const LAT = [
      [0, 0, 0, 1, 5128122], [0, 0, 1, 1, 280602], [0, 0, 1, -1, 277693], [2, 0, 0, -1, 173237],
      [2, 0, -1, 1, 55413], [2, 0, -1, -1, 46271], [2, 0, 0, 1, 32573], [0, 0, 2, 1, 17198], [2, 0, 1, -1, 9266],
      [0, 0, 2, -1, 8822], [2, -1, 0, -1, 8216], [2, 0, -2, -1, 4324], [2, 0, 1, 1, 4200], [2, 1, 0, -1, -3359],
      [2, -1, -1, 1, 2463], [2, -1, 0, 1, 2211], [2, -1, -1, -1, 2065], [0, 1, -1, -1, -1870], [4, 0, -1, -1, 1828],
      [0, 1, 0, 1, -1794], [0, 0, 0, 3, -1749], [0, 1, -1, 1, -1565], [1, 0, 0, 1, -1491], [0, 1, 1, 1, -1475],
      [0, 1, 1, -1, -1410], [0, 1, 0, -1, -1344], [1, 0, 0, -1, -1335], [0, 0, 3, 1, 1107], [4, 0, 0, -1, 1021]
    ];
    const DELTA_T_S = 69;                               // земное время минус UTC, с (2026 г.; за 10 лет меняется на секунды)
    const T = julianCenturies(new Date(date.getTime() + DELTA_T_S * 1000));

    const L = 218.3164477 + 481267.88123421 * T - 0.0015786 * T * T;    // средняя долгота Луны
    const D = 297.8501921 + 445267.1114034 * T - 0.0018819 * T * T;     // удаление Луны от Солнца
    const M = 357.5291092 + 35999.0502909 * T - 0.0001536 * T * T;      // аномалия Солнца
    const Mm = 134.9633964 + 477198.8675055 * T + 0.0087414 * T * T;    // аномалия Луны
    const F = 93.2720950 + 483202.0175233 * T - 0.0036539 * T * T;      // от узла орбиты
    const E = 1 - 0.002516 * T;                                         // орбита Земли становится круглее
    const arg = (r) => ((r[0] * D + r[1] * M + r[2] * Mm + r[3] * F) % 360) * DEG;
    const ecc = (r) => Math.pow(E, Math.abs(r[1]));

    let sumLon = 3958 * Math.sin((119.75 + 131.849 * T) * DEG) + 1962 * Math.sin((L - F) * DEG);
    let sumDist = 0;
    for (const r of LON_DIST) {
      sumLon += r[4] * ecc(r) * Math.sin(arg(r));
      sumDist += r[5] * ecc(r) * Math.cos(arg(r));
    }
    let sumLat = -2235 * Math.sin(L * DEG);
    for (const r of LAT) sumLat += r[4] * ecc(r) * Math.sin(arg(r));

    const lonR = ((L + sumLon / 1e6) % 360) * DEG;
    const latR = (sumLat / 1e6) * DEG;
    const distKm = 385000.56 + sumDist / 1000;
    const eps = (23.439291 - 0.013004 * T) * DEG;

    // Луна от центра Земли, км; оси экваториальные: x — точка весны, z — северный полюс
    const x = distKm * Math.cos(latR) * Math.cos(lonR);
    const y = distKm * (Math.cos(eps) * Math.cos(latR) * Math.sin(lonR) - Math.sin(eps) * Math.sin(latR));
    const z = distKm * (Math.sin(eps) * Math.cos(latR) * Math.sin(lonR) + Math.cos(eps) * Math.sin(latR));

    // наблюдатель от центра Земли, км: эллипсоид WGS84, высота места не учитывается (1 км — 0,0002°)
    const phi = observer.latitude * DEG;
    const theta = localSiderealTime(date, observer.longitude) * DEG;
    const e2 = 0.00669437999;
    const n = 6378.137 / Math.sqrt(1 - e2 * Math.sin(phi) * Math.sin(phi));
    const dx = x - n * Math.cos(phi) * Math.cos(theta);
    const dy = y - n * Math.cos(phi) * Math.sin(theta);
    const dz = z - n * (1 - e2) * Math.sin(phi);

    const ra = Math.atan2(dy, dx) * RAD;
    const dec = Math.atan2(dz, Math.hypot(dx, dy)) * RAD;
    return raDecToAzEl(((ra % 360) + 360) % 360, dec, observer, date);
  }

  /* ==========================================================================
     Цели калибровки — то, на что наводят прицел: azEl(observer, date) → { azimuth, elevation } или null.
     Кнопка цели в панели калибровки несёт её ключ в data-calib-target.
     sky: true — тело на небе: доступно выше CELESTIAL_ELEVATION_THRESHOLD над горизонтом, нужно место наблюдателя.
     sky: false — ориентир на местности (около 0° над горизонтом): порог высоты к нему не применяется, доступность —
     по выбранному ориентиру и точности места (assessLandmark).
     ========================================================================== */
  const CALIB_TARGETS = {
    sun: { sky: true, azEl: getSunAzEl },
    moon: { sky: true, azEl: getMoonAzEl },
    landmark: { sky: false, azEl: getLandmarkAzEl }
  };

  /** Ориентир: азимут от места наблюдателя (observer может быть null — тогда годится только азимут числом). */
  function getLandmarkAzEl(observer) {
    var coords = observer ? { latitude: observer.latitude, longitude: observer.longitude,
      accuracy: observer.accuracy, source: observer.source } : null;
    var a = assessLandmark(landmark, coords);
    return a.usable ? { azimuth: a.azimuth, elevation: 0 } : null;
  }

  /* ==========================================================================
     Матрица ориентации: R^T (world→device), row-major, ZXY Euler
     ========================================================================== */
  function computeOrientationMatrix(alpha, beta, gamma, out) {
    const a = alpha * DEG;
    const b = beta * DEG;
    const g = gamma * DEG;
    const ca = Math.cos(a), sa = Math.sin(a);
    const cb = Math.cos(b), sb = Math.sin(b);
    const cg = Math.cos(g), sg = Math.sin(g);
    const m = out || orientationMatrix; // куда писать; без out — в матрицу кадра
    // R = Rz(α)·Rx(β)·Ry(γ) — device→world (ZXY Euler).
    // Хранится R^T (world→device) row-major: Row_i · v_world = (R^T · v)[i].
    // Проекция, шейдер и aiming используют m[row]·v напрямую.
    m[0] =  ca * cg - sa * sb * sg;
    m[1] =  sa * cg + ca * sb * sg;
    m[2] = -cb * sg;
    m[3] = -sa * cb;
    m[4] =  ca * cb;
    m[5] =  sb;
    m[6] =  ca * sg + sa * sb * cg;
    m[7] =  sa * sg - ca * sb * cg;
    m[8] =  cb * cg;
  }

  function refreshOrientationMatrix() {
    var alpha = sensorState.alpha - calibrationDelta - magneticDeclination;
    computeOrientationMatrix(alpha, sensorState.beta, sensorState.gamma);
  }

  /**
   * Угол экрана, градусы 0…360 (задача 5-08, Р3.6): на сколько телефон повёрнут против часовой стрелки от естественного
   * (портретного) положения — screen.orientation.angle; где его нет — window.orientation (старые браузеры; −90 → 270);
   * нет и его — 0. Углы датчиков ориентации от поворота экрана не зависят (они в осях телефона); на угол экрана
   * поворачивает свою матрицу рисования ar-render.js (screenMatrixOf). Читается в каждом кадре: событие поворота не нужно.
   */
  function screenAngleDeg() {
    var so = window.screen && window.screen.orientation;
    var a = so && typeof so.angle === 'number' ? so.angle : (typeof window.orientation === 'number' ? window.orientation : 0);
    a = ((a % 360) + 360) % 360;
    return isFinite(a) ? a : 0;
  }

  /**
   * Азимут оси камеры в мире, градусы 0…360 (0 — север, 90 — восток).
   * Ось камеры в мире = R·(0, 0, −1) = −(m6, m7, m8): так же её берёт звуковой прицел в ar-render.js.
   */
  function cameraAxisAzimuth(m) {
    return (Math.atan2(-m[6], -m[7]) * RAD + 360) % 360;
  }

  /* ==========================================================================
     Повороты для своего гироскопа (задача 5-23). Матрица — телефон → мир (восток, север, верх), 9 чисел построчно:
     R = Rz(alpha)·Rx(beta)·Ry(gamma) — та же поза, что у computeOrientationMatrix, но не транспонированная.
     ========================================================================== */
  function poseFromAngles(alpha, beta, gamma) {
    var a = alpha * DEG, b = beta * DEG, g = gamma * DEG;
    var ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cg = Math.cos(g), sg = Math.sin(g);
    return [ca * cg - sa * sb * sg, -sa * cb, ca * sg + sa * sb * cg,
      sa * cg + ca * sb * sg, ca * cb, sa * sg - ca * sb * cg,
      -cb * sg, sb, cb * cg];
  }

  /** Углы события ленты (alpha 0…360, beta −180…180, gamma −90…90, как у W3C) для позы R. Обратна poseFromAngles. */
  function anglesFromPose(R) {
    var g0 = Math.atan2(-R[6], R[8]);                  // = gamma при cos(beta) > 0, иначе gamma ± 180°
    var flip = false;
    if (g0 >= Math.PI / 2) { g0 -= Math.PI; flip = true; } else if (g0 < -Math.PI / 2) { g0 += Math.PI; flip = true; }
    var cb = Math.sqrt(R[6] * R[6] + R[8] * R[8]) * (flip ? -1 : 1);
    var b = Math.atan2(R[7], cb), a;
    if (Math.abs(cb) > 1e-9) {
      a = Math.atan2(-R[1] / cb, R[4] / cb);
    } else {
      // телефон стоит ровно вертикально (beta = ±90°): alpha и gamma поворачивают вокруг одной оси — gamma берётся как есть
      a = R[7] > 0 ? Math.atan2(R[3], R[0]) - g0 : Math.atan2(R[3], R[0]) + g0;
    }
    var alpha = a * RAD;
    alpha = ((alpha % 360) + 360) % 360;
    var beta = b * RAD;
    if (beta >= 180) beta -= 360;
    return { alpha: alpha, beta: beta, gamma: g0 * RAD };
  }

  function mat3Mul(A, B) {
    var C = new Array(9);
    for (var i = 0; i < 3; i++) {
      for (var j = 0; j < 3; j++) C[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
    }
    return C;
  }

  function mat3T(A) { return [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]]; }

  /** Поворот на вектор (x, y, z), радианы (ось — направление, угол — длина). */
  function rotationOfVector(x, y, z) {
    var th = Math.sqrt(x * x + y * y + z * z);
    if (th < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    var kx = x / th, ky = y / th, kz = z / th, s = Math.sin(th), c = 1 - Math.cos(th);
    return [1 - c * (ky * ky + kz * kz), -s * kz + c * kx * ky, s * ky + c * kx * kz,
      s * kz + c * kx * ky, 1 - c * (kx * kx + kz * kz), -s * kx + c * ky * kz,
      -s * ky + c * kx * kz, s * kx + c * ky * kz, 1 - c * (kx * kx + ky * ky)];
  }

  /** Вектор поворота матрицы R, радианы. */
  function vectorOfRotation(R) {
    var cth = Math.max(-1, Math.min(1, (R[0] + R[4] + R[8] - 1) / 2)), th = Math.acos(cth);
    var v = [R[7] - R[5], R[2] - R[6], R[3] - R[1]];
    var k = th < 1e-9 ? 0.5 : th / (2 * Math.sin(th));
    return [v[0] * k, v[1] * k, v[2] * k];
  }

  /** Снять накопленную неортогональность (строки по Граму — Шмидту). */
  function orthonormalize(R) {
    var a = [R[0], R[1], R[2]], b = [R[3], R[4], R[5]];
    var la = Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
    a = [a[0] / la, a[1] / la, a[2] / la];
    var d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    b = [b[0] - d * a[0], b[1] - d * a[1], b[2] - d * a[2]];
    var lb = Math.sqrt(b[0] * b[0] + b[1] * b[1] + b[2] * b[2]);
    b = [b[0] / lb, b[1] / lb, b[2] / lb];
    return [a[0], a[1], a[2], b[0], b[1], b[2],
      a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }

  /** Разность курсов «поза A − поза B», градусы: поворот вокруг отвеса, ближайший к A·Bᵀ (плюс — A по часовой). */
  function yawBetweenPoses(A, B) {
    var m00 = A[0] * B[0] + A[1] * B[1] + A[2] * B[2], m01 = A[0] * B[3] + A[1] * B[4] + A[2] * B[5];
    var m10 = A[3] * B[0] + A[4] * B[1] + A[5] * B[2], m11 = A[3] * B[3] + A[4] * B[4] + A[5] * B[5];
    return Math.atan2(m01 - m10, m00 + m11) * RAD;
  }

  /* ==========================================================================
     Камера
     ========================================================================== */
  function checkArCapabilities() {
    const hasCamera = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    const hasOrientation = ('DeviceOrientationEvent' in window) || ('DeviceMotionEvent' in window);
    const isMobile = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    return hasCamera && hasOrientation && isMobile;
  }

  function stopStream(stream) {
    if (stream && stream.getTracks) stream.getTracks().forEach(function (t) { t.stop(); });
  }

  function videoTrack(stream) {
    var tracks = stream && stream.getVideoTracks ? stream.getVideoTracks() : null;
    return tracks && tracks.length ? tracks[0] : null;
  }

  function trackSettings(track) {
    try { return (track && typeof track.getSettings === 'function' && track.getSettings()) || {}; } catch (e) { return {}; }
  }

  function trackCapabilities(track) {
    try { return (track && typeof track.getCapabilities === 'function' && track.getCapabilities()) || {}; } catch (e) { return {}; }
  }

  function videoConstraints(extra) {
    return Object.assign({ width: { ideal: 1280 }, height: { ideal: 720 } }, extra);
  }

  /** Поток камеры или null, если не открылась (причина — в консоли). */
  function openVideo(extra) {
    return navigator.mediaDevices.getUserMedia({ video: videoConstraints(extra), audio: false }).catch(function (e) {
      console.warn('ar.js: camera open error', e);
      return null;
    });
  }

  /** Номер задней камеры из метки («camera 0, facing back» → 0) или null, если метка другого вида. */
  function backCameraNumber(label) {
    var m = BACK_CAMERA_LABEL_RE.exec(String(label || '').trim());
    return m ? parseInt(m[1], 10) : null;
  }

  /**
   * Главная задняя камера среди устройств enumerateDevices: наименьший номер в метке «camera N, facing back».
   * → { device: { label, n, deviceId } | null, candidates: [{ label, n, deviceId }], reason — словами }.
   */
  function pickPrimaryBackCamera(devices) {
    var res = { device: null, candidates: [], reason: '' };
    if (!devices) { res.reason = 'браузер не даёт список камер — камера браузера оставлена'; return res; }
    var cams = devices.filter(function (d) { return d && d.kind === 'videoinput'; });
    if (!cams.length) { res.reason = 'список камер пуст — камера браузера оставлена'; return res; }
    if (cams.every(function (d) { return !d.label; })) {
      res.reason = 'метки камер не видны — камера браузера оставлена';
      return res;
    }
    cams.forEach(function (d) {
      var n = backCameraNumber(d.label);
      if (n != null) res.candidates.push({ label: d.label, n: n, deviceId: d.deviceId });
    });
    if (!res.candidates.length) { res.reason = 'метки камер незнакомого вида — камера браузера оставлена'; return res; }
    res.candidates.sort(function (a, b) { return a.n - b.n; });
    res.device = res.candidates[0];
    res.reason = res.candidates.length > 1
      ? 'главная задняя камера — с наименьшим номером в метке (правила Android, CDD 2.2.7.2)'
      : 'задняя камера одна';
    return res;
  }

  function listCameras() {
    var md = navigator.mediaDevices;
    if (!md || typeof md.enumerateDevices !== 'function') return Promise.resolve(null);
    return Promise.resolve().then(function () { return md.enumerateDevices(); }).catch(function (e) {
      console.warn('ar.js: enumerateDevices error', e);
      return null;
    });
  }

  function readJsonStore(key) {
    try {
      var raw = window.localStorage ? window.localStorage.getItem(key) : null;
      var o = raw ? JSON.parse(raw) : null;
      return (o && typeof o === 'object') ? o : null;
    } catch (e) { return null; }   // хранилища нет или запись испорчена
  }

  function writeJsonStore(key, value) {
    try {
      if (!window.localStorage) return false;
      if (value == null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      console.warn('ar.js: storage error', e);
      return false;
    }
  }

  /**
   * Открыть камеру AR — одна функция для AR и для входа SatContactCamera.open(): своего выбора камеры и своих настроек
   * потока у вызывающих нет, поэтому угол относится к той же камере, что открывает AR. Первый запрос идёт синхронно, в
   * том же вызове (у AR — прямо в нажатии «НАВЕСТИСЬ»): задняя камера, а главная камера прошлого входа — пожеланием
   * (ideal): если её номер устройства устарел, браузер возьмёт заднюю сам. Когда метки камер видны (разрешение есть),
   * открыта не главная задняя (pickPrimaryBackCamera) — открывается она (deviceId exact; не открылась — снова камера
   * браузера). Метки незнакомого вида — выбор не трогается. Размер потока — 1280×720 «как пожелание»; зум камеры — 1.
   * isCurrent() — нужен ли ещё поток (у AR — тот же вход): нет — поток закрывается, ответ null.
   * → Promise<{ stream, info } | null>; info — что открыто и почему (getCamera().choice). Поток закрывает вызвавший.
   */
  async function openArCamera(isCurrent) {
    var alive = typeof isCurrent === 'function' ? isCurrent : function () { return true; };
    var info = { rule: 'главная задняя — наименьший номер в метке «camera N, facing back»', firstLabel: '', choice: null,
      reason: '', candidates: [], reopened: false, zoomAtOpen: null, zoomSetTo1: false };
    var saved = readJsonStore(CAMERA_STORE_KEY);
    var first = { facingMode: 'environment' };
    if (saved && typeof saved.deviceId === 'string' && saved.deviceId) first.deviceId = { ideal: saved.deviceId };
    var stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(first), audio: false });
    if (!alive()) { stopStream(stream); return null; }
    info.firstLabel = (videoTrack(stream) || {}).label || '';
    var pick = pickPrimaryBackCamera(await listCameras());
    if (!alive()) { stopStream(stream); return null; }
    info.reason = pick.reason;
    info.candidates = pick.candidates.map(function (c) { return c.label; });
    if (pick.device) {
      info.choice = pick.device.label;
      var curId = trackSettings(videoTrack(stream)).deviceId;
      var same = (curId && curId === pick.device.deviceId) || (!curId && info.firstLabel === pick.device.label);
      if (!same) {
        // две камеры сразу телефон может не открыть: сначала закрыть нынешнюю
        stopStream(stream);
        var better = await openVideo({ deviceId: { exact: pick.device.deviceId } });
        if (!better) {
          info.reason += '; главная не открылась — снова камера браузера';
          better = await openVideo(first);
        } else {
          info.reopened = true;
        }
        if (!alive()) { stopStream(better); return null; }
        if (!better) throw new Error('камера не открылась повторно');
        stream = better;
      }
      if (pick.device.deviceId) writeJsonStore(CAMERA_STORE_KEY, { deviceId: pick.device.deviceId, label: pick.device.label });
    }
    // зум 1: угол обзора камеры и его запись — при обычном виде, без увеличения
    var track = videoTrack(stream), st = trackSettings(track), cap = trackCapabilities(track);
    info.zoomAtOpen = st.zoom > 0 ? st.zoom : null;
    if (st.zoom > 0 && st.zoom !== 1 && cap.zoom && cap.zoom.min <= 1 && cap.zoom.max >= 1 && typeof track.applyConstraints === 'function') {
      try {
        await track.applyConstraints({ advanced: [{ zoom: 1 }] });
        info.zoomSetTo1 = true;
      } catch (e) {
        console.warn('ar.js: camera zoom 1 error', e);
      }
      if (!alive()) { stopStream(stream); return null; }
    }
    return { stream: stream, info: info };
  }

  /** Ключ камеры потока: метка и размер кадра (длинная × короткая) — по кадру видео video, без него — по настройке дорожки. */
  function streamCameraKey(stream, video) {
    var t = videoTrack(stream);
    if (!t) return null;
    var st = trackSettings(t);
    var w = video && video.videoWidth > 0 ? video.videoWidth : st.width;
    var h = video && video.videoHeight > 0 ? video.videoHeight : st.height;
    return cameraFovKey(t.label || '', w, h);
  }

  /** Камера AR этого входа: openArCamera; из AR вышли, пока она открывалась, — поток закрыт. */
  async function startCamera(session) {
    cameraInfo = null;
    var alive = function () { return session === arSession && active; };
    try {
      var res = await openArCamera(alive);
      if (!res) return;
      cameraInfo = res.info;
      cameraStream = res.stream;
      elVideo.srcObject = cameraStream;
      await elVideo.play();
      if (alive()) onCameraReady();
    } catch (e) {
      if (!alive()) return;
      console.error('ar.js: camera error', e);
      showFallback();
    }
    if (alive() && calibState === 'calibrating') updateCalibButtons();
  }

  /** Камера работает: её метка, настройки и возможности — в cameraInfo; зум камеры — для лупы. */
  function onCameraReady() {
    var track = videoTrack(cameraStream);
    var st = trackSettings(track);
    var cap = trackCapabilities(track);
    if (cameraInfo) {
      cameraInfo.label = (track && track.label) || '';
      cameraInfo.settings = { width: st.width, height: st.height, frameRate: st.frameRate, zoom: st.zoom,
        facingMode: st.facingMode };
      cameraInfo.capabilities = {
        zoom: cap.zoom ? { min: cap.zoom.min, max: cap.zoom.max, step: cap.zoom.step } : null,
        torch: cap.torch === true,
        focusDistance: cap.focusDistance ? { min: cap.focusDistance.min, max: cap.focusDistance.max } : null,
        focusMode: cap.focusMode || null,
        width: cap.width ? cap.width.max : null,
        height: cap.height ? cap.height.max : null
      };
    }
    var base = st.zoom > 0 ? st.zoom : 1;
    zoomState = {
      supported: !!(cap.zoom && cap.zoom.max > base && track && typeof track.applyConstraints === 'function'),
      base: base, max: cap.zoom && cap.zoom.max > 0 ? cap.zoom.max : base, requested: base, screen: 1
    };
    setMagnifier(1);
    satcamCameraReady();            // 5-15: кнопка угла; данные помощника ждали камеру — применить
  }

  function stopCamera() {
    if (cameraStream) {
      stopStream(cameraStream);
      cameraStream = null;
    }
    if (elVideo) {
      elVideo.srcObject = null;
      elVideo.style.transform = '';
    }
    zoomState = { supported: false, base: 1, max: 1, requested: 1, screen: 1 };
  }

  /* ==========================================================================
     Угол обзора камеры: сохранённый для этой камеры (поле source — откуда он) или обычный DEFAULT_FOV_LONG_DEG.
     Хранение — отдельно от версий сайта (слово владельца: «чтобы обновление программы углы не затёрло»):
     - ключ постоянный, без версии сайта и без CACHE_VERSION; запись — документ
       { format: FOV_STORE_FORMAT, cameras: { "<метка камеры>|<длинная>x<короткая>": { fov, source, at, … } } };
       будущая версия кода читает старый формат и переводит его, а не стирает;
     - две копии: localStorage (FOV_STORE_KEY) и своя база IndexedDB (FOV_IDB_NAME, не база плиток карты); при входе
       в AR читаются обе, недостающая восстанавливается из другой, отставшая — дописывается;
     - стирается запись только явным сбросом (forget); испорченная копия или копия нового формата не применяется и не
       трогается — о ней сказано в getCamera().fovStore и в консоли;
     - у каждой явной записи — номер seq (на 1 больше всех номеров обеих копий), у сброса — отметка
       forgotten: { ключ: { seq, at } }: из двух записей камеры берётся та, чей номер больше, и только при равных
       номерах (записи до номеров) — более поздняя по времени at. Часы телефона могут спешить: время записи не решает,
       если одна копия не записалась (задача 5-11, уточнение 8); такая копия названа в fovStore.problems и в ответе
       записи, а при следующем входе её допишет другая копия.
     Вход для записи угла (заводские данные телефона и т. п.): window.SatContactCamera — в конце файла.
     ========================================================================== */
  function streamSize() {
    return { w: elVideo ? elVideo.videoWidth : 0, h: elVideo ? elVideo.videoHeight : 0 };
  }

  function cameraLabel() {
    var t = videoTrack(cameraStream);
    return (t && t.label) || '';
  }

  /** Ключ угла камеры: метка камеры и размер кадра потока (длинная × короткая); null — размера нет. */
  function cameraFovKey(label, streamW, streamH) {
    if (!(streamW > 0 && streamH > 0)) return null;
    return (label || 'камера') + '|' + Math.max(streamW, streamH) + 'x' + Math.min(streamW, streamH);
  }

  /** Ключ камеры, что сейчас в AR; null — кадра ещё нет. */
  function fovKey() {
    var s = streamSize();
    return cameraFovKey(cameraLabel(), s.w, s.h);
  }

  function emptyFovDoc() {
    return { format: FOV_STORE_FORMAT, cameras: {} };
  }

  function cloneJson(o) {
    return JSON.parse(JSON.stringify(o));
  }

  /** Годная запись угла: объект с углом-числом в пределах FOV_MIN_DEG…FOV_MAX_DEG (строка «75» — не число). */
  function validFovEntry(e) {
    return !!(e && typeof e === 'object' && typeof e.fov === 'number' && isFinite(e.fov) &&
      e.fov >= FOV_MIN_DEG && e.fov <= FOV_MAX_DEG);
  }

  /**
   * Разбор копии (строка из localStorage или объект из IndexedDB) → { status, doc, error, format, converted }:
   * 'ok' — документ понятен (doc); 'missing' — записи нет; 'corrupt' — испорчена; 'newer' — формат новее этой версии.
   */
  function parseFovDoc(raw) {
    if (raw == null) return { status: 'missing', doc: null };
    var o = raw;
    if (typeof raw === 'string') {
      try { o = JSON.parse(raw); } catch (e) { return { status: 'corrupt', doc: null, error: 'не JSON' }; }
    }
    if (!o || typeof o !== 'object' || Array.isArray(o)) return { status: 'corrupt', doc: null, error: 'не объект' };
    if (o.format === undefined) {
      // вид до формата 1 (ветка до уточнения 5): словарь «ключ → { fov, … }» — переводится
      var cams = {};
      var keys = Object.keys(o);
      for (var i = 0; i < keys.length; i++) {
        if (!o[keys[i]] || typeof o[keys[i]] !== 'object') return { status: 'corrupt', doc: null, error: 'без поля format и не словарь камер' };
        cams[keys[i]] = o[keys[i]];
      }
      return { status: 'ok', doc: { format: FOV_STORE_FORMAT, cameras: cams }, converted: true };
    }
    if (typeof o.format !== 'number' || !isFinite(o.format) || o.format < 1) {
      return { status: 'corrupt', doc: null, error: 'поле format: ' + String(o.format) };
    }
    if (o.format > FOV_STORE_FORMAT) return { status: 'newer', doc: null, format: o.format };
    if (!o.cameras || typeof o.cameras !== 'object' || Array.isArray(o.cameras)) {
      return { status: 'corrupt', doc: null, error: 'нет словаря cameras' };
    }
    var doc = { format: FOV_STORE_FORMAT, cameras: Object.assign({}, o.cameras) };
    // отметки сброса: { ключ: { seq, at } }; негодные отметки не берутся (о них — не важно: они только мешали бы)
    if (o.forgotten && typeof o.forgotten === 'object' && !Array.isArray(o.forgotten)) {
      Object.keys(o.forgotten).forEach(function (k) {
        var g = o.forgotten[k];
        if (g && typeof g === 'object' && fovEntrySeq(g) > 0) {
          doc.forgotten = doc.forgotten || {};
          doc.forgotten[k] = { seq: fovEntrySeq(g), at: typeof g.at === 'string' ? g.at : '' };
        }
      });
    }
    return { status: 'ok', doc: doc };
  }

  /** Номер записи (seq) — целое ≥ 1; у записей до номеров — 0. */
  function fovEntrySeq(e) {
    return e && typeof e.seq === 'number' && isFinite(e.seq) && e.seq >= 1 ? Math.floor(e.seq) : 0;
  }

  /**
   * Какая из двух записей камеры новее: по номеру записи seq; при равных номерах (записи до номеров) — по полю at
   * (время ISO); запись без него старше любой с ним.
   */
  function laterFovEntry(a, b) {
    if (!a) return b;
    if (!b) return a;
    var sa = fovEntrySeq(a), sb = fovEntrySeq(b);
    if (sa !== sb) return sb > sa ? b : a;
    var ta = typeof a.at === 'string' ? a.at : '', tb = typeof b.at === 'string' ? b.at : '';
    return tb > ta ? b : a;
  }

  /**
   * Общий документ — только годные записи: у каждой камеры — более новая из годных (laterFovEntry). Негодная запись
   * (угол вне пределов, не число) не побеждает годную ни при каком времени и в общий документ не идёт: её копия хранит
   * её как была (st.keep, fovCopyTarget), состояние хранения и консоль о ней говорят (noteFovCopy). Отметка сброса
   * (forgotten) новее записи камеры — записи нет; запись новее отметки — отметка больше не нужна.
   */
  function mergeFovDocs(docs) {
    var out = emptyFovDoc(), gone = {};
    docs.forEach(function (d) {
      if (!d) return;
      Object.keys(d.cameras).forEach(function (k) {
        var e = d.cameras[k];
        if (validFovEntry(e)) out.cameras[k] = laterFovEntry(out.cameras[k], e);
      });
      Object.keys(d.forgotten || {}).forEach(function (k) { gone[k] = laterFovEntry(gone[k], d.forgotten[k]); });
    });
    Object.keys(gone).forEach(function (k) {
      var e = out.cameras[k];
      if (e && laterFovEntry(gone[k], e) === e) return;   // запись после сброса
      delete out.cameras[k];
      out.forgotten = out.forgotten || {};
      out.forgotten[k] = gone[k];
    });
    return out;
  }

  /** Наибольший номер записи в документах (записи камер, негодные тоже, и отметки сброса). */
  function maxFovSeq(docs) {
    var m = 0;
    docs.forEach(function (d) {
      if (!d) return;
      [d.cameras || {}, d.forgotten || {}].forEach(function (map) {
        Object.keys(map).forEach(function (k) { m = Math.max(m, fovEntrySeq(map[k])); });
      });
    });
    return m;
  }

  /**
   * Копии расходятся у камеры, и номер записи решил не так, как решило бы время (часы телефона шли иначе или копия
   * в прошлый раз не записалась) — строка в состоянии хранения: что взято и что нет.
   */
  function noteFovConflicts(st, local, idb) {
    if (!(local && local.status === 'ok' && idb && idb.status === 'ok')) return;
    var a = local.doc.cameras, b = idb.doc.cameras;
    // запись камеры в одной копии старше сброса в другой (сброс в эту копию в прошлый раз не записался) — не взята
    [[local, idb, 'localStorage', 'IndexedDB'], [idb, local, 'IndexedDB', 'localStorage']].forEach(function (q) {
      var gone = q[1].doc.forgotten || {};
      Object.keys(gone).forEach(function (k) {
        var e = q[0].doc.cameras[k];
        if (!validFovEntry(e) || laterFovEntry(gone[k], e) === e) return;
        st.problems.push('у камеры «' + k + '» в ' + q[2] + ' осталась запись ' + e.fov + '° (№' + fovEntrySeq(e) + '), а в ' + q[3] +
          ' — сброс новее (№' + fovEntrySeq(gone[k]) + '): запись не взята');
      });
    });
    Object.keys(a).forEach(function (k) {
      var x = a[k], y = b[k];
      if (!validFovEntry(x) || !validFovEntry(y) || JSON.stringify(x) === JSON.stringify(y)) return;
      var win = laterFovEntry(x, y), lose = win === x ? y : x;
      var tw = typeof win.at === 'string' ? win.at : '', tl = typeof lose.at === 'string' ? lose.at : '';
      if (fovEntrySeq(win) === fovEntrySeq(lose) || !(tl > tw)) return;
      st.problems.push('у камеры «' + k + '» копии расходились: взят угол ' + win.fov + '° (' + (win === x ? 'localStorage' : 'IndexedDB') +
        ', запись №' + fovEntrySeq(win) + '), а не ' + lose.fov + '° (' + (win === x ? 'IndexedDB' : 'localStorage') + ', запись №' +
        fovEntrySeq(lose) + ', время записи позже: ' + tl + ') — новее запись с бо́льшим номером');
      console.warn('ar.js: camera FOV store: copies disagree for «' + k + '» — took write #' + fovEntrySeq(win) + ' over a later-dated #' + fovEntrySeq(lose));
    });
  }

  /** Негодные записи камер понятной копии → { ключ: запись } — сами записи, как лежат. */
  function invalidFovEntries(copy) {
    var out = {};
    var cams = copy && copy.status === 'ok' && copy.doc ? copy.doc.cameras : {};
    Object.keys(cams).forEach(function (k) { if (!validFovEntry(cams[k])) out[k] = cams[k]; });
    return out;
  }

  /**
   * Что лежит в копии which ('local' | 'idb') после записи: годные записи общего документа и негодные записи самой копии
   * (st.keep[which]) как были — код их не стирает и годной записью не заменяет; заменяет или стирает негодную запись
   * только явная запись угла этой камеры или сброс (writeFovCopies).
   */
  function fovCopyTarget(st, which) {
    var cams = cloneJson(st.doc.cameras);
    var keep = st.keep[which];
    Object.keys(keep).forEach(function (k) { cams[k] = keep[k]; });
    var out = { format: FOV_STORE_FORMAT, cameras: cams };
    if (st.doc.forgotten && Object.keys(st.doc.forgotten).length) out.forgotten = cloneJson(st.doc.forgotten);
    return out;
  }

  /** Негодная запись для журнала: «угол 500», «угол "abc"», «запись null». */
  function describeFovEntry(e) {
    var isObj = !!(e && typeof e === 'object');
    var v = isObj ? e.fov : e, s;
    try { s = JSON.stringify(v); } catch (err) { s = undefined; }
    return (isObj ? 'угол ' : 'запись ') + (s === undefined ? String(v) : s);
  }

  /** Документ одной строкой с ключами по порядку — чтобы сравнить две копии. */
  function canonicalFovJson(doc) {
    if (!doc) return '';
    var keys = Object.keys(doc.cameras).sort();
    var gone = doc.forgotten || {}, gk = Object.keys(gone).sort();
    return JSON.stringify([doc.format, keys.map(function (k) { return [k, doc.cameras[k]]; }),
      gk.map(function (k) { return [k, fovEntrySeq(gone[k]), gone[k].at || '']; })]);
  }

  function readLocalFovCopy() {
    try {
      if (!window.localStorage) return { status: 'unavailable', doc: null };
      return parseFovDoc(window.localStorage.getItem(FOV_STORE_KEY));
    } catch (e) {
      return { status: 'unavailable', doc: null, error: String(e) };
    }
  }

  function writeLocalFovCopy(doc) {
    try {
      window.localStorage.setItem(FOV_STORE_KEY, JSON.stringify(doc));
      return true;
    } catch (e) {
      console.warn('ar.js: camera FOV store (localStorage) write error', e);
      return false;
    }
  }

  /** База IndexedDB угла камер (открывается на одну операцию) или null — её нет или не открылась. */
  function openFovDb() {
    return new Promise(function (resolve) {
      var idb = window.indexedDB;
      if (!idb || typeof idb.open !== 'function') { resolve(null); return; }
      var req;
      try { req = idb.open(FOV_IDB_NAME, 1); } catch (e) { resolve(null); return; }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(FOV_IDB_STORE)) db.createObjectStore(FOV_IDB_STORE);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { resolve(null); };
      req.onblocked = function () { resolve(null); };
    });
  }

  function readIdbFovCopy() {
    return openFovDb().then(function (db) {
      if (!db) return { status: 'unavailable', doc: null };
      return new Promise(function (resolve) {
        try {
          var rq = db.transaction(FOV_IDB_STORE, 'readonly').objectStore(FOV_IDB_STORE).get(FOV_IDB_RECORD);
          rq.onsuccess = function () { resolve(parseFovDoc(rq.result === undefined ? null : rq.result)); };
          rq.onerror = function () { resolve({ status: 'unavailable', doc: null, error: 'ошибка чтения' }); };
        } catch (e) {
          resolve({ status: 'unavailable', doc: null, error: String(e) });
        }
      }).then(function (r) {
        try { db.close(); } catch (e) { /* уже закрыта */ }
        return r;
      });
    });
  }

  function writeIdbFovCopy(doc) {
    return openFovDb().then(function (db) {
      if (!db) return false;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(FOV_IDB_STORE, 'readwrite');
          tx.objectStore(FOV_IDB_STORE).put(cloneJson(doc), FOV_IDB_RECORD);
          tx.oncomplete = function () { resolve(true); };
          tx.onerror = function () { resolve(false); };
          tx.onabort = function () { resolve(false); };
        } catch (e) {
          resolve(false);
        }
      }).then(function (ok) {
        try { db.close(); } catch (e) { /* уже закрыта */ }
        if (!ok) console.warn('ar.js: camera FOV store (IndexedDB) write error');
        return ok;
      });
    });
  }

  function noteFovCopy(st, name, copy, keep) {
    if (copy.status === 'corrupt') {
      st.problems.push(name + ': запись испорчена (' + copy.error + ') — не применена и не тронута');
      console.warn('ar.js: camera FOV store: ' + name + ' copy is corrupt (' + copy.error + ') — kept, not applied');
    } else if (copy.status === 'newer') {
      st.problems.push(name + ': запись новее этой версии сайта (формат ' + copy.format + ') — не применена и не тронута');
      console.warn('ar.js: camera FOV store: ' + name + ' copy has newer format ' + copy.format + ' — kept, not applied');
    } else if (copy.converted) {
      st.problems.push(name + ': запись без поля format переведена в формат ' + FOV_STORE_FORMAT);
    }
    // негодные записи камер в понятной копии: не применяются и не стираются — о них сказано
    Object.keys(keep || {}).forEach(function (k) {
      var what = describeFovEntry(keep[k]);
      st.problems.push(name + ': у камеры «' + k + '» негодная запись (' + what + ') — не применена и не тронута');
      console.warn('ar.js: camera FOV store: ' + name + ' has an invalid entry for «' + k + '» (' + what + ') — kept, not applied');
    });
  }

  /** Копию можно писать: она понятна или её нет. Испорченную, новую по формату и недоступную код не трогает. */
  function fovCopyWritable(copy) {
    return copy.status === 'ok' || copy.status === 'missing';
  }

  /**
   * Записать общий документ в обе копии (те, что можно писать); негодные записи каждой копии остаются как были. Явное
   * действие по камерам explicitKeys — запись угла (action 'запись') или сброс ('сброс') — заменяет или стирает и их,
   * в обеих копиях; об этом — в состоянии хранения. → { local, idb }: 'записана' | 'ошибка' | 'не тронута'.
   */
  function writeFovCopies(st, explicitKeys, action) {
    var res = { local: 'не тронута', idb: 'не тронута' };
    var dropped = { local: [], idb: [] };
    // копия не записалась — в ней прежние записи: строка в состоянии хранения и в ответе (res.problems); при следующем
    // входе копии сведутся по номеру записи, и отставшую допишет другая
    var what = action + ' камер' + ((explicitKeys || []).length === 1 ? 'ы' : '') + ' «' + (explicitKeys || []).join('», «') + '»';
    function noteFailed(name) {
      var line = name + ': не записалась (' + what + ') — в ней прежние записи; угол действует, при следующем входе её допишет другая копия';
      st.problems.push(line);
      res.problems = (res.problems || []).concat([line]);
    }
    (explicitKeys || []).forEach(function (k) {
      ['local', 'idb'].forEach(function (w) {
        if (Object.prototype.hasOwnProperty.call(st.keep[w], k)) { delete st.keep[w][k]; dropped[w].push(k); }
      });
    });
    function noteDropped(name, w) {
      dropped[w].forEach(function (k) {
        st.problems.push(name + ': негодная запись камеры «' + k + '» ' + (action === 'сброс' ? 'стёрта сбросом' : 'заменена новым углом'));
      });
    }
    if (fovCopyWritable(st.local)) {
      var ldoc = fovCopyTarget(st, 'local');
      res.local = writeLocalFovCopy(ldoc) ? 'записана' : 'ошибка';
      if (res.local === 'записана') { st.local = { status: 'ok', doc: ldoc }; noteDropped('localStorage', 'local'); }
      else noteFailed('localStorage');
    }
    var idbJob = Promise.resolve();
    if (fovCopyWritable(st.idb)) {
      var idoc = fovCopyTarget(st, 'idb');
      idbJob = writeIdbFovCopy(idoc).then(function (ok) {
        res.idb = ok ? 'записана' : 'ошибка';
        if (ok) { st.idb = { status: 'ok', doc: idoc }; noteDropped('IndexedDB', 'idb'); }
        else noteFailed('IndexedDB');
      });
    }
    return idbJob.then(function () { return res; });
  }

  /**
   * Прочитать обе копии угла камер: localStorage — сразу (угол действует с первого кадра), IndexedDB — следом; затем
   * свести их (у каждой камеры — более новая из годных записей) и дописать недостающую или отставшую копию; негодные
   * записи копий остаются в них как были. → состояние хранения.
   */
  function loadFovStore() {
    var local = readLocalFovCopy();
    // keep — негодные записи каждой копии: лежат в ней как были (fovCopyTarget), пока их не заменит явное действие;
    // explicit — углы, записанные (set), пока шло чтение копий
    var st = { doc: mergeFovDocs([local.status === 'ok' ? local.doc : null]), local: local,
      idb: { status: 'reading', doc: null }, keep: { local: invalidFovEntries(local), idb: {} }, explicit: {},
      restored: [], problems: [], ready: null };
    noteFovCopy(st, 'localStorage', local, st.keep.local);
    fovStore = st;
    st.ready = readIdbFovCopy().then(function (idb) {
      st.idb = idb;
      st.keep.idb = invalidFovEntries(idb);
      noteFovCopy(st, 'IndexedDB', idb, st.keep.idb);
      st.doc = mergeFovDocs([local.status === 'ok' ? local.doc : null, idb.status === 'ok' ? idb.doc : null]);
      noteFovConflicts(st, local, idb);
      // угол, записанный, пока шло чтение, — последнее слово для своей камеры: номер записи — больше всех номеров обеих
      // копий, время записи в копии (часы телефона могли идти иначе) его не перебивает
      Object.keys(st.explicit).forEach(function (k) {
        var e = st.explicit[k];
        delete e.seq;
        e.seq = nextFovSeq(st);
        st.doc.cameras[k] = e;
        if (st.doc.forgotten) { delete st.doc.forgotten[k]; if (!Object.keys(st.doc.forgotten).length) delete st.doc.forgotten; }
      });
      st.explicit = null;
      var jobs = [];
      var copies = [['localStorage', 'local'], ['IndexedDB', 'idb']];
      copies.forEach(function (c) {
        var copy = st[c[1]];
        if (!fovCopyWritable(copy)) return;
        var doc = fovCopyTarget(st, c[1]);
        var hasData = Object.keys(doc.cameras).length > 0 || !!doc.forgotten;
        var stale = copy.status === 'ok' && (copy.converted || canonicalFovJson(copy.doc) !== canonicalFovJson(doc));
        if (!(hasData && (copy.status === 'missing' || stale))) return;
        var restoring = copy.status === 'missing';
        jobs.push((c[1] === 'local' ? Promise.resolve(writeLocalFovCopy(doc)) : writeIdbFovCopy(doc)).then(function (ok) {
          if (!ok) { st.problems.push(c[0] + ': не записалась'); return; }
          st[c[1]] = { status: 'ok', doc: doc };
          st.restored.push(c[0] + (restoring ? ': восстановлена из другой копии' : ': дописана до общей'));
        }));
      });
      return Promise.all(jobs).then(function () { return st; });
    }, function (e) {
      st.idb = { status: 'unavailable', doc: null, error: String(e) };
      st.explicit = null;
      return st;
    });
    return st;
  }

  function fovStoreState() {
    return fovStore || loadFovStore();
  }

  /** Сохранённый угол этой камеры, если он годен: { fov, source, at, … } или null. */
  function storedFov() {
    var k = fovKey();
    var e = k && fovStore ? fovStore.doc.cameras[k] : null;
    return validFovEntry(e) ? e : null;
  }

  /** Угол обзора по длинной стороне кадра потока, которым сейчас считаются метки и линии. */
  function currentFovLongDeg() {
    var u = storedFov();
    return u ? u.fov : DEFAULT_FOV_LONG_DEG;
  }

  /**
   * Записать угол обзора камеры (обе копии). key — ключ камеры (cameraFovKey); fov — угол по длинной стороне кадра
   * потока, FOV_MIN_DEG…FOV_MAX_DEG; source — откуда угол: 'auto' (замер 5-11, снят), 'exif', 'webxr', 'user' и т. п.;
   * extra — что ещё сохранить (разброс, число замеров). Угол действует сразу; копии пишутся, когда прочитаны обе.
   * → Promise<{ ok, key, entry, copies: { local, idb } } | { ok: false, reason }>.
   */
  function setCameraFov(key, fov, source, extra) {
    if (!key || typeof key !== 'string') return Promise.resolve({ ok: false, key: key || null, reason: 'нет ключа камеры' });
    if (!(typeof fov === 'number' && fov >= FOV_MIN_DEG && fov <= FOV_MAX_DEG)) {
      return Promise.resolve({ ok: false, key: key, reason: 'угол вне ' + FOV_MIN_DEG + '…' + FOV_MAX_DEG + '°' });
    }
    var st = fovStoreState();
    var entry = Object.assign({}, extra && typeof extra === 'object' ? extra : {},
      { fov: Math.round(fov * 100) / 100, source: String(source || 'unknown'), at: new Date().toISOString() });
    delete entry.seq;
    st.doc.cameras[key] = entry;
    if (st.explicit) st.explicit[key] = entry;
    return st.ready.then(function () {
      // явная запись — последнее слово для этой камеры, какое бы время ни стояло в копиях: номер записи — больше всех
      // номеров обеих копий; в обеих копиях — новая запись (и вместо негодной, если была); отметка сброса снята
      if (!fovEntrySeq(entry)) entry.seq = nextFovSeq(st);
      st.doc.cameras[key] = entry;
      if (st.doc.forgotten) { delete st.doc.forgotten[key]; if (!Object.keys(st.doc.forgotten).length) delete st.doc.forgotten; }
      return writeFovCopies(st, [key], 'запись').then(function (copies) { return fovAnswer({ ok: true, key: key, entry: cloneJson(entry) }, copies); });
    });
  }

  /** Номер следующей явной записи или сброса: на 1 больше всех номеров (общий документ и обе копии как прочитаны). */
  function nextFovSeq(st) {
    return maxFovSeq([st.doc, st.local && st.local.doc, st.idb && st.idb.doc]) + 1;
  }

  /** Ответ записи или сброса: копии и, если какая-то не записалась, — строки о ней (problems). */
  function fovAnswer(base, copies) {
    var problems = copies.problems || [];
    delete copies.problems;
    base.copies = copies;
    base.problems = problems;
    return base;
  }

  /**
   * Стереть угол камеры — только по явному действию человека (сброс): из общего документа и из обеих копий, и годную, и
   * негодную запись. → Promise<{ ok, key, removed, copies }>.
   */
  function forgetCameraFov(key) {
    var st = fovStoreState();
    return st.ready.then(function () {
      var has = function (m) { return Object.prototype.hasOwnProperty.call(m, key); };
      if (!key || !(has(st.doc.cameras) || has(st.keep.local) || has(st.keep.idb))) return { ok: true, key: key || null, removed: false };
      delete st.doc.cameras[key];
      // отметка сброса с номером: копия, где сброс не записался, при следующем входе угол не вернёт
      st.doc.forgotten = st.doc.forgotten || {};
      st.doc.forgotten[key] = { seq: nextFovSeq(st), at: new Date().toISOString() };
      return writeFovCopies(st, [key], 'сброс').then(function (copies) { return fovAnswer({ ok: true, key: key, removed: true }, copies); });
    });
  }

  /** Состояние хранения для журнала: копии, что восстановлено, что не так. */
  function fovStoreStatus() {
    var st = fovStore;
    if (!st) return null;
    return { format: FOV_STORE_FORMAT, local: st.local.status, idb: st.idb.status, cameras: Object.keys(st.doc.cameras),
      restored: st.restored.slice(), problems: st.problems.slice() };
  }

  /* ==========================================================================
     Данные помощника «Камера SatContact» (задача 5-15; договор передачи — android-helper/FORMAT.md, версия 1).
     Помощник для Android открывает сайт адресом <origin>/satcontact/#satcam=v1.<base64url JSON>.<CRC-32>: в JSON — камеры
     телефона (тангенсы половин углов той области матрицы, из которой поток берёт кадр) и модель телефона. Здесь:
     - чтение адреса при загрузке страницы и по hashchange; прочитанный #satcam=… сразу стирается из адреса
       (history.replaceState), путь и «?…» остаются;
     - разбор и отказы (FORMAT.md §2, §6, §7). Данные из адреса — чужой ввод: дальше идут только известные поля
       (satcamNormalize), строки — урезанные и без управляющих знаков, на экран — только текстом (textContent);
     - хранение принятых данных: одна копия, localStorage SATCAM_STORE_KEY — постоянный ключ без версии сайта (сам угол
       хранится в двух копиях, раздел «Угол обзора камеры»; потерянные данные человек пришлёт из помощника заново);
     - применение — когда камера AR открыта и кадр есть: сверка списка камер и модели телефона (§5), вариант под поток
       (§4.3: размер, затем отношение сторон; частота — ближайшая, без перехода к соседнему варианту), что брать (§4.6:
       картинка с q ≥ SATCAM_MIN_SCORE; иначе cr:1; иначе vs:0 с пометкой «картинкой не проверен»), угол →
       setCameraFov(ключ, угол, 'android', …). Свежий приём перекрывает прежний угол этой камеры от любого источника;
       к одной камере данные одного приёма применяются один раз; после сброса угла — не применяются, пока не придут заново;
     - показ: кнопка угла в верхней полосе AR, карточка угла (полные слова, причина отказа, сброс с подтверждением,
       ссылка на помощника — только на Android и только на двух сайтах SatContact), полоса «данные приняты / не приняты»
       вне AR;
     - события приёма (последние SATCAM_EVENTS_MAX, без времени) — для журнала: SatContactAr.getHelper().
     ========================================================================== */
  function satcamFail(code, reason) {
    return { ok: false, code: code, reason: reason };
  }

  /** Строка из чужих данных — только текстом: без управляющих и невидимых знаков, не длиннее max. */
  function satcamText(v, max) {
    if (typeof v !== 'string') return '';
    var lim = max || SATCAM_TEXT_MAX, out = '';
    for (var i = 0; i < v.length && out.length < lim; i++) {
      var ch = v.charCodeAt(i);
      var hidden = ch < 32 || (ch >= 127 && ch <= 159) || (ch >= 0x200B && ch <= 0x200F) || (ch >= 0x202A && ch <= 0x202E) ||
        (ch >= 0x2060 && ch <= 0x206F) || ch === 0xFEFF;
      if (!hidden) out += v.charAt(i);
    }
    return out.trim();
  }

  function satcamNum(v) {
    return typeof v === 'number' && isFinite(v) ? v : null;
  }

  function satcamFlag(v) {
    return v === 1 ? 1 : (v === 0 ? 0 : null);
  }

  /** CRC-32 байтов (как zlib.crc32 и java.util.zip.CRC32): 8 знаков hex, нижний регистр. */
  function satcamCrc32(bytes) {
    var c, crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) {
      c = (crc ^ bytes[i]) & 0xFF;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      crc = (crc >>> 8) ^ c;
    }
    return ((crc ^ 0xFFFFFFFF) >>> 0).toString(16).padStart(8, '0');
  }

  /**
   * Разбор строки передачи (FORMAT.md §2, §7): '#satcam=v1.<P>.<C>' или без «#».
   * → { ok: true, json — текст JSON, как его прислал помощник, data — объект } | { ok: false, code, reason — словами }.
   */
  function satcamDecode(hash) {
    var s = typeof hash === 'string' ? hash : '';
    if (s.charAt(0) === '#') s = s.slice(1);
    if (s.indexOf(SATCAM_KEY + '=') !== 0) return satcamFail('not-satcam', 'это не данные помощника');
    if (s.length > SATCAM_MAX_URL) return satcamFail('too-long', 'строка данных длиннее ' + SATCAM_MAX_URL + ' знаков');
    var ver = /^satcam=([^.]*)/.exec(s)[1];
    if (ver !== 'v' + SATCAM_VERSION) {
      // номер версии называется, только если это номер: начало присланной строки в слова отказа (и в журнал) не идёт
      return satcamFail('version', /^v[0-9]{1,4}$/.test(ver)
        ? 'версия передачи «' + ver + '» этому сайту незнакома — нужна v' + SATCAM_VERSION
        : 'строка данных не по образцу «satcam=v' + SATCAM_VERSION + '.…»');
    }
    var m = /^satcam=v1\.([A-Za-z0-9_-]+)\.([0-9a-f]{8})$/.exec(s);
    if (!m) return satcamFail('base64', 'строка данных испорчена (base64url)');
    if (typeof window.atob !== 'function' || typeof window.TextDecoder !== 'function') {
      return satcamFail('browser', 'этот браузер не умеет читать такие данные');
    }
    var b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
    if (b64.length % 4 === 1) return satcamFail('base64', 'строка данных испорчена (base64url)');
    while (b64.length % 4) b64 += '=';
    var bin;
    try { bin = window.atob(b64); } catch (e) { return satcamFail('base64', 'строка данных испорчена (base64url)'); }
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    if (satcamCrc32(bytes) !== m[2]) return satcamFail('crc', 'контрольная сумма не сходится — данные повреждены в пути');
    var json, data;
    try { json = new window.TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (e) { return satcamFail('utf8', 'текст данных испорчен (UTF-8)'); }
    try { data = JSON.parse(json); } catch (e) { return satcamFail('json', 'данные — не JSON'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return satcamFail('json', 'данные — не объект JSON');
    if (data.v !== SATCAM_VERSION) {
      return satcamFail('data-version', typeof data.v === 'number'
        ? 'версия данных ' + satcamText(String(data.v), 12) + ' этому сайту незнакома — нужна ' + SATCAM_VERSION
        : 'версия данных не названа числом');
    }
    return { ok: true, json: json, data: data };
  }

  /** Вариант угла из чужих данных → только известные поля; число не число — null; незнакомый вид варианта — нет варианта. */
  function satcamVariant(v) {
    if (!v || typeof v !== 'object') return null;
    if (v.src !== 'frame' && v.src !== 'calib' && v.src !== 'passport') return null;
    var o = { src: v.src, tw: satcamNum(v.tw), th: satcamNum(v.th) };
    if (v.fo === 'c' || v.fo === 'l') o.fo = v.fo;
    if (v.src === 'frame') {
      o.w = satcamNum(v.w);
      o.h = satcamNum(v.h);
      o.fps = satcamNum(v.fps);
      o.buf = v.buf === 'p' || v.buf === 'h' ? v.buf : null;
      o.vs = satcamFlag(v.vs);
      o.cr = satcamFlag(v.cr);
      if (v.img && typeof v.img === 'object') o.img = { tw: satcamNum(v.img.tw), th: satcamNum(v.img.th), q: satcamNum(v.img.q) };
    }
    return o;
  }

  /**
   * Данные помощника (разобранный JSON версии 1 или запись хранилища) → только известные поля в известных пределах:
   * { app, dev: { mk, md, sdk }, perm, cams: [{ n, f, ir, cv, ph?, z2?, fov?: [вариант] }] }. Незнакомые ключи пропадают.
   * → { ok: true, data } | { ok: false, code: 'shape', reason }.
   */
  function satcamNormalize(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return satcamFail('shape', 'данные — не объект JSON');
    var list = data.cams;
    if (!Array.isArray(list) || !list.length) return satcamFail('shape', 'в данных нет списка камер');
    if (list.length > SATCAM_MAX_CAMS) return satcamFail('shape', 'в данных больше ' + SATCAM_MAX_CAMS + ' камер');
    var cams = [], seen = {};
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      var good = !!c && typeof c === 'object' && typeof c.n === 'number' && c.n >= 0 && c.n <= 999 && Math.floor(c.n) === c.n &&
        !seen[c.n] && Object.prototype.hasOwnProperty.call(SATCAM_FACING, c.f) && satcamFlag(c.ir) !== null && satcamFlag(c.cv) !== null;
      if (!good) return satcamFail('shape', 'камера № ' + (i + 1) + ' в данных описана неверно');
      seen[c.n] = true;
      var cam = { n: c.n, f: c.f, ir: c.ir, cv: c.cv };
      var ph = satcamText(c.ph, 16), z2 = satcamText(c.z2, 16);
      if (ph) cam.ph = ph;
      if (z2) cam.z2 = z2;
      if (Array.isArray(c.fov)) cam.fov = c.fov.slice(0, SATCAM_MAX_VARIANTS).map(satcamVariant).filter(Boolean);
      cams.push(cam);
    }
    var dev = data.dev && typeof data.dev === 'object' ? data.dev : {};
    return { ok: true, data: { app: satcamText(data.app, 20), dev: { mk: satcamText(dev.mk), md: satcamText(dev.md), sdk: satcamNum(dev.sdk) },
      perm: data.perm === 1 ? 1 : 0, cams: cams } };
  }

  /** Метка камеры, как её пишет Chrome 158 (VideoCaptureCamera2.getName): «camera N, facing back[, infrared]». */
  function satcamLabelOf(cam) {
    return 'camera ' + cam.n + ', facing ' + SATCAM_FACING[cam.f] + (cam.ir ? ', infrared' : '');
  }

  function satcamEmptyDoc() {
    return { format: SATCAM_STORE_FORMAT, receipt: 0, data: null, applied: {}, reset: {}, seq: 0, events: [] };
  }

  /**
   * Запись хранилища → документ { format, receipt — номер приёма, data — принятые данные, applied и reset — { ключ камеры:
   * номер приёма } (к каким камерам данные этого приёма применены и у каких угол после него сброшен), seq, events —
   * последние события }. Записи нет, она испорчена или незнакомого формата — пустой документ.
   */
  function satcamReadDoc() {
    var doc = satcamEmptyDoc();
    var o = readJsonStore(SATCAM_STORE_KEY);
    if (!o || o.format !== SATCAM_STORE_FORMAT) return doc;
    if (typeof o.receipt === 'number' && isFinite(o.receipt) && o.receipt >= 0) doc.receipt = Math.floor(o.receipt);
    if (typeof o.seq === 'number' && isFinite(o.seq) && o.seq >= 0) doc.seq = Math.floor(o.seq);
    var norm = o.data ? satcamNormalize(o.data) : null;
    if (norm && norm.ok) doc.data = norm.data;
    ['applied', 'reset'].forEach(function (name) {
      var map = o[name];
      if (!map || typeof map !== 'object' || Array.isArray(map)) return;
      Object.keys(map).forEach(function (k) { if (typeof map[k] === 'number') doc[name][k] = map[k]; });
    });
    if (Array.isArray(o.events)) {
      doc.events = o.events.filter(function (e) { return !!e && typeof e === 'object' && !Array.isArray(e); }).slice(-SATCAM_EVENTS_MAX);
    }
    return doc;
  }

  /**
   * Состояние приёма на этой странице. reload — перечитать хранилище (его могла сменить другая вкладка или окно
   * SatContact: хранилище у них общее); не перечитывается, если прошлая запись не удалась — тогда верна память.
   */
  function satcamState(reload) {
    if (!satcam) {
      satcam = { doc: satcamReadDoc(), unsaved: false, checkedKey: null, busy: false, last: null, message: null,
        cardOpen: false, confirm: false, noticeTimer: null, noticeBound: false };
    } else if (reload && !satcam.unsaved) {
      satcam.doc = satcamReadDoc();
    }
    return satcam;
  }

  function satcamSave() {
    var st = satcamState();
    st.unsaved = !writeJsonStore(SATCAM_STORE_KEY, st.doc);
    return !st.unsaved;
  }

  /** Событие приёма — для журнала: номер по порядку, без времени; хранятся последние SATCAM_EVENTS_MAX. */
  function satcamEvent(ev) {
    var d = satcamState().doc;
    d.seq += 1;
    ev.seq = d.seq;
    d.events.push(ev);
    if (d.events.length > SATCAM_EVENTS_MAX) d.events.splice(0, d.events.length - SATCAM_EVENTS_MAX);
    return ev;
  }

  /**
   * Адрес страницы: в нём «#satcam=…» — принять данные и сразу стереть их из адреса (путь и «?…» остаются). Зовётся при
   * загрузке страницы и по hashchange. → true — данные в адресе были.
   */
  function satcamReadAddress() {
    var loc = window.location;
    if (!loc || typeof loc.hash !== 'string' || loc.hash.indexOf('#' + SATCAM_KEY + '=') !== 0) return false;
    var hash = loc.hash;
    var whole = typeof loc.href === 'string' ? loc.href.length : hash.length;
    var cleared = false;
    try {
      if (window.history && typeof window.history.replaceState === 'function') {
        window.history.replaceState(window.history.state === undefined ? null : window.history.state, '',
          String(loc.pathname || '/') + String(loc.search || ''));
        cleared = true;
      }
    } catch (e) {
      console.warn('ar.js: satcam: replaceState error', e);
    }
    if (!cleared) {
      try { loc.hash = ''; } catch (e2) { console.warn('ar.js: satcam: address not cleared', e2); }
    }
    satcamReceive(hash, whole);
    return true;
  }

  /** Приём строки передачи: разбор, отказ словами или запись данных; AR открыт и камера работает — применить сразу. */
  function satcamReceive(hash, wholeLength) {
    var st = satcamState(true);
    var res = wholeLength > SATCAM_MAX_URL
      ? satcamFail('too-long', 'адрес с данными длиннее ' + SATCAM_MAX_URL + ' знаков')
      : satcamDecode(hash);
    if (res.ok) res = satcamNormalize(res.data);
    if (!res.ok) {
      satcamEvent({ kind: 'receive', ok: false, code: res.code, reason: res.reason });
      satcamSave();
      satcamTell('Данные помощника не приняты: ' + res.reason + '. Угол камеры не изменён.', true);
      return res;
    }
    var d = st.doc, data = res.data;
    d.receipt += 1;
    d.data = data;
    d.applied = {};
    d.reset = {};
    satcamEvent({ kind: 'receive', ok: true, receipt: d.receipt, app: data.app, mk: data.dev.mk, md: data.dev.md, sdk: data.dev.sdk,
      perm: data.perm, cams: data.cams.map(satcamLabelOf),
      withFov: data.cams.filter(function (c) { return c.fov && c.fov.length; }).map(function (c) { return c.n; }) });
    satcamSave();
    st.checkedKey = null;
    st.last = null;
    if (active && cameraStream && fovKey()) {
      st.message = null;
      satcamApply(true);
    } else {
      satcamTell('Данные помощника «Камера SatContact» приняты' + (data.dev.md ? ' (' + data.dev.md + ', камер: ' + data.cams.length + ')' : '') +
        (active ? '. Угол камеры применится, когда откроется камера.' : '. Угол камеры применится при входе в AR.'), false);
    }
    return { ok: true, receipt: d.receipt };
  }

  /**
   * Слова человеку о приёме: в AR с открытой камерой — в карточке угла (она открывается); вне AR — полосой внизу страницы;
   * AR открыт, а камеры нет (ещё открывается или не открылась) — кнопки угла на экране нет, поэтому полосой поверх AR.
   */
  function satcamTell(text, bad) {
    var st = satcamState();
    st.message = { text: text, bad: !!bad };
    if (active && cameraStream && fovKey()) {
      st.cardOpen = true;
      st.confirm = false;
      updateFovUi();
      measureArrowSpace();
    } else {
      showSatcamNotice(text, bad, active);
    }
  }

  function showSatcamNotice(text, bad, overAr) {
    var st = satcamState();
    var el = document.getElementById('satcamNotice'), tx = document.getElementById('satcamNoticeText');
    if (!el || !tx) {
      // разметка ещё не разобрана (скрипт выполнен раньше неё) — показать, когда будет готова
      if (document.readyState === 'loading' && typeof document.addEventListener === 'function' && !st.noticeWaiting) {
        st.noticeWaiting = true;
        document.addEventListener('DOMContentLoaded', function () {
          if (document.getElementById('satcamNotice')) showSatcamNotice(text, bad, overAr);
        });
      }
      return;
    }
    tx.textContent = text;
    if (el.classList) {
      el.classList.toggle('satcam-notice--bad', !!bad);
      el.classList.toggle('satcam-notice--over-ar', !!overAr);
    }
    el.hidden = false;
    var close = document.getElementById('satcamNoticeClose');
    if (close && !st.noticeBound) {
      close.addEventListener('click', hideSatcamNotice);
      st.noticeBound = true;
    }
    if (st.noticeTimer) clearTimeout(st.noticeTimer);
    st.noticeTimer = setTimeout(hideSatcamNotice, SATCAM_NOTICE_MS);
  }

  function hideSatcamNotice() {
    var st = satcamState();
    if (st.noticeTimer) { clearTimeout(st.noticeTimer); st.noticeTimer = null; }
    var el = document.getElementById('satcamNotice');
    if (el) el.hidden = true;
  }

  /** Модель телефона, как её называет браузер (Chrome на Android — navigator.userAgentData), или null — не называет. */
  function satcamBrowserModel() {
    var uad = navigator.userAgentData;
    if (!uad || typeof uad.getHighEntropyValues !== 'function') return Promise.resolve(null);
    return Promise.resolve().then(function () { return uad.getHighEntropyValues(['model']); }).then(function (v) {
      return satcamText(v && v.model) || null;
    }).catch(function () { return null; });
  }

  /** Тангенс половины угла по длинной стороне потока с отношением сторон r (FORMAT.md §4.4) → угол, градусы. */
  function satcamFovLong(tw, th, r) {
    return 2 * Math.atan(r >= tw / th ? tw : th * r) * RAD;
  }

  /**
   * Решение по данным помощника для открытой камеры (FORMAT.md §4–6) — чистая функция.
   * cam: { label — метка дорожки, w, h — кадр потока, frameRate, devices — список enumerateDevices() или null,
   * model — модель телефона по браузеру или null }.
   * → { ok: true, fov — угол по длинной стороне потока, by: 'img' | 'cr' | 'vs0', q, match: 'size' | 'ratio', variant, n }
   *   | { ok: false, code, reason — словами }.
   */
  function satcamDecide(data, cam) {
    var again = 'снимите контрольные кадры в помощнике заново';
    // §5: модель телефона, если браузер её называет
    if (cam.model && cam.model !== data.dev.md) {
      return satcamFail('model', data.dev.md
        ? 'они сняты на другом телефоне (' + data.dev.md + '), а этот — ' + cam.model
        : 'в них не названа модель телефона, а этот — ' + cam.model);
    }
    // §5: список камер браузера — те же метки, что собраны по данным
    var inputs = (cam.devices || []).filter(function (d) { return d && d.kind === 'videoinput'; });
    var labels = inputs.map(function (d) { return typeof d.label === 'string' ? d.label.trim() : ''; });
    if (!labels.length || labels.every(function (l) { return !l; })) return satcamFail('no-list', 'браузер не показал список камер');
    var odd = labels.filter(function (l) { return !SATCAM_LABEL_RE.test(l); });
    if (odd.length) {
      return satcamFail('labels', 'метки камер в этом браузере другого вида («' + satcamText(odd[0]) + '») — данные помощника к ним не привязать');
    }
    var expected = data.cams.filter(function (c) { return c.cv === 1; }).map(satcamLabelOf);
    var extra = labels.filter(function (l) { return expected.indexOf(l) === -1; });
    if (extra.length) return satcamFail('cams-extra', 'у телефона есть камера «' + extra[0] + '», которой нет в данных помощника — ' + again);
    var missing = expected.filter(function (l) { return labels.indexOf(l) === -1; });
    if (missing.length) return satcamFail('cams-missing', 'браузер не показывает камеру «' + missing[0] + '» из данных помощника — ' + again);
    // §4.1: открытая камера
    var m = SATCAM_LABEL_RE.exec(String(cam.label || '').trim());
    var found = null;
    if (m) {
      data.cams.forEach(function (c) {
        if (c.n === parseInt(m[1], 10) && SATCAM_FACING[c.f] === m[2] && !!c.ir === !!m[3]) found = c;
      });
    }
    if (!found) return satcamFail('no-camera', 'открытой камеры («' + satcamText(String(cam.label || '')) + '») нет в данных помощника');
    var fov = found.fov || [];
    if (!fov.length) return satcamFail('no-fov', 'для этой камеры в них нет углов — ' + again);
    // §4.2–4.3: вариант под поток — размер, затем отношение сторон; частота — ближайшая
    var L = Math.max(cam.w, cam.h), S = Math.min(cam.w, cam.h), r = L / S;
    var frames = fov.filter(function (v) { return v.src === 'frame' && v.buf === 'p' && v.w > 0 && v.h > 0; });
    var match = 'size';
    var fit = frames.filter(function (v) { return Math.max(v.w, v.h) === L && Math.min(v.w, v.h) === S; });
    if (!fit.length) {
      match = 'ratio';
      fit = frames.filter(function (v) { return Math.abs((Math.max(v.w, v.h) / Math.min(v.w, v.h)) / r - 1) <= SATCAM_RATIO_TOL; });
    }
    if (!fit.length) {
      // §6: только паспорт или калибровка (или кадры не под этот поток) — урезает ли камера кадр, не известно
      var last = fov[fov.length - 1];
      var ref = last && last.tw > 0 && last.th > 0 ? satcamFovLong(last.tw, last.th, r) : NaN;
      var anyFrame = fov.some(function (x) { return x.src === 'frame'; });
      return satcamFail(anyFrame ? 'no-stream' : 'passport-only',
        (anyFrame ? 'в них нет контрольного кадра под поток ' + L + '×' + S : 'в них только паспорт камеры, без контрольных кадров') +
        (isFinite(ref) ? ' (по паспорту ' + formatDeg(ref) + ' — для справки)' : '') +
        ' — разрешите помощнику «Камера» и ' + again);
    }
    var fr = typeof cam.frameRate === 'number' && isFinite(cam.frameRate) ? cam.frameRate : null;
    var gap = function (v) { return fr === null || typeof v.fps !== 'number' ? Infinity : Math.abs(v.fps - fr); };
    var v = fit[0];
    fit.forEach(function (x) { if (gap(x) < gap(v)) v = x; });
    // §4.6: что брать
    var src, by;
    if (v.img && typeof v.img.q === 'number' && v.img.q >= SATCAM_MIN_SCORE && v.img.q <= 1) { src = v.img; by = 'img'; }
    else if (v.cr === 1) { src = v; by = 'cr'; }
    else if (v.vs === 0) { src = v; by = 'vs0'; }
    else {
      return satcamFail('crop-hidden', 'камера не показала урез кадра, а сравнение картинок не удалось — ' + again + ', телефон должен лежать неподвижно');
    }
    if (!(src.tw > 0 && src.th > 0)) return satcamFail('bad-numbers', 'числа угла в них неверны — ' + again);
    var deg = satcamFovLong(src.tw, src.th, r);
    if (!(isFinite(deg) && deg >= FOV_MIN_DEG && deg <= FOV_MAX_DEG)) {
      return satcamFail('range', 'угол по ним ' + (isFinite(deg) ? formatDeg(deg) : 'не число') + ' — вне ' + FOV_MIN_DEG + '…' + FOV_MAX_DEG + '°; ' + again);
    }
    return { ok: true, fov: deg, by: by, q: by === 'img' ? v.img.q : null, match: match, n: found.n,
      variant: { w: v.w, h: v.h, fps: v.fps, buf: v.buf } };
  }

  /**
   * Применить данные помощника к открытой камере, если они есть и к ней ещё не применялись (и угол после приёма не
   * сброшен). tell — сказать итог в карточке угла (данные пришли при открытом AR). Итог — запись угла или отказ словами
   * (satcam.last), событие для журнала; повтор того же отказа новым событием не пишется и карточку не открывает.
   */
  function satcamApply(tell) {
    var st = satcamState(), d = st.doc, key = fovKey();
    if (!d.data || !active || !cameraStream || !key) return;
    st.checkedKey = key;
    var rc = d.receipt;
    if (d.applied[key] === rc || d.reset[key] === rc || st.busy) return;
    var session = arSession, label = cameraLabel(), size = streamSize();
    var frameRate = trackSettings(videoTrack(cameraStream)).frameRate;
    st.busy = true;
    Promise.all([listCameras(), satcamBrowserModel()]).then(function (got) {
      // пока шёл ответ, из AR вышли, камера сменилась или пришли новые данные — следующий такт начнёт заново
      if (session !== arSession || !active || fovKey() !== key || st.doc !== d || d.receipt !== rc) return null;
      var res = satcamDecide(d.data, { label: label, w: size.w, h: size.h, frameRate: frameRate, devices: got[0], model: got[1] });
      if (!res.ok) return res;
      var extra = { helper: { receipt: rc, app: d.data.app, md: d.data.dev.md, n: res.n, by: res.by, q: res.q, match: res.match,
        variant: res.variant } };
      return setCameraFov(key, res.fov, 'android', extra).then(function (ans) {
        if (!ans.ok) return satcamFail('store', ans.reason);
        res.entry = ans.entry;
        return res;
      });
    }).then(function (res) {
      st.busy = false;
      if (!res) { st.checkedKey = null; return; }
      var base = { kind: 'apply', ok: !!res.ok, receipt: rc, key: key, frameRate: typeof frameRate === 'number' ? frameRate : null };
      if (res.ok) {
        d.applied[key] = rc;
        delete d.reset[key];
        st.last = { ok: true, key: key, receipt: rc };
        satcamEvent(Object.assign(base, { n: res.n, fov: res.entry.fov, by: res.by, q: res.q, match: res.match, variant: res.variant,
          note: res.by === 'vs0' ? 'картинкой не проверен' : '' }));
        satcamSave();
        if (tell) { st.message = { text: 'Данные помощника приняты.', bad: false }; st.cardOpen = true; st.confirm = false; }
      } else {
        var repeat = false;
        for (var i = d.events.length - 1; i >= 0; i--) {
          var e = d.events[i];
          if (e.kind !== 'apply' || e.key !== key) continue;
          repeat = e.receipt === rc && !e.ok && e.code === res.code;
          break;
        }
        st.last = { ok: false, key: key, receipt: rc, code: res.code, reason: res.reason };
        if (!repeat) {
          satcamEvent(Object.assign(base, { code: res.code, reason: res.reason }));
          satcamSave();
        }
        if (tell || !repeat) { st.cardOpen = true; st.confirm = false; }
      }
      updateFovUi();
      measureArrowSpace();
    }).catch(function (e) {
      st.busy = false;
      console.warn('ar.js: satcam: apply error', e);
    });
  }

  /** Такт (1 с) и готовность камеры: данные помощника ждут камеру — применить, когда у неё появился ключ; кнопка угла. */
  function satcamTick() {
    var st = satcamState(), key = fovKey();
    if (key && st.doc.data && st.checkedKey !== key) satcamApply(false);
    updateFovUi();
  }

  /** Камера AR открылась (или открылась другая): её ключ — заново. */
  function satcamCameraReady() {
    satcamState().checkedKey = null;
    satcamTick();
  }

  /** Вход в AR: хранилище — заново (его могла сменить другая вкладка), слова прошлого входа и полоса вне AR убраны. */
  function satcamEnter() {
    var st = satcamState(true);
    st.checkedKey = null;
    st.last = null;
    st.message = null;
    st.cardOpen = false;
    st.confirm = false;
    hideSatcamNotice();
    updateFovUi();
  }

  /** Выход из AR: кнопка и карточка угла убраны. */
  function satcamLeave() {
    var st = satcamState();
    st.cardOpen = false;
    st.confirm = false;
    st.message = null;
    updateFovUi();
  }

  /**
   * Адрес ссылки на помощника (FORMAT.md §1) или null: браузер не на Android или страница — не один из двух сайтов
   * SatContact (другой адрес возврата помощник не примет). Помощника нет — Chrome откроет страницу сайта о нём.
   */
  function satcamHelperHref() {
    var loc = window.location;
    var origin = loc && typeof loc.origin === 'string' ? loc.origin : '';
    if (SATCAM_ORIGINS.indexOf(origin) === -1) return null;
    if (!/Android/i.test(String(navigator.userAgent || ''))) return null;
    return 'intent://camera#Intent;scheme=satcontact-camera;package=' + SATCAM_PACKAGE +
      ';S.return=' + encodeURIComponent(origin) +
      ';S.browser_fallback_url=' + encodeURIComponent(origin + SATCAM_HELPER_PAGE) + ';end';
  }

  /**
   * Ссылка на помощника в карточке угла: создаётся, только когда она положена (satcamHelperHref); иначе её нет в
   * разметке вовсе (на iPhone и ПК — решение владельца 14.12.2026).
   */
  function ensureHelperLink() {
    var href = satcamHelperHref();
    var a = document.getElementById('arFovHelperLink');
    if (!href) {
      if (a && a.parentNode) a.parentNode.removeChild(a);
      return null;
    }
    if (a) return a;
    if (!elFovCardActions || typeof document.createElement !== 'function' || typeof elFovCardActions.appendChild !== 'function') return null;
    a = document.createElement('a');
    a.id = 'arFovHelperLink';
    a.className = 'ar-view__fov-card-btn';
    a.href = href;
    a.textContent = 'Помощник';
    elFovCardActions.appendChild(a);
    return a;
  }

  /** Угол для показа: до сотых, без лишних нулей — «61,75°», «67,5°» (угол хранится до сотых; второе округление исказило бы). */
  function fovDegText(x) {
    return String(Math.round(x * 100) / 100).replace('.', ',') + '°';
  }

  /**
   * Что сказать об угле камеры: chip — короткая кнопка («Угол 61,75° ✓» — помощник, «Угол ≈67,5°» — по умолчанию,
   * «Угол 74,2° •» — сохранён раньше из другого источника; « !» — данные помощника к этой камере не применены), text —
   * полные слова карточки, note — что случилось с данными помощника.
   */
  function fovView() {
    var st = satcamState(), d = st.doc;
    var key = fovKey(), u = storedFov();
    var deg = fovDegText(currentFovLongDeg());
    var source = u ? (u.source || 'user') : 'default';
    var refusal = st.last && !st.last.ok && st.last.key === key && st.last.receipt === d.receipt ? st.last : null;
    var wasReset = !!(key && d.data && d.reset[key] === d.receipt);
    var link = !!satcamHelperHref();
    var chip, text;
    if (source === 'android') {
      var h = u.helper && typeof u.helper === 'object' ? u.helper : {};
      chip = 'Угол ' + deg + ' ✓';
      text = 'Угол ' + deg + ' — помощник «Камера SatContact», ' + (SATCAM_BY_WORDS[h.by] || 'по данным камеры') + '.';
    } else if (source === 'default') {
      chip = 'Угол ≈' + deg;
      text = 'Угол ' + deg + ' — по умолчанию: настоящий угол этой камеры не измерен.' +
        (link && !refusal ? ' Измерит его приложение «Камера SatContact» — кнопка «Помощник».' : '');
    } else {
      chip = 'Угол ' + deg + ' •';
      text = 'Угол ' + deg + ' — сохранён раньше (источник: ' + satcamText(String(source), 16) + ').';
    }
    var note = '', bad = false;
    if (st.message) { note = st.message.text; bad = st.message.bad; }
    if (refusal) { note = 'Данные помощника не применены: ' + refusal.reason + '.'; bad = true; }
    else if (!note && wasReset) note = 'Угол этой камеры сброшен. Вернуть угол помощника — «Передать» в нём ещё раз.';
    return { key: key, source: source, chip: chip + (refusal ? ' !' : ''), warn: !!refusal, text: text, note: note, bad: bad,
      canReset: !!(key && (u || refusal)), resetText: u ? 'Сбросить угол' : 'Убрать данные',
      confirmText: u ? 'Сбросить угол?' : 'Убрать данные?', yesText: 'Да' };
  }

  /** Кнопка угла в верхней полосе и карточка угла — по нынешнему состоянию. Кнопка видна, пока камера AR открыта. */
  function updateFovUi() {
    if (!elFovBtn) return;
    var st = satcamState();
    var show = !!(active && cameraStream && fovKey());
    elFovBtn.hidden = !show;
    if (!show) {
      if (elFovCard) elFovCard.hidden = true;
      return;
    }
    var v = fovView();
    if (elFovBtn.textContent !== v.chip) elFovBtn.textContent = v.chip;
    elFovBtn.classList.toggle('ar-view__fov-btn--helper', v.source === 'android');
    elFovBtn.classList.toggle('ar-view__fov-btn--warn', v.warn);
    if (elFovBtn.setAttribute) elFovBtn.setAttribute('aria-expanded', st.cardOpen ? 'true' : 'false');
    if (!elFovCard) return;
    elFovCard.hidden = !st.cardOpen;
    if (!st.cardOpen) return;
    if (elFovCardText && elFovCardText.textContent !== v.text) elFovCardText.textContent = v.text;
    if (elFovCardNote) {
      if (elFovCardNote.textContent !== v.note) elFovCardNote.textContent = v.note;
      elFovCardNote.hidden = !v.note;
      elFovCardNote.classList.toggle('ar-view__fov-card-note--bad', !!v.bad);
    }
    var confirm = st.confirm && v.canReset;
    if (elFovCardActions) elFovCardActions.hidden = confirm;
    if (elFovConfirm) elFovConfirm.hidden = !confirm;
    if (elFovConfirmText && elFovConfirmText.textContent !== v.confirmText) elFovConfirmText.textContent = v.confirmText;
    if (elFovResetYes && elFovResetYes.textContent !== v.yesText) elFovResetYes.textContent = v.yesText;
    if (elFovResetBtn) {
      if (elFovResetBtn.textContent !== v.resetText) elFovResetBtn.textContent = v.resetText;
      elFovResetBtn.hidden = !v.canReset;
    }
    ensureHelperLink();
    layoutFovCard();
  }

  /**
   * Место карточки угла — в px холста: под верхней полосой. Высокое окно: во всю ширину, не ниже черты прицела ориентира
   * (она выше зоны прицела) и кнопок правой панели. Низкое окно (телефон боком): левее зоны прицела, не ниже панели
   * калибровки и строк HUD и не выше половины холста. Наименьшая высота карточки — её кнопки целиком и FOV_CARD_LINES
   * строки текста (остальной текст прокручивается, style.css: .ar-view__fov-card-body). Верхняя строка фокуса: карточка
   * встаёт под ней, а если там наименьшая высота не помещается — на её место (открытая карточка строку закрывает).
   */
  function layoutFovCard() {
    if (!elFovCard || elFovCard.hidden || !elFovCard.style || !elCanvas || !elCanvas.getBoundingClientRect) return;
    var cr = elCanvas.getBoundingClientRect();
    if (!(cr.width > 0 && cr.height > 0)) return;
    var W = cr.width, H = cr.height;
    var box = function (el) {
      if (!el || el.hidden || !el.getBoundingClientRect) return null;
      var r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.height <= H / 2 ? r : null;
    };
    /** Верх самого верхнего из видимых элементов ids, px холста; нет ни одного — бесконечность. */
    var topOf = function (ids) {
      var t = Infinity;
      ids.forEach(function (id) {
        var r = box(document.getElementById(id));
        if (r) t = Math.min(t, r.top - cr.top);
      });
      return t;
    };
    var top0 = FOV_CARD_TOP_PX;
    [elBack, elShowAll, elFovBtn].forEach(function (el) {
      var r = box(el);
      if (r) top0 = Math.max(top0, r.bottom - cr.top + FOV_CARD_GAP_PX);
    });
    var note = box(elFocusNote);
    var topNote = note ? Math.max(top0, note.bottom - cr.top + FOV_CARD_GAP_PX) : top0;
    var limit, width;
    if (H > FOV_CARD_LOW_PX) {
      limit = Math.min(H / 2 - FOV_CARD_BAR_PX, topOf(FOV_CARD_RIGHT_IDS)) - FOV_CARD_GAP_PX;
      width = W - 2 * FOV_CARD_SIDE_PX;
    } else {
      // не выше половины холста: такой прямоугольник замер места для стрелки (measureArrowSpace) счёл бы неизвестной раскладкой
      limit = Math.min(topOf(FOV_CARD_BELOW_IDS), top0 + H / 2) - FOV_CARD_GAP_PX;
      width = W / 2 - FOV_CARD_AIM_PX - FOV_CARD_GAP_PX - FOV_CARD_SIDE_PX;
    }
    elFovCard.style.left = FOV_CARD_SIDE_PX + 'px';
    elFovCard.style.width = Math.max(FOV_CARD_MIN_W_PX, Math.floor(width)) + 'px';
    var need = fovCardNeed();
    var top = limit - topNote >= need ? topNote : top0;
    elFovCard.style.top = Math.round(top) + 'px';
    elFovCard.style.maxHeight = Math.max(0, Math.floor(limit - top)) + 'px';
  }

  /**
   * Наименьшая высота карточки угла при её нынешней ширине, px: поля и рамка, строка кнопок (или вопроса) целиком и
   * FOV_CARD_LINES строки текста (текст короче — весь текст). Заодно блоку текста ставится эта наименьшая высота: он
   * сжимается и прокручивается, но не меньше неё. Раскладки нет (размеры не известны) — 0.
   */
  function fovCardNeed() {
    if (!elFovCardBody || typeof window.getComputedStyle !== 'function') return 0;
    var px = function (v) { var n = parseFloat(v); return isFinite(n) ? n : 0; };
    var cs = window.getComputedStyle(elFovCard), bs = window.getComputedStyle(elFovCardBody);
    var line = px(bs.lineHeight) || px(bs.fontSize) * 1.3;
    var text = Math.min(elFovCardBody.scrollHeight || 0, Math.ceil(FOV_CARD_LINES * line));
    if (!(text > 0)) return 0;
    elFovCardBody.style.minHeight = text + 'px';
    var row = elFovConfirm && !elFovConfirm.hidden ? elFovConfirm : elFovCardActions;
    var rowH = row && !row.hidden ? row.offsetHeight || 0 : 0;
    return Math.ceil(px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth) +
      (rowH > 0 ? px(cs.rowGap) + rowH : 0) + text);
  }

  function onFovBtnClick() {
    var st = satcamState();
    st.cardOpen = !st.cardOpen;
    st.confirm = false;
    if (!st.cardOpen) st.message = null;
    updateFovUi();
    measureArrowSpace();
  }

  function onFovCloseClick() {
    var st = satcamState();
    st.cardOpen = false;
    st.confirm = false;
    st.message = null;
    updateFovUi();
    measureArrowSpace();
  }

  function onFovResetClick() {
    satcamState().confirm = true;
    updateFovUi();
    measureArrowSpace();            // карточка сменила высоту — место для стрелки заново
  }

  function onFovResetNoClick() {
    satcamState().confirm = false;
    updateFovUi();
    measureArrowSpace();
  }

  function onFovResetYesClick() {
    satcamState().confirm = false;
    resetCurrentFov();
  }

  /**
   * Сброс угла открытой камеры — только по подтверждённому нажатию человека: запись угла стирается (обе копии,
   * forgetCameraFov), данные помощника к этой камере больше не применяются, пока не придут заново. → Promise.
   */
  function resetCurrentFov() {
    var st = satcamState(), d = st.doc, key = fovKey();
    if (!key) return Promise.resolve(null);
    if (d.data) {
      d.reset[key] = d.receipt;
      delete d.applied[key];
    }
    if (st.last && st.last.key === key) st.last = null;
    st.message = null;
    satcamEvent({ kind: 'reset', key: key, receipt: d.receipt });
    satcamSave();
    updateFovUi();
    measureArrowSpace();
    return forgetCameraFov(key).then(function (ans) {
      updateFovUi();
      measureArrowSpace();
      return ans;
    });
  }

  function bindFovUi(on) {
    var f = on ? 'addEventListener' : 'removeEventListener';
    if (elFovBtn) elFovBtn[f]('click', onFovBtnClick);
    if (elFovCloseBtn) elFovCloseBtn[f]('click', onFovCloseClick);
    if (elFovResetBtn) elFovResetBtn[f]('click', onFovResetClick);
    if (elFovResetYes) elFovResetYes[f]('click', onFovResetYesClick);
    if (elFovResetNo) elFovResetNo[f]('click', onFovResetNoClick);
  }

  /**
   * Состояние приёма данных помощника — для журнала и приборов (копия): номер приёма, модель и версия помощника, метки
   * камер по данным, к каким камерам данные применены и у каких сброшены, итог для открытой камеры (last), события
   * (последние SATCAM_EVENTS_MAX: receive, apply, reset — без времени), что на экране (ui).
   */
  function satcamPublic() {
    var st = satcamState(), d = st.doc, key = fovKey();
    var byId = function (id) { return document.getElementById(id); };
    var notice = byId('satcamNotice'), noticeText = byId('satcamNoticeText'), link = byId('arFovHelperLink');
    // разметка угла — по id: до первого входа в AR она ещё не разобрана (cacheDom)
    var btn = byId('arFovBtn'), card = byId('arFovInfo'), cardText = byId('arFovInfoText'), cardNote = byId('arFovInfoNote');
    var resetBtn = byId('arFovResetBtn'), confirmRow = byId('arFovConfirm');
    return {
      format: SATCAM_STORE_FORMAT,
      receipt: d.receipt,
      has: !!d.data,
      app: d.data ? d.data.app : null,
      dev: d.data ? Object.assign({}, d.data.dev) : null,
      perm: d.data ? d.data.perm : null,
      cameras: d.data ? d.data.cams.filter(function (c) { return c.cv === 1; }).map(satcamLabelOf) : [],
      applied: Object.assign({}, d.applied),
      reset: Object.assign({}, d.reset),
      key: key,
      pending: !!(d.data && key && d.applied[key] !== d.receipt && d.reset[key] !== d.receipt),
      last: st.last ? Object.assign({}, st.last) : null,
      saved: !st.unsaved,
      events: cloneJson(d.events),
      ui: {
        button: btn ? { shown: !btn.hidden, text: btn.textContent } : null,
        card: card ? { open: !card.hidden, text: cardText ? cardText.textContent : '',
          note: cardNote && !cardNote.hidden ? cardNote.textContent : '',
          reset: !!(resetBtn && !resetBtn.hidden), confirm: !!(confirmRow && !confirmRow.hidden) } : null,
        link: link ? link.href : null,
        linkWanted: satcamHelperHref(),
        notice: notice ? { shown: !notice.hidden, text: noticeText ? noticeText.textContent : '' } : null
      }
    };
  }

  /* ==========================================================================
     Лупа: зум камеры (если он есть, до CAMERA_ZOOM_MAX) и увеличение картинки на экране вокруг центра. Курс калибровки от
     лупы не зависит: центр кадра и датчики те же. Метки, линии и метка ориентира считаются с фокусом × увеличение
     (currentZoom); звуковой прицел — по углу между осью камеры и спутником (computeAimingAngularErrorDeg), от лупы не
     зависит. Кнопки две, ступень одна: в панели калибровки и при показе спутников (5-24, правая панель).
     Где лупа сбрасывается к 1× (5-24): «Зафиксировать» в панели (найти спутники — обзор), «↻ Калиб.», выход из AR и новая
     камера (onCameraReady). Где остаётся: быстрая перекалибровка «↻ <цель>» (ею и наводились на цель), фокус и «ВСЕ»,
     кнопка компаса, предупреждения 5-21 и 5-23, поворот экрана, отказ зума камеры (дальше — только на экране).
     ========================================================================== */
  function setMagnifier(k) {
    magnifier = MAGNIFIER_STEPS.indexOf(k) >= 0 ? k : 1;
    var cam = 1;
    if (zoomState.supported) cam = Math.max(1, Math.min(magnifier, CAMERA_ZOOM_MAX, zoomState.max / zoomState.base));
    zoomState.screen = magnifier / cam;
    setCameraZoom(zoomState.base * cam);
    if (elVideo) elVideo.style.transform = zoomState.screen > 1 ? 'scale(' + zoomState.screen + ')' : '';
    magnifierButtons.forEach(function (btn) {
      btn.textContent = '🔍 ' + magnifier + '×';
      btn.classList.toggle('active', magnifier > 1);
    });
  }

  function setCameraZoom(z) {
    if (!zoomState.supported) return;
    var track = videoTrack(cameraStream);
    if (!track || Math.abs(z - zoomState.requested) < 1e-6) return;
    zoomState.requested = z;
    var session = arSession;
    Promise.resolve().then(function () { return track.applyConstraints({ advanced: [{ zoom: z }] }); }).catch(function (e) {
      console.warn('ar.js: camera zoom error', e);
      if (session !== arSession || !active) return;
      // зум камеры не вышел — лупа дальше только увеличивает картинку на экране
      zoomState.supported = false;
      zoomState.requested = zoomState.base;
      setMagnifier(magnifier);
    });
  }

  /** Во сколько раз картинка на экране крупнее обычной: зум камеры (по настройкам дорожки) × увеличение на экране. */
  function currentZoom() {
    var cam = 1;
    if (cameraStream) {
      // настройка дорожки меняется, когда камера приняла зум: до того картинка ещё прежняя. 5-24: читается и после отказа
      // зума (zoomState.supported = false) — если камера всё же осталась в прежнем зуме, метки идут за картинкой
      var z = trackSettings(videoTrack(cameraStream)).zoom;
      if (z > 0 && zoomState.base > 0) cam = z / zoomState.base;
    }
    return cam * (zoomState.screen || 1);
  }

  function onMagnifierClick() {
    var i = MAGNIFIER_STEPS.indexOf(magnifier);
    setMagnifier(MAGNIFIER_STEPS[(i + 1) % MAGNIFIER_STEPS.length]);
  }

  /* ==========================================================================
     Сенсоры: две ленты DeviceOrientation.
     Лента с компасом (deviceorientationabsolute) отсчитывает курс от магнитного севера. Обычная лента
     (deviceorientation) идёт без компаса, её ноль курса случаен — калибровка по телу этот ноль убирает.
     До калибровки картинку (и курс для калибровки) даёт лента с компасом; не дала углов за ABSOLUTE_FEED_WAIT_MS —
     обычная. После «Зафиксировать» — лента режима удержания (holdMode): обычно лента без компаса.
     Какая лента рисует картинку, записано в sensorState.feed; последние углы обеих — в feedAngles.
     ========================================================================== */
  function takeAngles(evt) {
    return { alpha: evt.alpha, beta: evt.beta || 0, gamma: evt.gamma || 0, absolute: evt.absolute === true, t: Date.now() };
  }

  /** Картинку рисует лента feed — с её последними углами; матрица кадра пересобирается с нынешней поправкой. */
  function setPictureFeed(feed) {
    if (feed !== sensorState.feed) {
      sensorState.feed = feed;
      var a = feedAngles[feed];
      if (a) { applyOrientation(a.alpha, a.beta, a.gamma); return; }
    }
    refreshOrientationMatrix();
  }

  function applyOrientation(alpha, beta, gamma) {
    sensorState.alpha = alpha;
    sensorState.beta = beta || 0;
    sensorState.gamma = gamma || 0;
    sensorState.timestamp = Date.now();
    refreshOrientationMatrix();

    if (!sensorReady) {
      sensorReady = true;
      if (calibState === 'calibrating') updateCalibButtons();
    }
    if (calibState === 'calibrating') updateLiveDelta(false);
  }

  function onOrientationAbsolute(evt) {
    if (evt.alpha == null) return;
    feedAngles.absolute = takeAngles(evt);
    noteFeedTurn('absolute', feedAngles.absolute);
    if (sensorState.feed !== 'absolute') {
      // У лент разный ноль курса: после «Зафиксировать» картинку ведёт лента режима удержания, и только кнопка
      // режима (с поправкой этой ленты с того же нажатия) переводит её на другую.
      if (calibState === 'rendering') return;
      sensorState.feed = 'absolute';
      if (sensorReady && calibState === 'calibrating') updateCalibButtons();
    }
    applyOrientation(evt.alpha, evt.beta, evt.gamma);
  }

  function onOrientationRelative(evt) {
    if (evt.alpha == null) return;
    if (evt.absolute === true) relativeIsCompass = true;
    feedAngles.relative = takeAngles(evt);
    noteFeedTurn('relative', feedAngles.relative);
    if (sensorState.feed === 'relative') applyOrientation(evt.alpha, evt.beta, evt.gamma);
    else if (sensorState.feed === null) adoptRelativeFeed();
    if (!relativeIsCompass) ownRelative(feedAngles.relative, eventTime(evt));   // 5-23: сверка со своим гироскопом
  }

  /** Взять обычную ленту, если лента с компасом углов так и не дала, а обычная — дала. */
  function adoptRelativeFeed() {
    var r = feedAngles.relative;
    if (sensorState.feed !== null || !r || Date.now() < relativeAllowedAt) return;
    sensorState.feed = 'relative';
    applyOrientation(r.alpha, r.beta, r.gamma);
  }

  /* ==========================================================================
     Защита от рывков: скорость поворота телефона после калибровки (devicemotion.rotationRate; запасной путь — ленты)
     ========================================================================== */
  /** Скорость поворота из события devicemotion, °/с: длина вектора rotationRate; null — чисел в событии нет. */
  function rotationRateDps(r) {
    if (!r) return null;
    var sum = 0, n = 0;
    [r.alpha, r.beta, r.gamma].forEach(function (v) {
      if (typeof v === 'number' && isFinite(v)) { sum += v * v; n++; }
    });
    return n ? Math.sqrt(sum) : null;
  }

  function onDeviceMotion(evt) {
    motionState.events++;
    var w = rotationRateDps(evt.rotationRate);
    if (w == null) return;            // гироскопа нет или числа пустые — работает запасной путь по лентам
    motionState.rated++;
    motionState.at = Date.now();
    noteTurnRate(w, 'motion');
    ownMotion(evt);                   // 5-23: свой гироскоп
  }

  /** Есть ли сейчас скорость от devicemotion: событие с числами было не раньше JERK_MOTION_FRESH_MS назад. */
  function motionFresh() {
    return motionState.at > 0 && Date.now() - motionState.at < JERK_MOTION_FRESH_MS;
  }

  /**
   * Запасной путь: скорость поворота по ленте feed после её нового события a (takeAngles), °/с — полный угол поворота
   * между этим положением и самым свежим из прежних не моложе JERK_FEED_BASE_MS, делённый на время между ними.
   * null — такого прежнего положения ещё нет. Время — настоящее между событиями (а не база): если страница замирала
   * и событий не было, скорость выходит средней за паузу, а не завышенной.
   */
  function feedTurnRate(feed, a) {
    var trail = feedTrail[feed];
    var m = new Float64Array(9);
    computeOrientationMatrix(a.alpha, a.beta, a.gamma, m);
    while (trail.length > 1 && a.t - trail[1].t >= JERK_FEED_BASE_MS) trail.shift();
    var ref = (trail.length && a.t - trail[0].t >= JERK_FEED_BASE_MS) ? trail[0] : null;
    trail.push({ t: a.t, m: m });
    if (!ref) return null;
    var tr = 0;
    for (var i = 0; i < 9; i++) tr += ref.m[i] * m[i];
    return Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2))) * RAD / ((a.t - ref.t) / 1000);
  }

  /** Новое событие ленты: её положение — в запасной путь; скорость по ленте идёт в дело, только пока нет rotationRate. */
  function noteFeedTurn(feed, a) {
    var w = feedTurnRate(feed, a);
    if (w == null || motionFresh()) return;
    noteTurnRate(w, 'feed');
  }

  /**
   * Новое значение скорости поворота. Защита следит только после «Зафиксировать» (и JERK_GRACE_MS после нажатия):
   * копит наибольшую скорость и при JERK_RATE_DPS срабатывает — до новой калибровки.
   */
  function noteTurnRate(w, source) {
    jerk.rate = w;
    jerk.source = source;
    if (calibState !== 'rendering' || !holdCalib || Date.now() - holdCalib.at < JERK_GRACE_MS) return;
    if (jerk.max == null || w > jerk.max) { jerk.max = w; jerk.maxSource = source; }
    if (jerk.tripped || w < JERK_RATE_DPS) return;
    jerk.tripped = true;
    jerk.trip = { rate: w, source: source, at: Date.now() };
    showHoldWarn();
  }

  /** Новая калибровка, «↻ Калиб.», вход и выход: защита снята, наибольшая скорость считается заново. */
  function resetJerk() {
    jerk = { tripped: false, rate: jerk.rate, source: jerk.source, max: null, maxSource: null, trip: null };
    showHoldWarn();
  }

  /* ==========================================================================
     Свой гироскоп (задача 5-23): сложение rotationRate, сверка осей по ленте без компаса, скачки этой ленты
     ========================================================================== */
  /**
   * Состояние своего гироскопа на вход в AR.
   * axes — сверка осей rotationRate с лентой без компаса: 'pending' (идёт), 'ok', 'mismatch'; axesSum — её суммы,
   * axesResult — { cos, scale, deg, n } решения. motion — были ли события devicemotion с тремя числами; lastT, lastW —
   * время прошлого (мс, шкала события) и его скорость в осях телефона (°/с); cum, hist — интеграл скорости в осях телефона
   * и его история за последнюю секунду (для сверки осей); relTrail — последние позы ленты без компаса для сверки осей;
   * loudT — когда скорость была от HOLD_QUIET_DPS. R — поза (null — не идёт), angles — её углы; startedAt (Date.now),
   * startTs (шкала события), startAngles, seq — старт с последней калибровки; corr — поправка калибровки к нему;
   * maxW — наибольшая скорость с этого старта. ref, refT — опора сверки скачков (разность курсов «лента − свой»),
   * peak — наибольшая скорость со сверки; lastD — последняя разность. leading — после скачка
   * ленты картинку ведёт свой гироскоп; jump — { deg, at } последнего скачка, jumps — сколько их было; lost — { at, gapMs }
   * — поза потеряна (не было событий), lostLed — в тот миг вёл свой гироскоп. drift — выученный уход курса, °/с
   * (вычитается), driftN — сколько раз учился, driftLast — { e, dtS, rate } последнего учения, driftPrev — учения перед
   * ним. why — почему свой гироскоп сейчас не идёт. cal — прошлая калибровка для учения ухода ленты без компаса
   * { at, relCorr, jumps0, maxW, n }; calN — сколько было калибровок (n — номер этой); relDrift, relN, relLast — её
   * выученный уход (°/с, среднее), сколько раз, последнее учение; relPrev — последнее годное учение { e, dtS, n } (null —
   * цепочка учений прервалась), relPair — два годных учения подряд { e, dtS, rate, n }: сумма ошибок, времени, уход °/с.
   * fast — лента уходит быстро, свой гироскоп ведёт с калибровки (5-25) { rate °/мин, deg, dtS, at }; leadWhy — почему
   * свой гироскоп ведёт: 'jump' (скачок ленты) | 'rel-fast' | ''. lastWall — Date.now() прошлого события devicemotion
   * (потеря позы по времени).
   */
  function newOwnState() {
    return { axes: 'pending', axesSum: { n: 0, deg: 0, fdeg: 0, cos: [], scale: [],
      ax: [{ fg: 0, gg: 0, deg: 0 }, { fg: 0, gg: 0, deg: 0 }, { fg: 0, gg: 0, deg: 0 }] }, axesResult: null,
      motion: false, lastT: null, lastW: null, cum: [0, 0, 0], hist: [], relTrail: [], loudT: -Infinity,
      moveT: -Infinity, relT: null,
      R: null, angles: null, startedAt: 0, startTs: null, startAngles: null, seq: 0, corr: null, maxW: 0,
      ref: null, refT: 0, peak: 0, lastD: null,
      leading: false, jump: null, jumps: 0, lost: null, lostLed: false,
      drift: 0, driftN: 0, driftLast: null, driftPrev: null, why: 'no-calibration',
      cal: null, calN: 0, relDrift: 0, relN: 0, relLast: null, relPrev: null, relPair: null, fast: null, leadWhy: '',
      lastWall: 0 };
  }

  /** Время события, мс: event.timeStamp (шкала performance.now), а без него — Date.now(). Одна шкала на все ленты. */
  function eventTime(evt) {
    var t = evt && evt.timeStamp;
    return (typeof t === 'number' && isFinite(t) && t > 0) ? t : Date.now();
  }

  /**
   * Событие devicemotion с числами: скорость в осях телефона (Chrome на Android: alpha — вокруг x, beta — вокруг y,
   * gamma — вокруг z), спокойствие для сверки скачков, интеграл для сверки осей; после калибровки — шаг позы.
   */
  function ownMotion(evt) {
    var r = evt.rotationRate;
    var x = r.alpha, y = r.beta, z = r.gamma;
    if (!(typeof x === 'number' && isFinite(x) && typeof y === 'number' && isFinite(y) &&
          typeof z === 'number' && isFinite(z))) return;
    var t = eventTime(evt), w = [x, y, z];
    var mag = Math.sqrt(x * x + y * y + z * z);
    own.motion = true;
    if (mag >= HOLD_QUIET_DPS) own.loudT = t;
    if (mag >= OWN_STILL_DPS) own.moveT = t;
    if (mag > own.peak) own.peak = mag;
    if (own.R && mag > own.maxW) own.maxW = mag;
    if (own.cal && mag > own.cal.maxW) own.cal.maxW = mag;
    own.lastWall = Date.now();
    var prevT = own.lastT, prevW = own.lastW;
    own.lastT = t;
    own.lastW = w;
    if (prevT == null) return;
    var dt = t - prevT;
    if (!(dt > 0)) return;
    if (dt > OWN_MAX_GAP_MS) { ownGap(dt); return; }
    var s = dt / 1000;
    var wm = [(w[0] + prevW[0]) / 2, (w[1] + prevW[1]) / 2, (w[2] + prevW[2]) / 2];   // средняя за шаг
    own.cum = [own.cum[0] + wm[0] * s, own.cum[1] + wm[1] * s, own.cum[2] + wm[2] * s];
    own.hist.push({ t: t, v: own.cum });
    // история — не короче окна сверки осей (с запасом)
    while (own.hist.length > 2 && t - own.hist[1].t > OWN_AXES_WIN_MAX_MS + 200) own.hist.shift();
    if (!own.R) return;
    ownStep(wm, s);
    // сверка скачков и в миг события гироскопа — с последними углами ленты: у неподвижного телефона Chrome событий ленты
    // не шлёт (угол не сдвинулся на 0,1°), её последние углы и есть нынешние; у движущегося — только если они свежие
    var rel = feedAngles.relative;
    if (rel && !relativeIsCompass && own.relT != null && (t - own.relT < OWN_REL_FRESH_MS || t - own.moveT > OWN_STILL_MS)) {
      ownCompare(null, rel, t);
    }
  }

  /** Шаг позы своего гироскопа: поворот за шаг в осях телефона, выученный уход курса, наклон — к силе тяжести ленты. */
  function ownStep(wm, s) {
    var R = mat3Mul(own.R, rotationOfVector(wm[0] * s * DEG, wm[1] * s * DEG, wm[2] * s * DEG));
    // курс растёт по часовой; поворот мира вокруг верха на +d (против часовой) уменьшает курс на d
    if (own.drift) R = mat3Mul(rotationOfVector(0, 0, own.drift * s * DEG), R);
    var rel = feedAngles.relative;
    if (rel && OWN_TILT_K > 0) {
      var F = poseFromAngles(rel.alpha, rel.beta, rel.gamma);
      // верх мира в осях телефона — третья строка позы; поворот вокруг их произведения курс не трогает
      var um = [F[6], F[7], F[8]], ub = [R[6], R[7], R[8]], k = OWN_TILT_K * s;
      R = mat3Mul(R, rotationOfVector((um[1] * ub[2] - um[2] * ub[1]) * k, (um[2] * ub[0] - um[0] * ub[2]) * k,
        (um[0] * ub[1] - um[1] * ub[0]) * k));
    }
    own.R = orthonormalize(R);
    ownPublish();
  }

  /** Углы своего гироскопа — в feedAngles.own; если он рисует картинку — в картинку. */
  function ownPublish() {
    var a = anglesFromPose(own.R);
    own.angles = a;
    feedAngles.own = { alpha: a.alpha, beta: a.beta, gamma: a.gamma, absolute: false, t: Date.now() };
    if (sensorState.feed === 'own') applyOrientation(a.alpha, a.beta, a.gamma);
  }

  /** Событий devicemotion не было дольше OWN_MAX_GAP_MS: поворот за это время неизвестен — поза своего гироскопа потеряна. */
  function ownGap(dt) {
    own.hist = [];
    own.relTrail = [];
    if (!own.R) return;
    own.lastT = null;                // следующее событие — снова первое: шаг через паузу не складывается
    var led = sensorState.feed === 'own';
    own.R = null;
    own.why = 'gap';
    own.lost = { at: Date.now(), gapMs: Math.round(dt) };
    own.lostLed = led;
    feedAngles.own = null;
    if (led && calibState === 'rendering' && holdMode === 'gyro' && holdCalib && holdCalib.relative != null) {
      // картинку — ленте без компаса (у неё поза есть); честно сказать — сразу (updateDriftHint)
      calibrationDelta = holdCalib.relative;
      setPictureFeed('relative');
    }
    updateHoldUi();
  }

  /** Интеграл скорости (осей телефона) на миг t по истории; null — истории на этот миг нет. */
  function ownCumAt(t) {
    var h = own.hist;
    if (!h.length || t < h[0].t) return null;
    var last = h[h.length - 1];
    if (t >= last.t) return t - last.t <= 50 ? last.v : null;
    for (var i = h.length - 1; i > 0; i--) {
      if (h[i - 1].t <= t) {
        var f = (t - h[i - 1].t) / (h[i].t - h[i - 1].t), a = h[i - 1].v, b = h[i].v;
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
      }
    }
    return null;
  }

  /** Середина ряда чисел (медиана). */
  function medianOf(a) {
    var s = a.slice().sort(function (x, y) { return x - y; }), n = s.length;
    return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null;
  }

  /** Длина вектора из трёх чисел. */
  function len3(v) { return Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]); }

  /**
   * Сверка осей: поворот ленты без компаса между её событиями (в осях телефона, °/с) против интеграла rotationRate за то
   * же время. Окно (5-25) — от самого позднего события ленты не ближе OWN_AXES_WIN_MIN_MS и не дальше OWN_AXES_WIN_MAX_MS,
   * после которого гироскоп повернулся на OWN_AXES_WIN_DEG; скорость — не больше OWN_AXES_RATE_MAX. Окно выбирается по
   * гироскопу: выбор по ленте завысил бы масштаб «лента / гироскоп». Набралось OWN_AXES_DEG поворота и не меньше
   * OWN_AXES_MIN_WIN окон — решение по середине (медиане) окон: совпадение направлений (косинус) и масштаб; медиана, а не
   * сумма, — чтобы скачок самой ленты в одном-двух окнах (POCO) не решал за всё. Поворот ленты копится отдельно (окно —
   * по ленте, если по гироскопу его нет): лента повернулась на 2·OWN_AXES_DEG, а гироскоп молчит (нули, радианы) — оси
   * «не сошлись».
   */
  function ownAxesStep(F, t) {
    var tr = own.relTrail;
    tr.push({ t: t, m: F });
    while (tr.length > 1 && t - tr[0].t > OWN_AXES_WIN_MAX_MS) tr.shift();
    var c1 = ownCumAt(t);
    if (!c1) return;
    var ref = null, c0 = null, byGyro = false, i, c;
    for (i = tr.length - 2; i >= 0; i--) {
      if (t - tr[i].t < OWN_AXES_WIN_MIN_MS) continue;
      c = ownCumAt(tr[i].t);
      if (!c) break;                            // истории гироскопа на этот миг нет — и раньше нет
      if (len3([c1[0] - c[0], c1[1] - c[1], c1[2] - c[2]]) >= OWN_AXES_WIN_DEG) { ref = tr[i]; c0 = c; byGyro = true; break; }
    }
    if (!ref) {
      // гироскоп за окно почти не повернулся: окно по ленте — только для счёта «лента вертится, а гироскоп молчит»
      for (i = tr.length - 2; i >= 0; i--) {
        if (t - tr[i].t < OWN_AXES_WIN_MIN_MS) continue;
        if (len3(vectorOfRotation(mat3Mul(mat3T(tr[i].m), F))) * RAD >= OWN_AXES_WIN_DEG) { ref = tr[i]; break; }
      }
      if (!ref) return;
      c0 = ownCumAt(ref.t);
      if (!c0) return;
    }
    var dtS = (t - ref.t) / 1000;
    var vg = [(c1[0] - c0[0]) / dtS, (c1[1] - c0[1]) / dtS, (c1[2] - c0[2]) / dtS];
    var wg = len3(vg);
    var v = vectorOfRotation(mat3Mul(mat3T(ref.m), F));
    var vf = [v[0] * RAD / dtS, v[1] * RAD / dtS, v[2] * RAD / dtS];
    var wf = len3(vf);
    var gOk = byGyro && wg <= OWN_AXES_RATE_MAX;
    var fOk = wf * dtS >= OWN_AXES_WIN_DEG && wf <= OWN_AXES_RATE_MAX;
    if (!gOk && !fOk) return;
    var S = own.axesSum;
    if (fOk) S.fdeg += wf * dtS;
    if (gOk) {
      var dot = vf[0] * vg[0] + vf[1] * vg[1] + vf[2] * vg[2];
      S.cos.push(wf > 0 ? dot / (wf * wg) : 0);
      S.scale.push(dot / (wg * wg));
      S.n++;
      S.deg += wg * dtS;
      for (var k = 0; k < 3; k++) {          // по каждой оси: знак и порядок величины
        S.ax[k].fg += vf[k] * vg[k];
        S.ax[k].gg += vg[k] * vg[k];
        S.ax[k].deg += Math.abs(vg[k]) * dtS;
      }
    }
    own.relTrail = [tr[tr.length - 1]];         // окна не перекрываются
    var enough = S.deg >= OWN_AXES_DEG && S.n >= OWN_AXES_MIN_WIN;
    if (!enough && !(S.fdeg >= 2 * OWN_AXES_DEG)) return;
    var cos = S.n ? medianOf(S.cos) : 0;
    var scale = S.n ? medianOf(S.scale) : 0;
    // ось, вокруг которой набралось от OWN_AXES_AXIS_DEG поворота, должна сходиться с лентой хотя бы наполовину по знаку
    // и величине (перевёрнутый знак одной оси на общем косинусе почти не виден, если вокруг неё поворачивали мало)
    var axisScale = S.ax.map(function (a) { return a.deg >= OWN_AXES_AXIS_DEG && a.gg > 0 ? a.fg / a.gg : null; });
    var axesAgree = axisScale.every(function (k) { return k == null || k >= OWN_AXES_AXIS_MIN; });
    own.axesResult = { cos: cos, scale: scale, deg: S.deg, feedDeg: S.fdeg, n: S.n, axisScale: axisScale };
    if (enough && axesAgree && cos >= OWN_AXES_COS && scale >= OWN_AXES_SCALE_MIN && scale <= OWN_AXES_SCALE_MAX) {
      own.axes = 'ok';
      if (own.R) own.why = '';
    } else {
      own.axes = 'mismatch';
      ownStop('axes');
    }
    updateHoldUi();
  }

  /** Свой гироскоп больше не идёт (оси не сошлись и т. п.): картинка — на ленту без компаса, если вёл он. */
  function ownStop(why) {
    var led = sensorState.feed === 'own';
    own.R = null;
    own.angles = null;
    own.leading = false;
    own.why = why;
    feedAngles.own = null;
    if (led && holdCalib && holdCalib.relative != null) {
      calibrationDelta = holdCalib.relative;
      setPictureFeed('relative');
    }
  }

  /**
   * Новое событие ленты без компаса (углы a, время t на шкале события): сверка осей; после калибровки, в спокойный миг —
   * разность курсов «лента − свой гироскоп» против опоры. Скачок от HOLD_JUMP_DEG — картинку ведёт свой гироскоп.
   */
  function ownRelative(a, t) {
    var F = null;
    own.relT = t;
    // devicemotion замолчал, а лента идёт: поза своего гироскопа потеряна — не ждать следующего события гироскопа
    if (own.R && own.lastT != null && t - own.lastT > OWN_MAX_GAP_MS) ownGap(t - own.lastT);
    if (own.axes === 'pending') { F = poseFromAngles(a.alpha, a.beta, a.gamma); ownAxesStep(F, t); }
    ownCompare(F, a, t);
  }

  /** Сверка скачков: в спокойный миг t разность курсов «лента без компаса (углы a, поза F) − свой гироскоп» против опоры. */
  function ownCompare(F, a, t) {
    if (own.axes !== 'ok' || !own.R || calibState !== 'rendering' || !holdCalib) return;
    if (t - own.loudT < HOLD_QUIET_MS) return;
    if (!F) F = poseFromAngles(a.alpha, a.beta, a.gamma);
    var D = yawBetweenPoses(F, own.R);
    own.lastD = D;
    var peak = own.peak;
    own.peak = 0;
    if (own.ref == null) {
      own.ref = D; own.refT = t;
      return;
    }
    var d = wrap180(D - own.ref);
    // после поворота быстрее HOLD_COMPARE_MAX_DPS свой гироскоп мог потерять сам — порог выше на HOLD_JUMP_FAST_K
    // градуса за каждый °/с сверх; меньший сдвиг после рывка — опора заново (кто потерял, неизвестно; о рывке — 5-21)
    var limit = HOLD_JUMP_DEG + Math.max(0, peak - HOLD_COMPARE_MAX_DPS) * HOLD_JUMP_FAST_K;
    if (Math.abs(d) >= limit) {
      own.jump = { deg: d, at: Date.now(), peak: peak, limit: limit };
      own.jumps++;
      own.ref = D; own.refT = t;
      if (!own.leading) ownLead();
      return;
    }
    if (peak > HOLD_COMPARE_MAX_DPS) {
      own.ref = D; own.refT = t;
      return;
    }
    var k = Math.min(1, (t - own.refT) / 1000 / HOLD_JUMP_TRACK_S);
    own.ref = wrap180(own.ref + d * k);
    own.refT = t;
  }

  /** Лента без компаса скакнула: картинку (в режиме «гироскоп») дальше ведёт свой гироскоп — до выхода из AR. */
  function ownLead() {
    own.leading = true;
    ownSticky = true;
    if (!own.leadWhy) own.leadWhy = 'jump';
    if (calibState === 'rendering' && holdMode === 'gyro' && holdCalib && holdCalib.own != null) {
      calibrationDelta = holdCalib.own;
      setPictureFeed('own');
    }
    updateHoldUi();
  }

  /** Ведёт ли картинку в режиме «гироскоп» свой гироскоп (иначе — лента без компаса). */
  function ownLeads() {
    return own.leading && !!own.R && !!holdCalib && holdCalib.own != null;
  }

  /**
   * Калибровка (trueAzimuth — куда смотрит ось камеры): сначала — на сколько ушёл свой гироскоп с прошлой калибровки
   * (учение ухода), потом старт с позы ленты без компаса в этот миг. Поправку к нему считает applyCalibration той же
   * функцией курса, что у других лент.
   */
  function ownLearn(trueAzimuth) {
    if (!own.R || own.axes !== 'ok' || own.corr == null || !feedAngles.own) return;
    var dtS = (Date.now() - own.startedAt) / 1000;
    if (dtS < OWN_DRIFT_MIN_S || dtS > OWN_DRIFT_MAX_S || own.maxW > HOLD_COMPARE_MAX_DPS) return;
    var e = wrap180(sensorHeading('own') + own.corr - trueAzimuth);    // плюс — свой гироскоп показал курс больше
    var rate = e / dtS;
    own.driftPrev = own.driftLast;
    own.driftLast = { e: e, dtS: dtS, rate: rate, used: Math.abs(rate) * 60 <= OWN_DRIFT_MAX_DPM };
    // 5-25: first — учение без вычтенного ухода: его rate — весь уход, а не остаток (для срока строки не годится); n — номер
    // калибровки, на которой учились (эта калибровка получит номер calN + 1)
    own.driftLast.first = !own.driftN;
    own.driftLast.n = own.calN + 1;
    if (!own.driftLast.used) return;
    var lim = OWN_DRIFT_MAX_DPM / 60;
    // первое учение — целиком (смещение нуля у POCO большое), дальше — наполовину: промах прицела на одной из двух
    // калибровок (±1,5° за 20 с — ±4,5 °/мин) не перекидывает уход целиком
    own.drift = Math.max(-lim, Math.min(lim, own.drift + rate * (own.driftN ? OWN_DRIFT_GAIN : 1)));
    own.driftN++;
  }

  /**
   * Уход ленты без компаса с прошлой калибровки (own.cal): на сколько её курс с прошлой поправкой разошёлся с целью, делённое
   * на время. Назначает срок предупреждения (среднее из этого и двух прошлых); картинку по ленте он не правит. Два годных
   * учения подряд (5-25) — own.relPair: по нему ownFastCheck решает, не вести ли картинку своему гироскопу.
   */
  function relLearn(trueAzimuth) {
    var c = own.cal;
    var prev = own.relPrev;
    own.relPrev = null;                 // учение не пройдёт — цепочка прервалась: пара только из промежутков подряд
    if (!c || c.relCorr == null || !feedAngles.relative || relativeIsCompass) return;
    var dtS = (Date.now() - c.at) / 1000;
    if (dtS < OWN_DRIFT_MIN_S || dtS > OWN_DRIFT_MAX_S || c.maxW > HOLD_COMPARE_MAX_DPS || own.jumps !== c.jumps0) return;
    var e = wrap180(sensorHeading('relative') + c.relCorr - trueAzimuth);
    var rate = e / dtS;
    own.relLast = { e: e, dtS: dtS, rate: rate, used: Math.abs(rate) * 60 <= OWN_DRIFT_MAX_DPM };
    if (!own.relLast.used) return;
    var w = Math.min(own.relN, 2);
    own.relDrift = (own.relDrift * w + rate) / (w + 1);
    own.relN++;
    own.relPrev = { e: e, dtS: dtS, n: c.n };
    // прошлое годное учение — с прошлой калибровки на эту (номер на один меньше): промах прицела на ней в сумме пропадает
    if (prev && prev.n === c.n - 1) {
      own.relPair = { e: prev.e + e, dtS: prev.dtS + dtS, rate: (prev.e + e) / (prev.dtS + dtS), n: c.n };
    }
  }

  /**
   * 5-25: при калибровке — не вести ли картинку своему гироскопу, не дожидаясь скачка ленты: два учения ухода ленты подряд
   * дали от OWN_FAST_DPM °/мин и от OWN_FAST_DEG в сумме, свой уход выучен, оси сошлись. Решение — до выхода из AR
   * (ownSticky, как после скачка); картинку свой гироскоп берёт тут же, в этой калибровке (ownStart, chooseHold).
   */
  function ownFastCheck() {
    var p = own.relPair;
    if (ownSticky || !p || own.axes !== 'ok' || !own.driftN) return;
    if (Math.abs(p.rate) * 60 < OWN_FAST_DPM || Math.abs(p.e) < OWN_FAST_DEG) return;
    // на последнем промежутке свой гироскоп (уход вычтен) лучше ленты — по величине ошибки или по разности (см. у
    // OWN_FAST_APART_DEG); пара — свежая (учения этой калибровки), своё учение — этой калибровки и не первое
    var d = own.driftLast, r = own.relLast;
    if (!own.cal || p.n !== own.cal.n || !d || d.first || !d.used || d.n !== own.calN + 1 || !r) return;
    var apart = r.e - d.e;               // промах этой калибровки в разности пропадает
    if (Math.abs(r.e) - Math.abs(d.e) < OWN_FAST_BETTER_DEG &&
        !(Math.sign(apart) === Math.sign(p.e) && Math.abs(apart) >= OWN_FAST_APART_DEG)) return;
    ownSticky = true;
    own.leadWhy = 'rel-fast';
    own.fast = { rate: p.rate * 60, deg: p.e, dtS: p.dtS, at: Date.now(), relE: r.e, ownE: d.e };
  }

  /** Через сколько секунд после калибровки предупреждать, если картинку ведёт лента feed ('own' | 'relative'). */
  function warnAfterS(feed) {
    if (feed === 'own') {
      if (!own.driftN) return HOLD_HINT_S;
      if (own.driftN === 1) return HOLD_HINT_LEARNED_S;
      var last = Math.abs(own.driftLast ? own.driftLast.rate : 0) * 60;
      // после поворота быстрее HOLD_COMPARE_MAX_DPS с калибровки или если на этой калибровке уход не учился (рывок, пауза,
      // короткий промежуток — остаток давний) — правило 5-23: по остатку прошлого учения, не позже HOLD_HINT_LEARNED_S
      var fresh = !!own.driftLast && own.driftLast.n === own.calN;
      if (!fresh || (own.cal && own.cal.maxW > HOLD_COMPARE_MAX_DPS)) {
        return Math.max(HOLD_HINT_S, Math.min(HOLD_HINT_LEARNED_S, HOLD_WARN_DEG / Math.max(last, HOLD_WARN_MIN_DPM) * 60));
      }
      // 5-25: уход выучен не раз — по ожидаемому остатку: наибольший из двух последних учений (большой остаток — учение
      // ненадёжно: промах прицела, уход меняется); не дольше OWN_HINT_MAX_S. Первое учение (без вычтенного ухода) остатком
      // не считается.
      var prev = own.driftPrev && !own.driftPrev.first ? Math.abs(own.driftPrev.rate) * 60 : 0;
      var res = Math.max(last, prev);
      return res > 0 ? Math.max(HOLD_HINT_S, Math.min(OWN_HINT_MAX_S, HOLD_WARN_DEG / res * 60)) : OWN_HINT_MAX_S;
    }
    if (!own.relN) return HOLD_HINT_S;
    var r = Math.max(Math.abs(own.relDrift) * 60, HOLD_WARN_MIN_DPM);
    return Math.max(HOLD_HINT_S, Math.min(HOLD_WARN_MAX_S, HOLD_WARN_DEG / r * 60));
  }

  function ownStart() {
    own.ref = null;
    own.peak = 0;
    own.lost = null;
    own.lostLed = false;
    own.maxW = 0;
    own.corr = null;
    var rel = feedAngles.relative;
    var why = !own.motion ? 'no-rotation-rate' : relativeIsCompass ? 'relative-absolute' : !rel ? 'no-relative' :
      own.axes === 'mismatch' ? 'axes' : '';
    if (why) {
      own.R = null; own.angles = null; own.leading = false; own.why = why; feedAngles.own = null;
      return;
    }
    own.R = poseFromAngles(rel.alpha, rel.beta, rel.gamma);
    own.startedAt = Date.now();
    own.startTs = own.lastT;
    own.seq++;
    own.why = own.axes === 'ok' ? '' : 'axes-pending';
    own.leading = ownSticky && own.axes === 'ok';
    ownPublish();
    own.startAngles = { alpha: own.angles.alpha, beta: own.angles.beta, gamma: own.angles.gamma };
  }

  /** Имя цели: на кнопке — «Солнце», «Луна», «Ориентир»; в подсказке «наведите центр на …» — «Солнце», «Луну», «ориентир». */
  var TARGET_WORDS = { sun: 'Солнце', moon: 'Луна', landmark: 'Ориентир' };
  var TARGET_WORDS_ON = { sun: 'Солнце', moon: 'Луну', landmark: 'ориентир' };

  /** Где цель последней калибровки сейчас (быстрая перекалибровка): { azimuth, elevation } или null — нельзя. */
  function quickRecalTarget() {
    var id = lastCalibTarget;
    if (!id || !CALIB_TARGETS[id] || !sensorReady) return null;
    var coords = getGpsCoords();
    if (CALIB_TARGETS[id].sky && !coords) return null;
    var pos = targetPosition(id, coords, new Date());
    if (!pos) return null;
    if (CALIB_TARGETS[id].sky && !(pos.elevation > CELESTIAL_ELEVATION_THRESHOLD)) return null;
    return pos;
  }

  /** Кнопка «↻ <цель>»: прицел на цели последней калибровки — калибровка по ней одним нажатием, без панели. */
  function onQuickRecalClick() {
    if (calibState !== 'rendering' || !holdCalib) return;
    var pos = quickRecalTarget();
    if (!pos) { updateDriftHint(); return; }
    if (navigator.vibrate) navigator.vibrate(50);
    applyCalibration(pos.azimuth, lastCalibTarget);
  }

  /**
   * Предупреждение (#arDriftRow) в режиме «гироскоп», какая бы лента ни вела картинку (свой гироскоп или лента без компаса):
   * с калибровки прошло warnAfterS(лента) — «Точность падает — наведите центр на <цель> и нажмите» («Сверьте точность…»,
   * пока уход ленты без компаса не известен); свой гироскоп вёл и потерял позу — сразу. Кнопка — быстрая перекалибровка на
   * цель последней калибровки, если цель сейчас доступна; иначе совет «↻ Калиб.». В режиме «компас» предупреждения нет.
   */
  function updateDriftHint() {
    var st = { shown: false, quick: false, after: null, kind: null, feed: null };
    var feed = sensorState.feed;
    if (calibState === 'rendering' && holdMode === 'gyro' && holdCalib && (feed === 'own' || feed === 'relative')) {
      var lostLead = !!own.lost && own.lostLed;
      st.feed = feed;
      st.after = warnAfterS(feed);
      // «сверьте точность» — ведёт лента без компаса, а её уход ещё не известен; иначе — «точность падает»
      st.kind = feed === 'relative' && !own.relN && !lostLead ? 'check' : 'falling';
      var elapsed = (Date.now() - holdCalib.at) / 1000;
      st.shown = lostLead || elapsed >= st.after;
      st.quick = st.shown && !!quickRecalTarget();
    }
    driftHint = st;
    // следующий срок — таймером, а не ближайшим тактом медленного цикла (до 1 с позже)
    if (driftHintTimerId) { clearTimeout(driftHintTimerId); driftHintTimerId = null; }
    if (st.after != null && !st.shown && active) {
      var leftMs = holdCalib.at + st.after * 1000 - Date.now();
      driftHintTimerId = setTimeout(function () { driftHintTimerId = null; if (active) { updateDriftHint(); showHoldWarn(); } },
        Math.max(0, leftMs) + 5);
    }
    if (elDriftRow) {
      elDriftRow.hidden = !st.shown;
      if (st.shown && elDriftText) {
        var word = TARGET_WORDS_ON[lastCalibTarget] || '';
        var head = st.kind === 'check' ? 'Сверьте точность' : 'Точность падает';
        elDriftText.textContent = st.quick
          ? head + ' — наведите центр на ' + word + ' и нажмите'
          : head + ' — нажмите ↻ Калиб.';
      }
      if (elQuickRecalBtn) {
        elQuickRecalBtn.hidden = !st.quick;
        if (st.quick) elQuickRecalBtn.textContent = '↻ ' + TARGET_WORDS[lastCalibTarget];
      }
    }
    updateCalibCrosshair();
  }

  /** Состояние своего гироскопа для getHold().own (копия, только чтение). */
  function ownSnapshot() {
    var o = own, a = o.angles, view = null;
    if (a) {
      var m = new Float64Array(9);
      computeOrientationMatrix(a.alpha, a.beta, a.gamma, m);
      view = { heading: cameraAxisAzimuth(m), elevation: cameraAxisElevation(m) };
    }
    return {
      axes: o.axes, axesResult: o.axesResult ? Object.assign({}, o.axesResult) : null,
      running: !!o.R, why: o.why, leading: ownLeads(), sticky: ownSticky,
      angles: a ? { alpha: a.alpha, beta: a.beta, gamma: a.gamma } : null,
      heading: view ? view.heading : null, elevation: view ? view.elevation : null,
      start: o.startAngles ? { seq: o.seq, at: o.startedAt, ts: o.startTs, alpha: o.startAngles.alpha,
        beta: o.startAngles.beta, gamma: o.startAngles.gamma, drift: o.drift } : null,
      diff: o.lastD, ref: o.ref, jump: o.jump ? Object.assign({}, o.jump) : null, jumps: o.jumps,
      lost: o.lost ? Object.assign({}, o.lost) : null,
      drift: o.drift * 60, driftN: o.driftN, driftLast: o.driftLast ? Object.assign({}, o.driftLast) : null,
      driftPrev: o.driftPrev ? Object.assign({}, o.driftPrev) : null,
      relDrift: o.relDrift * 60, relN: o.relN, relLast: o.relLast ? Object.assign({}, o.relLast) : null,
      relPair: o.relPair ? { e: o.relPair.e, dtS: o.relPair.dtS, rate: o.relPair.rate * 60, n: o.relPair.n } : null,
      fast: o.fast ? Object.assign({}, o.fast) : null, leadWhy: o.leadWhy, calN: o.calN,
      hint: { shown: driftHint.shown, quick: driftHint.quick, after: driftHint.after, kind: driftHint.kind,
        feed: driftHint.feed, target: lastCalibTarget },
      limits: { jumpDeg: HOLD_JUMP_DEG, compareMaxDps: HOLD_COMPARE_MAX_DPS, quietDps: HOLD_QUIET_DPS,
        quietMs: HOLD_QUIET_MS, hintS: HOLD_HINT_S, hintLearnedS: HOLD_HINT_LEARNED_S, tiltK: OWN_TILT_K,
        maxGapMs: OWN_MAX_GAP_MS, axesDeg: OWN_AXES_DEG, axesCos: OWN_AXES_COS,
        axesScale: [OWN_AXES_SCALE_MIN, OWN_AXES_SCALE_MAX], axesMinWin: OWN_AXES_MIN_WIN, jumpFastK: HOLD_JUMP_FAST_K,
        driftMinS: OWN_DRIFT_MIN_S, driftMaxDpm: OWN_DRIFT_MAX_DPM, warnDeg: HOLD_WARN_DEG, warnMinDpm: HOLD_WARN_MIN_DPM,
        warnMaxS: HOLD_WARN_MAX_S, fastDpm: OWN_FAST_DPM, fastDeg: OWN_FAST_DEG, fastBetterDeg: OWN_FAST_BETTER_DEG,
        fastApartDeg: OWN_FAST_APART_DEG, hintOwnMaxS: OWN_HINT_MAX_S,
        axesWinDeg: OWN_AXES_WIN_DEG, axesWinMaxMs: OWN_AXES_WIN_MAX_MS }
    };
  }

  /** Ответ браузера о доступе к devicemotion: 'granted', 'denied', 'prompt' или 'error' (сам вызов не удался). */
  function askMotionPermission() {
    try {
      return Promise.resolve(window.DeviceMotionEvent.requestPermission()).catch(function (e) {
        console.warn('ar.js: motion permission error', e);
        return 'error';
      });
    } catch (e) {
      console.warn('ar.js: motion permission error', e);
      return Promise.resolve('error');
    }
  }

  /** Ответ браузера о доступе к ленте ориентации: 'granted', 'denied', 'prompt' или 'error' (сам вызов не удался). */
  function askOrientationPermission(absolute) {
    try {
      return Promise.resolve(window.DeviceOrientationEvent.requestPermission(absolute)).catch(function (e) {
        console.warn('ar.js: orientation permission error', e);
        return 'error';
      });
    } catch (e) {
      console.warn('ar.js: orientation permission error', e);
      return Promise.resolve('error');
    }
  }

  /**
   * Подписка на датчики. Зовётся прямо из нажатия «НАВЕСТИСЬ»: разрешение браузер даёт только по жесту.
   * requestPermission есть в Safari и в Chrome на Android; для ленты с компасом её зовут с аргументом true.
   */
  async function startSensors(session) {
    sensorAccess = 'pending';
    var absoluteAllowed = true;
    var DOE = window.DeviceOrientationEvent;
    if (DOE && typeof DOE.requestPermission === 'function') {
      var answer = await askOrientationPermission(true);
      if (answer !== 'granted' && answer !== 'error') {
        // ленту с компасом не дали — просим обычную
        absoluteAllowed = false;
        answer = await askOrientationPermission(false);
      }
      if (session !== arSession || !active) return;
      if (answer !== 'granted' && answer !== 'error') {
        console.warn('ar.js: orientation permission denied');
        sensorAccess = 'denied';
        if (calibState === 'calibrating') updateCalibButtons();
        return;
      }
    }

    if (absoluteAllowed && 'ondeviceorientationabsolute' in window) {
      window.addEventListener('deviceorientationabsolute', onOrientationAbsolute);
      relativeAllowedAt = Date.now() + ABSOLUTE_FEED_WAIT_MS;
      feedTimerId = setTimeout(function () {
        feedTimerId = null;
        relativeAllowedAt = 0;
        adoptRelativeFeed();
      }, ABSOLUTE_FEED_WAIT_MS);
    } else {
      relativeAllowedAt = 0;        // ленты с компасом нет: обычная берётся с первого же события
    }
    window.addEventListener('deviceorientation', onOrientationRelative);

    silenceTimerId = setTimeout(function () {
      silenceTimerId = null;
      if (sensorReady) return;
      sensorAccess = 'silent';
      if (calibState === 'calibrating') updateCalibButtons();
    }, SENSOR_SILENCE_MS);

    startMotion(session);           // ответа не ждём: вход в AR от devicemotion не зависит
  }

  /**
   * Скорость поворота для защиты от рывков — devicemotion. Разрешение — тем же нажатием «НАВЕСТИСЬ», сразу за
   * ориентацией: нового нажатия оно не просит (в Safari доступ к движению и ориентации общий, и после «да» на
   * ориентацию окна уже нет). Отказ — AR работает как прежде, защита идёт запасным путём по лентам.
   */
  async function startMotion(session) {
    var DME = window.DeviceMotionEvent;
    if (DME && typeof DME.requestPermission === 'function') {
      var answer = await askMotionPermission();
      if (session !== arSession || !active) return;
      motionState.permission = answer;
      if (answer !== 'granted' && answer !== 'error') return;
    }
    window.addEventListener('devicemotion', onDeviceMotion);
  }

  function stopSensors() {
    window.removeEventListener('deviceorientationabsolute', onOrientationAbsolute);
    window.removeEventListener('deviceorientation', onOrientationRelative);
    window.removeEventListener('devicemotion', onDeviceMotion);
    if (feedTimerId) { clearTimeout(feedTimerId); feedTimerId = null; }
    if (silenceTimerId) { clearTimeout(silenceTimerId); silenceTimerId = null; }
    feedAngles = { absolute: null, relative: null, own: null };
    relativeIsCompass = false;
    motionState = { permission: 'none', events: 0, rated: 0, at: 0 };
    feedTrail = { absolute: [], relative: [] };
  }

  /* ==========================================================================
     Экран не гаснет, пока открыт AR (Screen Wake Lock). Когда страница уходит с экрана, браузер снимает
     запрет сам — при возврате он берётся заново. Где такого запрета нет, AR работает без него.
     ========================================================================== */
  function requestWakeLock() {
    if (!active || wakeLock || wakeLockPending) return;
    if (!navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') return;
    if (document.visibilityState !== 'visible') return;
    var request;
    try {
      request = navigator.wakeLock.request('screen');
    } catch (e) {
      console.warn('ar.js: wake lock unavailable', e);
      return;
    }
    wakeLockPending = true;
    var session = arSession;
    Promise.resolve(request).then(function (sentinel) {
      wakeLockPending = false;
      if (!active) {
        // из AR уже вышли: запрет не нужен
        Promise.resolve().then(function () { return sentinel.release(); }).catch(function () {});
        return;
      }
      wakeLock = sentinel;
      sentinel.addEventListener('release', function () {
        if (wakeLock === sentinel) wakeLock = null;
      });
    }, function (e) {
      wakeLockPending = false;
      console.warn('ar.js: wake lock unavailable', e);
      // отказ пришёл на запрос прошлого входа, а AR открыт заново: этот вход просит сам
      if (active && session !== arSession) requestWakeLock();
    });
  }

  function releaseWakeLock() {
    var sentinel = wakeLock;
    wakeLock = null;
    if (sentinel) Promise.resolve().then(function () { return sentinel.release(); }).catch(function () {});
  }

  function onPageVisibilityChange() {
    if (!active || document.visibilityState !== 'visible') return;
    if (wakeLock && wakeLock.released) wakeLock = null;   // запрет снят браузером, пока страницы не было на экране
    requestWakeLock();
  }

  /* ==========================================================================
     Орбиты (TLE): без них показывать нечего. Не загрузились — человеку об этом сказано,
     а загрузка повторяется, пока AR открыт (slowLoop).
     ========================================================================== */
  function loadOrbits(session) {
    if (orbitsState !== 'idle' && orbitsState !== 'failed') return Promise.resolve();
    // 'retrying' — повтор после неудачи: сообщение человеку остаётся, пока орбиты не загрузятся
    orbitsState = (orbitsState === 'failed') ? 'retrying' : 'loading';
    return Promise.resolve()
      .then(function () { return window.SatContactTle.loadTle(); })
      .then(function () {
        if (session === arSession) orbitsState = 'ready';
      }, function (e) {
        if (session !== arSession) return;
        console.warn('ar.js: TLE load error', e);
        orbitsState = 'failed';
        orbitsRetryAt = Date.now() + ORBITS_RETRY_MS;
      })
      .then(function () {
        if (session === arSession && active && calibState === 'calibrating') updateCalibButtons();
      });
  }

  /* ==========================================================================
     Аудио-прицел (Web Audio API)
     ========================================================================== */
  function initAudio() {
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      oscillator = audioCtx.createOscillator();
      gainNode = audioCtx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = AUDIO_MIN_HZ;
      gainNode.gain.value = 0;
      oscillator.connect(gainNode);
      gainNode.connect(audioCtx.destination);
      oscillator.start();
    } catch (e) {
      console.warn('ar.js: Web Audio API unavailable', e);
    }
  }

  function updateAudioPitch(angularOffsetDeg) {
    if (!oscillator || !gainNode || !audioCtx) return;
    var t = Math.min(Math.abs(angularOffsetDeg) / AUDIO_MAX_OFFSET_DEG, 1);
    var freq = AUDIO_MIN_HZ + t * (AUDIO_MAX_HZ - AUDIO_MIN_HZ);
    var vol = (state === 'focus' && soundEnabled) ? 0.15 : 0;
    oscillator.frequency.setTargetAtTime(freq, audioCtx.currentTime, 0.05);
    gainNode.gain.setTargetAtTime(vol, audioCtx.currentTime, 0.05);
  }

  function destroyAudio() {
    try {
      if (oscillator) { oscillator.stop(); oscillator.disconnect(); }
      if (gainNode) gainNode.disconnect();
      if (audioCtx) audioCtx.close();
    } catch (_) {}
    audioCtx = null;
    oscillator = null;
    gainNode = null;
  }

  /* ==========================================================================
     GPS-сервис: чтение координат из кеша
     ========================================================================== */
  function getGpsCoords() {
    return window.SatContactGps ? window.SatContactGps.getCoords() : null;
  }

  /* ==========================================================================
     Калибровочная машина состояний: переходы
     ========================================================================== */
  /** Что мешает калибровке — текст для человека: что случилось и что сделать. Пустая строка — всё готово. */
  function calibBlockReason() {
    if (orbitsState === 'failed' || orbitsState === 'retrying') {
      return 'Нет данных об орбитах — нужна сеть. Подключитесь к интернету: данные загрузятся сами.';
    }
    // Без места не посчитать ни Солнце с Луной, ни азимут на метку карты; азимуту ориентира числом место не нужно.
    if (!getGpsCoords() && targetNeedsPlace(selectedCalibTarget)) {
      return 'Нет координат — обновите по сети или введите вручную в Модуле 2';
    }
    if (!sensorReady) {
      if (sensorAccess === 'denied') {
        return 'Нет доступа к датчикам движения. Разрешите их сайту в настройках браузера и откройте AR заново.';
      }
      if (sensorAccess === 'silent') {
        return 'Датчики движения не отвечают. Проверьте, что они разрешены сайту в настройках браузера; ' +
          'если в телефоне их нет, AR работать не будет.';
      }
      return 'Ожидание сенсоров…';
    }
    if (!cameraStream) return 'Ожидание камеры…';
    // орбиты ещё грузятся: без них после «Зафиксировать» показывать нечего — ждём, пока загрузятся или не загрузятся
    if (orbitsState === 'loading') return 'Загрузка данных об орбитах…';
    return '';
  }

  /** Нужно ли цели место наблюдателя. Цель не выбрана — нужно: так строка состояния и говорит до выбора. */
  function targetNeedsPlace(id) {
    return !(id === 'landmark' && landmark && landmark.kind === 'azimuth');
  }

  function isReadyToCalibrate() {
    return calibBlockReason() === '';
  }

  function updateCalibButtons() {
    var reason = calibBlockReason();
    if (elCalibFixBtn) elCalibFixBtn.disabled = reason !== '' || !selectedCalibTarget;
    if (elCalibSensorStatus) {
      elCalibSensorStatus.textContent = reason;
      elCalibSensorStatus.hidden = reason === '';
    }
    // Работает обычная лента (без компаса) — об этом сказано отдельной строкой: калибровать можно.
    if (elCalibFeedNote) elCalibFeedNote.hidden = !(sensorReady && sensorState.feed === 'relative');
    updateCalibTargetsAvailability();
  }

  function showCalibPanel(visible) {
    if (elCalibPanel) elCalibPanel.hidden = !visible;
    if (elRecalibBtn) elRecalibBtn.hidden = visible;
    // 5-24: лупа при показе — вместе с «↻ Калиб.»: в панели калибровки своя кнопка лупы
    if (elViewZoomBtn) elViewZoomBtn.hidden = visible;
  }

  function clearCelestialAvailTimer() {
    if (celestialAvailTimerId) { clearInterval(celestialAvailTimerId); celestialAvailTimerId = null; }
  }

  /**
   * Где цель калибровки сейчас: { azimuth, elevation } или null — цель недоступна (нет места, нет ориентира).
   * coords — место из GPS-сервиса (с точностью и источником: они нужны ориентиру).
   */
  function targetPosition(id, coords, now) {
    var t = CALIB_TARGETS[id];
    if (!t) return null;
    if (t.sky && !coords) return null;
    var obs = coords ? { latitude: coords.latitude, longitude: coords.longitude,
      accuracy: coords.accuracy, source: coords.source } : null;
    return t.azEl(obs, now || new Date());
  }

  /**
   * Цели калибровки сейчас: [{ id, sky, azimuth, elevation, available, … }] — где цель и можно ли по ней калибровать.
   * Тела на небе — выше порога над горизонтом, без места их нет в списке. Ориентир — всегда в списке: годен ли он
   * (выбран, место достаточно точное, отсюда), где он (азимут, расстояние) и что сказать человеку — assessLandmark.
   */
  function getCalibTargetStates() {
    var coords = getGpsCoords();
    var now = new Date();
    var out = [];
    Object.keys(CALIB_TARGETS).forEach(function (id) {
      var t = CALIB_TARGETS[id];
      if (t.sky && !coords) return;
      var pos = targetPosition(id, coords, now);
      var st = {
        id: id,
        sky: !!t.sky,
        azimuth: pos ? pos.azimuth : null,
        elevation: pos ? pos.elevation : null,
        // порог высоты — только для тел на небе: ориентир стоит около 0° над горизонтом
        available: t.sky ? pos.elevation > CELESTIAL_ELEVATION_THRESHOLD : !!pos
      };
      if (!t.sky) {
        var a = assessLandmark(landmark, coords);
        st.kind = a.kind;
        st.distance = a.distance;
        st.block = a.block;
        st.warnings = a.warnings.slice();
      }
      out.push(st);
    });
    return out;
  }

  function updateCalibTargetsAvailability() {
    bindLandmarkPlace(getGpsCoords());
    var states = getCalibTargetStates();
    var byId = {};
    var skyKnown = false;
    var skyAvailable = false;
    states.forEach(function (s) {
      byId[s.id] = s;
      if (s.sky) {
        skyKnown = true;
        if (s.available) skyAvailable = true;
      }
    });

    calibTargetButtons.forEach(function (btn) {
      var s = byId[btn.dataset.calibTarget];
      // Кнопка ориентира доступна всегда: без годного ориентира она открывает выбор на карте
      btn.disabled = !s || (s.sky && !s.available);
    });
    if (selectedCalibTarget && !(byId[selectedCalibTarget] && byId[selectedCalibTarget].available)) {
      selectedCalibTarget = null;
    }
    syncTargetSelection();
    updateCalibCrosshair();
    updateLandmarkUi(byId.landmark || null);

    // Солнце и Луна под горизонтом (место известно): сказать, что есть калибровка по карте
    if (elCalibNoTargets) elCalibNoTargets.hidden = !skyKnown || skyAvailable;
    updateFixButton();
    updateLiveDelta(true);
  }

  function syncTargetSelection() {
    calibTargetButtons.forEach(function (btn) {
      btn.classList.toggle('selected', btn.dataset.calibTarget === selectedCalibTarget);
    });
  }

  function onSelectCalibTarget(evt) {
    var btn = evt.currentTarget;
    if (!btn || btn.disabled) return;
    var id = btn.dataset.calibTarget;
    // «Карта» без годного ориентира — сразу выбор ориентира на карте
    if (!CALIB_TARGETS[id].sky && !targetPosition(id, getGpsCoords())) {
      openPicker('pick');
      return;
    }
    selectedCalibTarget = (selectedCalibTarget === id) ? null : id;
    updateCalibTargetsAvailability();
  }

  function updateFixButton() {
    if (!elCalibFixBtn) return;
    elCalibFixBtn.disabled = !selectedCalibTarget || !isReadyToCalibrate();
  }

  function updateCalibCrosshair() {
    if (!elCalibCrosshair) return;
    // 5-23: после калибровки прицел цели виден, пока видна кнопка быстрой перекалибровки — навести центр на цель
    var id = calibState === 'calibrating' ? selectedCalibTarget
      : (calibState === 'rendering' && driftHint.quick ? lastCalibTarget : null);
    if (!id) {
      elCalibCrosshair.classList.remove('visible');
      return;
    }
    elCalibCrosshair.className =
      'ar-view__calib-crosshair visible ar-view__calib-crosshair--' + id;
  }

  /**
   * Курс оси камеры по датчику — без поправки калибровки: азимут её оси в мире по полной матрице, а не по одному
   * углу alpha (alpha меняется и от наклона телефона вбок). Матрица собирается заново из нынешних углов датчика:
   * хранимая могла остаться от прошлой калибровки («Калиб.» обнуляет поправку, а матрица до нового события
   * датчика — прежняя). Склонение входит в курс и в матрицу кадра одинаково и сокращается.
   * Одна формула для «Зафиксировать» (поправки обеих лент), живой разности в панели, подруливания по карте и строки
   * расхождения лент. feed — лента ('absolute' | 'relative'); без него — та, что рисует картинку.
   */
  function sensorHeading(feed) {
    var s = feedNow(feed);
    computeOrientationMatrix(s.alpha - magneticDeclination, s.beta, s.gamma, headingMatrix);
    var sensorAz = cameraAxisAzimuth(headingMatrix);
    return sensorAz;
  }

  /** Последние углы ленты: у той, что рисует картинку, — sensorState, у другой — feedAngles (null — углов не было). */
  function feedNow(feed) {
    return (!feed || feed === sensorState.feed) ? sensorState : feedAngles[feed];
  }

  /** Поправка курса: азимут цели минус курс оси камеры по ленте, к ±180°. */
  function calibDelta(trueAzimuth, heading) {
    var d = trueAzimuth - heading;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    return d;
  }

  /** Высота оси камеры над горизонтом, градусы: z оси камеры в мире = −m8. От поправки курса не зависит. */
  function cameraAxisElevation(m) {
    return Math.asin(Math.max(-1, Math.min(1, -m[8]))) * RAD;
  }

  /**
   * Калибровка: ось камеры сейчас смотрит на азимут trueAzimuth. Поправка курса каждой ленты = trueAzimuth − курс оси
   * камеры по этой ленте (sensorHeading) в этот же миг, к ±180° (holdCalib). Дальше картинку ведёт лента режима
   * удержания (chooseHold) со своей поправкой. targetId — цель; у ориентира запоминается, где рисовать его метку.
   * Свой гироскоп (5-23): сначала учит уход с прошлой калибровки, потом стартует с позы ленты без компаса — его поправка
   * той же функцией курса (sensorHeading). Быструю перекалибровку (кнопка «↻ <цель>») зовут, когда AR уже рисует.
   * 5-25: после учения — не вести ли картинку своему гироскопу (ownFastCheck); переход только здесь, при калибровке:
   * обе ленты в этот миг поправлены на одну цель, картинка не прыгает.
   */
  function applyCalibration(trueAzimuth, targetId) {
    var pre = sensorState.feed || 'absolute';        // лента, по которой калибровали (до калибровки)
    if (pre === 'own') pre = 'relative';             // быстрая перекалибровка при своём гироскопе: его лента — без компаса
    var other = pre === 'absolute' ? 'relative' : 'absolute';
    var calib = { absolute: null, relative: null, own: null, trueAzimuth: trueAzimuth, declination: magneticDeclination,
      at: Date.now() };
    calib[pre] = calibDelta(trueAzimuth, sensorHeading(pre));
    if (feedAngles[other]) calib[other] = calibDelta(trueAzimuth, sensorHeading(other));
    ownLearn(trueAzimuth);
    relLearn(trueAzimuth);
    ownFastCheck();
    ownStart();
    if (own.R) calib.own = calibDelta(trueAzimuth, sensorHeading('own'));
    own.corr = calib.own;
    own.calN++;
    own.cal = { at: calib.at, relCorr: calib.relative, jumps0: own.jumps, maxW: 0, n: own.calN };
    holdCalib = calib;
    lastCalibTarget = CALIB_TARGETS[targetId] ? targetId : null;
    var feed = chooseHold(pre);
    calibrationDelta = calib[feed];
    setPictureFeed(feed);

    landmarkFix = null;
    if (targetId === 'landmark') {
      var a = assessLandmark(landmark, getGpsCoords());
      if (a.usable) {
        sensorHeading(feed);        // матрица курса — по ленте, что теперь рисует картинку
        // метка ориентира — на его азимуте; высота — где был прицел (ось камеры) в момент нажатия
        landmarkFix = { azimuth: a.azimuth, elevation: cameraAxisElevation(headingMatrix), distance: a.distance };
      }
    }

    refreshOrientationMatrix();
    refreshCalibBody();             // 5-08: метка Солнца или Луны — с первого кадра после калибровки по нему
    resetHoldWarn();
    resetJerk();                    // новая калибровка снимает защиту от рывков
    clearCelestialAvailTimer();
    // 5-24: быстрая перекалибровка «↻ <цель>» при показе лупу не трогает — ею и наводились на цель; «Зафиксировать» в панели
    // (и подруливание по карте) — к обычному виду
    var keepMagnifier = calibState === 'rendering';
    if (!keepMagnifier) {
      setMagnifier(1);                // после «Зафиксировать» вид обычный
    }
    if (calibState === 'rendering') updateHoldUi();   // быстрая перекалибровка: AR уже рисует, циклы уже идут
    else enterRendering();
  }

  /* ==========================================================================
     Удержание после калибровки: какая лента ведёт картинку, кнопка компаса, строка расхождения лент
     ========================================================================== */
  /** Можно ли держать картинку в режиме mode: у ленты есть поправка с нажатия; лента без компаса — без absolute. */
  function holdAvailable(mode) {
    if (!holdCalib) return false;
    if (mode === 'gyro') return holdCalib.relative != null && !relativeIsCompass;
    return holdCalib.absolute != null;
  }

  /** Режим удержания после «Зафиксировать» (holdMode, holdReason) → лента, что поведёт картинку. pre — лента калибровки. */
  function chooseHold(pre) {
    var gyroOk = holdAvailable('gyro');
    var compassOk = holdAvailable('compass');
    if (!gyroOk) holdReason = relativeIsCompass ? 'relative-absolute' : 'no-relative';
    else holdReason = compassOk ? '' : 'no-compass';
    if (gyroOk && (holdPref === 'gyro' || !compassOk)) {
      holdMode = 'gyro';
      return ownLeads() ? 'own' : 'relative';      // 5-23: у телефона, где лента без компаса скакала, — свой гироскоп
    }
    holdMode = 'compass';
    return compassOk ? 'absolute' : pre;
  }

  /** Перевести картинку на ленту режима mode с её поправкой с того же нажатия «Зафиксировать». */
  function applyHoldMode(mode) {
    var feed = mode === 'gyro' ? (ownLeads() ? 'own' : 'relative') : 'absolute';
    holdMode = mode;
    calibrationDelta = holdCalib[feed];
    setPictureFeed(feed);
    updateHoldUi();
  }

  /** Кнопка «🧭 К компасу» / «Без компаса»: выбор держится до выхода из AR. */
  function onHoldBtnClick() {
    if (calibState !== 'rendering' || !holdMode) return;
    var want = holdMode === 'gyro' ? 'compass' : 'gyro';
    if (!holdAvailable(want)) return;
    holdPref = want;
    applyHoldMode(want);
  }

  function resetHoldWarn() {
    holdWarn = { shown: false, value: null, sample: null };
    showHoldWarn();
  }

  /**
   * Строка расхождения лент (Р2.7): курс оси камеры по ленте с компасом и по ленте без компаса, каждый со своей
   * поправкой с нажатия, — на сколько прыгнула бы картинка при переходе на другую ленту. Сверяется раз в такт (1 с) и
   * только если ось камеры (по ленте без компаса) за такт сдвинулась меньше HOLD_STILL_DEG. Показать — от
   * HOLD_WARN_ON_DEG, снять — ниже HOLD_WARN_OFF_DEG. «Гироскоп» здесь (5-23) — лента, что ведёт картинку в режиме
   * «гироскоп»: свой гироскоп, если ведёт он, иначе лента без компаса.
   */
  function updateHoldWarn() {
    var w = holdWarn;
    var gf = ownLeads() ? 'own' : 'relative';
    if (calibState !== 'rendering' || !holdAvailable('gyro') || !holdAvailable('compass') ||
        !feedNow('absolute') || !feedNow(gf)) {
      if (w.shown || w.sample) resetHoldWarn();
      return;
    }
    var now = Date.now();
    if (w.sample && now - w.sample.t < HOLD_SAMPLE_MS) return;
    var hA = sensorHeading('absolute') + holdCalib.absolute;
    var hR = sensorHeading(gf) + holdCalib[gf];
    var eR = cameraAxisElevation(headingMatrix);
    var prev = w.sample;
    w.sample = { t: now, az: hR, el: eR };
    // телефон поворачивают — сверку пропустить: события двух лент приходят в разные моменты
    if (!prev || Math.abs(wrap180(hR - prev.az)) >= HOLD_STILL_DEG || Math.abs(eR - prev.el) >= HOLD_STILL_DEG) return;
    var d = wrap180(hA - hR);
    w.value = d;
    if (!w.shown && Math.abs(d) >= HOLD_WARN_ON_DEG) w.shown = true;
    else if (w.shown && Math.abs(d) < HOLD_WARN_OFF_DEG) w.shown = false;
    showHoldWarn();
  }

  /** Показана ли строка защиты от рывков: защита сработала, а картинку ведёт лента без компаса. */
  function jerkWarnShown() {
    return calibState === 'rendering' && holdMode === 'gyro' && jerk.tripped;
  }

  /**
   * Две строки предупреждений после калибровки: защита от рывков и расхождение лент. На экране — одна.
   * Режим «гироскоп», защита сработала — строка о рывке; она главнее и заменяет строку расхождения (причина названа,
   * действие то же — «↻ Калиб.»), а расхождение с компасом, если оно сейчас «показано», стоит в ней в скобках.
   * Режим «компас» — строки о рывке нет: картинку ведёт лента с компасом, её рывок надолго не сбивает; но защита
   * остаётся сработавшей, и строка появится, как только человек вернёт «Без компаса». Строка расхождения в режиме
   * «компас» после рывка не советует «Без компаса»: лента без компаса и есть подозреваемая.
   * 5-23: предупреждение «точность падает» / «сверьте точность» (#arDriftRow) — своя строка; строку расхождения оно не
   * прячет (доработка 1: предупреждение теперь бывает и при ленте без компаса — прятать значило бы менять 5-07).
   */
  function showHoldWarn() {
    var w = holdWarn;
    var diverged = calibState === 'rendering' && !!holdMode && w.shown && w.value != null;
    var n = diverged ? formatDeg(Math.abs(w.value)) : '';
    var jerked = jerkWarnShown();
    if (elJerkWarn) {
      elJerkWarn.hidden = !jerked;
      if (jerked) {
        elJerkWarn.textContent = 'После резкого поворота метки могли сбиться' +
          (diverged ? ' (с компасом расходятся на ' + n + ')' : '') + ' — нажмите ↻ Калиб.';
      }
    }
    if (!elHoldWarn) return;
    var show = diverged && !jerked;
    elHoldWarn.hidden = !show;
    if (!show) return;
    if (holdMode === 'compass') {
      elHoldWarn.textContent = jerk.tripped
        ? 'После резкого поворота гироскоп мог сбиться: расходится с картинкой на ' + n + '. Картинку ведёт компас; точнее — ↻ Калиб.'
        : 'Гироскоп расходится с картинкой на ' + n + ': картинка по компасу может ошибаться. «Без компаса» или ↻ Калиб.';
    } else {
      elHoldWarn.textContent = 'Компас расходится с картинкой на ' + n + ' — картинку держит гироскоп. Если метки ушли с предметов — ↻ Калиб.';
    }
  }

  /** Строка режима и кнопка компаса: видны только после калибровки. 5-23: «свой гироскоп», если картинку ведёт он. */
  function updateHoldUi() {
    updateDriftHint();
    if (!elHoldRow) return;
    var show = calibState === 'rendering' && !!holdMode;
    elHoldRow.hidden = !show;
    if (show) {
      var text, btn = '';
      if (holdMode === 'gyro') {
        var gyroWord = sensorState.feed === 'own' ? 'свой гироскоп' : 'гироскоп';
        text = 'Удержание: ' + gyroWord + (holdReason === 'no-compass' ? ' (компас не отвечает)' : '');
        if (holdAvailable('compass')) btn = '🧭 К компасу';
      } else if (holdAvailable('gyro')) {
        text = 'Удержание: компас';
        btn = 'Без компаса';
      } else {
        text = 'Удержание: компас — без компаса недоступно на этом телефоне';
      }
      if (elHoldText) elHoldText.textContent = text;
      if (elHoldBtn) {
        elHoldBtn.hidden = !btn;
        elHoldBtn.textContent = btn;
      }
    }
    showHoldWarn();
  }

  function onFixCalibration() {
    if (!isReadyToCalibrate() || !selectedCalibTarget) return;
    var target = CALIB_TARGETS[selectedCalibTarget];
    if (!target) return;
    var truePos = targetPosition(selectedCalibTarget, getGpsCoords(), new Date());
    if (!truePos) return;
    if (navigator.vibrate) navigator.vibrate(50);
    applyCalibration(truePos.azimuth, selectedCalibTarget);
  }

  /* ==========================================================================
     Живая разность до «Зафиксировать»: азимут цели минус курс оси камеры по датчику — то, что станет поправкой.
     Прицел на цели — число держится на месте; скачет — компас неспокоен.
     ========================================================================== */
  function updateLiveDelta(force) {
    if (!elCalibDelta) return;
    var now = Date.now();
    if (!force && now - lastLiveDeltaAt < LIVE_DELTA_MS) return;
    lastLiveDeltaAt = now;
    var pos = (active && calibState === 'calibrating' && selectedCalibTarget && sensorReady)
      ? targetPosition(selectedCalibTarget, getGpsCoords(), new Date(now)) : null;
    if (!pos) {
      elCalibDelta.hidden = true;
      calibLine = null;
      return;
    }
    var heading = sensorHeading();
    var delta = wrap180(pos.azimuth - heading);
    // 5-08 (Р3.3): где цель — её высота словами. 5-28: стрелки и слов «примерно, по компасу» в строке (5-27) больше нет —
    // куда повернуть телефон, показывают метка цели «по компасу» на картинке и стрелка из прицела к ней (calibViewNow);
    // число при стрелке — этот же текст «разницы»: строка и стрелка меняют его в один миг.
    var deltaText = (delta >= 0 ? '+' : '−') + formatDeg(Math.abs(delta));
    calibLine = { id: selectedCalibTarget, azimuth: pos.azimuth, elevation: pos.elevation, delta: delta, deltaText: deltaText };
    elCalibDelta.textContent = 'Азимут цели ' + formatDeg(pos.azimuth) + ' · камера ' + formatDeg(heading) +
      ' · разница ' + deltaText + ' · высота цели ' + formatDeg(pos.elevation);
    elCalibDelta.hidden = false;
  }

  /* ==========================================================================
     Вид «до калибровки» (задача 5-28): что нарисовать на картинке, пока открыта панель калибровки
     ========================================================================== */
  /**
   * Метка выбранной цели «по компасу» и стрелка к ней — параметр calibView кадра (ar-render.js, drawCalibView) или null.
   * Метка есть, когда строка разности на экране (цель выбрана и доступна, датчики отвечают) и картинку ведёт компас. Картинку
   * ведёт лента без компаса, ещё не откалиброванная (компаса нет: её ноль курса случаен), — направления нет вовсе: ни метки,
   * ни стрелки. Место цели — из строки разности (обновляется не реже раза в секунду); у ориентира высота не задана — метка
   * на азимуте по компасу и на высоте оси камеры (так же после калибровки её высота — высота прицела в миг нажатия).
   * Стрелка видна, пока расчётное место дальше CALIB_HINT_FAR_DEG от оси камеры, и пропадает ближе CALIB_HINT_NEAR_DEG.
   */
  function calibViewNow() {
    if (!active || calibState !== 'calibrating' || !sensorReady || !calibLine || calibLine.id !== selectedCalibTarget) {
      calibHintOn = false;
      return null;
    }
    var byCompass = sensorState.feed === 'absolute' || (sensorState.feed === 'relative' && relativeIsCompass);
    var id = calibLine.id;
    var el = id === 'landmark' ? cameraAxisElevation(orientationMatrix) : calibLine.elevation;
    var fh = byCompass ? frameHint(calibLine.azimuth, el) : null;
    if (!fh) {
      calibHintOn = false;
      return null;
    }
    calibHintOn = fh.dirDeg != null && fh.offDeg > (calibHintOn ? CALIB_HINT_NEAR_DEG : CALIB_HINT_FAR_DEG);
    return { id: id, azimuth: calibLine.azimuth, elevation: el, caption: CALIB_CAPTIONS[id] || '', hint: fh,
      arrow: calibHintOn, arrowText: calibLine.deltaText, deltaDeg: calibLine.delta, zone: CALIB_AIM_ZONE[id] || null };
  }

  /** Кадр панели калибровки: метка цели и стрелка — или чистый холст, если показывать нечего (тогда один раз). */
  function drawCalibFrame() {
    var renderer = window.SatContactArRender;
    if (!renderer || !rendererReady) return;
    var cv = calibViewNow();
    if (!cv) calibViewInfo = null;
    if (!cv && calibViewBlank) return;
    calibViewBlank = !cv;
    // панель калибровки сменила высоту (выбрана цель — появилась строка разности, строки ориентира) — место для стрелки
    // заново, не дожидаясь такта в 1 с
    if (cv && elCalibPanel && elCalibPanel.getBoundingClientRect) {
      var panelTop = elCalibPanel.getBoundingClientRect().top;
      if (panelTop !== calibPanelTop) { calibPanelTop = panelTop; measureArrowSpace(); }
    }
    var frame = { mode: 'calibrating', orientationMatrix: orientationMatrix, calibView: cv, arrowRects: arrowRects };
    frame.fovLongDeg = currentFovLongDeg();
    frame.streamWidth = elVideo ? elVideo.videoWidth : 0;
    frame.streamHeight = elVideo ? elVideo.videoHeight : 0;
    frame.zoom = currentZoom();
    frame.screenAngle = screenAngleDeg();
    renderer.draw(frame);
    if (cv) {
      // стрелка нарисована? (правило показа её разрешило, и ей нашлось место между прицелом, строками, кнопками и меткой)
      var drawn = renderer.getHints ? renderer.getHints() : null;
      calibViewInfo = { offDeg: cv.hint.offDeg, deltaDeg: cv.deltaDeg, dirDeg: cv.hint.dirDeg,
        arrow: !!(drawn && drawn.arrow && drawn.arrow.len > 0) };
    }
  }

  /**
   * Цикл кадров панели калибровки: тот же такт, что у показа спутников (RENDER_INTERVAL_MS), та же заявка rafId — идёт
   * только один из двух циклов; выход из AR и «Зафиксировать» его останавливают.
   */
  function calibLoop() {
    if (!active || calibState !== 'calibrating') return;
    rafId = requestAnimationFrame(calibLoop);
    var now = Date.now();
    var due = now - lastRenderTime >= RENDER_INTERVAL_MS;      // не чаще кадров показа
    if (!due) return;
    lastRenderTime = now;
    drawCalibFrame();
  }

  function startCalibFrames() {
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    ensureRenderer();
    calibViewBlank = false;         // первый кадр чистит холст, что бы на нём ни осталось
    calibPanelTop = null;
    lastRenderTime = 0;
    rafId = requestAnimationFrame(calibLoop);
  }

  /** Рендер создаётся один раз за вход в AR (до 5-28 — при первом «Зафиксировать»). */
  function ensureRenderer() {
    if (rendererReady || !window.SatContactArRender) return;
    window.SatContactArRender.init(elCanvasGL, elCanvas);
    rendererReady = true;
  }

  /**
   * Где точка (az, el) относительно кадра сейчас (5-08): та же проекция, что у меток, — матрица кадра, угол экрана, фокус
   * по холсту и потоку камеры с лупой. → aimHint ar-render.js ({ inFrame, x, y, dirDeg, offDeg }) или null (холста нет).
   */
  function frameHint(az, el) {
    var R = window.SatContactArRender;
    if (!R || !R.aimHint || !R.screenMatrixOf || !elCanvas || !elCanvas.getBoundingClientRect) return null;
    var r = elCanvas.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return null;
    var f = R.computeFocalPx(r.width, r.height, elVideo ? elVideo.videoWidth : 0, elVideo ? elVideo.videoHeight : 0,
      currentFovLongDeg()) * currentZoom();
    if (!(f > 0) || !isFinite(f)) return null;
    return R.aimHint(az, el, R.screenMatrixOf(orientationMatrix, screenAngleDeg()), f, r.width, r.height);
  }

  /* ==========================================================================
     Ориентир «по карте»: годен ли он для калибровки и что сказать человеку
     ========================================================================== */
  function wrap180(x) { return ((x + 180) % 360 + 360) % 360 - 180; }
  function norm360(x) { return ((x % 360) + 360) % 360; }

  /** 123.44 → «123,4°» */
  function formatDeg(x) { return x.toFixed(1).replace('.', ',') + '°'; }

  /** Ошибка азимута при сдвиге точки на shiftM метров на расстоянии distM: «0,29°», «5,7°», «76°» */
  function errorDegText(shiftM, distM) {
    var e = Math.atan(shiftM / distM) * RAD;
    return (e < 1 ? e.toFixed(2) : e < 10 ? e.toFixed(1) : String(Math.round(e))).replace('.', ',') + '°';
  }

  /** 856 → «856 м», 1234 → «1,23 км», 12345 → «12,3 км» */
  function formatDistance(m) {
    if (m < 1000) return Math.round(m) + ' м';
    var km = m / 1000;
    return (km < 10 ? km.toFixed(2) : km < 100 ? km.toFixed(1) : String(Math.round(km))).replace('.', ',') + ' км';
  }

  /** Точность места: 5 → «±5 м», 5000 → «±5 км», 1500 → «±1,5 км» */
  function formatAccuracy(acc) {
    if (acc < 1000) return '±' + Math.round(acc) + ' м';
    var km = acc / 1000;
    return '±' + (Math.abs(km - Math.round(km)) < 0.05 ? String(Math.round(km)) : km.toFixed(1).replace('.', ',')) + ' км';
  }

  /** Источник и точность места: «GPS ±5 м», «сеть ±5 км», «вручную» */
  function placeText(coords) {
    if (!coords) return '';
    var names = { gps: 'GPS', network: 'сеть', manual: 'вручную', cached: 'кеш' };
    var src = names[coords.source] || (coords.source ? String(coords.source) : 'место');
    return coords.accuracy > 0 ? src + ' ' + formatAccuracy(coords.accuracy) : src;
  }

  /**
   * Годен ли ориентир lm для калибровки с места coords (из GPS-сервиса) и что сказать человеку.
   * → { kind, usable, azimuth, distance, moved, place, block — почему нельзя, warnings — о чём предупредить }.
   * Метка на карте: азимут и расстояние — обратная задача на эллипсоиде от нынешнего места до метки; нельзя без места,
   * при месте хуже LANDMARK_ACC_MAX_M (и «по сети») и если отсюда до места выбора дальше LANDMARK_MOVE_M.
   * Азимут числом: годен без места; нельзя, если отсюда до места выбора дальше LANDMARK_MOVE_M (место выбора — место
   * при вводе или первое появившееся после, bindLandmarkPlace).
   */
  function assessLandmark(lm, coords) {
    var res = { kind: lm ? lm.kind : null, usable: false, azimuth: null, distance: null, moved: null,
      text: '', place: placeText(coords), block: '', warnings: [] };
    if (!lm) {
      res.block = 'Ориентир не выбран.';
      return res;
    }
    var Geo = window.SatContactMapGeo;
    if (lm.from && coords && Geo) {
      var mv = Geo.inverseGeodesic(lm.from.lat, lm.from.lon, coords.latitude, coords.longitude);
      res.moved = mv ? mv.distance : null;
    }
    if (res.moved != null && res.moved > LANDMARK_MOVE_M) {
      res.block = (lm.kind === 'azimuth' ? 'Азимут введён' : 'Ориентир выбран') + ' в ' + formatDistance(res.moved) +
        ' отсюда — выберите его заново.';
      return res;
    }
    if (lm.kind === 'azimuth') {
      res.azimuth = norm360(lm.azimuth);
      res.text = 'азимут ' + formatDeg(res.azimuth) + ' (числом)';
      res.usable = true;
      return res;
    }
    if (!coords) {
      res.block = 'Нет координат — азимут на метку не посчитать. Дождитесь места или введите азимут числом.';
      return res;
    }
    if (!Geo) {
      res.block = 'Нет расчёта карты (map-geo.js не загрузился).';
      return res;
    }
    var g = Geo.inverseGeodesic(coords.latitude, coords.longitude, lm.lat, lm.lon);
    if (!g || !(g.distance >= 1)) {
      res.block = 'Метка стоит там же, где вы: выберите предмет вдали.';
      return res;
    }
    res.azimuth = g.azimuth1;
    res.distance = g.distance;
    res.text = 'азимут ' + formatDeg(g.azimuth1) + ' · ' + formatDistance(g.distance);
    var acc = coords.accuracy > 0 ? coords.accuracy : null;
    if (acc != null && acc > LANDMARK_ACC_MAX_M) {
      res.block = 'Место известно лишь с точностью ' + formatAccuracy(acc) +
        (coords.source === 'network' ? ' (по сети)' : '') + ': по метке на карте ошибка до ' +
        errorDegText(acc, g.distance) + '. Включите GPS и дождитесь точного места — или введите азимут числом.';
      return res;
    }
    if (acc == null) {
      res.warnings.push('Точность места неизвестна' + (coords.source === 'manual' ? ' (введено вручную)' : '') +
        ': ошибка места 10 м даст ' + errorDegText(10, g.distance) + '.');
    } else if (acc > LANDMARK_ACC_GOOD_M) {
      res.warnings.push('Место известно с точностью ' + formatAccuracy(acc) + ': ошибка азимута до ' +
        errorDegText(acc, g.distance) + '.');
    }
    if (g.distance < LANDMARK_NEAR_M) {
      res.warnings.push('Ориентир ближе 1 км: сдвиг снимка или места на ' + LANDMARK_SHIFT_M + ' м даёт ошибку ' +
        errorDegText(LANDMARK_SHIFT_M, g.distance) + ' — лучше предмет дальше.');
    }
    res.usable = true;
    return res;
  }

  /**
   * Азимут числом, введённый без места: местом выбора становится первое место, что появилось после ввода, — дальше
   * то же правило «ушёл дальше LANDMARK_MOVE_M — не предлагается». Пока места нет, в панели — предупреждение.
   */
  function bindLandmarkPlace(coords) {
    if (!landmark || landmark.from || !coords) return;
    landmark.from = { lat: coords.latitude, lon: coords.longitude, accuracy: coords.accuracy, source: coords.source };
  }

  function landmarkButton() {
    for (var i = 0; i < calibTargetButtons.length; i++) {
      if (calibTargetButtons[i].dataset.calibTarget === 'landmark') return calibTargetButtons[i];
    }
    return null;
  }

  /** Кнопка ориентира и строка о нём в панели калибровки; st — состояние цели из getCalibTargetStates. */
  function updateLandmarkUi(st) {
    var btn = landmarkButton();
    if (btn) {
      var text = '🗺️ Карта';
      if (st && st.available) {
        text = '🗺️ ' + Math.round(st.azimuth) % 360 + '°' +
          (st.kind === 'point' ? ' · ' + formatDistance(st.distance) : ' (число)');
      }
      if (btn.textContent !== text) btn.textContent = text;
    }
    if (!elCalibLandmarkRow) return;
    var show = !!(st && st.available && selectedCalibTarget === 'landmark' && calibState === 'calibrating');
    elCalibLandmarkRow.hidden = !show;
    if (!show) return;
    var coords = getGpsCoords();
    var info = 'Ориентир: азимут ' + formatDeg(st.azimuth);
    if (st.kind === 'point') {
      info += ' · ' + formatDistance(st.distance) + (coords ? ' · место ' + placeText(coords) : '');
    } else {
      info += ' (введён числом)';
    }
    if (elCalibLandmarkInfo) elCalibLandmarkInfo.textContent = info;
    var warns = (st.warnings || []).slice();
    if (st.kind === 'azimuth' && !coords) {
      warns.push('Нет координат: по азимуту числом калибровать можно, спутники появятся, когда место определится.');
    }
    if (elCalibLandmarkWarn) {
      elCalibLandmarkWarn.textContent = warns.join(' ');
      elCalibLandmarkWarn.hidden = !warns.length;
    }
  }

  /* ==========================================================================
     Выбор ориентира и подруливание — на карте модуля 2 поверх AR (app.js: window.openLandmarkPicker).
     AR при этом не останавливается: камера, датчики и место продолжают работать.
     ========================================================================== */
  function openPicker(mode) {
    if (!active || calibState !== 'calibrating' || typeof window.openLandmarkPicker !== 'function') return false;
    var session = arSession;
    return !!window.openLandmarkPicker({
      mode: mode,                   // 'pick' — выбрать ориентир; 'steer' — подрулить лучом
      landmark: landmark ? JSON.parse(JSON.stringify(landmark)) : null,
      // годен ли ориентир отсюда: новая метка или число (место выбора — нынешнее); без аргумента — нынешний ориентир
      assess: function (candidate) { return assessLandmark(candidate || landmark, getGpsCoords()); },
      // курс оси камеры по датчику без поправки — для луча подруливания; null — датчики ещё молчат
      heading: function () { return (active && sensorReady) ? sensorHeading() : null; },
      // откуда место и с какой точностью: «GPS ±5 м»
      place: function () { return placeText(getGpsCoords()); },
      onClose: function (result) { onPickerClosed(session, result); }
    });
  }

  /** Карта закрыта: result — { kind: 'point', lat, lon, sourceId } | { kind: 'azimuth', azimuth } |
   *  { kind: 'steer', offset } | null (отмена). */
  function onPickerClosed(session, result) {
    if (session !== arSession || !active || calibState !== 'calibrating') return;
    if (result && (result.kind === 'point' || result.kind === 'azimuth')) {
      var c = getGpsCoords();
      landmark = {
        kind: result.kind,
        lat: result.kind === 'point' ? result.lat : null,
        lon: result.kind === 'point' ? result.lon : null,
        azimuth: result.kind === 'azimuth' ? norm360(result.azimuth) : null,
        from: c ? { lat: c.latitude, lon: c.longitude, accuracy: c.accuracy, source: c.source } : null,
        at: Date.now(),
        sourceId: result.sourceId || null
      };
      if (targetPosition('landmark', c)) selectedCalibTarget = 'landmark';
    } else if (result && result.kind === 'steer') {
      if (applySteer(result.offset)) return;
    }
    updateCalibButtons();
  }

  /**
   * Подруливание: на карте луч от своей точки = курс оси камеры по датчику + поворот (кнопки ±1°, ±5°). Телефон
   * смотрит на ориентир, луч доведён до ориентира — значит, настоящий курс камеры = курс по датчику + поворот:
   * та же калибровка, что «Зафиксировать», поправка курса равна повороту.
   */
  function applySteer(offset) {
    if (!isFinite(offset) || !isReadyToCalibrate()) return false;
    if (navigator.vibrate) navigator.vibrate(50);
    applyCalibration(sensorHeading() + offset, landmark ? 'landmark' : null);
    return true;
  }

  function enterRendering() {
    calibState = 'rendering';
    // 5-28: цикл кадров панели калибровки остановлен, метки «по компасу» и стрелки к ней на холсте больше нет — дальше
    // рисует показ
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    if (rendererReady && window.SatContactArRender) window.SatContactArRender.clear();
    calibHintOn = false;
    calibViewInfo = null;
    showCalibPanel(false);
    updateCalibCrosshair();
    updateHoldUi();

    if (!renderingStarted) {
      startRendering();
    } else {
      startTrajectoryTimer();
      lastRenderTime = 0;
      rafId = requestAnimationFrame(renderLoop);
    }

    if (focusedNoradId) {
      setFocus(focusedNoradId);
      soundEnabled = true;
    } else if (currentNoradIds.length === 1) {
      setFocus(currentNoradIds[0]);
      soundEnabled = true;
    }

    slowLoop();
  }

  function triggerRecalibration() {
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    stopTrajectoryTimer();
    if (gainNode && audioCtx) {
      gainNode.gain.setTargetAtTime(0, audioCtx.currentTime, 0.05);
    }

    var renderer = window.SatContactArRender;
    if (renderer && renderer.clear) renderer.clear();
    if (elCrosshair) elCrosshair.classList.remove('visible');

    calibrationDelta = 0;
    calibState = 'calibrating';
    // До калибровки — как до задачи 5-07: курс и живую разность даёт лента с компасом (если у неё были углы). Углы
    // берутся её последние; матрица кадра до нового события датчика остаётся прежней — курс калибровки собирает свою.
    var abs = feedAngles.absolute;
    // 5-23: без компаса калибруют по ленте без компаса, как до 5-23, а не по своему гироскопу; сам свой гироскоп
    // идёт дальше — по новой калибровке он узнает свой уход
    if (!abs && sensorState.feed === 'own' && feedAngles.relative) setPictureFeed('relative');
    if (sensorState.feed !== 'absolute' && abs) {
      sensorState.feed = 'absolute';
      sensorState.alpha = abs.alpha;
      sensorState.beta = abs.beta;
      sensorState.gamma = abs.gamma;
      sensorState.timestamp = abs.t;
    }
    holdCalib = null;
    holdMode = null;
    holdReason = '';
    calibBody = null;               // 5-08: метка тела калибровки — до новой калибровки её нет
    updateFocusNote();              // верхняя строка фокуса — только при показе
    resetHoldWarn();
    resetJerk();                    // «↻ Калиб.» снимает защиту от рывков: до новой калибровки она не следит
    updateHoldUi();
    selectedCalibTarget = null;
    landmarkFix = null;
    setMagnifier(1);                // «↻ Калиб.»: калибровка заново — с обычного вида (лупа панели — «🔍 1×»)
    updateCalibCrosshair();
    showCalibPanel(true);
    updateCalibTargetsAvailability();
    updateCalibButtons();
    clearCelestialAvailTimer();
    celestialAvailTimerId = setInterval(updateCalibTargetsAvailability, CELESTIAL_AVAILABILITY_INTERVAL_MS);
    startCalibFrames();             // 5-28: вид «до калибровки» для вновь выбранной цели
  }

  /* ==========================================================================
     Машина состояний
     ========================================================================== */
  function setFocus(noradId) {
    if (noradId) {
      state = 'focus';
      focusedNoradId = noradId;
    } else {
      state = 'overview';
      focusedNoradId = null;
    }
    if (elCrosshair) elCrosshair.classList.toggle('visible', state === 'focus');
    updateHud();                    // строка АЗ/ЭЛ — сразу для нового фокуса, по последнему такту
    measureArrowSpace();            // 5-08: верхняя строка фокуса могла появиться или пропасть
    // 5-08 (Р3.10): событие satcontact:ar-focus убрано — подписчиков у него не было ни в сайте, ни в приборах
  }

  function onCanvasClick(evt) {
    if (!active) return;
    // 5-28 (доработка 1): пока открыта панель калибровки — первой и повторной после «↻ Калиб.» — нажатие по картинке ничего
    // не меняет. Спутников на холсте в это время нет, на нём метка цели «по компасу» и стрелка к ней: нажатие по ним (или
    // мимо) снимало фокус со спутника — пропадала строка АЗ/ЭЛ, а у набора из нескольких спутников фокус не возвращался и
    // после «Зафиксировать».
    if (calibState !== 'rendering') return;
    var rect = elCanvas.getBoundingClientRect();
    var x = evt.clientX - rect.left;
    var y = evt.clientY - rect.top;
    var renderer = window.SatContactArRender;

    if (state === 'overview') {
      var hitId = renderer ? renderer.hitTest(x, y) : null;
      if (hitId) {
        setFocus(hitId);
      }
    } else {
      var hitFocused = renderer ? renderer.hitTest(x, y) : null;
      if (!hitFocused) {
        setFocus(null);
      }
    }
  }

  /* ==========================================================================
     Медленный цикл (1 Hz): пересчёт позиций спутников (ТАКТ 2)
     ========================================================================== */
  function slowLoop() {
    if (!active) return;

    updateArGpsStatusRow();

    // орбиты не загрузились — пробуем снова: сеть могла появиться
    if (orbitsState === 'failed' && Date.now() >= orbitsRetryAt) loadOrbits(arSession);

    if (calibState === 'calibrating') {
      updateCalibButtons();
    } else {
      refreshLandmarkFix();
      // 5-23: событий devicemotion нет дольше порога (и лента молчит) — поза своего гироскопа потеряна
      if (own.R && own.lastWall && Date.now() - own.lastWall > OWN_MAX_GAP_MS) ownGap(Date.now() - own.lastWall);
      updateDriftHint();            // 5-23: предупреждение — по времени с калибровки
      updateHoldWarn();
      refreshCalibBody();           // 5-08: метка Солнца или Луны после калибровки по нему
    }

    recomputePositions();
    // Строка АЗ/ЭЛ — после пересчёта: в ней положение из этого же такта
    updateHud();
    satcamTick();                   // 5-15: данные помощника ждут камеру; кнопка и карточка угла — до замера места для стрелки
    measureArrowSpace();            // 5-08: строки HUD появляются и пропадают — место для стрелки заново
  }

  /**
   * Метка ориентира после калибровки: азимут на метку карты пересчитывается от нынешнего места (место уточнилось
   * или человек отошёл на несколько шагов); высота — та, что была у прицела при «Зафиксировать».
   */
  function refreshLandmarkFix() {
    if (!landmarkFix || !landmark || landmark.kind !== 'point') return;
    var a = assessLandmark(landmark, getGpsCoords());
    if (!a.usable) return;
    landmarkFix.azimuth = a.azimuth;
    landmarkFix.distance = a.distance;
  }

  /** Такт положений: где сейчас каждый спутник набора; кто над горизонтом — идёт в кадр (visibleSatellites). */
  function recomputePositions() {
    var coords = getGpsCoords();
    if (!coords) return;

    var tleCache = window.SatContactTle ? window.SatContactTle.getCache() : null;
    if (!tleCache) return;

    var now = new Date();
    var nowMs = now.getTime();
    var observer = {
      latitude: coords.latitude,
      longitude: coords.longitude,
      altitude: coords.altitude || 0
    };

    var newVisible = [];
    var newTick = {};
    for (var i = 0; i < currentNoradIds.length; i++) {
      var nid = currentNoradIds[i];
      var tleData = tleCache.get(nid);
      if (!tleData) continue;
      var pos = window.SatContactTle.computeSatellite(tleData, observer, now);
      if (!pos) continue;
      newTick[nid] = { azimuth: pos.azimuth, elevation: pos.elevation, distance: pos.distance };
      if (pos.elevation > 0) {
        newVisible.push({
          noradId: nid,
          name: currentNoradIdToName[nid] || nid,
          lonText: window.SatContactTle.formatLongitude(pos.lon),
          ageText: window.SatContactTle.formatTleAge(window.SatContactTle.getTleAgeDays(nid, nowMs)),
          azimuth: pos.azimuth,
          elevation: pos.elevation,
          distance: pos.distance,
          height: pos.height
        });

        if (currentPositions[nid]) {
          prevPositions[nid] = currentPositions[nid];
        }
        currentPositions[nid] = { az: pos.azimuth, el: pos.elevation, time: nowMs };
      }
    }
    visibleSatellites = newVisible;
    tickPositions = newTick;
  }

  /* ==========================================================================
     Worker trajectory requests (ТАКТ 3, ~1.3s)
     ========================================================================== */
  function requestWorkerTrajectories() {
    var coords = getGpsCoords();
    if (!active || !coords) return;
    if (!window.SatContactTle || !window.SatContactTle.requestArTrajectories) return;

    var observer = {
      latitude: coords.latitude,
      longitude: coords.longitude,
      altitude: coords.altitude || 0
    };

    window.SatContactTle.requestArTrajectories(currentNoradIds, observer, 120)
      .then(function (trajectories) {
        if (!active) return;
        allTrajectories = trajectories || {};
        var renderer = window.SatContactArRender;
        if (renderer && renderer.updateTrajectories) {
          renderer.updateTrajectories(allTrajectories);
        }
      })
      .catch(function (err) {
        console.warn('ar.js: Worker trajectory error', err);
      });
  }

  function startTrajectoryTimer() {
    if (trajectoryTimerId) return;
    requestWorkerTrajectories();
    trajectoryTimerId = setInterval(requestWorkerTrajectories, TRAJECTORY_INTERVAL_MS);
  }

  function stopTrajectoryTimer() {
    if (trajectoryTimerId) {
      clearInterval(trajectoryTimerId);
      trajectoryTimerId = null;
    }
  }

  /* ==========================================================================
     Быстрый цикл (RAF, target ~30 FPS): рендеринг (ТАКТ 1)
     ========================================================================== */
  var lastRenderTime = 0;
  // ~30 рисований в секунду: порог на 4 мс меньше шага 33,3 мс (5-30). Ровно 33 стоял на границе кадра экрана — кадр,
  // начатый на миллисекунду раньше, пропускался, и метки шли вперемешку через 33 и 50 мс.
  var RENDER_INTERVAL_MS = 29;

  function interpolateSatellites() {
    var now = Date.now();
    var interpolated = [];
    for (var i = 0; i < visibleSatellites.length; i++) {
      var sat = visibleSatellites[i];
      var curr = currentPositions[sat.noradId];
      var prev = prevPositions[sat.noradId];
      if (curr && prev) {
        var fraction = Math.min((now - curr.time) / 1000, 1);
        var dAz = curr.az - prev.az;
        if (dAz > 180) dAz -= 360;
        if (dAz < -180) dAz += 360;
        interpolated.push({
          noradId: sat.noradId,
          name: sat.name,
          lonText: sat.lonText,
          ageText: sat.ageText,
          azimuth: prev.az + dAz * fraction,
          elevation: prev.el + (curr.el - prev.el) * fraction,
          distance: sat.distance,
          height: sat.height
        });
      } else {
        interpolated.push(sat);
      }
    }
    return interpolated;
  }

  function renderLoop() {
    if (!active || calibState !== 'rendering') return;
    rafId = requestAnimationFrame(renderLoop);

    var now = Date.now();
    if (now - lastRenderTime < RENDER_INTERVAL_MS) return;
    lastRenderTime = now;

    var renderer = window.SatContactArRender;
    var interpSats = interpolateSatellites();

    if (renderer) {
      renderer.draw({
        satellites: interpSats,
        allTrajectories: allTrajectories,
        orientationMatrix: orientationMatrix,
        mode: state,
        focusedId: focusedNoradId,
        // камера: угол обзора по длинной стороне кадра (сохранённый для этой камеры или обычный) и размер кадра потока
        // сейчас (0 — ещё неизвестен); zoom — во сколько раз картинка крупнее обычной (лупа)
        fovLongDeg: currentFovLongDeg(),
        streamWidth: elVideo ? elVideo.videoWidth : 0,
        streamHeight: elVideo ? elVideo.videoHeight : 0,
        zoom: currentZoom(),
        // набор AR: по месту спутника в нём выбирается цвет — один у метки и у линии
        noradIds: currentNoradIds,
        // метка ориентира после калибровки по нему: видно, легла ли она на предмет
        landmark: landmarkFix ? {
          azimuth: landmarkFix.azimuth,
          elevation: landmarkFix.elevation,
          label: 'Ориентир' + (landmarkFix.distance ? ' · ' + formatDistance(landmarkFix.distance) : '')
        } : null,
        // 5-08: угол экрана (телефон боком — метки, линии и подсказки в осях экрана), метка тела калибровки, свободное
        // место вокруг прицела для стрелки
        screenAngle: screenAngleDeg(),
        calibBody: calibBody,
        arrowRects: arrowRects
      });
    }

    if (state === 'focus' && focusedNoradId) {
      var focSat = null;
      for (var i = 0; i < interpSats.length; i++) {
        if (interpSats[i].noradId === focusedNoradId) {
          focSat = interpSats[i]; break;
        }
      }
      if (focSat) {
        var angOffset = AUDIO_MAX_OFFSET_DEG;
        if (renderer && renderer.computeAimingAngularErrorDeg) {
          var computed = renderer.computeAimingAngularErrorDeg(
            focSat.azimuth,
            focSat.elevation,
            orientationMatrix
          );
          if (computed != null) angOffset = computed;
        }
        updateAudioPitch(angOffset);
      }
    } else {
      updateAudioPitch(AUDIO_MAX_OFFSET_DEG);
    }
  }

  /* ==========================================================================
     GPS Status Row (AR HUD)
     ========================================================================== */
  function formatCacheAge(ageMs) {
    if (!Number.isFinite(ageMs) || ageMs < 60000) return '';
    if (ageMs < 3600000) {
      var m = Math.floor(ageMs / 60000);
      var s = Math.floor((ageMs % 60000) / 1000);
      return '(кеш ' + m + ':' + String(s).padStart(2, '0') + ')';
    }
    if (ageMs < 86400000) return '(кеш ' + Math.floor(ageMs / 3600000) + 'ч)';
    return '(кеш ' + Math.floor(ageMs / 86400000) + 'д)';
  }

  function updateArGpsStatusRow() {
    var gps = window.SatContactGps;
    if (!gps) return;

    var coords = gps.getCoords();
    var status = gps.getReceiverStatus();
    var ageMs = gps.getCacheAgeMs();

    if (elArGpsIndicator) {
      if (status === 'fix')          elArGpsIndicator.textContent = '\uD83D\uDFE2 GPS';
      else if (status === 'searching') elArGpsIndicator.textContent = '\uD83D\uDFE1 ПОИСК';
      else if (status === 'denied')  elArGpsIndicator.textContent = '\uD83D\uDD34 ЗАПРЕЩЁН';
      else                           elArGpsIndicator.textContent = '\u26AA ВЫКЛ';
    }

    if (elArGpsCoords) {
      elArGpsCoords.textContent = coords
        ? coords.latitude.toFixed(2) + '\u00B0, ' + coords.longitude.toFixed(2) + '\u00B0'
        : 'НЕТ ДАННЫХ';
    }

    // откуда место и с какой точностью: «GPS ±5 м», «сеть ±5 км», «вручную»
    if (elArGpsSrc) elArGpsSrc.textContent = coords ? placeText(coords) : '';

    if (elArGpsAge) {
      elArGpsAge.textContent = coords ? formatCacheAge(ageMs) : '';
    }
  }

  function onArNetworkBtnClick() {
    if (!elArGpsNetBtn || !window.SatContactGps) return;
    var savedText = elArGpsNetBtn.textContent;
    elArGpsNetBtn.textContent = '...';
    elArGpsNetBtn.disabled = true;

    window.SatContactGps.updateFromNetwork().then(function (ok) {
      elArGpsNetBtn.textContent = ok ? '\u2713' : 'Сеть недоступна';
      if (arNetBtnFeedbackTimerId) clearTimeout(arNetBtnFeedbackTimerId);
      arNetBtnFeedbackTimerId = setTimeout(function () {
        elArGpsNetBtn.textContent = savedText;
        elArGpsNetBtn.disabled = false;
        arNetBtnFeedbackTimerId = null;
      }, 2000);
    });
  }

  /* ==========================================================================
     Подсказки (задача 5-08): метка тела калибровки, восход спутника в фокусе, возраст наблюдения McCants, свободное место
     вокруг прицела для стрелки
     ========================================================================== */
  /** Метка тела калибровки: после калибровки по Солнцу или Луне — где это тело сейчас; иначе null. */
  function refreshCalibBody() {
    if (lastCalibTarget !== 'sun' && lastCalibTarget !== 'moon') { calibBody = null; return; }
    var p = targetPosition(lastCalibTarget, getGpsCoords(), new Date());
    calibBody = p ? { id: lastCalibTarget, azimuth: p.azimuth, elevation: p.elevation } : null;
  }

  /**
   * Возраст наблюдения набора McCants, сутки, или null — набор не McCants (уточнение 1 карточки 5-08, решение владельца
   * 12.12.2026: показывать коротко, только у наборов McCants и только при выборе спутника).
   * Набор McCants узнаётся по номеру набора 0 в строке 1 (позиции 65–68): у наборов Space-Track там 999 — так во всей
   * истории data/tle.txt сайта (282 версии, 8945 наборов: номер 0 — только у 26635, 34810, 40614, их набор берётся у
   * McCants; проверка задачи 5-08). Новый военный спутник из архива McCants получит строку сам — списка номеров в коде нет.
   * Число — поле номера витка в конце строки 2 (позиции 64–68, без контрольной цифры: McCants пишет туда сутки от
   * наблюдения на момент эпохи набора) плюс целые сутки от эпохи набора до «сейчас» (эпоха впереди «сейчас» — плюс 0).
   * Что поле значит именно это — по описанию SatView; у McCants не проверено (docs/plan.md, «Кандидаты»).
   */
  function mccantsObsAgeDays(noradId, nowMs) {
    var T = window.SatContactTle;
    var cache = T && T.getCache ? T.getCache() : null;
    var d = cache && noradId != null ? cache.get(String(noradId)) : null;
    if (!d || !d.line1 || !d.line2 || d.line1.length < 68 || d.line2.length < 68) return null;
    if (d.line1.substring(64, 68).trim() !== '0') return null;
    var f = d.line2.substring(63, 68).trim();
    if (!/^\d+$/.test(f)) return null;
    var since = d.epochMs != null && isFinite(d.epochMs) ? Math.floor((nowMs - d.epochMs) / 86400000) : 0;
    return Number(f) + Math.max(0, since);
  }

  /** Расстояние между двумя местами по шару, км (для «место сдвинулось — искать восход заново»). */
  function placeDistanceKm(lat1, lon1, lat2, lon2) {
    var p1 = lat1 * DEG, p2 = lat2 * DEG, dp = (lat2 - lat1) * DEG, dl = (lon2 - lon1) * DEG;
    var a = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function stopRiseSearch() {
    riseToken++;
    if (riseTimerId) { clearTimeout(riseTimerId); riseTimerId = null; }
  }

  /**
   * Поиск восхода спутника noradId от места coords: первый миг в ближайшие RISE_SEARCH_H часов, когда высота по tle.js
   * станет ≥ 0 (шаг — RISE_STEP_LEO_S или RISE_STEP_S, затем деление пополам до 1 с). Итог — riseState: status 'rise' и
   * riseMs, или 'none' (не взойдёт за сутки; geo — спутник около одного оборота в сутки). Первый кусок — сразу, следующие —
   * таймером по RISE_CHUNK шагов.
   */
  function startRiseSearch(noradId, coords) {
    stopRiseSearch();
    var token = riseToken;
    var T = window.SatContactTle;
    var cache = T && T.getCache ? T.getCache() : null;
    var tleData = cache ? cache.get(String(noradId)) : null;
    var t0 = Date.now();
    riseState = { noradId: noradId, lat: coords.latitude, lon: coords.longitude, geo: !!(T && T.isGeoLike && T.isGeoLike(noradId)),
      status: 'searching', riseMs: null, startedMs: t0 };
    if (!tleData) { riseState.status = 'none'; return; }
    var obs = { latitude: coords.latitude, longitude: coords.longitude, altitude: coords.altitude || 0 };
    var periodMin = tleData.satrec && tleData.satrec.no > 0 ? (2 * Math.PI) / tleData.satrec.no : 1440;
    var stepMs = (periodMin <= RISE_LEO_PERIOD_MIN ? RISE_STEP_LEO_S : RISE_STEP_S) * 1000;
    var end = t0 + RISE_SEARCH_H * 3600000;
    var elAt = function (ms) {
      var p = T.computeSatellite(tleData, obs, new Date(ms));
      return p && isFinite(p.elevation) ? p.elevation : null;
    };
    var st = riseState;
    var prevT = t0, t = t0;
    var finish = function () {
      if (token !== riseToken) return;
      riseTimerId = null;
      updateFocusNote();
    };
    var chunk = function () {
      if (token !== riseToken || !active) return;
      for (var k = 0; k < RISE_CHUNK && t < end; k++) {
        t = Math.min(t + stepMs, end);
        var el = elAt(t);
        if (el == null) continue;
        if (el >= 0) {
          // восход между prevT (под горизонтом) и t — делением пополам до 1 с
          var lo = prevT, hi = t;
          while (hi - lo > 1000) {
            var mid = (lo + hi) / 2, em = elAt(mid);
            if (em != null && em >= 0) hi = mid; else lo = mid;
          }
          st.status = 'rise';
          st.riseMs = hi;
          finish();
          return;
        }
        prevT = t;
      }
      if (t >= end) { st.status = 'none'; finish(); return; }
      riseTimerId = setTimeout(chunk, 0);
    };
    chunk();
  }

  /** Строка восхода: «Восход через 23 мин», «… через 5 ч 12 мин», «Не взойдёт в ближайшие сутки» и др.; '' — нечего сказать. */
  function riseText(st, nowMs) {
    if (!st) return '';
    if (st.status === 'searching') return 'Восход: считаю…';
    if (st.status === 'rise') {
      var min = Math.ceil((st.riseMs - nowMs) / 60000);
      if (min <= 1) return 'Восход меньше чем через минуту';
      if (min < 60) return 'Восход через ' + min + ' мин';
      return 'Восход через ' + Math.floor(min / 60) + ' ч ' + (min % 60) + ' мин';
    }
    if (st.status === 'none') return st.geo ? 'Геостационарный — отсюда не восходит' : 'Не взойдёт в ближайшие сутки';
    return '';
  }

  /**
   * Верхняя строка фокуса (уточнение 1 карточки 5-08): спутник в фокусе после калибровки — под горизонтом: строка восхода;
   * набор McCants: «McCants: наблюдение N сут назад». Нечего сказать — строки нет. Поиск восхода запускается здесь же: для
   * нового спутника в фокусе, если место сдвинулось дальше RISE_MOVE_KM или если найденный восход прошёл, а спутник всё
   * ещё под горизонтом.
   */
  function updateFocusNote() {
    var nowMs = Date.now();
    var rise = '', obs = '';
    var show = active && calibState === 'rendering' && state === 'focus' && !!focusedNoradId;
    if (show) {
      var pos = tickPositions[focusedNoradId] || null;
      var coords = getGpsCoords();
      if (pos && pos.elevation <= 0 && coords) {
        var st = riseState;
        var again = !st || st.noradId !== focusedNoradId ||
          placeDistanceKm(st.lat, st.lon, coords.latitude, coords.longitude) > RISE_MOVE_KM ||
          (st.status === 'rise' && nowMs > st.riseMs + 60000);
        if (again) startRiseSearch(focusedNoradId, coords);
        rise = riseText(riseState, nowMs);
      } else if (riseState && (!pos || pos.elevation > 0 || riseState.noradId !== focusedNoradId)) {
        stopRiseSearch();
        riseState = null;
      }
      var age = mccantsObsAgeDays(focusedNoradId, nowMs);
      if (age != null) obs = 'McCants: наблюдение ' + age + ' сут назад';
    } else if (riseState) {
      stopRiseSearch();
      riseState = null;
    }
    if (elFocusRise) { elFocusRise.textContent = rise; elFocusRise.hidden = !rise; }
    if (elFocusObs) { elFocusObs.textContent = obs; elFocusObs.hidden = !obs; }
    if (elFocusNote) elFocusNote.hidden = !(rise || obs);
  }

  /**
   * Где поверх холста строки и кнопки — для стрелки из прицела (уточнение 2 карточки 5-08): прямоугольники видимых верхних
   * кнопок, верхней строки фокуса, строк нижнего HUD и кнопок правой панели в px холста (arrowRects; ar-render подбирает
   * длину стрелки в её направлении так, чтобы стрелка с подписью угла их не задевала) и расстояние от центра холста до
   * ближайшего из них (arrowSpacePx, для сведения). Элементы без размера (скрытые) и выше половины холста (такого не бывает —
   * значит, раскладка неизвестна) не в счёт. Меряется раз в такт (1 с), при смене фокуса и при повороте экрана.
   */
  var HINT_SPACE_IDS = ['arBack', 'arShowAll', 'arFocusNote', 'arGpsStatusRow', 'arHoldRow', 'arJerkWarn', 'arHoldWarn',
    'arDriftRow', 'arTelemetryRow', 'arRecalibBtn', 'arZoomBtn', 'arSoundToggle', 'arFovInfo'];
  // 5-28: пока открыта панель калибровки, стрелка из прицела к метке цели обходит ещё саму панель и кнопку угла камеры
  // (эта стрелка начинается за прицелом калибровки и дотягивается дальше стрелки к спутнику). После калибровки список
  // прежний: стрелка к спутнику не меняется.
  var CALIB_SPACE_IDS = ['arFovBtn', 'arCalibPanel'];
  function measureArrowSpace() {
    layoutFovCard();                // 5-15: открытая карточка угла — на своё место до замера (стрелка обходит и её)
    arrowSpacePx = null;
    arrowRects = [];
    if (!elCanvas || !elCanvas.getBoundingClientRect) return;
    var cr = elCanvas.getBoundingClientRect();
    if (!(cr.width > 0 && cr.height > 0)) return;
    var cx = cr.left + cr.width / 2, cy = cr.top + cr.height / 2;
    var best = null;
    var ids = calibState === 'calibrating' ? HINT_SPACE_IDS.concat(CALIB_SPACE_IDS) : HINT_SPACE_IDS;
    ids.forEach(function (id) {
      var el = document.getElementById(id);
      if (!el || el.hidden || !el.getBoundingClientRect) return;
      var r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0) || r.height > cr.height / 2) return;
      arrowRects.push({ l: r.left - cr.left, t: r.top - cr.top, r: r.right - cr.left, b: r.bottom - cr.top });
      var dx = Math.max(r.left - cx, 0, cx - r.right), dy = Math.max(r.top - cy, 0, cy - r.bottom);
      var d = Math.sqrt(dx * dx + dy * dy);
      if (best === null || d < best) best = d;
    });
    arrowSpacePx = best;
  }

  /** Телефон повернули (событие поворота экрана): панель калибровки и место для стрелки — сразу, кадр — без ожидания. */
  function onScreenTurn() {
    lastRenderTime = 0;
    updateLiveDelta(true);
    measureArrowSpace();
  }

  /* ==========================================================================
     HUD (satellite telemetry only)
     ========================================================================== */
  function updateHud() {
    var showTel = (state === 'focus' && focusedNoradId);
    if (elTelemetryRow) elTelemetryRow.hidden = !showTel;
    updateFocusNote();              // 5-08: восход под горизонтом и возраст наблюдения McCants — строкой сверху
    if (!showTel) return;

    // Положение спутника в фокусе из последнего такта — и под горизонтом: тогда строка ЭЛ так и пишет
    // («За горизонтом», formatElevation). Такта ещё не было или орбиты спутника нет — прочерки.
    var pos = tickPositions[focusedNoradId] || null;
    var T = window.SatContactTle;
    if (elTelAz) elTelAz.textContent = 'АЗ: ' + (pos ? T.formatAzimuth(pos.azimuth) : '---°');
    if (elTelEl) elTelEl.textContent = 'ЭЛ: ' + (pos ? T.formatElevation(pos.elevation) : '---°');
    if (elTelDist) elTelDist.textContent = 'ДИСТ: ' + (pos ? Math.round(pos.distance) + ' км' : '--- км');
  }

  /* ==========================================================================
     GPS onChange handler
     ========================================================================== */
  function arGpsChangeHandler(payload) {
    if (payload && payload.coords) {
      var c = payload.coords;
      bindLandmarkPlace(c);           // азимут числом, введённый без места, — к первому появившемуся месту
      if (calibState !== 'rendering') {
        magneticDeclination = getMagneticDeclination(c.latitude, c.longitude, (c.altitude || 0) / 1000);
        refreshOrientationMatrix();
      }
    }
    if (calibState === 'calibrating') {
      updateCalibButtons();
      updateCalibTargetsAvailability();
    }
    updateArGpsStatusRow();
  }

  /* ==========================================================================
     UI handlers
     ========================================================================== */
  function showFallback() {
    if (elFallback) elFallback.hidden = false;
  }

  function onBackClick() { if (window.closeArView) window.closeArView(); }
  /** Подсветка «ВСЕ» — ровно тогда, когда режим включён. */
  function syncShowAllButton() {
    if (elShowAll) elShowAll.classList.toggle('active', showAllActive);
  }

  function onShowAllClick() {
    showAllActive = !showAllActive;

    if (showAllActive) {
      var filteredEntries = typeof window.getSatContactFilteredEntries === 'function'
        ? window.getSatContactFilteredEntries()
        : [];
      var idSet = {};
      var nameMap = {};
      for (var i = 0; i < filteredEntries.length; i++) {
        var entry = filteredEntries[i];
        var name = (entry && entry.cleanName) || '';
        var ids = (entry && entry.noradIds) || [];
        for (var j = 0; j < ids.length; j++) {
          var key = String(ids[j]);
          if (key) {
            idSet[key] = true;
            if (!nameMap[key]) nameMap[key] = name || ('NORAD ' + key);
          }
        }
      }
      var allIds = Object.keys(idSet);
      if (!allIds.length) {
        // список пуст — включать нечего: «ВСЕ» не подсвечивается, как тумблер на карте
        showAllActive = false;
        syncShowAllButton();
        return;
      }
      currentNoradIds = allIds;
      currentNoradIdToName = nameMap;
    } else {
      if (focusedNoradId && currentNoradIdToName[focusedNoradId]) {
        var keepId = focusedNoradId;
        var keepName = currentNoradIdToName[keepId];
        currentNoradIds = [keepId];
        currentNoradIdToName = {};
        currentNoradIdToName[keepId] = keepName;
      } else {
        currentNoradIds = initialNoradIds.slice();
        currentNoradIdToName = Object.assign({}, initialNoradIdToName);
      }
    }
    syncShowAllButton();

    var keepFocus = !showAllActive && focusedNoradId && currentNoradIds.indexOf(String(focusedNoradId)) !== -1;
    if (!keepFocus) setFocus(null);
    allTrajectories = {};
    prevPositions = {};
    currentPositions = {};
    tickPositions = {};
    if (renderingStarted) {
      requestWorkerTrajectories();
    }
    slowLoop();
  }
  function onSoundToggleClick() {
    soundEnabled = !soundEnabled;
    if (elSoundToggle) {
      elSoundToggle.classList.toggle('muted', !soundEnabled);
      elSoundToggle.innerHTML = soundEnabled ? '&#128264;' : '&#128263;';
    }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  }

  function bindUi() {
    if (elBack) elBack.addEventListener('click', onBackClick);
    if (elFallbackBack) elFallbackBack.addEventListener('click', onBackClick);
    if (elCanvas) elCanvas.addEventListener('click', onCanvasClick);
    if (elShowAll) elShowAll.addEventListener('click', onShowAllClick);
    if (elSoundToggle) elSoundToggle.addEventListener('click', onSoundToggleClick);
    if (elCalibFixBtn) elCalibFixBtn.addEventListener('click', onFixCalibration);
    if (elRecalibBtn) elRecalibBtn.addEventListener('click', triggerRecalibration);
    if (elHoldBtn) elHoldBtn.addEventListener('click', onHoldBtnClick);
    if (elQuickRecalBtn) elQuickRecalBtn.addEventListener('click', onQuickRecalClick);
    calibTargetButtons.forEach(function (btn) { btn.addEventListener('click', onSelectCalibTarget); });
    if (elCalibLandmarkEdit) elCalibLandmarkEdit.addEventListener('click', onLandmarkEditClick);
    if (elCalibLandmarkSteer) elCalibLandmarkSteer.addEventListener('click', onLandmarkSteerClick);
    if (elArGpsNetBtn) elArGpsNetBtn.addEventListener('click', onArNetworkBtnClick);
    magnifierButtons.forEach(function (btn) { btn.addEventListener('click', onMagnifierClick); });
    bindFovUi(true);                // 5-15: кнопка и карточка угла камеры
    // 5-08: поворот экрана — кадр, панель калибровки и место для стрелки сразу (угол читается и в каждом кадре)
    var so = window.screen && window.screen.orientation;
    if (so && so.addEventListener) so.addEventListener('change', onScreenTurn);
    window.addEventListener('orientationchange', onScreenTurn);
  }

  function onLandmarkEditClick() { openPicker('pick'); }
  function onLandmarkSteerClick() { openPicker('steer'); }

  function unbindUi() {
    if (elBack) elBack.removeEventListener('click', onBackClick);
    if (elFallbackBack) elFallbackBack.removeEventListener('click', onBackClick);
    if (elCanvas) elCanvas.removeEventListener('click', onCanvasClick);
    if (elShowAll) elShowAll.removeEventListener('click', onShowAllClick);
    if (elSoundToggle) elSoundToggle.removeEventListener('click', onSoundToggleClick);
    if (elCalibFixBtn) elCalibFixBtn.removeEventListener('click', onFixCalibration);
    if (elRecalibBtn) elRecalibBtn.removeEventListener('click', triggerRecalibration);
    if (elHoldBtn) elHoldBtn.removeEventListener('click', onHoldBtnClick);
    if (elQuickRecalBtn) elQuickRecalBtn.removeEventListener('click', onQuickRecalClick);
    calibTargetButtons.forEach(function (btn) { btn.removeEventListener('click', onSelectCalibTarget); });
    if (elCalibLandmarkEdit) elCalibLandmarkEdit.removeEventListener('click', onLandmarkEditClick);
    if (elCalibLandmarkSteer) elCalibLandmarkSteer.removeEventListener('click', onLandmarkSteerClick);
    if (elArGpsNetBtn) elArGpsNetBtn.removeEventListener('click', onArNetworkBtnClick);
    magnifierButtons.forEach(function (btn) { btn.removeEventListener('click', onMagnifierClick); });
    bindFovUi(false);
    var so = window.screen && window.screen.orientation;
    if (so && so.removeEventListener) so.removeEventListener('change', onScreenTurn);
    window.removeEventListener('orientationchange', onScreenTurn);
  }

  /* ==========================================================================
     init / cleanup (public API)
     ========================================================================== */
  function cacheDom() {
    elVideo = document.getElementById('arVideo');
    elCanvas = document.getElementById('arCanvas');
    elCanvasGL = document.getElementById('arCanvasGL');
    elBack = document.getElementById('arBack');
    elShowAll = document.getElementById('arShowAll');
    elSoundToggle = document.getElementById('arSoundToggle');
    elTelemetryRow = document.getElementById('arTelemetryRow');
    elTelAz = document.getElementById('arTelAz');
    elTelEl = document.getElementById('arTelEl');
    elTelDist = document.getElementById('arTelDist');
    elFallback = document.getElementById('arDesktopFallback');
    elFallbackBack = document.getElementById('arFallbackBack');
    elCrosshair = document.getElementById('arCrosshair');
    elCalibCrosshair = document.getElementById('arCalibCrosshair');
    elCalibPanel = document.getElementById('arCalibPanel');
    // цели калибровки — все кнопки панели с data-calib-target, чьи ключи есть в CALIB_TARGETS
    calibTargetButtons = elCalibPanel
      ? Array.prototype.filter.call(elCalibPanel.querySelectorAll('[data-calib-target]'), function (btn) {
        return Object.prototype.hasOwnProperty.call(CALIB_TARGETS, btn.dataset.calibTarget);
      })
      : [];
    elCalibFixBtn = document.getElementById('arCalibFixBtn');
    elCalibSensorStatus = document.getElementById('arCalibSensorStatus');
    elCalibFeedNote = document.getElementById('arCalibFeedNote');
    elCalibNoTargets = document.getElementById('arCalibNoTargets');
    elCalibDelta = document.getElementById('arCalibDelta');
    elCalibLandmarkRow = document.getElementById('arCalibLandmarkRow');
    elCalibLandmarkInfo = document.getElementById('arCalibLandmarkInfo');
    elCalibLandmarkWarn = document.getElementById('arCalibLandmarkWarn');
    elCalibLandmarkEdit = document.getElementById('arCalibLandmarkEdit');
    elCalibLandmarkSteer = document.getElementById('arCalibLandmarkSteer');
    elRecalibBtn = document.getElementById('arRecalibBtn');
    elHoldRow = document.getElementById('arHoldRow');
    elHoldText = document.getElementById('arHoldText');
    elHoldBtn = document.getElementById('arHoldBtn');
    elHoldWarn = document.getElementById('arHoldWarn');
    elJerkWarn = document.getElementById('arJerkWarn');
    elDriftRow = document.getElementById('arDriftRow');
    elDriftText = document.getElementById('arDriftText');
    elQuickRecalBtn = document.getElementById('arQuickRecalBtn');
    elArGpsIndicator = document.getElementById('arGpsIndicator');
    elArGpsCoords = document.getElementById('arGpsCoords');
    elArGpsSrc = document.getElementById('arGpsSrc');
    elArGpsAge = document.getElementById('arGpsAge');
    elArGpsNetBtn = document.getElementById('arGpsNetBtn');
    elViewZoomBtn = document.getElementById('arZoomBtn');
    elFocusNote = document.getElementById('arFocusNote');
    elFocusRise = document.getElementById('arFocusRise');
    elFocusObs = document.getElementById('arFocusObs');
    magnifierButtons = [document.getElementById('arCalibZoomBtn'), elViewZoomBtn].filter(Boolean);
    // 5-15: угол камеры — кнопка в верхней полосе и карточка
    elFovBtn = document.getElementById('arFovBtn');
    elFovCard = document.getElementById('arFovInfo');
    elFovCardBody = document.getElementById('arFovInfoBody');
    elFovCardText = document.getElementById('arFovInfoText');
    elFovCardNote = document.getElementById('arFovInfoNote');
    elFovCardActions = document.getElementById('arFovInfoActions');
    elFovConfirm = document.getElementById('arFovConfirm');
    elFovConfirmText = document.getElementById('arFovConfirmText');
    elFovResetBtn = document.getElementById('arFovResetBtn');
    elFovResetYes = document.getElementById('arFovResetYes');
    elFovResetNo = document.getElementById('arFovResetNo');
    elFovCloseBtn = document.getElementById('arFovCloseBtn');
  }

  function startRendering() {
    if (renderingStarted) return;
    renderingStarted = true;

    ensureRenderer();

    slowLoop();
    startTrajectoryTimer();
    lastRenderTime = 0;
    rafId = requestAnimationFrame(renderLoop);
  }

  async function initAr(options) {
    cacheDom();
    var session = ++arSession;
    active = true;
    state = 'overview';
    focusedNoradId = null;
    calibrationDelta = 0;
    magneticDeclination = 0;
    calibState = 'calibrating';
    renderingStarted = false;
    sensorState = { alpha: 0, beta: 0, gamma: 0, feed: null, timestamp: 0 };
    sensorReady = false;
    sensorAccess = 'pending';
    feedAngles = { absolute: null, relative: null, own: null };
    relativeIsCompass = false;
    // удержание: до калибровки режима нет; выбор кнопкой компаса от прошлого входа не остаётся
    holdCalib = null;
    holdMode = null;
    holdReason = '';
    holdPref = 'gyro';
    resetHoldWarn();
    // защита от рывков: от прошлого входа не остаётся ни срабатывания, ни скорости
    jerk = { tripped: false, rate: null, source: null, max: null, maxSource: null, trip: null };
    motionState = { permission: 'none', events: 0, rated: 0, at: 0 };
    feedTrail = { absolute: [], relative: [] };
    // свой гироскоп: сверка осей, скачки ленты, выученный уход и цель калибровки прошлого входа не остаются
    own = newOwnState();
    ownSticky = false;
    lastCalibTarget = null;
    driftHint = { shown: false, quick: false, after: null, kind: null, feed: null };
    updateHoldUi();
    orbitsState = 'idle';
    selectedCalibTarget = null;
    soundEnabled = false;
    visibleSatellites = [];
    allTrajectories = {};
    prevPositions = {};
    currentPositions = {};
    tickPositions = {};

    currentNoradIds = (options && options.noradIds) || [];
    currentNoradIdToName = (options && options.noradIdToName) || {};
    if (options && options.satelliteName && currentNoradIds.length === 1) {
      currentNoradIdToName[currentNoradIds[0]] = options.satelliteName;
    }
    initialNoradIds = currentNoradIds.slice();
    initialNoradIdToName = Object.assign({}, currentNoradIdToName);
    showAllActive = false;
    syncShowAllButton();            // подсветка «ВСЕ» с прошлого входа не остаётся
    syncTargetSelection();          // и выбор цели калибровки — тоже
    if (elCrosshair) elCrosshair.classList.remove('visible');   // прицел фокуса появится с фокусом после калибровки
    // Метка ориентира — только после калибровки по нему в этом входе; сам ориентир (выбор на карте) остаётся
    landmarkFix = null;
    // 5-08: метка тела калибровки, поиск восхода и место для стрелки прошлого входа не остаются
    calibBody = null;
    stopRiseSearch();
    riseState = null;
    arrowSpacePx = null;
    arrowRects = [];
    updateFocusNote();
    lastLiveDeltaAt = 0;
    if (elCalibDelta) elCalibDelta.hidden = true;
    if (elCalibLandmarkRow) elCalibLandmarkRow.hidden = true;
    // лупа прошлого входа не остаётся; углы камер читаются заново — обе копии (недостающая восстанавливается)
    loadFovStore();
    cameraInfo = null;
    satcamEnter();                  // 5-15: данные помощника — из хранилища заново; слова прошлого входа убраны
    zoomState = { supported: false, base: 1, max: 1, requested: 1, screen: 1 };
    setMagnifier(1);

    if (currentNoradIds.length === 1) {
      focusedNoradId = currentNoradIds[0];
      soundEnabled = true;
    }

    if (!checkArCapabilities()) {
      showFallback();
      bindUi();
      return;
    }

    if (elFallback) elFallback.hidden = true;

    bindUi();

    if (window.SatContactGps) {
      window.SatContactGps.start();
      window.SatContactGps.onChange(arGpsChangeHandler);
    }

    var initCoords = getGpsCoords();
    if (initCoords) {
      magneticDeclination = getMagneticDeclination(initCoords.latitude, initCoords.longitude, (initCoords.altitude || 0) / 1000);
    }

    updateArGpsStatusRow();

    // Всё, что браузер даёт только по жесту, запрашивается здесь же, в нажатии «НАВЕСТИСЬ», до первого
    // ожидания: камера, разрешение на датчики, запрет гасить экран.
    var starting = [loadOrbits(session), startCamera(session), startSensors(session)];
    requestWakeLock();
    document.addEventListener('visibilitychange', onPageVisibilityChange);

    // Панель калибровки видна сразу: её строка состояния говорит, чего AR ждёт или что не получилось.
    showCalibPanel(true);
    updateCalibButtons();
    startCalibFrames();             // 5-28: метка выбранной цели «по компасу» и стрелка к ней — ещё до «Зафиксировать»

    await Promise.all(starting);
    if (session !== arSession || !active) return;   // из AR вышли, пока шло ожидание

    initAudio();

    slowLoopId = setInterval(slowLoop, SLOW_LOOP_MS);

    // Пока шло ожидание (видео ещё запускалось), человек мог уже откалибровать: тогда панель скрыта и таймер
    // доступности тел не нужен.
    if (calibState === 'calibrating') {
      updateCalibButtons();
      clearCelestialAvailTimer();
      celestialAvailTimerId = setInterval(updateCalibTargetsAvailability, CELESTIAL_AVAILABILITY_INTERVAL_MS);
    }

    slowLoop();
  }

  function cleanupAr() {
    active = false;
    if (driftHintTimerId) { clearTimeout(driftHintTimerId); driftHintTimerId = null; }
    if (slowLoopId) { clearInterval(slowLoopId); slowLoopId = null; }
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    magnifier = 1;
    stopTrajectoryTimer();
    clearCelestialAvailTimer();
    if (arNetBtnFeedbackTimerId) { clearTimeout(arNetBtnFeedbackTimerId); arNetBtnFeedbackTimerId = null; }

    stopCamera();
    stopSensors();
    document.removeEventListener('visibilitychange', onPageVisibilityChange);
    releaseWakeLock();
    destroyAudio();
    unbindUi();
    satcamLeave();                  // 5-15: кнопка и карточка угла убраны

    if (window.SatContactGps) {
      window.SatContactGps.enterCooldown();
      window.SatContactGps.offChange(arGpsChangeHandler);
    }

    if (window.SatContactArRender) {
      window.SatContactArRender.destroy();
    }
    rendererReady = false;
    calibLine = null;
    calibViewInfo = null;
    calibViewBlank = true;
    calibHintOn = false;

    state = 'overview';
    focusedNoradId = null;
    renderingStarted = false;
    showAllActive = false;
    syncShowAllButton();
    calibState = 'calibrating';
    selectedCalibTarget = null;
    landmarkFix = null;
    calibBody = null;
    stopRiseSearch();
    riseState = null;
    holdCalib = null;
    holdMode = null;
    holdReason = '';
    holdPref = 'gyro';
    own = newOwnState();
    ownSticky = false;
    lastCalibTarget = null;
    resetHoldWarn();
    resetJerk();
    updateHoldUi();
    updateCalibCrosshair();
    updateFocusNote();
    if (elCalibDelta) elCalibDelta.hidden = true;
    if (elCalibLandmarkRow) elCalibLandmarkRow.hidden = true;
    sensorReady = false;
    visibleSatellites = [];
    allTrajectories = {};
    prevPositions = {};
    currentPositions = {};
    tickPositions = {};
  }

  window.initAr = initAr;
  window.cleanupAr = cleanupAr;

  window.SatContactAr = {
    getState: function () { return state; },
    getFocusedId: function () { return focusedNoradId; },
    setFocus: setFocus,
    getSensorState: function () { return sensorState; },
    // только для чтения (задача 5-07): удержание после калибровки. mode — 'gyro' | 'compass' | null (до калибровки),
    // pref — выбор кнопкой, reason — почему кнопки нет, feed — лента картинки; available — можно ли каждый режим;
    // calib — поправки обеих лент с нажатия «Зафиксировать» (градусы, к ±180°; null — у ленты не было углов), азимут цели,
    // склонение и время нажатия; feeds — последние углы каждой ленты, absolute события и курс оси камеры по ним (без
    // поправки и склонения, 0…360); relativeIsCompass — обычная лента пришла с absolute = true; warn — строка расхождения
    // лент: показана ли, последнее расхождение «компас − гироскоп» (градусы), пороги;
    // guard (задача 5-21) — защита от рывков: tripped — сработала ли (до новой калибровки), shown — показана ли строка
    // человеку (только в режиме «гироскоп»), rate и source — последняя скорость поворота (°/с) и откуда она ('motion' —
    // devicemotion.rotationRate, 'feed' — запасной путь по лентам, null — скорости ещё не было), max и maxSource —
    // наибольшая после «Зафиксировать» (null — до калибровки), trip — { rate, source, at } срабатывания, limitDps — порог,
    // graceMs — сколько после нажатия скорость не считается, motion — ответ на запрос разрешения devicemotion ('none' —
    // спрашивать нечем), число его событий и событий с числами;
    // own (задача 5-23) — свой гироскоп: axes — сверка осей rotationRate с лентой без компаса ('pending' | 'ok' |
    // 'mismatch') и её числа (медианы по окнам cos и scale, deg — набранный поворот по гироскопу, feedDeg — по ленте,
    // n — окон); running — идёт ли (после
    // калибровки), why — почему не идёт ('no-calibration', 'no-rotation-rate', 'no-relative', 'relative-absolute', 'axes',
    // 'gap'; '' — идёт; 'axes-pending' — идёт, оси ещё сверяются); leading — ведёт ли картинку в режиме «гироскоп»,
    // sticky — после скачка ленты свой гироскоп ведёт с каждой калибровки этого входа; angles — углы позы, heading и elevation — курс и высота оси
    // камеры по ним (без поправки и склонения); start — { seq, at, ts, alpha, beta, gamma, drift } последнего старта (ts —
    // время прошлого события devicemotion на шкале события); diff, ref — разность курсов «лента без компаса − свой» в
    // последний спокойный миг и опора сверки; jump — { deg, at } последнего скачка, jumps — их число; lost — { at, gapMs };
    // drift — выученный уход своего гироскопа (°/мин, вычитается), driftN, driftLast — { e, dtS, rate (°/с), used };
    // relDrift, relN, relLast — то же у ленты без компаса (только срок предупреждения); hint — предупреждение: shown,
    // quick (есть кнопка цели), after (через сколько секунд после калибровки), kind ('falling' — «точность падает»,
    // 'check' — «сверьте точность»), feed (какая лента ведёт), target; limits — пороги
    getHold: function () {
      var feeds = {};
      ['absolute', 'relative'].forEach(function (f) {
        var a = feedNow(f);
        if (!a || (f !== sensorState.feed && !feedAngles[f])) { feeds[f] = null; return; }
        var m = new Float64Array(9);
        computeOrientationMatrix(a.alpha, a.beta, a.gamma, m);
        var src = feedAngles[f];
        feeds[f] = { alpha: a.alpha, beta: a.beta, gamma: a.gamma, absolute: src ? src.absolute : null,
          t: src ? src.t : null, heading: cameraAxisAzimuth(m), elevation: cameraAxisElevation(m) };
      });
      return {
        mode: holdMode, pref: holdPref, reason: holdReason, feed: sensorState.feed, calibState: calibState,
        available: { gyro: holdAvailable('gyro'), compass: holdAvailable('compass') },
        calib: holdCalib ? Object.assign({}, holdCalib) : null,
        feeds: feeds,
        relativeIsCompass: relativeIsCompass,
        warn: { shown: holdWarn.shown, value: holdWarn.value, onDeg: HOLD_WARN_ON_DEG, offDeg: HOLD_WARN_OFF_DEG },
        guard: {
          tripped: jerk.tripped, shown: jerkWarnShown(), rate: jerk.rate, source: jerk.source,
          max: jerk.max, maxSource: jerk.maxSource, trip: jerk.trip ? Object.assign({}, jerk.trip) : null,
          limitDps: JERK_RATE_DPS, graceMs: JERK_GRACE_MS,
          motion: { permission: motionState.permission, events: motionState.events, rated: motionState.rated }
        },
        own: ownSnapshot()
      };
    },
    // только для чтения: цели калибровки сейчас — [{ id, sky, azimuth, elevation, available, … }]
    getCalibTargets: getCalibTargetStates,
    // только для чтения: выбранный ориентир (копия) и где после калибровки по нему рисуется его метка
    getLandmark: function () { return landmark ? JSON.parse(JSON.stringify(landmark)) : null; },
    getLandmarkFix: function () { return landmarkFix ? Object.assign({}, landmarkFix) : null; },
    // только для чтения (задача 5-08): подсказки — screenAngle (угол экрана, градусы 0…360, как его берёт AR), calibBody
    // (метка тела калибровки: { id, azimuth, elevation } или null), rise (поиск восхода спутника в фокусе: { noradId,
    // status: 'searching' | 'rise' | 'none', riseMs, geo } или null), note — верхняя строка фокуса ({ shown, rise, obs } —
    // тексты строк), mccantsDays — возраст наблюдения McCants у спутника в фокусе (сутки) или null, arrowRects — строки и
    // кнопки поверх холста, что стрелка из прицела обходит ([{ l, t, r, b }], px холста), arrowSpacePx —
    // свободное место вокруг прицела для стрелки (px) или null; calibView (5-28) — метка цели «по компасу» в последнем
    // кадре панели калибровки: { byCompass: true, offDeg — её сдвиг от прицела, deltaDeg — «разница» строки панели,
    // arrow — показана ли стрелка, dirDeg — направление на метку на экране } или null (метки нет)
    getHints: function () {
      return {
        screenAngle: screenAngleDeg(),
        calibBody: calibBody ? Object.assign({}, calibBody) : null,
        rise: riseState ? { noradId: riseState.noradId, status: riseState.status, riseMs: riseState.riseMs, geo: riseState.geo } : null,
        note: {
          shown: !!(elFocusNote && !elFocusNote.hidden),
          rise: elFocusRise && !elFocusRise.hidden ? elFocusRise.textContent : '',
          obs: elFocusObs && !elFocusObs.hidden ? elFocusObs.textContent : ''
        },
        mccantsDays: focusedNoradId ? mccantsObsAgeDays(focusedNoradId, Date.now()) : null,
        arrowRects: arrowRects.map(function (q) { return Object.assign({}, q); }),
        arrowSpacePx: arrowSpacePx,
        calibView: calibViewInfo ? Object.assign({ byCompass: true }, calibViewInfo) : null
      };
    },
    // только для чтения: модель камеры — угол обзора по длинной стороне кадра (сохранённый для камеры или обычный) и
    // откуда он (fovSource), размер кадра потока; какая камера открыта и почему (choice); лупа (zoom)
    getCamera: function () {
      var u = storedFov();
      var cz = 1;
      if (cameraStream) {           // как в currentZoom: по настройке дорожки
        var z = trackSettings(videoTrack(cameraStream)).zoom;
        if (z > 0 && zoomState.base > 0) cz = z / zoomState.base;
      }
      return {
        fovLongDeg: currentFovLongDeg(),
        fovDefaultDeg: DEFAULT_FOV_LONG_DEG,
        fovSource: u ? (u.source || 'user') : 'default',
        fovStored: u ? Object.assign({}, u) : null,
        fovKey: fovKey(),
        fovStore: fovStoreStatus(),
        streamWidth: elVideo ? elVideo.videoWidth : 0,
        streamHeight: elVideo ? elVideo.videoHeight : 0,
        label: cameraLabel(),
        choice: cameraInfo ? JSON.parse(JSON.stringify(cameraInfo)) : null,
        // лупа: ступень; зум камеры по настройке дорожки и запрошенный (во сколько раз от исходного; разные — камера ещё
        // не приняла), увеличение на экране, всего (метки — с ним)
        zoom: { magnifier: magnifier, camera: cz, screen: zoomState.screen || 1, total: currentZoom(),
          cameraRequested: zoomState.base > 0 ? zoomState.requested / zoomState.base : 1,
          cameraZoomSupported: zoomState.supported, cameraZoomMax: zoomState.max, cameraZoomLimit: CAMERA_ZOOM_MAX }
      };
    },
    // только для чтения (задача 5-15): данные помощника «Камера SatContact» — receipt (номер приёма), has, app, dev (модель
    // телефона), perm, cameras (метки камер по данным), applied и reset ({ ключ камеры: номер приёма }), key (ключ открытой
    // камеры), pending (данные ждут применения к ней), last — итог для открытой камеры ({ ok, key, receipt, code, reason }),
    // events — последние события приёма (receive, apply, reset; без времени), ui — что на экране: кнопка и карточка угла,
    // ссылка на помощника (link — адрес ссылки в разметке или null; linkWanted — какой она должна быть), полоса вне AR
    getHelper: function () { return satcamPublic(); }
  };

  /**
   * Камера AR и угол её обзора — вход для тех, кто угол находит (заводские данные телефона — приложение-помощник,
   * задача 5-13; данные снимка, WebXR). Своего выбора камеры и своего хранения у них нет: только этот вход.
   *   open()                          — открыть камеру AR той же функцией, что AR (главная задняя, размер потока, зум 1)
   *                                     → Promise<{ stream, info } | null>; поток закрывает вызвавший (track.stop());
   *   keyFor(label, streamW, streamH) — ключ камеры: метка и размер кадра (длинная × короткая); null — размера нет;
   *   keyOf(stream, video?)           — ключ камеры потока (по кадру видео, без него — по настройке дорожки);
   *   currentKey()                    — ключ камеры, что сейчас в AR (null — кадра ещё нет);
   *   fov.get(key)                    — годная запись угла камеры { fov, source, at, … } (копия) или null;
   *   fov.set(key, fov, source, extra) — записать угол: fov — по длинной стороне кадра потока, 30…130°; source — откуда
   *                                     ('auto', 'exif', 'webxr', 'user' …); extra — разброс, число замеров и т. п.;
   *                                     заменяет запись камеры в обеих копиях, и негодную тоже
   *                                     → Promise<{ ok, key, entry, copies } | { ok: false, reason }>;
   *   fov.setForCurrentCamera(fov, source, extra) — то же для камеры, что сейчас в AR;
   *   fov.forget(key)                 — стереть угол камеры (и негодную запись) в обеих копиях: только по явному сбросу
   *                                     человеком → Promise;
   *   fov.status()                    — копии (ok / missing / corrupt / newer / unavailable), что восстановлено, что не так;
   *   fov.ready()                     — Promise: обе копии прочитаны и сведены.
   * Угол применяется в AR, только если ключ открытой камеры равен ключу записи: Chrome дал другую камеру или другой
   * размер потока — угол обычный (DEFAULT_FOV_LONG_DEG). Хранение — отдельно от версий сайта, две копии (раздел
   * «Угол обзора камеры»).
   * Данные помощника «Камера SatContact» (задача 5-15) приходят не через этот вход, а адресом страницы «#satcam=…»
   * (satcamReadAddress); здесь — только чтение:
   *   helper.decode(fragment)         — разбор строки передачи 'satcam=v1.<P>.<C>' (FORMAT.md §7), ничего не записывая
   *                                     → { ok: true, json — текст JSON, data } | { ok: false, code, reason };
   *   helper.state()                  — то же, что SatContactAr.getHelper().
   */
  window.SatContactCamera = {
    open: function () { return openArCamera(); },
    keyFor: cameraFovKey,
    keyOf: streamCameraKey,
    currentKey: function () { return fovKey(); },
    fov: {
      format: FOV_STORE_FORMAT,
      get: function (key) {
        var e = fovStoreState().doc.cameras[key];
        return e ? cloneJson(e) : null;
      },
      set: setCameraFov,
      setForCurrentCamera: function (fov, source, extra) { return setCameraFov(fovKey(), fov, source, extra); },
      forget: forgetCameraFov,
      status: function () { fovStoreState(); return fovStoreStatus(); },
      ready: function () { return fovStoreState().ready.then(function () { return fovStoreStatus(); }); }
    },
    helper: {
      version: SATCAM_VERSION,
      decode: function (fragment) {
        var r = satcamDecode(fragment);
        return r.ok ? { ok: true, json: r.json, data: r.data } : { ok: false, code: r.code, reason: r.reason };
      },
      state: function () { return satcamPublic(); }
    }
  };

  // Данные помощника «Камера SatContact» (5-15): адрес страницы — при её загрузке и при смене части после «#»
  satcamReadAddress();
  if (typeof window.addEventListener === 'function') window.addEventListener('hashchange', satcamReadAddress);
})();
