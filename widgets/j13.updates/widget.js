// J13 Updates - a MINI pill that appears only when J13PS found new versions (the list
// J13PS writes to /data/j13ps-hb/updates.json after each check, served by J13PS Agent).
// X opens the J13PS app to update.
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

  function J13Updates(props) {
    var s = React.useState([]), updates = s[0], setUpdates = s[1];
    React.useEffect(function () {
      var live = true;
      function load() {
        getJSON('/api/updates').then(function (d) { if (live) setUpdates((d && d.updates) || []); }, function () { if (live) setUpdates([]); });
      }
      load();
      var id = setInterval(load, 60000);
      return function () { live = false; clearInterval(id); };
    }, []);
    React.useEffect(function () { if (props.setVisible) props.setVisible(updates.length > 0); }, [updates.length]);

    var cfg = props.config || {};
    wh.onPressed(wh.Button.Cross, function () {
      wh.launch('psgm:play?id=' + (cfg.j13psTitleId || 'PPSA99421'));
    });
    var text = updates.length === 1 ? updates[0].name + ' ' + updates[0].latest + ' is out' : updates.length + ' updates in J13PS';
    return ce(View, { style: { height: 56, borderRadius: 28, padding: 8, paddingRight: 16, flexDirection: 'row', alignItems: 'center' } },
      ce(wh.IconPS, { iconId: cfg.iconId || 'update', style: { width: 40, height: 40, marginRight: 8 } }),
      ce(Label, { style: { fontSize: F.Size2XSmall }, numberOfLines: 1 }, text));
  }

  wh.register(J13Updates);
})(globalThis.__wh);
