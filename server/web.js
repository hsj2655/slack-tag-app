// 맥미니에서 웹 앱 화면을 띄우고, 슬랙 호출을 대신 해 주는 작은 웹 서버.
// - 127.0.0.1 에서만 받습니다. 밖에서는 Cloudflare Tunnel 을 거쳐서만 들어옵니다.
// - Cloudflare Access 로그인(이메일 코드·구글 2단계 인증)을 통과한 요청만 처리합니다(서명된 토큰 검증).
// - 슬랙 토큰은 서버에만 있고 브라우저로 보내지 않습니다.
'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 웹 앱이 쓰는 슬랙 API만 허용
const ALLOWED = new Set([
  'auth.test', 'search.messages', 'reactions.get', 'reactions.list', 'reactions.add', 'reactions.remove',
  'users.info', 'users.list', 'usergroups.list', 'conversations.open', 'conversations.history', 'conversations.replies',
  'chat.postMessage', 'chat.update', 'chat.delete',
]);
const FILES = { '/': 'index.html', '/index.html': 'index.html', '/sw.js': 'sw.js', '/manifest.webmanifest': 'manifest.webmanifest', '/icon-192.png': 'icon-192.png', '/icon-512.png': 'icon-512.png' };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

function getJson(url) {
  return new Promise((res, rej) => {
    https.get(url, r => { let d = ''; r.on('data', c => d += c); r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } }); }).on('error', rej);
  });
}
const b64u = s => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

function makeAccessVerifier({ team, aud, emails, log }) {
  const iss = 'https://' + team + '.cloudflareaccess.com';
  let keys = {}, keysAt = 0;
  async function key(kid) {
    if (!keys[kid] || Date.now() - keysAt > 3600000) {
      const j = await getJson(iss + '/cdn-cgi/access/certs');
      keys = {}; for (const k of j.keys || []) keys[k.kid] = crypto.createPublicKey({ key: k, format: 'jwk' });
      keysAt = Date.now();
    }
    return keys[kid];
  }
  return async function verify(token) {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const head = JSON.parse(b64u(parts[0]).toString());
    const body = JSON.parse(b64u(parts[1]).toString());
    if (head.alg !== 'RS256') return null;
    const k = await key(head.kid); if (!k) return null;
    if (!crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), k, b64u(parts[2]))) return null;
    const audOk = [].concat(body.aud || []).includes(aud);
    const now = Date.now() / 1000;
    if (!audOk || body.iss !== iss || !(body.exp > now) || (body.nbf && body.nbf > now + 60)) return null;
    const email = String(body.email || '').toLowerCase();
    if (emails.length && !emails.includes(email)) { log('⚠️ 허용되지 않은 이메일의 접속을 막았습니다:', email); return null; }
    return { email };
  };
}
const cookieOf = (req, name) => { const m = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)')); return m ? m[1] : ''; };

function startWeb({ port, webDir, user, log, access, tailscaleUsers, separateBots, hideBots, syncApi }) {
  const clean = v => JSON.stringify(String(v || '').replace(/[^\w.,@\s-]/g, ''));
  const botsJs = clean(separateBots), hideJs = clean(hideBots);
  const tsUsers = (tailscaleUsers || []).map(x => x.toLowerCase());
  const verifyAccess = access.team && access.aud ? makeAccessVerifier({ ...access, log }) : null;
  if (!verifyAccess) log('ℹ️ 웹 앱은 이 맥 안에서, 그리고 Tailscale 사설망(tailscale serve)으로만 열립니다.' + (tsUsers.length ? ' 허용 계정: ' + tsUsers.join(', ') : ''));
  const send = (res, code, body, type, extra) => {
    res.writeHead(code, Object.assign({
      'Content-Type': type || 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
    }, extra || {}));
    res.end(body);
  };
  const server = http.createServer(async (req, res) => {
    try {
      // 1) 본인 확인
      if (verifyAccess) {
        const who = await verifyAccess(req.headers['cf-access-jwt-assertion'] || cookieOf(req, 'CF_Authorization')).catch(() => null);
        if (!who) return send(res, 403, '접근 권한이 없습니다.');
      } else if (req.headers['tailscale-user-login']) {
        // Tailscale 사설망(tailscale serve)으로 들어온 요청: 내 기기·내 계정만 들어올 수 있음
        const login = String(req.headers['tailscale-user-login']).toLowerCase();
        if (tsUsers.length && !tsUsers.includes(login)) { log('⚠️ 허용되지 않은 Tailscale 계정의 접속을 막았습니다:', login); return send(res, 403, '접근 권한이 없습니다.'); }
      } else if (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers['tailscale-funnel-request']) {
        return send(res, 403, '로그인 관문(Tailscale 또는 클라우드플레어)을 거치지 않은 접속입니다.');
      }
      const url = new URL(req.url, 'http://localhost');
      // 2) 슬랙 대행
      if (url.pathname.startsWith('/api/')) {
        const method = url.pathname.slice(5);
        if (req.method !== 'POST' || req.headers['x-stm'] !== '1') return send(res, 400, 'bad request');
        // 앱 데이터: 맥미니 파일에서 읽고, 보내온 데이터는 합쳐서 저장
        if (method === 'stm.sync' && syncApi) {
          let raw = '';
          for await (const c of req) { raw += c; if (raw.length > 8000000) return send(res, 413, 'too large'); }
          let inc = null; try { inc = raw ? JSON.parse(raw).data : null; } catch { return send(res, 400, 'bad json'); }
          let out;
          try { const data = inc ? await syncApi.put(inc) : await syncApi.get(); out = data ? { ok: true, data } : { ok: false, error: 'sync_unreadable' }; }
          catch (e) { out = { ok: false, error: e.message || 'error' }; }
          return send(res, 200, JSON.stringify(out), 'application/json; charset=utf-8');
        }
        if (!ALLOWED.has(method)) return send(res, 404, JSON.stringify({ ok: false, error: 'method_not_allowed' }), 'application/json');
        let raw = '';
        for await (const c of req) { raw += c; if (raw.length > 200000) return send(res, 413, 'too large'); }
        const params = Object.fromEntries(new URLSearchParams(raw));
        delete params.token;
        let out;
        try { out = await user.apiCall(method, params); }
        catch (e) { out = (e && e.data) || { ok: false, error: (e && e.message) || 'error' }; }
        delete out.response_metadata?.scopes; delete out.response_metadata?.acceptedScopes;
        return send(res, 200, JSON.stringify(out), 'application/json; charset=utf-8');
      }
      // 3) 화면 파일
      const f = FILES[url.pathname];
      if (!f || req.method !== 'GET') return send(res, 404, 'not found');
      let data = fs.readFileSync(path.join(webDir, f));
      if (f === 'index.html') {
        data = data.toString('utf8')
          .replace('const PROXY = false;', 'const PROXY = true;')
          .replace("const DEFAULT_BOTS = '';", 'const DEFAULT_BOTS = ' + botsJs + ';')
          .replace("const DEFAULT_HIDE_BOTS = '';", 'const DEFAULT_HIDE_BOTS = ' + hideJs + ';')
          .replace('connect-src https://slack.com', "connect-src 'self'");
      }
      return send(res, 200, data, TYPES[path.extname(f)] || 'application/octet-stream', f === 'index.html' || f === 'sw.js' ? {} : { 'Cache-Control': 'max-age=3600' });
    } catch (e) { log('웹 서버 오류:', e.message); send(res, 500, 'error'); }
  });
  server.listen(port, '127.0.0.1', () => log('웹 앱: http://localhost:' + port + (verifyAccess ? ' (클라우드플레어 로그인 필요)' : ' (이 맥에서만)')));
  return server;
}
module.exports = { startWeb, makeAccessVerifier, ALLOWED };
