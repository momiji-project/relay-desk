const formats = [
  {extensions:['png'], type:'image/png'},
  {extensions:['jpg','jpeg'], type:'image/jpeg'},
  {extensions:['webp'], type:'image/webp'},
  {extensions:['mp4'], type:'video/mp4'},
  {extensions:['webm'], type:'video/webm'},
  {extensions:['pdf'], type:'application/pdf'},
  {extensions:['txt'], type:'text/plain'},
  {extensions:['csv'], type:'text/csv'},
  {extensions:['doc'], type:'application/msword'},
  {extensions:['docx'], type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},
  {extensions:['xls'], type:'application/vnd.ms-excel'},
  {extensions:['xlsx'], type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'},
  {extensions:['ppt'], type:'application/vnd.ms-powerpoint'},
  {extensions:['pptx'], type:'application/vnd.openxmlformats-officedocument.presentationml.presentation'}
];

const byExtension = new Map(formats.flatMap(format => format.extensions.map(extension => [extension,format.type])));
const fallbackTypes = new Set(['','application/octet-stream']);
const legacyLooseTypes = new Set(['image/png','image/jpeg','image/webp','video/mp4','video/webm','application/pdf']);
const csvTypes = new Set(['text/csv','text/plain','application/csv','application/vnd.ms-excel']);

export const attachmentAccept = formats.flatMap(format => [format.type,...format.extensions.map(extension => '.'+extension)]).join(',');
export const attachmentFormatMessage = 'PNG・JPEG・WebP、MP4・WebM、PDF、TXT・CSV、Word・Excel・PowerPointから選んでください。';

export function canonicalAttachmentType(name, suppliedType = '') {
  const filename = String(name || '').normalize('NFC');
  const match = filename.match(/\.([^.\/\\]+)$/u);
  const extension = match?.[1].toLowerCase();
  const expected = extension && byExtension.get(extension);
  const actual = String(suppliedType || '').toLowerCase().split(';',1)[0].trim();
  if (legacyLooseTypes.has(actual)) return !expected || expected===actual ? actual : null;
  if (extension==='txt') return actual==='text/plain' || fallbackTypes.has(actual) ? 'text/plain' : null;
  if (extension==='csv') return csvTypes.has(actual) || fallbackTypes.has(actual) ? 'text/csv' : null;
  if (!expected) return null;
  return actual === expected || fallbackTypes.has(actual) ? expected : null;
}
