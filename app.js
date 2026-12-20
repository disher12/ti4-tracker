// TI4 game night tracker — shared state lives in the artifact database:
//   games/current        draft offers, round, speaker, laws
//   players/<name>       one document per player (faction, color, techs, counters…)
// Without the database (opened as a file, or signed out) it keeps everything on this device.
{
  const $ = s => document.querySelector(s);
  const main = $('#main');
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pid = n => (n || '').toLowerCase();
  const COLOR_NAMES = { g: 'Biotic', b: 'Propulsion', y: 'Cybernetic', r: 'Warfare', u: 'Unit upgrades', x: 'Special' };
  const VIEWS = ['draft', 'board', 'table', 'techs', 'game'];

  // ---------- state ----------
  let G = null;            // game doc
  let P = {};              // player docs by id
  let mode = 'connecting'; // connecting | db | local
  let readOnly = false, slow = false;
  let db = null;
  let me = null;
  try { me = localStorage.getItem('ti4-me'); } catch { }
  let view = 'board', viewing = null, techFilter = 'all', ownedOnly = false;
  const unlocked = {};      // players whose board this viewer chose to edit
  const armed = {};         // two-tap confirmations
  const openDetails = new Set();

  const blankPlayer = name => ({ name, faction: null, color: null, techs: [], vp: 0, tg: 0, comm: 0, tac: 3, flt: 3, str: 2, secrets: 0, agent: 'ready', commander: 'locked', hero: 'locked', relics: [], notes: '', proms: '' });
  const player = id => ({ ...blankPlayer(TI.PLAYERS.find(n => pid(n) === id) || id), ...(P[id] || {}) });

  // ---------- storage ----------
  const LS = 'ti4-local-v1';
  function loadLocal() {
    try { const s = JSON.parse(localStorage.getItem(LS) || '{}'); G = s.game || null; P = s.players || {}; } catch { G = null; P = {}; }
  }
  function saveLocal() { try { localStorage.setItem(LS, JSON.stringify({ game: G, players: P })); } catch { } }

  const queue = {};
  function write(path, obj) {
    if (mode !== 'db') { saveLocal(); return; }
    queue[path] = (queue[path] || Promise.resolve()).then(() => obj === null ? db.doc(path).delete() : db.doc(path).set(obj)).catch(e => {
      if (e && e.code === 'invalid_argument') { readOnly = true; render(); toast('Saving is blocked for your account'); }
      else toast('Could not save — check your connection');
    });
  }
  function savePlayer(id, patch) {
    if (readOnly) return toast('View only — ask Chad for edit access');
    P[id] = { ...player(id), ...patch };
    render();
    write('players/' + id, P[id]);
  }
  function saveGame(patch) {
    if (readOnly) return toast('View only — ask Chad for edit access');
    G = { ...(G || {}), ...patch };
    render();
    write('games/current', G);
  }

  async function connect() {
    let d = null;
    try { d = window.claude && window.claude.use ? await window.claude.use('db') : null; } catch { d = null; }
    if (!d) { mode = 'local'; loadLocal(); render(); return; }
    db = d; mode = 'db';
    const t = setTimeout(() => { slow = true; render(); }, 10000);
    const fail = () => { clearTimeout(t); slow = true; render(); };
    db.doc('games/current').onSnapshot(s => {
      if (!s.metadata.fromCache) { clearTimeout(t); slow = false; }
      G = s.exists ? JSON.parse(JSON.stringify(s.data())) : null;
      render();
    }, fail);
    db.collection('players').onSnapshot(qs => {
      if (!qs.metadata.fromCache) { clearTimeout(t); slow = false; }
      P = {};
      qs.docs.forEach(d => { P[d.id] = JSON.parse(JSON.stringify(d.data())); });
      render();
    }, fail);
  }

  // ---------- helpers ----------
  const colorHex = id => (TI.COLORS.find(c => c.id === id) || {}).hex || '#6c6385';
  const colorName = id => (TI.COLORS.find(c => c.id === id) || {}).n || '';
  const GLY = [
    '<circle cx="50" cy="50" r="31"/>',
    '<polygon points="50,18 80,70 20,70"/>',
    '<polygon points="50,15 82,50 50,85 18,50"/>',
    '<ellipse cx="50" cy="50" rx="36" ry="14" transform="rotate(-25 50 50)"/><circle cx="50" cy="50" r="18"/>',
    '<polygon points="50,16 79,66 21,66"/><polygon points="50,84 21,34 79,34"/>',
    '<path d="M50 14V86M14 50H86"/><circle cx="50" cy="50" r="24"/>',
  ];
  function emblem(fid, ring) {
    const f = TI.byId[fid];
    if (!f) return `<svg class="emb" viewBox="0 0 100 100" aria-hidden="true"><polygon points="50,3 91,26.5 91,73.5 50,97 9,73.5 9,26.5" fill="#241a3d" stroke="#5b4b8a" stroke-width="3" stroke-dasharray="6 5"/><text x="50" y="62" text-anchor="middle" font-size="34" fill="#8f82b8" font-family="Saira Semi Condensed,sans-serif">?</text></svg>`;
    const h = f.hue;
    return `<svg class="emb" viewBox="0 0 100 100" role="img" aria-label="${esc(f.n)} emblem">
      ${ring ? `<polygon points="50,0 94,25 94,75 50,100 6,75 6,25" fill="${ring}"/>` : ''}
      <polygon points="50,5 89,27.5 89,72.5 50,95 11,72.5 11,27.5" fill="hsl(${h} 50% 20%)" stroke="hsl(${h} 70% 58%)" stroke-width="3"/>
      <g fill="none" stroke="hsl(${h} 85% 68%)" stroke-width="2.5" opacity=".5">${GLY[f.glyph]}</g>
      <text x="50" y="61" text-anchor="middle" font-size="30" font-weight="700" fill="hsl(${h} 95% 86%)" font-family="Saira Semi Condensed,sans-serif">${esc(f.mono)}</text></svg>`;
  }
  const pips = p => `<span class="pips" aria-label="Needs ${Object.entries(p).map(([c, n]) => n + ' ' + COLOR_NAMES[c]).join(', ') || 'nothing'}">${Object.entries(p).flatMap(([c, n]) => Array(n).fill(`<i class="pip" style="background:var(--${c})"></i>`)).join('')}</span>`;
  const colorCounts = techs => { const n = { g: 0, b: 0, y: 0, r: 0 }; techs.forEach(id => { const t = TI.techById[id]; if (t && n[t.c] !== undefined) n[t.c]++; }); return n; };
  const meets = (p, cnt) => Object.entries(p).every(([c, n]) => (cnt[c] || 0) >= n);
  const nameOf = id => (TI.PLAYERS.find(n => pid(n) === id) || id);
  const ownChip = id => { const p = player(id); return `<span class="own" style="background:${colorHex(p.color)}">${esc(nameOf(id))}</span>`; };
  function unitsFor(f) {
    const list = TI.UNITS.map(u => (f && f.ft.find(t => t.unit === u.unit)) || u);
    if (f) f.ft.filter(t => t.c === 'u' && !TI.UNITS.some(u => u.unit === t.unit)).forEach(t => list.push(t));
    return list;
  }
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(toast.t); toast.t = setTimeout(() => t.style.display = 'none', 2600); }
  const arm = (k, label, confirmLabel) => armed[k] ? confirmLabel : label;

  // ---------- views ----------
  function banners() {
    let h = '';
    if (mode === 'local') h += `<div class="banner">Test version: everything you enter is saved in this browser only. Other players won't see your picks or techs.</div>`;
    if (mode === 'db' && slow) h += `<div class="banner">Can't reach the saved game yet — what you see may be out of date.</div>`;
    if (readOnly) h += `<div class="banner">You can look but not save. Chad needs to share the app with you as an <b>Editor</b>.</div>`;
    return h;
  }

  function vDraft() {
    const myId = pid(me);
    const offers = (G && G.offers) || null;
    let h = banners();
    if (!offers) {
      return h + `<div class="hero">${emblem(null)}<div class="txt"><p class="kick">Faction draft</p><h2>Waiting for the deal</h2><p class="muted">Whoever is hosting opens the Game tab and deals 2 or 3 random factions to each player.</p><a class="btn" href="#game" style="display:inline-block;margin-top:8px;text-decoration:none">Set up the draft</a></div></div>`;
    }
    const mine = offers[myId] || [];
    const p = player(myId);
    const f = TI.byId[p.faction];
    h += `<div class="hero">${emblem(p.faction, p.color && colorHex(p.color))}<div class="txt"><p class="kick">${esc(me)}, choose your faction</p><h2>${f ? esc(f.n) : 'Pick 1 of ' + mine.length}</h2>${f ? `<p class="muted">Locked in. Pick a plastic color below.</p>` : `<p class="muted">Tap a faction to read its abilities, then choose.</p>`}</div></div>`;
    h += `<div class="grid" style="margin-top:12px">` + mine.map(fid => {
      const o = TI.byId[fid]; if (!o) return '';
      return `<div class="card offer ${p.faction === fid ? 'picked' : ''}">
        <div class="top">${emblem(fid)}<div><h3>${esc(o.n)}</h3><span class="muted">${o.pok ? 'Prophecy of Kings · ' : ''}${o.comm} commodities</span></div></div>
        <ul>${o.ab.map(([n, d]) => `<li><b>${esc(n)}:</b> ${esc(d)}</li>`).join('')}</ul>
        <p class="muted">Faction tech: ${o.ft.map(t => esc(t.n)).join(' · ')}</p>
        <button class="btn ${p.faction === fid ? 'ghost' : ''}" data-act="pick" data-f="${fid}" style="width:100%;margin-top:6px">${p.faction === fid ? 'Your faction' : 'Choose ' + esc(o.short)}</button>
      </div>`;
    }).join('') + `</div>`;
    if (!mine.length) h += `<div class="banner info">No factions were dealt to ${esc(me)}. Ask the host to re-deal.</div>`;
    const taken = {};
    TI.PLAYERS.forEach(n => { const q = player(pid(n)); if (q.color && pid(n) !== myId) taken[q.color] = n; });
    h += `<h2>Your color today</h2><div class="colors">` + TI.COLORS.map(c => `<button data-act="color" data-c="${c.id}" style="background:${c.hex}" aria-pressed="${p.color === c.id}" ${taken[c.id] ? 'disabled' : ''}>${esc(c.n)}${taken[c.id] ? '<br><small>' + esc(taken[c.id]) + '</small>' : ''}</button>`).join('') + `</div>`;
    h += `<h2>Draft status</h2><div class="card status">` + TI.PLAYERS.map(n => {
      const q = player(pid(n)); const qf = TI.byId[q.faction];
      return `<div class="row" style="gap:8px"><span class="dot" style="background:${colorHex(q.color)}"></span><b>${esc(n)}</b></div><div>${qf ? esc(qf.short) : '<span class="muted">choosing…</span>'}</div>`;
    }).join('') + `</div>`;
    return h;
  }

  function techRow(t, p, cnt, can) {
    const owned = p.techs.includes(t.id);
    const ready = !owned && meets(t.p || {}, cnt);
    const key = 'b:' + t.id;
    return `<div class="tech c-${t.c} ${owned ? '' : 'off'}">
      <button class="tog" data-act="tech" data-id="${t.id}" aria-pressed="${owned}" aria-label="${owned ? 'Owned' : 'Not owned'}: ${esc(t.n)}" ${can ? '' : 'disabled'}>${owned ? '✓' : ''}</button>
      <details data-k="${key}" ${openDetails.has(key) ? 'open' : ''}><summary><span class="tn">${esc(t.n)}</span>${pips(t.p || {})}${t.fac ? '<span class="tag pok">faction</span>' : ''}${ready && can ? '<span class="tag">can research</span>' : ''}</summary><p class="desc">${esc(t.d)}</p></details></div>`;
  }

  function vBoard() {
    const id = viewing || pid(me);
    const p = player(id);
    const f = TI.byId[p.faction];
    const isMe = id === pid(me);
    const can = !readOnly && (isMe || unlocked[id]);
    const cnt = colorCounts(p.techs);
    let h = banners();
    h += `<div class="filters" role="tablist" aria-label="Whose board">` + TI.PLAYERS.map(n => `<button data-act="see" data-p="${pid(n)}" aria-pressed="${pid(n) === id}"><span class="dot" style="background:${colorHex(player(pid(n)).color)}"></span> ${esc(n)}${pid(n) === pid(me) ? ' (you)' : ''}</button>`).join('') + `</div>`;
    h += `<div class="hero">${emblem(p.faction, p.color && colorHex(p.color))}<div class="txt">
      <p class="kick">${esc(nameOf(id))}${p.color ? ' · ' + esc(colorName(p.color)) : ''}</p>
      <h2>${f ? esc(f.n) : 'No faction yet'}</h2>
      <div class="vp"><button class="step" data-act="n" data-k="vp" data-d="-1" aria-label="Lower victory points" ${can ? '' : 'disabled'}>−</button><b>${p.vp}</b><button class="step" data-act="n" data-k="vp" data-d="1" aria-label="Raise victory points" ${can ? '' : 'disabled'}>+</button><span class="muted">victory points</span></div>
      <div class="counts">${['g', 'b', 'y', 'r'].map(c => `<span class="c-${c}"><i class="pip" style="background:var(--${c})"></i>${cnt[c]}</span>`).join('')}<span class="muted">tech by color</span></div>
    </div></div>`;
    if (!isMe && !readOnly) h += `<div class="row" style="margin-top:10px"><button class="btn ghost" data-act="unlock" data-p="${id}">${unlocked[id] ? 'Done editing ' + esc(nameOf(id)) : 'Edit ' + esc(nameOf(id)) + '’s board'}</button></div>`;
    if (!f) {
      h += `<div class="banner info">${isMe ? 'Pick your faction on the Draft tab.' : esc(nameOf(id)) + ' hasn’t picked a faction yet.'}</div>`;
    } else {
      h += `<h2>Faction abilities</h2>` + f.ab.map(([n, d]) => `<div class="card ab"><h3>${esc(n)}</h3><p>${esc(d)}</p></div>`).join('');
      if (f.startNote) h += `<p class="muted">${esc(f.startNote)}</p>`;
      h += `<dl class="card ref"><dt>Flagship</dt><dd>${esc(f.flag)}</dd><dt>Mech</dt><dd>${esc(f.mech)}</dd><dt>Commodities</dt><dd>${f.comm}</dd></dl>`;
    }
    // leaders
    const L = f ? f.leaders : ['Agent', 'Commander', 'Hero'];
    const seg = (k, opts) => `<div class="seg">${opts.map(([v, l]) => `<button data-act="set" data-k="${k}" data-v="${v}" aria-pressed="${p[k] === v}" ${can ? '' : 'disabled'}>${l}</button>`).join('')}</div>`;
    h += `<h2>Leaders</h2><div class="card">
      <div class="lead"><div><b>Agent</b><div class="muted">${esc(L[0])}</div></div>${seg('agent', [['ready', 'Ready'], ['exhausted', 'Used']])}</div>
      <div class="lead"><div><b>Commander</b><div class="muted">${esc(L[1])}</div></div>${seg('commander', [['locked', 'Locked'], ['unlocked', 'Unlocked']])}</div>
      <div class="lead"><div><b>Hero</b><div class="muted">${esc(L[2])}</div></div>${seg('hero', [['locked', 'Locked'], ['unlocked', 'Ready'], ['purged', 'Purged']])}</div></div>`;
    // techs
    const show = t => can || p.techs.includes(t.id);
    h += `<h2>Technology</h2><div class="card">`;
    ['g', 'b', 'y', 'r'].forEach(c => {
      const list = [...TI.TECHS.filter(t => t.c === c), ...(f ? f.ft.filter(t => t.c === c) : [])].filter(show);
      if (list.length) h += `<div class="sec-h c-${c}"><i class="pip" style="background:var(--${c})"></i>${COLOR_NAMES[c]}</div>` + list.map(t => techRow(t, p, cnt, can)).join('');
    });
    const units = unitsFor(f).filter(show);
    if (units.length) h += `<div class="sec-h c-u">Unit upgrades</div>` + units.map(t => techRow(t, p, cnt, can)).join('');
    const special = f ? f.ft.filter(t => t.c === 'x').filter(show) : [];
    if (special.length) h += `<div class="sec-h c-x">Special</div>` + special.map(t => techRow(t, p, cnt, can)).join('');
    if (!can && !p.techs.length) h += `<p class="muted">No technology marked yet.</p>`;
    h += `</div>`;
    // counters
    const ctr = (k, label, max) => `<div class="ctr"><span>${label}</span><button class="step" data-act="n" data-k="${k}" data-d="-1" aria-label="Lower ${label}" ${can ? '' : 'disabled'}>−</button><b>${p[k]}</b><button class="step" data-act="n" data-k="${k}" data-d="1" aria-label="Raise ${label}" ${can ? '' : 'disabled'} ${max !== undefined && p[k] >= max ? 'disabled' : ''}>+</button></div>`;
    h += `<h2>Tokens &amp; goods</h2><div class="card">
      ${ctr('tac', 'Tactic tokens')}${ctr('flt', 'Fleet tokens')}${ctr('str', 'Strategy tokens')}
      ${ctr('tg', 'Trade goods')}${ctr('comm', 'Commodities', f ? f.comm : undefined)}${ctr('secrets', 'Secret objectives scored', 3)}</div>`;
    // relics
    const relics = can ? TI.RELICS : p.relics;
    h += `<h2>Relics</h2><div class="card">${relics.length ? `<div class="relics">${relics.map(r => `<button data-act="relic" data-r="${esc(r)}" aria-pressed="${p.relics.includes(r)}" ${can ? '' : 'disabled'}>${esc(r)}</button>`).join('')}</div>` : '<p class="muted">None.</p>'}</div>`;
    // notes
    h += `<h2>Promissory notes held</h2><div class="card">${can ? `<textarea id="proms-${id}" data-k="proms" placeholder="e.g. Support for the Throne from Bret">${esc(p.proms)}</textarea>` : `<p>${esc(p.proms) || '<span class="muted">None noted.</span>'}</p>`}</div>`;
    h += `<h2>Notes</h2><div class="card">${can ? `<textarea id="notes-${id}" data-k="notes" placeholder="Anything else to remember">${esc(p.notes)}</textarea>` : `<p>${esc(p.notes) || '<span class="muted">No notes.</span>'}</p>`}</div>`;
    return h;
  }

  function vTable() {
    let h = banners();
    const round = (G && G.round) || 1;
    const sp = G && G.speaker;
    h += `<div class="hero"><div class="txt"><p class="kick">Round ${round}${sp ? ' · Speaker: ' + esc(nameOf(sp)) : ''}</p><h2>The table</h2><p class="muted">Tap a player to see their board.</p></div></div>`;
    const ids = TI.PLAYERS.map(pid).sort((a, b) => player(b).vp - player(a).vp);
    h += ids.map(id => {
      const p = player(id), f = TI.byId[p.faction], cnt = colorCounts(p.techs);
      const ld = [p.commander === 'unlocked' ? 'Commander' : '', p.hero === 'unlocked' ? 'Hero ready' : p.hero === 'purged' ? 'Hero used' : ''].filter(Boolean).join(' · ');
      return `<a class="card pcard" href="#board-${id}">${emblem(p.faction, p.color && colorHex(p.color))}
        <div><h3>${esc(nameOf(id))}</h3><div class="muted">${f ? esc(f.short) : 'no faction'}${p.color ? ' · ' + esc(colorName(p.color)) : ''}</div>
        <div class="counts">${['g', 'b', 'y', 'r'].map(c => `<span><i class="pip" style="background:var(--${c})"></i>${cnt[c]}</span>`).join('')}<span class="muted">${p.tg} TG</span></div>
        ${ld || p.relics.length ? `<div class="muted">${esc(ld)}${ld && p.relics.length ? ' · ' : ''}${p.relics.length ? p.relics.length + ' relic' + (p.relics.length > 1 ? 's' : '') : ''}</div>` : ''}</div>
        <div class="big">${p.vp}<small>VP</small></div></a>`;
    }).join('');
    const laws = (G && G.laws) || [];
    h += `<h2>Laws in play</h2><div class="card">${laws.length ? laws.map(l => `<div class="law"><span>${esc(l)}</span></div>`).join('') : '<p class="muted">No laws yet. Add them on the Game tab.</p>'}</div>`;
    return h;
  }

  function vTechs() {
    let h = banners();
    const inPlay = TI.PLAYERS.map(pid).map(id => player(id).faction).filter(Boolean);
    const F = [['all', 'All'], ['g', 'Biotic'], ['b', 'Propulsion'], ['y', 'Cybernetic'], ['r', 'Warfare'], ['u', 'Units'], ['fac', 'Faction'], ['relic', 'Relics']];
    h += `<div class="hero"><div class="txt"><p class="kick">Tap any item to read it</p><h2>Who has it?</h2></div></div>`;
    h += `<div class="filters">${F.map(([k, l]) => `<button data-act="tf" data-f="${k}" aria-pressed="${techFilter === k}">${l}</button>`).join('')}<button data-act="oo" aria-pressed="${ownedOnly}">Owned only</button></div>`;
    const ownersOf = t => TI.PLAYERS.map(pid).filter(id => {
      const p = player(id);
      if (p.techs.includes(t.id)) return true;
      if (t.c === 'u' && !t.fac) return p.techs.some(x => { const ft = TI.techById[x]; return ft && ft.fac && ft.unit === t.unit; });
      return false;
    });
    let items = [];
    const add = (t, label) => items.push({ t, label });
    if (techFilter === 'relic') {
      TI.RELICS.forEach(r => items.push({ relic: r }));
    } else {
      if (['all', 'g', 'b', 'y', 'r'].includes(techFilter)) TI.TECHS.filter(t => techFilter === 'all' || t.c === techFilter).forEach(t => add(t));
      if (['all', 'u'].includes(techFilter)) TI.UNITS.forEach(t => add(t));
      if (['all', 'fac', 'g', 'b', 'y', 'r', 'u'].includes(techFilter)) inPlay.forEach(fid => TI.byId[fid].ft.forEach(t => {
        if (techFilter === 'all' || techFilter === 'fac' || techFilter === t.c) add(t, TI.byId[fid].short);
      }));
    }
    const rows = items.map(it => {
      if (it.relic) {
        const own = TI.PLAYERS.map(pid).filter(id => player(id).relics.includes(it.relic));
        return { own, html: `<div class="tech c-y"><details data-k="r:${esc(it.relic)}"><summary><span class="tn">${esc(it.relic)}</span><span class="owners">${own.map(ownChip).join('')}</span></summary><p class="desc">${own.length ? 'Held by ' + own.map(nameOf).map(esc).join(', ') : 'Nobody holds it.'}</p></details></div>` };
      }
      const t = it.t, own = ownersOf(t);
      const via = id => { const p = player(id); if (p.techs.includes(t.id)) return ''; const ft = p.techs.map(x => TI.techById[x]).find(x => x && x.fac && x.unit === t.unit); return ft ? ' (' + ft.n + ')' : ''; };
      const key = 't:' + t.id;
      return { own, html: `<div class="tech c-${t.c}"><span class="dot" style="background:var(--cc);margin-top:12px"></span><details data-k="${key}" ${openDetails.has(key) ? 'open' : ''}><summary><span class="tn">${esc(t.n)}</span>${pips(t.p || {})}${it.label ? `<span class="tag pok">${esc(it.label)}</span>` : ''}<span class="owners">${own.map(ownChip).join('')}</span></summary>
        <p class="desc">${esc(t.d)}</p><p class="desc"><b>${own.length ? 'Owned by: ' : 'Nobody has it yet.'}</b>${own.map(id => esc(nameOf(id) + via(id))).join(', ')}</p></details></div>` };
    }).filter(r => !ownedOnly || r.own.length);
    h += `<div class="card">${rows.length ? rows.map(r => r.html).join('') : '<p class="muted">Nothing to show.</p>'}</div>`;
    if (techFilter === 'fac' && !inPlay.length) h += `<p class="muted">Faction technologies show up once players pick factions.</p>`;
    return h;
  }

  function vGame() {
    let h = banners();
    const g = G || {};
    const count = g.offerCount || 3;
    const excl = new Set(g.excluded || []);
    h += `<div class="hero"><div class="txt"><p class="kick">Host controls</p><h2>Set up the game</h2><p class="muted">${TI.PLAYERS.length} players · ${TI.FACTIONS.length} factions (base + Prophecy of Kings)</p></div></div>`;
    h += `<h2>Faction draft</h2><div class="card">
      <p>Factions dealt to each player</p>
      <div class="seg">${[2, 3].map(n => `<button data-act="cnt" data-n="${n}" aria-pressed="${count === n}">${n} each</button>`).join('')}</div>
      <p style="margin-top:14px">Factions in the pool <span class="muted">(${TI.FACTIONS.length - excl.size} of ${TI.FACTIONS.length} — need ${count * TI.PLAYERS.length})</span></p>
      <div class="incl">${TI.FACTIONS.map(f => `<label><input type="checkbox" data-act="excl" data-f="${f.id}" ${excl.has(f.id) ? '' : 'checked'}>${esc(f.short)}</label>`).join('')}</div>
      <div class="row" style="margin-top:14px"><button class="btn" data-act="deal">${g.offers ? arm('deal', 'Re-deal factions', 'Tap again: clears everyone’s picks') : 'Deal factions'}</button></div>
      ${g.offers ? `<p class="muted" style="margin-top:8px">Dealt. Everyone opens the Draft tab on their phone to choose.</p>` : ''}</div>`;
    if (g.offers) {
      h += `<div class="card status">${TI.PLAYERS.map(n => { const id = pid(n), q = player(id); const offs = (g.offers[id] || []).map(f => TI.byId[f] ? TI.byId[f].short : f); return `<div><b>${esc(n)}</b><div class="muted">${esc(offs.join(' · '))}</div></div><div>${q.faction ? esc(TI.byId[q.faction].short) : '<span class="muted">choosing…</span>'}</div>`; }).join('')}</div>`;
    }
    h += `<h2>Round</h2><div class="card">
      <div class="ctr"><span>Game round</span><button class="step" data-act="round" data-d="-1" aria-label="Previous round">−</button><b>${g.round || 1}</b><button class="step" data-act="round" data-d="1" aria-label="Next round">+</button></div>
      <label for="speaker">Speaker</label><select id="speaker" data-act="speaker"><option value="">—</option>${TI.PLAYERS.map(n => `<option value="${pid(n)}" ${g.speaker === pid(n) ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
      <label for="custodians" style="display:block;margin-top:10px">Custodians token taken by</label><select id="custodians" data-act="custodians"><option value="">Still on Mecatol Rex</option>${TI.PLAYERS.map(n => `<option value="${pid(n)}" ${g.custodians === pid(n) ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>`;
    const laws = g.laws || [];
    h += `<h2>Laws in play</h2><div class="card">${laws.map((l, i) => `<div class="law"><span>${esc(l)}</span><button class="x" data-act="dellaw" data-i="${i}" aria-label="Remove law">×</button></div>`).join('')}
      <form id="lawform" class="row" style="margin-top:8px"><input type="text" id="lawin" placeholder="e.g. Minister of Commerce (Bret)" aria-label="New law"><button class="btn" type="submit">Add law</button></form></div>`;
    h += mode === 'local'
      ? `<h2>Sharing</h2><div class="card"><p class="muted">This test version keeps the game in this browser only, so each phone has its own copy. To try the draft, the host can deal here and pass the phone around, or each person can switch names with the menu at the top.</p></div>`
      : `<h2>Sharing</h2><div class="card"><p class="muted">Everyone sees the same game when they open this app's claude.ai link signed in. To save changes, each player must be shared on the app as an <b>Editor</b>. Your name choice is remembered on this phone; switch it with the menu at the top.</p></div>`;
    h += `<h2>Start over</h2><div class="card"><p class="muted">Clears the draft, every player's board, round and laws.</p><button class="btn warn" data-act="reset">${arm('reset', 'Reset the whole game', 'Tap again to erase everything')}</button></div>`;
    return h;
  }

  // ---------- render ----------
  let deferred = false;
  function render() {
    const a = document.activeElement;
    if (a && a.tagName === 'TEXTAREA' && main.contains(a)) { deferred = true; return; }
    if (a && a.id === 'lawin' && a.value) { deferred = true; return; }
    deferred = false;
    const who = $('#who');
    who.innerHTML = `<option value="">Who are you?</option>` + TI.PLAYERS.map(n => `<option ${n === me ? 'selected' : ''}>${esc(n)}</option>`).join('');
    document.querySelectorAll('#nav a').forEach(x => x.setAttribute('aria-current', x.dataset.v === view ? 'page' : 'false'));
    const old = document.getElementById('pickme'); if (old) old.remove();
    if (!me) {
      document.body.insertAdjacentHTML('beforeend', `<div id="pickme"><div class="box"><h2 class="disp">Who's playing on this phone?</h2><p class="muted">Pick your name. You can still look at everyone else's board.</p><div class="who">${TI.PLAYERS.map(n => `<button class="btn" data-act="me" data-n="${esc(n)}">${esc(n)}</button>`).join('')}</div></div></div>`);
    }
    if (mode === 'connecting') { main.innerHTML = '<p class="muted" style="margin-top:20px">Loading the galaxy…</p>'; return; }
    const y = scrollY;
    main.innerHTML = view === 'draft' ? vDraft() : view === 'table' ? vTable() : view === 'techs' ? vTechs() : view === 'game' ? vGame() : vBoard();
    scrollTo(0, y);
  }

  function route() {
    const hsh = location.hash.slice(1);
    if (hsh.startsWith('board-')) { view = 'board'; viewing = TI.PLAYERS.map(pid).includes(hsh.slice(6)) ? hsh.slice(6) : null; }
    else { view = VIEWS.includes(hsh) ? hsh : (me ? 'board' : 'draft'); if (view === 'board') viewing = null; }
    render();
    scrollTo(0, 0);
  }

  // ---------- actions ----------
  function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

  document.addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (!b || b.tagName === 'INPUT' || b.tagName === 'SELECT') return;
    const act = b.dataset.act;
    if (b.closest('summary')) e.preventDefault();
    const id = viewing || pid(me || '');
    const p = id ? player(id) : null;
    if (act === 'me') { me = b.dataset.n; try { localStorage.setItem('ti4-me', me); } catch { } route(); return; }
    if (act === 'see') { location.hash = b.dataset.p === pid(me) ? 'board' : 'board-' + b.dataset.p; return; }
    if (act === 'unlock') { unlocked[b.dataset.p] = !unlocked[b.dataset.p]; render(); return; }
    if (act === 'tf') { techFilter = b.dataset.f; render(); return; }
    if (act === 'oo') { ownedOnly = !ownedOnly; render(); return; }
    if (act === 'pick') {
      const myId = pid(me), cur = player(myId), f = TI.byId[b.dataset.f];
      if (cur.faction === f.id) return;
      savePlayer(myId, { faction: f.id, techs: f.start.slice() });
      toast(`${me} is playing ${f.short}`);
      return;
    }
    if (act === 'color') { savePlayer(pid(me), { color: b.dataset.c }); return; }
    if (act === 'tech') {
      const t = b.dataset.id, has = p.techs.includes(t);
      savePlayer(id, { techs: has ? p.techs.filter(x => x !== t) : [...p.techs, t] });
      return;
    }
    if (act === 'relic') { const r = b.dataset.r, has = p.relics.includes(r); savePlayer(id, { relics: has ? p.relics.filter(x => x !== r) : [...p.relics, r] }); return; }
    if (act === 'n') {
      const k = b.dataset.k; const v = Math.max(0, (p[k] || 0) + Number(b.dataset.d));
      savePlayer(id, { [k]: v }); return;
    }
    if (act === 'set') { savePlayer(id, { [b.dataset.k]: b.dataset.v }); return; }
    if (act === 'cnt') { saveGame({ offerCount: Number(b.dataset.n) }); return; }
    if (act === 'round') { saveGame({ round: Math.max(1, ((G && G.round) || 1) + Number(b.dataset.d)) }); return; }
    if (act === 'dellaw') { const laws = [...((G && G.laws) || [])]; laws.splice(Number(b.dataset.i), 1); saveGame({ laws }); return; }
    if (act === 'deal') {
      if (G && G.offers && !armed.deal) { armed.deal = 1; setTimeout(() => { armed.deal = 0; render(); }, 4000); render(); return; }
      armed.deal = 0;
      const count = (G && G.offerCount) || 3;
      const excl = new Set((G && G.excluded) || []);
      const pool = shuffle(TI.FACTIONS.map(f => f.id).filter(f => !excl.has(f)));
      if (pool.length < count * TI.PLAYERS.length) { toast(`Need ${count * TI.PLAYERS.length} factions in the pool`); return; }
      const offers = {};
      TI.PLAYERS.forEach((n, i) => { offers[pid(n)] = pool.slice(i * count, i * count + count); });
      if (readOnly) return toast('View only — ask Chad for edit access');
      TI.PLAYERS.map(pid).forEach(pId => { if (P[pId]) { P[pId] = { ...player(pId), faction: null, techs: [] }; write('players/' + pId, P[pId]); } });
      saveGame({ offers, dealtAt: Date.now() });
      toast('Factions dealt — open the Draft tab');
      return;
    }
    if (act === 'reset') {
      if (!armed.reset) { armed.reset = 1; setTimeout(() => { armed.reset = 0; render(); }, 4000); render(); return; }
      armed.reset = 0;
      if (readOnly) return toast('View only — ask Chad for edit access');
      Object.keys(P).forEach(k => write('players/' + k, null));
      P = {}; G = { round: 1, offerCount: (G && G.offerCount) || 3 };
      render(); write('games/current', G);
      toast('Game reset');
    }
  });

  document.addEventListener('change', e => {
    const el = e.target;
    if (el.id === 'who') { me = el.value || null; try { me ? localStorage.setItem('ti4-me', me) : localStorage.removeItem('ti4-me'); } catch { } route(); return; }
    const act = el.dataset.act;
    if (act === 'excl') {
      const ex = new Set((G && G.excluded) || []);
      el.checked ? ex.delete(el.dataset.f) : ex.add(el.dataset.f);
      saveGame({ excluded: [...ex] }); return;
    }
    if (act === 'speaker') { saveGame({ speaker: el.value || null }); return; }
    if (act === 'custodians') { saveGame({ custodians: el.value || null }); return; }
  });

  // text areas save when you leave them
  document.addEventListener('focusout', e => {
    const el = e.target;
    if (el.tagName === 'TEXTAREA' && el.dataset.k) {
      const id = viewing || pid(me);
      const k = el.dataset.k;
      setTimeout(() => {
        if (player(id)[k] !== el.value) savePlayer(id, { [k]: el.value });
        else if (deferred) render();
      }, 0);
    } else if (deferred) setTimeout(render, 0);
  });

  document.addEventListener('submit', e => {
    if (e.target.id !== 'lawform') return;
    e.preventDefault();
    const inp = $('#lawin'); const v = inp.value.trim();
    if (!v) return;
    inp.value = ''; inp.blur();
    saveGame({ laws: [...((G && G.laws) || []), v] });
  });

  document.addEventListener('toggle', e => {
    const k = e.target.dataset && e.target.dataset.k;
    if (k) e.target.open ? openDetails.add(k) : openDetails.delete(k);
  }, true);

  addEventListener('hashchange', route);

  // keep the current view across page updates
  const hot = window.claude && window.claude.hot;
  if (hot) hot.snapshot(() => ({ techFilter, ownedOnly }));
  const start = d => { if (d && d.techFilter) techFilter = d.techFilter; if (d && d.ownedOnly) ownedOnly = d.ownedOnly; route(); connect(); };
  hot && hot.ready ? hot.ready(start) : start((hot && hot.data) || {});
}
