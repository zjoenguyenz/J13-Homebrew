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

  // Today's date in Vietnam (UTC+7), whatever zone the console is set to.
  function vnNow() {
    var d = new Date(Date.now() + TZ * 3600000);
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

  function J13Lunar(props) {
    var settings = props.settings || {};
    var s = React.useState(Date.now()), tick = s[0], setTick = s[1];
    React.useEffect(function () {
      var id = setInterval(function () { setTick(Date.now()); }, 20000);
      return function () { clearInterval(id); };
    }, []);
    var cache = React.useRef({ key: '', ev: null, lunar: null });
    var t = vnNow();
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

    var cfg = props.config || {};
    var big = (props.height || 152) >= 300;
    return ce(View, { style: { width: props.width || 504, height: props.height || 152, padding: 16 } },
      ce(View, { style: { flexDirection: 'row', alignItems: 'center' } },
        ce(wh.Text, { style: { fontSize: big ? F.Size3XLarge : F.SizeXLarge, marginRight: 16 } }, time),
        ce(View, { style: { flex: 1 } },
          ce(Label, { style: { fontSize: F.Size3XSmall }, numberOfLines: 1 }, solar),
          ce(Label, { style: { fontSize: F.Size3XSmall, opacity: 0.7 }, numberOfLines: big ? 2 : 1 }, lunarText))),
      ev ? ce(Label, { style: { fontSize: F.Size3XSmall, marginTop: big ? 24 : 8, opacity: ev.days === 0 ? 1 : 0.8 }, numberOfLines: 1 }, evText) : null,
      null);
  }

  // Exposed for tests run outside the console.
  if (wh.__test) wh.__test.lunar = { solarToLunar: solarToLunar, nextEvent: nextEvent, plain: plain };
  wh.register(J13Lunar);
})(globalThis.__wh);
