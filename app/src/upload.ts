import { uploadFile } from './api';
import { toast } from './ui/Notices';

const MAX_SIDE = 2560; // pixels; bigger photos are scaled down before upload
const MAX_BYTES = 10 * 1024 * 1024;

// Photos are re-drawn before upload: scaled to at most 2560 px and saved as
// WebP. That keeps uploads small and drops hidden photo data such as the GPS
// location. GIFs are sent as they are, so animations keep working.
export async function prepareImage(file: File): Promise<{ blob: Blob; name: string }> {
  if (!/^image\/(jpeg|png|gif|webp)$/.test(file.type)) throw new Error('Only JPEG, PNG, GIF and WebP images can be uploaded.');
  if (file.type === 'image/gif') {
    if (file.size > MAX_BYTES) throw new Error('Images can be up to 10 MB.');
    return { blob: file, name: file.name };
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('That image could not be read.');
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.86));
  if (!blob) throw new Error('That image could not be read.');
  if (blob.size > MAX_BYTES) throw new Error('Images can be up to 10 MB.');
  const ext = blob.type === 'image/webp' ? 'webp' : 'png';
  return { blob, name: file.name.replace(/\.[^.]*$/, '') + '.' + ext };
}

// Uploads an image and returns its address, or null after telling the user
// what went wrong.
export async function uploadImage(file: File): Promise<string | null> {
  try {
    const { blob, name } = await prepareImage(file);
    return await uploadFile(blob, name);
  } catch (e) {
    toast(e instanceof Error ? e.message : 'Upload failed.');
    return null;
  }
}

export function imageFromTransfer(dt: DataTransfer | null): File | null {
  if (!dt) return null;
  for (const f of Array.from(dt.files || [])) if (f.type.startsWith('image/')) return f;
  for (const item of Array.from(dt.items || [])) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const f = item.getAsFile();
      if (f) return f;
    }
  }
  return null;
}

// Opens the file picker and resolves with the chosen image, if any.
export function pickImage(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/jpeg,image/png,image/gif,image/webp';
    input.onchange = () => resolve(input.files?.[0] || null);
    input.click();
  });
}
