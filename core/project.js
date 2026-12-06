/* 手语讲义工坊 · 工程（讲义）数据模型
 * 只存“歌词原文 + 人工修订锚点”，token 每次由 Matcher 现算：
 * 这样重新匹配不会冲掉人工改动，也不会出现 tokens 与文本不同步。
 */
(function (root) {
  'use strict';
  var Core = root.SignCore || (root.SignCore = {});
  var M = Core.Matcher;

  var SCHEMA = 2;
  var seq = 0;

  function today() { return new Date().toISOString().slice(0, 10); }
  function uid() { seq += 1; return 'l' + Date.now().toString(36) + seq.toString(36); }
  function deepCopy(o) { return JSON.parse(JSON.stringify(o)); }

  function create(song) {
    return {
      schema_version: SCHEMA,
      meta: { song: song || '', singer: '', teacher: '', translator: '', date: today() },
      settings: { omitRepeat: false, qr: '', matchMissingMedia: false },
      lines: [],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };
  }

  function newLine(text) {
    return { id: uid(), text: text || '', overrides: {}, extras: [] };
  }

  function ensure(state) {
    state.meta = state.meta || { song: '', singer: '', teacher: '', translator: '', date: today() };
    state.settings = state.settings || { omitRepeat: false, qr: '', matchMissingMedia: false };
    state.lines = (state.lines || []).map(function (l) {
      if (typeof l === 'string') return newLine(l);
      l.id = l.id || uid();
      l.overrides = l.overrides || {};
      l.extras = Array.isArray(l.extras) ? l.extras : [];
      l.text = l.text || '';
      return l;
    });
    state.schema_version = SCHEMA;
    return state;
  }

  function tokensOf(state, dict, i) {
    var line = state.lines[i];
    if (!line) return [];
    var tokens = M.applyOverrides(M.tokenize(line.text, dict), line.overrides, dict);
    // “＋加词”是歌词里没有、但讲义要打出来的词（类标记等），附在行尾
    (line.extras || []).forEach(function (x, k) {
      var term = x.term && dict.get(x.term) ? x.term : (dict.resolve(x.w) || null);
      var e = term ? dict.get(term) : null;
      var img = x.img || (e ? e.img : null);
      tokens.push({
        type: 'manual', surface: x.w, term: term, img: img,
        missingMedia: !(img || (e && (e.data || e.img))),
        origin: 'user', extraIndex: k, note: x.note || '人工加词'
      });
    });
    return tokens;
  }

  function addExtra(state, i, item) {
    var line = state.lines[i];
    if (!line) return;
    line.extras = line.extras || [];
    line.extras.push({ w: item.w, term: item.term || null, img: item.img || null, note: item.note || '' });
  }

  function removeExtra(state, i, k) {
    var line = state.lines[i];
    if (!line || !line.extras) return;
    line.extras.splice(k, 1);
  }

  function statsOf(state, dict) {
    var total = { lines: 0, tokens: 0, matched: 0, unmatched: 0, manual: 0, skipped: 0, pending: 0, missingMedia: 0, duplicates: 0, todo: 0 };
    var seenText = {};
    (state.lines || []).forEach(function (line, i) {
      var s = M.stats(tokensOf(state, dict, i));
      total.lines++;
      total.tokens += s.tokens;
      total.matched += s.matched;
      total.unmatched += s.unmatched;
      total.manual += s.manual;
      total.skipped += s.skipped;
      total.pending += s.pending;
      total.missingMedia += s.missingMedia;
      if (seenText[line.text]) total.duplicates++;
      seenText[line.text] = true;
    });
    total.todo = total.unmatched;
    return total;
  }

  function sameBase(a, b) {
    var ka = a.type === 'match' ? 'm|' + a.term : a.type === 'unmatched' ? 'u|' + a.text : null;
    var kb = b.type === 'match' ? 'm|' + b.term : b.type === 'unmatched' ? 'u|' + b.text : null;
    return ka !== null && ka === kb;
  }

  // 由“原始 token 下标”算出锚点键（同一词第 n 次出现）
  function anchorAt(rawTokens, rawIndex) {
    var t = rawTokens[rawIndex];
    if (!t || (t.type !== 'match' && t.type !== 'unmatched')) return null;
    var n = 0;
    for (var k = 0; k < rawIndex; k++) if (sameBase(rawTokens[k], t)) n++;
    return M.anchorOf(t, n);
  }

  function record(state, dict, lineIndex, rawIndex, action, payload) {
    var line = state.lines[lineIndex];
    if (!line) throw new Error('行号不存在：' + lineIndex);
    if (!line.overrides) line.overrides = {};
    var raw = M.tokenize(line.text, dict);
    var key = anchorAt(raw, rawIndex);
    if (!key) return null;
    if (action === 'reset') { delete line.overrides[key]; return key; }
    line.overrides[key] = Object.assign({ action: action }, payload || {});
    line.updated_at = new Date().toISOString();
    return key;
  }

  function setText(state, dict, lineIndex, text) {
    var line = state.lines[lineIndex];
    if (!line) return;
    line.text = text == null ? '' : String(text);
    // 修订锚点跟着“词 + 第几次出现”走，不因文本变化批量清空；
    // 失效锚点保留：万一歌词改回来，人工改动也回来。
  }

  function addLine(state, text) { state.lines.push(newLine(text)); return state.lines[state.lines.length - 1]; }

  function removeLine(state, i) { state.lines.splice(i, 1); }

  function clearOverrides(state, i) {
    if (state.lines[i]) state.lines[i].overrides = {};
  }

  function clearAllOverrides(state) {
    state.lines.forEach(function (l) { l.overrides = {}; });
  }

  function overrideCount(state) {
    return (state.lines || []).reduce(function (n, l) { return n + Object.keys(l.overrides || {}).length; }, 0);
  }

  function activeOverrideCount(state, dict, i) {
    var line = state.lines[i];
    if (!line) return 0;
    var raw = M.tokenize(line.text, dict), keys = {};
    raw.forEach(function (t, idx) {
      var k = anchorAt(raw, idx);
      if (k) keys[k] = true;
    });
    return Object.keys(line.overrides || {}).filter(function (k) { return keys[k]; }).length;
  }

  function isDuplicate(state, i) {
    var line = state.lines[i];
    if (!line || !line.text) return false;
    for (var k = 0; k < i; k++) if (state.lines[k].text === line.text) return true;
    return false;
  }

  function setLyrics(state, dict, text) {
    var lines = String(text || '').split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
    state.lines = lines.map(function (t) { return newLine(t); });
    return state.lines.length;
  }

  // 旧工程（v1）：lines[].tokens 里可能有人工换图 / “空”标记，尽量迁移成 overrides
  function migrate(old, dict) {
    var st = create((old && old.meta && old.meta.song) || '');
    if (old && old.meta) st.meta = Object.assign(st.meta, old.meta);
    if (old && old.settings) st.settings = Object.assign(st.settings, old.settings);
    var migrated = 0, dropped = 0;
    (old && old.lines ? old.lines : []).forEach(function (ol) {
      var line = newLine(ol.text || '');
      var oldTokens = Array.isArray(ol.tokens) ? ol.tokens : [];
      if (oldTokens.length) {
        var raw = M.tokenize(line.text, dict);
        var cursor = 0;
        oldTokens.forEach(function (ot) {
          var w = Core.Dict.normalizeWord(ot && (ot.w || ot.surface));
          if (!w) return;
          var found = -1;
          for (var k = cursor; k < raw.length; k++) {
            if (raw[k].type === 'match' && raw[k].term === w) { found = k; break; }
          }
          if (found < 0) { dropped++; return; }
          cursor = found + 1;
          var e = dict.get(w);
          if (ot.empty) {
            line.overrides[M.anchorOf(raw[found], 0)] = { action: 'skip', note: '由旧工程迁移' };
            migrated++;
          } else if (!e || (ot.img && e.img !== ot.img)) {
            line.overrides[M.anchorOf(raw[found], 0)] = {
              action: 'replace', w: w, term: e ? w : null,
              img: ot.img || (e ? e.img : null), note: '由旧工程迁移'
            };
            migrated++;
          }
        });
      }
      st.lines.push(line);
    });
    if (!st.lines.length && old && Array.isArray(old.lines)) st.lines = old.lines.map(function (l) { return newLine(l.text || ''); });
    st.migrated = { overrides: migrated, dropped: dropped };
    return st;
  }

  function normalize(json, dict) {
    if (!json || typeof json !== 'object') throw new Error('不是有效的工程 JSON');
    if (json.schema_version === SCHEMA && Array.isArray(json.lines)) return ensure(deepCopy(json));
    return migrate(json, dict);
  }

  function toJSON(state) {
    return {
      schema_version: SCHEMA,
      meta: deepCopy(state.meta),
      settings: deepCopy(state.settings),
      lines: state.lines.map(function (l) { return { id: l.id, text: l.text, overrides: deepCopy(l.overrides || {}), extras: deepCopy(l.extras || []) }; }),
      exported_at: new Date().toISOString()
    };
  }

  Core.Project = {
    SCHEMA: SCHEMA,
    create: create,
    newLine: newLine,
    ensure: ensure,
    tokensOf: tokensOf,
    statsOf: statsOf,
    record: record,
    anchorAt: anchorAt,
    setText: setText,
    addLine: addLine,
    removeLine: removeLine,
    addExtra: addExtra,
    removeExtra: removeExtra,
    clearOverrides: clearOverrides,
    clearAllOverrides: clearAllOverrides,
    overrideCount: overrideCount,
    activeOverrideCount: activeOverrideCount,
    isDuplicate: isDuplicate,
    setLyrics: setLyrics,
    migrate: migrate,
    normalize: normalize,
    toJSON: toJSON
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Core.Project;
})(typeof globalThis !== 'undefined' ? globalThis : this);
