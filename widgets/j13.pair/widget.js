// J13 iPhone Pairing - shows J13PS Agent's pairing PIN and the console's address, for the
// J13 app on iPhone (PS5 tab > Find PS5, then this PIN). The PIN changes each time the
// agent starts; paired phones stay paired.
(function (wh) {
  var React = wh.React, ce = React.createElement, View = wh.View, Label = wh.Label, F = wh.FontSizePS;
  var AGENT = 'http://127.0.0.1:8891';

  function getJSON(path, ms) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var t = setTimeout(function () { if (!done) { done = true; reject(new Error('timeout')); } }, ms || 4000);
      fetch(AGENT + path).then(function (r) { return r.json(); }).then(function (d) {
        if (!done) { done = true; clearTimeout(t); resolve(d); }
      }, function (e) { if (!done) { done = true; clearTimeout(t); reject(e); } });
    });
  }

  function J13Pair(props) {
    var hubVisible = props.hubVisible !== false;
    var s = React.useState(null), info = s[0], setInfo = s[1];
    React.useEffect(function () {
      if (!hubVisible) return;
      var live = true;
      function load() { getJSON('/api/pin').then(function (d) { if (live) setInfo(d); }, function () { if (live) setInfo(false); }); }
      load();
      var id = setInterval(load, 15000);
      return function () { live = false; clearInterval(id); };
    }, [hubVisible]);

    var cfg = props.config || {};
    var pin = info && info.pin ? info.pin.slice(0, 3) + ' ' + info.pin.slice(3) : null;
    return ce(View, { style: { width: props.width || 504, height: props.height || 152, padding: 16 } },
      ce(wh.Title, { iconId: cfg.iconId, style: { marginBottom: 4 } }, cfg.title || 'J13 iPhone Pairing'),
      info === false ? ce(Label, { style: { opacity: 0.6 }, numberOfLines: 2 }, 'Start J13PS Agent in J13PS > Settings') :
      ce(View, { style: { flexDirection: 'row', alignItems: 'center' } },
        ce(wh.Text, { style: { fontSize: F.Size2XLarge, marginRight: 20 } }, pin || '--- ---'),
        ce(View, { style: { flex: 1 } },
          ce(Label, { style: { fontSize: F.Size3XSmall }, numberOfLines: 1 }, info ? info.address + ':' + info.port : ''),
          ce(Label, { style: { fontSize: F.Size4XSmall, opacity: 0.6 }, numberOfLines: 2 }, 'J13 app > PS5 > Find PS5, then this PIN'))));
  }

  wh.register(J13Pair);
})(globalThis.__wh);
