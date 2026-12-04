// J13 Now Playing - the running game (wh.useGame, from the hub bridge) and the last game
// played on this console, kept in the widget's storage. In the Control Center it shows
// what is running during play. X starts the last game when none is running.
(function (wh) {
  var React = wh.React, ce = React.createElement, View = wh.View, Label = wh.Label, F = wh.FontSizePS;

  function timeAgo(ms) {
    var min = Math.round((Date.now() - ms) / 60000);
    if (min < 1) return 'just now';
    if (min < 60) return min + ' min ago';
    var h = Math.round(min / 60);
    if (h < 48) return h + ' h ago';
    return Math.round(h / 24) + ' days ago';
  }

  function J13NowPlaying(props) {
    var game = wh.useGame ? wh.useGame() : null;
    var s = React.useState(null), last = s[0], setLast = s[1];
    var storage = props.storage;

    React.useEffect(function () {
      if (storage) storage.get('last', null).then(function (v) { setLast(v); });
    }, []);
    React.useEffect(function () {
      if (game && game.running && game.titleId && storage) {
        var entry = { titleId: game.titleId, name: game.name || game.titleId, at: Date.now() };
        if (!last || last.titleId !== entry.titleId) { setLast(entry); storage.set('last', entry); }
      }
    }, [game && game.titleId, game && game.running]);

    wh.onPressed(wh.Button.Cross, function () {
      if (game && game.running) return false;
      if (last && last.titleId) wh.launch('psgm:play?id=' + last.titleId);
      else return false;
    });

    var cfg = props.config || {};
    var line1, line2;
    if (!wh.useGame) { line1 = 'Needs a newer Welcome Hub Bridge'; line2 = ''; }
    else if (game && game.running) { line1 = game.name || game.titleId; line2 = 'Playing now  ' + game.titleId; }
    else if (last) { line1 = last.name; line2 = 'Last played ' + timeAgo(last.at) + (props.focused ? '  X: play' : ''); }
    else { line1 = 'No game running'; line2 = 'Your last game shows up here'; }
    return ce(View, { style: { width: props.width || 504, height: props.height || 152, padding: 16 } },
      ce(wh.Title, { iconId: cfg.iconId, style: { marginBottom: 6 } }, cfg.title || 'J13 Now Playing'),
      ce(Label, { style: { fontSize: F.SizeXSmall }, numberOfLines: 1 }, line1),
      ce(Label, { style: { fontSize: F.Size3XSmall, opacity: 0.6 }, numberOfLines: 1 }, line2));
  }

  wh.register(J13NowPlaying);
})(globalThis.__wh);
