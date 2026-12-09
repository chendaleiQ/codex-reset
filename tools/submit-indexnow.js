#!/usr/bin/env node
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {sitemapXml} = require('../seo/render');
const origin = 'https://codex-reset.opentunnel.asia';

async function main(args) {
  const {values} = require('node:util').parseArgs({args, options:{
    'dry-run':{type:'boolean'}, submit:{type:'boolean'}, sitemap:{type:'string'},
  }});
  if (values.submit && values['dry-run']) throw Error('Choose --dry-run or --submit');
  const source = values.sitemap || (values.submit && origin + '/sitemap.xml');
  let xml;
  if (!source) xml = sitemapXml(origin, {});
  else if (/^https?:\/\//.test(source)) {
    const response = await fetch(source, {signal:AbortSignal.timeout(15000)});
    if (!response.ok) throw Error('Sitemap HTTP ' + response.status);
    xml = await response.text();
  } else xml = await fs.readFile(source, 'utf8');
  if (!/<urlset\b/.test(xml) || !xml.includes('</urlset>')) throw Error('Expected a URL sitemap');
  const urlList = Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/g), m => m[1].trim().replaceAll('&amp;', '&'));
  if (!urlList.length || urlList.some(link => new URL(link).origin !== origin)) throw Error('Missing URLs or unexpected sitemap origin');
  console.log(urlList.join('\n'));
  if (!values.submit) return console.log('Dry run: %d URLs. No submission.', urlList.length);
  const key = (await fs.readFile(path.join(__dirname, '../public/d0142614b0db5dbd2b9d80ebd6972879.txt'), 'utf8')).trim();
  const response = await fetch('https://api.indexnow.org/indexnow', {method:'POST', signal:AbortSignal.timeout(15000),
    headers:{'Content-Type':'application/json'}, body:JSON.stringify({host:new URL(origin).host, key, keyLocation:origin + '/' + key + '.txt', urlList})});
  console.log('IndexNow HTTP', response.status);
  if (!response.ok) throw Error('Submission failed');
}
main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
