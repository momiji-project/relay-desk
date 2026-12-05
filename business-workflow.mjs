const scopes = new Set(['group','direct','both']);
const statuses = new Set(['','new','in-progress','waiting','done']);
const idPattern = /^[\w-]{1,64}$/;

function prepare(store) {
  store.run(`CREATE TABLE IF NOT EXISTS business_workflow_terms (
    account TEXT NOT NULL REFERENCES operator_accounts(id), normalized TEXT NOT NULL,
    term TEXT NOT NULL, scope TEXT NOT NULL CHECK (scope IN ('group','direct','both')),
    updated_by TEXT NOT NULL REFERENCES operator_users(id), updated INTEGER NOT NULL,
    PRIMARY KEY(account,normalized))`);
  store.run(`CREATE TABLE IF NOT EXISTS business_conversation_workflow (
    account TEXT NOT NULL REFERENCES operator_accounts(id), room TEXT NOT NULL REFERENCES rooms(id),
    priority INTEGER NOT NULL CHECK (priority BETWEEN 1 AND 5),
    status TEXT NOT NULL CHECK (status IN ('','new','in-progress','waiting','done')),
    updated_by TEXT NOT NULL REFERENCES operator_users(id), updated INTEGER NOT NULL,
    PRIMARY KEY(account,room))`);
  store.run('CREATE INDEX IF NOT EXISTS business_workflow_room ON business_conversation_workflow(room)');
}

function normalized(value) {
  return value.normalize('NFKC').toLocaleLowerCase('ja-JP');
}

function linkedConversation(store,account,room) {
  if (!idPattern.test(room)) return null;
  return store.get(`SELECT 'direct' AS scope FROM operator_threads WHERE account=? AND room=?
    UNION ALL SELECT 'group' AS scope FROM operator_groups WHERE account=? AND room=? LIMIT 1`,
  account,room,account,room);
}

function workflowState(store,account,room) {
  const row=store.get(`SELECT priority,status FROM business_conversation_workflow
    WHERE account=? AND room=?`,account,room);
  return {priority:row?.priority || 3,status:row?.status || ''};
}

function termList(store,account) {
  return store.all(`SELECT term,scope FROM business_workflow_terms
    WHERE account=? ORDER BY normalized`,account);
}

function checkedTerms(value,requireThat) {
  requireThat(Array.isArray(value) && value.length<=50,400,'NGワードは50件以内で設定してください。');
  const seen=new Set();
  return value.map(item=>{
    requireThat(item && typeof item==='object' && !Array.isArray(item),400,'NGワードの設定を確認してください。');
    requireThat(typeof item.term==='string',400,'NGワードを確認してください。');
    const term=item.term.trim();
    requireThat(term.length>0 && term.length<=80 && !term.includes('\0') && !/[\r\n\t]/.test(term),400,
      'NGワードは1行80文字以内で入力してください。');
    requireThat(scopes.has(item.scope),400,'NGワードの対象を確認してください。');
    const key=normalized(term);
    requireThat(!seen.has(key),400,'同じNGワードが重複しています。');
    seen.add(key);
    return {term,scope:item.scope,normalized:key};
  });
}

export function hasRestrictedBusinessTerms(store,room,body) {
  const linked=store.get(`SELECT account,'direct' AS scope FROM operator_threads WHERE room=?
    UNION ALL SELECT account,'group' AS scope FROM operator_groups WHERE room=? LIMIT 1`,room,room);
  if (!linked || typeof body!=='string' || !body) return false;
  return hasRestrictedTermsFor(store,linked.account,linked.scope,body);
}

export function hasRestrictedTermsFor(store,account,scope,body) {
  const content=normalized(body);
  return store.all(`SELECT normalized FROM business_workflow_terms
    WHERE account=? AND scope IN (?, 'both')`,account,scope)
    .some(item=>content.includes(item.normalized));
}

export function assertBusinessContent(store,room,body,requireThat) {
  requireThat(!hasRestrictedBusinessTerms(store,room,body),400,
    '送信できない表現が含まれています。内容を修正してください。');
  return true;
}

export function createBusinessWorkflow({store}={}) {
  prepare(store);

  function decorate(account,rows) {
    const states=new Map(store.all(`SELECT room,priority,status FROM business_conversation_workflow
      WHERE account=?`,account).map(row=>[row.room,row]));
    return rows.map(row=>{
      const state=states.get(row.id);
      return {...row,priority:state?.priority || 3,status:state?.status || ''};
    });
  }

  async function manageRoute({path,url,method,req,input,res,json,requireThat,account,member,operator,currentAgain,throttle}) {
    const root='/api/manage/accounts/'+account;
    if (path===root+'/workflow') {
      if (method==='GET') {
        json(res,200,{terms:termList(store,account)});
        return true;
      }
      requireThat(method==='PATCH',405,'この操作には対応していません。');
      requireThat(['owner','admin'].includes(member.role),403,'この操作を行う権限がありません。');
      throttle?.('business-workflow:'+account,60);
      const data=await input(req);
      requireThat(data && typeof data==='object' && !Array.isArray(data),400,'設定を確認してください。');
      const terms=checkedTerms(data.terms,requireThat);
      currentAgain();
      const now=Date.now();
      store.transaction(()=>{
        store.run('DELETE FROM business_workflow_terms WHERE account=?',account);
        for (const item of terms) store.run(`INSERT INTO business_workflow_terms
          (account,normalized,term,scope,updated_by,updated) VALUES (?,?,?,?,?,?)`,
        account,item.normalized,item.term,item.scope,operator.id,now);
      });
      json(res,200,{terms:termList(store,account)});
      return true;
    }

    const match=path.match(new RegExp('^'+root.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+
      '/conversations/([\\w-]{1,64})/(workflow|search)$'));
    if (!match) return false;
    const [,room,action]=match;
    requireThat(linkedConversation(store,account,room),404,'会話が見つかりません。');
    if (action==='workflow') {
      if (method==='GET') {
        json(res,200,workflowState(store,account,room));
        return true;
      }
      requireThat(method==='PATCH',405,'この操作には対応していません。');
      throttle?.('business-conversation-workflow:'+operator.id,180);
      const data=await input(req);
      requireThat(data && typeof data==='object' && !Array.isArray(data),400,'対応状況を確認してください。');
      requireThat(Number.isSafeInteger(data.priority) && data.priority>=1 && data.priority<=5,400,
        '優先度は1から5で指定してください。');
      const status=data.status===undefined?'':data.status;
      requireThat(statuses.has(status),400,'対応状況を確認してください。');
      currentAgain();
      requireThat(linkedConversation(store,account,room),404,'会話が見つかりません。');
      store.run(`INSERT INTO business_conversation_workflow(account,room,priority,status,updated_by,updated)
        VALUES (?,?,?,?,?,?) ON CONFLICT(account,room) DO UPDATE SET priority=excluded.priority,
        status=excluded.status,updated_by=excluded.updated_by,updated=excluded.updated`,
      account,room,data.priority,status,operator.id,Date.now());
      json(res,200,workflowState(store,account,room));
      return true;
    }

    requireThat(method==='GET',405,'この操作には対応していません。');
    const raw=url.searchParams.get('q');
    requireThat(typeof raw==='string',400,'検索語を入力してください。');
    const query=raw.trim();
    requireThat(query.length>0 && query.length<=120 && !query.includes('\0'),400,
      '検索語は120文字以内で入力してください。');
    throttle?.('business-conversation-search:'+operator.id,240);
    const items=store.all(`SELECT m.id,m.body,m.at,u.name FROM messages m
      JOIN users u ON u.id=m.uid WHERE m.room=? AND m.deleted IS NULL
      AND instr(lower(m.body),lower(?))>0 ORDER BY m.id DESC LIMIT 100`,room,query);
    json(res,200,items);
    return true;
  }

  return {manageRoute,decorate,state:(account,room)=>workflowState(store,account,room)};
}
