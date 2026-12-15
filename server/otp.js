// 시간 기반 일회용 비밀번호(TOTP, RFC 6238) — Google OTP·1Password 등과 호환. 외부 라이브러리 없음.
'use strict';
const crypto = require('crypto');
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function b32encode(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function b32decode(str) {
  const s = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, val = 0; const out = [];
  for (const c of s) { val = (val << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
function hotp(key, counter, digits = 6) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, '0');
}
const totp = (secretB32, now = Date.now(), digits = 6) => hotp(b32decode(secretB32), Math.floor(now / 30000), digits);
// 앞뒤 30초까지 허용 (휴대폰 시계 오차)
function verify(secretB32, code, now = Date.now()) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return false;
  const key = b32decode(secretB32);
  let ok = false;
  for (const w of [-1, 0, 1]) {
    const exp = hotp(key, Math.floor(now / 30000) + w);
    if (crypto.timingSafeEqual(Buffer.from(exp), Buffer.from(c))) ok = true;
  }
  return ok;
}
const newSecret = () => b32encode(crypto.randomBytes(20));
module.exports = { b32encode, b32decode, hotp, totp, verify, newSecret };
