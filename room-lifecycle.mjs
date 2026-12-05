import { randomBytes } from 'node:crypto';

export const roomLifecycleSchema = `
CREATE TABLE IF NOT EXISTS room_lifecycle (
  room TEXT PRIMARY KEY REFERENCES rooms(id),
  actor_type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  closed_at INTEGER NOT NULL
);`;

const invitation = () => randomBytes(24).toString('base64url');

function actorIdentity(actor) {
  if (typeof actor === 'string') return {id:actor,type:'member'};
  return {id:actor?.id,type:actor?.type ?? 'member'};
}

function view(record) {
  return record ? {
    room:record.room,
    closed:true,
    closedAt:Number(record.closed_at),
    closedBy:{type:record.actor_type,id:record.actor_id}
  } : null;
}

export function createRoomLifecycle(store) {
  store.run(roomLifecycleSchema);

  function get(room) {
    return view(store.get(`SELECT room,actor_type,actor_id,closed_at
      FROM room_lifecycle WHERE room=?`,room));
  }

  function isClosed(room) {
    return !!store.get('SELECT 1 FROM room_lifecycle WHERE room=?',room);
  }

  function close(room,actor,requireThat) {
    const identity = actorIdentity(actor);
    requireThat(typeof identity.id === 'string' && identity.id.length > 0,403,
      'グループを解散する権限がありません。');
    requireThat(typeof identity.type === 'string' && /^[\w:-]{1,32}$/.test(identity.type),400,
      '操作元を確認してください。');
    return store.transaction(() => {
      const target = store.get("SELECT owner FROM rooms WHERE id=? AND kind='room'",room);
      requireThat(target && target.owner === identity.id,404,'グループを解散できません。');
      const existing = get(room);
      if (existing) return existing;
      const closedAt = Date.now();
      store.run(`INSERT INTO room_lifecycle(room,actor_type,actor_id,closed_at)
        VALUES (?,?,?,?)`,room,identity.type,identity.id,closedAt);
      if (store.all('PRAGMA table_info(room_access)').length) {
        store.run('UPDATE room_access SET invite=?,updated=? WHERE room=?',
          invitation(),closedAt,room);
      }
      return get(room);
    });
  }

  return {get,isClosed,close};
}
