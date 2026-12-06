/* 手语讲义工坊 · 分词与匹配模块
 * 职责：把一行歌词切成 token（词 / 未匹配片段 / 标点 / 人工处理结果），并做人工作者修订的套用。
 * 关键点：未匹配的连续字必须成为 token，不能再被悄悄丢掉——否则界面会出现“0 未匹配”的假绿。
 */
(function (root) {
  'use strict';
  var Core = root.SignCore || (root.SignCore = {});
  var WORD_CHAR = /[\u3400-\u9fffA-Za-z0-9]/;

  function isWordChar(c) { return !!c && WORD_CHAR.test(c); }
  function text(v) { return v === null || v === undefined ? '' : String(v); }

  function findAt(s, i, dict, cache) {
    if (cache[i] !== undefined) return cache[i];
    var max = Math.min(dict.maxLen || 1, s.length - i);
    var hit = null;
    for (var L = max; L >= 1; L--) {
      var surface = s.substr(i, L);
      var term = dict.resolve(surface);
      if (term) { hit = { surface: surface, term: term }; break; }
    }
    cache[i] = hit;
    return hit;
  }

  function tokenize(line, dict) {
    var s = text(line);
    var tokens = [], cache = {}, i = 0;
    while (i < s.length) {
      var c = s[i];
      if (!isWordChar(c)) {
        var j = i + 1;
        while (j < s.length && !isWordChar(s[j])) j++;
        tokens.push({ type: 'sep', text: s.slice(i, j) });
        i = j;
        continue;
      }
      var hit = findAt(s, i, dict, cache);
      if (hit) {
        var e = dict.get(hit.term);
        tokens.push({
          type: 'match', surface: hit.surface, term: hit.term,
          img: e ? e.img : null,
          missingMedia: !(e && (e.data || e.img)),
          origin: 'auto'
        });
        i += hit.surface.length;
        continue;
      }
      // 连续未匹配字：直到下一个能匹配的词或标点
      var k = i + 1;
      while (k < s.length && isWordChar(s[k]) && !findAt(s, k, dict, cache)) k++;
      tokens.push({ type: 'unmatched', text: s.slice(i, k), origin: 'auto' });
      i = k;
    }
    return tokens;
  }

  // 同一行里第 n 次出现的“词/片段”作为修订锚点：
  //   匹配词 -> m|词#序号；未匹配片段 -> u|片段#序号
  // 这样改歌词时，人工改过的词仍能按“词 + 第几次出现”找回来。
  function anchorOf(token, n) {
    if (token.type === 'match') return 'm|' + token.term + '#' + n;
    if (token.type === 'unmatched') return 'u|' + token.text + '#' + n;
    return null;
  }

  function applyOverrides(tokens, overrides, dict) {
    overrides = overrides || {};
    var counts = {}, out = [];
    tokens.forEach(function (t, rawIndex) {
      t.rawIndex = rawIndex;
      if (t.type === 'sep') { out.push(t); return; }
      var base = t.type === 'match' ? 'm|' + t.term : 'u|' + t.text;
      var n = counts[base] || 0;
      counts[base] = n + 1;
      var ov = overrides[base + '#' + n];
      if (!ov) { out.push(t); return; }
      if (ov.action === 'delete') return;
      if (ov.action === 'skip') {
        out.push({ type: 'skip', text: t.type === 'match' ? t.surface : t.text, origin: 'user', rawIndex: rawIndex });
        return;
      }
      if (ov.action === 'pending') {
        out.push({ type: 'pending', text: ov.w || (t.type === 'match' ? t.surface : t.text), w: ov.w || null, origin: 'user', rawIndex: rawIndex });
        return;
      }
      if (ov.action === 'replace') {
        var term = ov.term && dict.get(ov.term) ? ov.term : null;
        var e = term ? dict.get(term) : null;
        var img = ov.img !== undefined && ov.img !== null ? ov.img : (e ? e.img : null);
        out.push({
          type: 'manual',
          surface: ov.w || (e ? term : ''),
          term: term,
          img: img,
          missingMedia: !(img || (e && (e.data || e.img))),
          origin: 'user',
          rawIndex: rawIndex,
          note: ov.note || ''
        });
        return;
      }
      out.push(t);
    });
    return out;
  }

  function surfaceOf(t) {
    if (!t) return '';
    if (t.type === 'match') return t.surface;
    if (t.type === 'manual') return t.surface;
    return t.text || '';
  }

  function stats(tokens) {
    var s = { tokens: 0, matched: 0, unmatched: 0, manual: 0, skipped: 0, pending: 0, sep: 0, unmatchedTexts: [], missingMedia: 0 };
    (tokens || []).forEach(function (t) {
      if (t.type === 'sep') { s.sep++; return; }
      s.tokens++;
      if (t.type === 'match') { s.matched++; if (t.missingMedia) s.missingMedia++; }
      else if (t.type === 'manual') { s.manual++; if (t.missingMedia) s.missingMedia++; }
      else if (t.type === 'unmatched') { s.unmatched++; s.unmatchedTexts.push(t.text); }
      else if (t.type === 'skip') s.skipped++;
      else if (t.type === 'pending') s.pending++;
    });
    return s;
  }

  Core.Matcher = {
    tokenize: tokenize,
    applyOverrides: applyOverrides,
    anchorOf: anchorOf,
    surfaceOf: surfaceOf,
    stats: stats,
    isWordChar: isWordChar
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Core.Matcher;
})(typeof globalThis !== 'undefined' ? globalThis : this);
