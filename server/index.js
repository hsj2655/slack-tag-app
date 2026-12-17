// 슬랙 태그 관리 서버 (소켓 모드)
// - 슬랙 '태그 관리' 앱 하나로 모든 걸 처리합니다.
//   · 메시지 탭: 새 태그가 오면 버튼 카드(✅ 컨펌 · 👀 읽음 · 패스 · 📌 할 일)
//   · 홈 탭: 프로젝트별 AI 현황 보고, 처리 안 한 요청·그룹·cc·할 일 목록, 프로젝트 만들기·지정, Claude 요청
// - 버튼은 내 계정(사용자 토큰)으로 리액션을 달고, 웹 앱과 같은 동기화 데이터에 처리 상태를 기록합니다.
// - 소켓 모드라 공유기 포트 열기·도메인이 필요 없습니다. 외부로 나가는 연결은 slack.com 뿐입니다.
// - 메시지 내용은 디스크에 저장하지 않습니다(메모리에만). data/state.json 에는 메시지 번호와 카드 위치만 남습니다.
'use strict';
const fs = require('fs');
const path = require('path');
const { App, LogLevel } = require('@slack/bolt');
const { WebClient } = require('@slack/web-api');
const otp = require('./otp');
const { startWeb } = require('./web');
const { makeReport, startReportSchedule } = require('./report');

// ================= 설정 =================
loadDotEnv(path.join(__dirname, '.env'));
// OTP 등록: node index.js --otp-setup  → .env 에 OTP_SECRET 을 만들고, 휴대폰 OTP 앱에 넣을 키를 화면에 보여줌
if (process.argv.includes('--otp-setup')) {
  const envFile = path.join(__dirname, '.env');
  let env = ''; try { env = fs.readFileSync(envFile, 'utf8'); } catch {}
  const secret = otp.newSecret();
  env = /^OTP_SECRET=.*$/m.test(env) ? env.replace(/^OTP_SECRET=.*$/m, 'OTP_SECRET=' + secret) : env.replace(/\n?$/, '\nOTP_SECRET=' + secret + '\n');
  fs.writeFileSync(envFile, env, { mode: 0o600 });
  console.log('\nGoogle OTP(또는 1Password 등) 앱에서 "설정 키 입력"을 고르고 아래 값을 넣으세요. (시간 기준)');
  console.log('  계정 이름: 슬랙 태그 관리');
  console.log('  키: ' + secret.match(/.{1,4}/g).join(' '));
  console.log('\n이 키는 이 맥의 .env 에만 저장됐습니다. 슬랙·메신저로 보내지 마세요. 등록이 끝나면 이 창을 닫으세요.\n');
  process.exit(0);
}
const cfg = {
  appToken: process.env.SLACK_APP_TOKEN || '',
  botToken: process.env.SLACK_BOT_TOKEN || '',
  userToken: process.env.SLACK_USER_TOKEN || '',
  emoji: (process.env.CONFIRM_EMOJI || '').replace(/^:|:$/g, ''),
  poll: Math.max(30, parseInt(process.env.POLL_SECONDS || '60', 10) || 60),
  days: Math.min(60, Math.max(1, parseInt(process.env.WINDOW_DAYS || '14', 10) || 14)),
  sendCards: process.env.SEND_CARDS !== 'false',
  sendCc: process.env.SEND_CC !== 'false',
  sendGroup: process.env.SEND_GROUP !== 'false',
  dataDir: process.env.DATA_DIR || path.join(__dirname, 'data'),
  archiveDir: process.env.ARCHIVE_DIR || '', // 비우면 data/archive (나중에 NAS 폴더로 바꿀 수 있음)
  otpSecret: (process.env.OTP_SECRET || '').trim(),
  webPort: parseInt(process.env.WEB_PORT || '8787', 10) || 0,
  webDir: process.env.WEB_DIR || (fs.existsSync(path.join(__dirname, 'web', 'index.html')) ? path.join(__dirname, 'web') : path.join(__dirname, '..')),
  access: {
    team: (process.env.CF_ACCESS_TEAM || '').trim().replace(/\.cloudflareaccess\.com.*$/, '').replace(/^https?:\/\//, ''),
    aud: (process.env.CF_ACCESS_AUD || '').trim(),
    emails: (process.env.ALLOWED_EMAILS || '').split(/[\s,]+/).map(s => s.trim().toLowerCase()).filter(Boolean),
  },
  separateBots: process.env.SEPARATE_BOTS || '',
  hideBots: process.env.HIDE_BOTS || '',
  autoPassAnswered: process.env.AUTO_PASS_ANSWERED !== 'false', // 그룹 태그에 다른 사람이 답하면 자동 패스
  reportTimes: process.env.REPORT_TIMES === undefined ? '10:42,16:42' : process.env.REPORT_TIMES, // 평일 현황 보고 시각(KST), 비우면 끔
  claudeBin: (process.env.CLAUDE_BIN || '').trim(),
  tailscaleUsers: (process.env.TAILSCALE_USERS || '').split(/[\s,]+/).map(s => s.trim().toLowerCase()).filter(Boolean),
};
const missing = [];
if (!/^xapp-/.test(cfg.appToken)) missing.push('SLACK_APP_TOKEN (xapp-…)');
if (!/^xoxb-/.test(cfg.botToken)) missing.push('SLACK_BOT_TOKEN (xoxb-…)');
if (!/^xoxp-/.test(cfg.userToken)) missing.push('SLACK_USER_TOKEN (xoxp-…)');
if (!cfg.emoji) missing.push('CONFIRM_EMOJI');
if (missing.length && require.main === module) { console.error('[설정 오류] .env 에 다음 값을 넣어주세요: ' + missing.join(', ')); process.exit(1); }

function loadDotEnv(file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* .env 없으면 환경변수 사용 */ }
}

// ================= 로컬 상태 =================
fs.mkdirSync(cfg.dataDir, { recursive: true });
const STATE_FILE = path.join(cfg.dataDir, 'state.json');
let local = { lastTs: 0, cards: {} }; // cards: key -> { ch, ts, at, final }
try { local = Object.assign(local, JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))); } catch {}
function saveLocal() {
  const cut = Date.now() - 30 * 86400000;
  for (const [k, v] of Object.entries(local.cards)) if (v.at < cut) delete local.cards[k];
  fs.writeFileSync(STATE_FILE + '.tmp', JSON.stringify(local));
  fs.renameSync(STATE_FILE + '.tmp', STATE_FILE);
}

// ================= 장기 보관 (처리 기록을 지우지 않고 월별 파일에 한 줄씩 쌓음) =================
const ARCHIVE_DIR = cfg.archiveDir || path.join(cfg.dataDir, 'archive');
const ARCHIVE_INDEX = path.join(cfg.dataDir, 'archive-index.json');
let archived = {}; // key -> 마지막으로 쌓은 상태 표시 (같은 기록을 두 번 쌓지 않게)
try { archived = JSON.parse(fs.readFileSync(ARCHIVE_INDEX, 'utf8')); } catch {}
const HOW_NAME = { confirm: '컨펌', read: '읽음', pass: '패스', emoji: '이모지' };
function archiveSync(sync) {
  const lines = {}; let n = 0;
  for (const [key, v] of Object.entries(sync.state)) {
    const sig = v.s + '|' + (v.how || '') + '|' + (v.at || 0);
    if (archived[key] === sig || !(v.s === 'done' || v.s === 'todo' || (v.s === 'none' && archived[key]))) continue;
    const it = items.get(key) || sync.keep[key] || {};
    const [channel, ts] = key.split(':');
    const pid = projOf(sync, key), pj = pid && sync.projects[pid];
    const rec = {
      처리시각: new Date(v.at || Date.now()).toISOString(), 상태: v.s === 'done' ? (HOW_NAME[v.how] || '처리') + (v.why === 'answered' ? ' (다른 사람 답변)' : '') : v.s === 'todo' ? '할 일' : '처리 취소',
      이모지: v.emo || '', 슬랙에서: !!v.auto, 프로젝트: pj ? pj.name : '',
      메시지시각: new Date(parseFloat(ts) * 1000).toISOString(), 보낸사람: it.who || names[it.user] || it.username || '', 채널: it.channelName || '', DM: !!it.isIm,
      링크: it.permalink || '', 본문: it.text || '', key,
    };
    const month = rec.처리시각.slice(0, 7);
    (lines[month] = lines[month] || []).push(JSON.stringify(rec));
    archived[key] = sig; n++;
  }
  if (!n) return;
  fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
  for (const [month, l] of Object.entries(lines)) fs.appendFileSync(path.join(ARCHIVE_DIR, 'slack-tags-' + month + '.jsonl'), l.join('\n') + '\n');
  fs.writeFileSync(ARCHIVE_INDEX + '.tmp', JSON.stringify(archived)); fs.renameSync(ARCHIVE_INDEX + '.tmp', ARCHIVE_INDEX);
  log('처리 기록 ' + n + '건을 장기 보관 파일에 쌓았습니다.');
}

const log = (...a) => console.log(new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }), ...a);
const slackErr = e => (e && e.data && e.data.error) || (e && e.message) || String(e);
const user = new WebClient(cfg.userToken, { logLevel: LogLevel.ERROR });
const app = new App({ token: cfg.botToken, appToken: cfg.appToken, socketMode: true, logLevel: LogLevel.WARN });

let me = null, botUserId = null, botDm = null, selfDm = null, reqDm = null;
let groups = [], groupsAt = 0;
const names = {};
const items = new Map(); // key -> 메시지 정보 (메모리에만)

// ================= 동기화 데이터 ('나에게 보내기' 대화방 메시지 1개, 웹 앱과 공유) =================
const SYNC_HEAD = '🗂 슬랙 태그 관리 앱 동기화 데이터 (지우지 마세요)';
const REPORT_HEAD = '📊 프로젝트 현황 보고';
const normHead = t => String(t || '').replace(/^(\*?):card_index_dividers:/, '$1🗂').replace(/^(\*?):bar_chart:/, '$1📊').replace(/^(\*?):robot_face:/, '$1🤖');
const decodeEnt = s => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
let syncMsgTs = null, report = null;

async function readSelfDm() {
  if (!selfDm) selfDm = (await user.conversations.open({ users: me.id })).channel.id;
  let syncMsg = null, reportMsg = null, cursor;
  for (let i = 0; i < 5 && !(syncMsg && reportMsg); i++) {
    const j = await user.conversations.history({ channel: selfDm, limit: 200, cursor });
    for (const m of j.messages || []) {
      if (m.text) m.text = normHead(m.text);
      const t = m.text || '';
      if (!syncMsg && m.user === me.id && t.startsWith(SYNC_HEAD)) syncMsg = m;
      if (!reportMsg && t.replace(/^\*+/, '').startsWith(REPORT_HEAD)) reportMsg = m;
    }
    cursor = j.response_metadata && j.response_metadata.next_cursor;
    if (!cursor) break;
  }
  return { syncMsg, reportMsg };
}
function parseReport(msg) {
  if (!msg) return null;
  const sections = {}; let cur = null;
  for (const line of msg.text.split('\n')) {
    const m = line.replace(/^[*>\s]+/, '').match(/^■\s*(.+?)\s*\**$/);
    if (m) { cur = decodeEnt(m[1]).trim(); sections[cur] = []; continue; }
    if (cur && !/다음을 사용하여 보냄/.test(line)) sections[cur].push(line);
  }
  for (const k in sections) sections[k] = sections[k].join('\n').trim();
  return { at: parseFloat(msg.ts) * 1000, sections };
}
// 슬랙 메시지 한 개에 들어가는 글자 수가 넉넉하지 않아서(약 4천 자), 길면 3천 자 조각으로 나눠 저장합니다.
// 첫 조각은 본 메시지, 나머지는 그 메시지의 스레드 댓글("🗂 동기화 데이터 2/3" …)에 둡니다. (웹 앱과 같은 방식)
const SYNC_PART = 3000;
const PART_HEAD = '🗂 동기화 데이터 ';
let syncParts = {};
let repairPending = false;
const stripPart = t => decodeEnt(t).replace(/^[^\n]*\n?/, '').replace(/^\s*```/, '').replace(/```\s*$/, '');
async function pullSyncSlack() {
  const { syncMsg, reportMsg } = await readSelfDm();
  report = parseReport(reportMsg);
  syncMsgTs = syncMsg ? syncMsg.ts : null;
  syncParts = {};
  const empty = { state: {}, proj: {}, projects: {}, keep: {} };
  if (!syncMsg) return empty;
  try {
    const head = decodeEnt(syncMsg.text).split('\n')[0];
    const replies = [];
    if (/\[1\/\d+/.test(head) || syncMsg.reply_count) {
      let cursor;
      for (let i = 0; i < 5; i++) {
        const j = await user.conversations.replies({ channel: selfDm, ts: syncMsg.ts, limit: 200, ...(cursor ? { cursor } : {}) });
        for (const r of j.messages || []) {
          if (r.ts === syncMsg.ts || r.user !== me.id) continue;
          r.text = normHead(r.text);
          const h = decodeEnt(r.text || '').split('\n')[0], m = h.match(/^🗂 동기화 데이터 (\d+)\//);
          if (!m) continue;
          (syncParts[m[1]] = syncParts[m[1]] || []).push(r.ts);
          replies.push({ ts: r.ts, head: h, body: stripPart(r.text) });
        }
        cursor = j.response_metadata && j.response_metadata.next_cursor;
        if (!cursor) break;
      }
    }
    const data = assembleSync(head, stripPart(syncMsg.text), replies);
    const salvaged = !!data.salvaged;
    // 겹친 조각이 있거나 예전 형식이면 한 번 다시 저장해 정리
    if (!repairPending && (salvaged || Object.values(syncParts).some(l => l.length > 1) || (/\[1\/\d+/.test(head) && !/v:/.test(head)))) { repairPending = true; setTimeout(() => editSync(() => {}).then(() => log('동기화 조각을 정리했습니다.')).catch(e => log('동기화 정리 실패:', e.message)).finally(() => { repairPending = false; }), 2000); }
    if (data.salvaged) { delete data.salvaged; log('⚠️ 동기화 조각이 겹쳐 있어 읽을 수 있는 항목만 살렸습니다. 다음 저장 때 정리됩니다.'); }
    return Object.assign(empty, data);
  } catch (e) { log('동기화 데이터를 읽지 못했습니다:', e.message); return null; }
}
// 동기화 조각 조립 (웹 앱·서버 공용 로직)
// mainBody: 본 메시지 코드블록 내용, head: 본 메시지 첫 줄, replies: [{ts, head, body}] (스레드 순서)
function assembleSync(head, mainBody, replies) {
  const n = parseInt((head.match(/\[1\/(\d+)/) || [])[1] || '1', 10);
  const ver = (head.match(/v:([a-z0-9]+)/) || [])[1] || '';
  const cand = {};
  for (const r of replies) {
    const m = r.head.match(/동기화 데이터 (\d+)\/(\d+)(?:\s+v:([a-z0-9]+))?/);
    if (!m) continue;
    (cand[m[1]] = cand[m[1]] || []).push({ ts: r.ts, ver: m[3] || '', body: r.body });
  }
  if (n === 1) return sanitizeSync(JSON.parse(mainBody));
  if (ver) {
    let raw = mainBody;
    let ok = true;
    for (let k = 2; k <= n; k++) { const c = (cand[k] || []).filter(x => x.ver === ver).pop(); if (!c) { ok = false; break; } raw += c.body; }
    if (ok) { try { return sanitizeSync(JSON.parse(raw)); } catch {} }
    // 저장 도중 끊겨 표시가 안 맞으면 아래 방식으로 최대한 읽음
  }
  // 예전 형식: 같은 번호 조각이 여러 개면 맞는 조합을 찾음 (최신 조각 우선)
  const lists = [];
  for (let k = 2; k <= n; k++) {
    const seen = new Set(), l = [];
    for (const c of (cand[k] || []).slice().reverse()) if (!seen.has(c.body)) { seen.add(c.body); l.push(c); }
    if (!l.length) return salvageSync([mainBody, ...Object.values(cand).flat().map(x => x.body)]); // 조각이 빠졌으면 읽을 수 있는 항목만
    lists.push(l);
  }
  let total = 1; for (const l of lists) total *= l.length;
  if (total <= 5000) {
    const idx = lists.map(() => 0);
    for (let t = 0; t < total; t++) {
      try { return sanitizeSync(JSON.parse(mainBody + lists.map((l, i) => l[idx[i]].body).join(''))); } catch {}
      for (let i = lists.length - 1; i >= 0; i--) { if (++idx[i] < lists[i].length) break; idx[i] = 0; }
    }
  }
  // 그래도 안 되면 읽을 수 있는 항목만 건져냄
  return salvageSync([mainBody, ...lists.flat().map(x => x.body)]);
}
// 슬랙은 & < > 를 늘려 저장하므로 늘어난 길이 기준으로 2,800자씩 자름 (한도 약 4,000자)
function chunkSync(body) {
  const out = []; let cur = '', len = 0;
  for (const ch of body) {
    const l = ch === '&' ? 5 : ch === '<' || ch === '>' ? 4 : 1;
    if (len + l > 2800) { out.push(cur); cur = ''; len = 0; }
    cur += ch; len += l;
  }
  out.push(cur);
  return out;
}
function salvageSync(texts) {
  // 조각마다 따로 훑어서, 한 조각 안에 온전히 들어 있는 항목만 건짐 (조각 경계에서 이어 붙인 가짜 항목 방지)
  const out = { state: {}, proj: {}, projects: {}, keep: {} };
  const put = (f, k, v) => { if (!out[f][k] || (v.at || 0) > (out[f][k].at || 0)) out[f][k] = v; };
  for (const t of texts) {
    const re = /"([^"{}]{1,80})":(\{[^{}]*\})/g; let m;
    while ((m = re.exec(t))) {
      if (m.index > 0 && !/[{,]$/.test(t.slice(0, m.index))) continue; // 항목 시작 자리가 아니면 버림
      let v; try { v = JSON.parse(m[2]); } catch { continue; }
      if ('s' in v) put('state', m[1], v); else if ('p' in v) put('proj', m[1], v); else if ('name' in v) put('projects', m[1], v); else if ('channel' in v) put('keep', m[1], v);
    }
  }
  // 복구 시점(epoch)도 건짐: 없으면 기기에 남은 예전 데이터가 다시 섞여 들어감
  for (const t of texts) { const m = /"epoch":(\d{13})/.exec(t); if (m) out.epoch = Math.max(out.epoch || 0, +m[1]); }
  const clean = sanitizeSync(out);
  clean.salvaged = true;
  return clean;
}
// 형식에 맞지 않는 항목(깨진 키·값, 말이 안 되는 시각)은 버림
const KEY_RE = /^[CDG][A-Z0-9]{6,}:\d{9,11}\.\d{6}$/, PID_RE = /^p[a-z0-9]{8,12}$/;
function sanitizeSync(d) {
  const out = { state: {}, proj: {}, projects: {}, keep: {} };
  if (!d) return out;
  const maxAt = Date.now() + 86400000, okAt = a => typeof a === 'number' && a > 1.6e12 && a < maxAt;
  for (const [k, v] of Object.entries(d.state || {})) {
    if (!KEY_RE.test(k) || !v || !okAt(v.at) || !['done', 'todo', 'none'].includes(v.s)) continue;
    if (v.s === 'done' && !['confirm', 'read', 'pass', 'emoji'].includes(v.how)) continue;
    out.state[k] = v;
  }
  for (const [id, v] of Object.entries(d.projects || {})) {
    if (!PID_RE.test(id) || !v || !okAt(v.at) || typeof v.name !== 'string' || !v.name.trim() || v.name.length > 80) continue;
    out.projects[id] = v;
  }
  for (const [k, v] of Object.entries(d.proj || {})) {
    if (!KEY_RE.test(k) || !v || !okAt(v.at) || typeof v.p !== 'string' || (v.p && !PID_RE.test(v.p))) continue;
    out.proj[k] = { ...v };
  }
  for (const [k, v] of Object.entries(d.keep || {})) {
    if (!KEY_RE.test(k) || !v || v.channel !== k.split(':')[0] || v.ts !== k.split(':')[1]) continue;
    out.keep[k] = v;
  }
  // 같은 이름의 프로젝트가 여러 개면(깨진 데이터에서 id만 다르게 복제된 것) 하나로 합치고, 묶인 메시지도 그쪽으로 옮김
  const refs = {}; for (const v of Object.values(out.proj)) if (v.p) refs[v.p] = (refs[v.p] || 0) + 1;
  const groups = {}; for (const [id, v] of Object.entries(out.projects)) (groups[v.name.trim()] = groups[v.name.trim()] || []).push(id);
  for (const ids of Object.values(groups)) {
    if (ids.length < 2) continue;
    ids.sort((a, b) => (refs[b] || 0) - (refs[a] || 0) || out.projects[a].at - out.projects[b].at);
    const keep = ids[0], latest = ids.reduce((x, y) => out.projects[y].at > out.projects[x].at ? y : x);
    out.projects[keep] = { ...out.projects[latest] };
    for (const id of ids.slice(1)) delete out.projects[id];
    for (const v of Object.values(out.proj)) if (v.p && ids.includes(v.p)) v.p = keep;
  }
  if (typeof d.epoch === 'number') out.epoch = d.epoch; // 복구 시점: 이보다 오래된 기기 데이터는 합치지 않고 버림
  return out;
}
// 처리 기록 정리: 수집 기간 + 3일보다 오래된 메시지의 완료·패스 기록은 지움 (프로젝트·할 일은 유지)
const SYNC_MAX = (process.env.SYNC_STORE || 'local') === 'slack' ? 60000 : 5000000; // 조각으로 나눠 저장하지만 너무 커지지 않게 상한을 둠
const msgTsOf = k => parseFloat(String(k).split(':')[1]) || 0;
function compactSync(sync) {
  Object.assign(sync, sanitizeSync(sync)); // 깨진 항목은 저장하지 않음
  const cutMsg = Date.now() / 1000 - (Math.max(cfg.days, 14) + 3) * 86400, cut = Date.now() - 30 * 86400000;
  const inProj = k => sync.proj[k] && sync.proj[k].p;
  for (const [k, v] of Object.entries(sync.state)) {
    if ((v.s === 'done' || v.s === 'none') && (msgTsOf(k) < cutMsg || v.at < cut) && !inProj(k)) { delete sync.state[k]; delete sync.keep[k]; items.delete(k); }
    else if (v.emo && (v.how === 'confirm' || v.how === 'read')) delete v.emo;
  }
  for (const [k, v] of Object.entries(sync.proj)) if (!v.p && v.at < cut) delete sync.proj[k];
  for (const [id, v] of Object.entries(sync.projects)) if (v.del && v.at < cut) delete sync.projects[id];
  let body = JSON.stringify(sync);
  if (body.length > SYNC_MAX) {
    const old = Object.keys(sync.state).filter(k => (sync.state[k].s === 'done' || sync.state[k].s === 'none') && !inProj(k)).sort((a, b) => msgTsOf(a) - msgTsOf(b));
    while (body.length > SYNC_MAX && old.length) {
      for (const k of old.splice(0, 30)) { delete sync.state[k]; delete sync.keep[k]; items.delete(k); }
      body = JSON.stringify(sync);
    }
  }
  return body;
}
async function pushSyncSlack(sync) {
  const body = compactSync(sync);
  const chunks = chunkSync(body);
  const n = chunks.length;
  const ver = Math.random().toString(36).slice(2, 8); // 이번 저장의 표시: 조각이 섞이지 않게 같은 표시끼리만 이어 붙임
  const text = SYNC_HEAD + ' [1/' + n + ' v:' + ver + ']' + '\n```' + chunks[0] + '```';
  let ok = false;
  if (syncMsgTs) {
    try { await user.chat.update({ channel: selfDm, ts: syncMsgTs, text }); ok = true; }
    catch (e) { if (slackErr(e) !== 'message_not_found') throw e; syncParts = {}; }
  }
  if (!ok) { const j = await user.chat.postMessage({ channel: selfDm, text, unfurl_links: false }); syncMsgTs = j.ts; }
  for (let k = 2; k <= n; k++) {
    const t = PART_HEAD + k + '/' + n + ' v:' + ver + '\n```' + chunks[k - 1] + '```';
    const list = syncParts[k] || [];
    let done = false;
    while (list.length && !done) {
      try { await user.chat.update({ channel: selfDm, ts: list[0], text: t }); done = true; }
      catch (e) { if (slackErr(e) !== 'message_not_found') throw e; list.shift(); }
    }
    if (!done) { const j = await user.chat.postMessage({ channel: selfDm, thread_ts: syncMsgTs, text: t, unfurl_links: false }); list.unshift(j.ts); }
    // 같은 번호의 겹친 조각은 지움
    for (const ts of list.splice(1)) await user.chat.delete({ channel: selfDm, ts }).catch(() => {});
    syncParts[k] = list;
  }
  // 남는 옛 조각은 지움
  for (const k of Object.keys(syncParts)) if (+k > n) { for (const ts of syncParts[k]) await user.chat.delete({ channel: selfDm, ts }).catch(() => {}); delete syncParts[k]; }
}
// ================= 데이터 저장소: 맥미니 파일 (기본) =================
// 예전에는 슬랙 '나에게 보내기' 대화방 메시지에 조각내 저장했지만, 이제 휴대폰·PC 모두 맥미니 웹 앱으로 보므로
// 데이터는 이 맥의 data/sync.json 한 곳에만 둠. (SYNC_STORE=slack 이면 예전 방식)
// 처음 켤 때 파일이 없으면 슬랙에 있던 데이터를 한 번 읽어 와서 파일로 옮김. 슬랙 메시지는 건드리지 않음.
const STORE_SLACK = (process.env.SYNC_STORE || 'local') === 'slack';
const SYNC_FILE = path.join(cfg.dataDir, 'sync.json');
const SYNC_BACKUP_DIR = path.join(cfg.dataDir, 'sync-backups');
function writeSyncFile(sync) {
  const body = JSON.stringify(sync);
  fs.writeFileSync(SYNC_FILE + '.tmp', body, { mode: 0o600 }); fs.renameSync(SYNC_FILE + '.tmp', SYNC_FILE);
  // 하루 한 번 백업본을 남기고 60일 지난 것은 지움
  try {
    fs.mkdirSync(SYNC_BACKUP_DIR, { recursive: true });
    const d = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    const bf = path.join(SYNC_BACKUP_DIR, 'sync-' + d + '.json');
    if (!fs.existsSync(bf)) fs.writeFileSync(bf, body, { mode: 0o600 });
    const old = fs.readdirSync(SYNC_BACKUP_DIR).filter(x => /^sync-\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort();
    for (const x of old.slice(0, Math.max(0, old.length - 60))) fs.unlinkSync(path.join(SYNC_BACKUP_DIR, x));
  } catch (e) { log('백업 저장 실패:', e.message); }
}
async function pullSync() {
  if (STORE_SLACK) return pullSyncSlack();
  try { const { reportMsg } = await readSelfDm(); report = parseReport(reportMsg); } catch {}
  if (!fs.existsSync(SYNC_FILE)) {
    const s = await pullSyncSlack();
    if (!s) return null;
    const clean = sanitizeSync(s); compactSync(clean); writeSyncFile(clean);
    log('슬랙에 있던 데이터를 맥미니 파일로 옮겼습니다: 처리 기록 ' + Object.keys(clean.state).length + '건, 프로젝트 ' + Object.values(clean.projects).filter(v => !v.del).length + '개');
  }
  try { return Object.assign({ state: {}, proj: {}, projects: {}, keep: {} }, sanitizeSync(JSON.parse(fs.readFileSync(SYNC_FILE, 'utf8')))); }
  catch (e) { log('데이터 파일을 읽지 못했습니다:', e.message); return null; }
}
async function pushSync(sync) {
  if (STORE_SLACK) return pushSyncSlack(sync);
  compactSync(sync);
  writeSyncFile(sync);
}
// 웹 앱에서 온 데이터를 합침 (항목별로 더 최근 것, 복구 시점 이전 기기 데이터는 버림)
function mergeInto(s, inc) {
  if (!inc || (inc.epoch || 0) < (s.epoch || 0)) return;
  inc = sanitizeSync(inc);
  for (const f of ['state', 'proj', 'projects', 'keep']) for (const [k, v] of Object.entries(inc[f])) if (!s[f][k] || (v.at || 0) > (s[f][k].at || 0)) s[f][k] = v;
}
// 동기화 데이터를 읽고 → 고치고 → 저장 (읽기 실패 시 덮어쓰지 않음)
let syncLock = Promise.resolve();
function editSync(fn) {
  const run = syncLock.then(async () => {
    const sync = await pullSync();
    if (!sync) throw new Error('sync_unreadable');
    fn(sync, Date.now());
    await pushSync(sync);
    return sync;
  });
  syncLock = run.catch(() => {});
  return run;
}
const keepInfo = it => it ? { channel: it.channel, channelName: it.channelName, isIm: it.isIm, ts: it.ts, user: it.user, username: it.username, permalink: it.permalink, cc: it.kind === 'cc' } : null;
const st = (sync, k) => { const v = sync && sync.state[k]; return v && v.s !== 'none' ? v : null; };
const projOf = (sync, k) => { const v = sync && sync.proj[k]; return v && v.p ? v.p : ''; };
const projList = sync => Object.entries((sync && sync.projects) || {}).filter(([, v]) => !v.del).map(([id, v]) => ({ id, name: v.name, at: v.at })).sort((a, b) => a.at - b.at);

// ================= 분류 (웹 앱과 같은 규칙) =================
const CC_RE = /(?:^|[^a-z0-9])\.?c\.?c(?![a-z0-9])|참조/i;
const myTokens = () => ['<@' + me.id, ...groups.flatMap(g => ['<!subteam^' + g.id, '<@' + g.id])];
const mentionsMe = t => (t || '').includes('<@' + me.id);
const mentionsGroup = t => groups.some(g => (t || '').includes('<!subteam^' + g.id) || (t || '').includes('<@' + g.id));
function isCC(text) {
  let found = false;
  for (const line of (text || '').split('\n')) {
    let idx = -1;
    for (const t of myTokens()) { const i = line.indexOf(t); if (i >= 0 && (idx < 0 || i < idx)) idx = i; }
    if (idx < 0) continue;
    found = true;
    if (!CC_RE.test(line.slice(0, idx))) return false;
  }
  return found;
}
const kindOf = text => !mentionsMe(text) && mentionsGroup(text) ? 'group' : isCC(text) ? 'cc' : 'direct';

async function loadGroups() {
  if (Date.now() - groupsAt < 6 * 3600000) return;
  groupsAt = Date.now();
  try {
    const j = await user.usergroups.list({ include_users: true });
    groups = (j.usergroups || []).filter(g => (g.users || []).includes(me.id)).map(g => ({ id: g.id, handle: g.handle }));
  } catch (e) { log('그룹 목록을 가져오지 못했습니다 (usergroups:read 권한 확인):', slackErr(e)); }
}
const handles = {};
// HIDE_BOTS 에 적은 봇이 보낸 메시지는 수집하지 않음
const hideList = () => String(cfg.hideBots || '').split(',').map(x => x.trim().replace(/^@/, '').toLowerCase()).filter(Boolean);
const isHiddenBot = it => { const l = hideList(); return l.length > 0 && [it.username, handles[it.user], names[it.user], it.who].some(n => n && l.includes(String(n).toLowerCase())); };
async function nameOf(uid) {
  if (!uid) return '';
  if (names[uid]) return names[uid];
  try { const j = await user.users.info({ user: uid }); const p = j.user.profile || {}; names[uid] = p.display_name || p.real_name || j.user.name; handles[uid] = j.user.name || ''; }
  catch { names[uid] = uid; }
  return names[uid];
}

// ================= 메시지 수집 =================
// 내가 리액션을 단 메시지 목록 (최근 것부터) → { 'C…:ts': ['이모지', …] }
async function myReactions(pages) {
  const out = {}; let cursor;
  for (let p = 0; p < pages; p++) {
    const j = await user.reactions.list({ limit: 100, ...(cursor ? { cursor } : {}) });
    for (const r of j.items || []) {
      if (r.type !== 'message' || !r.message || !r.channel) continue;
      const names = (r.message.reactions || []).filter(x => (x.users || []).includes(me.id)).map(x => x.name);
      out[r.channel + ':' + r.message.ts] = names.length ? names : ['?'];
    }
    cursor = j.response_metadata && j.response_metadata.next_cursor;
    if (!cursor) break;
  }
  return out;
}
async function search(sinceTs) {
  const d = new Date((sinceTs - 86400) * 1000);
  const after = d.toISOString().slice(0, 10);
  const queries = ['<@' + me.id + '> after:' + after, ...groups.map(g => '<!subteam^' + g.id + '> after:' + after)];
  const found = []; let maxTs = 0;
  for (const q of queries) {
    for (let page = 1; page <= 5; page++) {
      const j = await user.search.messages({ query: q, count: 100, page, sort: 'timestamp', sort_dir: 'desc' });
      const m = j.messages || {};
      let reached = false;
      for (const x of m.matches || []) {
        const ts = parseFloat(x.ts);
        if (ts < sinceTs) { reached = true; break; }
        maxTs = Math.max(maxTs, ts);
        if (!x.channel || x.user === me.id) continue;
        if (!q.startsWith('<@') && !mentionsMe(x.text) && !mentionsGroup(x.text)) continue;
        const key = x.channel.id + ':' + x.ts;
        if (found.some(f => f.key === key)) continue;
        found.push({ key, kind: kindOf(x.text), channel: x.channel.id, channelName: x.channel.name || '', isIm: !!x.channel.is_im, ts: x.ts, user: x.user || '', username: x.username || '', text: x.text || '', permalink: x.permalink || '' });
      }
      if (reached || !m.paging || page >= m.paging.pages) break;
    }
  }
  for (const it of found) { it.who = (await nameOf(it.user)) || it.username || '알 수 없음'; it.where = it.isIm ? 'DM' : '#' + it.channelName; }
  return { found: found.filter(it => !isHiddenBot(it)), maxTs };
}
// 그룹 태그 뒤에 같은 스레드에서 다른 사람이 답했으면 업무가 끝난 것으로 보고 자동 패스
const answerChecked = {}; // key -> 마지막 확인 시각 (메모리)
const threadRootOf = it => (String(it.permalink || '').match(/thread_ts=([\d.]+)/) || [])[1] || it.ts;
async function threadAnswered(it) {
  const root = threadRootOf(it);
  const after = new Date((parseFloat(it.ts) - 86400) * 1000).toISOString().slice(0, 10);
  const where = it.channelName ? 'in:#' + it.channelName : 'in:<#' + it.channel + '>';
  for (let page = 1; page <= 3; page++) {
    const j = await user.search.messages({ query: where + ' after:' + after, count: 100, page, sort: 'timestamp', sort_dir: 'asc' });
    const m = j.messages || {};
    for (const x of m.matches || []) {
      if (!x.channel || x.channel.id !== it.channel || parseFloat(x.ts) <= parseFloat(it.ts)) continue;
      if (!x.user || x.user === it.user || x.user === me.id) continue;
      const r = (String(x.permalink || '').match(/thread_ts=([\d.]+)/) || [])[1] || x.ts;
      if (r === root) return true;
    }
    if (!m.paging || page >= m.paging.pages) break;
  }
  return false;
}
async function autoPassAnswered(sync) {
  const now = Date.now(), done = [];
  const open = [...items.values()].filter(it => it.kind === 'group' && !sync.state[it.key] && !projOf(sync, it.key) && !it.isIm && now - (answerChecked[it.key] || 0) > 10 * 60000)
    .sort((a, b) => (answerChecked[a.key] || 0) - (answerChecked[b.key] || 0)).slice(0, 8);
  for (const it of open) {
    answerChecked[it.key] = now;
    try { if (await threadAnswered(it)) done.push(it.key); } catch (e) { log('답변 확인 오류:', slackErr(e)); break; }
  }
  if (!done.length) return;
  const fresh = await editSync((s, t) => { for (const k of done) if (!s.state[k]) s.state[k] = { s: 'done', how: 'pass', why: 'answered', auto: true, at: t }; });
  Object.assign(sync.state, fresh.state);
  log('그룹 태그 중 다른 사람이 답한 ' + done.length + '건을 자동 패스했습니다.');
}
// 링크로만 알고 있는 항목(할 일·프로젝트에 묶인 오래된 메시지) 내용 채우기
async function fillFromKeep(sync) {
  for (const [key, v] of Object.entries((sync && sync.keep) || {})) {
    if (items.has(key)) continue;
    const it = { key, channel: v.channel, channelName: v.channelName || '', isIm: !!v.isIm, ts: v.ts, user: v.user || '', username: v.username || '', permalink: v.permalink || '', text: '' };
    try { const j = await user.reactions.get({ channel: v.channel, timestamp: v.ts, full: true }); it.text = (j.message && j.message.text) || ''; if (!it.user) it.user = (j.message && j.message.user) || ''; } catch {}
    it.kind = it.text ? kindOf(it.text) : (v.cc ? 'cc' : 'direct');
    it.who = (await nameOf(it.user)) || it.username || '알 수 없음'; it.where = it.isIm ? 'DM' : '#' + it.channelName;
    items.set(key, it);
  }
}

// ================= 카드 (메시지 탭) =================
const fmtTime = ts => new Date(parseFloat(ts) * 1000).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const nowHM = () => new Date().toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit' });
const KIND = { direct: '🔔 요청', group: '👥 그룹 태그', cc: '📎 참조(cc)' };
const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; };
function cardBlocks(it, status) {
  const blocks = [
    { type: 'context', elements: [{ type: 'mrkdwn', text: KIND[it.kind] + ' · *' + it.who + '* · ' + it.where + ' · ' + fmtTime(it.ts) }] },
    { type: 'section', text: { type: 'mrkdwn', text: clip(it.text || '(내용 없음)', 2500) } },
  ];
  if (it.permalink) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: '<' + it.permalink + '|원문 보기 ↗>' }] });
  if (status) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: status }] });
  if (!status || status.startsWith('📌')) blocks.push({ type: 'actions', elements: buttons(it.key, !status) });
  return blocks;
}
function buttons(key, withTodo) {
  const b = [
    { type: 'button', action_id: 'stm_confirm', text: { type: 'plain_text', text: '✅ 컨펌' }, style: 'primary', value: key },
    { type: 'button', action_id: 'stm_read', text: { type: 'plain_text', text: '👀 읽음' }, value: key },
    { type: 'button', action_id: 'stm_pass', text: { type: 'plain_text', text: '패스' }, value: key },
  ];
  if (withTodo) b.push({ type: 'button', action_id: 'stm_todo', text: { type: 'plain_text', text: '📌 할 일' }, value: key });
  b.push({ type: 'overflow', action_id: 'stm_more', options: [
    { text: { type: 'plain_text', text: '📁 프로젝트 지정' }, value: 'assign|' + key },
    { text: { type: 'plain_text', text: '🤖 Claude에게 요청' }, value: 'ask|' + key },
  ] });
  return b;
}
async function sendCard(it) {
  const j = await app.client.chat.postMessage({ channel: botDm, text: it.who + ': ' + clip(it.text, 100), blocks: cardBlocks(it), unfurl_links: false, unfurl_media: false });
  local.cards[it.key] = { ch: j.channel, ts: j.ts, at: Date.now() };
}
async function markCard(key, status) {
  const c = local.cards[key]; if (!c || c.final) return;
  const it = items.get(key);
  try {
    if (status.startsWith('패스')) {
      await app.client.chat.update({ channel: c.ch, ts: c.ts, text: '패스한 메시지', blocks: [{ type: 'context', elements: [{ type: 'mrkdwn', text: status + ' (내용 삭제됨)' }] }] });
    } else if (it) {
      await app.client.chat.update({ channel: c.ch, ts: c.ts, text: it.who + ': ' + clip(it.text, 100), blocks: cardBlocks(it, status) });
    } else {
      await app.client.chat.update({ channel: c.ch, ts: c.ts, text: status, blocks: [{ type: 'context', elements: [{ type: 'mrkdwn', text: status }] }] });
    }
    c.final = !status.startsWith('📌'); saveLocal();
  } catch (e) { log('카드 갱신 오류:', slackErr(e)); }
}

// ================= 홈 탭 =================
function rowBlock(it, sync) {
  const pj = projList(sync).find(p => p.id === projOf(sync, it.key));
  const s = st(sync, it.key);
  const tags = [KIND[it.kind]];
  if (s && s.s === 'todo') tags.push('📌 할 일');
  if (pj) tags.push('📁 ' + pj.name);
  const head = '*' + it.who + '* · ' + it.where + ' · ' + fmtTime(it.ts) + (it.permalink ? ' · <' + it.permalink + '|원문>' : '');
  const body = it.text ? '\n' + clip(it.text.replace(/\n+/g, ' '), 220) : '';
  return {
    type: 'section', block_id: 'row|' + it.key,
    text: { type: 'mrkdwn', text: clip(head + '\n_' + tags.join(' · ') + '_' + body, 2900) },
    accessory: { type: 'static_select', placeholder: { type: 'plain_text', text: '처리 ▾' }, action_id: 'stm_row', options: [
      { text: { type: 'plain_text', text: '✅ 컨펌' }, value: 'confirm|' + it.key },
      { text: { type: 'plain_text', text: '👀 읽음' }, value: 'read|' + it.key },
      { text: { type: 'plain_text', text: '패스' }, value: 'pass|' + it.key },
      s && s.s === 'todo' ? { text: { type: 'plain_text', text: '할 일 해제' }, value: 'untodo|' + it.key } : { text: { type: 'plain_text', text: '📌 할 일' }, value: 'todo|' + it.key },
      { text: { type: 'plain_text', text: '📁 프로젝트 지정' }, value: 'assign|' + it.key },
      { text: { type: 'plain_text', text: '🤖 Claude에게 요청' }, value: 'ask|' + it.key },
    ] },
  };
}
async function homeView() {
  const sync = await pullSync().catch(() => null);
  if (sync) await fillFromKeep(sync).catch(() => {});
  const projects = projList(sync);
  const all = [...items.values()].filter(it => !(st(sync, it.key) && st(sync, it.key).s === 'done')).sort((a, b) => parseFloat(b.ts) - parseFloat(a.ts));
  const bucket = it => { const s = st(sync, it.key); return s && s.s === 'todo' ? 'todo' : it.kind; };
  const lists = { direct: [], group: [], cc: [], todo: [] };
  for (const it of all) lists[bucket(it)].push(it);
  const B = [];
  const upd = new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  B.push({ type: 'header', text: { type: 'plain_text', text: '슬랙 태그 관리' } });
  B.push({ type: 'context', elements: [{ type: 'mrkdwn', text: '요청 *' + lists.direct.length + '* · 그룹 *' + lists.group.length + '* · cc *' + lists.cc.length + '* · 할 일 *' + lists.todo.length + '* · ' + upd + ' 기준' + (sync ? '' : ' · ⚠️ 동기화 데이터를 읽지 못함') }] });
  B.push({ type: 'actions', elements: [
    { type: 'button', action_id: 'stm_refresh', text: { type: 'plain_text', text: '🔄 새로고침' } },
    { type: 'button', action_id: 'stm_newproj', text: { type: 'plain_text', text: '+ 프로젝트' } },
    { type: 'button', action_id: 'stm_ask_free', text: { type: 'plain_text', text: '🤖 Claude에게 요청' } },
  ] });

  // 프로젝트 (메인)
  B.push({ type: 'header', text: { type: 'plain_text', text: '📁 프로젝트' } });
  if (!projects.length) B.push({ type: 'context', elements: [{ type: 'mrkdwn', text: '아직 프로젝트가 없습니다. *+ 프로젝트*로 만들고, 아래 목록의 ⋯ 메뉴에서 *프로젝트 지정*을 고르면 묶입니다.' }] });
  for (const p of projects) {
    const mine = [...items.values()].filter(it => projOf(sync, it.key) === p.id).sort((a, b) => parseFloat(b.ts) - parseFloat(a.ts));
    const open = mine.filter(it => !(st(sync, it.key) && st(sync, it.key).s === 'done'));
    B.push({ type: 'divider' });
    B.push({ type: 'section', text: { type: 'mrkdwn', text: '*' + p.name + '*  ·  처리 안 함 ' + open.length + ' / 전체 ' + mine.length },
      accessory: { type: 'overflow', action_id: 'stm_projmenu', options: [
        { text: { type: 'plain_text', text: '🤖 이 프로젝트 Claude 요청' }, value: 'ask|' + p.id },
        { text: { type: 'plain_text', text: '✏️ 이름 바꾸기' }, value: 'rename|' + p.id },
        { text: { type: 'plain_text', text: '🗑 프로젝트 삭제' }, value: 'delete|' + p.id },
      ] } });
    const rep = report && report.sections[p.name];
    const when = report ? new Date(report.at).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    B.push({ type: 'section', text: { type: 'mrkdwn', text: rep ? '🤖 *AI 현황 보고* (' + when + ')\n' + clip(rep, 2600) : '🤖 _아직 AI 현황 보고가 없습니다. 평일 10:42, 16:42에 자동으로 보고합니다._' } });
    for (const it of open.slice(0, 5)) B.push(rowBlock(it, sync));
    if (open.length > 5) B.push({ type: 'context', elements: [{ type: 'mrkdwn', text: '외 ' + (open.length - 5) + '건' }] });
  }

  const section = (title, list, max) => {
    B.push({ type: 'header', text: { type: 'plain_text', text: title + ' ' + list.length } });
    if (!list.length) { B.push({ type: 'context', elements: [{ type: 'mrkdwn', text: '없음' }] }); return; }
    for (const it of list.slice(0, max)) B.push(rowBlock(it, sync));
    if (list.length > max) B.push({ type: 'context', elements: [{ type: 'mrkdwn', text: '외 ' + (list.length - max) + '건 (메시지 탭 카드 또는 웹 앱에서 확인)' }] });
  };
  section('🔔 요청', lists.direct, 12);
  section('📌 할 일', lists.todo, 10);
  section('👥 그룹 태그', lists.group, 8);
  section('📎 참조(cc)', lists.cc, 8);

  // 같은 메시지가 두 곳(예: 프로젝트와 할 일)에 나오면 block_id가 겹쳐 슬랙이 거부하므로 뒤에 번호를 붙임
  const seen = new Set();
  for (const b of B) if (b.block_id) { let id = b.block_id, n = 2; while (seen.has(id)) id = b.block_id + '|' + n++; b.block_id = id; seen.add(id); }
  // 슬랙 홈 탭은 최대 100블록
  if (B.length > 100) { B.length = 99; B.push({ type: 'context', elements: [{ type: 'mrkdwn', text: '항목이 많아 일부만 표시했습니다.' }] }); }
  return { type: 'home', blocks: B };
}
let homeTimer = null;
function publishHome(delay = 500) {
  clearTimeout(homeTimer);
  homeTimer = setTimeout(async () => {
    try { await app.client.views.publish({ user_id: me.id, view: await homeView() }); }
    catch (e) { log('홈 탭 갱신 오류:', slackErr(e)); }
  }, delay);
}
app.event('app_home_opened', async ({ event }) => { if (event.tab === 'home' && event.user === me.id) publishHome(0); });

// ================= OTP (Claude 요청·프로젝트 삭제 때 한 번 더 확인) =================
const otpState = { okUntil: 0, fails: 0, lockUntil: 0 };
const OTP_GRACE = 30 * 60000;
const otpNeeded = () => !!cfg.otpSecret && Date.now() > otpState.okUntil;
const otpBlocks = () => otpNeeded() ? [{ type: 'input', block_id: 'otp', label: { type: 'plain_text', text: 'OTP 6자리' },
  hint: { type: 'plain_text', text: '휴대폰 OTP 앱의 "슬랙 태그 관리" 코드. 맞으면 30분 동안은 다시 묻지 않습니다.' },
  element: { type: 'plain_text_input', action_id: 'v', min_length: 6, max_length: 6, placeholder: { type: 'plain_text', text: '123456' } } }] : [];
// 문제 없으면 null, 아니면 입력창 아래에 보여줄 오류 문구
function otpCheck(view) {
  if (!cfg.otpSecret) return null;
  const v = view.state.values.otp && view.state.values.otp.v && view.state.values.otp.v.value;
  if (v == null) return otpNeeded() ? '시간이 지나 OTP 확인이 다시 필요합니다. 창을 닫고 다시 열어주세요.' : null;
  if (Date.now() < otpState.lockUntil) return '여러 번 틀려서 ' + new Date(otpState.lockUntil).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit' }) + '까지 잠겼습니다.';
  if (otp.verify(cfg.otpSecret, v)) { otpState.okUntil = Date.now() + OTP_GRACE; otpState.fails = 0; return null; }
  otpState.fails++;
  log('⚠️ OTP가 틀렸습니다 (' + otpState.fails + '회)');
  if (otpState.fails >= 5) {
    otpState.lockUntil = Date.now() + 15 * 60000; otpState.fails = 0;
    app.client.chat.postMessage({ channel: botDm, text: '⚠️ OTP가 5번 틀려서 15분 동안 Claude 요청·프로젝트 삭제를 잠갔습니다. 본인이 아니라면 슬랙 비밀번호를 바꿔주세요.' }).catch(() => {});
    return '5번 틀려서 15분 동안 잠갔습니다.';
  }
  return 'OTP가 맞지 않습니다.';
}

// ================= 본인 잠금 =================
// 버튼·메뉴·입력창·이벤트는 나(토큰 주인)와 우리 워크스페이스에서 온 것만 처리합니다.
app.use(async ({ body, ack, next }) => {
  const b = body || {};
  const uid = (b.user && b.user.id) || (b.event && b.event.user) || b.user_id || '';
  const team = (b.team && b.team.id) || b.team_id || (b.user && b.user.team_id) || '';
  if (!me || uid !== me.id || (team && me.team && team !== me.team)) {
    log('⚠️ 다른 사용자의 요청을 무시했습니다:', uid || '(알 수 없음)', team || '');
    if (typeof ack === 'function') await ack().catch(() => {});
    return;
  }
  await next();
});

// ================= 처리 =================
const HOW_LABEL = { confirm: '✅ 컨펌 완료', read: '👀 읽음 표시 완료', pass: '패스', emoji: '✅ 처리 완료' };
async function doAction(how, key, notifyCh, notifyTs) {
  const it = items.get(key);
  const [channel, ts] = key.split(':');
  try {
    if (how === 'confirm' || how === 'read') {
      try { await user.reactions.add({ channel, timestamp: ts, name: how === 'confirm' ? cfg.emoji : 'eyes' }); }
      catch (e) { if (slackErr(e) !== 'already_reacted') throw e; }
      await editSync((s, now) => { s.state[key] = { s: 'done', how, at: now }; });
      await markCard(key, HOW_LABEL[how] + (how === 'confirm' ? ' (:' + cfg.emoji + ':)' : '') + ' · ' + nowHM());
    } else if (how === 'pass') {
      await editSync((s, now) => { s.state[key] = { s: 'done', how: 'pass', at: now }; if (!(s.proj[key] && s.proj[key].p)) delete s.keep[key]; });
      await markCard(key, '패스 · ' + nowHM());
      items.delete(key); // 패스한 메시지는 메모리에서도 지움
    } else if (how === 'todo') {
      await editSync((s, now) => { s.state[key] = { s: 'todo', at: now }; if (it) s.keep[key] = { ...keepInfo(it), at: now }; });
      await markCard(key, '📌 할 일로 옮김 · ' + nowHM());
    } else if (how === 'untodo') {
      await editSync((s, now) => { s.state[key] = { s: 'none', at: now }; });
    }
  } catch (e) {
    const err = slackErr(e);
    const msg = err === 'invalid_name' ? '이모지 ":' + cfg.emoji + ':"를 찾을 수 없습니다. .env 의 CONFIRM_EMOJI 를 확인해주세요.'
      : err === 'sync_unreadable' ? '동기화 데이터를 읽지 못해 상태 기록을 멈췄습니다.' : '처리하지 못했습니다: ' + err;
    log('처리 오류:', how, err);
    await app.client.chat.postMessage({ channel: notifyCh || botDm, thread_ts: notifyTs, text: '⚠️ ' + msg }).catch(() => {});
  }
  publishHome();
}

// 카드 버튼
app.action(/^stm_(confirm|read|pass|todo)$/, async ({ ack, body, action }) => {
  await ack();
  const key = action.value;
  if (body.message) local.cards[key] = Object.assign(local.cards[key] || { at: Date.now() }, { ch: body.channel.id, ts: body.message.ts });
  await doAction(action.action_id.slice(4), key, body.channel && body.channel.id, body.message && body.message.ts);
});
// 카드·홈 탭의 ⋯ 메뉴
app.action(/^stm_(more|row)$/, async ({ ack, body, action, client }) => {
  await ack();
  const v = action.selected_option.value;
  const i = v.indexOf('|'); const how = v.slice(0, i), key = v.slice(i + 1);
  if (how === 'assign') return openAssign(client, body.trigger_id, key);
  if (how === 'ask') return openAsk(client, body.trigger_id, { key });
  await doAction(how, key, body.channel && body.channel.id, body.message && body.message.ts);
});
app.action('stm_refresh', async ({ ack }) => { await ack(); await poll(); publishHome(0); });

// 프로젝트 만들기·이름 변경·삭제
const textModal = (cb, title, label, initial, meta) => ({
  type: 'modal', callback_id: cb, private_metadata: meta || '',
  title: { type: 'plain_text', text: title }, submit: { type: 'plain_text', text: '저장' }, close: { type: 'plain_text', text: '취소' },
  blocks: [{ type: 'input', block_id: 'b', label: { type: 'plain_text', text: label }, element: { type: 'plain_text_input', action_id: 'v', max_length: 60, ...(initial ? { initial_value: initial } : {}) } }],
});
app.action('stm_newproj', async ({ ack, body, client }) => { await ack(); await client.views.open({ trigger_id: body.trigger_id, view: textModal('stm_newproj_v', '새 프로젝트', '프로젝트 이름') }); });
app.view('stm_newproj_v', async ({ ack, view }) => {
  await ack();
  const name = view.state.values.b.v.value.trim(); if (!name) return;
  const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  await editSync((s, now) => { s.projects[id] = { name, at: now }; }).catch(e => log('프로젝트 만들기 오류:', slackErr(e)));
  publishHome();
});
app.action('stm_projmenu', async ({ ack, body, action, client }) => {
  await ack();
  const [how, pid] = action.selected_option.value.split('|');
  const sync = await pullSync().catch(() => null);
  const p = sync && sync.projects[pid]; if (!p) return;
  if (how === 'ask') return openAsk(client, body.trigger_id, { proj: pid });
  if (how === 'rename') return client.views.open({ trigger_id: body.trigger_id, view: textModal('stm_rename_v', '이름 바꾸기', '프로젝트 이름', p.name, pid) });
  if (how === 'delete') return client.views.open({ trigger_id: body.trigger_id, view: {
    type: 'modal', callback_id: 'stm_delete_v', private_metadata: pid,
    title: { type: 'plain_text', text: '프로젝트 삭제' }, submit: { type: 'plain_text', text: '삭제' }, close: { type: 'plain_text', text: '취소' },
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*' + p.name + '* 프로젝트를 삭제할까요?\n메시지는 지워지지 않고 프로젝트 묶음만 풀립니다.' } }, ...otpBlocks()] } });
});
app.view('stm_rename_v', async ({ ack, view }) => {
  await ack();
  const name = view.state.values.b.v.value.trim(), pid = view.private_metadata; if (!name) return;
  await editSync((s, now) => { if (s.projects[pid]) s.projects[pid] = { ...s.projects[pid], name, at: now }; }).catch(e => log('이름 변경 오류:', slackErr(e)));
  publishHome();
});
app.view('stm_delete_v', async ({ ack, view }) => {
  const bad = otpCheck(view); if (bad) return ack({ response_action: 'errors', errors: { otp: bad } });
  await ack();
  const pid = view.private_metadata;
  await editSync((s, now) => {
    if (s.projects[pid]) s.projects[pid] = { name: s.projects[pid].name, del: true, at: now };
    for (const k of Object.keys(s.proj)) if (s.proj[k].p === pid) s.proj[k] = { p: '', at: now };
  }).catch(e => log('프로젝트 삭제 오류:', slackErr(e)));
  publishHome();
});

// 프로젝트 지정
async function openAssign(client, trigger, key) {
  const sync = await pullSync().catch(() => null);
  const projects = projList(sync);
  const cur = projOf(sync, key);
  const opts = [{ text: { type: 'plain_text', text: '프로젝트 없음' }, value: '-' }, ...projects.map(p => ({ text: { type: 'plain_text', text: clip(p.name, 70) }, value: p.id }))];
  const initial = opts.find(o => o.value === (cur || '-'));
  const it = items.get(key);
  await client.views.open({ trigger_id: trigger, view: {
    type: 'modal', callback_id: 'stm_assign_v', private_metadata: key,
    title: { type: 'plain_text', text: '프로젝트 지정' }, submit: { type: 'plain_text', text: '저장' }, close: { type: 'plain_text', text: '취소' },
    blocks: [
      ...(it ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: '*' + it.who + '* · ' + it.where + ' — ' + clip((it.text || '').replace(/\n+/g, ' '), 120) }] }] : []),
      { type: 'input', block_id: 'p', optional: true, label: { type: 'plain_text', text: '프로젝트' }, element: { type: 'static_select', action_id: 'v', options: opts, ...(initial ? { initial_option: initial } : {}) } },
      { type: 'input', block_id: 'n', optional: true, label: { type: 'plain_text', text: '또는 새 프로젝트 만들기' }, element: { type: 'plain_text_input', action_id: 'v', max_length: 60, placeholder: { type: 'plain_text', text: '새 프로젝트 이름 (선택)' } } },
    ] } });
}
app.view('stm_assign_v', async ({ ack, view }) => {
  await ack();
  const key = view.private_metadata;
  const sel = view.state.values.p.v.selected_option; const newName = (view.state.values.n.v.value || '').trim();
  const it = items.get(key);
  await editSync((s, now) => {
    let pid = sel && sel.value !== '-' ? sel.value : '';
    if (newName) { pid = 'p' + now.toString(36) + Math.random().toString(36).slice(2, 5); s.projects[pid] = { name: newName, at: now }; }
    s.proj[key] = { p: pid, at: now };
    if (pid && it) s.keep[key] = { ...keepInfo(it), at: now };
  }).catch(e => log('프로젝트 지정 오류:', slackErr(e)));
  publishHome();
});

// Claude 요청 → '태그 관리' 대화창에 내 이름으로 남김 (예약 작업이 매시간 처리)
app.action('stm_ask_free', async ({ ack, body, client }) => { await ack(); await openAsk(client, body.trigger_id, {}); });
async function openAsk(client, trigger, target) {
  const it = target.key && items.get(target.key);
  let ctx = '일반 요청';
  if (it) ctx = '관련 메시지: *' + it.who + '* · ' + it.where + ' — ' + clip((it.text || '').replace(/\n+/g, ' '), 100);
  else if (target.proj) { const s = await pullSync().catch(() => null); const p = s && s.projects[target.proj]; if (p) ctx = '프로젝트: *' + p.name + '*'; }
  await client.views.open({ trigger_id: trigger, view: {
    type: 'modal', callback_id: 'stm_ask_v', private_metadata: JSON.stringify(target),
    title: { type: 'plain_text', text: 'Claude에게 요청' }, submit: { type: 'plain_text', text: '보내기' }, close: { type: 'plain_text', text: '취소' },
    blocks: [
      { type: 'context', elements: [{ type: 'mrkdwn', text: ctx }] },
      { type: 'input', block_id: 'b', label: { type: 'plain_text', text: '요청 내용' }, element: { type: 'plain_text_input', action_id: 'v', multiline: true, placeholder: { type: 'plain_text', text: '예: 누가 뭘 기다리는지 정리해줘 / 답장 초안 써줘' } } },
      ...otpBlocks(),
      { type: 'context', elements: [{ type: 'mrkdwn', text: '평일 9시~19시 매시 13분에 Claude가 처리해서 이 대화창 스레드로 답합니다. Claude는 다른 사람에게 메시지를 보내지 않고 초안만 드립니다.' }] },
    ] } });
}
const slackEsc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
app.view('stm_ask_v', async ({ ack, view }) => {
  const bad = otpCheck(view); if (bad) return ack({ response_action: 'errors', errors: { otp: bad } });
  await ack();
  const target = JSON.parse(view.private_metadata || '{}');
  const text = (view.state.values.b.v.value || '').trim(); if (!text) return;
  try {
    const sync = await pullSync().catch(() => null);
    const it = target.key && items.get(target.key);
    const pid = target.proj || (target.key && projOf(sync, target.key));
    const p = pid && sync && sync.projects[pid];
    let body = '*🤖 Claude 요청*\n요청: ' + slackEsc(text);
    if (p) body += '\n프로젝트: ' + slackEsc(p.name);
    if (it) body += '\n관련 메시지: ' + (it.permalink ? '<' + it.permalink + '|' + slackEsc(it.where + ' ' + it.who) + '>' : it.key);
    if (!reqDm) reqDm = (await user.conversations.open({ users: botUserId })).channel.id;
    await user.chat.postMessage({ channel: reqDm, text: body, unfurl_links: false, unfurl_media: false });
  } catch (e) { log('Claude 요청 오류:', slackErr(e)); }
});

// ================= 주기 확인 =================
let polling = false, firstPoll = true, firstReact = true;
async function poll() {
  if (polling) return; polling = true;
  try {
    await loadGroups();
    const sync = await pullSync().catch(() => null);
    const now = Date.now() / 1000;
    let mine = {};
    try { mine = await myReactions(firstReact ? 10 : 2); firstReact = false; }
    catch (e) { if (firstReact) log('리액션 목록 확인 오류 (reactions:read 권한 필요):', slackErr(e)); firstReact = false; }
    if (firstPoll || !local.lastTs) {
      // 시작할 때: 최근 N일 목록을 메모리에 채움 (카드는 보내지 않음)
      const { found } = await search(now - cfg.days * 86400);
      for (const it of found) items.set(it.key, it);
      if (!local.lastTs) local.lastTs = now;
      firstPoll = false; saveLocal();
      log('최근 ' + cfg.days + '일 태그 ' + found.length + '건을 불러왔습니다. 이제부터 오는 태그는 카드로 보냅니다.');
    } else {
      const { found, maxTs } = await search(local.lastTs - 300);
      const fresh = found.filter(it => !items.has(it.key) && !local.cards[it.key]).sort((a, b) => parseFloat(a.ts) - parseFloat(b.ts));
      for (const it of found) items.set(it.key, it);
      for (const it of fresh) {
        if (sync && st(sync, it.key) && st(sync, it.key).s === 'done') continue;
        if (mine[it.key]) continue; // 이미 슬랙에서 이모지를 단 메시지는 카드를 보내지 않음
        if (!cfg.sendCards) continue;
        if ((it.kind === 'cc' && !cfg.sendCc) || (it.kind === 'group' && !cfg.sendGroup)) continue;
        if (parseFloat(it.ts) <= local.lastTs - 300) continue;
        await sendCard(it);
        log('카드 보냄:', it.kind, it.where);
      }
      local.lastTs = Math.max(local.lastTs, maxTs); saveLocal();
    }
    // 내가 이모지를 단 메시지(슬랙에서 직접 단 것 포함)는 자동으로 처리 완료
    if (sync) {
      try {
        const auto = [];
        for (const [k, names] of Object.entries(mine)) {
          const v = sync.state[k];
          if (!items.has(k) || (v && (v.s === 'done' || v.undo))) continue;
          const how = names.includes(cfg.emoji) ? 'confirm' : names.includes('eyes') ? 'read' : 'emoji';
          auto.push([k, { s: 'done', how, emo: how === 'confirm' ? cfg.emoji : how === 'read' ? 'eyes' : names[0], auto: true }]);
        }
        if (auto.length) {
          const fresh = await editSync((s, t) => { for (const [k, v] of auto) { const c = s.state[k]; if (!(c && (c.s === 'done' || c.undo))) s.state[k] = { ...v, at: t }; } });
          Object.assign(sync.state, fresh.state);
          log('슬랙에서 이모지 단 메시지 ' + auto.length + '건을 처리 완료로 옮겼습니다.');
        }
      } catch (e) { log('자동 처리 기록 오류:', slackErr(e)); }
    }
    // 웹 앱·슬랙에서 처리한 건 카드에 표시 (패스도 처리 완료 기록으로 남김)
    if (sync) for (const [key, v] of Object.entries(sync.state)) {
      if (v.s !== 'done') continue;
      if (local.cards[key] && !local.cards[key].final) await markCard(key, (HOW_LABEL[v.how] || '처리') + (v.emo && v.emo !== '?' ? ' (:' + v.emo + ':)' : '') + (v.auto ? ' (슬랙에서)' : ' (웹 앱에서)'));
    }
    if (sync && cfg.autoPassAnswered) { try { await autoPassAnswered(sync); } catch (e) { log('자동 패스 오류:', slackErr(e)); } }
    // 정리하기 전에 처리 기록을 장기 보관 파일에 쌓음
    if (sync) { try { archiveSync(sync); } catch (e) { log('장기 보관 오류:', e.message); } }
    // 기간 지난 항목 정리 (할 일·프로젝트는 유지)
    const cut = now - (Math.max(cfg.days, 14) + 3) * 86400;
    for (const [k, it] of items) if (parseFloat(it.ts) < cut && !(sync && (projOf(sync, k) || (st(sync, k) && st(sync, k).s === 'todo')))) items.delete(k);
    publishHome(1500);
  } catch (e) { log('확인 중 오류:', slackErr(e)); }
  finally { polling = false; }
}

// ================= 시작 =================
// 동기화 데이터 복구: node index.js --restore 복구파일.json
//  복구파일: { projects: {id:{name,at}}, proj: {메시지키:{p,at}}, keep?: {...} }
//  처리 기록(state)은 장기 보관 파일(archive)에서 다시 만들고, 복구 시점(epoch)을 새로 찍어 기기들의 깨진 기록이 다시 섞이지 않게 함
async function restoreFrom(file) {
  const plan = JSON.parse(fs.readFileSync(file, 'utf8'));
  const cur = (await pullSync()) || { state: {}, proj: {}, projects: {}, keep: {} };
  const st2 = {}, projByName = {};
  const projects = sanitizeSync({ projects: plan.projects || {} }).projects;
  for (const [id, v] of Object.entries(projects)) projByName[v.name] = id;
  const projFromArchive = {};
  let files = []; try { files = fs.readdirSync(ARCHIVE_DIR).filter(f => f.endsWith('.jsonl')).sort(); } catch {}
  for (const f of files) for (const line of fs.readFileSync(path.join(ARCHIVE_DIR, f), 'utf8').split('\n')) {
    let r; try { r = JSON.parse(line); } catch { continue; }
    if (!r || !KEY_RE.test(r.key || '')) continue;
    const at = Date.parse(r.처리시각); if (!at) continue;
    const t = String(r.상태 || ''); let v = null;
    if (t.startsWith('컨펌')) v = { s: 'done', how: 'confirm' }; else if (t.startsWith('읽음')) v = { s: 'done', how: 'read' };
    else if (t.startsWith('패스')) v = { s: 'done', how: 'pass', ...(t.includes('다른 사람') ? { why: 'answered' } : {}) };
    else if (t.startsWith('이모지')) v = { s: 'done', how: 'emoji', ...(r.이모지 ? { emo: r.이모지 } : {}) };
    else if (t.startsWith('할 일')) v = { s: 'todo' }; else if (t.startsWith('처리 취소')) v = { s: 'none' };
    if (!v) continue;
    if (r.슬랙에서) v.auto = true;
    v.at = at;
    if (!st2[r.key] || st2[r.key].at <= at) st2[r.key] = v;
    if (r.프로젝트 && projByName[r.프로젝트] && !(projFromArchive[r.key] && projFromArchive[r.key].at > at)) projFromArchive[r.key] = { p: projByName[r.프로젝트], at };
  }
  const merged = { state: {}, proj: {}, projects, keep: {} };
  for (const src of [cur.state, st2]) for (const [k, v] of Object.entries(src)) if (!merged.state[k] || (v.at || 0) >= (merged.state[k].at || 0)) merged.state[k] = v;
  for (const src of [cur.proj, projFromArchive, sanitizeSync({ proj: plan.proj || {} }).proj]) for (const [k, v] of Object.entries(src)) if (!v.p || projects[v.p]) merged.proj[k] = v;
  merged.keep = { ...cur.keep, ...sanitizeSync({ keep: plan.keep || {} }).keep };
  merged.epoch = Date.now();
  await pushSync(merged);
  log('복구 완료: 처리 기록 ' + Object.keys(merged.state).length + '건 (보관 파일 ' + Object.keys(st2).length + '건 반영), 프로젝트 ' + Object.keys(projects).length + '개, 프로젝트 메시지 ' + Object.values(merged.proj).filter(v => v.p).length + '건');
}
async function main() {
  const a = await user.auth.test();
  me = { id: a.user_id, team: a.team_id };
  const b = await app.client.auth.test();
  botUserId = b.user_id;
  botDm = (await app.client.conversations.open({ users: me.id })).channel.id;
  const ri = process.argv.indexOf('--restore');
  if (ri > 0) { await restoreFrom(process.argv[ri + 1]); process.exit(0); }
  const reportCtx = { user, me, log, nameOf, pullSync: () => syncLock.then(() => pullSync()), claudeBin: cfg.claudeBin,
    selfDm: async () => selfDm || (selfDm = (await user.conversations.open({ users: me.id })).channel.id) };
  if (process.argv.includes('--report')) { await makeReport(reportCtx); process.exit(0); } // 지금 바로 한 번 보고
  await app.start();
  if (!cfg.otpSecret) log('ℹ️ OTP가 아직 없습니다. Claude 요청·프로젝트 삭제를 OTP로 지키려면 한 번 실행: node index.js --otp-setup');
  if (cfg.webPort) startWeb({ port: cfg.webPort, webDir: cfg.webDir, user, log, access: cfg.access, tailscaleUsers: cfg.tailscaleUsers, separateBots: cfg.separateBots, hideBots: cfg.hideBots,
    syncApi: { get: () => syncLock.then(() => pullSync()), put: inc => editSync(s => mergeInto(s, inc)) } });
  log(STORE_SLACK ? '데이터 저장: 슬랙 (예전 방식)' : '데이터 저장: 이 맥미니 ' + SYNC_FILE);
  log('슬랙에 연결했습니다. ' + cfg.poll + '초마다 새 태그를 확인합니다.');
  await poll();
  setInterval(poll, cfg.poll * 1000);
  startReportSchedule(reportCtx, { times: cfg.reportTimes, stateFile: path.join(cfg.dataDir, 'report-runs.json') });
}
if (require.main === module) main().catch(e => { console.error('[시작 실패]', slackErr(e)); process.exit(1); });
module.exports = { _test: { otpCheck, otpBlocks, otpState, cfg, app, compactSync, poll, local, setFirst: () => { firstPoll = false; }, setMe: (m, g) => { me = m; groups = g || []; }, isCC, kindOf, homeView, cardBlocks, items, setReport: r => { report = r; }, archiveSync, pullSync, pushSync, autoPassAnswered, restoreFrom, setSelfDm: d => { selfDm = d; } } };
