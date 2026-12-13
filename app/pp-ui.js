// PP counter window: shows what the main process sends.
// In song select: what the map is worth (scale by accuracy); while playing: the run.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => n.toLocaleString('en-US');
  window.trainer.onPp((p) => {
    $('card').classList.toggle('sel', p.mode === 'map');
    p.scale.forEach((v, i) => ($('s' + i).textContent = v ? fmt(v) : '–'));
    const max = Math.max(p.scale[3], p.fc, p.now);
    const at = (v) => (max ? Math.min(100, (100 * v) / max) + '%' : '0');
    $('h100').textContent = p.h100;
    $('h50').textContent = p.h50;
    $('miss').textContent = p.miss;
    $('now').textContent = fmt(p.now);
    $('fc').textContent = fmt(p.fc);
    $('fcBox').style.visibility = !p.result && p.fc > p.now ? 'visible' : 'hidden';
    $('fill').style.width = at(p.now);
    $('mark').style.left = at(p.fc);
    $('mark').style.display = !p.result && p.fc > p.now ? '' : 'none';
    $('max').textContent = fmt(max);
    $('totalRow').style.display = p.total ? '' : 'none';
    $('total').textContent = fmt(p.total) + 'pp';
    $('gain').textContent = p.gain ? (p.gain > 0 ? '+' : '−') + fmt(Math.abs(p.gain)) : '';
    $('gain').className = p.gain < 0 ? 'down' : '';
  });
})();
