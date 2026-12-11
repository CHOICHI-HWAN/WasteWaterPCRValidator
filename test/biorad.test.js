// 합성 데이터로 Bio-Rad CSV 파서를 시험한다(실제 Bio-Rad 파일로 확인한 것은 아님).
import assert from 'node:assert/strict';
import { parseBiorad, parseCsv, parseWell } from '../public/biorad.js';

const cq = `,Well,Fluor,Target,Content,Sample,Cq,Cq Mean,Cq Std. Dev,Starting Quantity (SQ),Log Starting Quantity,SQ Mean,SQ Std. Dev,Set Point,Well Note
,A01,FAM,GENE_A,Pos Ctrl,P1,22.50,22.60,0.14,,,,,,
,A02,FAM,GENE_A,Pos Ctrl,P1,22.70,22.60,0.14,,,,,,
,A03,FAM,GENE_A,Unkn,"S,1",,,,,,,,,
,B01,FAM,GENE_A,NTC,NTC,,,,,,,,,
`;
const amp = `,Cycle,A01,A02,A03,B01
,1,100,101,99,98
,2,120,121,100,99
,3,400,410,101,100
`;
assert.deepEqual(parseWell('A01'), { row: 0, col: 0 }); assert.deepEqual(parseWell('H12'), { row: 7, col: 11 }); assert.equal(parseWell('xx'), null);
assert.deepEqual(parseCsv('a,"b,c"\r\n1,2\n'), [['a', 'b,c'], ['1', '2']]);
const d = parseBiorad([{ name: 'Quantification Cq Results.csv', text: cq }, { name: 'Quantification Amplification Results_FAM.csv', text: amp }]);
assert.equal(d.info.instrument, 'biorad-cfx'); assert.equal(d.info.rows, 8); assert.equal(d.reads.length, 4);
assert.equal(d.detectors.length, 1); assert.equal(d.detectors[0].name, 'GENE_A');
const a1 = d.reads.find((r) => r.well === 'A1'); assert.equal(a1.ct, 22.5); assert.equal(a1.detected, true); assert.deepEqual(a1.rn, [100, 120, 400]); assert.equal(a1.sample, 'P1');
const a3 = d.reads.find((r) => r.well === 'A3'); assert.equal(a3.ct, null); assert.equal(a3.detected, false); assert.equal(a3.sample, 'S,1');
assert.equal(d.reads.find((r) => r.well === 'B1').task, 'NTC'); assert.equal(d.cycles, 3);
assert.throws(() => parseBiorad([{ name: 'x.csv', text: 'a,b\n1,2' }]));
const only = parseBiorad([{ name: 'Quantification Cq Results.csv', text: cq }]); assert.equal(only.cycles, 0);
console.log('biorad tests passed');
