import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as nodeCore from '../core';

test('browser ESM bundle contains zero Node/VS Code/Electron/SwiftUI references', () => {
  const browserDir = path.resolve(__dirname, '../../out-browser');
  assert.ok(fs.existsSync(browserDir), 'Expected out-browser/ to be built by npm run compile');
  const jsFiles = fs.readdirSync(browserDir).filter(f => f.endsWith('.js')).sort();
  assert.ok(jsFiles.length >= 10, `Expected core ESM modules, found ${jsFiles.length}`);

  const forbidden = [
    /\bfrom\s+['"]node:/,
    /\bfrom\s+['"]vscode['"]/,
    /\bfrom\s+['"]electron['"]/i,
    /\bSwiftUI\b/,
    /\brequire\s*\(/,
    /\bBuffer\b/,
    /\bprocess\b/,
    /\b__dirname\b/,
    /\b__filename\b/,
  ];
  for (const file of jsFiles) {
    const content = fs.readFileSync(path.join(browserDir, file), 'utf8');
    for (const re of forbidden) {
      assert.equal(re.test(content), false, `${file} matched forbidden pattern ${re}`);
    }
  }
});

test('browser ESM core produces identical scene, SVG, diagnostics, dependencies, and patches as Node core', async () => {
  const browserEntry = path.resolve(__dirname, '../../out-browser/browser.js');
  // Keep dynamic ESM import opaque to TypeScript CJS compilation.
  const dynamicImport = new Function('u', 'return import(u);') as (url: string) => Promise<typeof nodeCore>;
  const browserCore = await dynamicImport(pathToFileURL(browserEntry).href);

  const corpus = [
    {
      name: 'triangle-and-labels',
      source: '~triangle A B C\nH 165 = orthocenter A B C\nO 15 = circumcenter A B C\nD 270 = foot H B C\ncircumcircle A B C / circ\nA--B--C--cycle / fill1 / given\nO--H / key\nrightanglemark A D C / mark\n',
    },
    {
      name: 'circles-intersections',
      source: 'O = (0, 0)\nA = (1, 0)\n!path w = circle(O, 1);\nX = IP (CR A 1) (CR O 1)\nY = OP (CR A 1) (CR O 1)\nw / circ\nX--Y / key\n',
    },
    {
      name: 'degeneracy-collinear',
      source: 'A = (0, 0)\nB = (1, 0)\nC = (2, 0)\nO = circumcenter A B C\nO--A\n',
    },
    {
      name: 'failing-assertion',
      source: 'A = (0, 0)\nB = (2, 0)\nC = (1, 1)\n!check_perp(A, B, A, C, "not perp");\nA--B--C--cycle / given\n',
    },
    {
      name: 'legacy-evan',
      source: '~triangle A B C\nA--B / maintri\nB--C / claim\n',
    },
    {
      name: 'smooth-fallback',
      source: '~triangle A B C\nA..B..C\n',
    },
    {
      name: 'imperative-fallback',
      source: '~triangle A B C\n!for (int i = 0; i < 3; ++i) draw((i, 0)--(i, 1));\n',
    },
  ];

  for (const item of corpus) {
    const opts = { theme: item.name === 'legacy-evan' ? 'evan' as const : 'auto' as const, extraArgs: ['-p'] };
    const n = nodeCore.analyzeTsqx(item.source, opts);
    const b = browserCore.analyzeTsqx(item.source, opts);

    assert.equal(b.apiVersion, n.apiVersion, item.name);
    assert.equal(b.supported, n.supported, item.name);
    assert.equal(b.theme, n.theme, item.name);
    assert.equal(b.fallbackReason, n.fallbackReason, item.name);
    assert.equal(b.transpiled?.asy, n.transpiled?.asy, item.name);
    assert.deepEqual(
      b.transpiled ? [...b.transpiled.lineMap.entries()] : undefined,
      n.transpiled ? [...n.transpiled.lineMap.entries()] : undefined,
      item.name
    );
    assert.deepEqual(b.transpiled?.literalSpans, n.transpiled?.literalSpans, item.name);
    assert.deepEqual(b.scene, n.scene, item.name);
    assert.equal(b.svg, n.svg, item.name);
    assert.deepEqual(b.missingLabels, n.missingLabels, item.name);
    assert.deepEqual(b.dependencies, n.dependencies, item.name);
    assert.deepEqual(b.diagnostics, n.diagnostics, item.name);

    if (b.scene) {
      const pdfBytes = browserCore.renderNativePdfBytes(b.scene);
      assert.ok(pdfBytes instanceof Uint8Array);
      assert.ok(new TextDecoder().decode(pdfBytes).startsWith('%PDF-1.4\n'));
    }
  }

  const editable = 'P 45 = (1, 2) # note\nM = midpoint P--(0, 0)\nP--M / aux\n';
  const intent = { kind: 'setFreePoint' as const, targetIdOrSymbol: 'P', value: { kind: 'coords' as const, x: 2.5, y: -1.5 } };
  assert.deepEqual(browserCore.createEditPatch(editable, intent), nodeCore.createEditPatch(editable, intent));

  assert.equal(browserCore.isCompassDirection('NE'), nodeCore.isCompassDirection('NE'));
  assert.equal(browserCore.isCompassDirection('45'), nodeCore.isCompassDirection('45'));
  assert.deepEqual(
    browserCore.encodeLabelDirection(15, 0, { offsetPt: 8.5, preferCompass: true }),
    nodeCore.encodeLabelDirection(15, 0, { offsetPt: 8.5, preferCompass: true })
  );
  const labelIntent = { kind: 'setLabelDirection' as const, targetIdOrSymbol: 'point:M', direction: '2R135' };
  assert.deepEqual(
    browserCore.createEditPatch(editable, labelIntent),
    nodeCore.createEditPatch(editable, labelIntent)
  );
  const analyzedNode = nodeCore.analyzeTsqx(editable);
  const analyzedBrowser = browserCore.analyzeTsqx(editable);
  assert.deepEqual(
    analyzedBrowser.scene?.labels.map(l => ({ targetId: l.targetId, editable: l.editable, directionText: l.directionText })),
    analyzedNode.scene?.labels.map(l => ({ targetId: l.targetId, editable: l.editable, directionText: l.directionText }))
  );
  assert.deepEqual(
    analyzedBrowser.scene?.dots.map(d => ({
      targetId: d.targetId,
      editable: d.editable,
      freePointKind: d.freePointKind,
      readOnlyReason: d.readOnlyReason,
      dependentCount: d.dependentCount,
    })),
    analyzedNode.scene?.dots.map(d => ({
      targetId: d.targetId,
      editable: d.editable,
      freePointKind: d.freePointKind,
      readOnlyReason: d.readOnlyReason,
      dependentCount: d.dependentCount,
    }))
  );
  assert.match(analyzedBrowser.svg ?? '', /data-tsqx-min-x="/);
  assert.match(analyzedBrowser.svg ?? '', /data-tsqx-scale="/);

  assert.deepEqual(
    browserCore.encodeFreePointValue('coords', 1.234, -2.567, { fineStep: false }),
    nodeCore.encodeFreePointValue('coords', 1.234, -2.567, { fineStep: false })
  );
  assert.deepEqual(
    browserCore.encodeFreePointValue('dir', 1, 1, { fineStep: true }),
    nodeCore.encodeFreePointValue('dir', 1, 1, { fineStep: true })
  );
  const nodeSession = nodeCore.createFreePointDragSession(editable, 'point:P');
  const browserSession = browserCore.createFreePointDragSession(editable, 'point:P');
  assert.equal(browserSession.ok, true);
  assert.equal(nodeSession.ok, true);
  if (nodeSession.ok && browserSession.ok) {
    assert.deepEqual(browserSession.session.initialLayout, nodeSession.session.initialLayout);
    const nFrame = nodeSession.session.previewAt(2.5, -1.5);
    const bFrame = browserSession.session.previewAt(2.5, -1.5);
    assert.equal(bFrame.ok, nFrame.ok);
    if (nFrame.ok && bFrame.ok) {
      assert.equal(bFrame.svg, nFrame.svg);
      assert.equal(bFrame.patchedSource, nFrame.patchedSource);
      assert.deepEqual(bFrame.branchSwitches, nFrame.branchSwitches);
    }
  }
  const prevHits = [
    { key: 'L1:IP:0', sourceLine: 1, op: 'IP' as const, point: { x: 0, y: 1 }, candidates: [{ x: 0, y: 1 }, { x: 0, y: -1 }], selectedIndex: 0 },
  ];
  const swappedHits = [
    { key: 'L1:IP:0', sourceLine: 1, op: 'IP' as const, point: { x: 0, y: -1 }, candidates: [{ x: 0, y: -1 }, { x: 0, y: 1 }], selectedIndex: 0 },
  ];
  assert.deepEqual(
    browserCore.detectIntersectionBranchSwitches(prevHits, swappedHits),
    nodeCore.detectIntersectionBranchSwitches(prevHits, swappedHits)
  );

  // LEY-15 inspector & semantic style parity
  const styleDoc = '# keep\n~triangle A B C\nA--B--C--cycle / fill1 / given\ncircumcircle A B C / circ\nP = (0, 0)\nQ = (1, 1)\nP--Q / blue\n!draw((0, 0)--(1, 0), red);\n';
  assert.deepEqual(
    browserCore.getSemanticStyleCatalog('okabe-ito'),
    nodeCore.getSemanticStyleCatalog('okabe-ito')
  );
  assert.deepEqual(
    browserCore.getSemanticStyleCatalog('evan'),
    nodeCore.getSemanticStyleCatalog('evan')
  );
  assert.deepEqual(
    browserCore.inspectTsqxObject(styleDoc, 'draw:L3', { theme: 'okabe-ito' }),
    nodeCore.inspectTsqxObject(styleDoc, 'draw:L3', { theme: 'okabe-ito' })
  );
  assert.deepEqual(
    browserCore.inspectTsqxObject(styleDoc, 'raw:L8', { theme: 'okabe-ito' }),
    nodeCore.inspectTsqxObject(styleDoc, 'raw:L8', { theme: 'okabe-ito' })
  );
  assert.deepEqual(
    browserCore.computeDrawStyleEdit(styleDoc, 'draw:L7', { outlineRole: 'key' }),
    nodeCore.computeDrawStyleEdit(styleDoc, 'draw:L7', { outlineRole: 'key' })
  );
  const styleAnalyzedNode = nodeCore.analyzeTsqx(styleDoc, { theme: 'okabe-ito' });
  const styleAnalyzedBrowser = browserCore.analyzeTsqx(styleDoc, { theme: 'okabe-ito' });
  assert.deepEqual(
    styleAnalyzedBrowser.scene?.shapes.map(s => ({
      targetId: s.targetId,
      editable: s.editable,
      readOnlyReason: s.readOnlyReason,
      shapeKind: s.shapeKind,
    })),
    styleAnalyzedNode.scene?.shapes.map(s => ({
      targetId: s.targetId,
      editable: s.editable,
      readOnlyReason: s.readOnlyReason,
      shapeKind: s.shapeKind,
    }))
  );

  // LEY-16 constraints & degeneracy parity
  assert.deepEqual(browserCore.DEFAULT_GEOMETRY_TOLERANCES, nodeCore.DEFAULT_GEOMETRY_TOLERANCES);
  assert.equal(browserCore.NUMERICAL_CHECK_DISCLAIMER, nodeCore.NUMERICAL_CHECK_DISCLAIMER);
  const checkSrc = 'A = (0, 0)\nB = (2, 0)\nC = (1, 0.005)\nO = circumcenter A B C\n!check_perp(A, B, A, C, "not perp");\nO--A--B--C--cycle\n';
  assert.deepEqual(
    browserCore.evaluateGeometryConstraints(checkSrc),
    nodeCore.evaluateGeometryConstraints(checkSrc)
  );
  assert.deepEqual(
    browserCore.analyzeTsqx(checkSrc).constraintReport,
    nodeCore.analyzeTsqx(checkSrc).constraintReport
  );

  // LEY-17 locus prototype & proof blueprint parity
  assert.deepEqual(browserCore.OLYMPIAD_LOCUS_PROTOTYPES, nodeCore.OLYMPIAD_LOCUS_PROTOTYPES);
  const proto = nodeCore.OLYMPIAD_LOCUS_PROTOTYPES[0];
  const nodeLocus = nodeCore.sampleParameterLocus(proto.source, proto.sweep, proto.trackSymbols);
  const browserLocus = browserCore.sampleParameterLocus(proto.source, proto.sweep, proto.trackSymbols);
  assert.deepEqual(browserLocus, nodeLocus);
  const protoAnalyzed = nodeCore.analyzeTsqx(proto.source);
  if (protoAnalyzed.scene) {
    const layout = nodeCore.renderNativeSvg(protoAnalyzed.scene).layout;
    assert.equal(
      browserCore.renderLocusSvgOverlay(browserLocus.lociBySymbol.M, layout),
      nodeCore.renderLocusSvgOverlay(nodeLocus.lociBySymbol.M, layout)
    );
  }
  assert.deepEqual(
    browserCore.extractSymbolicProofBlueprint(nodeCore.OLYMPIAD_LOCUS_PROTOTYPES[1].source),
    nodeCore.extractSymbolicProofBlueprint(nodeCore.OLYMPIAD_LOCUS_PROTOTYPES[1].source)
  );
});
