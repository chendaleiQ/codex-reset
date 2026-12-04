'use strict';

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => entities[ch]);
}

function jsonLd(payload) {
  // JSON lives inside an HTML script element, where a literal closing tag would end it.
  const body = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
  return '<script type="application/ld+json">' + body + '</script>';
}

module.exports = { esc, jsonLd };
