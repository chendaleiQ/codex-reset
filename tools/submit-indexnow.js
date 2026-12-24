#!/usr/bin/env node
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {sitemapXml} = require('../seo/render');
const origin = 'https://codex-reset.opentunnel.asia';

async function main(args) {
  const {values} = require('node:util').parseArgs({args, options:{
    'dry-run':{type:'boolean'}, submit:{type:'boolean'}, sitemap:{type:'string'}, 'changed-on':{type:'string'},
  }});
  if (values.submit && values['dry-run']) throw Error('Choose --dry-run or --submit');
  const changed = values['changed-on'];
  if (changed !== undefined && (!/^\d{4}-\d\d-\d\d$/.test(changed) || new Date(changed).toISOString().slice(0,10) !== changed)) {
    throw Error('Use --changed-on YYYY-MM-DD');
  }
  // The primary sitemap can be cached at an edge for several hours.
  const source = values.sitemap || ((values.submit || changed) && origin + '/sitemap-main.xml');
  let xml;
  if (!source) xml = sitemapXml(origin, {});
  else if (/^https?:\/\//.test(source)) {
    const response = await fetch(source, {signal:AbortSignal.timeout(15000)});
    if (!response.ok) throw Error('Sitemap HTTP ' + response.status);
    xml = await response.text();
  } else xml = await fs.readFile(source, 'utf8');
  if (!/<urlset\b/.test(xml) || !xml.includes('</urlset>')) throw Error('Expected a URL sitemap');
  const entries = Array.from(xml.matchAll(/<url>([\s\S]*?)<\/url>/g), m => m[1]);
  const urls = entries.map(entry => entry.match(/<loc>([^<]+)<\/loc>/)?.[1]?.trim());
  if (!urls.length || urls.some(link => !link || !link.startsWith(origin + '/') || new URL(link).href !== link || /[?#]/.test(link))) {
    throw Error('Missing URLs or unexpected sitemap origin');
  }
  const urlList = [...new Set(urls.filter((url, i) => !changed || entries[i].includes('<lastmod>' + changed + '</lastmod>')))];
  if (!urlList.length) return console.log('No matching changes. No submission.');
  const keyLocation = origin + '/indexnow.txt';
  const key = await fs.readFile(path.join(__dirname, '../deploy/indexnow.txt'), 'utf8');
  if (values.submit || source && /^https?:/.test(source)) {
    const proof = await fetch(keyLocation, {redirect:'error',signal:AbortSignal.timeout(15000)});
    if (!proof.ok || !/^[a-f0-9]{32}$/.test(key) || await proof.text() !== key) throw Error('IndexNow ownership file mismatch');
  }
  console.log(urlList.join('\n'));
  if (!values.submit) return console.log('Dry run: %d URLs. No submission.', urlList.length);
  const response = await fetch('https://api.indexnow.org/indexnow', {method:'POST', redirect:'error', signal:AbortSignal.timeout(20000),
    headers:{'Content-Type':'application/json; charset=utf-8'}, body:JSON.stringify({host:new URL(origin).host, key, keyLocation, urlList})});
  console.log('IndexNow HTTP', response.status);
  if (!response.ok) throw Error('Submission failed');
}
main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
