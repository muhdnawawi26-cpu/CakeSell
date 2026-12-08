/* request and response helpers shared by the API modules */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

export const uid = prefix => prefix + crypto.randomUUID().replace(/-/g, '').slice(0, 12);

export function str(value, max, min = 0) {
  const text = String(value ?? '').trim();
  if (text.length < min) throw new HttpError(400, 'Missing required field');
  if (text.length > max) throw new HttpError(400, 'Text too long');
  return text;
}
