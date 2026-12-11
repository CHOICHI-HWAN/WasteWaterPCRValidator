// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 치치박사&박박사
// Bio-Rad CFX(CFX Manager/Maestro)에서 "내보내기"한 CSV 읽기 — 구축 중.
// ※ 실제 Bio-Rad 파일로 확인하지 못했고, 알려진 열 이름(Quantification Cq Results / Amplification Results)에 맞춘 추정 구현이에요.
// 결과는 7500FAST 화면이 쓰는 것과 같은 모양(parseEds 결과)으로 만들어 같은 화면·보고서를 그대로 쓴다.
import { wellName, UNDET_CT } from './eds.js';

// 따옴표·쉼표·줄바꿈을 처리하는 아주 작은 CSV 파서 (BOM 제거)
export function parseCsv(text) {
  const s = String(text ?? '').replace(/^﻿/, '');
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((v) => String(v).trim() !== ''));
}

const numOrNull = (v) => { const s = String(v ?? '').trim(); if (s === '' || /^(n\/a|nan|undetermined|-)$/i.test(s)) return null; const x = Number(s); return Number.isFinite(x) ? x : null; };
const norm = (h) => String(h ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

// "A01"·"A1" → {row, col}
export function parseWell(w) {
  const m = /^([A-Pa-p])\s*0*(\d{1,2})$/.exec(String(w ?? '').trim());
  return m ? { row: m[1].toUpperCase().charCodeAt(0) - 65, col: Number(m[2]) - 1 } : null;
}

// 파일 하나가 어떤 종류인지: 'cq'(Cq 결과) | 'amp'(증폭 곡선) | null
export function classify(rows) {
  if (!rows.length) return null;
  const head = rows.slice(0, 3).map((r) => r.map(norm));
  for (const h of head) {
    if (h.includes('well') && h.includes('cq')) return 'cq';
    if (h.includes('cycle') && h.filter((x) => parseWell(x)).length >= 1) return 'amp';
  }
  return null;
}

// files: [{ name, text }] — Cq 결과 1개 + 증폭 곡선 0개 이상(형광색별로 하나씩)
export function parseBiorad(files) {
  const parsed = files.map((f) => ({ name: f.name, rows: parseCsv(f.text) })).map((p) => ({ ...p, kind: classify(p.rows) }));
  const cq = parsed.find((p) => p.kind === 'cq');
  const amps = parsed.filter((p) => p.kind === 'amp');
  if (!cq && !amps.length) throw new Error('Bio-Rad CFX에서 내보낸 CSV(Quantification Cq Results · Amplification Results)가 아니에요.');

  // 증폭 곡선: 열 = 웰, 행 = 사이클. 파일 이름의 마지막 단어(…_FAM.csv)를 형광색으로 본다.
  const curves = amps.map((p) => {
    const hi = p.rows.findIndex((r) => r.map(norm).includes('cycle'));
    const head = p.rows[hi].map(norm), cyc = head.indexOf('cycle');
    const byWell = new Map();
    head.forEach((h, k) => { if (k !== cyc && parseWell(h)) byWell.set(h.toUpperCase(), p.rows.slice(hi + 1).map((r) => numOrNull(r[k])).filter((x) => x !== null)); });
    const m = /_([A-Za-z0-9 ]+?)\.csv$/i.exec(p.name);
    return { fluor: (m?.[1] ?? '').trim().toLowerCase(), byWell, name: p.name };
  });
  const curveFor = (well, fluor) => {
    const pw = parseWell(well); if (!pw) return [];
    const c = curves.find((x) => x.fluor && x.fluor === String(fluor ?? '').trim().toLowerCase()) ?? (curves.length === 1 ? curves[0] : null);
    if (!c) return [];
    for (const [k, v] of c.byWell) { const w = parseWell(k); if (w && w.row === pw.row && w.col === pw.col) return v; }
    return [];
  };

  // Cq 결과: 웰·형광색마다 한 줄
  const rows = []; // { row, col, well, sample, target, fluor, content, cq, cqMean, cqSd, sq, sqMean, sqSd }
  if (cq) {
    const hi = cq.rows.findIndex((r) => { const h = r.map(norm); return h.includes('well') && h.includes('cq'); });
    const head = cq.rows[hi].map(norm);
    const col = (...names) => { for (const n of names) { const k = head.indexOf(n); if (k >= 0) return k; } return -1; };
    const iW = col('well'), iF = col('fluor'), iT = col('target'), iC = col('content'), iS = col('sample'), iQ = col('cq'), iM = col('cq mean'), iD = col('cq std. dev', 'cq std dev', 'cq stdev');
    const iSq = col('starting quantity (sq)', 'starting quantity'), iSm = col('sq mean'), iSd = col('sq std. dev', 'sq std dev');
    for (const r of cq.rows.slice(hi + 1)) {
      const w = parseWell(r[iW]); if (!w) continue;
      rows.push({ row: w.row, col: w.col, sample: (r[iS] ?? '').trim(), target: (r[iT] ?? '').trim(), fluor: (r[iF] ?? '').trim(), content: (r[iC] ?? '').trim(),
        cq: numOrNull(r[iQ]), cqMean: numOrNull(r[iM]), cqSd: numOrNull(r[iD]), sq: numOrNull(r[iSq]), sqMean: numOrNull(r[iSm]), sqSd: numOrNull(r[iSd]) });
    }
  } else {
    // Cq 결과가 없으면 곡선만으로 웰 목록을 만든다(Ct 는 비어 있음)
    for (const c of curves) for (const k of c.byWell.keys()) { const w = parseWell(k); rows.push({ row: w.row, col: w.col, sample: '', target: c.fluor.toUpperCase(), fluor: c.fluor.toUpperCase(), content: '', cq: null, cqMean: null, cqSd: null, sq: null, sqMean: null, sqSd: null }); }
  }
  if (!rows.length) throw new Error('결과에서 웰 데이터를 찾지 못했어요.');

  const maxRow = rows.reduce((m, r) => Math.max(m, r.row), 0), maxCol = rows.reduce((m, r) => Math.max(m, r.col), 0);
  const plateRows = maxRow >= 8 || maxCol >= 12 ? 16 : 8, plateCols = plateRows === 16 ? 24 : 12;
  const palette = ['#2b8a3e', '#d9480f', '#1971c2', '#9c36b5', '#e8590c', '#0b7285', '#c2255c', '#5c940d'];
  const targetKey = (r) => r.target || r.fluor || 'Target';
  const dnames = [...new Set(rows.map(targetKey))];
  const detectors = dnames.map((name, i) => {
    const r0 = rows.find((r) => targetKey(r) === name);
    return { name, reporter: r0?.fluor ?? '', quencher: '', color: palette[i % palette.length], threshold: null, autoCt: null, baseStart: null, baseStop: null };
  });
  const dcolor = new Map(detectors.map((d) => [d.name, d.color]));

  const reads = rows.map((r) => {
    const idx = r.row * plateCols + r.col, well = wellName(idx, plateCols), tgt = targetKey(r);
    const rn = curveFor(well, r.fluor);
    const detected = r.cq !== null && r.cq < UNDET_CT;
    const task = /^std/i.test(r.content) ? 'STANDARD' : /^ntc|neg/i.test(r.content) ? 'NTC' : /^pos/i.test(r.content) ? 'POSITIVE' : 'UNKNOWN';
    return { idx, well, row: r.row, col: r.col, sample: r.sample, target: tgt, task, ct: r.cq, detected, ctMean: r.cqMean, ctSd: r.cqSd, qty: r.sq, qtyMean: r.sqMean, qtySd: r.sqSd,
      task2: task, setQty: null, rn, drn: rn, color: dcolor.get(tgt) ?? '#6a8590' };
  });
  const sampleNames = [...new Set(reads.map((r) => r.sample).filter(Boolean))];
  const layout = reads.filter((r) => r.sample).map((r) => [r.idx, r.sample]);
  const cycles = reads.reduce((m, r) => Math.max(m, r.rn.length), 0);
  return {
    info: { name: '', description: '', operator: '', state: '', start: null, end: null, modified: null, type: 'Bio-Rad CFX (CSV 내보내기)', instrument: 'biorad-cfx', file: files[0]?.name ?? '', mode: '', rows: plateRows, cols: plateCols },
    melt: false, samples: sampleNames.map((name, i) => ({ name, color: palette[i % palette.length] })), detectors,
    protocol: { volume: null, cover: null, mode: '', stages: [] }, layout, reads, cycles, messages: '', source: 'biorad-csv',
  };
}
