(function () {
  'use strict';

  var el = function (id) { return document.getElementById(id); };
  var panel = el('panel');
  var log = el('log');
  var MAX_LINES = 200;
  var lastHex = null;

  // Frame times are shown in Singapore time. Fixed +08:00 rather than the
  // browser's locale, so a panel opened from another machine still lines up
  // with the terminal on the bench. SGT has no daylight saving.
  var TZ_OFFSET_MS = 8 * 60 * 60 * 1000;

  function stampOf(ts) {
    return new Date(ts + TZ_OFFSET_MS).toISOString().slice(11, 23);
  }

  var LABELS = {
    NO_DATA: 'No data from scale',
    IDLE: 'Ready \u2014 scale empty',
    CAPTURING: 'Capturing weight',
    CAPTURED: 'Weight captured',
    ERROR: 'Scale error',
  };

  function fmt(value, decimals) {
    if (value === null || value === undefined) return '--';
    return Number(value).toFixed(decimals);
  }

  function render(d) {
    panel.setAttribute('data-state', d.state);

    el('value').textContent = d.state === 'NO_DATA' ? '--' : fmt(d.weight, d.decimals);
    el('unit').textContent = d.state === 'NO_DATA' ? '' : (d.unit || '');
    el('status').textContent = d.errorReason || LABELS[d.state] || d.state;

    var pct = d.state === 'CAPTURED' ? 100
      : d.state === 'CAPTURING' ? Math.round((d.holdElapsedMs / d.holdMs) * 100)
      : 0;
    el('hold-fill').style.width = pct + '%';

    el('captured').textContent = d.captured === null ? '--' : fmt(d.captured, d.decimals) + ' ' + (d.unit || '');
    el('motion').textContent = d.state === 'NO_DATA' ? '--' : (d.stable ? 'stable' : 'in motion');
    el('mode').textContent = d.state === 'NO_DATA' ? '--' : (d.net ? 'net' : 'gross') + (d.expandX10 ? ' \u00d710' : '');
    el('count').textContent = d.captureCount;

    var link = el('link');
    link.className = 'link ' + (d.link.connected ? 'up' : 'down');
    el('link-msg').textContent = d.link.message;

    var s = d.stats || {};
    el('counters').textContent = (s.frames || 0) + ' frames \u00b7 ' + (s.resyncs || 0) + ' resync \u00b7 ' + (s.invalid || 0) + ' invalid';

    if (d.frame && d.frame.hex !== lastHex) {
      lastHex = d.frame.hex;
      appendLine(d);
    }
  }

  function appendLine(d) {
    var atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 24;
    var li = document.createElement('li');
    var stamp = stampOf(d.ts);

    if (!d.frame.valid) {
      li.className = 'bad';
      li.textContent = stamp + '  ' + d.frame.hex + '   [' + d.frame.reason + ']';
    } else {
      li.appendChild(document.createTextNode(stamp + '  ' + d.frame.hex + '   '));
      var w = document.createElement('span');
      w.className = 'w';
      w.textContent = fmt(d.weight, d.decimals) + ' ' + (d.unit || '');
      li.appendChild(w);
      li.appendChild(document.createTextNode(d.stable ? '  stable' : '  motion'));
    }

    log.appendChild(li);
    while (log.childElementCount > MAX_LINES) log.removeChild(log.firstChild);
    if (atBottom) log.scrollTop = log.scrollHeight;
  }

  if (window.__INITIAL__) render(window.__INITIAL__);

  var es = new EventSource('/events');
  es.onmessage = function (e) { render(JSON.parse(e.data)); };
  es.onerror = function () {
    var link = el('link');
    link.className = 'link down';
    el('link-msg').textContent = 'server unreachable';
  };
})();
