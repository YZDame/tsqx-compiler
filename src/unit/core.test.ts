import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import {
  analyzeTsqx,
  applyTextPatches,
  buildDependencyGraph,
  CORE_API_VERSION,
  CORE_SUPPORT_MATRIX,
  createEditPatch,
  DIAGNOSTIC_CODES,
  getTransitiveDependents,
  parseTsqxDocument,
  renderNativePdfBytes,
} from '../core';

test('core exposes API version and non-empty support matrix covering key categories', () => {
  assert.equal(typeof CORE_API_VERSION, 'string');
  assert.ok(CORE_SUPPORT_MATRIX.length >= 10);
  const categories = new Set(CORE_SUPPORT_MATRIX.map(entry => entry.category));
  for (const required of ['Syntax', 'Editing', 'Geometry', 'ldgeo', 'Diagnostics', 'Styling', 'Curves', 'Escape hatch', 'Output']) {
    assert.ok(categories.has(required), `Missing support matrix category: ${required}`);
  }
});

test('golden corpus covers triangles, circles, intersections, labels, legacy pins, and assertions', () => {
  const cases = [
    {
      name: 'triangle-and-labels',
      source: [
        '~triangle A B C',
        "P' 45 = foot A B C # prime point",
        'M& 2S3E ;= midpoint B--C',
        'Q 1.5R30 .= dir 60',
        'A--B--C--cycle / fill1 / given',
        'P\'--M& / aux',
      ].join('\n'),
      theme: 'okabe-ito' as const,
      expectedPoints: ['A', 'B', 'C', 'P_prime', 'M_asterisk', 'Q'],
    },
    {
      name: 'circles-and-intersections',
      source: [
        'O = (0, 0)',
        'A = (1, 0)',
        'B = (2, 0)',
        '!path w = circle(O, 1);',
        'C = IP (CR A 1) (CR O 1)',
        'D = OP (CR A 1) (CR O 1)',
        'E = otherPt w A B',
        'X := intersectionpoints(B--(-2, 0), (-1, -2)--(-1, 2))[0]',
        'F = other w (B--(-2, 0)) (1, 0)',
        'w / circ',
        'C--D / key',
        '!check_on_circle(C, O, A, "C on w");',
        '!check_on_circle(D, O, A, "D on w");',
        '!check_equal_dist(O, C, O, D, "OC = OD");',
      ].join('\n'),
      theme: 'okabe-ito-v1' as const,
      expectedPoints: ['O', 'A', 'B', 'C', 'D', 'E', 'X', 'F'],
    },
    {
      name: 'legacy-evan-colors',
      source: [
        '~triangle A B C',
        'circumcircle A B C / circ',
        'incircle A B C / incirc',
        'A--B--C--cycle / maintri',
        'A--C / claim',
        'B--C / related',
      ].join('\n'),
      theme: 'evan' as const,
      expectedPoints: ['A', 'B', 'C'],
    },
  ];

  for (const tc of cases) {
    const res = analyzeTsqx(tc.source, { theme: tc.theme, extraArgs: ['-p'] });
    assert.equal(res.supported, true, `${tc.name}: ${res.fallbackReason}`);
    assert.ok(res.scene);
    assert.ok(res.svg);
    assert.match(res.svg, /data-tsqx-id="/);
    assert.match(res.svg, /data-tsqx-kind="(?:shape|dot|label)"/);
    for (const name of tc.expectedPoints) {
      assert.ok(res.scene.points[name], `${tc.name}: missing point ${name}`);
    }
    assert.equal(res.diagnostics.filter(d => d.severity === 'error').length, 0, `${tc.name}: unexpected errors`);
    assert.ok((res.nativeResult.passedAssertions ?? []).every(a => a.passed));
  }

  // Soft label (-b) omits dots on default `=` points
  const soft = analyzeTsqx('A = (0, 0)\nB ;= (1, 0)\nA--B\n', { extraArgs: ['-pb'] });
  assert.equal(soft.supported, true);
  assert.equal(soft.scene?.dots.length, 1);
  assert.equal(soft.scene?.dots[0].pointName, 'B');
  assert.equal(soft.scene?.labels.length, 2);

  // Pure Uint8Array PDF emission works without Node Buffer
  const pdfBytes = renderNativePdfBytes(soft.scene!);
  assert.ok(pdfBytes instanceof Uint8Array);
  const pdfText = new TextDecoder().decode(pdfBytes);
  assert.ok(pdfText.startsWith('%PDF-1.4\n'));
  assert.ok(pdfText.trimEnd().endsWith('%%EOF'));
});

test('classifies degeneracies, missing intersections, assertions, and fallbacks with stable codes', () => {
  const collinear = analyzeTsqx('A = (0, 0)\nB = (1, 0)\nC = (2, 0)\nO = circumcenter A B C\nO--A\n');
  assert.equal(collinear.supported, false);
  assert.ok(collinear.diagnostics.some(d => d.code === DIAGNOSTIC_CODES.EVAL_DEGENERATE));

  const parallel = analyzeTsqx('A = (0, 0)\nB = (1, 0)\nC = (0, 1)\nD = (1, 1)\nX = extension A B C D\nX--A\n');
  assert.equal(parallel.supported, false);
  assert.ok(parallel.diagnostics.some(d => d.code === DIAGNOSTIC_CODES.EVAL_DEGENERATE));

  const zeroOtherPt = analyzeTsqx('O = (0, 0)\nA = (1, 0)\n!path w = circle(O, 1);\nK = otherPt w A A\nK--O\n');
  assert.equal(zeroOtherPt.supported, false);
  assert.ok(zeroOtherPt.diagnostics.some(d => d.code === DIAGNOSTIC_CODES.EVAL_DEGENERATE));

  const missingHit = analyzeTsqx('O = (0, 0)\nP = (5, 0)\nX = IP (CR O 1) (CR P 1)\nX--O\n');
  assert.equal(missingHit.supported, false);
  assert.ok(missingHit.diagnostics.some(d => d.code === DIAGNOSTIC_CODES.EVAL_INTERSECTION_MISSING));

  const smooth = analyzeTsqx('~triangle A B C\nA..B..C\n');
  assert.equal(smooth.supported, false);
  assert.ok(smooth.diagnostics.some(d => d.code === DIAGNOSTIC_CODES.UNSUPPORTED_SMOOTH_PATH && d.fallbackRequired));

  const imperative = analyzeTsqx('~triangle A B C\n!for (int i = 0; i < 3; ++i) draw((i,0)--(i,1));\n');
  assert.equal(imperative.supported, false);
  assert.ok(imperative.diagnostics.some(d => d.code === DIAGNOSTIC_CODES.UNSUPPORTED_RAW_ASYMPTOTE && d.fallbackRequired));

  const failingChecks = analyzeTsqx([
    'A = (0, 0)',
    'B = (2, 0)',
    'C = (0, 1)',
    'D = (2, 2)',
    '!check_perp(A, B, A, D, "perp");',
    '!check_parallel(A, B, A, C, "para");',
    '!check_collinear(A, B, C, "col");',
    '!check_on_circle(D, A, B, "on_circle");',
    '!check_cyclic(A, B, C, D, "cyclic");',
    '!check_equal_dist(A, B, A, C, "eq_dist");',
    'A--B--C--D',
  ].join('\n'));
  assert.equal(failingChecks.supported, true);
  assert.equal(failingChecks.nativeResult.assertions.length, 6);
  assert.deepEqual(
    failingChecks.diagnostics.filter(d => d.code === DIAGNOSTIC_CODES.EVAL_ASSERTION_FAILED).map(d => d.line),
    [5, 6, 7, 8, 9, 10]
  );

  const syntax = analyzeTsqx('A = (0, 0)\nH = foot A B\n');
  assert.equal(syntax.supported, false);
  assert.ok(syntax.diagnostics.some(d => d.code === DIAGNOSTIC_CODES.SYNTAX_ERROR && d.line === 2));

  const lint = analyzeTsqx('~triangle A B C\nA--B dashed blue\n');
  assert.ok(lint.diagnostics.some(d => d.code === DIAGNOSTIC_CODES.LINT_MISSING_PEN_SLASH && d.line === 2));
});

test('preserves exact UTF-16 source spans on CRLF documents', () => {
  const source = [
    '~triangle A B C',
    'P 45 = (1.5, -2) # keep comment',
    'M = midpoint A--B',
    'A--B--C--cycle / fill1 / given # outline comment',
  ].join('\r\n') + '\r\n';
  const doc = parseTsqxDocument(source);
  assert.equal(doc.syntaxError, undefined);
  for (const stmt of doc.statements) {
    const lineInfo = doc.lines[stmt.line - 1];
    assert.equal(source.slice(stmt.codeSpan.startOffset, stmt.codeSpan.endOffset), lineInfo.text.split('#', 1)[0].trim());
    if (stmt.commentSpan) {
      assert.ok(source.slice(stmt.commentSpan.startOffset, stmt.commentSpan.endOffset).startsWith('#'));
    }
    if (stmt.kind === 'point') {
      assert.equal(source.slice(stmt.nameSpan.startOffset, stmt.nameSpan.endOffset), stmt.name);
      assert.equal(source.slice(stmt.expressionSpan.startOffset, stmt.expressionSpan.endOffset), stmt.expressionText);
      if (stmt.directionSpan) {
        assert.equal(source.slice(stmt.directionSpan.startOffset, stmt.directionSpan.endOffset), stmt.directionText);
      }
    }
    if (stmt.kind === 'draw') {
      assert.equal(source.slice(stmt.expressionSpan.startOffset, stmt.expressionSpan.endOffset), stmt.expressionText);
      if (stmt.fillSpan) {
        assert.equal(source.slice(stmt.fillSpan.startOffset, stmt.fillSpan.endOffset), stmt.fillText);
      }
      if (stmt.outlineSpan) {
        assert.equal(source.slice(stmt.outlineSpan.startOffset, stmt.outlineSpan.endOffset), stmt.outlineText);
      }
    }
  }
});

test('dependency graph tracks dependencies, transitive dependents, and editability rules', () => {
  const source = [
    '~triangle A B C',
    'P = (0.5, 0.5)',
    'Q = dir 120',
    'M 90 = midpoint P--Q',
    '!path w = CP P Q;',
    'R = foot M A B',
    'P--M--R / aux',
  ].join('\n');
  const doc = parseTsqxDocument(source);
  const graph = buildDependencyGraph(doc);

  assert.equal(graph.byId['point:A'].editabilityReason, 'template-generated');
  assert.equal(graph.byId['point:A'].editable, false);
  assert.equal(graph.byId['point:A'].editableSpans.length, 0);

  assert.equal(graph.byId['point:P'].editabilityReason, 'free-coords');
  assert.equal(graph.byId['point:P'].editable, true);

  assert.equal(graph.byId['point:Q'].editabilityReason, 'free-dir');
  assert.equal(graph.byId['point:Q'].editable, true);

  assert.equal(graph.byId['point:M'].editabilityReason, 'constructed');
  assert.equal(graph.byId['point:M'].editable, false);
  assert.ok(graph.byId['point:M'].editableSpans.some(s => s.kind === 'label-direction'));
  assert.deepEqual(graph.byId['point:M'].dependsOn, ['point:P', 'point:Q']);

  assert.equal(graph.byId['raw:L5'].editabilityReason, 'raw-asymptote');
  assert.equal(graph.byId['raw:L5'].editable, false);

  const downstream = new Set(getTransitiveDependents(graph, 'point:P'));
  assert.ok(downstream.has('point:M'));
  assert.ok(downstream.has('point:R'));
  assert.ok(downstream.has('raw:L5'));
  assert.ok(downstream.has('draw:L7'));
  assert.ok(!downstream.has('point:Q'));
});

test('minimal source patches preserve formatting/comments/CRLF and undo byte-for-byte', () => {
  const source = [
    '~triangle A B C',
    'P 45 = (1, 2) # keep this comment',
    'Q = dir 120',
    'M 90 = midpoint A--P # constructed',
    'A--P / aux # draw comment',
    'B--C',
  ].join('\r\n') + '\r\n';

  // 1. Update label direction on constructed point (allowed!)
  const dirPatch = createEditPatch(source, { kind: 'setLabelDirection', targetIdOrSymbol: 'M', direction: '2S3E' });
  assert.equal(dirPatch.ok, true);
  assert.equal(
    dirPatch.source,
    source.replace('M 90 = midpoint A--P # constructed', 'M 2S3E = midpoint A--P # constructed')
  );
  assert.equal(applyTextPatches(dirPatch.source!, dirPatch.inversePatches).source, source);

  // 2. Update free coords point
  const coordPatch = createEditPatch(source, { kind: 'setFreePoint', targetIdOrSymbol: 'P', value: { kind: 'coords', x: 1.25, y: -0 } });
  assert.equal(coordPatch.ok, true);
  assert.equal(
    coordPatch.source,
    source.replace('P 45 = (1, 2) # keep this comment', 'P 45 = (1.25, 0) # keep this comment')
  );
  assert.equal(applyTextPatches(coordPatch.source!, coordPatch.inversePatches).source, source);

  // 3. Update free dir point
  const anglePatch = createEditPatch(source, { kind: 'setFreePoint', targetIdOrSymbol: 'Q', value: { kind: 'dir', angleDeg: 135.5 } });
  assert.equal(anglePatch.ok, true);
  assert.equal(anglePatch.source, source.replace('Q = dir 120', 'Q = dir 135.5'));
  assert.equal(applyTextPatches(anglePatch.source!, anglePatch.inversePatches).source, source);

  // 4. Update draw style preserving comment and CRLF
  const stylePatch = createEditPatch(source, { kind: 'setDrawStyle', targetId: 'draw:L5', fill: 'fill1', outline: 'key' });
  assert.equal(stylePatch.ok, true);
  assert.equal(
    stylePatch.source,
    source.replace('A--P / aux # draw comment', 'A--P / fill1 / key # draw comment')
  );
  assert.equal(applyTextPatches(stylePatch.source!, stylePatch.inversePatches).source, source);

  // 5. Insert style on unstyled draw statement
  const insertPatch = createEditPatch(source, { kind: 'setDrawStyle', targetId: 'draw:L6', outline: 'circ2' });
  assert.equal(insertPatch.ok, true);
  assert.equal(insertPatch.source, source.replace('B--C\r\n', 'B--C / circ2\r\n'));
  assert.equal(applyTextPatches(insertPatch.source!, insertPatch.inversePatches).source, source);

  // 6. Reject constructed / template targets
  const badConstructed = createEditPatch(source, { kind: 'setFreePoint', targetIdOrSymbol: 'M', value: { kind: 'coords', x: 0, y: 0 } });
  assert.equal(badConstructed.ok, false);
  assert.equal(badConstructed.diagnostic?.code, DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET);

  const badTemplate = createEditPatch(source, { kind: 'setLabelDirection', targetIdOrSymbol: 'A', direction: 'NE' });
  assert.equal(badTemplate.ok, false);
  assert.equal(badTemplate.diagnostic?.code, DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET);

  // 7. Reject stale precondition
  const stale = applyTextPatches(source, [{
    startOffset: 0,
    endOffset: 5,
    expectedText: 'WRONG',
    newText: 'NOPE!',
  }]);
  assert.equal(stale.ok, false);
  assert.equal(stale.diagnostic?.code, DIAGNOSTIC_CODES.PATCH_PRECONDITION_FAILED);
});

test('real sibling tsqx-guide figures validate cleanly through core analyzeTsqx (when present)', () => {
  const figDir = path.resolve(__dirname, '../../../tsqx-guide/book/examples/figures');
  if (!fs.existsSync(figDir)) {
    return;
  }

  const declarative = [
    'fig1.tsqx',
    'fig2.tsqx',
    'fig3.tsqx',
    'fig4_ninepoint.tsqx',
    'fig5_radical_axis.tsqx',
    'fig6_tangents_other.tsqx',
    'fig7_harmonic.tsqx',
    'theme_demo.tsqx',
  ];
  for (const file of declarative) {
    const fullPath = path.join(figDir, file);
    if (!fs.existsSync(fullPath)) {
      continue;
    }
    const source = fs.readFileSync(fullPath, 'utf8');
    const res = analyzeTsqx(source, { theme: 'auto', extraArgs: ['-p'] });
    assert.equal(res.supported, true, `${file} failed: ${res.fallbackReason}`);
    assert.equal(res.nativeResult.assertions.length, 0, `${file} assertion failed: ${JSON.stringify(res.nativeResult.assertions)}`);
    assert.ok(res.svg?.startsWith('<svg '), `${file} missing SVG`);
  }

  const fig8Path = path.join(figDir, 'fig8_solver_assert.tsqx');
  if (fs.existsSync(fig8Path)) {
    const fig8 = analyzeTsqx(fs.readFileSync(fig8Path, 'utf8'), { theme: 'auto', extraArgs: ['-p'] });
    assert.equal(fig8.supported, false);
    assert.ok(fig8.diagnostics.some(d => d.code === DIAGNOSTIC_CODES.UNSUPPORTED_RAW_ASYMPTOTE && d.fallbackRequired));
  }
});

test('native evaluation refuses fractional path indices and discarded Asymptote arguments', () => {
  const source = 'A = (0,0)\nB = (2,0)\n';
  assert.equal(analyzeTsqx(source + '!pair M = point(A--B,1);').supported, true);
  for (const raw of ['pair M = point(A--B,0.5);', 'draw(A--B,red,Arrow);', 'pair M = A B;']) {
    const result = analyzeTsqx(source + '!' + raw);
    assert.equal(result.supported, false, raw);
    assert.equal(result.svg, undefined);
  }
});

test('editing preserves header trivia and rejects invalid tokens, numbers and offsets', () => {
  const source = 'A  NE   d = (0,0)\r\n';
  const change = (direction: string) => createEditPatch(source, { kind: 'setLabelDirection', targetIdOrSymbol: 'A', direction });
  assert.equal(change('S').source, 'A  S   d = (0,0)\r\n');
  for (const token of ['NNE', '2NS', '..R.']) {
    assert.equal(change(token).ok, false);
  }
  assert.equal(createEditPatch(source, { kind: 'setFreePoint', targetIdOrSymbol: 'A', value: { kind: 'coords', x: NaN, y: 1 } }).ok, false);
  assert.equal(applyTextPatches(source, [{ startOffset: NaN, endOffset: 0, expectedText: '', newText: 'x' }]).ok, false);
});
