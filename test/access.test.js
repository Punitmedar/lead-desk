import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';

test('manager can only list leads from their own team', async () => {
  const t = await startTestServer();
  try {
    addUser(t.db, { id: 2, role: 'manager', team: 'sales' });

    t.db
      .prepare('INSERT INTO leads (name, email, message, team) VALUES (?, ?, ?, ?)')
      .run('Sales Lead', 'sales@test.example', 'Sales enquiry', 'sales');
    t.db
      .prepare('INSERT INTO leads (name, email, message, team) VALUES (?, ?, ?, ?)')
      .run('Accounts Lead', 'accounts@test.example', 'Accounts enquiry', 'accounts');

    const res = await t.request('/api/leads', { userId: 2 });

    assert.equal(res.status, 200);
    assert.equal(res.body.length, 1);
    assert.equal(res.body[0].team, 'sales');
  } finally {
    await t.close();
  }
});

test('member cannot list leads assigned to another person', async () => {
  const t = await startTestServer();
  try {
    addUser(t.db, { id: 4, role: 'member', team: 'sales' });
    addUser(t.db, { id: 6, role: 'member', team: 'sales' });

    t.db
      .prepare('INSERT INTO leads (name, email, message, team, owner_id) VALUES (?, ?, ?, ?, ?)')
      .run('Other Owner Lead', 'other@test.example', 'Private lead', 'sales', 6);
    t.db
      .prepare('INSERT INTO leads (name, email, message, team) VALUES (?, ?, ?, ?)')
      .run('Unassigned Lead', 'free@test.example', 'Unassigned lead', 'sales');

    const res = await t.request('/api/leads', { userId: 4 });

    assert.equal(res.status, 200);
    assert.equal(res.body.length, 1);
    assert.equal(res.body[0].name, 'Unassigned Lead');
  } finally {
    await t.close();
  }
});

test('user cannot open a lead belonging to another team', async () => {
  const t = await startTestServer();
  try {
    addUser(t.db, { id: 2, role: 'manager', team: 'sales' });

    const result = t.db
      .prepare('INSERT INTO leads (name, email, message, team) VALUES (?, ?, ?, ?)')
      .run('Accounts Lead', 'accounts@test.example', 'Accounts enquiry', 'accounts');

    const res = await t.request(`/api/leads/${result.lastInsertRowid}`, { userId: 2 });
    assert.equal(res.status, 404);
  } finally {
    await t.close();
  }
});

test('user cannot add notes to a lead belonging to another team', async () => {
  const t = await startTestServer();
  try {
    addUser(t.db, { id: 2, role: 'manager', team: 'sales' });

    const result = t.db
      .prepare('INSERT INTO leads (name, email, message, team) VALUES (?, ?, ?, ?)')
      .run('Accounts Lead', 'accounts@test.example', 'Accounts enquiry', 'accounts');

    const res = await t.request(`/api/leads/${result.lastInsertRowid}/notes`, {
      method: 'POST',
      userId: 2,
      body: { text: 'Unauthorized note' },
    });

    assert.equal(res.status, 404);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 0);
  } finally {
    await t.close();
  }
});
