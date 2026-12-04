// J13 Lich Viet - clock, solar and Vietnamese lunar date (UTC+7 calendar), can chi of the
// year, and the days left to the next holiday. Lunar conversion: Ho Ngoc Duc's algorithm.
// Source stays ASCII: Vietnamese letters are \u escapes; "accents off" drops them in case
// a console font lacks them.
(function (wh) {
  var React = wh.React, ce = React.createElement, View = wh.View, Label = wh.Label, F = wh.FontSizePS;
  var PI = Math.PI, TZ = 7;

  // ---- lunar calendar
  function INT(d) { return Math.floor(d); }
  function jdFromDate(dd, mm, yy) {
    var a = INT((14 - mm) / 12), y = yy + 4800 - a, m = mm + 12 * a - 3;
    var jd = dd + INT((153 * m + 2) / 5) + 365 * y + INT(y / 4) - INT(y / 100) + INT(y / 400) - 32045;
    if (jd < 2299161) jd = dd + INT((153 * m + 2) / 5) + 365 * y + INT(y / 4) - 32083;
    return jd;
  }
  function jdToDate(jd) {
    var a, b, c;
    if (jd > 2299160) { a = jd + 32044; b = INT((4 * a + 3) / 146097); c = a - INT((b * 146097) / 4); }
    else { b = 0; c = jd + 32082; }
    var d = INT((4 * c + 3) / 1461), e = c - INT((1461 * d) / 4), m = INT((5 * e + 2) / 153);
    return [e - INT((153 * m + 2) / 5) + 1, m + 3 - 12 * INT(m / 10), b * 100 + d - 4800 + INT(m / 10)];
  }
  function newMoon(k) {
    var T = k / 1236.85, T2 = T * T, T3 = T2 * T, dr = PI / 180;
    var Jd1 = 2415020.75933 + 29.53058868 * k + 0.0001178 * T2 - 0.000000155 * T3;
    Jd1 += 0.00033 * Math.sin((166.56 + 132.87 * T - 0.009173 * T2) * dr);
    var M = 359.2242 + 29.10535608 * k - 0.0000333 * T2 - 0.00000347 * T3;
    var Mpr = 306.0253 + 385.81691806 * k + 0.0107306 * T2 + 0.00001236 * T3;
    var Fx = 21.2964 + 390.67050646 * k - 0.0016528 * T2 - 0.00000239 * T3;
    var C1 = (0.1734 - 0.000393 * T) * Math.sin(M * dr) + 0.0021 * Math.sin(2 * dr * M);
    C1 = C1 - 0.4068 * Math.sin(Mpr * dr) + 0.0161 * Math.sin(dr * 2 * Mpr);
    C1 = C1 - 0.0004 * Math.sin(dr * 3 * Mpr);
    C1 = C1 + 0.0104 * Math.sin(dr * 2 * Fx) - 0.0051 * Math.sin(dr * (M + Mpr));
    C1 = C1 - 0.0074 * Math.sin(dr * (M - Mpr)) + 0.0004 * Math.sin(dr * (2 * Fx + M));
    C1 = C1 - 0.0004 * Math.sin(dr * (2 * Fx - M)) - 0.0006 * Math.sin(dr * (2 * Fx + Mpr));
    C1 = C1 + 0.0010 * Math.sin(dr * (2 * Fx - Mpr)) + 0.0005 * Math.sin(dr * (2 * Mpr + M));
    var deltat = T < -11 ? 0.001 + 0.000839 * T + 0.0002261 * T2 - 0.00000845 * T3 - 0.000000081 * T * T3
      : -0.000278 + 0.000265 * T + 0.000262 * T2;
    return Jd1 + C1 - deltat;
  }
  function sunLongitude(jdn) {
    var T = (jdn - 2451545.0) / 36525, T2 = T * T, dr = PI / 180;
    var M = 357.52910 + 35999.05030 * T - 0.0001559 * T2 - 0.00000048 * T * T2;
    var L0 = 280.46645 + 36000.76983 * T + 0.0003032 * T2;
    var DL = (1.914600 - 0.004817 * T - 0.000014 * T2) * Math.sin(dr * M);
    DL = DL + (0.019993 - 0.000101 * T) * Math.sin(dr * 2 * M) + 0.000290 * Math.sin(dr * 3 * M);
    var L = (L0 + DL) * dr;
    L = L - PI * 2 * INT(L / (PI * 2));
    return L;
  }
  function newMoonDay(k) { return INT(newMoon(k) + 0.5 + TZ / 24); }
  function sunLongDay(jdn) { return INT(sunLongitude(jdn - 0.5 - TZ / 24) / PI * 6); }
  function lunarMonth11(yy) {
    var off = jdFromDate(31, 12, yy) - 2415021, k = INT(off / 29.530588853), nm = newMoonDay(k);
    if (sunLongDay(nm) >= 9) nm = newMoonDay(k - 1);
    return nm;
  }
  function leapMonthOffset(a11) {
    var k = INT((a11 - 2415021.076998695) / 29.530588853 + 0.5), last, i = 1;
    var arc = sunLongDay(newMoonDay(k + i));
    do { last = arc; i++; arc = sunLongDay(newMoonDay(k + i)); } while (arc !== last && i < 14);
    return i - 1;
  }
  // [day, month, year, leap]
  function solarToLunar(dd, mm, yy) {
    var dayNumber = jdFromDate(dd, mm, yy), k = INT((dayNumber - 2415021.076998695) / 29.530588853);
    var monthStart = newMoonDay(k + 1);
    if (monthStart > dayNumber) monthStart = newMoonDay(k);
    var a11 = lunarMonth11(yy), b11 = a11, lunarYear;
    if (a11 >= monthStart) { lunarYear = yy; a11 = lunarMonth11(yy - 1); }
    else { lunarYear = yy + 1; b11 = lunarMonth11(yy + 1); }
    var lunarDay = dayNumber - monthStart + 1, diff = INT((monthStart - a11) / 29), leap = 0, lunarMonth = diff + 11;
    if (b11 - a11 > 365) {
      var leapDiff = leapMonthOffset(a11);
      if (diff >= leapDiff) { lunarMonth = diff + 10; if (diff === leapDiff) leap = 1; }
    }
    if (lunarMonth > 12) lunarMonth -= 12;
    if (lunarMonth >= 11 && diff < 4) lunarYear -= 1;
    return [lunarDay, lunarMonth, lunarYear, leap];
  }

  // ---- words (accented, and plain for consoles whose font lacks the letters)
  var CAN = ['Gi\u00e1p', '\u1ea4t', 'B\u00ednh', '\u0110inh', 'M\u1eadu', 'K\u1ef7', 'Canh', 'T\u00e2n', 'Nh\u00e2m', 'Qu\u00fd'];
  var CHI = ['T\u00fd', 'S\u1eedu', 'D\u1ea7n', 'M\u00e3o', 'Th\u00ecn', 'T\u1ef5', 'Ng\u1ecd', 'M\u00f9i', 'Th\u00e2n', 'D\u1eadu', 'Tu\u1ea5t', 'H\u1ee3i'];
  var DOW = ['Ch\u1ee7 nh\u1eadt', 'Th\u1ee9 hai', 'Th\u1ee9 ba', 'Th\u1ee9 t\u01b0', 'Th\u1ee9 n\u0103m', 'Th\u1ee9 s\u00e1u', 'Th\u1ee9 b\u1ea3y'];
  var W = { lunar: '\u00c2m l\u1ecbch', month: 'th\u00e1ng', leap: 'nhu\u1eadn', year: 'n\u0103m', today: 'h\u00f4m nay', left: 'c\u00f2n', days: 'ng\u00e0y' };
  // [lunar?, day, month, name]
  var EVENTS = [
    [1, 1, 1, 'T\u1ebft Nguy\u00ean \u0110\u00e1n'], [1, 15, 1, 'R\u1eb1m th\u00e1ng Gi\u00eang'], [1, 10, 3, 'Gi\u1ed7 T\u1ed5 H\u00f9ng V\u01b0\u01a1ng'],
    [1, 5, 5, 'T\u1ebft \u0110oan Ng\u1ecd'], [1, 15, 7, 'Vu Lan'], [1, 15, 8, 'T\u1ebft Trung Thu'], [1, 23, 12, '\u00d4ng C\u00f4ng \u00d4ng T\u00e1o'],
    [0, 1, 1, 'T\u1ebft D\u01b0\u01a1ng l\u1ecbch'], [0, 14, 2, 'Valentine'], [0, 30, 4, 'Gi\u1ea3i ph\u00f3ng mi\u1ec1n Nam'], [0, 1, 5, 'Qu\u1ed1c t\u1ebf Lao \u0111\u1ed9ng'],
    [0, 2, 9, 'Qu\u1ed1c kh\u00e1nh'], [0, 20, 10, 'Ph\u1ee5 n\u1eef Vi\u1ec7t Nam'], [0, 24, 12, 'Gi\u00e1ng sinh']
  ];
  var FROM = '\u00e0\u00e1\u1ea3\u00e3\u1ea1\u0103\u1eb1\u1eaf\u1eb3\u1eb5\u1eb7\u00e2\u1ea7\u1ea5\u1ea9\u1eab\u1ead\u00e8\u00e9\u1ebb\u1ebd\u1eb9\u00ea\u1ec1\u1ebf\u1ec3\u1ec5\u1ec7\u00ec\u00ed\u1ec9\u0129\u1ecb\u00f2\u00f3\u1ecf\u00f5\u1ecd\u00f4\u1ed3\u1ed1\u1ed5\u1ed7\u1ed9\u01a1\u1edd\u1edb\u1edf\u1ee1\u1ee3\u00f9\u00fa\u1ee7\u0169\u1ee5\u01b0\u1eeb\u1ee9\u1eed\u1eef\u1ef1\u1ef3\u00fd\u1ef7\u1ef9\u1ef5\u0111';
  var TO = 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd';
  function plain(s) {
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i), lowerC = c.toLowerCase(), at = FROM.indexOf(lowerC);
      if (at < 0) { out += c; continue; }
      out += c === lowerC ? TO.charAt(at) : TO.charAt(at).toUpperCase();
    }
    return out;
  }

  // ---- time: the weather place's own zone (Open-Meteo's utc_offset_seconds, DST included),
  // else the zone chosen in settings (console clock, or Vietnam).
  function nowIn(offsetSec) {
    var d;
    if (offsetSec === null || offsetSec === undefined) {
      d = new Date();
      return { d: d.getDate(), m: d.getMonth() + 1, y: d.getFullYear(), dow: d.getDay(), h: d.getHours(), min: d.getMinutes() };
    }
    d = new Date(Date.now() + offsetSec * 1000);
    return { d: d.getUTCDate(), m: d.getUTCMonth() + 1, y: d.getUTCFullYear(), dow: d.getUTCDay(), h: d.getUTCHours(), min: d.getUTCMinutes() };
  }

  function nextEvent(t) {
    var start = jdFromDate(t.d, t.m, t.y);
    for (var add = 0; add < 400; add++) {
      var s = jdToDate(start + add), l = null;
      for (var i = 0; i < EVENTS.length; i++) {
        var e = EVENTS[i];
        if (e[0] === 0 && e[1] === s[0] && e[2] === s[1]) return { name: e[3], days: add };
        if (e[0] === 1) {
          if (!l) l = solarToLunar(s[0], s[1], s[2]);
          if (!l[3] && e[1] === l[0] && e[2] === l[1]) return { name: e[3], days: add };
        }
      }
    }
    return null;
  }

  // ---- weather (Open-Meteo, no key): WMO code -> kind and Vietnamese words
  function kindOf(code, day) {
    if (code === 0 || code === 1) return day ? 'sun' : 'moon';
    if (code === 2) return day ? 'partly' : 'partlyNight';
    if (code === 3) return 'cloud';
    if (code === 45 || code === 48) return 'fog';
    if (code >= 51 && code <= 67) return 'rain';
    if (code >= 71 && code <= 77) return 'snow';
    if (code >= 80 && code <= 82) return 'rain';
    if (code === 85 || code === 86) return 'snow';
    if (code >= 95) return 'storm';
    return 'cloud';
  }
  function wordsOf(code) {
    if (code === 0) return 'Tr\u1eddi quang';
    if (code === 1) return 'G\u1ea7n nh\u01b0 quang';
    if (code === 2) return '\u00cdt m\u00e2y';
    if (code === 3) return 'Nhi\u1ec1u m\u00e2y';
    if (code === 45 || code === 48) return 'S\u01b0\u01a1ng m\u00f9';
    if (code >= 51 && code <= 57) return 'M\u01b0a ph\u00f9n';
    if (code >= 61 && code <= 67) return 'M\u01b0a';
    if (code >= 71 && code <= 77) return 'Tuy\u1ebft';
    if (code >= 80 && code <= 82) return 'M\u01b0a r\u00e0o';
    if (code === 85 || code === 86) return 'Tuy\u1ebft r\u01a1i';
    if (code >= 95) return 'D\u00f4ng';
    return '';
  }
  var DOW_SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

  // Weather icons drawn with plain views (no image files).
  function dot(x, y, d, color, key) {
    return ce(View, { key: key, style: { position: 'absolute', left: x, top: y, width: d, height: d, borderRadius: d / 2, backgroundColor: color } });
  }
  function bar(x, y, w, h, color, key) {
    return ce(View, { key: key, style: { position: 'absolute', left: x, top: y, width: w, height: h, borderRadius: h / 2, backgroundColor: color } });
  }
  function cloudParts(s, ox, oy, color, k) {
    return [dot(ox + s * 0.10, oy + s * 0.36, s * 0.34, color, k + 'a'), dot(ox + s * 0.30, oy + s * 0.20, s * 0.46, color, k + 'b'),
            dot(ox + s * 0.56, oy + s * 0.34, s * 0.34, color, k + 'c'), bar(ox + s * 0.14, oy + s * 0.48, s * 0.72, s * 0.22, color, k + 'd')];
  }
  function WeatherIcon(p) {
    var s = p.size, k = p.kind, parts = [];
    var SUN = '#FFC940', MOON = '#E9E4CF', CLOUD = '#E4EAF4', DARK = '#9AA7BA', RAIN = '#5AB4FF';
    if (k === 'sun') parts.push(dot(s * 0.2, s * 0.2, s * 0.6, SUN, 's'));
    else if (k === 'moon') parts.push(dot(s * 0.22, s * 0.22, s * 0.56, MOON, 'm'));
    else if (k === 'partly' || k === 'partlyNight') { parts.push(dot(s * 0.08, s * 0.06, s * 0.46, k === 'partly' ? SUN : MOON, 's')); parts = parts.concat(cloudParts(s, 0, s * 0.12, CLOUD, 'c')); }
    else if (k === 'fog') { parts.push(bar(s * 0.12, s * 0.30, s * 0.76, s * 0.10, CLOUD, 'f1')); parts.push(bar(s * 0.06, s * 0.48, s * 0.76, s * 0.10, CLOUD, 'f2')); parts.push(bar(s * 0.18, s * 0.66, s * 0.70, s * 0.10, CLOUD, 'f3')); }
    else {
      parts = parts.concat(cloudParts(s, 0, -s * 0.06, k === 'storm' ? DARK : CLOUD, 'c'));
      if (k === 'rain') [0.24, 0.46, 0.68].forEach(function (x, i) { parts.push(bar(s * x, s * 0.72, s * 0.07, s * 0.20, RAIN, 'r' + i)); });
      if (k === 'snow') [0.24, 0.46, 0.68].forEach(function (x, i) { parts.push(dot(s * x, s * 0.74, s * 0.12, '#FFFFFF', 'n' + i)); });
      if (k === 'storm') { parts.push(bar(s * 0.44, s * 0.66, s * 0.10, s * 0.30, SUN, 'l1')); }
    }
    return ce(View, { style: { width: s, height: s, marginRight: p.gap || 0 } }, parts);
  }

  // fetch with our own timeout (a host that does not answer only fails after 60 s).
  function getJson(url, ms) {
    return new Promise(function (resolve) {
      var done = false;
      var t = setTimeout(function () { if (!done) { done = true; resolve(null); } }, ms);
      fetch(url, { headers: { Accept: 'application/json' } }).then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { if (!done) { done = true; clearTimeout(t); resolve(j); } })
        .catch(function () { if (!done) { done = true; clearTimeout(t); resolve(null); } });
    });
  }

  function J13Lunar(props) {
    var settings = props.settings || {}, cfg = props.config || {};
    var place = cfg.place || null;                                 // {name, lat, lon, unit: 'F'|'C'}
    var hubVisible = props.hubVisible !== false;
    var s = React.useState(Date.now()), tick = s[0], setTick = s[1];
    var sw = React.useState(null), wx = sw[0], setWx = sw[1];
    React.useEffect(function () {
      var id = setInterval(function () { setTick(Date.now()); }, 20000);
      return function () { clearInterval(id); };
    }, []);
    // Last weather kept per user, so the tile is full at once after a sign-in.
    React.useEffect(function () {
      if (props.storage) props.storage.get('wx', null).then(function (v) { if (v && !wx) setWx(v); });
    }, []);
    React.useEffect(function () {
      if (!place || !hubVisible) return;
      var live = true;
      function load() {
        var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + place.lat + '&longitude=' + place.lon +
          '&current=temperature_2m,weather_code,is_day,apparent_temperature' +
          '&daily=weather_code,temperature_2m_max,temperature_2m_min&forecast_days=5&timezone=auto' +
          (place.unit === 'C' ? '' : '&temperature_unit=fahrenheit');
        getJson(url, 8000).then(function (j) {
          if (!live || !j || !j.current) return;
          var w = { at: Date.now(), offset: j.utc_offset_seconds, cur: j.current, daily: j.daily };
          setWx(w);
          if (props.storage) props.storage.set('wx', w);
        });
      }
      load();
      var id = setInterval(load, 15 * 60000);
      return function () { live = false; clearInterval(id); };
    }, [hubVisible, place && place.lat, place && place.lon]);

    var offset = wx && typeof wx.offset === 'number' ? wx.offset : settings.zone === 'vn' ? TZ * 3600 : null;
    var t = nowIn(offset);
    var cache = React.useRef({ key: '', ev: null, lunar: null });
    var key = t.y + '-' + t.m + '-' + t.d;
    if (cache.current.key !== key) cache.current = { key: key, lunar: solarToLunar(t.d, t.m, t.y), ev: nextEvent(t) };
    var l = cache.current.lunar, ev = cache.current.ev;
    var say = settings.accents === false ? plain : function (x) { return x; };

    var h = t.h, ampm = '';
    if (settings.clock === '12') { ampm = h < 12 ? ' AM' : ' PM'; h = h % 12 || 12; }
    var time = (h < 10 && settings.clock !== '12' ? '0' : '') + h + ':' + (t.min < 10 ? '0' : '') + t.min + ampm;
    var solar = say(DOW[t.dow]) + ', ' + t.d + '/' + t.m + '/' + t.y;
    var canChi = CAN[(l[2] + 6) % 10] + ' ' + CHI[(l[2] + 8) % 12];
    var lunarText = say(W.lunar + ' ' + l[0] + ' ' + W.month + ' ' + l[1] + (l[3] ? ' ' + W.leap : '') + ', ' + W.year + ' ' + canChi);
    var evText = ev ? say(ev.days === 0 ? ev.name + ' ' + W.today + '!' : ev.name + ': ' + W.left + ' ' + ev.days + ' ' + W.days) : '';

    var height = props.height || 152, big = height >= 300, full = height >= 480;
    var deg = String.fromCharCode(176);
    var cur = wx && wx.cur, daily = wx && wx.daily;
    var unit = place && place.unit === 'C' ? 'C' : 'F';

    var clockRow = ce(View, { style: { flexDirection: 'row', alignItems: 'center' } },
      ce(wh.Text, { style: { fontSize: big ? F.Size3XLarge : F.SizeXLarge, marginRight: 16 } }, time),
      ce(View, { style: { flex: 1 } },
        ce(Label, { style: { fontSize: F.Size3XSmall }, numberOfLines: 1 }, solar),
        ce(Label, { style: { fontSize: F.Size3XSmall, opacity: 0.7 }, numberOfLines: big ? 2 : 1 }, lunarText)));

    var weatherRow = null, forecast = null;
    if (!place) weatherRow = big ? ce(Label, { style: { fontSize: F.Size4XSmall, opacity: 0.6, marginTop: 14 }, numberOfLines: 2 }, say('Th\u1eddi ti\u1ebft: ch\u01b0a ch\u1ecdn n\u01a1i (J13PS > Settings).')) : null;
    else if (!cur) weatherRow = ce(Label, { style: { fontSize: F.Size4XSmall, opacity: 0.6, marginTop: big ? 14 : 6 } }, say('\u0110ang t\u1ea3i th\u1eddi ti\u1ebft ' + place.name + '...'));
    else {
      var hi = daily ? Math.round(daily.temperature_2m_max[0]) : null, lo = daily ? Math.round(daily.temperature_2m_min[0]) : null;
      if (!big) {
        weatherRow = ce(View, { style: { flexDirection: 'row', alignItems: 'center', marginTop: 6 } },
          ce(WeatherIcon, { size: 30, kind: kindOf(cur.weather_code, cur.is_day), gap: 8 }),
          ce(Label, { style: { fontSize: F.Size3XSmall }, numberOfLines: 1 },
            Math.round(cur.temperature_2m) + deg + unit + '  ' + say(wordsOf(cur.weather_code)) + (hi !== null ? '   ' + hi + deg + ' / ' + lo + deg : '')));
      } else {
        weatherRow = ce(View, { style: { flexDirection: 'row', alignItems: 'center', marginTop: full ? 24 : 14 } },
          ce(WeatherIcon, { size: full ? 84 : 64, kind: kindOf(cur.weather_code, cur.is_day), gap: 14 }),
          ce(wh.Text, { style: { fontSize: full ? F.Size3XLarge : F.Size2XLarge, marginRight: 14 } }, Math.round(cur.temperature_2m) + deg),
          ce(View, { style: { flex: 1 } },
            ce(Label, { style: { fontSize: F.Size2XSmall }, numberOfLines: 1 }, say(wordsOf(cur.weather_code))),
            ce(Label, { style: { fontSize: F.Size4XSmall, opacity: 0.7 }, numberOfLines: 1 },
              say('Cao ') + hi + deg + say('  Th\u1ea5p ') + lo + deg + say('  C\u1ea3m gi\u00e1c ') + Math.round(cur.apparent_temperature) + deg),
            ce(Label, { style: { fontSize: F.Size4XSmall, opacity: 0.5 }, numberOfLines: 1 }, place.name)));
        if (daily && daily.time) {
          var days = [];
          for (var i = 1; i < daily.time.length && days.length < 4; i++) {
            var parts = String(daily.time[i]).split('-');
            var dow = new Date(Date.UTC(+parts[0], +parts[1] - 1, +parts[2])).getUTCDay();
            days.push({ label: DOW_SHORT[dow], code: daily.weather_code[i], hi: Math.round(daily.temperature_2m_max[i]), lo: Math.round(daily.temperature_2m_min[i]) });
          }
          forecast = ce(View, { style: { flexDirection: 'row', marginTop: full ? 24 : 12 } }, days.map(function (d, j) {
            return ce(View, { key: 'd' + j, style: { width: 118, alignItems: 'center' } },
              ce(Label, { style: { fontSize: F.Size4XSmall, opacity: 0.7 } }, d.label),
              ce(WeatherIcon, { size: full ? 44 : 32, kind: kindOf(d.code, 1) }),
              ce(Label, { style: { fontSize: F.Size4XSmall } }, d.hi + deg + ' / ' + d.lo + deg));
          }));
        }
      }
    }

    return ce(View, { style: { width: props.width || 504, height: height, padding: 16 } },
      clockRow, weatherRow, forecast,
      ev && (big || !cur) ? ce(Label, { style: { fontSize: F.Size3XSmall, marginTop: full ? 24 : big ? 10 : 6, opacity: ev.days === 0 ? 1 : 0.8 }, numberOfLines: 1 }, evText) : null);
  }

  // Exposed for tests run outside the console.
  if (wh.__test) wh.__test.lunar = { solarToLunar: solarToLunar, nextEvent: nextEvent, plain: plain };
  wh.register(J13Lunar);
})(globalThis.__wh);
