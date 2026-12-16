// The app's own data: people who signed in, balances and transfers, in a local SQLite file (node:sqlite, built in).
// Nothing here knows about the core. It shows the three things a money feature needs:
//  - integer centavos, changed only by conditional UPDATEs (`balance >= ?`), so no one can overdraw;
//  - one transaction per change (BEGIN IMMEDIATE ... COMMIT), so a transfer moves money and its row together;
//  - a unique (sender, key) pair, so a double click or a retry returns the first transfer instead of making a second.
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { needsApproval, START_BALANCE } from './rules.mjs'

export class AppError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

export function openStore(file = ':memory:') {
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE IF NOT EXISTS people (sub TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT, roles TEXT NOT NULL, seen_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS accounts (sub TEXT PRIMARY KEY, balance INTEGER NOT NULL CHECK (balance >= 0));
    CREATE TABLE IF NOT EXISTS transfers (
      id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0), note TEXT,
      status TEXT NOT NULL, request_key TEXT NOT NULL, decided_by TEXT, reason TEXT, created_at TEXT NOT NULL, decided_at TEXT,
      UNIQUE (sender, request_key)
    );
  `)

  /** Runs `work` as one transaction. A throw rolls everything back. */
  function atomically(work) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  /** Moves money with a conditional UPDATE. Negative: only while enough is there. Returns false when it did not apply. */
  const addToBalance = (sub, delta) => db.prepare('UPDATE accounts SET balance = balance + ? WHERE sub = ? AND balance + ? >= 0').run(delta, sub, delta).changes === 1

  const nameOf = (sub) => db.prepare('SELECT name FROM people WHERE sub = ?').get(sub)?.name ?? 'Someone'

  const present = (row) => row && { id: row.id, sender: row.sender, recipient: row.recipient, senderName: nameOf(row.sender), recipientName: nameOf(row.recipient), amount: row.amount, note: row.note, status: row.status, decidedBy: row.decided_by, reason: row.reason, createdAt: row.created_at }

  return {
    /** Called at every sign-in: remembers who the person is, and gives a new person their starting balance. */
    rememberPerson({ sub, name, email, roles }) {
      atomically(() => {
        db.prepare('INSERT INTO people (sub, name, email, roles, seen_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(sub) DO UPDATE SET name = excluded.name, email = excluded.email, roles = excluded.roles, seen_at = excluded.seen_at')
          .run(sub, name, email ?? null, JSON.stringify(roles), new Date().toISOString())
        db.prepare('INSERT OR IGNORE INTO accounts (sub, balance) VALUES (?, ?)').run(sub, START_BALANCE)
      })
    },
    people: (exceptSub) => db.prepare('SELECT sub, name, roles FROM people WHERE sub <> ? ORDER BY name').all(exceptSub).map((p) => ({ sub: p.sub, name: p.name, roles: JSON.parse(p.roles) })),
    person: (sub) => { const p = db.prepare('SELECT sub, name, roles FROM people WHERE sub = ?').get(sub); return p && { sub: p.sub, name: p.name, roles: JSON.parse(p.roles) } },
    balance: (sub) => db.prepare('SELECT balance FROM accounts WHERE sub = ?').get(sub)?.balance ?? 0,
    onHold: (sub) => db.prepare("SELECT COALESCE(SUM(amount), 0) AS total FROM transfers WHERE sender = ? AND status = 'waiting'").get(sub).total,

    /** Sends money. Above the limit the money leaves the sender now and waits (on hold) for an approver. */
    send({ sender, recipient, amount, note, key }) {
      if (sender === recipient) throw new AppError('self', 'You cannot send money to yourself.')
      if (!db.prepare('SELECT 1 FROM people WHERE sub = ?').get(recipient)) throw new AppError('recipient', 'Choose someone who uses this app.')
      try {
        return atomically(() => {
          const id = randomUUID()
          // The row with the key goes in first: a second request with the same key fails here (see the catch below).
          db.prepare('INSERT INTO transfers (id, sender, recipient, amount, note, status, request_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(id, sender, recipient, amount, note || null, needsApproval(amount) ? 'waiting' : 'sent', key, new Date().toISOString())
          if (!addToBalance(sender, -amount)) throw new AppError('funds', 'You do not have enough money for this.')
          if (!needsApproval(amount)) addToBalance(recipient, amount)
          return { transfer: present(db.prepare('SELECT * FROM transfers WHERE id = ?').get(id)), replayed: false }
        })
      } catch (error) {
        if (!/UNIQUE/.test(String(error.message))) throw error
        const first = db.prepare('SELECT * FROM transfers WHERE sender = ? AND request_key = ?').get(sender, key)
        if (first.recipient !== recipient || first.amount !== amount) throw new AppError('key', 'That request was already used for a different transfer. Start again.')
        return { transfer: present(first), replayed: true }
      }
    },

    /** Approves or rejects a waiting transfer. Only one decision can win. Rejecting gives the money back. */
    decide(id, { by, approve, reason }) {
      return atomically(() => {
        const claimed = db.prepare("UPDATE transfers SET status = ?, decided_by = ?, reason = ?, decided_at = ? WHERE id = ? AND status = 'waiting' AND sender <> ?")
          .run(approve ? 'sent' : 'rejected', by, reason ?? null, new Date().toISOString(), id, by).changes === 1
        if (!claimed) throw new AppError('decided', 'This transfer was already decided, or it is yours.')
        const row = db.prepare('SELECT * FROM transfers WHERE id = ?').get(id)
        addToBalance(approve ? row.recipient : row.sender, row.amount)
        return present(row)
      })
    },

    transfer: (id) => present(db.prepare('SELECT * FROM transfers WHERE id = ?').get(id)),
    history: (sub) => db.prepare('SELECT * FROM transfers WHERE sender = ? OR recipient = ? ORDER BY created_at DESC LIMIT 20').all(sub, sub).map(present),
    waiting: (exceptSub) => db.prepare("SELECT * FROM transfers WHERE status = 'waiting' AND sender <> ? ORDER BY created_at").all(exceptSub).map(present),
    /** Everyone who may approve and has signed in here: the people to tell about a waiting transfer. */
    approvers: (allowedRoles, exceptSub) => db.prepare('SELECT sub, roles FROM people WHERE sub <> ?').all(exceptSub).filter((p) => JSON.parse(p.roles).some((r) => allowedRoles.includes(r))).map((p) => p.sub),
    close: () => db.close(),
  }
}
