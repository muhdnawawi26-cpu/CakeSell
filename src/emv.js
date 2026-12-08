// EMV® merchant-presented QR helpers (the format DuitNow QR uses).
// A shop uploads its own QR; for every order we turn that into a *dynamic* QR carrying the exact amount
// and a per-order reference, then re-sign it with the CRC the spec requires.

export function parseTlv(s) {
  const fields = [];
  let i = 0;
  while (i < s.length) {
    const tag = s.slice(i, i + 2);
    const lengthText = s.slice(i + 2, i + 4);
    if (!/^\d{2}$/.test(tag) || !/^\d{2}$/.test(lengthText)) return null;
    const end = i + 4 + Number(lengthText);
    if (end > s.length) return null;
    fields.push([tag, s.slice(i + 4, end)]);
    i = end;
  }
  return fields;
}
export const tlv = (tag, val) => tag + String(val.length).padStart(2, '0') + val;

// CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) – what tag 63 carries
export function crc16(str) {
  let crc = 0xFFFF;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

export function validEmv(payload) {
  if (typeof payload !== 'string' || !payload.startsWith('000201')) return false;
  const fields = parseTlv(payload);
  if (!fields || fields.length < 4) return false;
  const [tag, checksum] = fields[fields.length - 1];
  if (tag !== '63' || checksum.length !== 4) return false;
  return crc16(payload.slice(0, -4)) === checksum.toUpperCase();
}

// static merchant QR  ->  dynamic QR for one order (amount + reference baked in)
export function buildDynamicQr(payload, amount, ref) {
  const fields = parseTlv(payload);
  if (!fields) throw new Error('Invalid QR payload');
  const keep = fields.filter(([tag]) => !['01', '54', '62', '63'].includes(tag));
  keep.push(['01', '12']);                                           // 12 = dynamic QR
  keep.push(['54', Number(amount).toFixed(2)]);                      // transaction amount
  keep.push(['62', tlv('05', String(ref).slice(0, 25))]);            // additional data: reference label
  if (!keep.some(([tag]) => tag === '53')) keep.push(['53', '458']); // MYR
  keep.sort(([a], [b]) => a.localeCompare(b));                       // spec: ascending tag order
  const body = keep.map(([tag, value]) => tlv(tag, value)).join('') + '6304';
  return body + crc16(body);
}

// A structurally valid but fictional merchant QR, used only until the shop uploads its real one.
export function demoMerchantPayload() {
  const body = tlv('00', '01') + tlv('01', '11')
    + tlv('26', tlv('00', 'my.demo.cakesell') + tlv('01', 'DEMO0000000001'))
    + tlv('52', '5462') + tlv('53', '458') + tlv('58', 'MY')
    + tlv('59', 'CAKESELL DEMO') + tlv('60', 'KUALA LUMPUR') + '6304';
  return body + crc16(body);
}
