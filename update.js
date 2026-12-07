'use strict';
// 펀드추천 대시보드 자동 갱신: 금융투자협회 전자공시(TDF 전 빈티지 + 라인업 펀드 기준가·보수·설정액) → HTML 생성
// 2026-12-07: 한국투자증권 조회(검색·차트·보유종목·TDF 구성)를 모두 빼고 금융투자협회로 바꿈. 협회는 깃허브 서버를 막아 이 PC의 local_update.cmd가 하루 두 번 돌린다.
// 실행: node update.js   (OUT_DIR=docs 이면 docs/index.html)
const fs = require('fs'), path = require('path');
const ROOT = __dirname;
const OUT_NAME = process.env.OUT_NAME || '펀드추천_대시보드.html';
const OUT_DIRS = process.env.OUT_DIR ? [process.env.OUT_DIR] : ['C:/Users/rkrjr/Google 드라이브/휴휴 펀드/펀드추천', path.join(ROOT, 'out')];
const LOG = path.join(ROOT, 'logs', 'update.log');
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };
const KOF = require('./kofia.js'), KMAP = require('./kofia-map.js');

// 라인업은 lineup.json 에서 읽는다(펀드 추가/삭제는 그 파일만 수정)
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'lineup.json'), 'utf8'));
const ITEMS = CFG.라인업.flatMap(f => f.종목);
// 협회에서 찾는 비TDF 펀드: 표준코드가 있거나 대응표(kofia-map.json)에 있거나 검색어(금투협검색어, 예전 이름 한투검색어)가 있는 것
const EXTRA = ITEMS.filter(i => !i.FunETF코드 && (i.표준코드 || i.금투협검색어 || i.한투검색어)).map(i => [i.코드, i.금투협검색어 || i.한투검색어 || '', i.표준코드 || '']);
const MAPF = path.join(ROOT, 'kofia-map.json');   // 화면 코드(예전 한투 코드) → 협회 표준코드·이름·운용사·위험등급·설정일·설정액·총보수
const FUNETF = ITEMS.filter(i => i.FunETF코드).map(i => ({ key: i.코드, fundCd: i.FunETF코드, term: String(i.기간), base: i.기준, co: i.운용사, fee: i.총보수, risk: i.위험등급, setup: i.설정일, aum: i.설정액억, name: i.정식명 }));
const HCACHE = path.join(ROOT, 'holdings.json');   // 보유종목(한투에서 마지막으로 받은 값, 2026-11-25). 협회에는 보유종목 공시가 없어 이 값을 그대로 쓴다
const HISTF = path.join(ROOT, 'history.json');   // 클래스 출시 이전 구간(FunETF 종류A 기준가, 새로 받을 땐 협회 공시) 캐시: 과거는 바뀌지 않으므로 한 번만 받음
const loadMlCache = () => { const c = readJson(path.join(ROOT, 'metlife-cache.json'), null); if (!c) return null; return { eras: c._eras || [], comp: c._comp || {}, funds: Object.entries(c).filter(([k]) => k[0] !== '_').map(([code, e]) => ({ code, name: e.n, group: require('./metlife.js').group(e.n), flags: e.fl || [], d: e.d, v: e.v })) }; };
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };

const log = m => { const s = `[${new Date().toISOString()}] ${m}`; console.log(s); try { fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.appendFileSync(LOG, s + '\n'); } catch (e) {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function retry(fn, n = 4) { let e; for (let i = 0; i < n; i++) { try { return await fn(); } catch (x) { e = x; await sleep(1500 * (i + 1)); } } throw e; }

// 기준가 보관(navstore.json): 펀드별 수정기준가 시계열(~2026-12-04는 한투 차트·목록에서 받은 값). 그 뒤는 협회 「전일대비 등락」을 더해 잇는다(kofia.js chain).
const NSTORE = path.join(ROOT, 'navstore.json');
function loadStore() {
  const j = readJson(NSTORE, null); if (j) return j;
  try {   // 처음에는 마지막으로 성공한 대시보드(docs/index.html)의 그래프 값으로 만든다
    const h = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
    const axis = h.match(/const AXIS="([^"]+)"/)[1].split(' '), noff = JSON.parse(h.match(/const NOFF=(\{[^;]*?\});/)[1]);
    const i = h.indexOf('const NAVS={'), body = h.slice(i, h.indexOf('\n};', i)), s = {};
    for (const m of body.matchAll(/"([^"]+)":"([^"]*)"/g)) if (!m[1].includes(':')) s[m[1]] = [noff[m[1]] || 0, m[2]];
    log('기준가 보관 파일을 대시보드에서 만듦: ' + Object.keys(s).length + '개, ~' + axis[axis.length - 1]);
    return { axis, s };
  } catch (e) { log('WARN 기준가 보관 파일 없음 ' + e.message); return { axis: [], s: {} }; }
}
function storeGet(st, p) {
  const e = st.s[p]; if (!e) return null; const d = [], c = [];
  e[1].split(',').forEach((x, i) => { if (x !== '' && st.axis[e[0] + i]) { d.push(st.axis[e[0] + i]); c.push(+x); } });
  return d.length ? { d, c, b: [] } : null;
}
function storeSave(S) {
  const ax = [...new Set(Object.values(S).flatMap(s => s.d))].sort(), at = new Map(ax.map((d, i) => [d, i])), s = {};
  for (const p in S) { const m = new Map(S[p].d.map((d, i) => [d, S[p].c[i]])), o = at.get(S[p].d[0]);
    s[p] = [o, ax.slice(o).map(d => m.has(d) && m.get(d) != null && !isNaN(m.get(d)) ? String(Math.round(m.get(d) * 10) / 10) : '').join(',')]; }
  fs.writeFileSync(NSTORE, JSON.stringify({ axis: ax, s }));
}
// 경제 지표(같은 계정의 claude_drive 저장소가 매일 수집): 리포트의 시장 배경 설명에 사용. 실패해도 갱신은 계속
async function indicators(keys) {
  const base = 'https://raw.githubusercontent.com/rkrjrl-ctrl/claude_drive/main/data/';
  const txt = async f => retry(async () => { const r = await fetch(base + f, { headers: UA }); if (!r.ok) throw new Error(f + ' ' + r.status); return r.text(); }, 3);
  const ok = v => v != null && v !== '' && !isNaN(+v);
  const out = {};
  for (const k of keys) { out[k] = new Map(); let t = ''; try { t = await txt('long_term/' + k + '.csv'); } catch (e) { continue; }   // 저장소에 없는 지표(야후에서만 받는 것)는 건너뜀
    for (const l of t.split('\n').slice(1)) { const [d, v] = l.trim().split(','); if (d && ok(v)) out[k].set(d.replace(/-/g, ''), +v); } }
  // 저장소의 일별 수집분(history.csv)은 '수집한 날짜'로 찍혀 있어 수집 시각에 따라 전날 값이 들어간다.
  // 그래서 최근 구간은 실제 거래일 기준인 야후 일별 종가로 덮어쓰고, 야후에 없는 지표(한국 금리 등)나 야후 조회 실패 때만 history.csv를 쓴다.
  const YT = { kospi: '^KS11', sp500: '^GSPC', nasdaq: '^IXIC', usdkrw: 'KRW=X', us_10y: '^TNX', gold: 'GC=F', stoxx50: '^STOXX50E', nikkei: '^N225', shanghai: '000001.SS', hsi: '^HSI', nifty: '^NSEI', vix: '^VIX',
    // 리포트의 지역·업종·스타일 분석용(ETF는 분배금 반영 수정주가)
    ashr: 'ASHR', eem: 'EEM', ndx: '^NDX', sox: '^SOX', rut: '^RUT', iwf: 'IWF', iwd: 'IWD', ksemi: '091160.KS', kosdaq: '^KQ11' };
  const yahoo = async t => { const r = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(t) + '?range=10y&interval=1d', { headers: UA }); if (!r.ok) throw new Error('yahoo ' + t + ' ' + r.status); const res = (await r.json()).chart.result[0], ts = res.timestamp, cl = (res.indicators.adjclose && res.indicators.adjclose[0] && res.indicators.adjclose[0].adjclose) || res.indicators.quote[0].close, off = res.meta.gmtoffset || 0, m = new Map(); ts.forEach((x, i) => { if (cl[i] != null) m.set(new Date((x + off) * 1000).toISOString().slice(0, 10).replace(/-/g, ''), cl[i]); }); if (m.size < 200) throw new Error('yahoo ' + t + ' 자료 부족'); return m; };
  const done = new Set();
  for (const k of keys) if (YT[k]) { try { const m = await retry(() => yahoo(YT[k]), 2), d0 = [...m.keys()].sort()[0]; for (const d of [...out[k].keys()]) if (d >= d0) out[k].delete(d); for (const [d, v] of m) out[k].set(d, v); done.add(k); await sleep(200); } catch (e) { log('WARN 지표 ' + k + ' 실제 거래일 자료 조회 실패(' + e.message + '), 저장소 수집분 사용'); } }
  const h = (await txt('history.csv')).split('\n').map(l => l.trim().split(',')), head = h[0];
  for (const row of h.slice(1)) for (const k of keys) { if (done.has(k)) continue; const i = head.indexOf(k); if (i > 0 && row[0] && ok(row[i])) out[k].set(row[0].replace(/-/g, ''), +row[i]); }
  log('지표: 실제 거래일 기준 ' + done.size + '개, 저장소 수집분 ' + (keys.length - done.size) + '개');
  return out;
}
const r2 = x => (x === '' || x == null || isNaN(x)) ? null : Math.round(x * 100) / 100;
// n개월 전 같은 날짜(휴일이면 다음 영업일)
const cutoff = (end, p) => { const dt = new Date(Date.UTC(+end.slice(0, 4), +end.slice(4, 6) - 1 - p, +end.slice(6, 8))); return dt.toISOString().slice(0, 10).replace(/-/g, ''); };
function periodRet(axis, vals, end, p) { const c = cutoff(end, p); let s = axis.findIndex(d => d >= c); if (s < 0) return null; if (vals[s] == null) return null; const e = axis.indexOf(end); if (e < 0 || vals[e] == null) return null; return (vals[e] / vals[s] - 1) * 100; }

async function histNav(code, fundCd) {
  const h = readJson(HISTF, {});
  if (h[fundCd] && h[fundCd].length > 100) return h[fundCd];
  const nav = await funetfNav({ fundCd, term: 'A' }); await sleep(3000);
  h[fundCd] = nav; fs.writeFileSync(HISTF, JSON.stringify(h)); log('과거이력 저장 ' + code + ' ' + fundCd + ' ' + nav[0][0] + '~');
  return nav;
}
// 분배금 반영 기준가(수정기준가) 시계열. 2026-11-24부터 FunETF가 GitHub 서버를 403으로 막아 금융투자협회 공시(dis.kofia.or.kr)로 바꿈.
// 협회 기준가 조회의 tmpV3(전일대비)는 수정기준가의 하루 변화폭이라, 저장해 둔 마지막 수정기준가에 더해 이어 붙인다(2026-11-24 확인: 6개 펀드 FunETF 수정기준가와 0.05% 안쪽, 1개는 2017년 차이로 0.5%).
// funetf-nav.json: FunETF에서 받아 둔 수정기준가(~2026-11-23) + 그 뒤 협회로 이은 값. 과거는 바뀌지 않으므로 마지막 날부터만 받는다.
const FNAVF = path.join(ROOT, 'funetf-nav.json');
async function kofiaStdPrc(fundCd, from, to) {
  const body = `<?xml version="1.0" encoding="utf-8"?><message><proframeHeader><pfmAppName>FS-DIS2</pfmAppName><pfmSvcName>DISFundStdPrcStutSO</pfmSvcName><pfmFnName>select</pfmFnName></proframeHeader><systemHeader></systemHeader><DISCondFuncDTO><tmpV30>${from}</tmpV30><tmpV31>${to}</tmpV31><tmpV10>0</tmpV10><tmpV12>${fundCd}</tmpV12></DISCondFuncDTO></message>`;
  const x = await retry(async () => { const r = await fetch('https://dis.kofia.or.kr/proframeWeb/XMLSERVICES/', { method: 'POST', headers: { ...UA, 'Content-Type': 'text/xml' }, body, signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error('kofia ' + r.status); return r.text(); });
  const rows = [...x.matchAll(/<tmpV1>(\d{8})<\/tmpV1>\s*<tmpV2>([-\d.]+)<\/tmpV2>\s*<tmpV3>([-\d.]+)<\/tmpV3>/g)].map(m => [m[1], +m[2], +m[3]]);
  if (!rows.length) throw new Error('kofia empty ' + fundCd);
  return rows.sort((a, b) => a[0].localeCompare(b[0]));
}
async function funetfNav(f) {
  const all = readJson(FNAVF, {}), old = all[f.fundCd] || [];
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');
  const last = old.length ? old[old.length - 1] : null;
  const rows = KOF.final(await kofiaStdPrc(f.fundCd, last ? last[0] : '19900101', today));
  const out = old.slice(); let u;
  if (last) { u = last[1]; const a = rows.find(r => r[0] === last[0]); if (!a) throw new Error('kofia 기준일 없음 ' + f.fundCd + ' ' + last[0]); }
  else { u = rows[0][1]; out.push([rows[0][0], u]); }
  for (const [d, , dv] of rows) { if (d <= out[out.length - 1][0]) continue; u = Math.round((u + dv) * 1e6) / 1e6; if (!(u > 0)) throw new Error('kofia 이상값 ' + f.fundCd + ' ' + d); out.push([d, u]); }
  if (out.length > old.length) { all[f.fundCd] = out; fs.writeFileSync(FNAVF, JSON.stringify(all)); }
  return out;
}

async function main() {
  const t0 = Date.now();
  if (process.argv.includes('--if-stale')) { try { const l = JSON.parse(fs.readFileSync(path.join(ROOT, 'last-run.json'), 'utf8')); if (Date.now() - l.ts < 90 * 60e3) { log('90분 안에 갱신되어 건너뜀'); return; } } catch (e) {} }
  // 1) 대응표(kofia-map.json)와 협회 접속 확인. 협회에 닿지 않으면(깃허브 서버 등) 보관 값으로만 페이지를 만든다
  const map = readJson(MAPF, {}), today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');
  const saveMap = () => fs.writeFileSync(MAPF, JSON.stringify(map, null, 1) + '\n');
  const KOK = await KOF.search('KB온국민TDF2020').then(l => l.length > 0).catch(e => { log('WARN 협회 접속 안 됨(' + e.message + '): 보관 기준가로만 만듦'); return false; });
  // 1-1) 라인업 일반 펀드 중 대응표에 없는 것: 표준코드 또는 「금투협검색어 + 클래스」로 찾아 더한다
  for (const [c, term, std] of EXTRA) {
    if (map[c] && (!std || map[c].std === std)) continue;
    if (!KOK) throw new Error('라인업 펀드 ' + c + '가 대응표에 없음(협회 접속 안 됨)');
    const it = ITEMS.find(i => i.코드 === c), list = term ? await KOF.search(term) : [];
    let hit = std ? list.filter(x => x.std === std) : list.filter(x => !KOF.isOp(x.name) && !/퇴직/.test(x.name) && it.클래스 && KOF.key(x.name).split('|')[2] === KOF.key('신탁' + it.클래스).split('|')[2]);
    if (std && !hit.length) hit = [{ std, name: it.정식명 || it.짧은이름 || c, setup: it.설정일 || '' }];
    if (hit.length !== 1) throw new Error('라인업 펀드 ' + c + ' 협회에서 하나로 찾지 못함(검색어 「' + term + '」 클래스 「' + (it.클래스 || '') + '」, 후보: ' + list.filter(x => !KOF.isOp(x.name)).slice(0, 15).map(x => x.std + ' ' + x.name).join(' / ') + ') → lineup.json에 표준코드를 적으세요');
    const h = hit[0], [core, hd] = KOF.key(h.name).split('|'), op = list.find(x => !/모투자신탁/.test(x.name) && KOF.key(x.name) === core + '|' + hd + '|');
    map[c] = { std: h.std, op: op ? op.std : null, 이름: it.정식명 || h.name, 협회이름: h.name, 운용사: it.운용사 || '', 위험등급: it.위험등급 || '', 설정일: h.setup, 설정액억: null, 총보수: it.총보수 == null ? null : it.총보수, 자료: '협회 검색 ' + today };
    log('라인업 펀드 대응표에 더함 ' + c + ' ' + h.std + ' ' + h.name); saveMap();
  }
  // 1-2) TDF 목록: 대응표의 TDF(2026-12-04 한투 연금저축 판매 목록 102개) + 협회 「TDF」 검색에서 같은 상품군·같은 클래스로 대응표를 만든 뒤(_기준일) 새로 설정된 빈티지.
  //      그 전부터 있었는데 한투가 팔지 않던 24개(삼성 2055 등)는 넣지 않는다(목록이 한투 판과 같도록). 운용이 끝난(검색에 없는) 펀드는 뺀다
  let tdfIds = Object.keys(map).filter(k => map[k].빈티지);
  if (KOK) {
    try {
      const list = await KOF.search('TDF'), live = new Set(list.map(x => x.std)), has = new Set(Object.values(map).map(v => v.std));
      const fam = n => KOF.key(n, true).replace(/20[2-7][05]/, 'YYYY');
      const fams = new Map(tdfIds.map(k => [fam(map[k].협회이름), k]));
      for (const x of list) {
        if (has.has(x.std) || KOF.isOp(x.name) || /퇴직/.test(x.name) || !(x.setup >= (map._기준일 || '20261207'))) continue;
        const y = (x.name.match(/20[2-7][05]/) || [])[0], sib = y && fams.get(fam(x.name)); if (!sib) continue;
        const near = tdfIds.filter(k => map[k].상품군 === map[sib].상품군).sort((a, b) => Math.abs(map[a].빈티지 - y) - Math.abs(map[b].빈티지 - y))[0];
        const [core, hd] = KOF.key(x.name).split('|'), op = list.find(z => !/모투자신탁/.test(z.name) && KOF.key(z.name) === core + '|' + hd + '|');
        map[x.std] = { std: x.std, op: op ? op.std : null, 이름: x.name, 협회이름: x.name, 운용사: map[sib].운용사, 운용사코드: x.co, 위험등급: map[near].위험등급, 설정일: x.setup, 설정액억: null, 총보수: map[near].총보수, 빈티지: +y, 상품군: map[sib].상품군, 자료: '협회 검색으로 새로 찾음 ' + today + '(위험등급은 같은 상품군 ' + map[near].빈티지 + ' 값)' };
        log('새 TDF 빈티지 더함 ' + x.std + ' ' + x.name); has.add(x.std); tdfIds.push(x.std);
      }
      const gone = tdfIds.filter(k => !live.has(map[k].std));
      if (gone.length > 10) log('WARN TDF 검색에 없는 펀드가 많아(' + gone.length + '개) 빼지 않음');
      else if (gone.length) { log('운용이 끝나 뺌: ' + gone.map(k => k + ' ' + map[k].이름).join(', ')); for (const k of gone) map[k].운용끝 = today; }
      saveMap();
    } catch (e) { log('WARN 협회 TDF 검색 ' + e.message + ', 대응표 목록 사용'); }
  }
  tdfIds = tdfIds.filter(k => !map[k].운용끝);
  if (tdfIds.length < 80) throw new Error('TDF 목록이 너무 적음: ' + tdfIds.length);
  // 1-3) 총보수(협회 보수비용비교, 월말 기준)는 달마다, 설정액(운용·모 클래스 설정원본)은 주마다 다시 받는다. 못 받으면 대응표의 값을 쓴다
  const ids = [...tdfIds, ...EXTRA.map(e => e[0])];
  if (KOK) {
    try {
      const lastWk = (y, m) => { const d = new Date(Date.UTC(y, m + 1, 0)); while (d.getUTCDay() % 6 === 0) d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10).replace(/-/g, ''); };
      const t = new Date(Date.now() + 9 * 3600e3), probe = map[ids[0]];
      let fm = null; for (const k of [1, 2]) { const d = lastWk(t.getUTCFullYear(), t.getUTCMonth() - k); if (Object.keys(await KOF.fees(KMAP.termOf(probe.협회이름), d)).length) { fm = d; break; } }
      if (fm && map._보수기준 !== fm) {
        const terms = [...new Set(ids.map(k => KMAP.termOf(map[k].협회이름)))]; let n = 0;
        for (const term of terms) { try { const f = await KOF.fees(term, fm); for (const k of ids) if (f[map[k].std] != null) { map[k].총보수 = r2(f[map[k].std]); n++; } } catch (e) { log('WARN 보수 ' + term + ' ' + e.message); } }
        map._보수기준 = fm; saveMap(); log(`총보수 갱신 ${n}개(협회 ${fm} 기준)`);
      }
    } catch (e) { log('WARN 총보수 갱신 ' + e.message + ', 저장값 사용'); }
    if (!map._설정액기준 || (Date.now() - Date.parse(map._설정액기준.replace(/(\d{4})(\d\d)(\d\d)/, '$1-$2-$3'))) > 6 * 864e5) {
      let n = 0; const from = new Date(Date.now() + 9 * 3600e3 - 14 * 864e5).toISOString().slice(0, 10).replace(/-/g, '');
      for (const k of ids) { if (!map[k].op) continue; try { const r = await KOF.stdPrc(map[k].op, from, today); if (r.length && r[r.length - 1][3] > 0) { map[k].설정액억 = Math.round(r[r.length - 1][3] / 100); n++; } } catch (e) { log('WARN 설정액 ' + k + ' ' + e.message); } }
      map._설정액기준 = today; saveMap(); log(`설정액 갱신 ${n}개`);
    }
  }
  // 2) 가격 시계열: 보관 수정기준가 + 협회 「전일대비 등락」을 더해 잇는다. 보관 값이 없는 새 펀드는 설정일부터 받는다
  const S = {};
  { const st = loadStore(); let added = 0, fail = 0;
    for (const p of ids) {
      const s = storeGet(st, p), e = map[p];
      if (KOK) try {
        if (s) { const last = s.d[s.d.length - 1], rows0 = (+today - +last > 30000) ? await KOF.stdPrcAll(e.std, last, today) : await KOF.stdPrc(e.std, last, today), rows = KOF.final(rows0);
          for (const [d, u] of KOF.chain(s.c[s.c.length - 1], rows.filter(r => r[0] > last))) { s.d.push(d); s.c.push(u); added++; } }
        else { const rows = KOF.final(await KOF.stdPrcAll(e.std, e.설정일 || '19900101', today)); if (rows.length < 2) throw new Error('기준가 없음');
          const c = [[rows[0][0], rows[0][1]], ...KOF.chain(rows[0][1], rows.slice(1))]; S[p] = { d: c.map(x => x[0]), c: c.map(x => x[1]), b: [] }; added += c.length; log('새 펀드 기준가 ' + p + ' ' + c[0][0] + '~'); }
      } catch (x) { fail++; log('WARN 협회 기준가 ' + p + ' ' + x.message + (s ? ', 보관 값 사용' : '')); }
      if (s) S[p] = s;
    }
    log(`협회 기준가 ${added}건 이어 붙임, 실패 ${fail}개`);
    storeSave(S); }
  const lost = EXTRA.map(e => e[0]).filter(c => !S[c]); if (lost.length) throw new Error('라인업 펀드 시계열 실패: ' + lost.join(','));
  // 기준일: TDF의 90% 이상이 값을 가진 가장 최근 날(저녁에는 일부 펀드만 그날 값이 먼저 올라오기도 함)
  const lastOf = p => S[p] && S[p].d[S[p].d.length - 1];
  const END = [...new Set(tdfIds.map(lastOf).filter(Boolean))].sort().reverse().find(d => tdfIds.filter(p => S[p] && S[p].d.includes(d)).length >= tdfIds.length * 0.9);
  if (!END) throw new Error('기준일을 정하지 못함');
  // 기준일보다 2주 넘게 값이 멈춘 TDF는 뺀다(운용 끝·협회 누락)
  const cut14 = new Date(Date.UTC(+END.slice(0, 4), +END.slice(4, 6) - 1, +END.slice(6, 8) - 14)).toISOString().slice(0, 10).replace(/-/g, '');
  const stale = tdfIds.filter(p => !S[p] || lastOf(p) < cut14); if (stale.length) log('WARN 값이 멈춰 뺀 TDF: ' + stale.join(','));
  const okIds = ids.filter(p => S[p] && !stale.includes(p)); if (okIds.length < ids.length - 5) throw new Error('시계열 실패가 많음: ' + (ids.length - okIds.length));
  log(`TDF ${tdfIds.length - stale.length}개, 기준일 ${END}`);
  const NAVH = {};
  for (const i of ITEMS) if (i.과거FunETF코드 && okIds.includes(i.코드)) NAVH[i.코드] = await histNav(i.코드, i.과거FunETF코드);
  const NAVF = {};
  // 협회 조회가 막히면(2026-11-27 전산 점검 등) 저장해 둔 기준가로 이어 간다: 두 펀드 때문에 갱신 전체가 멈추지 않게
  for (const f of FUNETF) { try { if (!KOK) throw new Error('협회 접속 안 됨'); NAVF[f.key] = await funetfNav(f); } catch (e) {
    const saved = readJson(FNAVF, {})[f.fundCd];
    if (saved && saved.length) { NAVF[f.key] = saved; log('WARN funetf ' + f.key + ' ' + e.message + ', 저장값(~' + saved[saved.length - 1][0] + ') 사용'); }
    else log('WARN funetf ' + f.key + ' ' + e.message); } }
  let ML = null;
  try { ML = await require('./metlife.js')({ cacheFile: path.join(ROOT, 'metlife-cache.json'), log, retry, sleep, today: new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '') }); }
  catch (e) { log('WARN 메트라이프 ' + e.message); ML = loadMlCache(); if (!ML) throw e; log('WARN 메트라이프 캐시로 진행'); }
  const PENS = await require('./pension.js')({ file: path.join(ROOT, 'pension.json'), log });
  const LAWW = await require('./lawwatch.js')({ file: path.join(ROOT, 'lawwatch.json'), log });
  // 메트라이프는 평일마다 값을 싣기 때문에 공휴일(예: 임시공휴일)이 섞인다. 공모펀드 거래일 범위 안에서는 공모펀드가 있는 날만 축에 둔다.
  const realD = new Set([...okIds.flatMap(p => S[p].d), ...Object.values(NAVF).flatMap(n => n.map(x => x[0])), ...Object.values(NAVH).flatMap(n => n.map(x => x[0]))]);
  const realMin = [...realD].sort()[0];
  const axis = [...new Set([...ML.funds.flatMap(f => f.d).filter(d => d < realMin || realD.has(d)), ...okIds.flatMap(p => S[p].d), ...Object.values(NAVF).flatMap(n => n.map(x => x[0])), ...Object.values(NAVH).flatMap(n => n.map(x => x[0]))])].filter(d => d <= END).sort();
  if (axis[axis.length - 1] !== END) throw new Error('기준일 데이터가 시계열에 없음 ' + END);
  const V = {}, F = {}, NOFF = {};
  const packV = (k, arr, fmt) => { const i0 = arr.findIndex(x => x != null); NOFF[k] = i0 < 0 ? 0 : i0; V[k] = arr.slice(NOFF[k]).map(x => x == null ? '' : fmt(x)).join(','); };
  for (const p of okIds) {
    const s = S[p], m = new Map(); s.d.forEach((d, i) => { const v = parseFloat(s.c[i] || s.b[i]); if (!isNaN(v)) m.set(d, v); });
    const first = s.d[0]; let last = null;
    const arr = axis.map(d => { if (d < first) return null; if (m.has(d)) last = m.get(d); return last; });
    if (NAVH[p]) {   // 클래스 출시 이전: 종류A 기준가를 첫 거래일 값에 맞춰 이어 붙임
      const hm = new Map(NAVH[p]); let i0 = arr.findIndex(x => x != null);
      while (i0 + 1 < arr.length && arr[i0 + 1] === arr[i0] && hm.has(axis[i0 + 1])) i0++;   // 출시 직후 기준가 1000이 한동안 그대로인 구간은 건너뛰고 변동 직전 날에 접합
      const hv = hm.get(axis[i0]);
      if (!hv) throw new Error('접합일 과거이력 없음 ' + p + ' ' + axis[i0]);
      const k = arr[i0] / hv; let hl = null; const hf = NAVH[p][0][0];
      for (let i = 0; i < i0; i++) { const d = axis[i]; if (d < hf) continue; if (hm.has(d)) hl = hm.get(d); if (hl != null) arr[i] = hl * k; }
    }
    F[p] = arr; packV(p, arr, x => String(Math.round(x * 10) / 10));
  }
  // 경제 지표를 같은 날짜 축에 맞춰 싣는다(I:usdkrw 등, 값이 없는 날은 직전 값)
  try {
    const IND = await indicators(['usdkrw', 'sp500', 'nasdaq', 'kospi', 'us_10y', 'kr_10y', 'gold', 'stoxx50', 'nikkei', 'shanghai', 'hsi', 'nifty', 'vix', 'ashr', 'eem', 'ndx', 'sox', 'rut', 'iwf', 'iwd', 'ksemi', 'kosdaq']);
    for (const k in IND) { const e = [...IND[k]].sort((a, b) => a[0].localeCompare(b[0])); let j = 0, last = null; if (e.length < 100) continue;
      packV('I:' + k, axis.map(d => { while (j < e.length && e[j][0] <= d) last = e[j++][1]; return last; }), x => String(Math.round(x * 1000) / 1000)); }
  } catch (e) { log('WARN 경제 지표 ' + e.message); }
  // 3) 행
  // 수익률(1·3·6개월, 1·3년)은 그래프와 같은 수정기준가 시계열로 계산(n개월 전 같은 날, 휴일이면 다음 영업일)
  const rowOf = p => { const e = map[p]; return [p, e.이름, e.운용사, e.총보수, ...[1, 3, 6, 12, 36].map(m => { const x = periodRet(axis, F[p], END, m); return x == null ? null : r2(x); }), e.위험등급, e.설정일, e.설정액억]; };
  const R_TDF = tdfIds.filter(p => F[p]).map(p => [...rowOf(p), map[p].빈티지, map[p].상품군]);
  R_TDF.sort((a, b) => a[12] - b[12] || a[2].localeCompare(b[2]) || a[13].localeCompare(b[13]));
  const R_EXTRA = EXTRA.map(e => e[0]).filter(p => F[p]).map(rowOf);
  // 4) FunETF 2개
  for (const f of FUNETF) {
    try {
      const nav = NAVF[f.key]; if (!nav) continue; const m = new Map(nav);
      let base; if (f.base === 'first') { base = nav.find(x => x[0] >= axis[0]); base = base && base[1]; } else base = 10;
      let last = null; const first = nav[0][0];
      const arr = axis.map(d => { if (d < first) return null; if (m.has(d)) last = m.get(d); return last == null ? null : Math.round((f.base === 'first' ? 100 * last / base : last / 10) * 100) / 100; });
      F[f.key] = arr; packV(f.key, arr, x => String(x));
      const rr = p => { const x = periodRet(axis, arr, END, p); return x == null ? null : r2(x); };
      R_EXTRA.push([f.key, f.name, f.co, f.fee, rr(1), rr(3), rr(6), rr(12), rr(36), f.risk, f.setup, f.aum]);
    } catch (e) { log('WARN funetf ' + f.key + ' ' + e.message); }
  }
  const R_VAR = [];
  for (const f of ML.funds) {
    const m = new Map(f.d.map((d, i) => [d, f.v[i]])); let last = null; const first = f.d[0];
    const arr = axis.map(d => { if (d < first) return null; if (m.has(d)) last = m.get(d); return last; });
    packV('M:' + f.code, arr, x => String(Math.round(x * 10) / 10)); R_VAR.push(['M:' + f.code, f.name, f.group, first, f.flags.join(',')]);
  }
  // 5) 보유종목: 협회에는 보유종목 공시가 없어 한투에서 마지막으로 받은 값(holdings.json, 2026-11-25)을 쓴다
  const HOLD_AUTO = {}, hc = readJson(HCACHE, {});
  for (const [c] of EXTRA) if (hc[c] && hc[c].hold.length) HOLD_AUTO[c] = hc[c].hold;
  // 5-2) TDF 구성·위험 지표: 협회 조회로 바꾸지 못해 한투에서 마지막으로 받은 값(tdfinfo.json)을 쓴다
  const tc = readJson(path.join(ROOT, 'tdfinfo.json'), {}), TINFO = {};
  for (const r of R_TDF) if (tc[r[0]]) TINFO[r[0]] = tc[r[0]];
  const have = new Set([...R_TDF, ...R_EXTRA].map(r => r[0]));
  const miss = ITEMS.map(i => i.코드).filter(c => !have.has(c)); if (miss.length) throw new Error('라인업 코드를 찾지 못함(코드/검색어 확인): ' + miss.join(','));
  // 6) 수익률을 그래프와 같은 시계열로 계산하므로 예전 「공식 수치와 그래프 비교」는 하지 않는다. 대신 값이 비었는지 본다
  const bad = R_TDF.filter(r => r[7] == null && r[10] < String(+END - 10000)).length, cnt = R_TDF.length;
  if (bad > 5) throw new Error('1년 수익률이 빈 TDF가 많음: ' + bad);
  // 7) 페이지 생성
  const asof = `${END.slice(0, 4)}-${END.slice(4, 6)}-${END.slice(6, 8)}`;
  const kst = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
  const LINEUP = CFG.라인업.map(f => ({ g: f.묶음, type: f.유형, name: f.펀드명, feat: f.특징, etc: f.비고, codes: f.종목.map(i => i.코드) }));
  const LB = Object.fromEntries(ITEMS.filter(i => i.짧은이름).map(i => [i.코드, i.짧은이름]));
  const NOTE = Object.fromEntries(ITEMS.filter(i => i.메모 || i.과거FunETF코드).map(i => [i.코드, [i.메모, i.과거FunETF코드 && '판매 클래스 출시 이전 구간(설정일~)은 FunETF 일반 클래스(종류A) 기준가를 접합일 값에 맞춰 이어 붙인 것으로, 클래스 간 보수 차이만큼 오차가 있을 수 있음.'].filter(Boolean).join(' ')]));
  const HOLD_STATIC = Object.fromEntries(ITEMS.filter(i => i.보유종목).map(i => [i.코드, i.보유종목]));
  const data = `const LINEUP=${JSON.stringify(LINEUP)};
const LB=${JSON.stringify(LB)};
const NOTE=${JSON.stringify(NOTE)};
const HOLD_STATIC=${JSON.stringify(HOLD_STATIC)};
const AXIS="${axis.join(' ')}";\nconst R_TDF=[\n${R_TDF.map(r => JSON.stringify(r)).join(',\n')}\n];\nconst R_EXTRA=[\n${R_EXTRA.map(r => JSON.stringify(r)).join(',\n')}\n];\nconst ERAS=${JSON.stringify(ML.eras)};
const R_VAR=[\n${R_VAR.map(r => JSON.stringify(r)).join(',\n')}\n];\nconst NOFF=${JSON.stringify(NOFF)};\nconst HOLD_AUTO=${JSON.stringify(HOLD_AUTO)};\nconst TINFO=${JSON.stringify(TINFO)};\nconst TNOTE=${JSON.stringify(readJson(path.join(ROOT, 'tdf-notes.json'), {}))};\nconst VINFO=${JSON.stringify(Object.fromEntries(Object.entries(ML.comp || {}).map(([c, v]) => ['M:' + c, v])))};\nconst PEN=${JSON.stringify(PENS)};
const LAWW=${JSON.stringify(LAWW)};\nconst VNOTE=${JSON.stringify(readJson(path.join(ROOT, 'metlife-notes.json'), {}))};\nconst NAVS={\n${Object.keys(V).map(k => JSON.stringify(k) + ':' + JSON.stringify(V[k])).join(',\n')}\n};`;
  const html = fs.readFileSync(path.join(ROOT, 'tpl.html'), 'utf8').replace('/*@@DATA@@*/', () => data).replace(/@@ASOF@@/g, asof).replace('@@UPDATED@@', kst + ' (KST)');
  if (html.length < 200000) throw new Error('생성된 HTML이 비정상적으로 작음');
  let saved = 0;
  for (const dir of OUT_DIRS) {
    try { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, OUT_NAME), tmp = f + '.tmp'; fs.writeFileSync(tmp, html); fs.renameSync(tmp, f); saved++; log('저장 ' + f); }
    catch (e) { log('WARN 저장 실패 ' + dir + ' ' + e.message); }
  }
  if (!saved) throw new Error('저장 실패');
  fs.writeFileSync(path.join(ROOT, 'last-run.json'), JSON.stringify({ ts: Date.now(), end: END, updated: kst, tdf: R_TDF.length, days: axis.length, bad, cnt }));
  log(`완료 ${Math.round((Date.now() - t0) / 1000)}초, ${(html.length / 1024).toFixed(0)}KB`);
}
main().catch(e => { log('ERROR ' + e.message); process.exit(1); });
