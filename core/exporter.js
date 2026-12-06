/* 手语讲义工坊 · 讲义导出
 * 导出前先体检（preflight），把“未匹配 / 待补 / 缺图 / 重复句”数清楚；
 * Word 里未匹配处用红字〔待定：X〕显式留痕，不再静默丢掉。
 */
(function (root) {
  'use strict';
  var Core = root.SignCore || (root.SignCore = {});
  var M = Core.Matcher;

  function preflight(state, dict) {
    var p = {
      lines: 0, tokens: 0, matched: 0, unmatched: [], pending: [], skipped: [],
      missingMedia: [], emptyLines: [], duplicates: [], images: 0, manual: 0
    };
    var seen = {};
    (state.lines || []).forEach(function (line, i) {
      var tokens = Core.Project.tokensOf(state, dict, i);
      var s = M.stats(tokens);
      p.lines++;
      p.tokens += s.tokens;
      p.matched += s.matched;
      p.manual += s.manual;
      if (!s.tokens) p.emptyLines.push({ line: i + 1, text: line.text });
      if (seen[line.text]) p.duplicates.push({ line: i + 1, text: line.text });
      seen[line.text] = true;
      tokens.forEach(function (t) {
        if (t.type === 'unmatched') p.unmatched.push({ line: i + 1, text: t.text });
        else if (t.type === 'pending') p.pending.push({ line: i + 1, text: t.text });
        else if (t.type === 'skip') p.skipped.push({ line: i + 1, text: t.text });
        else if ((t.type === 'match' || t.type === 'manual')) {
          if (t.missingMedia) p.missingMedia.push({ line: i + 1, text: M.surfaceOf(t) });
          else p.images++;
        }
      });
    });
    p.ready = p.lines > 0 && p.tokens > 0;
    return p;
  }

  function glossOf(tokens) {
    var words = tokens.filter(function (t) { return t.type === 'match' || t.type === 'manual'; })
      .map(function (t) { return M.surfaceOf(t); });
    var pending = tokens.filter(function (t) { return t.type === 'pending'; }).map(function (t) { return t.text + '(待补)'; });
    return words.concat(pending).join('/');
  }

  function imageUrlOf(token, dict) {
    if (token.img) return token.img.indexOf('data:') === 0 || token.img.indexOf('/') >= 0 ? token.img : 'signs/' + token.img;
    var term = token.term;
    if (term && dict.hasMedia(term)) return dict.mediaOf(term);
    return null;
  }

  /* ctx: { docx, dict, getImage(url) -> Promise<{data:string, type:string}|null> } */
  async function buildDocx(state, ctx) {
    var docx = ctx.docx, dict = ctx.dict;
    if (!docx || !docx.Document) throw new Error('Word 导出库未加载（vendor/docx-8.5.0.umd.js）');
    var P = docx.Paragraph, TR = docx.TextRun, IR = docx.ImageRun, AL = docx.AlignmentType;
    var cache = {};
    async function imgRun(token) {
      var url = imageUrlOf(token, dict);
      if (!url) return null;
      if (cache[url] === undefined) {
        try { cache[url] = await ctx.getImage(url); } catch (e) { cache[url] = null; }
      }
      var data = cache[url];
      if (!data) return null;
      try {
        return new IR({ data: data.data, transformation: { width: 100, height: 70 } });
      } catch (e) { return null; }
    }

    var children = [];
    if (state.meta.song) children.push(new P({ alignment: AL.CENTER, children: [new TR({ text: state.meta.song, bold: true, size: 44 })] }));
    var head = ['——' + (state.meta.date || ''), '手语课', state.meta.teacher && ('by ' + state.meta.teacher), state.meta.translator].filter(Boolean).join(' ');
    if (head !== '—— 手语课') children.push(new P({ alignment: AL.CENTER, spacing: { after: 240 }, children: [new TR({ text: head, size: 24, italics: true })] }));

    for (var i = 0; i < state.lines.length; i++) {
      var line = state.lines[i];
      var tokens = Core.Project.tokensOf(state, dict, i);
      var dup = state.settings.omitRepeat && Core.Project.isDuplicate(state, i);
      var runs = [new TR({ text: line.text, bold: true, size: 26 })];

      if (!dup) {
        tokens.forEach(function (t) {
          if (t.type === 'unmatched') runs.push(new TR({ text: '〔待定：' + t.text + '〕', size: 22, color: 'C0504D' }));
          if (t.type === 'pending') runs.push(new TR({ text: '〔待补：' + t.text + '〕', size: 22, color: '808080' }));
        });
        var signed = tokens.filter(function (t) { return t.type === 'match' || t.type === 'manual' || t.type === 'pending'; });
        if (signed.length) {
          runs.push(new TR({ text: '（' + glossOf(tokens) + '）', size: 22, color: '666666' }));
          children.push(new P({ spacing: { before: 120 }, children: runs }));
          var imgRuns = [];
          for (var k = 0; k < tokens.length; k++) {
            var t = tokens[k];
            if (t.type !== 'match' && t.type !== 'manual') continue;
            if (t.missingMedia) continue;
            var r = await imgRun(t);
            if (r) imgRuns.push(r);
          }
          if (imgRuns.length) children.push(new P({ spacing: { after: 160 }, children: imgRuns }));
          continue;
        }
      }
      children.push(new P({ spacing: { before: 120, after: 160 }, children: runs }));
    }

    if (state.settings.qr && state.settings.qr.indexOf('data:') === 0) {
      children.push(new P({ spacing: { before: 300 }, children: [new TR({ text: '', break: 1 })] }));
      children.push(new P({ alignment: AL.CENTER, children: [new IR({ data: state.settings.qr.split(',')[1], transformation: { width: 300, height: 300 } })] }));
    }

    var doc = new docx.Document({ sections: [{ children: children }] });
    var blob = await docx.Packer.toBlob(doc);
    return blob;
  }

  function csvCell(v) {
    var s = v === null || v === undefined ? '' : String(v);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  // 教师校对用：逐词位列出状态、来源、备注
  function buildReviewCsv(state, dict) {
    var rows = [['行号', '歌词', '词位', '词/片段', '状态', '来源文件', '备注']];
    (state.lines || []).forEach(function (line, i) {
      var tokens = Core.Project.tokensOf(state, dict, i);
      var n = 0;
      tokens.forEach(function (t) {
        if (t.type === 'sep') return;
        n++;
        var status = { match: '已匹配', manual: '人工替换', unmatched: '未匹配', skip: '已跳过', pending: '待补资源' }[t.type] || t.type;
        var word = M.surfaceOf(t);
        var files = '', note = '';
        var term = t.term;
        var e = term ? dict.get(term) : null;
        if (e && e.source) files = (e.source.files || []).join('；');
        if (e && e.notes) note = e.notes;
        if (t.type === 'unmatched') note = '需人工确认是否打、怎么打';
        if (t.type === 'pending') note = '无动作图，待补资源';
        if (t.type === 'manual') note = (note ? note + '；' : '') + '人工替换（原匹配已覆盖）';
        rows.push([i + 1, line.text, n, word, status, files, note]);
      });
    });
    return rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n');
  }

  Core.Exporter = {
    preflight: preflight,
    glossOf: glossOf,
    imageUrlOf: imageUrlOf,
    buildDocx: buildDocx,
    buildReviewCsv: buildReviewCsv
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Core.Exporter;
})(typeof globalThis !== 'undefined' ? globalThis : this);
