import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyTextPatches,
  computeDrawStyleEdit,
  evaluateTsqxNative,
  FILL_ROLES,
  getSemanticStyleCatalog,
  inspectTsqxObject,
  PRIMARY_OUTLINE_ROLES,
  renderNativeSvg,
  transpileTsqx,
} from '../core';

test('inspects points, shapes, marks, arcs, and raw Asymptote statements with stable metadata', () => {
  const source = [
    '# header comment',
    '~triangle A B C',
    'P = (0.5, 0.25)',
    'M = midpoint A--B',
    'D = foot A B C',
    'A--B--C--cycle / fill1 / given',
    'circumcircle A B C / circ',
    'arc (0, 0) 1 0 90 / aux',
    'rightanglemark A D C / mark',
    'anglemark B A C / mark',
    'pathtick A B 2 / mark',
    'P--M / blue',
    '!draw((0, 0)--(1, 0), red);',
    '',
  ].join('\n');

  const evaluated = evaluateTsqxNative(source, { theme: 'okabe-ito', extraArgs: ['-p'] });
  assert.equal(evaluated.supported, true);
  assert.ok(evaluated.scene);

  const { svg } = renderNativeSvg(evaluated.scene);
  assert.match(svg, /data-tsqx-kind="shape"[^>]*data-tsqx-editable="true"[^>]*data-tsqx-target-id="draw:L6"[^>]*data-tsqx-role="given"[^>]*data-tsqx-shape-kind="polygon"/);
  assert.match(svg, /data-tsqx-target-id="draw:L7"[^>]*data-tsqx-shape-kind="circle"/);
  assert.match(svg, /data-tsqx-target-id="draw:L8"[^>]*data-tsqx-shape-kind="arc"/);
  assert.match(svg, /data-tsqx-target-id="draw:L9"[^>]*data-tsqx-shape-kind="mark"/);
  assert.match(svg, /data-tsqx-target-id="draw:L10"[^>]*data-tsqx-shape-kind="mark"/);
  assert.match(svg, /data-tsqx-target-id="draw:L11"[^>]*data-tsqx-shape-kind="mark"/);
  assert.match(svg, /data-tsqx-target-id="draw:L12"[^>]*data-tsqx-shape-kind="segment"/);
  assert.match(svg, /data-tsqx-editable="false"[^>]*data-tsqx-target-id="raw:L13"[^>]*data-tsqx-readonly-reason="raw-asymptote"/);

  const vertex = inspectTsqxObject(source, 'point:A', { theme: 'okabe-ito' });
  assert.equal(vertex?.objectKind, 'point');
  assert.equal(vertex?.editable, false);
  assert.equal(vertex?.readOnlyReason, 'template-generated');
  assert.equal(vertex?.point?.labelEditable, false);

  const freePt = inspectTsqxObject(source, 'point:P', { theme: 'okabe-ito' });
  assert.equal(freePt?.objectKind, 'point');
  assert.equal(freePt?.editable, true);
  assert.equal(freePt?.point?.freePointKind, 'coords');
  assert.equal(freePt?.point?.labelEditable, true);

  const constructedPt = inspectTsqxObject(source, 'point:M', { theme: 'okabe-ito' });
  assert.equal(constructedPt?.objectKind, 'point');
  assert.equal(constructedPt?.editable, false);
  assert.equal(constructedPt?.readOnlyReason, 'constructed');
  assert.equal(constructedPt?.point?.labelEditable, true);
  assert.ok(constructedPt?.dependents.includes('draw:L12'));

  const poly = inspectTsqxObject(source, 'draw:L6', { theme: 'okabe-ito' });
  assert.equal(poly?.objectKind, 'polygon');
  assert.equal(poly?.editable, true);
  assert.equal(poly?.style?.semanticFillRole, 'fill1');
  assert.equal(poly?.style?.semanticOutlineRole, 'given');
  assert.equal(poly?.style?.hasExplicitColor, false);

  const explicitSeg = inspectTsqxObject(source, 'draw:L12', { theme: 'okabe-ito' });
  assert.equal(explicitSeg?.objectKind, 'segment');
  assert.equal(explicitSeg?.style?.hasExplicitColor, true);
  assert.equal(explicitSeg?.style?.outlineText, 'blue');
  assert.equal(explicitSeg?.style?.semanticOutlineRole, undefined);

  const rawShape = inspectTsqxObject(source, 'raw:L13', { theme: 'okabe-ito' });
  assert.equal(rawShape?.objectKind, 'raw');
  assert.equal(rawShape?.editable, false);
  assert.equal(rawShape?.readOnlyReason, 'raw-asymptote');
});

test('computeDrawStyleEdit edits semantic roles and explicit pens while preserving comments, CRLF, and undo', () => {
  const source = '# top\r\n~triangle A B C\r\nA--B--C--cycle / fill1 / given # poly\r\nA--B / blue # explicit\r\ncircumcircle A B C / dashed red # styled\r\n!draw((0, 0)--(1, 1), red);\r\n';

  for (const role of PRIMARY_OUTLINE_ROLES) {
    const res = computeDrawStyleEdit(source, 'draw:L3', { outlineRole: role });
    assert.equal(res.ok, true, role);
    assert.ok(res.source?.includes(`A--B--C--cycle / fill1 / ${role} # poly\r\n`), role);
    const undone = applyTextPatches(res.source!, res.inversePatches);
    assert.equal(undone.ok, true);
    assert.equal(undone.source, source, `undo for ${role}`);
  }

  for (const fillRole of FILL_ROLES) {
    const res = computeDrawStyleEdit(source, 'draw:L3', { fillRole });
    assert.equal(res.ok, true, fillRole);
    assert.ok(res.source?.includes(`A--B--C--cycle / ${fillRole} / given # poly\r\n`), fillRole);
    const undone = applyTextPatches(res.source!, res.inversePatches);
    assert.equal(undone.ok, true);
    assert.equal(undone.source, source, `undo for ${fillRole}`);
  }

  // No-op produces zero patches
  const noop = computeDrawStyleEdit(source, 'draw:L3', { outlineRole: 'given' });
  assert.equal(noop.ok, true);
  assert.equal(noop.patches.length, 0);
  assert.equal(noop.source, source);

  // Switching explicit color to semantic role strips explicit color cleanly
  const replaceExplicit = computeDrawStyleEdit(source, 'draw:L4', { outlineRole: 'key' });
  assert.equal(replaceExplicit.ok, true);
  assert.ok(replaceExplicit.source?.includes('A--B / key # explicit\r\n'));
  assert.equal(applyTextPatches(replaceExplicit.source!, replaceExplicit.inversePatches).source, source);

  // Switching explicit styled circle preserves modifier token ("dashed")
  const replaceStyled = computeDrawStyleEdit(source, 'draw:L5', { outlineRole: 'circ2' });
  assert.equal(replaceStyled.ok, true);
  assert.ok(replaceStyled.source?.includes('circumcircle A B C / circ2 dashed # styled\r\n'));

  // Updating fillRole alone leaves explicit outline untouched
  const fillOnly = computeDrawStyleEdit(source, 'draw:L4', { fillRole: 'fill2' });
  assert.equal(fillOnly.ok, true);
  assert.ok(fillOnly.source?.includes('A--B / fill2 / blue # explicit\r\n'));

  // Clearing outline and fill cleanly
  const clearOutline = computeDrawStyleEdit(source, 'draw:L4', { outlineRole: null });
  assert.equal(clearOutline.ok, true);
  assert.ok(clearOutline.source?.includes('A--B # explicit\r\n'));
  assert.equal(applyTextPatches(clearOutline.source!, clearOutline.inversePatches).source, source);

  const clearFill = computeDrawStyleEdit(source, 'draw:L3', { fillRole: null });
  assert.equal(clearFill.ok, true);
  assert.ok(clearFill.source?.includes('A--B--C--cycle / given # poly\r\n'));

  // Explicit pen input edit and transpiled ASY verification
  const explicitPen = computeDrawStyleEdit(source, 'draw:L4', { explicitOutline: 'dashed green' });
  assert.equal(explicitPen.ok, true);
  assert.ok(explicitPen.source?.includes('A--B / dashed green # explicit\r\n'));
  const asy = transpileTsqx(explicitPen.source!, { preamble: false, terse: true });
  assert.match(asy, /dashed\s*\+\s*green|green\s*\+\s*dashed/);

  // Guardrails: reject delimiters, unknown roles, and read-only raw targets
  assert.equal(computeDrawStyleEdit(source, 'draw:L4', { explicitOutline: 'red # hack' }).ok, false);
  assert.equal(computeDrawStyleEdit(source, 'draw:L4', { explicitOutline: 'red / key' }).ok, false);
  assert.equal(computeDrawStyleEdit(source, 'draw:L4', { explicitOutline: 'red\nB--C' }).ok, false);
  assert.equal(computeDrawStyleEdit(source, 'draw:L4', { outlineRole: 'unknown-role' }).ok, false);
  assert.equal(computeDrawStyleEdit(source, 'draw:L4', { fillRole: 'unknown-fill' }).ok, false);
  assert.equal(computeDrawStyleEdit(source, 'raw:L6', { outlineRole: 'key' }).ok, false);
});

test('getSemanticStyleCatalog preserves Okabe-Ito defaults and legacy pinned theme palettes', () => {
  const okabe = getSemanticStyleCatalog('okabe-ito');
  const fromNone = getSemanticStyleCatalog('none');
  assert.deepEqual(fromNone, okabe);

  const circ2 = okabe.find(o => o.name === 'circ2');
  const mark = okabe.find(o => o.name === 'mark');
  assert.equal(circ2?.color, '#009E73');
  assert.equal(circ2?.width, 0.52);
  assert.equal(mark?.color, '#555555');
  assert.equal(mark?.width, 0.55);

  const v1 = getSemanticStyleCatalog('okabe-ito-v1');
  assert.equal(v1.find(o => o.name === 'circ2')?.width, 0.7);
  assert.equal(v1.find(o => o.name === 'mark')?.color, '#808080');
  assert.equal(v1.find(o => o.name === 'mark')?.width, 0.5);

  const evan = getSemanticStyleCatalog('evan');
  assert.equal(evan.find(o => o.name === 'maintri')?.width, 1.3);
  assert.equal(evan.find(o => o.name === 'incirc')?.color, '#FF0000');
});
