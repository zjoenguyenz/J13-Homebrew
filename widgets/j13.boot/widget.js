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
    chip: { borderRadius: 16, borderWidth: 2, borderColor: 'transparent', paddingLeft: 16, paddingRight: 16, paddingTop: 6, paddingBottom: 6,
      minHeight: 44, justifyContent: 'center', marginRight: 8, marginBottom: 8, backgroundColor: 'rgba(255,255,255,0.10)' },
    note: { fontSize: F.Size4XSmall },
    chipFocus: { borderColor: '#ffffff', backgroundColor: 'rgba(255,255,255,0.22)' },
    small: { fontSize: F.Size3XSmall },
    dim: { opacity: 0.6 }
  });

  function J13Boot(props) {
    var tall = (props.height || 152) >= 300;
    var hubVisible = props.hubVisible !== false;
    var s1 = React.useState(null), profiles = s1[0], setProfiles = s1[1];
    var s2 = React.useState(''), status = s2[0], setStatus = s2[1];
    var s3 = React.useState(false), busy = s3[0], setBusy = s3[1];
    var s4 = React.useState(null), summary = s4[0], setSummary = s4[1];
    var s5 = React.useState([]), runningNames = s5[0], setRunningNames = s5[1];
    var mounted = React.useRef(true);

    function refresh() {
      Promise.all([
        call('/api/running').then(function (d) { return (d && d.items) || []; }, function () { return null; }),
        call('/api/safe-boot').then(function (d) { return d; }, function () { return null; })
      ]).then(function (r) {
        if (!mounted.current || !r[0]) return;
        var boot = r[1];
        var line = r[0].length + ' payload' + (r[0].length === 1 ? '' : 's') + ' running';
        if (boot && boot.safeMode) line = 'SAFE MODE - ' + line;
        else if (boot && boot.enabled) line = 'J13 boot ' + boot.phase + ' - ' + line;
        setSummary(line);
        // "repo/ftpsrv-drakmor@d84ef751" -> "ftpsrv-drakmor"
        setRunningNames(r[0].map(function (p) { return String(p.file || p.name).replace(/^(local|repo)\//, '').replace(/@.*$/, '').replace(/\.(elf|bin)$/i, ''); })
          .filter(function (n, i, a) { return a.indexOf(n) === i; }).sort());
      });
    }

    React.useEffect(function () {
      mounted.current = true;
      if (!hubVisible) return function () { mounted.current = false; };
      // j13-boot is J13 boot's own list (the part after elfldr): not a set to run by hand.
      call('/api/profiles').then(function (d) {
        if (mounted.current) setProfiles(((d && d.items) || []).filter(function (p) { return p.id !== 'j13-boot'; }));
      }, function () { if (mounted.current) setProfiles(false); });
      refresh();
      var id = setInterval(refresh, 15000);
      return function () { mounted.current = false; clearInterval(id); };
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
        setTimeout(refresh, 2000);
      }, function (e) {
        if (!mounted.current) return;
        setBusy(false); setStatus(e.message); wh.playSound('error'); log('run failed: ' + e.message);
      });
    }

    var all = [{ id: 'autoload', name: 'Autoload list', note: 'everything at boot' }].concat((profiles || []).map(function (p) {
      return { id: p.id, name: p.name, note: p.payloads + ' payload' + (p.payloads === 1 ? '' : 's') };
    }));
    var body;
    if (profiles === false) body = ce(Label, { style: styles.dim, numberOfLines: 2 }, 'Start J13PS Agent in J13PS > Settings');
    else body = ce(View, { style: styles.chips }, all.map(function (p) {
      return ce(wh.Focusable, { key: p.id, onPress: function () { run(p); }, style: styles.chip, focusedStyle: styles.chipFocus },
        ce(Label, { style: styles.small, numberOfLines: 1 }, p.name),
        tall ? ce(Label, { style: [styles.note, styles.dim], numberOfLines: 1 }, p.note) : null);
    }));

    var cfg = props.config || {};
    var line = status || summary;
    return ce(View, { style: { width: props.width || 504, height: props.height || 152, padding: 16 } },
      ce(wh.Title, { iconId: cfg.iconId, badge: busy ? 'Loading...' : (props.active ? 'X: start' : null), style: { marginBottom: 4 } }, cfg.title || 'J13 Quick Start'),
      body,
      line ? ce(Label, { style: [styles.small, status ? null : styles.dim, { marginTop: 4 }], numberOfLines: 1 }, line) : null,
      tall && runningNames.length ? ce(View, { style: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 10 } },
        runningNames.slice(0, (props.height || 152) >= 480 ? 16 : 8).map(function (n) {
          return ce(View, { key: n, style: { width: 232, flexDirection: 'row', alignItems: 'center', marginBottom: 8 } },
            ce(View, { style: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#4ADE80', marginRight: 10 } }),
            ce(Label, { style: { fontSize: F.Size3XSmall }, numberOfLines: 1 }, n));
        })) : null);
  }

  wh.register(J13Boot);
})(globalThis.__wh);
