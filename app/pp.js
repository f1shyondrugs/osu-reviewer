// PP counter: the running play comes from tosu, the total from the player's osu! profile.
// tosu only knows the total from the moment of signing in, so it is re-read after every play.
'use strict';

const num = (v) => (typeof v === 'number' && isFinite(v) && v > 0 ? v : 0);

class PpTracker {
  // fetchTotal(userId) -> Promise<number|null>; delays: when to re-read after a play (ms)
  constructor(opts) {
    this.fetchTotal = (opts && opts.fetchTotal) || (() => Promise.resolve(null));
    this.delays = (opts && opts.delays) || [8000, 40000];
    this.userId = 0;
    this.state = '';
    this.web = null; // newest total from the profile page
    this.base = null; // first one: the session gain counts from here
    this.timers = [];
  }

  refresh() {
    const id = this.userId;
    if (!id) return Promise.resolve();
    return this.fetchTotal(id).then((pp) => {
      if (!num(pp) || id !== this.userId) return;
      this.web = pp;
      if (this.base === null) this.base = pp;
    }, () => {});
  }

  // one tosu /json/v2 message -> what the counter shows
  update(j) {
    const state = String((j.state && j.state.name) || '');
    const profile = j.profile || {};
    const id = profile.id > 1 ? profile.id : 0; // 0/1: not signed in
    if (id !== this.userId) {
      this.userId = id;
      this.web = this.base = null;
      this.refresh();
    }
    if (state !== this.state) {
      if (state === 'resultScreen' && this.state === 'play') {
        this.timers.forEach(clearTimeout);
        this.timers = this.delays.map((ms) => setTimeout(() => this.refresh(), ms));
      }
      this.state = state;
    }
    const play = state === 'resultScreen' ? j.resultsScreen : state === 'play' ? j.play : null;
    const pp = (play && play.pp) || {};
    const total = this.web || (id ? num(profile.pp) : 0);
    return {
      active: !!play,
      result: state === 'resultScreen',
      now: Math.round(num(pp.current)),
      fc: Math.round(num(pp.fc)),
      total: Math.round(total),
      gain: this.web && this.base ? Math.round(this.web - this.base) : 0,
    };
  }
}

module.exports = { PpTracker };
