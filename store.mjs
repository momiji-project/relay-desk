import { DatabaseSync } from 'node:sqlite';
import { ChatStore, schema } from './chat-store.mjs';


export class Store extends ChatStore {
  constructor(file, mode) {
    super();
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;");
    this.db.exec(schema);
    try {
      this.transaction(() => {
        const modeRecord = this.get("SELECT value FROM metadata WHERE key='mode'");
        if (modeRecord?.value === mode) return;
        const accounts = this.all('SELECT DISTINCT provider FROM users');
        const compatible = accounts.every(account => (account.provider === 'demo') === (mode === 'demo'));
        if (modeRecord || !compatible) throw new Error('Demo and live must use separate database files');
        this.run("INSERT INTO metadata VALUES ('mode',?)",mode);
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  get(sql, ...args) { return this.db.prepare(sql).get(...args); }
  all(sql, ...args) { return this.db.prepare(sql).all(...args); }
  run(sql, ...args) { return this.db.prepare(sql).run(...args); }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

}
