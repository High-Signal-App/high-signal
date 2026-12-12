import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

// Adapter for running the same Hono ingest handlers and Drizzle SELECTs on
// publisher-owned SQLite. The caller owns the transaction across handlers.
export function localAttentionBinding(sqlite: DatabaseSync): D1Database {
  function prepare(sql: string, args: SQLInputValue[] = []) {
    return {
      bind: (...params: SQLInputValue[]) => prepare(sql, params),
      all: async () => ({ success: true, results: sqlite.prepare(sql).all(...args), meta: {} }),
      first: async (column?: string) => {
        const row = sqlite.prepare(sql).get(...args);
        return (column ? row?.[column] : row) ?? null;
      },
      run: () => {
        const { changes } = sqlite.prepare(sql).run(...args);
        return { success: true, results: [], meta: { changes: Number(changes) } };
      },
      raw: async () => {
        const statement = sqlite.prepare(sql);
        statement.setReturnArrays(true);
        return statement.all(...args);
      },
    };
  }
  return {
    prepare,
    batch: async (statements: Array<ReturnType<typeof prepare>>) => {
      sqlite.exec('SAVEPOINT local_d1_batch');
      try {
        const results = statements.map((q) => q.run());
        sqlite.exec('RELEASE local_d1_batch');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK TO local_d1_batch; RELEASE local_d1_batch');
        throw error;
      }
    },
  } as unknown as D1Database;
}
