import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';

const require = createRequire(import.meta.url);
const { analyzeTsqx, transpileTsqxWithSourceMap } = require('../out/core/index.js');

const fixtures = [
  {
    name: 'Basic triangle',
    source: '~triangle A B C\n\nA--B--C--cycle / 0.10 lightcyan / blue\n',
  },
  {
    name: 'Orthocenter & Euler line',
    source: `# Orthocenter and Euler line
A = dir 105
B = dir 215
C = dir 330
O 15 = circumcenter A B C
H 165 = orthocenter A B C
G 290 = centroid A B C
D 270 = foot H B C
E 30 = foot H C A
F 150 = foot H A B
!check_perp(A, D, B, C, "AD perp BC");
!check_collinear(O, G, H, "Euler line O-G-H");
circumcircle A B C / circ
A--B--C--cycle / fill1 / given
D--E--F--cycle / fill2 / accent
A--D / aux
B--E / aux
C--F / aux
O--H / key
rightanglemark A D C / mark
`,
  },
  {
    name: 'Nine-point circle',
    source: `A = dir 118
B = dir 210
C = dir 330
H 165 = orthocenter A B C
M_a 270 = midpoint B--C
M_b 35 = midpoint C--A
M_c 145 = midpoint A--B
D 260 = foot A B C
E 15 = foot B C A
F 170 = foot C A B
K_a 40 = midpoint A--H
K_b 200 = midpoint B--H
K_c 320 = midpoint C--H
N 10 = circumcenter M_a M_b M_c
!check_cyclic(M_a, M_b, M_c, D, "D on nine-point circle");
!check_cyclic(M_a, M_b, M_c, E, "E on nine-point circle");
!check_cyclic(M_a, M_b, M_c, K_a, "K_a on nine-point circle");
A--B--C--cycle / fill1 / nullpen
circumcircle M_a M_b M_c / fill2 / nullpen
circumcircle A B C / circ
circumcircle M_a M_b M_c / key
A--B--C--cycle / given
A--D / aux
B--E / aux
C--F / aux
M_a--M_b--M_c--cycle / aux2
`,
  },
  {
    name: 'Symmedian + otherPt',
    source: `A = dir 112
B = dir 210
C = dir 330
O 15 = circumcenter A B C
M 235 = midpoint B--C
!path w = circumcircle(A, B, C);
T 270 = extension B (perpPt B O B) C (perpPt C O C)
K 245 = otherPt w A T
D 300 = otherPt w A M
!check_perp(O, B, B, T, "OB perp BT");
!check_on_circle(K, O, A, "K on circumcircle");
w / circ
A--B--C--cycle / fill1 / given
O--B / aux2
O--C / aux2
B--T--C / accent
A--T / key
A--D / aux
rightanglemark O B T / mark
pathtick B M 1 / mark
pathtick M C 1 / mark
`,
  },
  {
    name: 'Radical axis (3 circles)',
    source: `O_1 200 = (-0.95, -0.35)
O_2 340 = (0.95, -0.42)
O_3 90 = (0.05, 1.15)
!path w1 = circle(O_1, 1.05);
!path w2 = circle(O_2, 1.15);
!path w3 = circle(O_3, 0.92);
!path r12 = radicalAxis(O_1, 1.05, O_2, 1.15, 1.75);
!path r23 = radicalAxis(O_2, 1.15, O_3, 0.92, 1.75);
!path r31 = radicalAxis(O_3, 0.92, O_1, 1.05, 1.75);
R 15 = IP r12 r23
!check_perp(O_1, O_2, point(r12, 0), point(r12, 1), "r12 perp O1O2");
!check_collinear(R, point(r31, 0), point(r31, 1), "R lies on r31");
w1 / fill1 / nullpen
w2 / fill2 / nullpen
w3 / fillkey / nullpen
w1 / circ
w2 / circ2
w3 / accent
O_1--O_2--O_3--cycle / aux2
r12 / key
r23 / key
r31 / key
`,
  },
];

function percentile(sorted, p) {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx];
}

function measure(fn, warmup = 15, runs = 100) {
  for (let i = 0; i < warmup; i += 1) {
    fn();
  }
  const samples = [];
  for (let i = 0; i < runs; i += 1) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  return {
    median: percentile(samples, 0.5),
    p95: percentile(samples, 0.95),
  };
}

console.log(`Node ${process.version} | warmup=15 | runs=100`);
console.log('| Fixture | transpile median (ms) | transpile p95 (ms) | analyze+SVG median (ms) | analyze+SVG p95 (ms) |');
console.log('| --- | ---: | ---: | ---: | ---: |');

for (const fixture of fixtures) {
  const transpileStats = measure(() => transpileTsqxWithSourceMap(fixture.source, { preamble: true }));
  const analyzeStats = measure(() => {
    const res = analyzeTsqx(fixture.source, { theme: 'auto', extraArgs: ['-p'] });
    if (!res.supported || !res.svg) {
      throw new Error(`Benchmark fixture "${fixture.name}" failed: ${res.fallbackReason}`);
    }
  });
  console.log(
    `| ${fixture.name} | ${transpileStats.median.toFixed(3)} | ${transpileStats.p95.toFixed(3)} | ${analyzeStats.median.toFixed(3)} | ${analyzeStats.p95.toFixed(3)} |`
  );
}
