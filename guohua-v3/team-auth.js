const crypto = require('node:crypto');
const { CoreClient } = require('../community-service/src/core.mjs');

function createTeamAuth(db, sql, ensureCoinWallet, lifetime) {
  const core = new CoreClient(process.env.COMMUNITY_CORE_ORIGIN);
  const sessions = new Map();
  db.exec(`CREATE TABLE IF NOT EXISTS team_identities (
    core_id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL UNIQUE REFERENCES users(id)
  )`);
  const lookup = db.prepare('SELECT user_id FROM team_identities WHERE core_id=?');
  const insert = db.prepare('INSERT INTO team_identities(core_id,user_id) VALUES (?,?)');
  const setRole = db.prepare('UPDATE users SET role=? WHERE id=?');

  // Never bind an existing local account by matching its username or email.
  function mapUser(actor) {
    db.exec('BEGIN IMMEDIATE');
    try {
      let id = lookup.get(actor.id)?.user_id;
      if (!id) {
        const name = sql.userByUsername.get(actor.username) ? 'core_' + crypto.randomUUID() : actor.username;
        id = Number(sql.createUser.run(name, 'core-only', actor.displayName, null).lastInsertRowid);
        insert.run(actor.id, id);
      }
      db.exec('COMMIT');
      ensureCoinWallet(id);
      return id;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  function resolve(token) {
    const session = sessions.get(token);
    if (!session || session.expires <= Date.now()) {
      sessions.delete(token);
      return null;
    }
    const user = sql.userById.get(session.userId);
    return user?.status === 0 ? user : null;
  }

  async function validate(token) {
    const user = resolve(token);
    if (!user) return null;
    const session = sessions.get(token);
    let actor;
    try {
      actor = await core.communityIdentity(session.coreToken);
    } catch (error) {
      if (![401,403].includes(error.status)) throw error;
      sessions.delete(token);
      return null;
    }
    if (actor.id !== session.coreId || !resolve(token)) {
      sessions.delete(token);
      return null;
    }
    const role = actor.admin ? 'admin' : 'user';
    if (user.role !== role) setRole.run(role, user.id);
    return resolve(token);
  }

  async function authenticate(body, register) {
    const payload = { username: String(body.username || '').trim(), password: body.password };
    if (typeof payload.password !== 'string' || !payload.username) return null;
    if (register) {
      if (payload.password !== body.confirmPassword) return null;
      payload.fullName = body.fullName || payload.username;
      payload.email = body.email;
    }
    const response = await fetch(core.origin + (register ? '/api/auth/register' : '/api/auth/login'), {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
      headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)
    });
    if (response.status >= 500) throw Error('Core unavailable');
    if (!response.ok) return null;
    const result = await response.json();
    if (result.success !== true) return null;
    if (register) return { userId:result.data.userId };
    const coreToken = result.data.token;
    if (!coreToken || typeof coreToken !== 'string') return null;
    const actor = await core.communityIdentity(coreToken);
    if (actor.id !== result.data.userId) return null;
    const userId = mapUser(actor);
    const user = sql.userById.get(userId);
    if (user.status !== 0) return null;
    setRole.run(actor.admin ? 'admin' : 'user', userId);
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, { userId, coreId:actor.id, coreToken, expires:Date.now()+lifetime*1000 });
    return { token, user:resolve(token) };
  }

  setInterval(() => {
    for (const [token, session] of sessions) if (session.expires <= Date.now()) sessions.delete(token);
  }, 60000).unref();
  return { authenticate, validate, resolve, logout:token => sessions.delete(token) };
}

module.exports = createTeamAuth;
