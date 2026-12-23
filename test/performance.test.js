import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMailer } from '../server/lib/mailer.js';
import { addUser } from './helpers.js';

test('listing leads executes a constant number of SQL queries without N+1 lookups', async () => {
  const db = openDb(':memory:');
  migrate(db);
  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  addUser(db, { id: 2, role: 'manager', team: 'sales' });

  const insertLead = db.prepare(
    'INSERT INTO leads (name, email, message, team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const insertNote = db.prepare(
    'INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)',
  );

  const base = Date.now();
  for (let i = 0; i < 100; i++) {
    const { lastInsertRowid } = insertLead.run(
      `Lead ${i}`,
      `lead${i}@test.example`,
      `Message ${i}`,
      i % 2 === 0 ? 'sales' : 'accounts',
      i % 3 === 0 ? null : 2,
      new Date(base - i * 60_000).toISOString(),
    );
    const noteCount = i % 3;
    for (let n = 0; n < noteCount; n++) {
      insertNote.run(lastInsertRowid, 2, `Note ${n}`, `Note ${n}`);
    }
  }

  let prepareCount = 0;
  const originalPrepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    prepareCount += 1;
    return originalPrepare(sql);
  };

  const app = createApp({ db, mailer: createMailer(db, { delayMs: 1 }) });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  try {
    prepareCount = 0;
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/leads`, {
      headers: { 'x-user-id': '1' },
    });
    assert.equal(res.status, 200);
    const rows = await res.json();
    assert.equal(rows.length, 100);
    assert.ok(prepareCount <= 2, `Expected at most 2 queries, got ${prepareCount}`);

    // Verify joined owner_name and notes_count are accurate.
    const lead0 = rows.find((r) => r.name === 'Lead 0');
    const lead1 = rows.find((r) => r.name === 'Lead 1');
    const lead2 = rows.find((r) => r.name === 'Lead 2');
    assert.equal(lead0.owner_name, null);
    assert.equal(lead0.notes_count, 0);
    assert.equal(lead1.owner_name, 'User 2');
    assert.equal(lead1.notes_count, 1);
    assert.equal(lead2.owner_name, 'User 2');
    assert.equal(lead2.notes_count, 2);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
