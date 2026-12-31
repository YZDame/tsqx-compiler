import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  analyzeTsqx,
  extractSymbolicProofBlueprint,
  OLYMPIAD_LOCUS_PROTOTYPES,
  renderLocusSvgOverlay,
  renderNativeSvg,
  sampleParameterLocus,
  transpileTsqx,
} from '../core';

test('moving-point-midpoint-locus traces an exact circle of radius 0.5 and transpiles to valid ASY', () => {
  const proto = OLYMPIAD_LOCUS_PROTOTYPES.find(p => p.id === 'moving-point-midpoint-locus')!;
  const res = sampleParameterLocus(proto.source, proto.sweep, proto.trackSymbols);

  assert.equal(res.isFormalProof, false);
  assert.equal(res.verificationKind, 'numerical');
  assert.equal(res.validFrames, 37);
  assert.equal(res.degenerateFrames, 0);
  const segs = res.lociBySymbol.M;
  assert.equal(segs.length, 1);
  assert.equal(segs[0].closed, true);
  for (const p of segs[0].points) {
    assert.ok(Math.abs(Math.hypot(p.x - 0.5, p.y) - 0.5) < 1e-9, `unexpected point (${p.x}, ${p.y})`);
  }
  const asy = transpileTsqx(proto.source, { preamble: false, terse: true });
  assert.match(asy, /midpoint/);
});

test('orthocenter-circumcircle-locus tracks H on circle(B+C, 1), verifies AH perp BC, and splits on degeneracy', () => {
  const proto = OLYMPIAD_LOCUS_PROTOTYPES.find(p => p.id === 'orthocenter-circumcircle-locus')!;
  const safeRes = sampleParameterLocus(proto.source, proto.sweep, proto.trackSymbols);
  assert.equal(safeRes.validFrames, safeRes.totalFrames);
  assert.equal(safeRes.degenerateFrames, 0);
  const bx = Math.cos((210 * Math.PI) / 180) + Math.cos((330 * Math.PI) / 180);
  const by = Math.sin((210 * Math.PI) / 180) + Math.sin((330 * Math.PI) / 180);
  for (const seg of safeRes.lociBySymbol.H) {
    for (const p of seg.points) {
      assert.ok(Math.abs(Math.hypot(p.x - bx, p.y - by) - 1) < 1e-9);
    }
  }
  const perpStat = safeRes.checkSummary.find(c => c.check === 'check_perp');
  assert.ok(perpStat);
  assert.equal(perpStat.failedFrames, 0);
  assert.ok(perpStat.maxResidual < 1e-9);

  // Full 360-degree sweep hits A == B (210°) and A == C (330°) and must split cleanly
  const fullRes = sampleParameterLocus(
    proto.source,
    { kind: 'dir-angle', targetId: 'point:A', startDeg: 0, endDeg: 360, steps: 24 },
    ['H']
  );
  assert.ok(fullRes.degenerateFrames >= 2, `expected degenerate frames, got ${fullRes.degenerateFrames}`);
  assert.ok(fullRes.lociBySymbol.H.length >= 2, 'expected split polylines across degenerate angles');
  for (const seg of fullRes.lociBySymbol.H) {
    for (const p of seg.points) {
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
    }
  }
});

test('simson-pedal-foot-locus passes check_collinear across sweep and renders SVG overlay', () => {
  const proto = OLYMPIAD_LOCUS_PROTOTYPES.find(p => p.id === 'simson-pedal-foot-locus')!;
  const res = sampleParameterLocus(proto.source, proto.sweep, proto.trackSymbols);
  assert.equal(res.validFrames, res.totalFrames);
  const colStat = res.checkSummary.find(c => c.check === 'check_collinear');
  assert.ok(colStat);
  assert.equal(colStat.failedFrames, 0);
  assert.ok(colStat.maxResidual < 1e-9);

  const analyzed = analyzeTsqx(proto.source);
  assert.ok(analyzed.scene);
  const { layout } = renderNativeSvg(analyzed.scene);
  const overlay = renderLocusSvgOverlay(res.lociBySymbol.D, layout, { strokeColor: '#0072B2' });
  assert.match(overlay, /^<g data-tsqx-kind="locus-overlay"/);
  assert.match(overlay, /data-tsqx-locus-symbol="D"/);
  assert.match(overlay, /stroke="#0072B2"/);
});

test('coords-segment sweep and maxJumpDistance splitting behave cleanly', () => {
  const src = 'A = (0, 0)\nB = (2, 0)\nM = midpoint A--B\nA--B\n';
  const res = sampleParameterLocus(
    src,
    { kind: 'coords-segment', targetId: 'point:B', from: { x: 1, y: 0 }, to: { x: 5, y: 0 }, steps: 4 },
    ['M'],
    { maxJumpDistance: 0.4 }
  );
  assert.equal(res.validFrames, 5);
  assert.equal(res.lociBySymbol.M.length, 5);
});

test('extractSymbolicProofBlueprint classifies linear, dir-circle, quadratic, and unproved goals', () => {
  const src = [
    'O = (0, 0)',
    'P = dir 45',
    'A = (1, 0)',
    'M = midpoint A--P',
    'I = incenter O A P',
    '!check_equal_dist(O, P, O, A, "OP = OA");',
    'O--A--P--cycle',
  ].join('\n');

  const bp = extractSymbolicProofBlueprint(src);
  assert.equal(bp.isFormalProof, false);
  assert.equal(bp.verificationKind, 'blueprint-only');
  assert.ok(bp.disclaimer.includes('no formal theorem prover'));
  assert.equal(bp.overallAreaMethodEligible, false);
  assert.equal(bp.overallWuGroebnerEligible, true);
  assert.equal(bp.unsupportedCount, 0);

  const stepP = bp.steps.find(s => s.symbol === 'P');
  assert.equal(stepP?.stepKind, 'free-dir-unit-circle');
  assert.ok(stepP?.constraints.some(c => c.includes('^2')));

  const stepM = bp.steps.find(s => s.symbol === 'M');
  assert.equal(stepM?.stepKind, 'area-method-linear');
  assert.equal(stepM?.areaMethodEligible, true);

  const stepI = bp.steps.find(s => s.symbol === 'I');
  assert.equal(stepI?.stepKind, 'algebraic-quadratic');
  assert.equal(stepI?.areaMethodEligible, false);
  assert.equal(stepI?.wuGroebnerEligible, true);

  assert.equal(bp.goals.length, 1);
  assert.equal(bp.goals[0].predicate, 'check_equal_dist');
  assert.equal(bp.goals[0].status, 'unproved-blueprint');
});
