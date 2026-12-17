// 프로젝트 현황 보고: 맥미니에서 직접 만들어 슬랙 '나에게 보내기' 대화방에 올림
// - 데이터(프로젝트·묶인 메시지)는 맥미니 파일에서 읽고, 스레드 내용은 슬랙에서 읽음
// - 요약은 이 맥에 로그인된 Claude Code(claude -p)로 만듦. 다른 사람에게는 아무것도 보내지 않음
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

function findClaude(bin) {
  if (bin) return bin;
  const home = os.homedir();
  for (const p of [path.join(home, '.local/bin/claude'), path.join(home, '.claude/local/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude', path.join(home, '.npm-global/bin/claude')]) {
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch {}
  }
  return '';
}
function runClaude(bin, prompt, timeoutMs = 10 * 60000) {
  return new Promise((resolve, reject) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-report-')); // 빈 폴더에서 실행 (다른 파일을 못 보게)
    const env = { ...process.env, PATH: [path.dirname(bin), path.join(os.homedir(), '.local/node/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].join(':') };
    for (const k of Object.keys(env)) if (/^SLACK_|^OTP_|TOKEN/.test(k)) delete env[k]; // 슬랙 토큰은 넘기지 않음
    const p = spawn(bin, ['-p', '--output-format', 'text'], { cwd, env });
    let out = '', err = '';
    const t = setTimeout(() => { p.kill('SIGTERM'); reject(new Error('claude 시간 초과')); }, timeoutMs);
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => { clearTimeout(t); fs.rmSync(cwd, { recursive: true, force: true }); code === 0 && out.trim() ? resolve(out.trim()) : reject(new Error('claude 종료 코드 ' + code + ': ' + err.slice(0, 300))); });
    p.stdin.end(prompt);
  });
}

// ctx: { user(WebClient), me, selfDm(), nameOf, pullSync, log, claudeBin }
async function makeReport(ctx) {
  const { user, log } = ctx;
  const sync = await ctx.pullSync();
  if (!sync) throw new Error('데이터를 읽지 못했습니다');
  const projects = Object.entries(sync.projects).filter(([, v]) => !v.del).map(([id, v]) => ({ id, name: v.name, at: v.at })).sort((a, b) => a.at - b.at);
  if (!projects.length) { log('현황 보고: 프로젝트가 없어 건너뜁니다.'); return null; }
  const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; };
  const fmt = ts => new Date(parseFloat(ts) * 1000).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const people = async t => { const ids = [...new Set((String(t).match(/<@([UW][A-Z0-9]+)>/g) || []).map(x => x.slice(2, -1)))]; for (const id of ids) t = t.split('<@' + id + '>').join('@' + await ctx.nameOf(id)); return t; };
  const myName = await ctx.nameOf(ctx.me.id);
  let doc = '';
  for (const p of projects) {
    const keys = Object.entries(sync.proj).filter(([, v]) => v.p === p.id).map(([k]) => k).sort((a, b) => parseFloat(b.split(':')[1]) - parseFloat(a.split(':')[1])).slice(0, 15);
    doc += '\n\n### 프로젝트: ' + p.name + '\n';
    if (!keys.length) { doc += '(묶인 메시지 없음)\n'; continue; }
    for (const k of keys) {
      const [channel, ts] = k.split(':');
      const s = sync.state[k];
      let msgs = [], link = (sync.keep[k] && sync.keep[k].permalink) || '';
      try {
        let root = ts;
        const h = await user.conversations.history({ channel, latest: ts, oldest: ts, inclusive: true, limit: 1 }).catch(() => null);
        const m0 = h && (h.messages || [])[0];
        if (m0 && m0.thread_ts) root = m0.thread_ts;
        else if (!m0) { const r = await user.conversations.replies({ channel, ts, limit: 1 }).catch(() => null); const x = r && (r.messages || [])[0]; if (x && x.thread_ts) root = x.thread_ts; }
        const r = await user.conversations.replies({ channel, ts: root, limit: 60 }).catch(() => null);
        msgs = (r && r.messages) || (m0 ? [m0] : []);
        if (!link) link = (await user.chat.getPermalink({ channel, message_ts: ts }).catch(() => ({}))).permalink || '';
      } catch (e) { log('현황 보고: 메시지 읽기 실패', k, e.message); }
      const status = !s || s.s === 'none' ? '미처리' : s.s === 'todo' ? '할 일' : '처리됨(' + (s.how || '') + ')';
      doc += '\n- 메시지 ' + k + ' [앱 상태: ' + status + '] 링크: ' + (link || '없음') + '\n';
      for (const m of msgs.slice(-40)) {
        const who = m.user ? await ctx.nameOf(m.user) : (m.username || (m.bot_profile && m.bot_profile.name) || '봇');
        const reacts = (m.reactions || []).map(r => ':' + r.name + ':' + (r.users && r.users.includes(ctx.me.id) ? '(내가 누름)' : '')).join(' ');
        doc += '  [' + fmt(m.ts) + '] ' + who + (m.ts === ts ? ' (태그된 메시지)' : '') + ': ' + clip(await people(m.text || ''), 700).replace(/\n/g, ' ') + (reacts ? ' 리액션 ' + reacts : '') + '\n';
      }
    }
  }
  const prompt = '너는 ' + myName + '의 업무 비서야. 아래는 ' + myName + '이 슬랙 메시지를 프로젝트별로 묶어 둔 자료(각 메시지의 스레드 전체)야. 한국어로 프로젝트별 현황 보고를 써 줘.\n' +
    '프로젝트마다 (a) 현재 진행상황, (b) 블로커(막힌 것, 누가 무엇을 기다리는지, 마감 지난 것), (c) ' + myName + '이 지금 해야 할 일(컨펌·결정·회신 요청 중 아직 ' + myName + '이 답하지 않았거나 확인 리액션을 누르지 않은 것)을 정리해. 추측은 "추정"이라고 표시하고, 근거 스레드는 <링크|열기> 형식으로 달아.\n' +
    '출력은 슬랙 메시지 본문만, 정확히 이 형식으로(앞뒤 설명·코드블록 없이):\n*■ 프로젝트이름*\n• 진행상황: ...\n• 블로커: ... (없으면 "없음")\n• 내가 할 일: ... (없으면 "없음")\n(빈 줄)\n' +
    '프로젝트 이름은 자료의 이름과 글자 하나까지 똑같이 써. 묶인 메시지가 없는 프로젝트는 "• 진행상황: 묶인 메시지 없음" 한 줄만. 블로커나 할 일이 있는 프로젝트를 먼저. 전체 3,300자 이내.\n\n자료:' + doc;
  const bin = findClaude(ctx.claudeBin);
  if (!bin) throw new Error('이 맥에서 claude 명령을 찾지 못했습니다 (.env 에 CLAUDE_BIN=경로 로 지정)');
  const body = await runClaude(bin, prompt);
  const now = new Date(Date.now() + 9 * 3600000);
  const head = '*' + '📊 프로젝트 현황 보고' + '* (' + String(now.getUTCMonth() + 1).padStart(2, '0') + '/' + String(now.getUTCDate()).padStart(2, '0') + ' ' + String(now.getUTCHours()).padStart(2, '0') + ':' + String(now.getUTCMinutes()).padStart(2, '0') + ' KST)';
  const text = clip(head + '\n\n' + body.replace(/^```\w*\n?|```$/g, '').trim(), 3900);
  const channel = await ctx.selfDm();
  const j = await user.chat.postMessage({ channel, text, unfurl_links: false, unfurl_media: false });
  log('현황 보고를 올렸습니다 (프로젝트 ' + projects.length + '개).');
  return { ts: j.ts, text };
}

// 평일 정해진 시각(KST)에 한 번씩 실행. stateFile 에 마지막 실행을 적어 두어 재시작해도 두 번 올리지 않음
function startReportSchedule(ctx, { times, stateFile }) {
  const list = String(times || '').split(/[\s,]+/).map(s => s.trim()).filter(x => /^\d{1,2}:\d{2}$/.test(x)).map(x => x.padStart(5, '0'));
  if (!list.length) { ctx.log('ℹ️ 현황 보고 자동 실행 꺼짐 (REPORT_TIMES 비어 있음)'); return; }
  if (!findClaude(ctx.claudeBin)) { ctx.log('⚠️ 현황 보고: 이 맥에서 claude 명령을 찾지 못해 자동 보고를 끕니다. .env 에 CLAUDE_BIN=경로 를 넣어 주세요.'); return; }
  let last = {}; try { last = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch {}
  let running = false;
  const tick = async () => {
    const k = new Date(Date.now() + 9 * 3600000), day = k.getUTCDay(), hm = String(k.getUTCHours()).padStart(2, '0') + ':' + String(k.getUTCMinutes()).padStart(2, '0');
    const date = k.toISOString().slice(0, 10);
    if (day === 0 || day === 6 || running) return;
    const due = list.find(t => t <= hm && hm < addMin(t, 30) && last[date + ' ' + t] === undefined); // 30분 안에 놓친 것도 실행
    if (!due) return;
    running = true; last[date + ' ' + due] = Date.now();
    for (const x of Object.keys(last)) if (x < new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10)) delete last[x];
    try { fs.writeFileSync(stateFile, JSON.stringify(last)); } catch {}
    try { await makeReport(ctx); } catch (e) { ctx.log('현황 보고 실패:', e.message); } finally { running = false; }
  };
  const addMin = (t, m) => { const [h, mi] = t.split(':').map(Number), v = h * 60 + mi + m; return String(Math.floor(v / 60)).padStart(2, '0') + ':' + String(v % 60).padStart(2, '0'); };
  setInterval(tick, 60000); setTimeout(tick, 5000);
  ctx.log('현황 보고: 평일 ' + list.join(', ') + ' (한국 시간)에 이 맥에서 만들어 올립니다.');
}
module.exports = { makeReport, startReportSchedule, findClaude };
