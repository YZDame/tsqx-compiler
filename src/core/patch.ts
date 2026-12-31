import { parseTsqxDocument, type ParsedDrawStatement, type ParsedPointStatement, type TranspileOptions } from './transpiler.js';
import {
  DIAGNOSTIC_CODES,
  type EditIntent,
  type EncodedLabelDirection,
  type FreePointDragEncodeOptions,
  type FreePointEditValue,
  type LabelDragEncodeOptions,
  type PatchResult,
  type TextPatch,
} from './types.js';

const LABEL_DIRECTION_RE = /^(?:[NS][EW]?|[EW]|\d+|(?:\d+\.?\d*|\.\d+)R(?:\d+\.?\d*|\.\d+)|(?:\d+(?:[NS][EW]?|[EW]))+)$/;
const COMPASS_DIRECTION_RE = /^(?:[NS][EW]?|[EW])$/;
const ZERO_RADIUS_RE = /^0+(?:\.0+)?R/i;
const COMPASS_BY_ANGLE: Readonly<Record<number, string>> = {
  0: 'E',
  45: 'NE',
  90: 'N',
  135: 'NW',
  180: 'W',
  225: 'SW',
  270: 'S',
  315: 'SE',
};

export function isCompassDirection(token?: string): boolean {
  return Boolean(token && COMPASS_DIRECTION_RE.test(token));
}

export function encodeLabelDirection(
  dxMathPt: number,
  dyMathPt: number,
  options: LabelDragEncodeOptions = {}
): EncodedLabelDirection {
  const offsetPt = options.offsetPt ?? 8.5;
  const angleStepDeg = options.angleStepDeg ?? 5;
  const preferCompass = options.preferCompass ?? false;
  const radialThreshold = options.radialThreshold ?? 1.35;
  const maxRadiusFactor = options.maxRadiusFactor ?? 5;

  const step = Number.isFinite(angleStepDeg) && angleStepDeg > 0 ? angleStepDeg : 5;
  const dist = Math.hypot(dxMathPt, dyMathPt);

  let angleDeg = 90;
  let radiusFactor = 1;
  if (Number.isFinite(dxMathPt) && Number.isFinite(dyMathPt) && dist >= 1e-6) {
    const rawDeg = ((Math.atan2(dyMathPt, dxMathPt) * 180) / Math.PI % 360 + 360) % 360;
    const snapped = Math.round(rawDeg / step) * step;
    angleDeg = ((snapped % 360) + 360) % 360;
    if (angleDeg === 360) {
      angleDeg = 0;
    }
    const rawRadius = dist / Math.max(1e-6, offsetPt);
    if (rawRadius > radialThreshold) {
      radiusFactor = Math.min(maxRadiusFactor, Math.max(1.4, Math.round(rawRadius * 10) / 10));
    }
  }

  let token: string;
  if (radiusFactor > 1) {
    token = `${formatNumber(radiusFactor, 1)}R${angleDeg}`;
  } else if (preferCompass && Object.hasOwn(COMPASS_BY_ANGLE, angleDeg)) {
    token = COMPASS_BY_ANGLE[angleDeg];
  } else {
    token = String(angleDeg);
  }

  const rad = (angleDeg * Math.PI) / 180;
  return {
    token,
    angleDeg,
    radiusFactor,
    direction: {
      x: radiusFactor * Math.cos(rad),
      y: radiusFactor * Math.sin(rad),
    },
  };
}

export function encodeFreePointValue(
  kind: 'coords' | 'dir',
  worldX: number,
  worldY: number,
  options: FreePointDragEncodeOptions = {}
): { value: FreePointEditValue; displayText: string } {
  if (kind === 'coords') {
    const precision = options.precision ?? (options.fineStep ? 3 : 2);
    const step = options.gridStep && Number.isFinite(options.gridStep) && options.gridStep > 0
      ? options.gridStep
      : 0;
    const sanitize = (v: number) => {
      if (!Number.isFinite(v)) {
        return 0;
      }
      return step > 0 ? Math.round(v / step) * step : v;
    };
    const xVal = Number(formatNumber(sanitize(worldX), precision));
    const yVal = Number(formatNumber(sanitize(worldY), precision));
    return {
      value: { kind: 'coords', x: xVal, y: yVal, precision },
      displayText: `(${formatNumber(xVal, precision)}, ${formatNumber(yVal, precision)})`,
    };
  }

  const dist = Math.hypot(worldX, worldY);
  const precision = options.precision ?? (options.fineStep ? 1 : 0);
  const step = options.angleStepDeg && Number.isFinite(options.angleStepDeg) && options.angleStepDeg > 0
    ? options.angleStepDeg
    : (options.fineStep ? 0.1 : 1);
  let angleDeg = 0;
  if (Number.isFinite(worldX) && Number.isFinite(worldY) && dist >= 1e-6) {
    const rawDeg = ((Math.atan2(worldY, worldX) * 180) / Math.PI % 360 + 360) % 360;
    const snapped = Math.round(rawDeg / step) * step;
    angleDeg = ((snapped % 360) + 360) % 360;
    if (Math.abs(angleDeg - 360) < 1e-9 || angleDeg === 360) {
      angleDeg = 0;
    }
  }
  const formatted = formatNumber(angleDeg, precision);
  const numericAngle = formatted === '360' ? 0 : Number(formatted);
  const displayAngle = formatNumber(numericAngle, precision);
  return {
    value: { kind: 'dir', angleDeg: numericAngle, precision },
    displayText: `dir ${displayAngle}`,
  };
}

function formatNumber(value: number, precision = 4): string {
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid non-finite number: ${value}`);
  }
  const fixed = value.toFixed(precision);
  const trimmed = fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
  return trimmed === '-0' || trimmed === '' ? '0' : trimmed;
}

function failPatch(code: PatchResult['diagnostic'] extends undefined ? never : NonNullable<PatchResult['diagnostic']>['code'], message: string, line?: number, objectId?: string): PatchResult {
  return {
    ok: false,
    patches: [],
    inversePatches: [],
    diagnostic: {
      code,
      severity: 'error',
      stage: 'patch',
      message,
      line,
      objectId,
    },
  };
}

export function applyTextPatches(source: string, patches: readonly TextPatch[]): PatchResult {
  if (patches.length === 0) {
    return { ok: true, source, patches: [], inversePatches: [] };
  }

  const orderedAsc = [...patches].sort((a, b) => a.startOffset - b.startOffset || a.endOffset - b.endOffset);
  for (let i = 0; i < orderedAsc.length; i += 1) {
    const patch = orderedAsc[i];
    if (
      !Number.isSafeInteger(patch.startOffset) || !Number.isSafeInteger(patch.endOffset) ||
      patch.startOffset < 0 ||
      patch.endOffset < patch.startOffset ||
      patch.endOffset > source.length
    ) {
      return failPatch(
        DIAGNOSTIC_CODES.PATCH_PRECONDITION_FAILED,
        `Patch offset [${patch.startOffset}, ${patch.endOffset}] is out of range for source length ${source.length}.`,
        patch.span?.line
      );
    }
    if (i > 0 && patch.startOffset < orderedAsc[i - 1].endOffset) {
      return failPatch(
        DIAGNOSTIC_CODES.PATCH_PRECONDITION_FAILED,
        `Overlapping patches at offset ${patch.startOffset}.`,
        patch.span?.line
      );
    }
    const actual = source.slice(patch.startOffset, patch.endOffset);
    if (actual !== patch.expectedText) {
      return failPatch(
        DIAGNOSTIC_CODES.PATCH_PRECONDITION_FAILED,
        `Precondition mismatch at offset [${patch.startOffset}, ${patch.endOffset}]: expected "${patch.expectedText}", found "${actual}".`,
        patch.span?.line
      );
    }
  }

  // Apply from highest offset to lowest so earlier offsets remain valid.
  let updated = source;
  for (let i = orderedAsc.length - 1; i >= 0; i -= 1) {
    const p = orderedAsc[i];
    updated = updated.slice(0, p.startOffset) + p.newText + updated.slice(p.endOffset);
  }

  // Build inverse patches in post-edit coordinate space so applying them restores `source` byte-for-byte.
  let delta = 0;
  const inversePatches: TextPatch[] = orderedAsc.map(p => {
    const nextStart = p.startOffset + delta;
    const nextEnd = nextStart + p.newText.length;
    delta += p.newText.length - (p.endOffset - p.startOffset);
    return {
      startOffset: nextStart,
      endOffset: nextEnd,
      expectedText: p.newText,
      newText: p.expectedText,
      span: p.span,
    };
  });

  return {
    ok: true,
    source: updated,
    patches: orderedAsc,
    inversePatches,
  };
}

function findPointTarget(source: string, targetIdOrSymbol: string, options?: TranspileOptions): {
  doc: ReturnType<typeof parseTsqxDocument>;
  point?: ParsedPointStatement;
  error?: PatchResult;
} {
  const doc = parseTsqxDocument(source, options);
  if (doc.syntaxError) {
    return {
      doc,
      error: failPatch(
        DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET,
        `Cannot patch document with syntax error on line ${doc.syntaxError.line}: ${doc.syntaxError.message}`,
        doc.syntaxError.line
      ),
    };
  }

  // First pass: exact object ID match (disambiguates redefined/duplicate point names like point:P vs point:P#2).
  for (const stmt of doc.statements) {
    if (stmt.kind === 'point' && stmt.id === targetIdOrSymbol) {
      return { doc, point: stmt };
    }
    if (stmt.kind === 'special') {
      const specialPoint = stmt.points.find(p => p.id === targetIdOrSymbol);
      if (specialPoint) {
        return {
          doc,
          error: failPatch(
            DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET,
            `Point "${specialPoint.name}" is generated by ~${stmt.macro} and is read-only.`,
            stmt.line,
            specialPoint.id
          ),
        };
      }
    }
    if (stmt.kind === 'raw' && stmt.id === targetIdOrSymbol) {
      return {
        doc,
        error: failPatch(
          DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET,
          `Target "${targetIdOrSymbol}" is defined by raw Asymptote and is read-only.`,
          stmt.line,
          stmt.id
        ),
      };
    }
  }

  // Second pass: symbol fallback (keeps latest-definition semantics for bare symbol callers).
  const normalizedSymbol = targetIdOrSymbol.replaceAll("'", '_prime').replaceAll('&', '_asterisk');
  let matchedPoint: ParsedPointStatement | undefined;
  for (const stmt of doc.statements) {
    if (stmt.kind === 'point') {
      if (stmt.asyName === normalizedSymbol || stmt.name === targetIdOrSymbol) {
        matchedPoint = stmt;
      }
    } else if (stmt.kind === 'special') {
      for (const p of stmt.points) {
        if (p.asyName === normalizedSymbol || p.name === targetIdOrSymbol) {
          return {
            doc,
            error: failPatch(
              DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET,
              `Point "${p.name}" is generated by ~${stmt.macro} and is read-only.`,
              stmt.line,
              p.id
            ),
          };
        }
      }
    } else if (stmt.kind === 'raw' && stmt.declaredName === normalizedSymbol) {
      return {
        doc,
        error: failPatch(
          DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET,
          `Target "${targetIdOrSymbol}" is defined by raw Asymptote and is read-only.`,
          stmt.line,
          stmt.id
        ),
      };
    }
  }

  if (!matchedPoint) {
    return {
      doc,
      error: failPatch(
        DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET,
        `Target point "${targetIdOrSymbol}" was not found or is read-only.`
      ),
    };
  }

  return { doc, point: matchedPoint };
}

function findDrawTarget(source: string, targetId: string, options?: TranspileOptions): {
  doc: ReturnType<typeof parseTsqxDocument>;
  draw?: ParsedDrawStatement;
  error?: PatchResult;
} {
  const doc = parseTsqxDocument(source, options);
  if (doc.syntaxError) {
    return {
      doc,
      error: failPatch(
        DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET,
        `Cannot patch document with syntax error on line ${doc.syntaxError.line}: ${doc.syntaxError.message}`,
        doc.syntaxError.line
      ),
    };
  }
  const matched = doc.statements.find((s): s is ParsedDrawStatement => s.kind === 'draw' && s.id === targetId);
  if (!matched) {
    return {
      doc,
      error: failPatch(
        DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET,
        `Draw statement "${targetId}" was not found or is read-only.`
      ),
    };
  }
  return { doc, draw: matched };
}

export function createEditPatch(source: string, intent: EditIntent, options?: TranspileOptions): PatchResult {
  if (intent.kind === 'setLabelDirection') {
    if (
      intent.direction !== null
      && (!LABEL_DIRECTION_RE.test(intent.direction) || ZERO_RADIUS_RE.test(intent.direction))
    ) {
      return failPatch(
        DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET,
        `Invalid TSQX label direction token "${intent.direction}".`
      );
    }
    const found = findPointTarget(source, intent.targetIdOrSymbol, options);
    if (found.error || !found.point) {
      return found.error!;
    }
    const pt = found.point;
    if (!pt.label && !pt.directionSpan) {
      return failPatch(
        DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET,
        `Point "${pt.name}" has no label and cannot have its label direction edited.`,
        pt.line,
        pt.id
      );
    }
    if (intent.direction === null && !pt.directionSpan) {
      return { ok: true, source, patches: [], inversePatches: [] };
    }
    if (intent.direction !== null && pt.directionText === intent.direction) {
      return { ok: true, source, patches: [], inversePatches: [] };
    }

    let startOffset = pt.directionSpan?.startOffset ?? pt.nameSpan.endOffset;
    const endOffset = pt.directionSpan?.endOffset ?? startOffset;
    if (intent.direction === null && pt.directionSpan) {
      const beforeWs = source.slice(pt.nameSpan.endOffset, pt.directionSpan.startOffset);
      const afterSlice = source.slice(pt.directionSpan.endOffset, pt.equalsOffset);
      if (/^[ \t]+$/.test(beforeWs) && /^[ \t]+/.test(afterSlice)) {
        startOffset = pt.nameSpan.endOffset;
      }
    }
    const expectedText = source.slice(startOffset, endOffset);
    const newText = intent.direction === null ? '' : (pt.directionSpan ? '' : ' ') + intent.direction;
    const lineStartOffset = found.doc.lines[pt.line - 1].startOffset;
    return applyTextPatches(source, [{
      startOffset,
      endOffset,
      expectedText,
      newText,
      span: {
        line: pt.line,
        start: startOffset - lineStartOffset,
        end: endOffset - lineStartOffset,
        startOffset,
        endOffset,
      },
    }]);
  }

  if (intent.kind === 'setFreePoint') {
    const found = findPointTarget(source, intent.targetIdOrSymbol, options);
    if (found.error || !found.point) {
      return found.error!;
    }
    const pt = found.point;
    if (!pt.freePoint) {
      return failPatch(
        DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET,
        `Point "${pt.name}" is constructed from an expression and cannot be overwritten as a free point.`,
        pt.line,
        pt.id
      );
    }
    const precision = intent.value.precision ?? 4;
    const values = intent.value.kind === 'coords' ? [intent.value.x, intent.value.y] : [intent.value.angleDeg];
    if (!Number.isInteger(precision) || precision < 0 || precision > 100 || !values.every(Number.isFinite)) {
      return failPatch(DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET, 'Invalid numeric value or precision.', pt.line, pt.id);
    }
    if (intent.value.kind === 'coords') {
      if (pt.freePoint.kind !== 'coords') {
        return failPatch(
          DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET,
          `Point "${pt.name}" is defined via dir(), not numeric (x, y) coordinates.`,
          pt.line,
          pt.id
        );
      }
      const p = intent.value.precision ?? 4;
      const newText = `(${formatNumber(intent.value.x, p)}, ${formatNumber(intent.value.y, p)})`;
      const span = pt.freePoint.valueSpan;
      const expectedText = source.slice(span.startOffset, span.endOffset);
      if (newText === expectedText) {
        return { ok: true, source, patches: [], inversePatches: [] };
      }
      return applyTextPatches(source, [{
        startOffset: span.startOffset,
        endOffset: span.endOffset,
        expectedText,
        newText,
        span,
      }]);
    }
    // dir angle
    if (pt.freePoint.kind !== 'dir') {
      return failPatch(
        DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET,
        `Point "${pt.name}" is defined via (x, y) coordinates, not dir().`,
        pt.line,
        pt.id
      );
    }
    const p = intent.value.precision ?? 4;
    const newText = formatNumber(intent.value.angleDeg, p);
    const span = pt.freePoint.angleSpan;
    const expectedText = source.slice(span.startOffset, span.endOffset);
    if (newText === expectedText) {
      return { ok: true, source, patches: [], inversePatches: [] };
    }
    return applyTextPatches(source, [{
      startOffset: span.startOffset,
      endOffset: span.endOffset,
      expectedText,
      newText,
      span,
    }]);
  }

  if ([intent.fill, intent.outline].some(style => style && /[\r\n#\/]/.test(style))) {
    return failPatch(DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET, 'Style cannot contain TSQX statement delimiters.');
  }
  // setDrawStyle
  const found = findDrawTarget(source, intent.targetId, options);
  if (found.error || !found.draw) {
    return found.error!;
  }
  const draw = found.draw;
  const startOffset = draw.expressionSpan.endOffset;
  const endOffset = draw.codeSpan.endOffset;
  const expectedText = source.slice(startOffset, endOffset);

  const nextFill = intent.fill === undefined ? draw.fillText : (intent.fill?.trim() || undefined);
  const nextOutline = intent.outline === undefined ? draw.outlineText : (intent.outline?.trim() || undefined);

  let newText = '';
  if (nextFill && nextOutline) {
    newText = ` / ${nextFill} / ${nextOutline}`;
  } else if (nextFill && !nextOutline) {
    newText = ` / ${nextFill} /`;
  } else if (!nextFill && nextOutline) {
    newText = ` / ${nextOutline}`;
  }

  if (newText === expectedText) {
    return { ok: true, source, patches: [], inversePatches: [] };
  }

  return applyTextPatches(source, [{
    startOffset,
    endOffset,
    expectedText,
    newText,
    span: {
      line: draw.line,
      start: draw.expressionSpan.end,
      end: draw.codeSpan.end,
      startOffset,
      endOffset,
    },
  }]);
}
