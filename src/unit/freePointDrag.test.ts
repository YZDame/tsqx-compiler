import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  analyzeTsqx,
  applyTextPatches,
  createEditPatch,
  createFreePointDragSession,
  detectIntersectionBranchSwitches,
  DIAGNOSTIC_CODES,
  encodeFreePointValue,
  renderNativeSvg,
  transpileTsqxWithSourceMap,
} from '../core';

function dist(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function dot(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return a.x * b.x + a.y * b.y;
}

function sub(a: { x: number; y: number }, b: { x: number; y: number }): { x: number; y: number } {
  return { x: a.x - b.x, y: a.y - b.y };
}

test('encodeFreePointValue snaps coords/dir, wraps 360->0, and supports fineStep', () => {
  assert.deepEqual(encodeFreePointValue('coords', 1.236, -2.501), {
    value: { kind: 'coords', x: 1.24, y: -2.5, precision: 2 },
    displayText: '(1.24, -2.5)',
  });
  assert.deepEqual(encodeFreePointValue('coords', 1.236, -2.501, { fineStep: true }), {
    value: { kind: 'coords', x: 1.236, y: -2.501, precision: 3 },
    displayText: '(1.236, -2.501)',
  });
  assert.deepEqual(encodeFreePointValue('coords', 1.26, 0.74, { gridStep: 0.25 }), {
    value: { kind: 'coords', x: 1.25, y: 0.75, precision: 2 },
    displayText: '(1.25, 0.75)',
  });
  assert.deepEqual(encodeFreePointValue('dir', 10, -0.01), {
    value: { kind: 'dir', angleDeg: 0, precision: 0 },
    displayText: 'dir 0',
  });
  assert.deepEqual(encodeFreePointValue('dir', 0, 5), {
    value: { kind: 'dir', angleDeg: 90, precision: 0 },
    displayText: 'dir 90',
  });
  assert.deepEqual(encodeFreePointValue('dir', Math.cos(33.34 * Math.PI / 180), Math.sin(33.34 * Math.PI / 180), { fineStep: true }), {
    value: { kind: 'dir', angleDeg: 33.3, precision: 1 },
    displayText: 'dir 33.3',
  });
  assert.deepEqual(encodeFreePointValue('dir', 0, 0), {
    value: { kind: 'dir', angleDeg: 0, precision: 0 },
    displayText: 'dir 0',
  });
});

test('dragging free coords vertex recomputes triangle centers, feet, circles, and marks without altering formulas or CRLF', () => {
  const source = [
    '# free triangle drag fixture',
    'A 90 = (0.5, 2) # movable vertex',
    'B 210 = (-2, 0)',
    'C 330 = (2.5, 0)',
    'O 15 = circumcenter A B C # keep formula',
    'H 165 = orthocenter A B C # keep formula',
    'D 270 = foot A B C',
    'circumcircle A B C / circ',
    'A--B--C--cycle / fill1 / given',
    'O--H / key',
    'rightanglemark A D C / mark',
    'anglemark B A C / mark',
  ].join('\r\n') + '\r\n';

  const created = createFreePointDragSession(source, 'point:A', { theme: 'auto', extraArgs: ['-p'] });
  assert.equal(created.ok, true, created.ok ? '' : created.reason);
  if (!created.ok) {
    return;
  }

  const { session } = created;
  assert.equal(session.freePointKind, 'coords');
  assert.equal(session.sourceLine, 2);
  assert.ok(session.dependentIds.includes('point:O'));
  assert.ok(session.dependentIds.includes('point:H'));
  assert.ok(session.dependentIds.includes('point:D'));

  const frame = session.previewAt(1.25, 2.75);
  assert.equal(frame.ok, true, frame.ok ? '' : frame.message);
  if (!frame.ok) {
    return;
  }
  assert.equal(frame.status, 'valid');
  assert.equal(frame.branchSwitches.length, 0);

  // Only line 2 changed, preserving CRLF, comments, and construction formulas verbatim.
  const beforeLines = source.split('\r\n');
  const afterLines = frame.patchedSource.split('\r\n');
  assert.equal(afterLines.length, beforeLines.length);
  for (let i = 0; i < beforeLines.length; i += 1) {
    if (i === 1) {
      assert.equal(afterLines[i], 'A 90 = (1.25, 2.75) # movable vertex');
    } else {
      assert.equal(afterLines[i], beforeLines[i], `line ${i + 1} changed unexpectedly`);
    }
  }
  assert.ok(frame.patchedSource.includes('\r\n'));
  assert.equal(applyTextPatches(frame.patchedSource, frame.patchResult.inversePatches).source, source);

  // Verify fixed viewport layout attributes are preserved across frames.
  const layoutAttr = `data-tsqx-scale="${session.initialLayout.scale.toFixed(6)}"`;
  assert.ok(frame.svg.includes(layoutAttr));
  assert.ok(frame.svg.includes(`data-tsqx-min-x="${session.initialLayout.minX.toFixed(6)}"`));
  assert.ok(frame.svg.includes(`data-tsqx-max-y="${session.initialLayout.maxY.toFixed(6)}"`));

  // Verify downstream Euclidean invariants hold mathematically at dragged position.
  const { A, B, C, O, H, D } = frame.scene.points;
  assert.ok(dist(A, { x: 1.25, y: 2.75 }) < 1e-9);
  const rA = dist(O, A);
  const rB = dist(O, B);
  const rC = dist(O, C);
  assert.ok(Math.abs(rA - rB) < 1e-9 && Math.abs(rB - rC) < 1e-9, 'circumcenter must be equidistant from A, B, C');
  assert.ok(Math.abs(dot(sub(H, A), sub(C, B))) < 1e-9, 'HA perpendicular to BC');
  assert.ok(Math.abs(dot(sub(H, B), sub(C, A))) < 1e-9, 'HB perpendicular to CA');
  assert.ok(Math.abs(dot(sub(D, A), sub(C, B))) < 1e-9, 'AD perpendicular to BC');
  assert.ok(Math.abs(D.y) < 1e-9, 'D must lie on line BC (y=0)');

  // Transpiled Asymptote matches the patched source.
  const asyAfter = transpileTsqxWithSourceMap(frame.patchedSource, { preamble: false, terse: true }).asy;
  assert.ok(asyAfter.includes('pair A = (1.25, 2.75);'));
  assert.ok(asyAfter.includes('circumcenter(A, B, C)'));
  assert.ok(asyAfter.includes('orthocenter(A, B, C)'));
  assert.ok(asyAfter.includes('projection(B, C)*A'));

  // Commit intent matches and no-op when dragged to identical formatted value.
  const commit = session.buildCommitIntent(1.25, 2.75);
  assert.equal(commit.ok, true);
  const noop = createEditPatch(frame.patchedSource, {
    kind: 'setFreePoint',
    targetIdOrSymbol: 'point:A',
    value: { kind: 'coords', x: 1.25, y: 2.75, precision: 2 },
  });
  assert.equal(noop.ok, true);
  assert.equal(noop.patches.length, 0);
});

test('dragging free dir point updates angle minimally and preserves unitcircle geometry', () => {
  const source = [
    'A = dir 110',
    'B = dir 210',
    'C = dir 330',
    'M = midpoint A--B',
    'circumcircle A B C / circ',
    'A--B--C--cycle / given',
  ].join('\n');

  const created = createFreePointDragSession(source, 'point:A');
  assert.equal(created.ok, true);
  if (!created.ok) {
    return;
  }
  const frame = created.session.previewAt(0, 1);
  assert.equal(frame.ok, true);
  if (!frame.ok) {
    return;
  }
  assert.equal(frame.patchedSource.split('\n')[0], 'A = dir 90');
  assert.ok(dist(frame.scene.points.A, { x: 0, y: 1 }) < 1e-9);
  assert.ok(dist(frame.scene.points.M, { x: -Math.cos(30 * Math.PI / 180) / 2, y: 0.25 }) < 1e-6);
  assert.equal(applyTextPatches(frame.patchedSource, frame.patchResult.inversePatches).source, source);
});

test('degeneracy guards report explicit diagnostics, retain lastValidSvg, and refuse commit', () => {
  const cases = [
    {
      name: 'collinear-circumcenter',
      source: 'A = (0, 2)\nB = (-1, 0)\nC = (1, 0)\nO = circumcenter A B C\nO--A\n',
      target: 'point:A',
      x: 0,
      y: 0,
      expectedCode: DIAGNOSTIC_CODES.EVAL_DEGENERATE,
    },
    {
      name: 'parallel-extension',
      source: 'A = (0, 1)\nB = (2, 2)\nC = (0, 0)\nD = (2, 0)\nX = extension A B C D\nA--B\nC--D\n',
      target: 'point:B',
      x: 2,
      y: 1,
      expectedCode: DIAGNOSTIC_CODES.EVAL_DEGENERATE,
    },
    {
      name: 'disjoint-circle-intersection',
      source: 'A = (0, 0)\nB = (1.5, 0)\nX = IP (CR A 1) (CR B 1)\nCR A 1 / circ\nCR B 1 / circ\nA--X\n',
      target: 'point:B',
      x: 4,
      y: 0,
      expectedCode: DIAGNOSTIC_CODES.EVAL_INTERSECTION_MISSING,
    },
    {
      name: 'coincident-incenter',
      source: 'A = (1, 1)\nB = (0, 0)\nC = (0, 0)\nI = incenter A B C\nI--A\n',
      target: 'point:A',
      x: 0,
      y: 0,
      expectedCode: DIAGNOSTIC_CODES.EVAL_DEGENERATE,
    },
    {
      name: 'collinear-excenter',
      source: 'A = (0, 2)\nB = (-1, 0)\nC = (1, 0)\nJ = excenter A B C\nJ--A\n',
      target: 'point:A',
      x: 0,
      y: 0,
      expectedCode: DIAGNOSTIC_CODES.EVAL_DEGENERATE,
    },
    {
      name: 'concentric-radical-axis',
      source: 'A = (0, 0)\nB = (2, 0)\nradicalAxis A 1 B 1.2 / key\nA--B\n',
      target: 'point:B',
      x: 0,
      y: 0,
      expectedCode: DIAGNOSTIC_CODES.EVAL_DEGENERATE,
    },
  ];

  for (const tc of cases) {
    const created = createFreePointDragSession(tc.source, tc.target);
    assert.equal(created.ok, true, `${tc.name}: failed to create session`);
    if (!created.ok) {
      continue;
    }
    const lastValidBefore = created.session.getLastValid().svg;
    const frame = created.session.previewAt(tc.x, tc.y);
    assert.equal(frame.ok, false, `${tc.name}: expected degenerate frame`);
    if (frame.ok) {
      continue;
    }
    assert.equal(frame.status, 'degenerate', tc.name);
    assert.equal(frame.lastValidSvg, lastValidBefore, `${tc.name}: must retain lastValidSvg`);
    assert.equal(frame.diagnostic?.code, tc.expectedCode, `${tc.name}: unexpected diagnostic code ${frame.diagnostic?.code}`);

    const commit = created.session.buildCommitIntent(tc.x, tc.y);
    assert.equal(commit.ok, false, `${tc.name}: must refuse degenerate commit`);
  }
});

test('two-branch intersection continuity stays silent on smooth moves and flags center crossing flips', () => {
  const source = [
    'O = (0, 0)',
    'P = (1.2, 0)',
    'X = IP (CR O 1.5) (CR P 1.5)',
    'Y = OP (CR O 1.5) (CR P 1.5)',
    'CR O 1.5 / circ',
    'CR P 1.5 / circ',
    'X--Y / key',
  ].join('\n');

  const created = createFreePointDragSession(source, 'point:P');
  assert.equal(created.ok, true);
  if (!created.ok) {
    return;
  }

  const smooth = created.session.previewAt(1.0, 0);
  assert.equal(smooth.ok, true);
  if (!smooth.ok) {
    return;
  }
  assert.equal(smooth.status, 'valid');
  assert.equal(smooth.branchSwitches.length, 0);

  // Move P across O to (-1.0, 0): circle-circle perpendicular vector flips sign, swapping IP/OP branches.
  const crossed = created.session.previewAt(-1.0, 0);
  assert.equal(crossed.ok, true);
  if (!crossed.ok) {
    return;
  }
  assert.equal(crossed.status, 'branch-switched');
  assert.ok(crossed.branchSwitches.length >= 1);
  assert.equal(crossed.branchSwitches[0].sourceLine, 3);
  assert.equal(crossed.branchSwitches[0].op, 'IP');

  // Direct unit check on helper
  const direct = detectIntersectionBranchSwitches(
    [{ key: 'L3:IP:0', sourceLine: 3, op: 'IP', point: { x: 0.5, y: 1 }, candidates: [{ x: 0.5, y: 1 }, { x: 0.5, y: -1 }], selectedIndex: 0 }],
    [{ key: 'L3:IP:0', sourceLine: 3, op: 'IP', point: { x: -0.5, y: -1 }, candidates: [{ x: -0.5, y: -1 }, { x: -0.5, y: 1 }], selectedIndex: 0 }]
  );
  assert.equal(direct.length, 1);
});

test('read-only targets, duplicate symbols, shared geometry, and unsupported syntax are guarded cleanly', () => {
  const mixed = [
    '~triangle A B C',
    'P = (0, 0)',
    'Q = (2, 0)',
    'P = (1, 1)',
    'M = midpoint P--Q',
    '!pair R = (3, 1);',
    'P--Q--M / given',
    'M--R / aux',
  ].join('\n');

  assert.equal(createFreePointDragSession(mixed, 'point:A').ok, false);
  assert.equal(createFreePointDragSession(mixed, 'point:M').ok, false);
  assert.equal(createFreePointDragSession(mixed, 'raw:L6').ok, false);

  const dupFirst = createFreePointDragSession(mixed, 'point:P');
  const dupSecond = createFreePointDragSession(mixed, 'point:P#2');
  assert.equal(dupFirst.ok, true);
  assert.equal(dupSecond.ok, true);
  if (dupFirst.ok && dupSecond.ok) {
    const f1 = dupFirst.session.previewAt(0.5, 0.25);
    const f2 = dupSecond.session.previewAt(1.5, 2);
    assert.equal(f1.ok, true);
    assert.equal(f2.ok, true);
    if (f1.ok && f2.ok) {
      assert.equal(f1.patchedSource.split('\n')[1], 'P = (0.5, 0.25)');
      assert.equal(f1.patchedSource.split('\n')[3], 'P = (1, 1)');
      assert.equal(f2.patchedSource.split('\n')[1], 'P = (0, 0)');
      assert.equal(f2.patchedSource.split('\n')[3], 'P = (1.5, 2)');
      assert.ok(dist(f2.scene.points.M, { x: 1.75, y: 1 }) < 1e-9);
    }
  }

  // Unsupported syntax falls back cleanly without faking interactive state.
  assert.equal(createFreePointDragSession('A = (0, 0)\nB = (1, 0)\nA..B\n', 'point:A').ok, false);
  assert.equal(
    createFreePointDragSession('A = (0, 0)\n!for (int i = 0; i < 2; ++i) draw((i,0)--(i,1));\n', 'point:A').ok,
    false
  );

  // Verify SVG dot metadata and single-<circle> wrapper contract.
  const analyzed = analyzeTsqx(mixed);
  assert.equal(analyzed.supported, true);
  assert.ok(analyzed.scene);
  const { svg } = renderNativeSvg(analyzed.scene);
  assert.match(svg, /data-tsqx-kind="dot"[^>]*data-tsqx-editable="true"[^>]*data-tsqx-free-kind="coords"/);
  assert.match(svg, /data-tsqx-kind="dot"[^>]*data-tsqx-editable="false"[^>]*data-tsqx-readonly-reason="constructed"/);
  assert.match(svg, /data-tsqx-kind="dot"[^>]*data-tsqx-editable="false"[^>]*data-tsqx-readonly-reason="template-generated"/);
});
