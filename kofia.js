'use strict';
// 금융투자협회 전자공시(dis.kofia.or.kr) 조회 모음. 2026-12-07부터 한국투자증권 조회를 모두 이것으로 바꿈.
// 협회는 깃허브 서버 접속을 끊어(2026-11-27~) 이 파일은 이 PC(local_update.cmd)에서 돈다. 요청 사이에 쉬고, 하루 두 번만 돈다.
// 쓰는 서비스(서비스 이름은 협회 메뉴 DISMenuSO·DISComOutputMetaSO 응답에서 찾음)
//   DISComFundSrchSO/search      펀드 이름 검색 → 표준코드·클래스 이름·설정일
//   DISFundStdPrcStutSO/select   기준가격변동추이(3년 이내) → 날짜·기준가·전일대비 등락(분배 반영)·설정원본(백만원)
//   DISFundFeeCmsSO/select       펀드별 보수비용비교(월말 기준) → 보수 합계(A)
const fs = require('fs');
const URL = 'https://dis.kofia.or.kr/proframeWeb/XMLSERVICES/';
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const GAP = 300;   // 요청 사이 쉬는 시간(ms)
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

async function call(svc, fn, dto, inner, tries = 4) {
  const body = `<?xml version="1.0" encoding="utf-8"?><message><proframeHeader><pfmAppName>FS-DIS2</pfmAppName><pfmSvcName>${svc}</pfmSvcName><pfmFnName>${fn}</pfmFnName></proframeHeader><systemHeader></systemHeader><${dto}>${inner}</${dto}></message>`;
  let e;
  for (let i = 0; i < tries; i++) {
    try {
      await sleep(GAP);
      const r = await fetch(URL, { method: 'POST', headers: { ...UA, 'Content-Type': 'text/xml' }, body: Buffer.from(body, 'utf8'), signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('협회 ' + svc + ' ' + r.status);
      const x = await r.text();
      if (/<pfmResponseType>E|MODULE ERROR/.test(x)) throw new Error('협회 ' + svc + ' 오류 응답');
      return x;
    } catch (x) { e = x; await sleep(1500 * (i + 1)); }
  }
  throw e;
}
const rowsOf = (x, tag) => [...x.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map(m => Object.fromEntries([...m[1].matchAll(/<(\w+)>([^<]*)<\/\1>/g)].map(a => [a[1], a[2].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')])));

// 펀드 이름 검색(운용 중인 것만). 이름은 띄어쓰기 없는 줄임 이름(koreanFundShtNm)에 부분 일치
async function search(term) {
  const x = await call('DISComFundSrchSO', 'search', 'DISComFundSrchListDTO', `<uFundNm>${esc(term)}</uFundNm><manageCompCd></manageCompCd><manageStt>2</manageStt><uTotCnt>1</uTotCnt>`);
  return rowsOf(x, 'list').map(r => ({ std: r.standardCd, co: r.manageCompCd, name: r.koreanFundShtNm || r.koreanFundNm, setup: r.trustEstDt }));
}
// 기준가(from~to, 3년 이내): [날짜, 기준가, 전일대비 등락, 설정원본(백만원)] 날짜순
async function stdPrc(std, from, to) {
  const x = await call('DISFundStdPrcStutSO', 'select', 'DISCondFuncDTO', `<tmpV30>${from}</tmpV30><tmpV31>${to}</tmpV31><tmpV10>0</tmpV10><tmpV12>${std}</tmpV12>`);
  return rowsOf(x, 'selectMeta').filter(r => /^\d{8}$/.test(r.tmpV1)).map(r => [r.tmpV1, +r.tmpV2, +r.tmpV3, +r.tmpV5]).sort((a, b) => a[0].localeCompare(b[0]));
}
// 설정일부터 끝까지(3년씩 끊어 받음)
async function stdPrcAll(std, from, to) {
  const D = s => new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8))), S = d => d.toISOString().slice(0, 10).replace(/-/g, '');
  const out = new Map(); let end = to;
  while (end >= from) {
    const e = D(end), s1 = S(new Date(Date.UTC(e.getUTCFullYear() - 3, e.getUTCMonth(), e.getUTCDate() + 1))), s = s1 > from ? s1 : from;
    const r = await stdPrc(std, s, end); for (const x of r) out.set(x[0], x);
    if (!r.length || s <= from) break;
    if (D(r[0][0]) - D(s) > 20 * 864e5) break;                      // 구간 시작보다 한참 뒤에 시작 = 설정일 도달
    end = S(new Date(D(s) - 864e5));
  }
  return [...out.values()].sort((a, b) => a[0].localeCompare(b[0]));
}
// 수정기준가 잇기: 「전일대비 등락」은 수정기준가(설정 때 1000에서 시작해 분배·결산을 되돌려 넣은 값)의 하루 변화폭이다.
// 2026-12-07 확인: 2026-09~12 108개 펀드 모두 보관 수정기준가(한투 CRCT_BSPR24)에 등락을 더한 값과 0.05% 안에서 맞음. 결산일(2025-07-28 KB TDF)에도 기준가는 -25원, 등락은 +0.81원.
// 그래서 보관한 마지막 수정기준가에 등락을 더해 잇는다(비율로 이으면 결산으로 기준가가 1000 근처로 내려간 펀드에서 틀린다).
function chain(u0, rows) { const out = []; let u = u0; for (const [d, , dv] of rows) { u = Math.round((u + dv) * 1e6) / 1e6; if (!(u > 0)) throw new Error('협회 수정기준가 이상 ' + d); out.push([d, u]); } return out; }
// 아직 덜 끝난 날 자르기: 그날 아침에는 기준가만 먼저 올라오고 「전일대비 등락」이 0으로 비어 있다(2026-12-07 10시 확인: 기준가 1276.9→1274.19인데 등락 0).
// 그 값을 이으면 하루 변화가 0으로 굳는다(2026-11-26 미래에셋 배당커버드콜이 이렇게 -198.95를 놓침). 등락이 0인데 기준가가 바뀐 날부터는 버리고 다음 실행에 다시 받는다.
function final(rows) { for (let i = 1; i < rows.length; i++) if (rows[i][2] === 0 && rows[i][1] !== rows[i - 1][1]) return rows.slice(0, i); return rows; }
// 보수(월말 기준). 기준일은 지난달 말일부터 거슬러 찾는다. 반환: 표준코드 → 보수 합계(A, %)
async function fees(term, monthEnd) {
  const x = await call('DISFundFeeCmsSO', 'select', 'DISCondFuncDTO', `<tmpV30>${monthEnd}</tmpV30><tmpV11></tmpV11><tmpV12>${esc(term)}</tmpV12><tmpV3></tmpV3><tmpV5></tmpV5><tmpV4></tmpV4>`);
  return Object.fromEntries(rowsOf(x, 'selectMeta').filter(r => r.tmpV15).map(r => [r.tmpV15, +r.tmpV9]));
}
// 이름 비교용 열쇠: 「상품 앞부분|신탁 뒤 클래스」. 띄어쓰기·밑줄·Class·종류를 지우고, 한글이 든 괄호(「(주식혼합-재간접형)」「[채권혼합]」「(연금저축)」)는 지우고,
// 한글 없는 괄호(「(C-Pe)」「(UH)」)는 괄호만 푼다. 한투는 「미래에셋」을 「미래」로, 「자투자신탁」을 「자신탁」으로 줄여 적기도 해서 앞부분만 견준다.
const clean = s => String(s).replace(/\s|_/g, '').replace(/종류형|종류|CLASS/gi, '').replace(/[(\[]([^)\]]*)[)\]]/g, (m, a) => /[가-힣]/.test(a) ? '' : a).toUpperCase();
const key = (n, strict) => {
  const s = clean(n).replace(/^미래(?!에셋)/, '미래에셋'), i = s.lastIndexOf('신탁'), core = s.split(/증권|혼합자산/)[0];
  let t = i >= 0 ? s.slice(i + 2) : s.slice(s.indexOf('증권') + 2);
  t = t.replace(/^제?\d+호?/, '');                                   // 「제1호」「1호」「 1」
  const h = /UH/.test(t) ? 'UH' : /^H|H$/.test(t) ? 'H' : '';       // 환헤지 표시는 클래스 앞뒤 어디든
  t = t.replace(/UH|^H|H$/g, ''); if (!strict) t = t.replace(/-/g, '');
  return core + '|' + h + '|' + t;
};
const isOp = n => /\((운용|모)\)\s*$/.test(n);   // 운용(모) 클래스: 펀드 전체 설정원본
module.exports = { call, search, stdPrc, stdPrcAll, chain, final, fees, key, isOp, sleep };
