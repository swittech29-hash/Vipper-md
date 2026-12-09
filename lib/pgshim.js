// Lets the bot use a normal PostgreSQL database (DATABASE_URL) while the rest of
// the code keeps calling it like Supabase: from(table).select/upsert/delete + filters.
// Only the calls this bot uses are supported.
const IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const q = (name) => {
  if (!IDENT.test(name)) throw new Error(`Bad name: ${name}`);
  return `"${name}"`;
};

class Query {
  constructor(pool, table) {
    this.pool = pool;
    this.table = table;
    this.op = 'select';
    this.cols = '*';
    this.wheres = [];
    this.order_ = null;
    this.lim = null;
    this.wantCount = false;
    this.single = false;
    this.rows = [];
    this.conflict = 'id';
  }

  select(cols = '*', opts = {}) {
    if (this.op === 'select') {
      this.cols = cols;
      this.wantCount = opts?.count === 'exact';
    }
    return this;
  }
  upsert(rows, opts = {}) {
    this.op = 'upsert';
    this.rows = Array.isArray(rows) ? rows : [rows];
    if (opts?.onConflict) this.conflict = opts.onConflict;
    return this;
  }
  delete() {
    this.op = 'delete';
    return this;
  }
  eq(col, val) {
    this.wheres.push(['eq', col, val]);
    return this;
  }
  in(col, arr) {
    this.wheres.push(['in', col, arr]);
    return this;
  }
  like(col, pattern) {
    this.wheres.push(['like', col, pattern]);
    return this;
  }
  order(col, { ascending = true } = {}) {
    this.order_ = [col, ascending];
    return this;
  }
  limit(n) {
    this.lim = n;
    return this;
  }
  maybeSingle() {
    this.single = true;
    return this;
  }

  whereSql(params) {
    const parts = this.wheres.map(([kind, col, val]) => {
      params.push(val);
      const i = params.length;
      if (kind === 'eq') return `${q(col)} = $${i}`;
      if (kind === 'in') return `${q(col)} = ANY($${i})`;
      return `${q(col)} LIKE $${i}`;
    });
    return parts.length ? ` WHERE ${parts.join(' AND ')}` : '';
  }

  async run() {
    const t = q(this.table);

    if (this.op === 'upsert') {
      if (!this.rows.length) return { data: [], error: null, count: null };
      const cols = Object.keys(this.rows[0]);
      const params = [];
      const tuples = this.rows.map(
        (r) =>
          '(' +
          cols
            .map((c) => {
              params.push(r[c] ?? null);
              return `$${params.length}`;
            })
            .join(', ') +
          ')'
      );
      const conflict = String(this.conflict).split(',').map((c) => c.trim());
      const updates = cols
        .filter((c) => !conflict.includes(c))
        .map((c) => `${q(c)} = EXCLUDED.${q(c)}`);
      const sql =
        `INSERT INTO ${t} (${cols.map(q).join(', ')}) VALUES ${tuples.join(', ')} ` +
        `ON CONFLICT (${conflict.map(q).join(', ')}) ` +
        (updates.length ? `DO UPDATE SET ${updates.join(', ')}` : 'DO NOTHING');
      await this.pool.query(sql, params);
      return { data: null, error: null, count: null };
    }

    if (this.op === 'delete') {
      if (!this.wheres.length) throw new Error('delete needs a filter');
      const params = [];
      await this.pool.query(`DELETE FROM ${t}${this.whereSql(params)}`, params);
      return { data: null, error: null, count: null };
    }

    const cols =
      this.cols.trim() === '*' ? '*' : this.cols.split(',').map((c) => q(c.trim())).join(', ');
    const params = [];
    let sql = `SELECT ${cols} FROM ${t}${this.whereSql(params)}`;
    if (this.order_) sql += ` ORDER BY ${q(this.order_[0])} ${this.order_[1] ? 'ASC' : 'DESC'}`;
    if (this.lim != null) sql += ` LIMIT ${Math.max(0, parseInt(this.lim, 10) || 0)}`;
    const { rows } = await this.pool.query(sql, params);

    let count = null;
    if (this.wantCount) {
      const p2 = [];
      const r = await this.pool.query(`SELECT COUNT(*) AS n FROM ${t}${this.whereSql(p2)}`, p2);
      count = Number(r.rows[0].n);
    }
    return { data: this.single ? rows[0] ?? null : rows, error: null, count };
  }

  async exec() {
    try {
      return await this.run();
    } catch (err) {
      return { data: null, error: { message: err.message }, count: null };
    }
  }

  then(resolve, reject) {
    return this.exec().then(resolve, reject);
  }
}

export const createPgClient = (pool) => ({ from: (table) => new Query(pool, table) });
