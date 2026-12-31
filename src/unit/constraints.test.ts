import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import {
  analyzeTsqx,
  createFreePointDragSession,
  DEFAULT_GEOMETRY_TOLERANCES,
  DIAGNOSTIC_CODES,
  evaluateGeometryConstraints,
  NUMERICAL_CHECK_DISCLAIMER,
  transpileTsqx,
} from '../core';

test('evaluates all six check_* predicates with residuals, tolerances, spans, and numerical-only disclaimer', () => {
  const source = [
    'A = (0, 0)',
    'B = (2, 0)',
    'C = (0, 2)',
    'D = (2, 2)',
    'O = (1, 1)',
    '!check_perp(A, B, A, C, "AB perp AC");',
    '!check_parallel(A, B, C, D, "AB para CD");',
    '!check_collinear(A, (1, 0), B, "A mid B");',
    '!check_on_circle(B, O, A, "B on circle(O, A)");',
    '!check_cyclic(A, B, C, D, "ABCD cyclic");',
    '!check_equal_dist(A, B, A, C, "AB = AC");',
    '!check_perp(A, B, A, D, "AB perp AD fail");',
    '!check_equal_dist(A, B, A, (1, 0), "custom tol pass", 1.5);',
    'A--B--D--C--cycle',
  ].join('\n');

  const report = evaluateGeometryConstraints(source);
  assert.equal(report.verificationKind, 'numerical');
  assert.equal(report.isFormalProof, false);
  assert.equal(report.disclaimer, NUMERICAL_CHECK_DISCLAIMER);
  assert.equal(report.status, 'failed');
  assert.equal(report.checks.length, 8);
  assert.equal(report.passedCount, 7);
  assert.equal(report.failedCount, 1);

  for (const check of report.checks) {
    assert.equal(check.verificationKind, 'numerical');
    assert.ok(check.condition.length > 0);
    assert.ok(check.line >= 6 && check.line <= 13);
    assert.ok(check.span && check.span.line === check.line);
    assert.equal(typeof check.residual, 'number');
  }

  const failed = report.checks.find(c => !c.passed);
  assert.equal(failed?.check, 'check_perp');
  assert.equal(failed?.line, 12);
  assert.ok((failed?.residual ?? 0) > DEFAULT_GEOMETRY_TOLERANCES.checkDefault);
  assert.ok(failed?.remediationHint?.includes('line 12'));

  const customTol = report.checks[7];
  assert.equal(customTol.passed, true);
  assert.equal(customTol.tolerance, 1.5);

  const diag = report.diagnostics.find(d => d.code === DIAGNOSTIC_CODES.EVAL_ASSERTION_FAILED);
  assert.equal(diag?.line, 12);
  assert.equal(diag?.verificationKind, 'numerical');
  assert.ok(diag?.remediationHint);
});

test('flags degenerate check_* inputs aligned with assets/ldgeo.asy', () => {
  const source = [
    'A = (0, 0)',
    'B = (1, 0)',
    'C = (2, 0)',
    '!check_perp(A, A, A, B, "zero seg perp");',
    '!check_parallel(A, A, A, B, "zero seg para");',
    '!check_cyclic(A, B, C, (0, 1), "collinear base");',
    '!check_on_circle(B, A, A, "zero radius");',
    'A--B--C',
  ].join('\n');

  const report = evaluateGeometryConstraints(source);
  assert.equal(report.status, 'failed');
  assert.equal(report.checks[0].degenerate, true);
  assert.equal(report.checks[0].passed, false);
  assert.equal(report.checks[1].degenerate, true);
  assert.equal(report.checks[1].passed, false);
  assert.equal(report.checks[2].degenerate, true);
  assert.equal(report.checks[2].passed, false);
  assert.ok(report.degeneracies.some(d => d.kind === 'zero-length' && d.line === 7));

  const ldgeo = fs.readFileSync(path.resolve(__dirname, '../../assets/ldgeo.asy'), 'utf8');
  assert.match(ldgeo, /void check_perp\([^)]*real tol = 1e-6\)/);
  assert.match(ldgeo, /void check_parallel\([^)]*real tol = 1e-6\)/);
  assert.match(ldgeo, /check_parallel degenerate:/);
  assert.match(ldgeo, /void check_collinear\([^)]*real tol = 1e-6\)/);
  assert.match(ldgeo, /void check_on_circle\([^)]*real tol = 1e-6\)/);
  assert.match(ldgeo, /void check_cyclic\([^)]*real tol = 1e-5\)/);
  assert.match(ldgeo, /void check_equal_dist\([^)]*real tol = 1e-6\)/);

  const asy = transpileTsqx(source, { preamble: false, terse: true });
  assert.match(asy, /check_perp\(A, A, A, B, "zero seg perp"\);/);
  assert.match(asy, /check_parallel\(A, A, A, B, "zero seg para"\);/);
  assert.match(asy, /check_cyclic\(A, B, C, \(0, 1\), "collinear base"\);/);
});

test('detects hard degeneracies and near-degeneracy warnings without false tangency on long lines', () => {
  // Zero-length segment & circle radius
  const zeroSeg = evaluateGeometryConstraints('A = (0, 0)\nB = (0, 0)\nA--B\nCR A 0\n');
  assert.equal(zeroSeg.status, 'warning');
  assert.ok(zeroSeg.degeneracies.some(d => d.kind === 'zero-length' && d.line === 3));
  assert.ok(zeroSeg.degeneracies.some(d => d.kind === 'zero-length' && d.line === 4));
  assert.ok(zeroSeg.degeneracies.some(d => d.kind === 'coincident-points'));

  // Near-collinear circumcenter warning vs exact collinear error
  const nearCollinear = evaluateGeometryConstraints('A = (0, 0)\nB = (1, 0)\nC = (2, 0.005)\nO = circumcenter A B C\nO--A\n');
  assert.equal(nearCollinear.status, 'warning');
  assert.ok(nearCollinear.degeneracies.some(d => d.kind === 'collinear-points' && d.severity === 'warning'));

  const exactCollinear = evaluateGeometryConstraints('A = (0, 0)\nB = (1, 0)\nC = (2, 0)\nO = circumcenter A B C\nO--A\n');
  assert.equal(exactCollinear.status, 'degenerate');
  assert.ok(exactCollinear.degeneracies.some(d => d.kind === 'collinear-points' && d.severity === 'error'));

  // Near-parallel extension warning vs exact parallel error
  const nearParallel = evaluateGeometryConstraints('A = (0, 0)\nB = (10, 0)\nC = (0, 1)\nD = (10, 1.05)\nX = extension A B C D\nX--A\n');
  assert.equal(nearParallel.status, 'warning');
  assert.ok(nearParallel.degeneracies.some(d => d.kind === 'parallel-lines' && d.severity === 'warning'));

  const exactParallel = evaluateGeometryConstraints('A = (0, 0)\nB = (1, 0)\nC = (0, 1)\nD = (1, 1)\nX = extension A B C D\nX--A\n');
  assert.equal(exactParallel.status, 'degenerate');
  assert.ok(exactParallel.degeneracies.some(d => d.kind === 'parallel-lines' && d.severity === 'error'));

  // Near-concentric radical axis warning vs concentric error
  const nearConcentric = evaluateGeometryConstraints('O1 = (0, 0)\nO2 = (0.005, 0)\nradicalAxis O1 1 O2 1.2\n');
  assert.equal(nearConcentric.status, 'warning');
  assert.ok(nearConcentric.degeneracies.some(d => d.kind === 'concentric-circles' && d.severity === 'warning'));

  const exactConcentric = evaluateGeometryConstraints('O1 = (0, 0)\nO2 = (0, 0)\nradicalAxis O1 1 O2 1.2\n');
  assert.equal(exactConcentric.status, 'degenerate');
  assert.ok(exactConcentric.degeneracies.some(d => d.kind === 'concentric-circles' && d.severity === 'error'));

  // Long line through circle center MUST NOT falsely trigger tangency warning
  const longDiameter = analyzeTsqx('O = (0, 0)\nA = (-100, 0)\nB = (100, 0)\n!path w = circle(O, 1);\nK = otherPt w A B\nK--O\n');
  assert.equal(longDiameter.supported, true);
  assert.equal(
    longDiameter.constraintReport.degeneracies.some(d => d.kind === 'tangency-small-discriminant'),
    false,
    'Long line passing through circle center must not falsely warn about tangency'
  );

  // Near-tangent line-circle and circle-circle DO trigger tangency-small-discriminant
  const nearTangentLine = evaluateGeometryConstraints('O = (0, 0)\nA = (-2, 0.9999)\nB = (2, 0.9999)\n!path w = circle(O, 1);\nK = otherPt w A B\nK--O\n');
  assert.ok(nearTangentLine.degeneracies.some(d => d.kind === 'tangency-small-discriminant'));

  const nearTangentCircles = evaluateGeometryConstraints('O = (0, 0)\nP = (1.9999, 0)\nX = IP (CR O 1) (CR P 1)\nX--O\n');
  assert.ok(nearTangentCircles.degeneracies.some(d => d.kind === 'tangency-small-discriminant'));

  // tangentPtR inside circle throws error, near circle warns
  const insideTangent = evaluateGeometryConstraints('O = (0, 0)\nP = (0.5, 0)\nT = tangentPtR P O 1 1\nT--P\n');
  assert.equal(insideTangent.status, 'degenerate');
  assert.ok(insideTangent.degeneracies.some(d => d.severity === 'error'));

  const nearTangentPt = evaluateGeometryConstraints('O = (0, 0)\nP = (1.005, 0)\nT = tangentPtR P O 1 1\nT--P\n');
  assert.ok(nearTangentPt.degeneracies.some(d => d.kind === 'tangency-small-discriminant' && d.severity === 'warning'));
});

test('continuous drag retains lastValidSvg on degeneracy, reports branch-switch warnings, and recovers', () => {
  const triSrc = 'A = (0, 0)\nB = (2, 0)\nC = (1, 2)\nO = circumcenter A B C\nO--A--B--C--cycle\n';
  const created = createFreePointDragSession(triSrc, 'point:C');
  assert.equal(created.ok, true);
  if (!created.ok) { return; }

  const validBefore = created.session.getLastValid().svg;
  const degenerate = created.session.previewAt(1, 0, { fineStep: true });
  assert.equal(degenerate.ok, false);
  if (!degenerate.ok) {
    assert.equal(degenerate.status, 'degenerate');
    assert.equal(degenerate.lastValidSvg, validBefore);
    assert.ok(degenerate.degeneracies.some(d => d.severity === 'error' && d.kind === 'collinear-points'));
  }
  assert.equal(created.session.buildCommitIntent(1, 0, { fineStep: true }).ok, false);

  const recovered = created.session.previewAt(1.5, 1.8, { fineStep: true });
  assert.equal(recovered.ok, true);

  // Branch switch warning during two-circle intersection crossing
  const branchSrc = 'O = (0, 0)\nP = (1, 0)\nX = IP (CR O 1) (CR P 1)\nY = OP (CR O 1) (CR P 1)\nX--Y\n';
  const branchSession = createFreePointDragSession(branchSrc, 'point:P');
  assert.equal(branchSession.ok, true);
  if (!branchSession.ok) { return; }
  const flipped = branchSession.session.previewAt(-1, 0, { fineStep: true });
  assert.equal(flipped.ok, true);
  if (flipped.ok) {
    assert.equal(flipped.status, 'branch-switched');
    assert.ok(flipped.degeneracies.some(d => d.code === DIAGNOSTIC_CODES.EVAL_BRANCH_SWITCH));
  }
});
