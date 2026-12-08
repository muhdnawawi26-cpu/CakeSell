/* Home page banner rules (no database access, so it can be tested on its own). */
export const MAX_BANNERS = 10;
const IMAGE_PATTERN = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

// an in-app page or a secure web address, nothing else
function checkLink(link) {
  if (!link) return '';
  const shortEnough = link.length <= 300 && !/\s/.test(link);
  if (shortEnough && link.startsWith('#/')) return link;
  if (shortEnough && link.startsWith('https://') && URL.canParse(link) && new URL(link).hostname) return link;
  throw new Error('The link must be a page on this site (#/...) or an https:// address');
}

// returns null when an existing banner keeps its picture
function checkImage(img, isNew) {
  if (img === undefined || img === null) {
    if (isNew) throw new Error('A banner picture is required');
    return null;
  }
  if (typeof img !== 'string' || !IMAGE_PATTERN.test(img)) throw new Error('Please upload a JPEG, PNG or WebP picture');
  if (img.length > 700000) throw new Error('Picture too large');
  return img;
}

export function parseBanner(input, isNew) {
  const title = String(input.title ?? '').trim();
  if (!title) throw new Error('A title is required');
  if (title.length > 80) throw new Error('The title is too long');
  const link = checkLink(String(input.link ?? '').trim());
  const image = checkImage(input.img, isNew);
  return { title, link, active: input.active ? 1 : 0, image };
}
