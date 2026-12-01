const MAX_IMAGE_BYTES = 3.5 * 1024 * 1024; // 3.5 MB keeps base64 payload comfortably under Gemini limits
const MAX_DIMENSION = 2400; // High enough to keep small document/UI text crisp

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not decode this image. The file may be corrupted or unsupported.'));
    };
    img.src = objectUrl;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

/**
 * Resizes and compresses overly large images while preserving text sharpness.
 * Small/normal images under 3.5 MB and <= 2400px are returned untouched.
 */
export async function optimizeImageForTranslation(file: File): Promise<File> {
  const img = await loadImageElement(file);
  const { naturalWidth: width, naturalHeight: height } = img;

  if (width === 0 || height === 0) {
    throw new Error('This image has invalid dimensions (0x0) and cannot be read.');
  }

  const needsResize = width > MAX_DIMENSION || height > MAX_DIMENSION;
  const needsCompress = file.size > MAX_IMAGE_BYTES;

  if (!needsResize && !needsCompress) {
    return file;
  }

  const scale = needsResize ? Math.min(MAX_DIMENSION / width, MAX_DIMENSION / height) : 1;
  const targetWidth = Math.max(1, Math.round(width * scale));
  const targetHeight = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return file;
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // Fill white background before drawing so transparent PNGs remain high-contrast when converted to JPEG/WEBP
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetWidth, targetHeight);
  ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

  // Prefer PNG for crisp screenshots if small enough, otherwise high-quality JPEG
  const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';

  if (file.type === 'image/png' && targetWidth * targetHeight <= 2_500_000) {
    const pngBlob = await canvasToBlob(canvas, 'image/png', 1);
    if (pngBlob && pngBlob.size <= MAX_IMAGE_BYTES) {
      return new File([pngBlob], `${baseName}.png`, { type: 'image/png' });
    }
  }

  const targetMime = file.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
  const ext = targetMime === 'image/webp' ? 'webp' : 'jpg';

  for (const quality of [0.9, 0.82, 0.72]) {
    const blob = await canvasToBlob(canvas, targetMime, quality);
    if (blob && (blob.size <= MAX_IMAGE_BYTES || quality === 0.72)) {
      return new File([blob], `${baseName}.${ext}`, { type: targetMime });
    }
  }

  return file;
}
