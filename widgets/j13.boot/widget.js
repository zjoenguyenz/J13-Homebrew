// J13 Quick Start - runs a boot profile through J13PS Agent: the payloads load in order,
// with the waits written in the profile. "Autoload list" runs autoload.txt now; the other
// chips are profiles from /data/j13ps-hb/profiles/ (made in the J13PS app).
(function (wh) {
  var React = wh.React, ce = React.createElement, View = wh.View, Label = wh.Label, F = wh.FontSizePS;
  var log = wh.logger('j13.boot');
  var AGENT = 'http://127.0.0.1:8891';

  function call(path, opts, ms) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var t = setTimeout(function () { if (!done) { done = true; reject(new Error('J13PS Agent is not answering')); } }, ms || 4000);
      fetch(AGENT + path, opts || {}).then(function (r) {
        var ok = r.ok;
        return r.json().then(function (data) {
          if (done) return;
          done = true; clearTimeout(t);
          if (!ok) reject(new Error((data && data.error) || ('HTTP ' + r.status))); else resolve(data);
        });
      }, function (e) { if (!done) { done = true; clearTimeout(t); reject(e); } });
    });
  }

  var styles = wh.StyleSheet.create({
    chips: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 4 },
    chip: { borderRadius: 22, borderWidth: 2, borderColor: 'transparent', paddingLeft: 14, paddingRight: 14,
      height: 40, justifyContent: 'center', marginRight: 8, marginBottom: 8, backgroundColor: 'rgba(255,255,255,0.08)' },
    chipFocus: { borderColor: '#ffffff', backgroundColor: 'rgba(255,255,255,0.22)' },
    small: { fontSize: F.Size3XSmall },
    dim: { opacity: 0.6 }
  });

  function J13Boot(props) {
    var hubVisible = props.hubVisible !== false;
    var s1 = React.useState(null), profiles = s1[0], setProfiles = s1[1];
    var s2 = React.useState(''), status = s2[0], setStatus = s2[1];
    var s3 = React.useState(false), busy = s3[0], setBusy = s3[1];
    var mounted = React.useRef(true);

    React.useEffect(function () {
      mounted.current = true;
      if (!hubVisible) return function () { mounted.current = false; };
      call('/api/profiles').then(function (d) { if (mounted.current) setProfiles((d && d.items) || []); },
        function () { if (mounted.current) setProfiles(false); });
      return function () { mounted.current = false; };
    }, [hubVisible]);

    function run(p) {
      if (busy) return;
      setBusy(true);
      setStatus('Starting ' + p.name + '...');
      call('/api/boot?profile=' + encodeURIComponent(p.id), { method: 'POST' }, 55000).then(function (d) {
        if (!mounted.current) return;
        setBusy(false);
        var bad = (d.results || []).filter(function (r) { return !r.ok; }).map(function (r) { return r.name; });
        setStatus(d.loaded + ' loaded' + (bad.length ? ', failed: ' + bad.join(', ') : ''));
        wh.playSound(bad.length ? 'error' : 'positive');
        wh.notify(p.name + ': ' + d.loaded + ' payload(s) loaded' + (bad.length ? '\n' + bad.length + ' failed' : ''));
      }, function (e) {
        if (!mounted.current) return;
        setBusy(false); setStatus(e.message); wh.playSound('error'); log('run failed: ' + e.message);
      });
    }

    var all = [{ id: 'autoload', name: 'Autoload list' }].concat(profiles || []);
    var body;
    if (profiles === false) body = ce(Label, { style: styles.dim, numberOfLines: 2 }, 'Start J13PS Agent in J13PS > Settings');
    else body = ce(View, { style: styles.chips }, all.map(function (p) {
      return ce(wh.Focusable, { key: p.id, onPress: function () { run(p); }, style: styles.chip, focusedStyle: styles.chipFocus },
        ce(Label, { style: styles.small, numberOfLines: 1 }, p.name));
    }));

    var cfg = props.config || {};
    return ce(View, { style: { width: props.width || 504, height: props.height || 152, padding: 16 } },
      ce(wh.Title, { iconId: cfg.iconId, badge: busy ? 'Loading...' : (props.active ? 'X: start' : null), style: { marginBottom: 4 } }, cfg.title || 'J13 Quick Start'),
      body,
      status ? ce(Label, { style: [styles.small, styles.dim], numberOfLines: 1 }, status) : null);
  }

  wh.register(J13Boot);
})(globalThis.__wh);
