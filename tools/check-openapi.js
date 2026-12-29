#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {withServer} = require('./check-server');
const {TRACKER_IDS} = require('../lib/trackers');
const spec = require('../public/openapi.json');
const origin = 'https://codex-reset.opentunnel.asia';

function resolve(schema) {
  if (!schema.$ref) return schema;
  assert.ok(schema.$ref.startsWith('#/components/'));
  return schema.$ref.slice(2).split('/').reduce((item, key) => item[key], spec);
}

// Check the field shapes used in this contract offline, including optional
// fields present in each ledger. Full spec validation uses openapi-spec-validator.
function checkFields(value, schema, at) {
  const field = resolve(schema);
  if (field.anyOf) {
    const branch = field.anyOf.find(option => Boolean(resolve(option).nullable) === (value === null));
    assert.ok(branch, at);
    return checkFields(value, branch, at);
  }
  if (field.enum) assert.ok(field.enum.includes(value), at);
  if (value === null) return assert.ok(field.nullable, at);
  if (field.type === 'array') {
    assert.ok(Array.isArray(value), at);
    value.forEach((row, i) => checkFields(row, field.items, at + '[' + i + ']'));
  } else if (field.type === 'object') {
    assert.ok(typeof value === 'object' && !Array.isArray(value), at);
    for (const key of field.required || []) assert.ok(Object.hasOwn(value, key), at + '.' + key);
    for (const [key, child] of Object.entries(field.properties)) {
      if (Object.hasOwn(value, key)) checkFields(value[key], child, at + '.' + key);
    }
  } else {
    if (field.type === 'integer') assert.ok(Number.isInteger(value), at);
    else assert.equal(typeof value, field.type, at);
    if (field.format === 'date-time') assert.ok(Number.isFinite(Date.parse(value)), at);
    if (field.minimum !== undefined) assert.ok(value >= field.minimum, at);
  }
}

async function checkOpenApi(base) {
  for (const method of ['GET', 'HEAD']) {
    const response = await fetch(base + '/openapi.json', {method});
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/json\b/);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(response.headers.get('x-robots-tag'), 'noindex');
    if (method === 'GET') {
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.deepEqual(bytes, fs.readFileSync(require.resolve('../public/openapi.json')));
      assert.deepEqual(JSON.parse(bytes.toString('utf8')), spec);
    } else assert.equal(await response.text(), '');
  }
  const probe = await fetch(base + '/openapi.json?_verify_release=test');
  assert.match(probe.headers.get('cache-control'), /no-store/);
  assert.deepEqual(Buffer.from(await probe.arrayBuffer()), fs.readFileSync(require.resolve('../public/openapi.json')));
  assert.equal(spec.openapi, '3.0.3');
  assert.equal(spec.servers[0].url, origin);
  assert.equal(spec.externalDocs.url, origin + '/en/guide/reset-api');
  assert.deepEqual(spec.security, []);
  assert.deepEqual(Object.keys(spec.paths).sort(), ['/api/v1/resets', '/api/v1/status']);
  assert.deepEqual(spec.components.schemas.Tracker.enum, TRACKER_IDS);
  for (const [path, operations] of Object.entries(spec.paths)) {
    assert.deepEqual(Object.keys(operations), ['get']);
    const history = path.endsWith('/resets');
    const {parameters, responses} = operations.get;
    const params = parameters.map(resolve);
    assert.deepEqual(params.map(p => p.name), history ? ['tracker','include_banked'] : ['tracker']);
    assert.deepEqual(params[0].schema.enum, TRACKER_IDS);
    assert.equal(params[0].schema.default, 'codex');
    if (history) assert.equal(params[1].schema.default, 0);
    const media = code => resolve(responses[code]).content['application/json'];
    for (const code of [200,400,405,500]) checkFields(media(code).example, media(code).schema, path);
    async function read(query, status = 200, method = 'GET') {
      const response = await fetch(base + path + query, {method});
      assert.equal(response.status, status);
      assert.equal(response.headers.get('access-control-allow-origin'), null);
      const body = await response.json();
      checkFields(body, media(status).schema, path + query);
      if (status !== 200) assert.deepEqual(body, media(status).example);
      return body;
    }
    assert.equal((await read('')).meta.tracker, 'codex');
    for (const id of TRACKER_IDS) assert.equal((await read('?tracker=' + id)).meta.tracker, id);
    if (history) {
      const full = await read('?tracker=codex&include_banked=1');
      assert.ok(full.data.some(row => row.kind === 'banked' && !row.reset_at));
      assert.equal(full.data.filter(row => row.reset_at).length, full.stats.total);
    }
    await read('?tracker=invalid', 400);
    await read('', 405, 'POST');
  }
}

withServer(checkOpenApi).then(() => console.log('PASS: OpenAPI document, examples and public API response shapes'))
  .catch(error => { console.error(error); process.exitCode = 1; });
