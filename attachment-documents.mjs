const utf8 = new TextDecoder('utf-8',{fatal:true});
const zipSignatures = {local:0x04034b50,central:0x02014b50,end:0x06054b50};
const officeParts = new Map([
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document','word/document.xml'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','xl/workbook.xml'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation','ppt/presentation.xml']
]);
const legacyStreams = new Map([
  ['application/msword',['WordDocument']],
  ['application/vnd.ms-excel',['Workbook','Book']],
  ['application/vnd.ms-powerpoint',['PowerPoint Document']]
]);
const compoundSignature=Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]);
const freeSector=0xffffffff, endOfChain=0xfffffffe, fatSector=0xfffffffd, difatSector=0xfffffffc;

function safeText(bytes) {
  try {
    return !utf8.decode(bytes).includes(String.fromCharCode(0));
  } catch {
    return false;
  }
}

function zipParts(bytes) {
  if (bytes.length < 22) return null;
  const earliest = Math.max(0,bytes.length-65_557);
  let end = -1;
  for (let offset=bytes.length-22; offset>=earliest; offset--) {
    if (bytes.readUInt32LE(offset)===zipSignatures.end && offset+22+bytes.readUInt16LE(offset+20)===bytes.length) {
      end=offset;
      break;
    }
  }
  if (end<0 || bytes.readUInt16LE(end+4)!==0 || bytes.readUInt16LE(end+6)!==0) return null;
  const onDisk=bytes.readUInt16LE(end+8), count=bytes.readUInt16LE(end+10);
  const centralSize=bytes.readUInt32LE(end+12), centralOffset=bytes.readUInt32LE(end+16);
  if (count!==onDisk || count===0 || count===0xffff || centralSize===0xffffffff || centralOffset===0xffffffff ||
      count>10_000 || centralOffset+centralSize!==end) return null;
  const names=new Set();
  let cursor=centralOffset;
  for (let entry=0; entry<count; entry++) {
    if (cursor+46>end || bytes.readUInt32LE(cursor)!==zipSignatures.central) return null;
    const flags=bytes.readUInt16LE(cursor+8), compression=bytes.readUInt16LE(cursor+10);
    const compressedSize=bytes.readUInt32LE(cursor+20);
    const nameSize=bytes.readUInt16LE(cursor+28), extraSize=bytes.readUInt16LE(cursor+30), commentSize=bytes.readUInt16LE(cursor+32);
    const disk=bytes.readUInt16LE(cursor+34), localOffset=bytes.readUInt32LE(cursor+42);
    const next=cursor+46+nameSize+extraSize+commentSize;
    if ((flags&1)!==0 || ![0,8].includes(compression) || disk!==0 || next>end || localOffset+30>centralOffset ||
        bytes.readUInt32LE(localOffset)!==zipSignatures.local) return null;
    const localFlags=bytes.readUInt16LE(localOffset+6), localCompression=bytes.readUInt16LE(localOffset+8);
    const localNameSize=bytes.readUInt16LE(localOffset+26);
    const localExtraSize=bytes.readUInt16LE(localOffset+28);
    const dataOffset=localOffset+30+localNameSize+localExtraSize;
    if ((localFlags&1)!==0 || localCompression!==compression || localNameSize!==nameSize ||
        dataOffset>centralOffset || compressedSize>centralOffset-dataOffset) return null;
    const encoded=bytes.subarray(cursor+46,cursor+46+nameSize);
    const localEncoded=bytes.subarray(localOffset+30,localOffset+30+localNameSize);
    if (!encoded.equals(localEncoded)) return null;
    let name;
    try { name=(flags&0x800)!==0 ? utf8.decode(encoded) : encoded.toString('latin1'); }
    catch { return null; }
    if (!name || name.includes(String.fromCharCode(0)) || name.startsWith('/') || name.includes('\\') || name.split('/').includes('..')) return null;
    names.add(name);
    cursor=next;
  }
  return cursor===end ? names : null;
}

function compoundStreams(bytes) {
  if (bytes.length<1536 || !bytes.subarray(0,8).equals(compoundSignature)) return null;
  const major=bytes.readUInt16LE(26), sectorShift=bytes.readUInt16LE(30);
  const sectorSize=2**sectorShift;
  if (bytes.readUInt16LE(28)!==0xfffe || bytes.readUInt16LE(32)!==6 ||
      !((major===3 && sectorShift===9) || (major===4 && sectorShift===12)) ||
      bytes.readUInt32LE(56)!==4096 || bytes.length%sectorSize!==0) return null;
  const sectorCount=bytes.length/sectorSize-1;
  const fatCount=bytes.readUInt32LE(44), firstDirectory=bytes.readUInt32LE(48);
  const firstDifat=bytes.readUInt32LE(68), difatCount=bytes.readUInt32LE(72);
  if (!fatCount || fatCount>sectorCount || difatCount>sectorCount || firstDirectory>=sectorCount) return null;
  const sector=(index) => index<sectorCount ? bytes.subarray((index+1)*sectorSize,(index+2)*sectorSize) : null;
  const fatIndexes=[];
  for(let index=0; index<109 && fatIndexes.length<fatCount; index++) {
    const value=bytes.readUInt32LE(76+index*4);
    if(value!==freeSector) fatIndexes.push(value);
  }
  const difatIndexes=[];
  const difatIndexSet=new Set();
  if(fatIndexes.length<fatCount) {
    if(!difatCount || firstDifat>=sectorCount) return null;
    let current=firstDifat;
    const perSector=sectorSize/4-1;
    for(let chain=0; chain<difatCount; chain++) {
      if(current>=sectorCount || difatIndexSet.has(current)) return null;
      difatIndexes.push(current);
      difatIndexSet.add(current);
      const block=sector(current);
      for(let index=0; index<perSector && fatIndexes.length<fatCount; index++) {
        const value=block.readUInt32LE(index*4);
        if(value!==freeSector) fatIndexes.push(value);
      }
      const following=block.readUInt32LE(perSector*4);
      if(chain===difatCount-1) {
        if(following!==endOfChain && following!==freeSector) return null;
      } else if(following>=sectorCount) return null;
      current=following;
    }
  } else if(difatCount!==0 || firstDifat!==endOfChain) return null;
  const fatIndexSet=new Set(fatIndexes);
  if(fatIndexes.length!==fatCount || fatIndexSet.size!==fatCount || fatIndexes.some(index=>index>=sectorCount || difatIndexSet.has(index))) return null;
  const fat=Buffer.concat(fatIndexes.map(sector));
  const next=(index) => index*4+4<=fat.length ? fat.readUInt32LE(index*4) : freeSector;
  if(fatIndexes.some(index=>next(index)!==fatSector) || difatIndexes.some(index=>next(index)!==difatSector)) return null;
  const directory=[];
  const visited=new Set();
  for(let index=firstDirectory; index!==endOfChain; index=next(index)) {
    if(index>=sectorCount || visited.has(index) || visited.size>sectorCount || fatIndexSet.has(index) || difatIndexSet.has(index)) return null;
    visited.add(index);
    const block=sector(index);
    if(!block) return null;
    directory.push(block);
  }
  if(!directory.length) return null;
  const entries=Buffer.concat(directory), names=new Set();
  let root=false;
  for(let offset=0; offset+128<=entries.length; offset+=128) {
    const nameSize=entries.readUInt16LE(offset+64), type=entries[offset+66];
    if(type===0) continue;
    if(![1,2,5].includes(type) || nameSize<2 || nameSize>64 || nameSize%2!==0) return null;
    const encoded=entries.subarray(offset,offset+nameSize-2);
    const name=encoded.toString('utf16le');
    if(!name || name.includes(String.fromCharCode(0)) || !Buffer.from(name,'utf16le').equals(encoded)) return null;
    if(type===5) root=true;
    if(type===2) names.add(name);
  }
  return root ? names : null;
}

function validLegacyOffice(type,bytes) {
  const required=legacyStreams.get(type);
  if(!required) return false;
  const names=compoundStreams(bytes);
  return Boolean(names && !names.has('EncryptedPackage') && required.some(name=>names.has(name)));
}

function validOfficePackage(type,bytes) {
  const mainPart=officeParts.get(type);
  if (!mainPart) return false;
  const names=zipParts(bytes);
  return Boolean(names?.has('[Content_Types].xml') && names.has(mainPart));
}

export function validAttachmentBody(type,bytes) {
  if (type==='image/png') return bytes.length>=24 && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (type==='image/jpeg') return bytes.length>=8 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255;
  if (type==='image/webp') return bytes.length>=16 && bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP';
  if (type==='video/mp4') return bytes.length>=16 && bytes.toString('ascii',4,8)==='ftyp';
  if (type==='video/webm') return bytes.length>=16 && bytes.subarray(0,4).equals(Buffer.from([26,69,223,163]));
  if (type==='application/pdf') return bytes.length>=5 && bytes.toString('ascii',0,5)==='%PDF-';
  if (type==='text/plain' || type==='text/csv') return safeText(bytes);
  return officeParts.has(type) ? validOfficePackage(type,bytes) : validLegacyOffice(type,bytes);
}
