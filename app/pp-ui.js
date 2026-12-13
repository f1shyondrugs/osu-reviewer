// PP counter window: shows what the main process sends.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => n.toLocaleString('en-US');
  window.trainer.onPp((p) => {
    $('now').textContent = fmt(p.now);
    $('fc').textContent = fmt(p.fc);
    $('fcBox').style.visibility = !p.result && p.fc > p.now ? 'visible' : 'hidden';
    $('total').textContent = p.total ? fmt(p.total) + 'pp' : '–';
    $('gain').textContent = p.gain ? (p.gain > 0 ? '+' : '−') + fmt(Math.abs(p.gain)) : '';
    $('gain').className = p.gain < 0 ? 'down' : '';
  });
})();
