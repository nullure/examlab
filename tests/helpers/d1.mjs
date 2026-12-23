import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Minimal D1-compatible shim around Node's built-in SQLite for local tests.
export const create_d1 = (root) => {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON');
  const migrations = join(root, 'migrations');
  for (const name of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
    raw.exec(readFileSync(join(migrations, name), 'utf8'));
  }
  const prepare = (sql) => {
    let args = [];
    const statement = {
      bind(...values) {
        args = values.map(value => value === undefined ? null : value);
        return statement;
      },
      async first(column) {
        const row = raw.prepare(sql).get(...args);
        if (!row) return null;
        return column === undefined ? row : row[column];
      },
      async all() {
        const results = raw.prepare(sql).all(...args);
        return { results, success: true, meta: { changes: 0 } };
      },
      async run() {
        const info = raw.prepare(sql).run(...args);
        return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
      },
      async raw() {
        return raw.prepare(sql).all(...args).map(row => Object.values(row));
      }
    };
    return statement;
  };
  return {
    raw,
    prepare,
    async batch(statements) {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    },
    async exec(sql) {
      raw.exec(sql);
      return { count: 1 };
    }
  };
};
