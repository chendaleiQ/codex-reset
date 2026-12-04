'use strict';

const ResetPost = {
  format(item, locale, renderMention) {
    const lang = locale.startsWith('zh') ? 'zh' : 'en';
    const string = value => typeof value === 'string' && value.trim() ? value : '';
    const sourceText = string(item.text) || string(item.rule);
    const sourceNote = string(item.note) || string(item.limit_change);
    const text = string(item['text_' + lang]) || sourceText;
    const note = string(item['note_' + lang]) || sourceNote;
    const mentions = Array.isArray(item.mentioned_times) ? item.mentioned_times : [];
    return {
      text, note,
      originalText:text !== sourceText ? sourceText : '',
      originalNote:note !== sourceNote ? sourceNote : '',
      extra:mentions.filter(m => typeof m?.iso === 'string' && Number.isFinite(Date.parse(m.iso))).map(renderMention),
    };
  },
};

if (typeof module === 'object') module.exports = ResetPost;
