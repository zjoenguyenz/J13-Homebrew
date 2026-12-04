// J13 Homebrew Shelf - the app folders in /data/homebrew (and /mnt/usbN/homebrew) that
// J13PS Agent finds, as cards. X enters the tile, arrows pick an app, X starts it with
// the console's launcher (psgm:play?id=<titleId>). Apps mounted by ShadowMountPlus start
// like any installed title.
(function (wh) {
  var React = wh.React, ce = React.createElement, View = wh.View, Label = wh.Label, F = wh.FontSizePS;
  var log = wh.logger('j13.shelf');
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

  var GAP = 8, ICON = 48;
  var styles = wh.StyleSheet.create({
    grid: { flexDirection: 'row', flexWrap: 'wrap' },
    card: { borderRadius: 12, borderWidth: 2, borderColor: 'transparent', padding: 8, backgroundColor: 'rgba(255,255,255,0.08)' },
    cardFocus: { borderColor: '#ffffff', backgroundColor: 'rgba(255,255,255,0.22)' },
    name: { fontSize: F.Size3XSmall },
    id: { fontSize: F.Size4XSmall, opacity: 0.6, marginTop: 2 },
    dim: { opacity: 0.6 }
  });

  function J13Shelf(props) {
    var hubVisible = props.hubVisible !== false;
    var s1 = React.useState(null), apps = s1[0], setApps = s1[1];
    var s2 = React.useState(0), top = s2[0], setTop = s2[1];
    var s3 = React.useState(null), pick = s3[0], setPick = s3[1];
    var mounted = React.useRef(true);
    var s4 = React.useState({}), art = s4[0], setArt = s4[1];
    var s5 = React.useState(false), ready = s5[0], setReady = s5[1];
    var editing = !!props.editing;

    // Icons: never in edit mode, and only once the tile has been mounted for a second.
    React.useEffect(function () {
      if (editing) { setReady(false); return; }
      var tm = setTimeout(function () { setReady(true); }, 1200);
      return function () { clearTimeout(tm); };
    }, [editing]);

    // Each app's icon0.png, copied next to the widgets by J13PS Agent (once per app).
    React.useEffect(function () {
      if (!apps || !apps.length || !hubVisible) return;
      var live = true;
      apps.forEach(function (a) {
        if (art[a.titleId]) return;
        getJSON('/api/art?title=' + a.titleId, 4000).then(function (j) {
          if (!live || !j || !j.url) return;
          setArt(function (o) { var n = {}; for (var k in o) n[k] = o[k]; n[a.titleId] = j.url; return n; });
        }, function () {});
      });
      return function () { live = false; };
    }, [apps && apps.map(function (a) { return a.titleId; }).join(','), hubVisible]);

    React.useEffect(function () {
      mounted.current = true;
      if (!hubVisible) return function () { mounted.current = false; };
      function load() {
        getJSON('/api/homebrew').then(function (d) {
          if (!mounted.current) return;
          setApps(((d && d.items) || []).sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; }));
        }, function () { if (mounted.current) setApps(false); });
      }
      load();
      var id = setInterval(load, 30000);
      return function () { mounted.current = false; clearInterval(id); };
    }, [hubVisible]);

    var W = props.width || 504, H = props.height || 328;
    var cols = (+((props.settings || {}).columns) || 2) * (W > 600 ? 2 : 1);
    var avail = H - 64 - 16;
    var rows = Math.max(1, Math.floor((avail + GAP) / (68 + GAP)));
    var cw = Math.floor((W - 32 - GAP * (cols - 1)) / cols), chh = Math.floor((avail - GAP * (rows - 1)) / rows);

    var body, range = null;
    if (apps === false) body = ce(Label, { style: styles.dim, numberOfLines: 2 }, 'Start J13PS Agent in J13PS > Settings');
    else if (!apps) body = ce(Label, { style: styles.dim }, 'Looking for apps...');
    else if (!apps.length) body = ce(Label, { style: styles.dim, numberOfLines: 2 }, 'No apps in /data/homebrew yet. Emulators and apps from the J13PS Store land there.');
    else {
      var n = apps.length, t = Math.min(top, Math.max(0, Math.ceil(n / cols) - rows));
      var first = t * cols, end = Math.min(n, first + rows * cols);
      if (n > end - first) range = (first + 1) + '-' + end + ' of ' + n;
      body = ce(View, { style: styles.grid }, apps.slice(first, end).map(function (a, j) {
        var i = first + j, row = Math.floor(i / cols), buttons = {};
        if (row === t + rows - 1 && (row + 1) * cols < n) buttons[wh.Button.Down] = function () {
          var to = Math.min(n - 1, i + cols); setTop(t + 1); setPick(apps[to].titleId); wh.playSound('move');
        };
        if (row === t && t > 0) buttons[wh.Button.Up] = function () { setTop(t - 1); setPick(apps[i - cols].titleId); wh.playSound('move'); };
        return ce(wh.Focusable, {
          key: a.titleId + a.path,
          onPress: function () {
            wh.launch('psgm:play?id=' + a.titleId).then(function (ok) { if (!ok) { wh.playSound('error'); log('launch failed ' + a.titleId); } });
          },
          buttons: buttons, autoSelect: a.titleId === pick,
          style: [styles.card, { width: cw, height: chh, marginRight: j % cols === cols - 1 ? 0 : GAP, marginBottom: GAP }],
          focusedStyle: styles.cardFocus
        }, [
          ce(View, { key: 'r', style: { flexDirection: 'row', alignItems: 'center', flex: 1 } }, [
            ce(View, { key: 'ic', style: { width: ICON, height: ICON, borderRadius: 10, marginRight: 10, backgroundColor: '#2A3A5C', alignItems: 'center', justifyContent: 'center' } },
              art[a.titleId] && ready
                ? ce(wh.Image, { source: { uri: art[a.titleId] }, style: { width: ICON, height: ICON, borderRadius: 10 } })
                : ce(Label, { style: { fontSize: F.Size4XSmall, opacity: 0.5 } }, (a.name || '?').charAt(0).toUpperCase())),
            ce(View, { key: 'tx', style: { flex: 1 } }, [
              ce(Label, { key: 'n', style: styles.name, numberOfLines: chh >= 80 ? 2 : 1 }, a.name),
              ce(Label, { key: 'i', style: styles.id, numberOfLines: 1 }, a.titleId)
            ])
          ])
        ]);
      }));
    }

    var cfg = props.config || {};
    return ce(View, { style: { width: W, height: H, padding: 16 } },
      ce(wh.Title, { iconId: cfg.iconId, badge: range || (props.active ? 'X: open' : (apps && apps.length ? apps.length + ' apps' : null)), style: { marginBottom: 8 } },
        cfg.title || 'J13 Homebrew Shelf'),
      body);
  }

  wh.register(J13Shelf);
})(globalThis.__wh);
