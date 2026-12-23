import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMailer } from '../server/lib/mailer.js';

async function listen(app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(path, { method = 'GET', body } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  return { request, close: () => new Promise((r) => server.close(r)) };
}

test('leads today counter persists across separate app instances sharing a database', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const clock = () => new Date('2026-12-23T14:00:00+05:30');

  const instanceA = await listen(createApp({ db, mailer: createMailer(db, { delayMs: 1 }), clock }));
  const instanceB = await listen(createApp({ db, mailer: createMailer(db, { delayMs: 1 }), clock }));
  try {
    const created = await instanceA.request('/api/leads', {
      method: 'POST',
      body: { name: 'Asha', email: 'asha@test.example', message: 'Hello' },
    });
    assert.equal(created.status, 201);

    const statsB = await instanceB.request('/api/stats');
    assert.equal(statsB.status, 200);
    assert.equal(statsB.body.leadsToday, 1);
  } finally {
    await instanceA.close();
    await instanceB.close();
  }
});

test('leads today counter uses IST day boundary and excludes yesterday', async () => {
  const db = openDb(':memory:');
  migrate(db);
  // 2026-12-23 02:00 IST (still 2026-12-22 20:30 UTC!)
  const clock = () => new Date('2026-12-23T02:00:00+05:30');

  // Yesterday in IST: 2026-12-22 23:50 IST == 2026-12-22T18:20:00.000Z
  db.prepare('INSERT INTO leads (name, email, message, created_at) VALUES (?, ?, ?, ?)').run(
    'Yesterday IST',
    'y@test.example',
    'Old',
    '2026-12-22T18:20:00.000Z',
  );
  // Today in IST: 2026-12-23 00:10 IST == 2026-12-22T18:40:00.000Z
  db.prepare('INSERT INTO leads (name, email, message, created_at) VALUES (?, ?, ?, ?)').run(
    'Today IST',
    't@test.example',
    'New',
    '2026-12-22T18:40:00.000Z',
  );

  const server = await listen(createApp({ db, mailer: createMailer(db, { delayMs: 1 }), clock }));
  try {
    const res = await server.request('/api/stats');
    assert.equal(res.status, 200);
    assert.equal(res.body.leadsToday, 1);
  } finally {
    await server.close();
  }
});
