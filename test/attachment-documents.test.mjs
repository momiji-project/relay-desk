import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './support.mjs';
import { canonicalAttachmentType } from '../public/attachment-formats.js';
import { validAttachmentBody } from '../attachment-documents.mjs';

const officeTypes = {
  docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation'
};

function zip(entries) {
  const locals=[];
  const centrals=[];
  let offset=0;
  for (const [name,value=''] of entries) {
    const encoded=Buffer.from(name,'ascii');
    const body=Buffer.from(value);
    const local=Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50,0);
    local.writeUInt16LE(20,4);
    local.writeUInt32LE(0,14);
    local.writeUInt32LE(body.length,18);
    local.writeUInt32LE(body.length,22);
    local.writeUInt16LE(encoded.length,26);
    locals.push(local,encoded,body);
    const central=Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50,0);
    central.writeUInt16LE(20,4);
    central.writeUInt16LE(20,6);
    central.writeUInt32LE(0,16);
    central.writeUInt32LE(body.length,20);
    central.writeUInt32LE(body.length,24);
    central.writeUInt16LE(encoded.length,28);
    central.writeUInt32LE(offset,42);
    centrals.push(central,encoded);
    offset+=local.length+encoded.length+body.length;
  }
  const directory=Buffer.concat(centrals);
  const end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0);
  end.writeUInt16LE(entries.length,8);
  end.writeUInt16LE(entries.length,10);
  end.writeUInt32LE(directory.length,12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...locals,directory,end]);
}

function office(ext,override) {
  const part=override || {docx:'word/document.xml',xlsx:'xl/workbook.xml',pptx:'ppt/presentation.xml'}[ext];
  return zip([['[Content_Types].xml','<Types/>'],[part,'<document/>']]);
}

function compound(streamNames,{difat=false}={}) {
  const header=Buffer.alloc(512);
  Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]).copy(header);
  header.writeUInt16LE(0x3e,24);
  header.writeUInt16LE(3,26);
  header.writeUInt16LE(0xfffe,28);
  header.writeUInt16LE(9,30);
  header.writeUInt16LE(6,32);
  const fatIndexes=difat ? Array.from({length:110},(_,index)=>index+2) : [1];
  header.writeUInt32LE(fatIndexes.length,44);
  header.writeUInt32LE(0,48);
  header.writeUInt32LE(4096,56);
  header.writeUInt32LE(0xfffffffe,60);
  header.writeUInt32LE(difat ? 1 : 0xfffffffe,68);
  header.writeUInt32LE(difat ? 1 : 0,72);
  for(let offset=76; offset<512; offset+=4) header.writeUInt32LE(0xffffffff,offset);
  fatIndexes.slice(0,109).forEach((value,index)=>header.writeUInt32LE(value,76+index*4));
  const directory=Buffer.alloc(512);
  const entry=(index,name,type) => {
    const encoded=Buffer.from(name+String.fromCharCode(0),'utf16le');
    encoded.copy(directory,index*128);
    directory.writeUInt16LE(encoded.length,index*128+64);
    directory[index*128+66]=type;
    directory.writeUInt32LE(0xfffffffe,index*128+116);
  };
  entry(0,'Root Entry',5);
  streamNames.slice(0,3).forEach((name,index)=>entry(index+1,name,2));
  if(!difat) {
    const fat=Buffer.alloc(512,0xff);
    fat.writeUInt32LE(0xfffffffe,0);
    fat.writeUInt32LE(0xfffffffd,4);
    return Buffer.concat([header,directory,fat]);
  }
  const difatBlock=Buffer.alloc(512,0xff);
  difatBlock.writeUInt32LE(fatIndexes.at(-1),0);
  difatBlock.writeUInt32LE(0xfffffffe,508);
  const fatTable=Buffer.alloc(fatIndexes.length*512,0xff);
  fatTable.writeUInt32LE(0xfffffffe,0);
  fatTable.writeUInt32LE(0xfffffffc,4);
  fatIndexes.forEach(index=>fatTable.writeUInt32LE(0xfffffffd,index*4));
  return Buffer.concat([header,directory,difatBlock,fatTable]);
}

function browser(url) {
  const jar=new Map();
  return async (route,method='GET',body,extra={}) => {
    const headers={cookie:[...jar].map(([key,value])=>key+'='+value).join('; '),...extra};
    if(method!=='GET') headers.Origin=url;
    if(body!==undefined && !Object.hasOwn(headers,'Content-Type')) headers['Content-Type']='application/json';
    const encoded=headers['Content-Type']==='application/json' ? JSON.stringify(body) : body;
    const response=await fetch(url+route,{method,headers,body:encoded,redirect:'manual'});
    for(const cookie of response.headers.getSetCookie()) {
      const [key,value]=cookie.split(';')[0].split('=');
      if(value) jar.set(key,value); else jar.delete(key);
    }
    const result=(response.headers.get('content-type')||'').includes('json') ? await response.json() : await response.arrayBuffer();
    return {status:response.status,result,headers:response.headers};
  };
}

test('添付形式は拡張子とMIMEを一致させ、既知形式のブラウザfallbackだけを正規化する',() => {
  assert.equal(canonicalAttachmentType('report.DOCX',officeTypes.docx),officeTypes.docx);
  assert.equal(canonicalAttachmentType('report.docx','application/octet-stream'),officeTypes.docx);
  assert.equal(canonicalAttachmentType('report.xlsx',''),officeTypes.xlsx);
  assert.equal(canonicalAttachmentType('report.docx','application/pdf'),null);
  assert.equal(canonicalAttachmentType('report.pdf',officeTypes.docx),null);
  assert.equal(canonicalAttachmentType('scan.jfif','image/jpeg'),'image/jpeg');
  assert.equal(canonicalAttachmentType('extensionless','application/pdf'),'application/pdf');
  assert.equal(canonicalAttachmentType('list.csv','application/vnd.ms-excel'),'text/csv');
  assert.equal(canonicalAttachmentType('list.csv','text/plain'),'text/csv');
  assert.equal(canonicalAttachmentType('payload.zip','application/zip'),null);
  assert.equal(canonicalAttachmentType('page.html','text/html'),null);
  assert.equal(canonicalAttachmentType('drawing.svg','image/svg+xml'),null);
  assert.equal(canonicalAttachmentType('legacy.doc','application/msword'),'application/msword');
  assert.equal(canonicalAttachmentType('legacy.xls','application/octet-stream'),'application/vnd.ms-excel');
  assert.equal(canonicalAttachmentType('legacy.ppt','application/vnd.ms-powerpoint'),'application/vnd.ms-powerpoint');
});

test('CSVとOffice文書は本文の署名・ZIPディレクトリ・文書種別を検証する',() => {
  assert.equal(validAttachmentBody('text/csv',Buffer.from('\ufeff名前,状態\r\n秋山,完了\r\n')),true);
  assert.equal(validAttachmentBody('text/csv',Buffer.from([0xff,0xfe,0x41,0])),false);
  for(const ext of Object.keys(officeTypes)) assert.equal(validAttachmentBody(officeTypes[ext],office(ext)),true);
  assert.equal(validAttachmentBody(officeTypes.docx,office('docx','xl/workbook.xml')),false);
  assert.equal(validAttachmentBody(officeTypes.docx,zip([['word/document.xml','<document/>']])),false);
  assert.equal(validAttachmentBody(officeTypes.docx,Buffer.from('%PDF-1.7')),false);
  assert.equal(validAttachmentBody(officeTypes.docx,zip([['random.bin','data']])),false);
  assert.equal(validAttachmentBody('application/msword',compound(['WordDocument'])),true);
  assert.equal(validAttachmentBody('application/msword',compound(['WordDocument'],{difat:true})),true);
  assert.equal(validAttachmentBody('application/vnd.ms-excel',compound(['Workbook'])),true);
  assert.equal(validAttachmentBody('application/vnd.ms-powerpoint',compound(['PowerPoint Document'])),true);
  assert.equal(validAttachmentBody('application/msword',compound(['Workbook'])),false);
  assert.equal(validAttachmentBody('application/msword',compound(['WordDocument','EncryptedPackage'])),false);
});

test('文書添付は参加者だけがメッセージ・ライブラリからダウンロードできる',async t => {
  const {url,stop}=await fixture();
  t.after(stop);
  const login=async id => {
    const request=browser(url);
    assert.equal((await request('/api/demo','POST',{id})).status,200);
    return request;
  };
  const [sender,receiver,outsider]=await Promise.all(['aki','nao','mina'].map(login));
  const room=(await sender('/api/dm','POST',{peer:'nao'})).result.room;
  const base='/api/rooms/'+room;
  const content=office('docx');
  const wrongMime=await sender(base+'/uploads','POST',content,{'Content-Type':'application/pdf','X-File-Name':'proposal.docx'});
  assert.equal(wrongMime.status,415);
  const wrongBody=await sender(base+'/uploads','POST',Buffer.from('%PDF-1.7'),{'Content-Type':officeTypes.docx,'X-File-Name':'proposal.docx'});
  assert.equal(wrongBody.status,415);
  const title='企画📄'.repeat(70);
  const expectedName=Array.from(title).slice(0,115).join('')+'.docx';
  const upload=await sender(base+'/uploads','POST',content,{
    'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(title+'.docx')
  });
  assert.equal(upload.status,201);
  assert.equal(upload.result.name,expectedName);
  assert.equal(upload.result.type,officeTypes.docx);
  const asset='/api/attachments/'+upload.result.id;
  assert.equal((await receiver(asset)).status,404);
  assert.equal((await sender(base+'/messages','POST',{body:'企画書です',attachments:[upload.result.id]})).status,201);
  const downloaded=await receiver(asset);
  assert.equal(downloaded.status,200);
  assert.equal(downloaded.headers.get('content-type'),officeTypes.docx);
  const disposition=downloaded.headers.get('content-disposition');
  assert.match(disposition,/^attachment;/);
  assert.equal(decodeURIComponent(disposition.split("UTF-8''")[1]),expectedName);
  assert.equal(downloaded.headers.get('x-content-type-options'),'nosniff');
  assert.equal((await outsider(asset)).status,404);
  assert.equal((await outsider(base+'/library?kind=files')).status,404);
  const library=await receiver(base+'/library?kind=files');
  assert.equal(library.status,200);
  assert.equal(library.result.items[0].name,expectedName);
  assert.equal(library.result.items[0].type,officeTypes.docx);
});

test('添付ライブラリは会話全体のファイル名を種類別に検索する',async t => {
  const {url,stop}=await fixture();
  t.after(stop);
  const login=async id => {
    const request=browser(url);
    assert.equal((await request('/api/demo','POST',{id})).status,200);
    return request;
  };
  const [sender,receiver,outsider]=await Promise.all(['aki','nao','mina'].map(login));
  const room=(await sender('/api/dm','POST',{peer:'nao'})).result.room;
  const base='/api/rooms/'+room;
  const upload=async (name,type,body) => {
    const response=await sender(base+'/uploads','POST',body,{'Content-Type':type,'X-File-Name':encodeURIComponent(name)});
    assert.equal(response.status,201);
    return response.result.id;
  };
  const post=async attachments => {
    const response=await sender(base+'/messages','POST',{body:'検索用の添付',attachments});
    assert.equal(response.status,201);
    return response.result.id;
  };

  const target=await upload('過去のガイド設計%_ALPHA.txt','text/plain','過去の資料');
  const targetMessage=await post([target]);
  const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(16)]);
  await post([await upload('設計%_ALPHA.png','image/png',png)]);
  const pending=[];
  for(let index=0;index<31;index++) {
    pending.push(await upload('later-'+String(index).padStart(2,'0')+'.txt','text/plain','新しい資料 '+index));
    if(pending.length===3) await post(pending.splice(0));
  }
  if(pending.length) await post(pending);

  const first=await receiver(base+'/library?kind=files');
  assert.equal(first.status,200);
  assert.equal(first.result.items.length,30);
  assert.ok(first.result.next);
  assert.equal(first.result.items.some(item=>item.id===target),false);
  const second=await receiver(base+'/library?kind=files&before='+first.result.next);
  assert.equal(second.status,200);
  assert.equal(second.result.items.some(item=>item.id===target),true);

  const searched=await receiver(base+'/library?kind=files&q='+encodeURIComponent('  設計%_alpha  '));
  assert.equal(searched.status,200);
  assert.deepEqual(searched.result.items.map(item=>item.id),[target]);
  assert.equal(searched.result.next,null);
  const literal=await receiver(base+'/library?kind=files&q='+encodeURIComponent('%_'));
  assert.deepEqual(literal.result.items.map(item=>item.id),[target]);
  const normalized=await receiver(base+'/library?kind=files&q='+encodeURIComponent('カ\u3099イト\u3099設計'));
  assert.deepEqual(normalized.result.items.map(item=>item.id),[target]);
  assert.deepEqual((await receiver(base+'/library?kind=files&q='+encodeURIComponent("' OR 1=1 --"))).result.items,[]);
  const images=await receiver(base+'/library?kind=images&q='+encodeURIComponent('設計%_alpha'));
  assert.equal(images.result.items.length,1);
  assert.equal(images.result.items[0].name,'設計%_ALPHA.png');
  assert.deepEqual((await receiver(base+'/library?kind=videos&q=alpha')).result.items,[]);
  assert.equal((await outsider(base+'/library?kind=files&q=alpha')).status,404);
  assert.equal((await receiver(base+'/library?kind=files&q='+encodeURIComponent('あ'.repeat(81)))).status,400);

  const other=(await sender('/api/dm','POST',{peer:'mina'})).result.room;
  const otherBase='/api/rooms/'+other;
  const otherUpload=await sender(otherBase+'/uploads','POST','別会話の資料',{
    'Content-Type':'text/plain','X-File-Name':encodeURIComponent('別会話_ALPHAX.txt')
  });
  assert.equal(otherUpload.status,201);
  assert.equal((await sender(otherBase+'/messages','POST',{body:'別会話',attachments:[otherUpload.result.id]})).status,201);
  assert.deepEqual((await receiver(base+'/library?kind=files&q=alphax')).result.items,[]);

  assert.equal((await sender('/api/messages/'+targetMessage+'/delete','POST')).status,200);
  assert.deepEqual((await receiver(base+'/library?kind=files&q=alpha')).result.items,[]);
});
