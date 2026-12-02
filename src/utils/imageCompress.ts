const SAFE_DATA_IMAGE_REGEX =
  /^data:image\/(png|jpeg|jpg|pjpeg|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)(?:;charset=[^;]+)?;base64,[A-Za-z0-9+/=\s]+$/i;

export function isSafeAssetOrImageUrl(val: unknown, maxLength = 450000): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (trimmed === '') return true;
  if (trimmed.length > maxLength) return false;
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('/src/assets/') ||
    trimmed.startsWith('/assets/') ||
    trimmed.startsWith('/media/') ||
    SAFE_DATA_IMAGE_REGEX.test(trimmed)
  );
}

/**
 * Normalizes whitespace in base64 data URLs so they match strict Firestore rules regexes.
 */
export function normalizeImageUrlForFirestore(rawUrl: string): string {
  let trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  if (typeof window !== 'undefined' && trimmed.startsWith(window.location.origin + '/')) {
    trimmed = trimmed.slice(window.location.origin.length);
  }
  if (trimmed.startsWith('data:image/')) {
    const commaIdx = trimmed.indexOf(',');
    if (commaIdx === -1) return '';
    const header = trimmed.slice(0, commaIdx + 1).replace(/;charset=[^;,]+/i, '');
    const payload = trimmed.slice(commaIdx + 1).replace(/\s+/g, '');
    const normalized = `${header}${payload}`;
    return /^data:image\/(png|jpeg|jpg|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/i.test(
      normalized
    )
      ? normalized
      : '';
  }
  if (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('/src/assets/') ||
    trimmed.startsWith('/assets/') ||
    trimmed.startsWith('/media/')
  ) {
    return trimmed;
  }
  return '';
}

/**
 * Compresses an uploaded image File or oversized data:image/... URL in the browser
 * so it stays well within Firestore's 1 MiB document limit while staying crisp.
 */
export async function compressDataUrlToLimit(
  rawUrl: string,
  options: { maxChars?: number; maxDimension?: number; preferPng?: boolean } = {}
): Promise<string> {
  const maxChars = options.maxChars ?? 220000;
  const maxDimension = options.maxDimension ?? 960;
  const preferPng = Boolean(options.preferPng);

  const normalized = normalizeImageUrlForFirestore(rawUrl);
  if (!normalized || !normalized.startsWith('data:image/') || normalized.length <= maxChars) {
    return normalized;
  }

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return normalized.length <= maxChars ? normalized : '';
  }

  return new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      let width = img.naturalWidth || img.width || maxDimension;
      let height = img.naturalHeight || img.height || maxDimension;
      const scale = Math.min(1, maxDimension / Math.max(width, height));
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));

      const tryRender = (w: number, h: number, mime: string, quality: number): string => {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return normalized;
        ctx.drawImage(img, 0, 0, w, h);
        const out = canvas.toDataURL(mime, quality);
        if (mime === 'image/webp' && out.startsWith('data:image/png')) {
          return canvas.toDataURL('image/jpeg', quality);
        }
        return out;
      };

      let candidate = preferPng
        ? tryRender(width, height, 'image/png', 0.92)
        : tryRender(width, height, 'image/webp', 0.84);

      if (candidate.length > maxChars) {
        candidate = tryRender(width, height, 'image/webp', 0.72);
      }
      if (candidate.length > maxChars) {
        candidate = tryRender(
          Math.max(120, Math.round(width * 0.7)),
          Math.max(120, Math.round(height * 0.7)),
          'image/jpeg',
          0.74
        );
      }
      if (candidate.length > maxChars) {
        candidate = tryRender(
          Math.max(96, Math.round(width * 0.5)),
          Math.max(96, Math.round(height * 0.5)),
          'image/jpeg',
          0.62
        );
      }

      resolve(candidate.length < normalized.length ? candidate : normalized);
    };
    img.onerror = () => resolve(normalized);
    img.src = normalized;
  });
}
