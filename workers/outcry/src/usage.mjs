// Calls per tool per day. Nothing about the caller is kept.
import { DurableObject } from 'cloudflare:workers';

export class Usage extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS calls (day TEXT NOT NULL, tool TEXT NOT NULL, calls INTEGER NOT NULL, errors INTEGER NOT NULL, PRIMARY KEY (day, tool))');
  }

  record(tool, failed) {
    this.sql.exec(
      'INSERT INTO calls (day, tool, calls, errors) VALUES (?, ?, 1, ?) ON CONFLICT (day, tool) DO UPDATE SET calls = calls + 1, errors = errors + excluded.errors',
      new Date().toISOString().slice(0, 10), tool, failed ? 1 : 0,
    );
  }

  read() {
    return this.sql.exec('SELECT day, tool, calls, errors FROM calls ORDER BY day DESC, tool LIMIT 500').toArray();
  }
}
