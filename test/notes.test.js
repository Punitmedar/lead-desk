import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMailer } from '../server/lib/mailer.js';
import { addUser } from './helpers.js';

function applyMigrationFile(db, file) {
  const sql = readFileSync(join('server/migrations', file), 'utf8');
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  db.exec(sql);
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(file, new Date().toISOString());
}

test('notes written before migration 003 remain visible after running all migrations', async () => {
  const db = openDb(':memory:');
  // Simulate production state before 003 ran: 001 + 002 applied, notes stored in `body`.
  applyMigrationFile(db, '001_init.sql');
  applyMigrationFile(db, '002_notes.sql');
  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  const lead = db
    .prepare('INSERT INTO leads (name, email, message, team) VALUES (?, ?, ?, ?)')
    .run('Existing Lead', 'lead@test.example', 'Hello', 'sales');
  db.prepare('INSERT INTO notes (lead_id, author_id, body) VALUES (?, ?, ?)').run(
    lead.lastInsertRowid,
    1,
    'Called client, waiting for quote approval.',
  );

  // 003 already ran in production (with the broken WHERE content IS NOT NULL clause).
  applyMigrationFile(db, '003_notes_content.sql');

  // Now run any pending migrations (e.g. 004 backfill).
  migrate(db);

  const app = createApp({ db, mailer: createMailer(db, { delayMs: 1 }) });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/leads/${lead.lastInsertRowid}`, {
      headers: { 'x-user-id': '1' },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.notes.length, 1);
    assert.equal(body.notes[0].text, 'Called client, waiting for quote approval.');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
