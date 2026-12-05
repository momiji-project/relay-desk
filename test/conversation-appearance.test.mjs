import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../store.mjs';
import { createConversationAppearance } from '../conversation-appearance.mjs';

const requireThat=(condition,status,message)=>{
  if(!condition) throw Object.assign(new Error(message),{status});
};

function setup(t) {
  const store=new Store(':memory:','live');
  t.after(()=>store.db.close());
  store.run("INSERT INTO users(id,provider,subject) VALUES ('aki','google','aki'),('nao','line','nao')");
  store.run("INSERT INTO rooms(id,kind,title,owner,created) VALUES ('group','room','グループ','aki',1)");
  store.run("INSERT INTO rooms(id,kind,title,pair,created) VALUES ('direct','dm','','aki:nao',2)");
  return {store,appearance:createConversationAppearance(store)};
}

test('全体設定はアカウントごとに指定項目だけを更新しチュートリアル状態も保持する',t=>{
  const {appearance}=setup(t);
  assert.deepEqual(appearance.global('aki'),{
    theme:null,color:null,wallpaper:null,tutorial:null
  });

  const first=Object.freeze({theme:'slate',color:'sage',tutorial:'intro'});
  assert.deepEqual(appearance.setGlobal('aki',first,requireThat),{
    theme:'slate',color:'sage',wallpaper:null,tutorial:'intro'
  });
  const wallpaper=Object.freeze({wallpaper:'paper'});
  assert.deepEqual(appearance.setGlobal('aki',wallpaper,requireThat),{
    theme:'slate',color:'sage',wallpaper:'paper',tutorial:'intro'
  });
  assert.deepEqual(first,{theme:'slate',color:'sage',tutorial:'intro'});
  assert.deepEqual(wallpaper,{wallpaper:'paper'});
  assert.deepEqual(appearance.global('nao'),{
    theme:null,color:null,wallpaper:null,tutorial:null
  });

  const exposed=appearance.global('aki');
  exposed.theme='moss';
  exposed.tutorial='hidden';
  assert.deepEqual(appearance.global('aki'),{
    theme:'slate',color:'sage',wallpaper:'paper',tutorial:'intro'
  });
  assert.deepEqual(appearance.setGlobal('aki',{tutorial:'hidden',color:null},requireThat),{
    theme:'slate',color:null,wallpaper:'paper',tutorial:'hidden'
  });
  appearance.initializeTutorial('aki');
  appearance.initializeTutorial('nao');
  assert.equal(appearance.global('aki').tutorial,'hidden');
  assert.equal(appearance.global('nao').tutorial,'intro');
  assert.deepEqual(appearance.setGlobal('aki',{tutorial:null},requireThat),{
    theme:'slate',color:null,wallpaper:'paper',tutorial:null
  });
});

test('未登録の見た目・チュートリアル値・対象外フィールドを保存しない',t=>{
  const {appearance}=setup(t);
  for (const invalid of [
    {theme:'unknown-theme'},
    {color:'unknown-color'},
    {wallpaper:'unknown-wallpaper'},
    {tutorial:'later'},
    {unexpected:'value'},
    {},
    []
  ]) {
    assert.throws(()=>appearance.setGlobal('aki',invalid,requireThat),error=>error.status===400);
  }
  assert.throws(()=>appearance.setGlobal('missing',{theme:'moss'},requireThat),error=>error.status===404);
  assert.deepEqual(appearance.global('aki'),{
    theme:null,color:null,wallpaper:null,tutorial:null
  });
  assert.throws(()=>appearance.setPersonal('aki','group',{tutorial:'intro'},requireThat),
    error=>error.status===400);
  assert.throws(()=>appearance.setShared('group',{theme:'moss'},requireThat),
    error=>error.status===400);
});

test('会話の個人設定は本人にだけ、共有設定はグループ参加者へ返す',t=>{
  const {appearance}=setup(t);
  assert.deepEqual(appearance.getRoom('aki','group'),{
    personal:{color:null,wallpaper:null},shared:{color:null,wallpaper:null}
  });
  const personal=Object.freeze({color:'rose'});
  assert.deepEqual(appearance.setPersonal('aki','group',personal,requireThat),{
    personal:{color:'rose',wallpaper:null},shared:{color:null,wallpaper:null}
  });
  assert.deepEqual(appearance.setPersonal('aki','group',{wallpaper:'dots'},requireThat),{
    personal:{color:'rose',wallpaper:'dots'},shared:{color:null,wallpaper:null}
  });
  assert.deepEqual(appearance.setShared('group',Object.freeze({color:'moss',wallpaper:'grid'}),requireThat),{
    color:'moss',wallpaper:'grid'
  });
  assert.deepEqual(appearance.getRoom('aki','group'),{
    personal:{color:'rose',wallpaper:'dots'},shared:{color:'moss',wallpaper:'grid'}
  });
  assert.deepEqual(appearance.getRoom('nao','group'),{
    personal:{color:null,wallpaper:null},shared:{color:'moss',wallpaper:'grid'}
  });
  appearance.setPersonal('nao','group',{color:'ocean'},requireThat);
  assert.equal(appearance.getRoom('aki','group').personal.color,'rose');
  assert.equal(appearance.getRoom('nao','group').personal.color,'ocean');
  assert.deepEqual(personal,{color:'rose'});
  assert.deepEqual(appearance.setPersonal('aki','group',{wallpaper:null},requireThat).personal,
    {color:'rose',wallpaper:null});
});

test('共有設定はグループだけに設定し一覧を定数回の問い合わせで装飾する',t=>{
  const {store,appearance}=setup(t);
  appearance.setPersonal('aki','group',{color:'plum'},requireThat);
  appearance.setPersonal('nao','group',{color:'rose'},requireThat);
  appearance.setPersonal('aki','direct',{wallpaper:'linen'},requireThat);
  appearance.setShared('group',{wallpaper:'moss-garden'},requireThat);
  assert.throws(()=>appearance.setShared('direct',{color:'moss'},requireThat),error=>error.status===400);
  assert.throws(()=>appearance.setShared('missing',{color:'moss'},requireThat),error=>error.status===404);

  const originalAll=store.all.bind(store);
  let appearanceQueries=0;
  store.all=(sql,...args)=>{
    if (/FROM conversation_(?:personal|shared)_appearance/.test(sql)) appearanceQueries++;
    return originalAll(sql,...args);
  };
  const rows=[{id:'group',title:'グループ'},{id:'direct',title:'個別'}];
  assert.equal(appearance.decorateInbox('aki',rows),rows);
  assert.equal(appearanceQueries,2);
  assert.deepEqual(rows,[
    {
      id:'group',title:'グループ',personalAppearance:{color:'plum',wallpaper:null},
      sharedAppearance:{color:null,wallpaper:'moss-garden'}
    },
    {
      id:'direct',title:'個別',personalAppearance:{color:null,wallpaper:'linen'},
      sharedAppearance:{color:null,wallpaper:null}
    }
  ]);
  assert.notEqual(rows[0].personalAppearance.color,'rose');
  assert.deepEqual(appearance.decorateInbox('aki',[]),[]);
  assert.equal(appearanceQueries,2);
});
