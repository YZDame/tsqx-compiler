import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import {
  analyzeTsqx,
  applyTextPatches,
  buildDependencyGraph,
  createEditPatch,
  DIAGNOSTIC_CODES,
  encodeLabelDirection,
  isCompassDirection,
  parseTranspilerArgs,
  parseTsqxDocument,
  transpileTsqxWithSourceMap,
} from '../core';
import { FIGURE_TEMPLATES } from '../figureTemplates';

function stripLabelDirectionsFromAsy(asy: string): string {
  return asy
    .replace(/\n\/\* -+\+\n\| TSQX:[\s\S]*?\*\/\s*$/, '')
    .split('\n')
    .filter(line => !line.startsWith('dot("') && !line.startsWith('label("'))
    .join('\n');
}

function assertPointCoordsMatch(
  before: Record<string, { x: number; y: number }>,
  after: Record<string, { x: number; y: number }>,
  context: string
): void {
  const keysBefore = Object.keys(before).sort();
  const keysAfter = Object.keys(after).sort();
  assert.deepEqual(keysAfter, keysBefore, `${context}: point set changed`);
  for (const key of keysBefore) {
    assert.ok(Math.abs(after[key].x - before[key].x) < 1e-12, `${context}: ${key}.x shifted`);
    assert.ok(Math.abs(after[key].y - before[key].y) < 1e-12, `${context}: ${key}.y shifted`);
  }
}

function countChangedLines(a: string, b: string): number {
  const linesA = a.split(/\r\n|\n|\r/);
  const linesB = b.split(/\r\n|\n|\r/);
  assert.equal(linesA.length, linesB.length, 'Line count must not change when editing label direction');
  let changed = 0;
  for (let i = 0; i < linesA.length; i += 1) {
    if (linesA[i] !== linesB[i]) {
      changed += 1;
    }
  }
  return changed;
}

const GUIDE_FIGURES: ReadonlyArray<{ name: string; source: string }> = [
  {
    name: 'guide-fig1-incircle',
    source: [
      '# 示例 1：内心、内切圆与切点垂足',
      '~triangle A B C',
      'I 85 = incenter A B C',
      'D 270 = foot I B C',
      'E 30 = foot I C A',
      'F 150 = foot I A B',
      '!check_perp(I, D, B, C, "ID perp BC");',
      '!check_equal_dist(I, D, I, E, "ID = IE");',
      '!check_equal_dist(I, D, I, F, "ID = IF");',
      '',
      'A--B--C--cycle / fill1 / given',
      'incircle A B C / fill2 / circ2',
      'A--I / aux',
      'B--I / aux',
      'C--I / aux',
      'I--D / key',
      'I--E / key',
      'I--F / key',
      'rightanglemark I D C / mark',
    ].join('\n'),
  },
  {
    name: 'guide-fig2-euler',
    source: [
      '# 示例 2：垂心、垂足三角形与欧拉线',
      'A = dir 105',
      'B = dir 215',
      'C = dir 330',
      'O 15 = circumcenter A B C',
      'H 165 = orthocenter A B C',
      'G 290 = centroid A B C',
      'D 270 = foot H B C',
      'E 30 = foot H C A',
      'F 150 = foot H A B',
      '!check_perp(A, D, B, C, "AD perp BC");',
      '!check_collinear(O, G, H, "Euler line O-G-H");',
      'circumcircle A B C / circ',
      'A--B--C--cycle / fill1 / given',
      'D--E--F--cycle / fill2 / accent',
      'O--H / key',
    ].join('\n'),
  },
  {
    name: 'guide-fig3-fact5',
    source: [
      '# 示例 3：鸡爪定理（Fact 5）构型',
      'A = dir 112',
      'B = dir 210',
      'C = dir 330',
      'I 35 = incenter A B C',
      'L 225 = dir 270',
      'I_A 290 = (2*L-I)',
      '!check_equal_dist(L, B, L, I, "LB = LI");',
      '!check_equal_dist(L, C, L, I, "LC = LI");',
      '!check_equal_dist(L, I, L, I_A, "LI = LI_A");',
      'unitcircle / circ',
      'CP L I / circ2',
      'A--B--C--cycle / given',
      'A--I_A / key',
    ].join('\n'),
  },
  {
    name: 'guide-fig4-ninepoint',
    source: [
      '# 示例 4：九点圆',
      'A = dir 118',
      'B = dir 210',
      'C = dir 330',
      'H 165 = orthocenter A B C',
      'M_a 270 = midpoint B--C',
      'M_b 35 = midpoint C--A',
      'M_c 145 = midpoint A--B',
      'D 260 = foot A B C',
      'N 10 = circumcenter M_a M_b M_c',
      '!check_cyclic(M_a, M_b, M_c, D, "D on nine-point circle");',
      'circumcircle A B C / circ',
      'circumcircle M_a M_b M_c / key',
      'A--B--C--cycle / given',
    ].join('\n'),
  },
  {
    name: 'guide-fig5-radical-axis',
    source: [
      '# 示例 5：三圆根轴与根心',
      'O_1 200 = (-0.95, -0.35)',
      'O_2 340 = (0.95, -0.42)',
      'O_3 135 = (0.05, 1.15)',
      '!path w1 = circle(O_1, 1.05);',
      '!path w2 = circle(O_2, 1.15);',
      '!path w3 = circle(O_3, 0.92);',
      '!path r12 = radicalAxis(O_1, 1.05, O_2, 1.15, 1.75);',
      '!path r23 = radicalAxis(O_2, 1.15, O_3, 0.92, 1.75);',
      'R 1.8R0 = IP r12 r23',
      'w1 / circ',
      'w2 / circ2',
      'w3 / accent',
      'r12 / key',
    ].join('\n'),
  },
  {
    name: 'guide-fig6-symmedian',
    source: [
      '# 示例 6：外接圆切线、陪位中线与 otherPt',
      'A = dir 112',
      'B = dir 210',
      'C = dir 330',
      'O 15 = circumcenter A B C',
      'M 235 = midpoint B--C',
      '!path w = circumcircle(A, B, C);',
      'T 270 = extension B (perpPt B O B) C (perpPt C O C)',
      'K 245 = otherPt w A T',
      'D 300 = otherPt w A M',
      'w / circ',
      'A--B--C--cycle / fill1 / given',
      'A--T / key',
      'rightanglemark O B T / mark',
    ].join('\n'),
  },
  {
    name: 'guide-fig7-harmonic',
    source: [
      '# 示例 7：圆外一点切线与极线',
      'O 220 = (0, 0)',
      'P 0 = (2.35, 0)',
      'A 110 = tangentPtR P O 1 1',
      'B 250 = tangentPtR P O 1 2',
      'C 155 = dir 155',
      '!path w = unitcircle;',
      'D 60 = otherPt w C P',
      'Q 125 = extension A B C D',
      'w / fill1 / circ',
      'P--A / accent',
      'P--B / accent',
      'A--B / key',
    ].join('\n'),
  },
  {
    name: 'guide-reflection',
    source: [
      'A NE = (3, 3)',
      'B W = (0, 0)',
      'C E = (4, 0)',
      'D NW = foot A B C',
      'M SE = (B+C)/2',
      'P SE = refl A B C',
      'Q SW = reflpoint A M',
      'V := C - B',
      'X := intersectionpoints(B--C,A--P)[0]',
      'T NW = second M B A',
      'B--C / linewidth(2)',
      'A--B--P--C--cycle / blue',
      'CP M B / gray(0.55)',
    ].join('\n'),
  },
  {
    name: 'guide-theme-demo',
    source: [
      '# 主题对比样板图',
      '~triangle A B C',
      'H 165 = orthocenter A B C',
      'O 15 = circumcenter A B C',
      'D 270 = foot A B C',
      'E 30 = foot B C A',
      'F 150 = foot C A B',
      '!check_perp(A, D, B, C, "AD perp BC");',
      'circumcircle A B C / circ',
      'A--B--C--cycle / fill1 / given',
      'O--H / key',
    ].join('\n'),
  },
];

const EDGE_FIGURES: ReadonlyArray<{ name: string; source: string; extraArgs?: string[] }> = [
  {
    name: 'edge-simson-excenter',
    source: [
      'A 105 = dir 105',
      'B 210 = dir 210',
      'C 330 = dir 330',
      'P 35 = dir 35',
      'D 270 = foot P B C',
      'E 30 = foot P C A',
      'F 150 = foot P A B',
      'I_a 300 = excenter A B C',
      '!check_collinear(D, E, F, "Simson line");',
      'circumcircle A B C / circ',
      'A--B--C--cycle / given',
      'D--F / key',
    ].join('\n'),
  },
  {
    name: 'edge-prime-asterisk',
    source: [
      "A' 110 = dir 110",
      "A'' 210 = dir 210",
      'M& 330 = dir 330',
      "H' 45 = midpoint A'--A''",
      "A'--A''--M&--cycle / given",
      "H'--M& / aux",
    ].join('\n'),
  },
  {
    name: 'edge-duplicate-symbol',
    source: [
      'P 20 = (0, 0) # first P',
      'Q 120 = (2, 0)',
      'P 200 = (1, 1.5) # redefined P',
      'P--Q / key',
    ].join('\n'),
  },
  {
    name: 'edge-soft-label',
    source: [
      'A = dir 110',
      'B ;= dir 210',
      'C l= dir 330',
      'M 270 dl= midpoint B--C',
      'A--B--C--cycle / given',
    ].join('\n'),
    extraArgs: ['-pb'],
  },
  {
    name: 'edge-crlf-indented-comments',
    source: [
      '# header comment',
      '  A NE = (0, 2) # inline keep',
      '  B   = (-2, -1) # no direction yet',
      '  C 30 = (2, -1)',
      '  M 90 = midpoint B--C # midpoint comment',
      '  A--B--C--cycle / fill1 / given',
    ].join('\r\n') + '\r\n',
  },
];

test('20 representative TSQX v2 figures keep geometry, comments, and Asymptote output aligned on label drag', () => {
  const corpus: Array<{ name: string; source: string; extraArgs?: string[] }> = [
    ...FIGURE_TEMPLATES.map(t => ({ name: `template-${t.filename}`, source: t.content })),
    ...GUIDE_FIGURES,
    ...EDGE_FIGURES,
  ];
  assert.equal(corpus.length, 20, 'Expected 20 representative golden figures');

  for (const fig of corpus) {
    const extraArgs = fig.extraArgs ?? ['-p'];
    const parsedArgs = parseTranspilerArgs(extraArgs);
    const before = analyzeTsqx(fig.source, { theme: 'auto', extraArgs });
    assert.equal(before.supported, true, `${fig.name}: ${before.fallbackReason}`);
    assert.ok(before.scene && before.svg, `${fig.name}: missing scene/svg`);

    const editableLabels = before.scene.labels.filter(l => l.editable && l.targetId);
    if (fig.name === 'template-basic-triangle.tsqx') {
      // Only ~triangle A B C: every label must be explicitly read-only.
      assert.equal(editableLabels.length, 0);
      assert.ok(before.scene.labels.every(l => l.readOnlyReason === 'template-generated'));
      const denied = createEditPatch(
        fig.source,
        { kind: 'setLabelDirection', targetIdOrSymbol: before.scene.labels[0].targetId!, direction: 'NE' },
        parsedArgs
      );
      assert.equal(denied.ok, false);
      assert.equal(denied.diagnostic?.code, DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET);
      continue;
    }

    assert.ok(editableLabels.length > 0, `${fig.name}: expected editable labels`);
    const target = editableLabels[0];
    const encoded = encodeLabelDirection(-10, 12, {
      offsetPt: 8.5,
      preferCompass: isCompassDirection(target.directionText),
    });
    const nextDir = encoded.token === target.directionText ? '215' : encoded.token;

    const patch = createEditPatch(
      fig.source,
      { kind: 'setLabelDirection', targetIdOrSymbol: target.targetId!, direction: nextDir },
      parsedArgs
    );
    assert.equal(patch.ok, true, `${fig.name}: patch failed: ${patch.diagnostic?.message}`);
    assert.ok(patch.source && patch.patches.length === 1, `${fig.name}: expected single minimal patch`);
    assert.equal(countChangedLines(fig.source, patch.source), 1, `${fig.name}: more than 1 line changed`);

    // Exact byte-for-byte undo
    const undone = applyTextPatches(patch.source, patch.inversePatches);
    assert.equal(undone.ok, true, `${fig.name}: undo failed`);
    assert.equal(undone.source, fig.source, `${fig.name}: undo did not restore source verbatim`);

    // Point coordinates and non-label Asymptote code remain identical
    const after = analyzeTsqx(patch.source, { theme: 'auto', extraArgs });
    assert.equal(after.supported, true, `${fig.name}: after drag unsupported`);
    assertPointCoordsMatch(before.scene.points, after.scene!.points, fig.name);

    const asyBefore = transpileTsqxWithSourceMap(fig.source, parsedArgs).asy;
    const asyAfter = transpileTsqxWithSourceMap(patch.source, parsedArgs).asy;
    assert.equal(
      stripLabelDirectionsFromAsy(asyAfter),
      stripLabelDirectionsFromAsy(asyBefore),
      `${fig.name}: non-label Asymptote statements changed`
    );

    // Dragged label direction updated in scene and SVG metadata
    const updatedLabel = after.scene!.labels.find(l => l.targetId === target.targetId);
    assert.ok(updatedLabel, `${fig.name}: updated label missing`);
    assert.equal(updatedLabel.directionText, nextDir, `${fig.name}: direction token mismatch`);
    assert.ok(
      after.svg!.includes(`data-tsqx-dir-token="${nextDir}"`),
      `${fig.name}: SVG missing updated dir token`
    );
    assert.ok(
      after.svg!.includes(`data-tsqx-target-id="${target.targetId}"`),
      `${fig.name}: SVG missing targetId`
    );
  }
});

test('encodeLabelDirection snaps degrees, wraps 360->0, preserves compass, and emits radial rRdeg', () => {
  assert.equal(encodeLabelDirection(10, 0).token, '0');
  assert.equal(encodeLabelDirection(10, -0.05).token, '0');
  assert.equal(encodeLabelDirection(0, 10).token, '90');
  assert.equal(encodeLabelDirection(0, 10, { preferCompass: true }).token, 'N');
  assert.equal(encodeLabelDirection(6, 6, { preferCompass: true }).token, 'NE');
  assert.equal(encodeLabelDirection(6, 6, { preferCompass: false }).token, '45');
  assert.equal(encodeLabelDirection(-6, 6, { preferCompass: true }).token, 'NW');
  // Non-45° angle falls back to integer degree even when preferCompass is true
  assert.equal(encodeLabelDirection(Math.cos(23 * Math.PI / 180) * 9, Math.sin(23 * Math.PI / 180) * 9, {
    preferCompass: true,
    angleStepDeg: 1,
  }).token, '23');
  // Radial offset kicks in beyond threshold 1.35 * offsetPt and clamps to [1.4, 5.0]
  assert.equal(encodeLabelDirection(8.5 * 1.8, 0, { offsetPt: 8.5 }).token, '1.8R0');
  assert.equal(encodeLabelDirection(8.5 * 12, 0, { offsetPt: 8.5 }).token, '5R0');
  // Near-zero vector falls back safely to 90
  assert.equal(encodeLabelDirection(0, 0).token, '90');
});

test('setLabelDirection handles insert, replace, clean reset, no-ops, duplicates, and read-only guards', () => {
  // Default-label insertion exposes label-direction-insert span in dependency graph
  const plain = 'A = dir 110\nB := (0, 0)\nC .= (1, 0)\n';
  const graph = buildDependencyGraph(parseTsqxDocument(plain));
  assert.ok(graph.byId['point:A'].editableSpans.some(s => s.kind === 'label-direction-insert'));
  assert.equal(graph.byId['point:B'].editableSpans.some(s => s.kind === 'label-direction-insert'), false);
  assert.equal(graph.byId['point:C'].editableSpans.some(s => s.kind === 'label-direction-insert'), false);

  // Clean reset removes extra space and restores byte-for-byte
  const explicit = 'P 45 = dir 90 # comment\r\nQ 30 ;= dir 10\r\nR = dir 20\r\n';
  const resetP = createEditPatch(explicit, { kind: 'setLabelDirection', targetIdOrSymbol: 'point:P', direction: null });
  assert.equal(resetP.ok, true);
  assert.equal(resetP.source, 'P = dir 90 # comment\r\nQ 30 ;= dir 10\r\nR = dir 20\r\n');
  assert.equal(applyTextPatches(resetP.source!, resetP.inversePatches).source, explicit);

  const resetQ = createEditPatch(explicit, { kind: 'setLabelDirection', targetIdOrSymbol: 'point:Q', direction: null });
  assert.equal(resetQ.ok, true);
  assert.equal(resetQ.source, 'P 45 = dir 90 # comment\r\nQ ;= dir 10\r\nR = dir 20\r\n');

  // No-ops when already default or unchanged
  const noopNull = createEditPatch(explicit, { kind: 'setLabelDirection', targetIdOrSymbol: 'point:R', direction: null });
  assert.equal(noopNull.ok, true);
  assert.equal(noopNull.patches.length, 0);
  const noopSame = createEditPatch(explicit, { kind: 'setLabelDirection', targetIdOrSymbol: 'point:P', direction: '45' });
  assert.equal(noopSame.ok, true);
  assert.equal(noopSame.patches.length, 0);

  // Exact ID disambiguates duplicate symbols
  const dup = 'P 15 = (0, 0)\nQ = (2, 0)\nP 210 = (1, 1)\n';
  const editFirst = createEditPatch(dup, { kind: 'setLabelDirection', targetIdOrSymbol: 'point:P', direction: '90' });
  assert.equal(editFirst.source, 'P 90 = (0, 0)\nQ = (2, 0)\nP 210 = (1, 1)\n');
  const editSecond = createEditPatch(dup, { kind: 'setLabelDirection', targetIdOrSymbol: 'point:P#2', direction: '270' });
  assert.equal(editSecond.source, 'P 15 = (0, 0)\nQ = (2, 0)\nP 270 = (1, 1)\n');

  // Reject invalid tokens and zero-radius radial tokens
  for (const bad of ['-30', '0R45', '0.0R90', 'NNE', 'foo', '45 NE']) {
    const res = createEditPatch(explicit, { kind: 'setLabelDirection', targetIdOrSymbol: 'point:P', direction: bad });
    assert.equal(res.ok, false, bad);
    assert.equal(res.diagnostic?.code, DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET);
  }

  // Reject unlabeled points
  for (const target of ['point:B', 'point:C']) {
    const res = createEditPatch(plain, { kind: 'setLabelDirection', targetIdOrSymbol: target, direction: '45' });
    assert.equal(res.ok, false, target);
    assert.equal(res.diagnostic?.code, DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET);
  }

  // Prime/asterisk special macro vertices have faithful spans and stay read-only
  const specialPrime = "~triangle A' B& C\nA'--B&--C--cycle\n";
  const spDoc = parseTsqxDocument(specialPrime);
  const spStmt = spDoc.statements[0];
  assert.equal(spStmt.kind, 'special');
  assert.equal(specialPrime.slice(spStmt.points[0].nameSpan.startOffset, spStmt.points[0].nameSpan.endOffset), "A'");
  assert.equal(specialPrime.slice(spStmt.points[1].nameSpan.startOffset, spStmt.points[1].nameSpan.endOffset), 'B&');
  assert.equal(createEditPatch(specialPrime, { kind: 'setLabelDirection', targetIdOrSymbol: "A'", direction: 'NE' }).ok, false);

  // Raw Asymptote labels and unsupported files stay read-only
  const raw = 'A = (0, 0)\n!label("$X$", (1, 1), NE);\nA--(1, 1)\n';
  const rawRes = analyzeTsqx(raw);
  assert.equal(rawRes.supported, true);
  const rawLabel = rawRes.scene!.labels.find(l => l.sourceLine === 2);
  assert.ok(rawLabel);
  assert.equal(rawLabel.editable, false);
  assert.equal(rawLabel.readOnlyReason, 'raw-asymptote');
  assert.equal(createEditPatch(raw, { kind: 'setLabelDirection', targetIdOrSymbol: rawLabel.targetId!, direction: 'SW' }).ok, false);

  assert.equal(analyzeTsqx('~triangle A B C\nA..B..C\n').supported, false);
  assert.equal(analyzeTsqx('~triangle A B C\n!for (int i = 0; i < 3; ++i) draw((i,0)--(i,1));\n').supported, false);
  assert.throws(() => parseTranspilerArgs(['--v1']), /no longer supported/);

  // Stale precondition check
  const stale = applyTextPatches(explicit, [{
    startOffset: 2,
    endOffset: 4,
    expectedText: '99',
    newText: '120',
  }]);
  assert.equal(stale.ok, false);
  assert.equal(stale.diagnostic?.code, DIAGNOSTIC_CODES.PATCH_PRECONDITION_FAILED);
});

test('sibling tsqx-guide declarative figures support label drag when checkout is present', () => {
  const figDir = path.resolve(__dirname, '../../../tsqx-guide/book/examples/figures');
  if (!fs.existsSync(figDir)) {
    return;
  }
  for (const name of ['fig1.tsqx', 'fig2.tsqx', 'fig3.tsqx', 'fig4_ninepoint.tsqx', 'fig5_radical_axis.tsqx', 'fig6_tangents_other.tsqx', 'fig7_harmonic.tsqx', 'theme_demo.tsqx']) {
    const filePath = path.join(figDir, name);
    if (!fs.existsSync(filePath)) {
      continue;
    }
    const source = fs.readFileSync(filePath, 'utf8');
    const before = analyzeTsqx(source, { theme: 'auto', extraArgs: ['-p'] });
    assert.equal(before.supported, true, `${name}: ${before.fallbackReason}`);
    const editable = before.scene!.labels.find(l => l.editable && l.targetId);
    assert.ok(editable, `${name}: no editable label`);
    const patch = createEditPatch(source, {
      kind: 'setLabelDirection',
      targetIdOrSymbol: editable.targetId!,
      direction: editable.directionText === '135' ? '225' : '135',
    });
    assert.equal(patch.ok, true, `${name}: ${patch.diagnostic?.message}`);
    assert.equal(applyTextPatches(patch.source!, patch.inversePatches).source, source);
  }
});
