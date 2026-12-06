/* 手语讲义工坊 · 词典模块
 * 职责：加载/规整词条、别名解析、检索、来源与校对状态。
 * 不碰 DOM、不碰网络；浏览器挂到 globalThis.SignCore.Dict，Node 下可 require。
 * 兼容两种数据格式：
 *   v1: { "词": {img, alts} }
 *   v2: { schema_version:2, status_labels:{}, entries:{ "词": {img, alts, gloss, aliases, source, review_status, notes} } }
 */
(function (root) {
  'use strict';
  var Core = root.SignCore || (root.SignCore = {});

  var STATUS_LABELS = {
    approved: '已校对',
    source_checked: '来源已核',
    needs_review: '待校对',
    missing_media: '待补资源'
  };

  function text(v) { return v === null || v === undefined ? '' : String(v); }

  // 去掉 BOM、所有空白：歌词匹配按连续汉字比较，词条里不该有空格
  function normalizeWord(v) {
    return text(v).replace(/\uFEFF/g, '').replace(/\s+/g, '').trim();
  }

  function today() { return new Date().toISOString().slice(0, 10); }

  function normalizeEntry(raw) {
    raw = raw || {};
    var img = text(raw.img);
    var e = {
      img: img || null,
      alts: Array.isArray(raw.alts) ? raw.alts.filter(Boolean).map(text) : [],
      gloss: text(raw.gloss),
      aliases: Array.isArray(raw.aliases) ? raw.aliases.map(normalizeWord).filter(Boolean) : [],
      source: raw.source || null,
      review_status: raw.review_status || (img ? 'needs_review' : 'missing_media'),
      notes: text(raw.notes)
    };
    if (raw.data) e.data = true; // v1 用户补充词库：img 是 base64 dataURL
    if (!e.img && e.review_status !== 'missing_media') e.review_status = 'missing_media';
    return e;
  }

  function mergeInto(target, src) {
    src.alts.forEach(function (a) { if (target.img !== a && target.alts.indexOf(a) < 0) target.alts.push(a); });
    if (!target.gloss && src.gloss) target.gloss = src.gloss;
    src.aliases.forEach(function (a) { if (target.aliases.indexOf(a) < 0) target.aliases.push(a); });
    if (src.notes && target.notes.indexOf(src.notes) < 0) target.notes = (target.notes ? target.notes + '；' : '') + src.notes;
    if (!target.source && src.source) target.source = src.source;
    if (target.review_status === 'missing_media' && src.review_status !== 'missing_media') target.review_status = src.review_status;
  }

  function create(entries, opts) {
    opts = opts || {};
    var table = {}, order = [];
    Object.keys(entries || {}).forEach(function (k) {
      var w = normalizeWord(k);
      if (!w) return;
      var e = normalizeEntry(entries[k]);
      if (table[w]) mergeInto(table[w], e);
      else { table[w] = e; order.push(w); }
    });

    var aliasMap = {};
    order.forEach(function (w) {
      table[w].aliases.forEach(function (a) {
        if (!table[a] && !aliasMap[a]) aliasMap[a] = w;
      });
    });

    var maxLen = 1;
    order.forEach(function (w) { if (w.length > maxLen) maxLen = w.length; });
    Object.keys(aliasMap).forEach(function (a) { if (a.length > maxLen) maxLen = a.length; });

    var dict = {
      version: opts.version || 1,
      entries: table,
      order: order,
      terms: order,
      aliasMap: aliasMap,
      maxLen: maxLen,
      statusLabels: STATUS_LABELS
    };

    dict.size = function () { return order.length; };

    dict.get = function (term) { return table[term] || null; };

    // 表面形式 -> 词条键（别名也能落回主词条）
    dict.resolve = function (surface) {
      if (table[surface]) return surface;
      return aliasMap[surface] || null;
    };

    dict.hasMedia = function (term) {
      var e = table[term];
      return !!(e && (e.data || e.img));
    };

    dict.mediaOf = function (term) {
      var e = table[term];
      if (!e) return null;
      if (e.data) return e.img;
      return e.img ? 'signs/' + e.img : null;
    };

    dict.statusOf = function (term) {
      var e = table[term];
      return e ? e.review_status : null;
    };

    dict.statusLabel = function (term) {
      var s = dict.statusOf(term);
      return STATUS_LABELS[s] || s || '';
    };

    dict.stats = function () {
      var byStatus = {}, missing = [], withAlts = 0, sources = {};
      order.forEach(function (w) {
        var e = table[w];
        byStatus[e.review_status] = (byStatus[e.review_status] || 0) + 1;
        if (!dict.hasMedia(w)) missing.push(w);
        if (e.alts.length) withAlts++;
        var sid = e.source && e.source.registry_id;
        if (sid) sources[sid] = (sources[sid] || 0) + 1;
        else sources['(无来源)'] = (sources['(无来源)'] || 0) + 1;
      });
      return { total: order.length, byStatus: byStatus, missingMedia: missing, withAlts: withAlts, sources: sources };
    };

    // 检索：词、gloss、别名、备注、来源文件名都能搜到
    dict.search = function (q, o) {
      o = o || {};
      var needle = text(q).trim().toLowerCase();
      var status = o.status || 'all';
      var limit = o.limit || 60;
      var out = [];
      order.forEach(function (w) {
        var e = table[w];
        if (status !== 'all' && e.review_status !== status) return;
        if (needle) {
          var hay = [w, e.gloss].concat(e.aliases, [e.notes], (e.source && e.source.files) || []).join(' ').toLowerCase();
          if (hay.indexOf(needle) < 0) return;
        }
        out.push(w);
      });
      out.sort(function (a, b) {
        if (needle) {
          var sa = a.indexOf(needle) === 0 ? 0 : (a.indexOf(needle) > 0 ? 1 : 2);
          var sb = b.indexOf(needle) === 0 ? 0 : (b.indexOf(needle) > 0 ? 1 : 2);
          if (sa !== sb) return sa - sb;
        }
        if (a.length !== b.length) return a.length - b.length;
        return a.localeCompare(b, 'zh');
      });
      return out.slice(0, limit);
    };

    // 合并用户补充词库（localStorage 里的 EXTRA）：补充词条优先
    dict.withExtra = function (extra) {
      var merged = {};
      order.forEach(function (w) { merged[w] = table[w]; });
      Object.keys(extra || {}).forEach(function (k) {
        var w = normalizeWord(k);
        if (!w) return;
        var e = normalizeEntry(extra[k]);
        if (merged[w]) {
          // 用户补的图优先，但保留原词条来源
          var base = normalizeEntry(merged[w]);
          base.img = e.img || base.img;
          base.alts = base.alts.concat(e.alts).filter(function (x, i, arr) { return arr.indexOf(x) === i; });
          base.notes = [base.notes, e.notes].filter(Boolean).join('；');
          if (e.data) base.data = true;
          merged[w] = base;
        } else {
          merged[w] = e;
        }
      });
      return create(merged, { version: dict.version });
    };

    return dict;
  }

  function load(json) {
    if (!json) throw new Error('词库为空');
    if (json.entries) return create(json.entries, { version: json.schema_version || 2 });
    return create(json, { version: 1 });
  }

  Core.Dict = {
    create: create,
    load: load,
    normalizeWord: normalizeWord,
    normalizeEntry: normalizeEntry,
    STATUS_LABELS: STATUS_LABELS,
    today: today
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Core.Dict;
})(typeof globalThis !== 'undefined' ? globalThis : this);
