/* 繁 -> 简字符转换（只用于歌词，让繁体歌词也能匹配简体词库）
 * 映射表在 core/t2s-data.js（OpenCC TSCharacters.txt，Apache-2.0）
 */
(function (root) {
  'use strict';
  var Core = root.SignCore || (root.SignCore = {});
  var MAP = root.SignT2S || {};

  function convert(text) {
    var s = text === null || text === undefined ? '' : String(text);
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      out += MAP[ch] || ch;
    }
    return out;
  }

  Core.T2S = { convert: convert, size: Object.keys(MAP).length };
  if (typeof module !== 'undefined' && module.exports) module.exports = Core.T2S;
})(typeof globalThis !== 'undefined' ? globalThis : this);
