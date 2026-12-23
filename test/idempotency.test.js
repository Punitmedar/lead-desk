import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

test('duplicate submission_id sent twice sequentially creates one lead and one email', async () => {
  const t = await startTestServer();
  try {
    const payload = {
      name: 'Repeat Customer',
      email: 'repeat@test.example',
      message: 'Please call me',
      submission_id: 'sub-seq-123',
    };

    const first = await t.request('/api/leads', { method: 'POST', body: payload });
    const second = await t.request('/api/leads', { method: 'POST', body: payload });

    assert.equal(first.status, 201);
    assert.ok(second.status === 200 || second.status === 201);
    assert.equal(second.body.id, first.body.id);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  } finally {
    await t.close();
  }
});

test('concurrent duplicate submission_id requests create one lead and one email', async () => {
  const t = await startTestServer();
  try {
    const payload = {
      name: 'Double Tapper',
      email: 'double@test.example',
      message: 'Mobile network retry',
      submission_id: 'sub-conc-456',
    };

    const [a, b] = await Promise.all([
      t.request('/api/leads', { method: 'POST', body: payload }),
      t.request('/api/leads', { method: 'POST', body: payload }),
    ]);

    assert.ok(a.status === 200 || a.status === 201);
    assert.ok(b.status === 200 || b.status === 201);
    assert.equal(a.body.id, b.body.id);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  } finally {
    await t.close();
  }
});

test('submissions without submission_id are still allowed', async () => {
  const t = await startTestServer();
  try {
    const first = await t.request('/api/leads', {
      method: 'POST',
      body: { name: 'One', email: 'one@test.example', message: 'Hi' },
    });
    const second = await t.request('/api/leads', {
      method: 'POST',
      body: { name: 'Two', email: 'two@test.example', message: 'Hello' },
    });

    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.notEqual(first.body.id, second.body.id);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 2);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 2);
  } finally {
    await t.close();
  }
});
