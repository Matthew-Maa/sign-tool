/* 手语讲义工坊 v2 · 界面控制器
 * 只做“读状态 → 画界面 → 写状态”，业务规则都在 core/ 里。
 */
(function () {
  'use strict';
  var Core = window.SignCore;
  if (!Core) { document.body.insertAdjacentHTML('afterbegin', '<p style="color:red;padding:20px">core 脚本未加载</p>'); return; }
  var D = Core.Dict, M = Core.Matcher, P = Core.Project, Ex = Core.Exporter;
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  var dictBase = null;      // 磁盘词库（v2）
  var dict = null;          // 合并用户补充词库 + 教师校对后的词库
  var sources = {};         // 来源登记表
  var registry = null;
  var state = P.create('');
  var reviews = loadJSON('sl_reviews', {});
  var userExtra = loadJSON('sl_extra_v2', loadJSON('sl_extra', {}));
  var ui = { filterTodo: false, limit: 60, dictQuery: '', dictStatus: 'all', dictWord: null, suggest: null, pick: null, pendingImg: null, provider: 'rule' };

  function loadJSON(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v === null ? d : v; } catch (e) { return d; } }
  function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { toast('本浏览器存储已满，草稿未保存'); } }
  var saveTimer = null;
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      saveJSON('sl_project_v2', P.toJSON(state));
    }, 350);
  }

  var toastTimer = null;
  function toast(msg) {
    var el = $('toast'); el.textContent = msg; el.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }
  function banner(msg) { var b = $('banner'); b.textContent = msg; b.classList.add('show'); }
  function download(blob, name) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  }

  /* ---------------- 初始化 ---------------- */
  if (location.protocol === 'file:') {
    banner('当前是直接双击打开（file://），浏览器不允许读取 dictionary.json。请关掉本页，双击 sign-tool 里的「启动.bat」，用 http://127.0.0.1:8123/ 打开。');
  }

  Promise.all([
    fetch('dictionary.json').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }),
    fetch('data/sources.json').then(function (r) { return r.ok ? r.json() : { sources: {} }; }).catch(function () { return { sources: {} }; })
  ]).then(function (res) {
    dictBase = D.load(res[0]);
    sources = (res[1] && res[1].sources) || {};
    rebuildDict();
    var st = dict.stats();
    if ($('dictInfo')) $('dictInfo').innerHTML = '内置 <b>' + st.total + '</b> 条词目，全部带来源；待校对 ' + (st.byStatus.needs_review || 0) + ' 条，待补资源 ' + (st.byStatus.missing_media || 0) + ' 条，有备选图 ' + st.withAlts + ' 条。';
    restoreDraft();
    renderAll();
  }).catch(function (e) {
    banner('词库加载失败（' + e.message + '）。请用「启动.bat」通过本地服务打开，不要直接双击 index.html。');
    if ($('dictInfo')) $('dictInfo').textContent = '词库加载失败，匹配功能暂不可用。';
    restoreDraft();
    renderAll();
  });

  function rebuildDict() {
    if (!dictBase) return;
    dict = dictBase.withExtra(userExtra);
    Object.keys(reviews || {}).forEach(function (w) {
      if (dict.entries[w] && reviews[w] && reviews[w].status) dict.entries[w].review_status = reviews[w].status;
    });
    registry = Core.Providers.createRegistry({ dict: dict, active: ui.provider });
    var sel = $('providerSelect'); if (sel) sel.value = ui.provider;
  }

  // 恢复草稿（优先 v2；老版本 sl_project 迁移一次）。必须等词库加载完：旧工程的 token 要靠词库对齐。
  function restoreDraft() {
    var saved = loadJSON('sl_project_v2', null);
    if (!saved) {
      var old = loadJSON('sl_project', null);
      if (old) saved = old;
    }
    if (!saved) return;
    try {
      state = P.normalize(saved, dict || D.load({}));
      if ($('draftCard')) $('draftCard').style.display = '';
      $('autosaveInfo').textContent = (state.meta.song || '未命名') + ' · ' + state.lines.length + ' 行';
      var b = document.createElement('button');
      b.className = 'btn small'; b.textContent = '继续编辑'; b.style.marginLeft = '10px';
      b.onclick = function () { renderAll(); gotoStep(3); };
      $('autosaveInfo').appendChild(b);
    } catch (e) { console.warn('草稿恢复失败', e); }
  }

  function gotoStep(n) {
    document.querySelectorAll('nav button[data-step]').forEach(function (b) { b.classList.toggle('active', b.dataset.step == n); });
    document.querySelectorAll('main section').forEach(function (s) { s.classList.toggle('active', s.id === 'step' + n); });
    if (n == 3) { renderLines(); renderTodo(); }
    if (n == 4) { renderMeta(); renderPreflight(); }
    window.scrollTo(0, 0);
  }
  document.querySelectorAll('nav button[data-step]').forEach(function (b) { b.onclick = function () { gotoStep(b.dataset.step); }; });

  /* ---------------- 全局渲染 ---------------- */
  function renderAll() {
    renderHeader(); renderLines(); renderTodo();
    if ($('step4').classList.contains('active')) renderPreflight();
    scheduleSave();
  }

  function renderHeader() {
    if (!dict) return;
    var st = P.statsOf(state, dict);
    $('statEmpty').textContent = st.unmatched;
    if ($('statExtra')) $('statExtra').textContent = '';
    if ($('matchSummary')) $('matchSummary').textContent = st.lines + ' 行 · ' + st.tokens + ' 词 · 未匹配 ' + st.unmatched;
  }

  /* ---------------- 第③步：逐行 ---------------- */
  function imgUrlOf(t) {
    if (!t.img) return null;
    return /^data:|^signs\//.test(t.img) ? t.img : 'signs/' + t.img;
  }
  function statusLabelOf(term) {
    var e = term ? dict.get(term) : null;
    return e ? (dict.statusLabels[e.review_status] || e.review_status) : '';
  }
  function sourceLineOf(term) {
    var e = term ? dict.get(term) : null;
    if (!e || !e.source) return '来源未登记';
    var files = (e.source.files || []).join('、') || '来源未登记';
    var reg = e.source.registry_id && sources[e.source.registry_id];
    return files + (reg ? '（' + reg.name + '）' : '');
  }

  function tokenHTML(t, li) {
    var base = 'data-li="' + li + '" data-type="' + t.type + '"';
    if (t.type === 'sep') return '<span class="sep">' + esc(t.text) + '</span>';
    if (t.extraIndex !== undefined && t.extraIndex !== null) base += ' data-extra="' + t.extraIndex + '"';
    else base += ' data-raw="' + t.rawIndex + '"';

    if (t.type === 'unmatched') {
      return '<div class="token unmatched" ' + base + ' title="词库里没有这段">' +
        '<div style="height:62px;display:flex;align-items:center;justify-content:center;font-size:24px;color:var(--danger)">？</div>' +
        '<div class="w">' + esc(t.text) + '</div></div>';
    }
    if (t.type === 'skip') {
      return '<div class="token skip" ' + base + ' title="不打，点一下恢复">' +
        '<div class="ph">不打</div><div class="w">' + esc(t.text) + '</div></div>';
    }
    if (t.type === 'pending') {
      return '<div class="token pending" ' + base + ' title="没有动作图">' +
        '<div class="ph">待补</div><div class="w">' + esc(t.text) + '</div></div>';
    }
    var url = imgUrlOf(t);
    var body = (t.missingMedia || !url)
      ? '<div class="ph">待补</div>'
      : '<img src="' + esc(url) + '" loading="lazy" alt="' + esc(t.surface) + '">';
    var tag = t.type === 'manual' ? '<span class="tag">人工</span>' : '';
    var title = esc(t.surface) + ' · ' + statusLabelOf(t.term) + ' · 来源：' + sourceLineOf(t.term);
    return '<div class="token' + (t.type === 'manual' ? ' manual' : '') + (t.missingMedia ? ' missing' : '') + '" ' + base + ' title="' + title + '">' +
      tag + body + '<div class="w">' + esc(t.surface) + '</div>' +
      '<div class="ops"><button data-op="replace">换图</button><button data-op="skip">不打</button><button data-op="del">✕</button></div></div>';
  }

  function renderLines() {
    var box = $('lines');
    if (!dict) { box.innerHTML = '<div class="card">词库未加载，匹配功能暂不可用。</div>'; return; }
    if (!state.lines.length) {
      box.innerHTML = '<div class="card"><b>还没有歌词。</b><div class="note">去第②步搜索或粘贴歌词。</div>' +
        '<button class="btn small" style="margin-top:8px" onclick="document.querySelector(\'nav button[data-step=&quot;2&quot;]\').click()">去输入歌词</button></div>';
      $('todoCount').textContent = 0; $('statEmpty').textContent = 0;
      return;
    }
    var rows = [];
    state.lines.forEach(function (line, i) {
      var tokens = P.tokensOf(state, dict, i);
      var s = M.stats(tokens);
      if (ui.filterTodo && !s.unmatched) return;
      rows.push({ i: i, line: line, tokens: tokens, s: s });
    });
    var hidden = 0;
    if (!ui.filterTodo && rows.length > ui.limit) { hidden = rows.length - ui.limit; rows = rows.slice(0, ui.limit); }

    var html = rows.map(function (r) {
      var dup = state.settings.omitRepeat && P.isDuplicate(state, r.i);
      var badge, cls = 'ok';
      if (dup) { badge = '重复 · 仅歌词'; cls = 'dup'; }
      else if (r.s.unmatched) { badge = r.s.unmatched + ' 处待处理'; cls = 'empty'; }
      else if (r.s.manual || r.s.skipped || r.s.pending) { badge = '已处理 ' + (r.s.manual + r.s.skipped + r.s.pending) + ' 处'; cls = 'manual'; }
      else if (r.s.tokens) { badge = r.s.matched + ' 词 ✓'; }
      else { badge = '空行'; cls = 'empty'; }
      var body = dup
        ? '<div class="note">重复句，只留歌词</div>'
        : (r.tokens.length ? r.tokens.map(function (t) { return tokenHTML(t, r.i); }).join('') : '<div class="note">整行没有可匹配的内容</div>');
      return '<div class="line-card' + (r.s.unmatched ? ' todo' : '') + '" id="line-' + r.i + '">' +
        '<div class="lyric-row">' +
        '<input type="text" class="lyric-input" data-i="' + r.i + '" value="' + esc(r.line.text) + '">' +
        '<span class="badge ' + cls + '">' + esc(badge) + '</span>' +
        '<button class="btn small ghost" data-act="rematch" data-i="' + r.i + '" title="重算这一行（人工修改保留）">↻</button>' +
        '<button class="btn small" data-act="addtok" data-i="' + r.i + '">＋加词</button>' +
        '<button class="btn small ghost" data-act="del" data-i="' + r.i + '">✕</button>' +
        '</div><div class="tokens">' + body + '</div></div>';
    }).join('');

    if (!rows.length && ui.filterTodo) html = '<div class="card"><b>没有待处理的行。</b><div class="note">取消「只看待处理」查看全部。</div></div>';
    if (hidden > 0) html += '<div class="card" style="text-align:center"><div class="note">还有 ' + hidden + ' 行</div><button class="btn small" id="btnMore">显示更多</button></div>';
    box.innerHTML = html;
    if (hidden > 0) $('btnMore').onclick = function () { ui.limit += 60; renderLines(); };
    bindLineEvents();
    renderHeader();
  }

  function bindLineEvents() {
    document.querySelectorAll('.lyric-input').forEach(function (inp) {
      inp.addEventListener('change', function () {
        var i = +inp.dataset.i;
        P.setText(state, dict, i, inp.value);
        renderAll();
      });
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') inp.blur(); });
    });
    document.querySelectorAll('[data-act]').forEach(function (b) {
      b.onclick = function () {
        var i = +b.dataset.i, act = b.dataset.act;
        if (act === 'del') {
          if (state.lines.length <= 1 || confirm('删除第 ' + (i + 1) + ' 行？')) { P.removeLine(state, i); renderAll(); }
        } else if (act === 'addtok') {
          openPicker({ line: i, add: true });
        } else if (act === 'rematch') {
          // 重新计算 = 清掉本行“已失效锚点”之外什么都不动；这里只是重绘
          renderAll(); toast('已按当前词库重算，人工修改保留');
        }
      };
    });
    document.querySelectorAll('.token').forEach(function (tk) {
      tk.onclick = function (e) {
        var op = e.target && e.target.dataset ? e.target.dataset.op : null;
        var li = +tk.dataset.li;
        if (op) { e.stopPropagation(); tokenAction(li, tk, op); return; }
        var type = tk.dataset.type;
        if (type === 'unmatched') { openSuggest(li, +tk.dataset.raw); }
        else if (type === 'skip') { P.record(state, dict, li, +tk.dataset.raw, 'reset'); renderAll(); }
        else if (type === 'pending') { openPicker({ line: li, rawIndex: +tk.dataset.raw, surface: tk.querySelector('.w').textContent, term: null }); }
        else {
          openPicker({
            line: li, rawIndex: tk.dataset.extra !== undefined ? null : +tk.dataset.raw,
            extraIndex: tk.dataset.extra !== undefined ? +tk.dataset.extra : null,
            surface: tk.querySelector('.w').textContent
          });
        }
      };
    });
  }

  function tokenAction(li, tk, op) {
    var extra = tk.dataset.extra !== undefined ? +tk.dataset.extra : null;
    var raw = tk.dataset.raw !== undefined ? +tk.dataset.raw : null;
    if (extra !== null) {
      if (op === 'del') { P.removeExtra(state, li, extra); renderAll(); }
      else openPicker({ line: li, extraIndex: extra, surface: tk.querySelector('.w').textContent });
      return;
    }
    if (op === 'del') { P.record(state, dict, li, raw, 'delete'); renderAll(); }
    else if (op === 'skip') { P.record(state, dict, li, raw, 'skip'); renderAll(); }
    else if (op === 'replace') {
      openPicker({ line: li, rawIndex: raw, surface: tk.querySelector('.w').textContent });
    }
  }

  function renderTodo() {
    if (!dict) return;
    var list = [], total = 0;
    state.lines.forEach(function (line, i) {
      var tokens = P.tokensOf(state, dict, i);
      tokens.forEach(function (t) {
        if (t.type !== 'unmatched') return;
        total++;
        list.push({ li: i, raw: t.rawIndex, span: t.text, text: line.text });
      });
    });
    $('todoCount').textContent = total;
    $('todoList').innerHTML = list.length
      ? list.map(function (x) {
        return '<button class="todo-item" data-li="' + x.li + '" data-raw="' + x.raw + '"><b>第 ' + (x.li + 1) + ' 行「' + esc(x.span) + '」</b><span class="ctx">' + esc(x.text) + '</span></button>';
      }).join('')
      : '<div class="todo-empty">没有待处理</div>';
    document.querySelectorAll('.todo-item').forEach(function (b) {
      b.onclick = function () {
        var li = +b.dataset.li;
        ui.filterTodo = false; $('filterTodo').checked = false;
        renderLines();
        var card = $('line-' + li);
        if (card) card.scrollIntoView({ block: 'center', behavior: 'smooth' });
        setTimeout(function () { openSuggest(li, +b.dataset.raw); }, 120);
      };
    });
  }

  /* ---------------- 未匹配候选 ---------------- */
  function openSuggest(li, rawIndex) {
    if (!registry) { toast('词库未加载'); return; }
    var line = state.lines[li];
    var raw = M.tokenize(line.text, dict);
    var t = raw[rawIndex];
    if (!t || t.type !== 'unmatched') { toast('这个词已经处理过了，正在重画'); renderAll(); return; }
    ui.suggest = { li: li, rawIndex: rawIndex, span: t.text };
    $('suggestTitle').textContent = '处理未匹配：「' + t.text + '」';
    $('suggestTarget').textContent = '第 ' + (li + 1) + ' 行：' + line.text;
    $('suggestNotice').textContent = '正在找…';
    $('suggestNotice').className = '';
    $('suggestList').innerHTML = '';
    $('suggestEmpty').innerHTML = '';
    $('manualWord').value = t.text;
    $('suggestMask').classList.add('show');

    var before = line.text.slice(0, rawIndex);
    var after = line.text.slice(rawIndex + t.text.length);
    registry.suggest({ text: line.text, span: t.text, index: rawIndex, context: { before: before, after: after }, limit: 6 })
      .then(function (res) {
        renderSuggest(res);
      })
      .catch(function (e) { $('suggestNotice').textContent = '找候选失败：' + e.message; });
  }

  function renderSuggest(res) {
    var n = $('suggestNotice');
    n.textContent = res.notice || '';
    n.className = res.notice ? 'note bad' : '';

    if (!res.candidates.length) {
      $('suggestList').innerHTML = '';
      $('suggestEmpty').innerHTML = '<div class="note">' +
        esc(res.unmatched_reason || '词库里没有相近的词') + '</div>';
      return;
    }
    $('suggestEmpty').innerHTML = '';
    $('suggestList').innerHTML = res.candidates.map(function (c, k) {
      var url = c.img ? (/^data:|^signs\//.test(c.img) ? c.img : 'signs/' + c.img) : null;
      var pic = url ? '<img src="' + esc(url) + '" loading="lazy" alt="">' : '<img alt="待补" style="background:#f1f3f1">';
      var src = c.source && c.source.files && c.source.files.length ? c.source.files.join('、') : (c.source && c.source.registry_id ? '外源' : '来源未登记');
      return '<div class="cand">' + pic +
        '<div class="body"><div class="term">' + esc(c.term) + (c.missing_media ? ' <span class="st st-missing_media">待补</span>' : '') + '</div>' +
        '<div class="reason">' + esc(c.reason) + '</div>' +
        '<div class="meta">' + esc((dict.statusLabels[c.review_status] || c.review_status)) + ' · 来源：' + esc(src) + '</div></div>' +
        '<div class="actions"><button class="btn small" data-cand="' + k + '">采纳</button>' +
        '<button class="btn small ghost" data-candimg="' + k + '">换图</button></div></div>';
    }).join('');
    document.querySelectorAll('[data-cand]').forEach(function (b) {
      b.onclick = function () { acceptCandidate(res.candidates[+b.dataset.cand]); };
    });
    document.querySelectorAll('[data-candimg]').forEach(function (b) {
      b.onclick = function () {
        var c = res.candidates[+b.dataset.candimg];
        var s = ui.suggest;
        $('suggestMask').classList.remove('show');
        openPicker({ line: s.li, rawIndex: s.rawIndex, surface: s.span, term: c.term });
      };
    });
  }

  function acceptCandidate(c) {
    if (!c) return;
    var s = ui.suggest;
    P.record(state, dict, s.li, s.rawIndex, 'replace', {
      w: c.term, term: c.term, img: c.img || null, note: '候选采纳：' + c.reason
    });
    $('suggestMask').classList.remove('show');
    renderAll();
    toast(c.missing_media ? '已采纳「' + c.term + '」，但还没有动作图，已标待补资源' : '已采纳「' + c.term + '」');
  }

  $('btnSkipSpan').onclick = function () {
    var s = ui.suggest; if (!s) return;
    P.record(state, dict, s.li, s.rawIndex, 'skip');
    $('suggestMask').classList.remove('show'); renderAll(); toast('已标为不打');
  };
  $('btnPickFromDict').onclick = function () {
    var s = ui.suggest; if (!s) return;
    $('suggestMask').classList.remove('show');
    openPicker({ line: s.li, rawIndex: s.rawIndex, surface: s.span });
  };
  $('btnCloseSuggest').onclick = function () { $('suggestMask').classList.remove('show'); };
  $('suggestMask').onclick = function (e) { if (e.target === $('suggestMask')) $('suggestMask').classList.remove('show'); };
  $('btnManualUse').onclick = function () {
    var s = ui.suggest; if (!s) return;
    var w = $('manualWord').value.trim();
    if (!w) return toast('先写一个词');
    var term = dict.resolve(w);
    if (!term) {
      // 词典里没有：加进本机补充词库（无图/带来源说明），并按待补资源处理
      if (!confirm('词库中没有「' + w + '」。要把它加进本机补充词库吗？（无动作图，会标为待补资源）')) return;
      userExtra[w] = {
        img: null, alts: [],
        source: { type: 'user', registry_id: null, files: [], note: '教师手工添加', checked_at: D.today() },
        review_status: 'missing_media', notes: '手工添加，来源待补'
      };
      saveJSON('sl_extra_v2', userExtra);
      rebuildDict();
    }
    P.record(state, dict, s.li, s.rawIndex, term ? 'replace' : 'pending', term
      ? { w: w, term: term, img: null, note: '手工替换' }
      : { w: w, note: '手工添加，待补资源' });
    $('suggestMask').classList.remove('show'); renderAll();
    toast(term ? '已换成「' + w + '」' : '已加「' + w + '」，标为待补资源');
  };

  /* ---------------- 选词/换图 ---------------- */
  function openPicker(target) {
    ui.pick = target;
    var line = state.lines[target.line];
    var title = '为第 ' + (target.line + 1) + ' 行选词';
    $('pickAlts').innerHTML = '';
    if (target.add) title = '给「' + line.text + '」加一个词（歌词里没有、但要打的手语）';
    else if (target.surface) title = '替换「' + target.surface + '」';
    $('pickTitle').textContent = title;

    var term = target.term || (target.surface ? dict.resolve(target.surface) : null);
    var e = term ? dict.get(term) : null;
    if (e && e.alts && e.alts.length) {
      $('pickAlts').innerHTML = '<div style="width:100%">备选图</div>' + e.alts.map(function (a) {
        return '<div class="dict-item" data-alt="' + esc(a) + '"><img src="signs/' + esc(a) + '" loading="lazy"><div class="w">备选</div></div>';
      }).join('');
      document.querySelectorAll('[data-alt]').forEach(function (d) { d.onclick = function () { applyPick(d.dataset.alt, term); }; });
    }
    $('pickSearch').value = '';
    renderPickList('');
    $('pickSearch').oninput = function () { renderPickList($('pickSearch').value); };
    $('pickMask').classList.add('show');
  }

  function renderPickList(q) {
    var keys = dict.search(q, { limit: 120 });
    $('pickList').innerHTML = keys.map(function (w) {
      var e = dict.get(w);
      var url = e.img ? (e.data ? e.img : 'signs/' + e.img) : null;
      var pic = url ? '<img src="' + esc(url) + '" loading="lazy">' : '<img alt="待补" style="background:#f1f3f1">';
      var st = e.review_status === 'missing_media' ? '<div class="st st-missing_media">待补</div>' : '';
      return '<div class="dict-item" data-w="' + esc(w) + '" title="' + esc(sourceLineOf(w)) + '">' + pic + '<div class="w">' + esc(w) + '</div>' + st + '</div>';
    }).join('') || '<div class="note">词库里没有这个词</div>';
    document.querySelectorAll('#pickList .dict-item').forEach(function (d) {
      d.onclick = function () { applyPick(null, d.dataset.w); };
    });
  }

  function applyPick(img, word) {
    var t = ui.pick; if (!t) return;
    var line = state.lines[t.line];
    if (t.add) {
      if (!word) return toast('先选一个词');
      P.addExtra(state, t.line, { w: word, term: dict.resolve(word), img: img || null });
    } else if (t.extraIndex !== null && t.extraIndex !== undefined) {
      var ex = line.extras[t.extraIndex] || {};
      if (img) { ex.img = img; ex.w = word || ex.w; ex.term = dict.resolve(ex.w); }
      else { ex.w = word; ex.term = dict.resolve(word); ex.img = null; }
      line.extras[t.extraIndex] = ex;
    } else {
      var w = word || t.surface;
      P.record(state, dict, t.line, t.rawIndex, 'replace', {
        w: w, term: dict.resolve(w), img: img || null,
        note: img ? '人工换图' : '人工换词'
      });
    }
    $('pickMask').classList.remove('show');
    renderAll();
    toast('已更新');
  }
  $('btnClosePick').onclick = function () { $('pickMask').classList.remove('show'); };
  $('pickMask').onclick = function (e) { if (e.target === $('pickMask')) $('pickMask').classList.remove('show'); };

  /* ---------------- 工具栏 ---------------- */
  $('btnReMatch').onclick = function () { renderAll(); toast('已按当前词库重算；人工修改全部保留'); };
  $('btnAddLine').onclick = function () { P.addLine(state, ''); ui.filterTodo = false; $('filterTodo').checked = false; renderAll(); };
  $('filterTodo').onchange = function (e) { ui.filterTodo = e.target.checked; renderLines(); };
  $('omitRepeat').onchange = function (e) { state.settings.omitRepeat = e.target.checked; renderLines(); scheduleSave(); };
  $('btnClearEdits').onclick = function () {
    var n = P.overrideCount(state);
    if (!n) return toast('没有人工修改');
    if (!confirm('清除全部 ' + n + ' 处人工修改？此操作不可撤销。')) return;
    P.clearAllOverrides(state); state.lines.forEach(function (l) { l.extras = []; });
    renderAll(); toast('已清除');
  };

  /* ---------------- 第②步 ---------------- */
  // LRC 时间轴与 [ti:][ar:] 元数据去掉；普通文本不受影响
  function parseLyrics(text) {
    return String(text || '')
      .replace(/\[[^\]]*:\d[^\]]*\]/g, '')
      .replace(/\[(ti|ar|al|by|re|ve|length|au)?:[^\]]*\]/gi, '');
  }
  $('btnUseManual').onclick = function () {
    var text = Core.T2S.convert(parseLyrics($('manualLyrics').value));
    if (!text.trim()) return toast('先粘贴歌词');
    var n = P.setLyrics(state, dict || D.load({}), text);
    if (!n) return toast('没有歌词内容');
    scheduleSave(); gotoStep(3);
    setTimeout(function () { renderAll(); }, 0);
    toast('已载入 ' + n + ' 行');
  };
  $('btnLrc').onclick = function () { $('lrcFile').click(); };
  $('lrcFile').onchange = function (e) {
    var f = e.target.files[0]; if (!f) return;
    var r = new FileReader();
    r.onload = function () { $('manualLyrics').value = String(r.result); toast('文件已读入'); };
    r.readAsText(f, 'utf-8');
  };

  /* 联网搜索：LRCLIB，取回纯文本歌词后转简体 */
  var lyricsSearch = null;
  function getSearcher() {
    if (!lyricsSearch) lyricsSearch = Core.LyricsSearch.create({ timeoutMs: 9000 });
    return lyricsSearch;
  }
  function renderSearchResults(list) {
    var box = $('searchResults');
    if (!list.length) {
      box.innerHTML = '<div class="note">没搜到，换个写法，或直接粘贴歌词</div>';
      return;
    }
    box.innerHTML = list.map(function (s, i) {
      return '<button class="song-item" data-i="' + i + '"><span class="song-title">' + esc(Core.T2S.convert(s.title)) +
        '</span><span class="song-artist">' + esc(Core.T2S.convert(s.artist || '')) + '</span></button>';
    }).join('');
    box.querySelectorAll('.song-item').forEach(function (b) {
      b.onclick = function () { loadSong(list[+b.dataset.i]); };
    });
  }
  async function doSearch() {
    var q = $('searchQ').value.trim();
    if (!q) return toast('先输入歌名');
    var btn = $('btnSearch');
    btn.disabled = true; btn.textContent = '搜索中';
    $('searchResults').innerHTML = '';
    try {
      var list = await getSearcher().search(q, { limit: 10 });
      var seen = {};
      list = list.filter(function (s) {
        var k = Core.T2S.convert(s.title) + '|' + Core.T2S.convert(s.artist);
        if (seen[k]) return false;
        seen[k] = true;
        return true;
      });
      renderSearchResults(list);
    } catch (e) {
      $('searchResults').innerHTML = '<div class="note bad">' + esc(e.message) + '</div>';
    } finally {
      btn.disabled = false; btn.textContent = '搜索';
    }
  }
  $('btnSearch').onclick = doSearch;
  $('searchQ').addEventListener('keydown', function (e) { if (e.key === 'Enter') doSearch(); });

  function loadSong(s) {
    var text = getSearcher().lyricsOf(s);
    if (!text) return toast('这首没有歌词');
    if (state.lines.length && !confirm('替换当前歌词？')) return;
    text = Core.T2S.convert(text);
    var n = P.setLyrics(state, dict || D.load({}), text);
    if (!n) return toast('没有歌词内容');
    state.meta.song = state.meta.song || Core.T2S.convert(s.title);
    state.meta.singer = state.meta.singer || Core.T2S.convert(s.artist);
    scheduleSave(); gotoStep(3);
    setTimeout(function () { renderAll(); }, 0);
    toast('已载入 ' + n + ' 行');
  }

  /* ---------------- 第④步 ---------------- */
  function renderMeta() {
    $('mSong').value = state.meta.song || ''; $('mSinger').value = state.meta.singer || '';
    $('mTeacher').value = state.meta.teacher || ''; $('mTranslator').value = state.meta.translator || '';
    $('mDate').value = state.meta.date || ''; renderQr();
  }
  [['mSong', 'song'], ['mSinger', 'singer'], ['mTeacher', 'teacher'], ['mTranslator', 'translator'], ['mDate', 'date']]
    .forEach(function (pair) {
      $(pair[0]).onchange = function () { state.meta[pair[1]] = $(pair[0]).value; scheduleSave(); };
    });
  $('btnQr').onclick = function () { $('qrFile').click(); };
  $('qrFile').onchange = function (e) {
    var f = e.target.files[0]; if (!f) return;
    var r = new FileReader();
    r.onload = function () { state.settings.qr = String(r.result); renderQr(); scheduleSave(); toast('二维码已保存'); };
    r.readAsDataURL(f);
  };
  function renderQr() {
    $('qrBox').innerHTML = state.settings.qr ? '<img class="qr-preview" src="' + state.settings.qr + '">' : '<div class="note">未设置</div>';
  }

  function renderPreflight() {
    if (!dict) return;
    var p = Ex.preflight(state, dict);
    var html = '共 <b>' + p.lines + '</b> 行 · <b>' + p.tokens + '</b> 个词位 · 已匹配 <b>' + p.matched + '</b> · 人工 <b>' + p.manual + '</b>';
    if (p.unmatched.length) {
      html += '<div class="bad">未匹配 ' + p.unmatched.length + ' 处：' +
        p.unmatched.slice(0, 8).map(function (x) { return '第' + x.line + '行「' + esc(x.text) + '」'; }).join('、') +
        (p.unmatched.length > 8 ? ' …' : '') + '</div>';
    }
    if (p.pending.length) html += '<div>待补资源 ' + p.pending.length + ' 处：' + p.pending.slice(0, 6).map(function (x) { return esc(x.text); }).join('、') + '</div>';
    if (p.missingMedia.length) html += '<div>有词目但没有动作图 ' + p.missingMedia.length + ' 处</div>';
    if (p.skipped.length) html += '<div>已标「不打」' + p.skipped.length + ' 处（导出时省略）</div>';
    if (p.duplicates.length) html += '<div>重复句 ' + p.duplicates.length + ' 行（勾选「重复句只留歌词」后只导歌词）</div>';
    if (!p.ready) html += '<div class="bad">还没有可导出的内容。</div>';
    $('preflight').innerHTML = html;
    $('btnDocx').disabled = !p.ready;
    $('btnCsv').disabled = !p.ready;
  }

  async function fetchImageBase64(url) {
    var r = await fetch(url);
    if (!r.ok) throw new Error('图片读取失败 ' + url);
    var b = await r.blob();
    return await new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onload = function () { res({ data: String(fr.result).split(',')[1], type: b.type }); };
      fr.onerror = rej; fr.readAsDataURL(b);
    });
  }

  $('btnDocx').onclick = async function () {
    var p = Ex.preflight(state, dict);
    if (!p.ready) return toast('还没有可导出的内容');
    if ((p.unmatched.length || p.pending.length || p.missingMedia.length) &&
      !confirm('还有 ' + (p.unmatched.length + p.pending.length + p.missingMedia.length) + ' 处未匹配/待补，导出的 Word 会用红字〔待定〕或灰字〔待补〕标出。继续导出？')) return;
    var btn = this; btn.disabled = true;
    toast('正在生成 Word…');
    try {
      if (!window.docx) throw new Error('Word 导出库未加载（vendor/docx-8.5.0.umd.js）');
      var blob = await Ex.buildDocx(state, { docx: window.docx, dict: dict, getImage: fetchImageBase64 });
      download(blob, (state.meta.song || '手语') + '讲义.docx');
      toast('已导出 Word ✓');
    } catch (e) {
      console.error(e); toast('导出失败：' + e.message);
    } finally { btn.disabled = false; }
  };

  $('btnCsv').onclick = function () {
    var csv = Ex.buildReviewCsv(state, dict);
    var blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
    download(blob, (state.meta.song || '手语') + '校对清单.csv');
    toast('已导出校对清单');
  };

  $('btnSaveJson').onclick = function () {
    var blob = new Blob([JSON.stringify(P.toJSON(state), null, 1)], { type: 'application/json' });
    download(blob, (state.meta.song || '讲义') + '_工程.json');
    toast('已导出工程 JSON');
  };

  $('btnNew').onclick = function () {
    var song = $('newSong').value.trim();
    if (!song) return toast('先填歌曲名');
    if (state.lines.length && !confirm('当前讲义有 ' + state.lines.length + ' 行，新建会清空编辑区（旧内容会留在草稿里，可在第①步找回）。继续？')) return;
    state = P.create(song);
    $('manualLyrics').value = '';
    saveJSON('sl_project_v2', P.toJSON(state));
    gotoStep(2);
  };

  $('btnImport').onclick = function () { $('importFile').click(); };
  $('importFile').onchange = function (e) {
    var f = e.target.files[0]; if (!f) return;
    var r = new FileReader();
    r.onload = function () {
      try {
        var json = JSON.parse(String(r.result));
        var migrated = P.normalize(json, dict);
        state = migrated;
        renderAll(); gotoStep(3);
        toast(migrated.migrated ? '工程已载入（迁移人工修订 ' + migrated.migrated.overrides + ' 处）' : '工程已载入');
        scheduleSave();
      } catch (err) { toast('文件不是有效工程 JSON：' + err.message); }
    };
    r.readAsText(f, 'utf-8');
  };

  /* ---------------- 词库弹窗 ---------------- */
  $('navDict').onclick = function () {
    renderDictStats(); renderDictList(''); $('dictMask').classList.add('show');
  };
  $('btnCloseDict').onclick = function () { $('dictMask').classList.remove('show'); };
  $('dictMask').onclick = function (e) { if (e.target === $('dictMask')) $('dictMask').classList.remove('show'); };
  $('dictSearch').oninput = function () { renderDictList($('dictSearch').value); };
  $('dictStatus').onchange = function () { renderDictList($('dictSearch').value); };
  $('dictSearch').addEventListener('keydown', function (e) { if (e.key === 'Enter') e.preventDefault(); });

  function renderDictStats() {
    if (!dict) { $('dictStats').textContent = '词库未加载'; return; }
    var s = dict.stats();
    $('dictStats').textContent = '共 ' + s.total + ' 条 · 待校对 ' + (s.byStatus.needs_review || 0) +
      ' · 来源已核 ' + (s.byStatus.source_checked || 0) + ' · 已校对 ' + (s.byStatus.approved || 0) +
      ' · 待补资源 ' + (s.byStatus.missing_media || 0) + ' · 有备选图 ' + s.withAlts + ' 条';
  }

  function renderDictList(q) {
    if (!dict) return;
    var keys = dict.search(q, { status: $('dictStatus').value, limit: 300 });
    $('dictList').innerHTML = keys.map(function (w) {
      var e = dict.get(w);
      var url = e.img ? (e.data ? e.img : 'signs/' + e.img) : null;
      var pic = url ? '<img src="' + esc(url) + '" loading="lazy">' : '<img alt="待补" style="background:#f1f3f1">';
      return '<div class="dict-item" data-w="' + esc(w) + '">' + pic + '<div class="w">' + esc(w) + '</div>' +
        '<div class="st st-' + esc(e.review_status) + '">' + esc(dict.statusLabels[e.review_status] || e.review_status) + '</div></div>';
    }).join('') || '<div class="note">没有匹配的词条</div>';
    document.querySelectorAll('#dictList .dict-item').forEach(function (d) { d.onclick = function () { renderDictDetail(d.dataset.w); }; });
  }

  function renderDictDetail(w) {
    var e = dict.get(w); if (!e) return;
    ui.dictWord = w;
    var reg = e.source && e.source.registry_id ? sources[e.source.registry_id] : null;
    var html = '<div style="border-top:1px solid var(--border);padding-top:8px">' +
      '<b>' + esc(w) + '</b> · ' + esc(dict.statusLabels[e.review_status] || e.review_status) +
      '<br>来源：' + esc((e.source && (e.source.files || []).join('、')) || '未登记') +
      (reg ? '（' + esc(reg.name) + '）' : '') +
      '<br>备选图：' + e.alts.length + ' 张' + (e.gloss ? '<br>释义：' + esc(e.gloss) : '') +
      (e.notes ? '<br>备注：' + esc(e.notes) : '') +
      '<div style="margin-top:8px">教师终审：' +
      '<button class="btn small ghost" data-review="approved">标为已校对</button>' +
      '<button class="btn small ghost" data-review="source_checked">标为来源已核</button>' +
      '<button class="btn small ghost" data-review="needs_review">标回待校对</button></div></div>';
    $('dictDetail').innerHTML = html;
    document.querySelectorAll('[data-review]').forEach(function (b) {
      b.onclick = function () { setReview(w, b.dataset.review); };
    });
  }

  function setReview(w, status) {
    reviews[w] = { status: status, at: new Date().toISOString() };
    saveJSON('sl_reviews', reviews);
    rebuildDict();
    renderDictStats(); renderDictList($('dictSearch').value); renderDictDetail(w);
    renderAll();
    toast('「' + w + '」已标为' + dict.statusLabels[status]);
  }

  $('btnWordImg').onclick = function () { $('wordImgFile').click(); };
  $('wordImgFile').onchange = function (e) {
    var f = e.target.files[0]; if (!f) return;
    var r = new FileReader();
    r.onload = function () {
      ui.pendingImg = String(r.result);
      $('newWordPreview').innerHTML = '<img src="' + ui.pendingImg + '" style="height:56px;border:1px solid #ddd;border-radius:6px;margin-top:6px">';
    };
    r.readAsDataURL(f);
  };

  $('btnAddWord').onclick = function () {
    if (!dict) return toast('词库未加载');
    var w = D.normalizeWord($('newWord').value);
    var src = $('newWordSource').value.trim();
    if (!w) return toast('先填词');
    if (!src) return toast('请写来源（哪份讲义/哪本书/哪次确认）——没有来源的词不进词库');
    if (dict.get(w)) return toast('词库里已有「' + w + '」，没有覆盖；要改图请到对应词条处理');
    var hadImg = !!ui.pendingImg;
    userExtra[w] = {
      img: ui.pendingImg || null,
      alts: [],
      data: hadImg,              // 内嵌 dataURL，不能拼 signs/ 前缀
      source: { type: 'user', registry_id: null, files: [src], note: '手工添加', checked_at: D.today() },
      review_status: hadImg ? 'needs_review' : 'missing_media',
      notes: ''
    };
    saveJSON('sl_extra_v2', userExtra);
    rebuildDict();
    $('newWord').value = ''; $('newWordSource').value = ''; $('newWordPreview').innerHTML = ''; ui.pendingImg = null;
    renderDictStats(); renderDictList($('dictSearch').value);
    renderAll();
    toast('已添加「' + w + '」' + (hadImg ? '' : '（待补资源）'));
  };

  $('btnExportExtra').onclick = function () {
    var blob = new Blob([JSON.stringify(userExtra, null, 1)], { type: 'application/json' });
    download(blob, '补充词库.json');
  };

  /* ---------------- 键盘 ---------------- */
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    ['dictMask', 'pickMask', 'suggestMask'].forEach(function (id) { $(id).classList.remove('show'); });
  });

  // 首屏
  renderAll();
})();
