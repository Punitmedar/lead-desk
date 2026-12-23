import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const digestModuleUrl = pathToFileURL(resolve('server/lib/digest.js')).href;
const dbModuleUrl = pathToFileURL(resolve('server/db.js')).href;

test('digestWindow starts at IST midnight even when server timezone is UTC', () => {
  const script = `
    import { digestWindow } from ${JSON.stringify(digestModuleUrl)};
    const now = new Date('2026-12-23T09:00:00+05:30');
    const win = digestWindow(now);
    console.log(JSON.stringify({ ymd: win.ymd, start: win.start.toISOString(), end: win.end.toISOString() }));
  `;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, TZ: 'UTC' },
    encoding: 'utf8',
  });
  const result = JSON.parse(out.trim());
  assert.equal(result.ymd, '2026-12-22');
  assert.equal(result.start, '2026-12-21T18:30:00.000Z');
  assert.equal(result.end, '2026-12-22T18:29:59.999Z');
});

test('daily summary includes leads arriving between 00:00 and 05:30 IST in UTC runtime', () => {
  const script = `
    import { openDb, migrate } from ${JSON.stringify(dbModuleUrl)};
    import { runDigest } from ${JSON.stringify(digestModuleUrl)};
    const db = openDb(':memory:');
    migrate(db);
    // 2026-12-22 01:00 IST == 2026-12-21T19:30:00.000Z
    db.prepare('INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)').run(
      'Night Owl',
      'night@test.example',
      'Late enquiry',
      'sales',
      '2026-12-21T19:30:00.000Z',
    );
    // 2026-12-22 23:45 IST == 2026-12-22T18:15:00.000Z
    db.prepare('INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)').run(
      'Late Evening',
      'evening@test.example',
      'Almost midnight',
      'sales',
      '2026-12-22T18:15:00.000Z',
    );
    // Out of window: 2026-12-21 23:59 IST == 2026-12-21T18:29:00.000Z
    db.prepare('INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)').run(
      'Previous Day',
      'prev@test.example',
      'Too early',
      'sales',
      '2026-12-21T18:29:00.000Z',
    );
    // Out of window: 2026-12-23 00:01 IST == 2026-12-22T18:31:00.000Z
    db.prepare('INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)').run(
      'Next Day',
      'next@test.example',
      'Too late',
      'sales',
      '2026-12-22T18:31:00.000Z',
    );
    const sent = [];
    const mailer = { async send(msg) { sent.push(msg); } };
    const res = await runDigest(db, mailer, new Date('2026-12-23T09:00:00+05:30'));
    console.log(JSON.stringify({ count: res.count, names: res.leads.map((l) => l.name), sent: sent.length }));
  `;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, TZ: 'UTC' },
    encoding: 'utf8',
  });
  const result = JSON.parse(out.trim());
  assert.equal(result.count, 2);
  assert.deepEqual(result.names, ['Night Owl', 'Late Evening']);
  assert.equal(result.sent, 1);
});
