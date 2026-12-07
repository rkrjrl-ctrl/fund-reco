'use strict';
// 한국투자증권 코드(PDNO, 화면 키) ↔ 금융투자협회 표준코드 대응표(kofia-map.json)를 만든다.
// 한 번만 돌리면 된다(2026-12-07 처음 만듦). 펀드 이름·운용사·위험등급·설정일·설정액·총보수의 처음 값은 마지막 한투 판 대시보드(docs/index.html)에서 가져온다.
// 실행: node kofia-map.js            (없는 것만 채움)
//       node kofia-map.js --redo     (전부 다시 찾음)
const fs = require('fs'), path = require('path'), K = require('./kofia.js');
const ROOT = __dirname, F = path.join(ROOT, 'kofia-map.json');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };

// 펀드 이름 → 검색어(상품 이름 앞부분)
const termOf = n => n.split(/증권|혼합자산|투자신탁/)[0];
// 검색 결과에서 같은 클래스 찾기: 괄호·띄어쓰기·밑줄을 뺀 이름이 같으면 맞음
async function find(name, term) {
  const want = K.key(name), list = await K.search(termOf(name).replace(/^미래(?!에셋)/, '미래에셋').replace(/&/g, '')).catch(() => []), more = term ? await K.search(term) : [];
  list.push(...more.filter(x => !list.some(y => y.std === x.std)));
  let hit = list.filter(x => !K.isOp(x.name) && K.key(x.name) === want);
  if (hit.length > 1) hit = hit.filter(x => K.key(x.name, true) === K.key(name, true));             // 「C-Pe」와 「Cpe(퇴직연금)」처럼 줄표만 다른 것
  if (hit.length > 1 && !/퇴직/.test(name)) hit = hit.filter(x => !/퇴직/.test(x.name));
  if (hit.length !== 1) return { err: (hit.length ? '여럿 ' : '없음 ') + name, list };
  const h = hit[0], [core, hd] = want.split('|');
  // 펀드 전체 설정액을 보려고 같은 펀드의 클래스 없는 본(「(운용)」「(모)」 또는 이름만 있는 것)을 찾는다. 모투자신탁(다른 펀드)은 뺀다
  const ops = list.filter(x => !/모투자신탁/.test(x.name) && K.key(x.name) === core + '|' + hd + '|').sort((a, b) => K.isOp(b.name) - K.isOp(a.name)), op = ops[0];
  return { std: h.std, kname: h.name, coCd: h.co, setup: h.setup, op: op ? op.std : null };
}
module.exports = { find, termOf };

if (require.main === module) (async () => {
  const map = readJson(F, {}), redo = process.argv.includes('--redo');
  const h = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
  const get = n => { const i = h.indexOf('const ' + n + '=['), j = h.indexOf('\n];', i); return JSON.parse(h.slice(i + n.length + 7, j + 2)); };
  const rows = [...get('R_TDF'), ...get('R_EXTRA')];
  const CFG = readJson(path.join(ROOT, 'lineup.json'), {}), items = CFG.라인업.flatMap(f => f.종목);
  const fail = [];
  for (const r of rows) {
    const it = items.find(i => i.코드 === r[0]);
    if (it && it.FunETF코드) continue;               // 협회 기준가로 따로 잇는 두 펀드
    if (map[r[0]] && !redo) continue;
    const f = await find(r[1], it && (it.금투협검색어 || it.한투검색어));
    if (f.err) { fail.push(f.err); console.log('못 찾음', r[0], f.err, f.list.slice(0, 40).map(x => x.name).join(' | ')); continue; }
    map[r[0]] = { std: f.std, op: f.op, 이름: r[1], 협회이름: f.kname, 운용사: r[2], 운용사코드: f.coCd, 위험등급: r[9], 설정일: r[10], 설정액억: r[11], 총보수: r[3], 빈티지: r[12] || null, 상품군: r[13] || null, 자료: '한투 마지막 값(2026-12-04)' };
    console.log(r[0], f.std, f.op || '-', f.kname);
    fs.writeFileSync(F, JSON.stringify(map, null, 1) + '\n');
  }
  console.log('대응표', Object.keys(map).length, '개, 못 찾음', fail.length);
})();
