// J13 Now Playing - the running game (wh.useGame, from the hub bridge) with its cover,
// and the last games played on this console (kept in the widget's storage), as covers.
// Works offline: covers come from the console's own game metadata through J13PS Agent
// (/api/art copies icon0.png next to this widget, where the bridge serves it).
// X plays the selected game; Square picks the next one. No PSN needed.
(function (wh) {
  var React = wh.React, ce = React.createElement, View = wh.View, Label = wh.Label, F = wh.FontSizePS;
  var log = wh.logger('j13.nowplaying');
  var AGENT = 'http://127.0.0.1:8891';
  var KEEP = 6;

  function timeAgo(ms) {
    var min = Math.round((Date.now() - ms) / 60000);
    if (min < 1) return 'just now';
    if (min < 60) return min + ' min ago';
    var h = Math.round(min / 60);
    if (h < 48) return h + ' h ago';
    return Math.round(h / 24) + ' days ago';
  }

  // fetch with our own timeout (a dead host only fails after 60 s).
  function getJson(url, ms) {
    return new Promise(function (resolve) {
      var done = false;
      var t = setTimeout(function () { if (!done) { done = true; resolve(null); } }, ms || 3000);
      fetch(url).then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { if (!done) { done = true; clearTimeout(t); resolve(j); } })
        .catch(function () { if (!done) { done = true; clearTimeout(t); resolve(null); } });
    });
  }

  // A cover: the image only once known, outside edit mode and after the tile settled;
  // a dim square with the title's initials until then (never removed once shown).
  function Cover(p) {
    var size = p.size, show = p.url && p.ready;
    var initials = (p.name || p.titleId || '?').replace(/[^A-Za-z0-9 ]/g, '').split(' ')
      .filter(function (w) { return w; }).slice(0, 2).map(function (w) { return w.charAt(0); }).join('').toUpperCase();
    return ce(View, { style: { width: size, height: size, borderRadius: Math.round(size / 8), marginRight: p.gap || 0,
        backgroundColor: '#2A3A5C', alignItems: 'center', justifyContent: 'center',
        overflow: 'hidden' } },
      show ? ce(wh.Image, { source: { uri: p.url }, style: { width: size, height: size, borderRadius: Math.round(size / 8) } })
           : ce(Label, { style: { fontSize: size >= 120 ? F.SizeLarge : F.Size2XSmall, opacity: 0.5 } }, initials || '?'));
  }

  function J13NowPlaying(props) {
    var game = wh.useGame ? wh.useGame() : null;
    var st = React.useState([]), recent = st[0], setRecent = st[1];
    var sa = React.useState({}), art = sa[0], setArt = sa[1];
    var sr = React.useState(false), ready = sr[0], setReady = sr[1];
    var ss = React.useState(0), sel = ss[0], setSel = ss[1];
    var sl = React.useState([]), library = sl[0], setLibrary = sl[1];
    var storage = props.storage, editing = !!props.editing, hubVisible = props.hubVisible !== false;

    // History first, then installed games not in it.
    var seen = {};
    recent.forEach(function (g) { seen[g.titleId] = 1; });
    var list = recent.concat(library.filter(function (g) { return !seen[g.titleId]; }).map(function (g) {
      return { titleId: g.titleId, name: g.name || g.titleId, at: 0, installed: true };
    }));

    // Images wait until the tile has been mounted for a second, and never in edit mode.
    React.useEffect(function () {
      if (editing) { setReady(false); return; }
      var t = setTimeout(function () { setReady(true); }, 1200);
      return function () { clearTimeout(t); };
    }, [editing]);

    React.useEffect(function () {
      if (!storage) return;
      storage.get('recent', null).then(function (v) {
        if (v && v.length) setRecent(v);
        else storage.get('last', null).then(function (last) { if (last && last.titleId) setRecent([last]); });
      });
    }, []);

    // Installed games (newest first) fill the strip when the history is short.
    React.useEffect(function () {
      if (!hubVisible) return;
      var live = true;
      getJson(AGENT + '/api/games?limit=12', 4000).then(function (j) {
        if (live && j && j.items) setLibrary(j.items);
      });
      return function () { live = false; };
    }, [hubVisible]);

    // A running game goes to the front of the list.
    React.useEffect(function () {
      if (!(game && game.running && game.titleId)) return;
      var entry = { titleId: game.titleId, name: game.name || game.titleId, at: Date.now() };
      setRecent(function (old) {
        var next = [entry].concat((old || []).filter(function (g) { return g.titleId !== entry.titleId; })).slice(0, KEEP);
        if (storage) storage.set('recent', next);
        return next;
      });
      setSel(0);
    }, [game && game.titleId, game && game.running]);

    // Covers (and real names) from J13PS Agent, once per title.
    React.useEffect(function () {
      if (!hubVisible) return;
      var live = true;
      recent.forEach(function (g) {
        if (art[g.titleId]) return;
        getJson(AGENT + '/api/art?title=' + g.titleId, 4000).then(function (j) {
          if (!live || !j || !j.url) return;
          setArt(function (a) { var n = {}; for (var k in a) n[k] = a[k]; n[g.titleId] = j; return n; });
        });
      });
      return function () { live = false; };
    }, [list.slice(0, 11).map(function (g) { return g.titleId; }).join(','), hubVisible]);

    var running = game && game.running;
    var pick = list[Math.min(sel, Math.max(0, list.length - 1))] || null;

    wh.onPressed(wh.Button.Cross, function () {
      if (running || !pick) return false;
      wh.playSound && wh.playSound('enter');
      wh.launch('psgm:play?id=' + pick.titleId).then(function (ok) { if (!ok) log('launch refused ' + pick.titleId); });
    });
    wh.onPressed(wh.Button.Square, function () {
      if (list.length < 2) return false;
      wh.playSound && wh.playSound('move');
      setSel((sel + 1) % list.length);
    });

    var cfg = props.config || {};
    var w = props.width || 504, h = props.height || 328;
    var big = h >= 300, full = h >= 480;
    var cover = full ? 184 : big ? 128 : 104;
    var thumb = full ? 80 : 64;
    var nameOf = function (g) { return (art[g.titleId] && art[g.titleId].name) || g.name || g.titleId; };

    var status, title, hint = '';
    if (!wh.useGame) { title = 'Needs a newer Welcome Hub Bridge'; status = ''; }
    else if (running) { title = nameOf({ titleId: game.titleId, name: game.name }); status = 'Playing now'; }
    else if (pick) { title = nameOf(pick); status = pick.installed ? 'In your library' : sel === 0 ? 'Last played ' + timeAgo(pick.at) : 'Played ' + timeAgo(pick.at); hint = props.focused ? (list.length > 1 ? 'X play   Square next' : 'X play') : ''; }
    else { title = 'No game yet'; status = 'Play a game and it shows up here'; }
    var heroId = running ? game.titleId : pick && pick.titleId;
    var heroArt = heroId && art[heroId];

    var hero = ce(View, { style: { flexDirection: 'row', alignItems: 'center', marginTop: 10 } },
      ce(Cover, { size: cover, url: heroArt && heroArt.url, ready: ready, name: title, titleId: heroId, gap: 16 }),
      ce(View, { style: { flex: 1 } },
        ce(Label, { style: running ? { fontSize: F.Size3XSmall, color: '#4ADE80' } : { fontSize: F.Size4XSmall, opacity: 0.6 } }, status),
        ce(Label, { style: { fontSize: big ? F.SizeSmall : F.Size2XSmall, marginTop: 4 }, numberOfLines: big ? 3 : 2 }, title),
        heroId ? ce(Label, { style: { fontSize: F.Size4XSmall, opacity: 0.5, marginTop: 4 } }, heroId) : null,
        hint ? ce(Label, { style: { fontSize: F.Size4XSmall, opacity: 0.7, marginTop: 8 } }, hint) : null));

    var perRow = 5, rowsN = full ? 2 : 1;
    var others = list.filter(function (g) { return g.titleId !== heroId; }).slice(0, perRow * rowsN);
    var hasRecent = others.some(function (g) { return !g.installed; });
    var rowsOf = [];
    for (var r = 0; r * perRow < others.length; r++) rowsOf.push(others.slice(r * perRow, r * perRow + perRow));
    var strip = big && others.length ? ce(View, { style: { marginTop: 14 } },
      ce(Label, { style: { fontSize: F.Size4XSmall, opacity: 0.6, marginBottom: 6 } }, hasRecent ? 'Recently played and your games' : 'Your games'),
      rowsOf.map(function (row, ri) {
        return ce(View, { key: 'r' + ri, style: { flexDirection: 'row', marginBottom: 10 } }, row.map(function (g) {
          return ce(Cover, { key: g.titleId, size: thumb, url: art[g.titleId] && art[g.titleId].url, ready: ready,
            name: nameOf(g), titleId: g.titleId, gap: 10 });
        }));
      })) : null;

    return ce(View, { style: { width: w, height: h, padding: 16 } },
      ce(wh.Title, running ? { iconId: cfg.iconId || 'game', badge: 'LIVE' } : { iconId: cfg.iconId || 'game' }, cfg.title || 'J13 Now Playing'),
      hero, strip);
  }

  wh.register(J13NowPlaying);
})(globalThis.__wh);
