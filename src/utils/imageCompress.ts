const SAFE_DATA_IMAGE_REGEX =
  /^data:image\/(png|jpeg|jpg|pjpeg|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)(?:;[^;,]+)*;base64,[A-Za-z0-9+/=\s]+$/i;

const STRICT_FIRESTORE_DATA_IMAGE_REGEX =
  /^data:image\/(png|jpeg|jpg|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/;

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
 * Normalizes data URL MIME headers (lowercase subtype, strip charset/name params, strip whitespace)
 * and relative asset URLs so they match strict Firestore security rule regexes.
 */
export function normalizeImageUrlForFirestore(rawUrl: string): string {
  let trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  if (typeof window !== 'undefined' && trimmed.startsWith(window.location.origin + '/')) {
    trimmed = trimmed.slice(window.location.origin.length);
  }
  if (/^data:image\//i.test(trimmed)) {
    const commaIdx = trimmed.indexOf(',');
    if (commaIdx === -1) return '';
    const rawHeader = trimmed.slice(0, commaIdx);
    const subtypeMatch = rawHeader.match(/^data:image\/([a-z0-9.+-]+)(?:;.*)?;base64$/i);
    if (!subtypeMatch) return '';
    let subtype = subtypeMatch[1].toLowerCase();
    if (subtype === 'pjpeg') subtype = 'jpeg';
    const payload = trimmed.slice(commaIdx + 1).replace(/\s+/g, '');
    const normalized = `data:image/${subtype};base64,${payload}`;
    return STRICT_FIRESTORE_DATA_IMAGE_REGEX.test(normalized) ? normalized : '';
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
 * so it is guaranteed to stay within maxChars (and Firestore's 1 MiB document limit).
 */
export async function compressDataUrlToLimit(
  rawUrl: string,
  options: { maxChars?: number; maxDimension?: number; preferPng?: boolean } = {}
): Promise<string> {
  const maxChars = Math.max(10000, options.maxChars ?? 220000);
  const maxDimension = Math.max(64, options.maxDimension ?? 960);
  const preferPng = Boolean(options.preferPng);

  const normalized = normalizeImageUrlForFirestore(rawUrl);
  if (!normalized) return '';
  if (!normalized.startsWith('data:image/')) {
    return normalized.length <= 1000 ? normalized : normalized.slice(0, 1000);
  }
  if (normalized.length <= maxChars) {
    return normalized;
  }

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return '';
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
        try {
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) return '';
          if (mime === 'image/jpeg') {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, w, h);
          }
          ctx.drawImage(img, 0, 0, w, h);
          const out = canvas.toDataURL(mime, quality);
          if (mime === 'image/webp' && out.startsWith('data:image/png')) {
            return canvas.toDataURL('image/jpeg', quality);
          }
          return normalizeImageUrlForFirestore(out);
        } catch {
          return '';
        }
      };

      const attempts: Array<() => string> = [
        () =>
          preferPng
            ? tryRender(width, height, 'image/png', 0.92)
            : tryRender(width, height, 'image/webp', 0.84),
        () => tryRender(width, height, 'image/webp', 0.72),
        () =>
          tryRender(
            Math.max(120, Math.round(width * 0.7)),
            Math.max(120, Math.round(height * 0.7)),
            'image/jpeg',
            0.74
          ),
        () =>
          tryRender(
            Math.max(96, Math.round(width * 0.5)),
            Math.max(96, Math.round(height * 0.5)),
            'image/jpeg',
            0.62
          ),
        () =>
          tryRender(
            Math.max(64, Math.round(width * 0.35)),
            Math.max(64, Math.round(height * 0.35)),
            'image/jpeg',
            0.5
          ),
        () => tryRender(128, 128, 'image/jpeg', 0.45),
      ];

      let best = '';
      for (const attempt of attempts) {
        const out = attempt();
        if (!out) continue;
        if (out.length <= maxChars) {
          resolve(out);
          return;
        }
        if (!best || out.length < best.length) {
          best = out;
        }
      }

      resolve(best && best.length <= maxChars ? best : '');
    };
    img.onerror = () => resolve(normalized.length <= maxChars ? normalized : '');
    img.src = normalized;
  });
}

/**
 * Guarantees an image URL strictly obeys Firestore security rules length & pattern constraints.
 * Returns '' instead of an invalid/oversized value so Firestore never rejects a whole document write.
 */
export async function ensureFirestoreSafeImageUrl(
  rawUrl: unknown,
  options: { maxChars?: number; maxDimension?: number; preferPng?: boolean } = {}
): Promise<string> {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  const maxChars = Math.max(10000, options.maxChars ?? 300000);
  const compressed = await compressDataUrlToLimit(rawUrl, options);
  if (!compressed) return '';
  if (compressed.length > maxChars) return '';
  return STRICT_FIRESTORE_DATA_IMAGE_REGEX.test(compressed) ||
    compressed.startsWith('https://') ||
    compressed.startsWith('/src/assets/') ||
    compressed.startsWith('/assets/') ||
    compressed.startsWith('/media/')
    ? compressed
    : '';
}
