/* 手语讲义工坊 · 候选匹配 provider
 *
 * 统一接口（v1）：调用方只依赖这个形状，不依赖任何模型品牌。
 *   suggest(request) -> Promise<response>
 *
 * request:
 *   { text: 整行歌词, span: 待匹配片段, index: 片段在行内起始位置,
 *     context: {before, after}, limit: 候选上限 }
 *
 * response:
 *   { provider: 'rule'|'model'|..., candidates: [{
 *       term, gloss, img, score, reason, source, review_status, missing_media, from
 *     }],
 *     unmatched_reason: string|null,   // 为什么给不出候选
 *     needs_review: true,              // 恒为 true：候选永远要人确认
 *     score_note: string, notice?: string, fallback?: boolean }
 *
 * 约定：score 只用于排序，不是正确概率；不得把 score 当结论展示。
 */
(function (root) {
  'use strict';
  var Core = root.SignCore || (root.SignCore = {});

  function text(v) { return v === null || v === undefined ? '' : String(v); }
  function norm(v) { return text(v).replace(/\uFEFF/g, '').replace(/\s+/g, '').trim(); }

  function ProviderError(code, message) {
    this.name = 'ProviderError';
    this.code = code;
    this.message = message;
  }
  ProviderError.prototype = Object.create(Error.prototype);
  ProviderError.prototype.constructor = ProviderError;

  function editDistance1(a, b) {
    if (a.length !== b.length) return 99;
    var d = 0;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
    return d;
  }

  function ruleSuggest(dict, req) {
    req = req || {};
    var span = norm(req.span);
    var limit = Math.max(1, Math.min(12, req.limit || 6));
    var out = [], seen = {};

    if (!span) {
      return {
        provider: 'rule', candidates: [], unmatched_reason: '没有待匹配的片段',
        needs_review: false, score_note: 'score 仅用于排序，不代表正确概率'
      };
    }

    dict.terms.forEach(function (term) {
      var e = dict.get(term);
      var score = 0, reason = '';
      if (term === span) {
        score = 1; reason = '词库里有完全相同的词条';
      } else if (term.indexOf(span) >= 0) {
        score = 0.72 - Math.min(0.15, (term.length - span.length) * 0.03);
        reason = '词条包含「' + span + '」';
      } else if (term.charAt(0) === span.charAt(0)) {
        score = 0.42; reason = '首字相同：' + span.charAt(0);
      } else if (term.charAt(term.length - 1) === span.charAt(span.length - 1)) {
        score = 0.36; reason = '末字相同：' + span.charAt(span.length - 1);
      } else if (span.length >= 2 && editDistance1(term, span) === 1) {
        // 单字之间“差一个字”等于任意两字互相相似，没有信息量，不做
        score = 0.3; reason = '与词库「' + term + '」只差一个字';
      }
      if (score <= 0 || seen[term]) return;
      seen[term] = true;
      var missing = !dict.hasMedia(term);
      if (missing) { score = Math.round(score * 0.9 * 100) / 100; reason += '；暂无动作图（待补资源）'; }
      out.push({
        term: term,
        gloss: e ? e.gloss : '',
        img: e ? e.img : null,
        score: Math.round(score * 100) / 100,
        reason: reason,
        source: e ? e.source : null,
        review_status: e ? e.review_status : 'missing_media',
        missing_media: missing,
        from: 'rule'
      });
    });

    out.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      if (a.term.length !== b.term.length) return a.term.length - b.term.length;
      return a.term.localeCompare(b.term, 'zh');
    });
    out = out.slice(0, limit);

    return {
      provider: 'rule',
      candidates: out,
      unmatched_reason: out.length ? null : '词库里没有直接对应，也没有可拆分的单字',
      needs_review: true,
      score_note: 'score 仅用于排序，不代表正确概率；采纳前请人工确认'
    };
  }

  function createRuleProvider(dict) {
    return {
      id: 'rule',
      label: '规则匹配（默认，离线可用）',
      available: true,
      suggest: function (req) { return Promise.resolve(ruleSuggest(dict, req)); }
    };
  }

  // 模型 provider：只留接口，默认不可用。不声称有模型。
  function createModelProvider(opts) {
    opts = opts || {};
    var endpoint = text(opts.endpoint).trim();
    return {
      id: 'model',
      label: '模型候选（接口预留，当前未接入）',
      available: !!endpoint,
      endpoint: endpoint,
      model: opts.model || null,
      suggest: async function (req) {
        if (!endpoint) {
          throw new ProviderError('MODEL_NOT_CONFIGURED', '未配置模型端点：当前只有规则匹配可用');
        }
        var f = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
        if (!f) throw new ProviderError('MODEL_NO_FETCH', '当前运行环境没有 fetch');
        var body = {
          task: 'sign_suggest',
          api_version: 1,
          text: text(req && req.text),
          span: text(req && req.span),
          index: req && req.index,
          context: (req && req.context) || { before: '', after: '' },
          limit: (req && req.limit) || 6
        };
        var ctrl = (typeof AbortController === 'function' && opts.timeoutMs !== 0)
          ? new AbortController() : null;
        var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, opts.timeoutMs || 8000) : null;
        try {
          var res = await f(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: ctrl ? ctrl.signal : undefined
          });
          if (!res.ok) throw new ProviderError('MODEL_HTTP_' + res.status, '模型接口返回 HTTP ' + res.status);
          var json = await res.json();
          return normalizeModelResult(json, req && req.limit);
        } catch (e) {
          if (e instanceof ProviderError) throw e;
          throw new ProviderError('MODEL_CALL_FAILED', '模型接口调用失败：' + (e && e.message ? e.message : e));
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
    };
  }

  // 把任意模型返回规整成统一形状；字段缺失就标出来，不猜。
  function normalizeModelResult(json, limit) {
    limit = Math.max(1, Math.min(12, limit || 6));
    var list = Array.isArray(json && json.candidates) ? json.candidates : [];
    var candidates = [];
    list.forEach(function (c) {
      if (!c) return;
      var term = norm(c.term || c.word || '');
      if (!term) return;
      var raw = c.score !== undefined && c.score !== null ? c.score : c.confidence;
      var score = raw === undefined || raw === null ? null : Number(raw);
      if (score !== null && !isFinite(score)) score = null;
      if (score !== null) score = Math.max(0, Math.min(1, score));
      candidates.push({
        term: term,
        gloss: text(c.gloss),
        img: c.img || null,
        score: score,
        reason: text(c.reason || c.evidence) || '模型未给出依据',
        source: c.source || null,
        review_status: c.review_status || 'needs_review',
        missing_media: !!c.missing_media,
        from: 'model'
      });
    });
    return {
      provider: 'model',
      candidates: candidates.slice(0, limit),
      // 模型说“没有”也只是一个候选判断，不当定论
      unmatched_reason: json && json.unmatched_reason ? text(json.unmatched_reason) : null,
      needs_review: true,          // 不论模型返回什么，都强制人工确认
      score_note: 'score 来自模型自报，仅用于排序，不代表正确概率；必须人工确认',
      notice: json && json.notice ? text(json.notice) : null
    };
  }

  /* 注册表：界面只跟 registry 打交道。模型不可用时自动回退规则，并带 notice。 */
  function createRegistry(opts) {
    opts = opts || {};
    var dict = opts.dict;
    var rule = opts.rule || createRuleProvider(dict);
    var model = opts.model || createModelProvider(opts.modelOptions || {});
    var active = opts.active || 'rule';
    var reg = {
      rule: rule,
      model: model,
      get active() { return active; },
      setActive: function (id) {
        if (id !== 'rule' && id !== 'model') throw new Error('未知 provider: ' + id);
        active = id;
      },
      activeProvider: function () { return active === 'model' ? model : rule; },
      // 统一入口：永不抛给界面，失败就回退并把原因带回去
      suggest: async function (req) {
        if (active === 'model') {
          try {
            var r = await model.suggest(req);
            r.provider = 'model';
            return r;
          } catch (e) {
            var fb = await rule.suggest(req);
            fb.fallback = true;
            fb.notice = '模型候选不可用（' + (e && e.message ? e.message : e) + '），已回退规则匹配';
            return fb;
          }
        }
        return rule.suggest(req);
      }
    };
    return reg;
  }

  Core.Providers = {
    createRuleProvider: createRuleProvider,
    createModelProvider: createModelProvider,
    createRegistry: createRegistry,
    normalizeModelResult: normalizeModelResult,
    ProviderError: ProviderError,
    ruleSuggest: ruleSuggest
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Core.Providers;
})(typeof globalThis !== 'undefined' ? globalThis : this);
