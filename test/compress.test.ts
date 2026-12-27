import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import express from 'express';
import { compressJson } from '../src/server/compress.ts';

test('pakuje duże odpowiedzi tylko dla tych, którzy je rozpakują, i zachowuje ETag', async (t) => {
  const big = { text: 'żółw '.repeat(1000) };
  const app = express().use(compressJson)
    .get('/big', (_req, res) => { res.json(big); })
    .get('/small', (_req, res) => { res.status(201).json({ ok: true }); });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  const get = (path: string, headers = {}) => new Promise<{ res: IncomingMessage; body: Buffer }>((resolve, reject) => {
    request({ port, host: '127.0.0.1', path, headers }, async (res) => resolve({ res, body: Buffer.concat(await res.toArray()) }))
      .on('error', reject).end();
  });

  const gzip = { 'accept-encoding': 'gzip, br' };
  const packed = await get('/big', gzip);
  assert.equal(packed.res.headers['content-encoding'], 'gzip');
  assert.match(packed.res.headers['content-type']!, /^application\/json/);
  assert.ok(packed.body.length < 500);
  assert.deepEqual(JSON.parse(gunzipSync(packed.body).toString()), big);
  const again = await get('/big', { ...gzip, 'if-none-match': packed.res.headers.etag! });
  assert.equal(again.res.statusCode, 304);

  const plain = await get('/big');
  assert.equal(plain.res.headers['content-encoding'], undefined);
  assert.deepEqual(JSON.parse(plain.body.toString()), big);
  const small = await get('/small', gzip);
  assert.equal(small.res.headers['content-encoding'], undefined);
  assert.equal(small.res.statusCode, 201);
});
