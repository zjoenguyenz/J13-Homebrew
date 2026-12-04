// J13 Payloads - the payloads in the payload folder, from J13PS Agent (port 8891).
// X enters the tile; on a payload X loads it, or stops it when it is running (with a
// confirmation); Square turns autoload on or off for it. Only payloads can be stopped:
// the agent refuses anything else.
(function (wh) {
  var React = wh.React, ce = React.createElement, View = wh.View, Label = wh.Label, F = wh.FontSizePS;
  var log = wh.logger('j13.payloads');
  var AGENT = 'http://127.0.0.1:8891';

  // fetch with our own timeout (an unanswered request takes 60 s otherwise).
  function call(path, opts, ms) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var t = setTimeout(function () { if (!done) { done = true; reject(new Error('J13PS Agent is not answering')); } }, ms || 4000);
      fetch(AGENT + path, opts || {}).then(function (r) {
        var ok = r.ok;
        return r.text().then(function (text) {
          if (done) return;
          done = true; clearTimeout(t);
          var data = null;
          try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
          if (!ok) reject(new Error((data && data.error) || ('HTTP ' + r.status))); else resolve(data);
        });
      }, function (e) { if (!done) { done = true; clearTimeout(t); reject(e); } });
    });
  }

  // autoload.txt: one file name per line, "!ms" waits, "#" comments, "@" directives.
  function autoloadOrder(text) {
    var out = [];
    String(text || '').split('\n').forEach(function (line) {
      var l = line.replace(/\r$/, '').trim();
      if (l && '#!@'.indexOf(l.charAt(0)) < 0) out.push(l);
    });
    return out;
  }
  function setAutoload(text, name, on) {
    var lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    var i, idx = -1;
    for (i = 0; i < lines.length; i++) if (lines[i].trim() === name) { idx = i; break; }
    if (on && idx < 0) {
      while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
      lines.push('!1000'); lines.push(name);
    } else if (!on && idx >= 0) {
      var from = (idx > 0 && lines[idx - 1].trim().charAt(0) === '!') ? idx - 1 : idx;
      lines.splice(from, idx - from + 1);
    }
    var joined = lines.join('\n');
    return joined && joined.charAt(joined.length - 1) !== '\n' ? joined + '\n' : joined;
  }

  var styles = wh.StyleSheet.create({
    row: { flexDirection: 'row', alignItems: 'center', borderRadius: 10, paddingLeft: 8, paddingRight: 8,
      borderWidth: 2, borderColor: 'transparent' },
    rowFocus: { borderColor: '#ffffff', backgroundColor: 'rgba(255,255,255,0.16)' },
    dot: { width: 10, height: 10, borderRadius: 5, marginRight: 10 },
    name: { flex: 1 },
    small: { fontSize: F.Size3XSmall },
    dim: { opacity: 0.6 }
  });

  function Row(props) {
    var p = props.item;
    return ce(wh.Focusable, {
      onPress: props.onPress,
      buttons: props.buttons,
      autoSelect: props.autoSelect,
      style: [styles.row, { height: props.height }],
      focusedStyle: styles.rowFocus
    }, [
      ce(View, { key: 'd', style: [styles.dot, { backgroundColor: p.running ? '#22c55e' : 'rgba(255,255,255,0.25)' }] }),
      ce(Label, { key: 'n', style: [styles.name, props.compact ? styles.small : null], numberOfLines: 1 }, p.name),
      ce(Label, { key: 'a', style: [styles.small, styles.dim] },
        (p.autoload ? '#' + p.autoload : '') + (p.running ? (p.autoload ? '  ' : '') + 'running' : ''))
    ]);
  }

  function J13Payloads(props) {
    var settings = props.settings || {};
    var hubVisible = props.hubVisible !== false;
    var s1 = React.useState(null), items = s1[0], setItems = s1[1];
    var s2 = React.useState(null), err = s2[0], setErr = s2[1];
    var s3 = React.useState(''), autoloadText = s3[0], setAutoloadText = s3[1];
    var s4 = React.useState(null), confirm = s4[0], setConfirm = s4[1];
    var s5 = React.useState(0), top = s5[0], setTop = s5[1];
    var s6 = React.useState(null), pick = s6[0], setPick = s6[1];
    var s7 = React.useState(''), status = s7[0], setStatus = s7[1];
    var mounted = React.useRef(true);

    function load() {
      return Promise.all([call('/api/payloads'), call('/api/running'), call('/api/autoload')]).then(function (res) {
        if (!mounted.current) return;
        var files = (res[0] && res[0].items) || [], running = (res[1] && res[1].items) || [];
        var order = autoloadOrder(res[2]);
        var byFile = {};
        running.forEach(function (r) { byFile[r.file] = r; });
        setAutoloadText(typeof res[2] === 'string' ? res[2] : '');
        setItems(files.map(function (f) {
          var proc = byFile[f.name];
          return { name: f.name, autoload: order.indexOf(f.name) + 1, running: !!proc, pid: proc ? proc.pid : 0 };
        }));
        setErr(null);
      }, function (e) { if (mounted.current) setErr(e.message || 'error'); });
    }

    React.useEffect(function () {
      mounted.current = true;
      if (!hubVisible) return function () { mounted.current = false; };
      load();
      var id = setInterval(load, 5000);
      return function () { mounted.current = false; clearInterval(id); };
    }, [hubVisible]);

    function act(item) {
      if (item.running) {
        if (settings.confirmStop !== false) { setConfirm(item); return; }
        stop(item);
        return;
      }
      setStatus('Loading ' + item.name + '...');
      call('/api/load?name=' + encodeURIComponent(item.name), { method: 'POST' }, 15000).then(function () {
        wh.playSound('positive'); setStatus(item.name + ' loaded'); setTimeout(load, 1200);
      }, function (e) { wh.playSound('error'); setStatus(e.message); log('load failed: ' + e.message); });
    }
    function stop(item) {
      call('/api/stop?pid=' + item.pid, { method: 'POST' }).then(function () {
        setStatus(item.name + ' stopped'); load();
      }, function (e) { wh.playSound('error'); setStatus(e.message); });
    }
    function toggleAutoload(item) {
      var text = setAutoload(autoloadText, item.name, !item.autoload);
      call('/api/autoload', { method: 'PUT', body: text, headers: { 'Content-Type': 'text/plain' } }).then(function () {
        wh.playSound(item.autoload ? 'switchOff' : 'switchOn');
        setStatus(item.autoload ? item.name + ': not at boot' : item.name + ': loads at boot'); load();
      }, function (e) { setStatus(e.message); });
    }

    var W = props.width || 504, H = props.height || 328;
    var compact = H < 300;
    var ROW_H = compact ? 30 : 40;
    var rowsFit = Math.max(1, Math.floor((H - 32 - 48 - 30) / ROW_H));

    var list = (items || []).slice();
    var order = settings.order || 'autoload';
    list.sort(function (a, b) {
      if (order === 'running' && a.running !== b.running) return a.running ? -1 : 1;
      if (order === 'autoload' && (a.autoload > 0) !== (b.autoload > 0)) return a.autoload > 0 ? -1 : 1;
      if (order === 'autoload' && a.autoload && b.autoload) return a.autoload - b.autoload;
      return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1;
    });
    var running = list.filter(function (p) { return p.running; }).length;

    var body;
    if (err && !items) body = ce(Label, { style: styles.dim, numberOfLines: 2 }, 'Start J13PS Agent in J13PS > Settings');
    else if (!items) body = ce(Label, { style: styles.dim }, 'Loading...');
    else if (!list.length) body = ce(Label, { style: styles.dim, numberOfLines: 2 }, 'No payloads yet. Get some in the J13PS Store.');
    else {
      var t = Math.min(top, Math.max(0, list.length - rowsFit));
      var shown = list.slice(t, t + rowsFit);
      body = ce(View, null, shown.map(function (p, j) {
        var i = t + j, buttons = {};
        buttons[wh.Button.Square] = function () { toggleAutoload(p); };
        if (j === shown.length - 1 && i < list.length - 1) buttons[wh.Button.Down] = function () { setTop(t + 1); setPick(list[i + 1].name); wh.playSound('move'); };
        if (j === 0 && t > 0) buttons[wh.Button.Up] = function () { setTop(t - 1); setPick(list[i - 1].name); wh.playSound('move'); };
        return ce(Row, { key: p.name, item: p, height: ROW_H, compact: compact, buttons: buttons,
          autoSelect: p.name === pick, onPress: function () { act(p); } });
      }));
    }

    var cfg = props.config || {};
    var badge = items ? (props.active ? 'X: load/stop  Square: boot' : running + ' running') : null;
    return ce(View, { style: { width: W, height: H, padding: 16 } },
      ce(wh.Title, { iconId: cfg.iconId, badge: badge, style: { marginBottom: 8 } }, cfg.title || 'J13 Payloads'),
      body,
      ce(Label, { style: [styles.small, styles.dim, { position: 'absolute', left: 16, bottom: 12, right: 16 }], numberOfLines: 1 },
        status || (items && list.length > rowsFit ? (Math.min(top, list.length - rowsFit) + 1) + '-' + Math.min(list.length, top + rowsFit) + ' of ' + list.length : '')),
      confirm && wh.AlertDialogPS ? ce(wh.AlertDialogPS, {
        title: 'Stop ' + confirm.name + '?',
        buttons: {
          positive: { text: 'Stop', onPress: function () { var c = confirm; setConfirm(null); stop(c); } },
          negative: { text: 'Cancel', onPress: function () { setConfirm(null); } }
        },
        onRequestClose: function () { setConfirm(null); }
      }, ce(wh.Text, null, 'The payload ends now. It loads again at the next boot if it is in autoload.')) : null);
  }

  wh.register(J13Payloads);
})(globalThis.__wh);
