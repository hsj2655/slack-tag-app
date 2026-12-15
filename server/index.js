// 슬랙 태그 관리 버튼 서버
// - 1분마다 나를 태그한 새 메시지를 찾아 '태그 관리' 앱 대화창으로 버튼 카드를 보냅니다.
// - 버튼을 누르면 내 계정(사용자 토큰)으로 리액션을 달고, 웹 앱과 같은 동기화 데이터에 처리 상태를 기록합니다.
// - 소켓 모드라 공유기 포트 열기·도메인이 필요 없습니다. 외부로 나가는 연결은 slack.com 뿐입니다.
'use strict';
const fs = require('fs');
const path = require('path');
const { App, LogLevel } = require('@slack/bolt');
const { WebClient } = require('@slack/web-api');

// ---------- 설정 ----------
loadDotEnv(path.join(__dirname, '.env'));
const cfg = {
  appToken: process.env.SLACK_APP_TOKEN || '',
  botToken: process.env.SLACK_BOT_TOKEN || '',
  userToken: process.env.SLACK_USER_TOKEN || '',
  emoji: (process.env.CONFIRM_EMOJI || '').replace(/^:|:$/g, ''),
  poll: Math.max(30, parseInt(process.env.POLL_SECONDS || '60', 10) || 60),
  sendCc: process.env.SEND_CC !== 'false',
  sendGroup: process.env.SEND_GROUP !== 'false',
  dataDir: process.env.DATA_DIR || path.join(__dirname, 'data'),
};
const missing = [];
if (!/^xapp-/.test(cfg.appToken)) missing.push('SLACK_APP_TOKEN (xapp-…)');
if (!/^xoxb-/.test(cfg.botToken)) missing.push('SLACK_BOT_TOKEN (xoxb-…)');
if (!/^xoxp-/.test(cfg.userToken)) missing.push('SLACK_USER_TOKEN (xoxp-…)');
if (!cfg.emoji) missing.push('CONFIRM_EMOJI');
if (missing.length) { console.error('[설정 오류] .env 에 다음 값을 넣어주세요: ' + missing.join(', ')); process.exit(1); }

function loadDotEnv(file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* .env 없으면 환경변수 사용 */ }
}

// ---------- 로컬 상태 (메시지 내용은 저장하지 않음: 키와 카드 위치만) ----------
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

const log = (...a) => console.log(new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }), ...a);
const user = new WebClient(cfg.userToken, { logLevel: LogLevel.ERROR });
const app = new App({ token: cfg.botToken, appToken: cfg.appToken, socketMode: true, logLevel: LogLevel.WARN });

let me = null, groups = [], groupsAt = 0, botDm = null, selfDm = null;
const names = {};

// ---------- 웹 앱과 공유하는 동기화 데이터 ('나에게 보내기' 대화방 메시지 1개) ----------
const SYNC_HEAD = '🗂 슬랙 태그 관리 앱 동기화 데이터 (지우지 마세요)';
const decodeEnt = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
let syncMsgTs = null;
async function pullSync() {
  if (!selfDm) selfDm = (await user.conversations.open({ users: me.id })).channel.id;
  let msg = null, cursor;
  for (let i = 0; i < 5 && !msg; i++) {
    const j = await user.conversations.history({ channel: selfDm, limit: 200, cursor });
    msg = (j.messages || []).find(m => m.user === me.id && (m.text || '').startsWith(SYNC_HEAD)) || null;
    cursor = j.response_metadata && j.response_metadata.next_cursor;
    if (!cursor) break;
  }
  syncMsgTs = msg ? msg.ts : null;
  const empty = { state: {}, proj: {}, projects: {}, keep: {} };
  if (!msg) return empty;
  try {
    const raw = decodeEnt(msg.text).slice(SYNC_HEAD.length).replace(/^\s*```/, '').replace(/```\s*$/, '');
    return Object.assign(empty, JSON.parse(raw));
  } catch { log('동기화 데이터를 읽지 못했습니다'); return null; }
}
async function pushSync(sync) {
  const text = SYNC_HEAD + '\n```' + JSON.stringify(sync) + '```';
  if (syncMsgTs) {
    try { await user.chat.update({ channel: selfDm, ts: syncMsgTs, text }); return; }
    catch (e) { if (slackErr(e) !== 'message_not_found') throw e; }
  }
  const j = await user.chat.postMessage({ channel: selfDm, text, unfurl_links: false });
  syncMsgTs = j.ts;
}
async function setState(key, value, keepInfo) {
  const sync = await pullSync();
  if (!sync) throw new Error('sync_unreadable'); // 읽지 못하면 덮어쓰지 않음
  sync.state[key] = { ...value, at: Date.now() };
  if (keepInfo && value.s === 'todo') sync.keep[key] = { ...keepInfo, at: Date.now() };
  await pushSync(sync);
}
const slackErr = e => (e && e.data && e.data.error) || (e && e.message) || String(e);

// ---------- 분류 (웹 앱과 같은 규칙) ----------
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

async function loadGroups() {
  if (Date.now() - groupsAt < 6 * 3600000) return;
  try {
    const j = await user.usergroups.list({ include_users: true });
    groups = (j.usergroups || []).filter(g => (g.users || []).includes(me.id)).map(g => ({ id: g.id, handle: g.handle }));
    groupsAt = Date.now();
  } catch (e) { log('그룹 목록을 가져오지 못했습니다 (usergroups:read 권한 확인):', slackErr(e)); groupsAt = Date.now(); }
}
async function nameOf(uid) {
  if (!uid) return '';
  if (names[uid]) return names[uid];
  try { const j = await user.users.info({ user: uid }); const p = j.user.profile || {}; names[uid] = p.display_name || p.real_name || j.user.name; }
  catch { names[uid] = uid; }
  return names[uid];
}

// ---------- 카드 ----------
const fmtTime = ts => new Date(parseFloat(ts) * 1000).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
function cardBlocks(it, status) {
  const label = it.kind === 'group' ? '👥 그룹 태그' : it.kind === 'cc' ? '📎 참조(cc)' : '🔔 요청';
  const body = (it.text || '(내용 없음)').slice(0, 2500);
  const val = JSON.stringify({ c: it.channel, t: it.ts, p: it.permalink, n: it.channelName, u: it.user, k: it.kind });
  const blocks = [
    { type: 'context', elements: [{ type: 'mrkdwn', text: label + ' · *' + it.who + '* · ' + it.where + ' · ' + fmtTime(it.ts) }] },
    { type: 'section', text: { type: 'mrkdwn', text: body } },
  ];
  if (it.permalink) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: '<' + it.permalink + '|원문 보기 ↗>' }] });
  if (status) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: status }] });
  if (!status || status.startsWith('📌')) {
    const btns = [
      { type: 'button', action_id: 'stm_confirm', text: { type: 'plain_text', text: '✅ 컨펌' }, style: 'primary', value: val },
      { type: 'button', action_id: 'stm_read', text: { type: 'plain_text', text: '👀 읽음' }, value: val },
      { type: 'button', action_id: 'stm_pass', text: { type: 'plain_text', text: '패스' }, value: val },
    ];
    if (!status) btns.push({ type: 'button', action_id: 'stm_todo', text: { type: 'plain_text', text: '📌 할 일' }, value: val });
    blocks.push({ type: 'actions', elements: btns });
  }
  return blocks;
}

// ---------- 새 태그 확인 ----------
let polling = false;
async function poll() {
  if (polling) return; polling = true;
  try {
    await loadGroups();
    const sync = await pullSync().catch(() => null);
    const now = Date.now() / 1000;
    if (!local.lastTs) { local.lastTs = now; saveLocal(); log('첫 실행: 지금 이후에 오는 태그부터 카드로 보냅니다.'); return; }

    // 웹 앱에서 먼저 처리한 건 카드에 표시
    if (sync) for (const [key, c] of Object.entries(local.cards)) {
      const s = sync.state[key];
      if (!c.final && s && s.s === 'done') {
        const how = { confirm: '✅ 컨펌', read: '👀 읽음', pass: '패스' }[s.how] || '처리';
        await updateCard(key, c, how + ' 완료 (웹 앱에서)');
      }
    }

    const d = new Date((local.lastTs - 86400) * 1000);
    const after = d.toISOString().slice(0, 10);
    const queries = ['<@' + me.id + '> after:' + after, ...groups.map(g => '<!subteam^' + g.id + '> after:' + after)];
    const stop = local.lastTs - 300;
    let maxTs = local.lastTs; const found = [];
    for (const q of queries) {
      const j = await user.search.messages({ query: q, count: 50, sort: 'timestamp', sort_dir: 'desc' });
      for (const x of (j.messages && j.messages.matches) || []) {
        const ts = parseFloat(x.ts);
        if (ts < stop) break;
        maxTs = Math.max(maxTs, ts);
        const key = x.channel.id + ':' + x.ts;
        if (local.cards[key] || found.some(f => f.key === key) || x.user === me.id) continue;
        if (!q.startsWith('<@') && !mentionsMe(x.text) && !mentionsGroup(x.text)) continue;
        if (sync && sync.state[key] && sync.state[key].s === 'done') continue;
        const kind = !mentionsMe(x.text) && mentionsGroup(x.text) ? 'group' : isCC(x.text) ? 'cc' : 'direct';
        if ((kind === 'cc' && !cfg.sendCc) || (kind === 'group' && !cfg.sendGroup)) continue;
        found.push({ key, kind, channel: x.channel.id, channelName: x.channel.name || '', ts: x.ts, user: x.user || '', text: x.text || '', permalink: x.permalink || '', isIm: !!x.channel.is_im, username: x.username || '' });
      }
    }
    found.sort((a, b) => parseFloat(a.ts) - parseFloat(b.ts));
    for (const it of found) {
      it.who = (await nameOf(it.user)) || it.username || '알 수 없음';
      it.where = it.isIm ? 'DM' : '#' + it.channelName;
      const j = await app.client.chat.postMessage({ channel: botDm, text: it.who + ': ' + (it.text || '').slice(0, 100), blocks: cardBlocks(it), unfurl_links: false, unfurl_media: false });
      local.cards[it.key] = { ch: j.channel, ts: j.ts, at: Date.now() };
      log('카드 보냄:', it.kind, it.where);
    }
    local.lastTs = maxTs; saveLocal();
  } catch (e) { log('확인 중 오류:', slackErr(e)); }
  finally { polling = false; }
}

async function updateCard(key, c, status, it) {
  try {
    if (!it) { // 원래 카드 내용 유지
      const h = await app.client.conversations.history({ channel: c.ch, latest: c.ts, oldest: c.ts, inclusive: true, limit: 1 });
      const m = (h.messages || [])[0]; if (!m) return;
      const blocks = (m.blocks || []).filter(b => b.type !== 'actions');
      blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: status }] });
      await app.client.chat.update({ channel: c.ch, ts: c.ts, text: m.text, blocks });
    } else await app.client.chat.update({ channel: c.ch, ts: c.ts, text: it.who + ': ' + (it.text || '').slice(0, 100), blocks: cardBlocks(it, status) });
    c.final = !status.startsWith('📌'); saveLocal();
  } catch (e) { log('카드 갱신 오류:', slackErr(e)); }
}

// ---------- 버튼 ----------
app.action(/^stm_(confirm|read|pass|todo)$/, async ({ ack, body, action }) => {
  await ack();
  const how = action.action_id.slice(4);
  const v = JSON.parse(action.value);
  const key = v.c + ':' + v.t;
  const card = { ch: body.channel.id, ts: body.message.ts, at: Date.now() };
  local.cards[key] = Object.assign(local.cards[key] || {}, card);
  const t = new Date().toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit' });
  try {
    if (how === 'confirm' || how === 'read') {
      try { await user.reactions.add({ channel: v.c, timestamp: v.t, name: how === 'confirm' ? cfg.emoji : 'eyes' }); }
      catch (e) { if (slackErr(e) !== 'already_reacted') throw e; }
      await setState(key, { s: 'done', how });
      await updateCard(key, local.cards[key], (how === 'confirm' ? '✅ 컨펌 완료 (:' + cfg.emoji + ':)' : '👀 읽음 표시 완료') + ' · ' + t);
    } else if (how === 'pass') {
      await setState(key, { s: 'done', how: 'pass' });
      // 패스는 카드의 메시지 내용도 지움
      await app.client.chat.update({ channel: card.ch, ts: card.ts, text: '패스한 메시지', blocks: [{ type: 'context', elements: [{ type: 'mrkdwn', text: '패스 · ' + t + ' (내용 삭제됨)' }] }] });
      local.cards[key].final = true; saveLocal();
    } else if (how === 'todo') {
      await setState(key, { s: 'todo' }, { channel: v.c, channelName: v.n, isIm: v.c.startsWith('D'), ts: v.t, user: v.u, permalink: v.p, cc: v.k === 'cc' });
      await updateCard(key, local.cards[key], '📌 할 일로 옮김 · ' + t);
    }
  } catch (e) {
    const err = slackErr(e);
    const msg = err === 'invalid_name' ? '이모지 ":' + cfg.emoji + ':"를 찾을 수 없습니다. .env 의 CONFIRM_EMOJI 를 확인해주세요.'
      : err === 'sync_unreadable' ? '동기화 데이터를 읽지 못해 상태 기록을 멈췄습니다.' : '처리하지 못했습니다: ' + err;
    log('버튼 처리 오류:', err);
    await app.client.chat.postMessage({ channel: card.ch, thread_ts: card.ts, text: '⚠️ ' + msg }).catch(() => {});
  }
});

// ---------- 시작 ----------
(async () => {
  const a = await user.auth.test();
  me = { id: a.user_id };
  botDm = (await app.client.conversations.open({ users: me.id })).channel.id;
  await app.start();
  log('슬랙에 연결했습니다. ' + cfg.poll + '초마다 새 태그를 확인합니다.');
  await poll();
  setInterval(poll, cfg.poll * 1000);
})().catch(e => { console.error('[시작 실패]', slackErr(e)); process.exit(1); });
