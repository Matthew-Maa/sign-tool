/* 联网搜歌词：LRCLIB 开放歌词库（无需 key，CORS 允许浏览器直接调用）
 * 只做“搜索 + 取回纯文本歌词”，不抓网页、不绕版权库。
 * 接口：GET https://lrclib.net/api/search?q=<关键词>
 */
(function (root) {
  'use strict';
  var Core = root.SignCore || (root.SignCore = {});

  var ENDPOINT = 'https://lrclib.net/api/search';

  function text(v) { return v === null || v === undefined ? '' : String(v); }
  function norm(s) { return text(s).toLowerCase().replace(/\s+/g, ''); }

  function stripLrc(s) {
    return text(s).replace(/\[[^\]]*\]/g, '').replace(/\r/g, '');
  }

  function normalizeItem(x) {
    if (!x || x.instrumental) return null;
    var title = text(x.trackName || x.name);
    var artist = text(x.artistName);
    var plain = text(x.plainLyrics);
    var synced = text(x.syncedLyrics);
    if (!title) return null;
    if (!plain && !synced) return null;
    return {
      id: x.id,
      title: title,
      artist: artist,
      album: text(x.albumName),
      duration: typeof x.duration === 'number' ? x.duration : null,
      plain: plain,
      synced: synced,
      source: 'LRCLIB'
    };
  }

  function relevance(item, q) {
    var t = norm(item.title), nq = norm(q);
    if (!nq) return 5;
    if (t === nq) return 0;
    if (t.indexOf(nq) === 0) return 1;
    if (t.indexOf(nq) >= 0) return 2;
    if (norm(item.artist).indexOf(nq) >= 0) return 3;
    return 4;
  }

  function create(opts) {
    opts = opts || {};
    var fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    var endpoint = opts.endpoint || ENDPOINT;
    var timeoutMs = opts.timeoutMs || 9000;

    async function search(query, o) {
      o = o || {};
      if (!fetchImpl) throw new Error('当前浏览器不支持联网搜索');
      var q = text(query).trim();
      if (!q) throw new Error('先输入歌名');
      var url = endpoint + '?q=' + encodeURIComponent(q);
      var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs) : null;
      var res;
      try {
        res = await fetchImpl(url, {
          headers: { 'Accept': 'application/json' },
          signal: ctrl ? ctrl.signal : undefined
        });
      } catch (e) {
        throw new Error('搜索服务连不上，检查网络后重试，或直接粘贴歌词');
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (!res.ok) throw new Error('搜索服务返回 ' + res.status + '，可以直接粘贴歌词');
      var data;
      try { data = await res.json(); } catch (e) { throw new Error('搜索返回格式异常，可以直接粘贴歌词'); }
      if (!Array.isArray(data)) throw new Error('搜索返回格式异常，可以直接粘贴歌词');

      var seen = {}, list = [];
      data.forEach(function (x) {
        var it = normalizeItem(x);
        if (!it) return;
        var key = norm(it.title) + '|' + norm(it.artist);
        if (seen[key]) return;
        seen[key] = true;
        list.push(it);
      });
      list.sort(function (a, b) {
        var ra = relevance(a, q), rb = relevance(b, q);
        return ra !== rb ? ra - rb : 0;
      });
      return list.slice(0, Math.max(1, Math.min(12, o.limit || 10)));
    }

    function lyricsOf(item) {
      if (!item) return '';
      var s = item.plain || stripLrc(item.synced || '');
      return s.replace(/\r/g, '').split('\n').map(function (x) { return x.trim(); }).join('\n').trim();
    }

    return { search: search, lyricsOf: lyricsOf, endpoint: endpoint };
  }

  Core.LyricsSearch = { create: create, normalizeItem: normalizeItem, relevance: relevance, stripLrc: stripLrc };
  if (typeof module !== 'undefined' && module.exports) module.exports = Core.LyricsSearch;
})(typeof globalThis !== 'undefined' ? globalThis : this);
