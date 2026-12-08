const { describe, it } = require('node:test');
const assert = require('node:assert');
const { SCHEMA, createTables } = require('../lib/schema.js');

// better-sqlite3 is built for Electron's ABI, so plain Node cannot load it here.
describe('database schema', () => {
  it('creates every table the app queries, only when missing', () => {
    for (const table of ['Broadcasters', 'Movies', 'Providable', 'TVShows']) {
      assert.ok(SCHEMA.includes(`CREATE TABLE IF NOT EXISTS "${table}"`), table);
    }
    assert.ok(!/DROP|DELETE/.test(SCHEMA));
  });

  it('runs the schema against the database it is given', () => {
    const calls = [];
    createTables({ exec: sql => calls.push(sql) });
    assert.deepStrictEqual(calls, [SCHEMA]);
  });
});
