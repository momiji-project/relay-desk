const PREVIEW_WIDTH = 192;
const PREVIEW_HEIGHT = 128;
const PREVIEW_MAX_BYTES = 8192;
const GENERATION_TIMEOUT = 2500;
const STORE_TIMEOUT = 2000;
let viewerSequence = 0;

const wait = (promise, timeout, message = 'プレビューを準備できませんでした。') => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeout); })
  ]).finally(() => clearTimeout(timer));
};

const once = (target, event, rejectEvent = 'error') => new Promise((resolve, reject) => {
  const clean = () => {
    target.removeEventListener(event, success);
    if (rejectEvent) target.removeEventListener(rejectEvent, failure);
  };
  const success = () => { clean(); resolve(target); };
  const failure = () => { clean(); reject(new Error('メディアを読み込めませんでした。')); };
  target.addEventListener(event, success, {once:true});
  if (rejectEvent) target.addEventListener(rejectEvent, failure, {once:true});
});

async function compressedJpeg(source, sourceWidth, sourceHeight) {
  if (!sourceWidth || !sourceHeight) return null;
  const fit = Math.min(PREVIEW_WIDTH / sourceWidth, PREVIEW_HEIGHT / sourceHeight, 1);
  const width = Math.max(1, Math.round(sourceWidth * fit));
  const height = Math.max(1, Math.round(sourceHeight * fit));
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', {alpha:false});
  if (!context) return null;
  const qualities = [0.72, 0.58, 0.44, 0.32, 0.22];
  for (let scale = 1; scale >= 0.45; scale -= 0.15) {
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    context.fillStyle = '#f3f1e9';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    for (const quality of qualities) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= PREVIEW_MAX_BYTES) return blob;
    }
  }
  return null;
}

async function imageFilePreview(file) {
  if ('createImageBitmap' in window) {
    const bitmap = await createImageBitmap(file);
    try { return await compressedJpeg(bitmap, bitmap.width, bitmap.height); }
    finally { bitmap.close(); }
  }
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    image.src = url;
    await wait(image.decode ? image.decode() : once(image, 'load'), GENERATION_TIMEOUT);
    return await compressedJpeg(image, image.naturalWidth, image.naturalHeight);
  } finally { URL.revokeObjectURL(url); }
}

async function videoFilePreview(file) {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'metadata';
  try {
    video.src = url;
    video.load();
    await wait(once(video, 'loadeddata'), GENERATION_TIMEOUT - 180);
    if (Number.isFinite(video.duration) && video.duration > 0.12) {
      const seeked = once(video, 'seeked');
      video.currentTime = Math.min(0.4, Math.max(0.08, video.duration * 0.12));
      await wait(seeked, 700);
    }
    return await compressedJpeg(video, video.videoWidth, video.videoHeight);
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

export function generateAttachmentPreview(file, canonicalType = '') {
  if (!(file instanceof Blob)) return Promise.resolve(null);
  const type = canonicalType || file.type || '';
  const task = type.startsWith('image/') ? imageFilePreview(file) : type.startsWith('video/') ? videoFilePreview(file) : null;
  return task ? wait(task, GENERATION_TIMEOUT).catch(() => null) : Promise.resolve(null);
}

export async function storeAttachmentPreview(source, blob) {
  if (!(blob instanceof Blob) || blob.size > PREVIEW_MAX_BYTES) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), STORE_TIMEOUT);
  try {
    const response = await fetch(source + '/preview', {
      method:'PUT', credentials:'same-origin', signal:controller.signal,
      headers:{Accept:'application/json', 'Content-Type':'image/jpeg'}, body:blob
    });
    return response.ok;
  } catch { return false; }
  finally { clearTimeout(timer); }
}

async function captureLoadedMedia(media) {
  const width = media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth;
  const height = media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight;
  try { return await compressedJpeg(media, width, height); }
  catch { return null; }
}

function viewerDialog(item, source, kind, updatePreview) {
  const dialog = document.createElement('dialog');
  dialog.className = 'attachment-viewer';
  const titleId = 'attachment-viewer-title-' + (++viewerSequence);
  dialog.setAttribute('aria-labelledby', titleId);
  const header = document.createElement('header');
  const title = document.createElement('h2');
  title.id = titleId;
  title.textContent = item.name || (kind === 'video' ? '添付動画' : '添付画像');
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'attachment-viewer-close';
  close.setAttribute('aria-label', '閉じる');
  close.textContent = '×';
  header.append(title, close);
  const stage = document.createElement('div');
  stage.className = 'attachment-viewer-stage';
  stage.setAttribute('aria-busy', 'true');
  const status = document.createElement('p');
  status.className = 'attachment-viewer-status';
  status.textContent = '原本を読み込んでいます…';
  stage.append(status);
  dialog.append(header, stage);
  document.body.append(dialog);

  let media;
  const clean = () => {
    if (media instanceof HTMLVideoElement) {
      media.pause();
      media.removeAttribute('src');
      media.load();
    } else if (media) media.removeAttribute('src');
    dialog.remove();
  };
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', clean, {once:true});
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  dialog.showModal();
  close.focus();

  const backfill = async () => {
    if (!item.previewWritable || item.preview) return;
    const blob = await captureLoadedMedia(media);
    if (blob && await storeAttachmentPreview(source, blob)) {
      item.preview = true;
      updatePreview(source + '/preview?v=' + Date.now());
    }
  };

  if (kind === 'video') {
    media = document.createElement('video');
    media.controls = true;
    media.playsInline = true;
    media.preload = 'metadata';
    media.setAttribute('aria-label', title.textContent);
    media.addEventListener('loadeddata', () => {
      stage.setAttribute('aria-busy', 'false');
      status.remove();
      void backfill();
    }, {once:true});
    media.addEventListener('error', () => {
      stage.setAttribute('aria-busy', 'false');
      status.textContent = '動画を読み込めませんでした。時間をおいてもう一度お試しください。';
    }, {once:true});
    stage.prepend(media);
    media.src = source;
    media.play().catch(() => {});
  } else {
    media = document.createElement('img');
    media.alt = title.textContent;
    media.decoding = 'async';
    media.addEventListener('load', () => {
      stage.setAttribute('aria-busy', 'false');
      status.remove();
      void backfill();
    }, {once:true});
    media.addEventListener('error', () => {
      stage.setAttribute('aria-busy', 'false');
      status.textContent = '画像を読み込めませんでした。時間をおいてもう一度お試しください。';
    }, {once:true});
    stage.prepend(media);
    media.src = source;
  }
}

export function attachmentMediaCard(item, source, options = {}) {
  const kind = item.type?.startsWith('video/') ? 'video' : 'image';
  const variant = options.variant || 'message';
  const frame = document.createElement(variant === 'library' ? 'div' : 'figure');
  frame.className = 'attachment-media attachment-media--' + variant + ' attachment-media--' + kind;
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'attachment-preview-trigger';
  trigger.setAttribute('aria-label', (item.name || (kind === 'video' ? '添付動画' : '添付画像')) + (kind === 'video' ? 'を再生' : 'を表示'));
  const visual = document.createElement('span');
  visual.className = 'attachment-preview-visual';
  const placeholder = document.createElement('span');
  placeholder.className = 'attachment-preview-placeholder';
  placeholder.setAttribute('aria-hidden', 'true');
  placeholder.textContent = kind === 'video' ? 'VIDEO' : 'IMAGE';
  visual.append(placeholder);
  const action = document.createElement('span');
  action.className = 'attachment-preview-action';
  action.setAttribute('aria-hidden', 'true');
  action.textContent = kind === 'video' ? '▶' : '＋';
  visual.append(action);
  trigger.append(visual);

  const preview = url => {
    placeholder.remove();
    let image = visual.querySelector('img');
    if (!image) {
      image = document.createElement('img');
      image.alt = '';
      image.loading = 'lazy';
      image.decoding = 'async';
      image.addEventListener('error', () => {
        image.removeAttribute('src');
        image.remove();
        if (!placeholder.isConnected) visual.prepend(placeholder);
      }, {once:true});
      visual.prepend(image);
    }
    image.src = url;
  };
  if (item.preview) preview(source + '/preview');
  trigger.addEventListener('click', () => viewerDialog(item, source, kind, preview));

  const caption = document.createElement(variant === 'library' ? 'span' : 'figcaption');
  caption.className = 'attachment-preview-caption';
  const name = document.createElement('b');
  name.textContent = item.name || (kind === 'video' ? '添付動画' : '添付画像');
  caption.append(name);
  if (options.meta) {
    const meta = document.createElement('small');
    meta.textContent = options.meta;
    caption.append(meta);
  }
  frame.append(trigger, caption);
  return frame;
}
