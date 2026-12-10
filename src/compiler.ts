import { spawn } from 'child_process';
import { hasExplicitTsqxSizeArg, parseTranspilerArgs, transpileTsqx, TranspileSyntaxError } from './transpiler';
import * as path from 'path';
import * as fs from 'fs';
import {
  DEFAULT_LDGEO_PATH,
  inlineLdgeoIntoAsy,
  normalizeScaleSetting,
  resolveEffectiveTheme,
  TSQX_SCALE_SIZES,
  TsqxScaleSetting,
  TsqxThemePreset,
  TsqxThemeSetting,
} from './themes';

export type CompilationStage = 'tsqx' | 'asy' | 'extension';

export interface CompilationIssue {
  severity: 'error' | 'warning';
  stage: CompilationStage;
  message: string;
  targetPath: string;
  line?: number;
  column?: number;
}

export interface CompilationResult {
  success: boolean;
  asyPath: string;
  pdfPath: string;
  errors: string[];
  warnings: string[];
  issues: CompilationIssue[];
  durationMs: number;
  theme?: TsqxThemePreset;
  cancelled?: boolean;
}

export interface CompileOptions {
  timeout: number;
  tsqxPath: string;
  transpilerBackend?: 'python' | 'typescript';
  asyPath: string;
  extraArgs: readonly string[];
  outputDirectory?: string;
  theme?: TsqxThemeSetting;
  scale?: TsqxScaleSetting;
  ldgeoPath?: string;
  workspaceRoot?: string;
  standalone?: boolean;
  signal?: AbortSignal;
  sourceText?: string;
}

export interface OutputPaths {
  asyPath: string;
  pdfPath: string;
}

export interface ProcessResult {
  stdout: string;
  stderr: string;
}

interface ProcessFailure extends Error {
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  timedOut?: boolean;
  aborted?: boolean;
}

export async function compileTsqx(
  tsqxFilePath: string,
  options: CompileOptions
): Promise<CompilationResult> {
  const startedAt = Date.now();
  const dir = path.dirname(tsqxFilePath);
  const basename = path.basename(tsqxFilePath, path.extname(tsqxFilePath));
  const outputDirectory = options.outputDirectory || dir;
  const { asyPath: asyFilePath, pdfPath } = getOutputPaths(tsqxFilePath, outputDirectory);
  const timeoutMs = options.timeout * 1000;
  const issues: CompilationIssue[] = [];
  await fs.promises.mkdir(outputDirectory, { recursive: true });
  const tempDir = await fs.promises.mkdtemp(path.join(outputDirectory, `.${basename}.tsqx-`));
  const tempAsyPath = path.join(tempDir, `${basename}.asy`);
  const tempPdfBase = path.join(tempDir, basename);
  const tempPdfPath = `${tempPdfBase}.pdf`;

  let effectiveTheme: TsqxThemePreset = 'none';
  try {
    let tsqxResult: ProcessResult;
    const ldgeoPath = options.ldgeoPath || DEFAULT_LDGEO_PATH;
    try {
      const source = options.sourceText ?? await fs.promises.readFile(tsqxFilePath, 'utf8');
      effectiveTheme = resolveEffectiveTheme(options.theme, source, tsqxFilePath, options.workspaceRoot);

      const tsqxArgs = [...options.extraArgs];
      const scale = normalizeScaleSetting(options.scale);
      if (scale !== 'default' && !hasExplicitTsqxSizeArg(tsqxArgs)) {
        const endOfOptions = tsqxArgs.indexOf('--');
        tsqxArgs.splice(endOfOptions < 0 ? tsqxArgs.length : endOfOptions, 0, '-s', TSQX_SCALE_SIZES[scale]);
      }

      tsqxResult = options.transpilerBackend === 'typescript'
        ? { stdout: transpileTsqx(source, parseTranspilerArgs(tsqxArgs)), stderr: '' }
        : await runProcess(options.tsqxPath, tsqxArgs, {
          cwd: dir,
          input: source,
          timeoutMs,
          signal: options.signal,
        });
      let asySource = tsqxResult.stdout;
      if (effectiveTheme !== 'none' && options.standalone) {
        if (!fs.existsSync(ldgeoPath)) {
          throw new Error(`Theme library not found: ${ldgeoPath}`);
        }
        asySource = inlineLdgeoIntoAsy(asySource, ldgeoPath, effectiveTheme);
      }
      await fs.promises.writeFile(tempAsyPath, asySource, 'utf8');
      await ensureNonEmptyFile(tempAsyPath, 'ASY');
      await replaceFile(tempAsyPath, asyFilePath);
      issues.push(...parseCompilerOutput('tsqx', tsqxResult.stderr, 'warning', tsqxFilePath));
    } catch (error) {
      const failure = normalizeFailure(error);
      if (failure.aborted || options.signal?.aborted) {
        return finishResult(false, asyFilePath, pdfPath, issues, startedAt, effectiveTheme, true);
      }
      if (error instanceof TranspileSyntaxError) {
        issues.push({
          severity: 'error',
          stage: 'tsqx',
          message: `TSQX line ${error.line}: ${error.message}`,
          targetPath: tsqxFilePath,
          line: error.line,
        });
      } else {
        issues.push(...issuesForFailure('tsqx', failure, tsqxFilePath));
      }
      return finishResult(false, asyFilePath, pdfPath, issues, startedAt, effectiveTheme);
    }

    try {
      if (options.signal?.aborted) {
        return finishResult(false, asyFilePath, pdfPath, issues, startedAt, effectiveTheme, true);
      }
      const asyArgs: string[] = [];
      let asyEnv: NodeJS.ProcessEnv | undefined;
      if (effectiveTheme !== 'none' && !options.standalone) {
        if (!fs.existsSync(ldgeoPath)) {
          throw new Error(`Theme library not found: ${ldgeoPath}`);
        }
        const ldgeoDir = path.dirname(ldgeoPath);
        const existingDir = process.env.ASYMPTOTE_DIR;
        asyEnv = {
          ...process.env,
          ASYMPTOTE_DIR: existingDir ? `${ldgeoDir}${path.delimiter}${existingDir}` : ldgeoDir,
        };
        asyArgs.push('-autoimport', path.basename(ldgeoPath, '.asy'), '-u', effectiveTheme);
      }
      asyArgs.push('-f', 'pdf', '-o', tempPdfBase, asyFilePath);

      const asyResult = await runProcess(
        options.asyPath,
        asyArgs,
        { cwd: dir, timeoutMs, env: asyEnv, signal: options.signal }
      );
      await ensureNonEmptyFile(tempPdfPath, 'PDF');
      await replaceFile(tempPdfPath, pdfPath);
      issues.push(...parseCompilerOutput('asy', asyResult.stderr, 'warning', asyFilePath));
    } catch (error) {
      const failure = normalizeFailure(error);
      if (failure.aborted || options.signal?.aborted) {
        return finishResult(false, asyFilePath, pdfPath, issues, startedAt, effectiveTheme, true);
      }
      issues.push(...issuesForFailure('asy', failure, asyFilePath));
      return finishResult(false, asyFilePath, pdfPath, issues, startedAt, effectiveTheme);
    }

    return finishResult(true, asyFilePath, pdfPath, issues, startedAt, effectiveTheme);
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  }
}

export function getOutputPaths(tsqxFilePath: string, outputDirectory?: string): OutputPaths {
  const basename = path.basename(tsqxFilePath, path.extname(tsqxFilePath));
  const directory = outputDirectory || path.dirname(tsqxFilePath);
  return {
    asyPath: path.join(directory, `${basename}.asy`),
    pdfPath: path.join(directory, `${basename}.pdf`),
  };
}

export async function isOutputStale(sourcePath: string, outputPath: string): Promise<boolean> {
  try {
    const [sourceStat, outputStat] = await Promise.all([
      fs.promises.stat(sourcePath),
      fs.promises.stat(outputPath),
    ]);
    return outputStat.size === 0 || sourceStat.mtimeMs > outputStat.mtimeMs;
  } catch {
    return true;
  }
}

export function normalizeExtraArgs(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  if (typeof value !== 'string') {
    return ['-p'];
  }
  return splitCommandLine(value);
}

export function splitCommandLine(value: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | undefined;
  let escaped = false;

  for (const char of value.trim()) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) {
        quote = undefined;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
    } else if (/\s/.test(char)) {
      if (current) {
        args.push(current);
        current = '';
      }
    } else {
      current += char;
    }
  }

  if (escaped) {
    current += '\\';
  }
  if (quote) {
    throw new Error('Unterminated quote in tsqx.extraTsqxArgs');
  }
  if (current) {
    args.push(current);
  }
  return args;
}

export function runProcess(
  command: string,
  args: readonly string[],
  options: { cwd: string; input?: string; timeoutMs: number; env?: NodeJS.ProcessEnv; signal?: AbortSignal }
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      const abortedError = new Error('Process aborted') as ProcessFailure;
      abortedError.aborted = true;
      reject(abortedError);
      return;
    }

    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let settled = false;
    let timedOut = false;
    let aborted = false;

    const cleanupSignal = () => {
      options.signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) {
        return;
      }
      aborted = true;
      child.kill();
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE' && !settled) {
        child.kill();
      }
    });
    child.on('error', (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      cleanupSignal();
      const failure = error as ProcessFailure;
      failure.stdout = Buffer.concat(stdout).toString('utf8');
      failure.stderr = Buffer.concat(stderr).toString('utf8');
      failure.aborted = aborted;
      reject(failure);
    });
    child.on('close', (exitCode) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      cleanupSignal();
      const stdoutText = Buffer.concat(stdout).toString('utf8');
      const stderrText = Buffer.concat(stderr).toString('utf8');
      if (exitCode === 0 && !timedOut && !aborted) {
        resolve({ stdout: stdoutText, stderr: stderrText });
        return;
      }
      const message = aborted
        ? 'Process aborted'
        : timedOut
          ? `Process timed out after ${options.timeoutMs}ms`
          : `Process exited with code ${exitCode}`;
      const failure = new Error(message) as ProcessFailure;
      failure.stdout = stdoutText;
      failure.stderr = stderrText;
      failure.exitCode = exitCode;
      failure.timedOut = timedOut;
      failure.aborted = aborted;
      reject(failure);
    });

    if (options.input !== undefined) {
      child.stdin.end(options.input);
    } else {
      child.stdin.end();
    }
  });
}

function parseCompilerOutput(
  stage: CompilationStage,
  output: string,
  severity: 'error' | 'warning',
  fallbackPath: string
): CompilationIssue[] {
  return output
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .filter(line => stage !== 'asy' || (!line.includes('Writing') && !line.includes('Output')))
    .map(line => {
      const match = line.match(/^(.*?):\s*(\d+)(?:[.:](\d+))?:\s*(.*)$/);
      if (!match) {
        return { severity, stage, message: line, targetPath: fallbackPath };
      }
      return {
        severity,
        stage,
        message: match[4] || line,
        targetPath: fallbackPath,
        line: Number.parseInt(match[2], 10),
        column: match[3] ? Number.parseInt(match[3], 10) : 1,
      };
    });
}

function issuesForFailure(
  stage: CompilationStage,
  failure: ProcessFailure,
  targetPath: string
): CompilationIssue[] {
  const details = [failure.stderr, failure.stdout].filter(Boolean).join('\n').trim();
  const parsed = parseCompilerOutput(stage, details, 'error', targetPath);
  if (parsed.length > 0) {
    return parsed;
  }
  return [{
    severity: 'error',
    stage,
    message: failure.message,
    targetPath,
  }];
}

function normalizeFailure(error: unknown): ProcessFailure {
  return error instanceof Error ? error as ProcessFailure : new Error(String(error));
}

async function ensureNonEmptyFile(filePath: string, label: string): Promise<void> {
  const stat = await fs.promises.stat(filePath);
  if (stat.size === 0) {
    throw new Error(`${label} output is empty`);
  }
}

async function replaceFile(sourcePath: string, destinationPath: string): Promise<void> {
  try {
    await fs.promises.rename(sourcePath, destinationPath);
  } catch (error: any) {
    if (process.platform !== 'win32' || !['EEXIST', 'EPERM'].includes(error?.code)) {
      throw error;
    }
    await fs.promises.rm(destinationPath, { force: true });
    await fs.promises.rename(sourcePath, destinationPath);
  }
}

function finishResult(
  success: boolean,
  asyPath: string,
  pdfPath: string,
  issues: CompilationIssue[],
  startedAt: number,
  theme?: TsqxThemePreset,
  cancelled = false
): CompilationResult {
  return {
    success,
    asyPath,
    pdfPath,
    issues,
    errors: issues.filter(issue => issue.severity === 'error').map(issue => issue.message),
    warnings: issues.filter(issue => issue.severity === 'warning').map(issue => issue.message),
    durationMs: Date.now() - startedAt,
    theme,
    cancelled,
  };
}

export async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
  isCancelled?: () => boolean
): Promise<void> {
  if (items.length === 0) {
    return;
  }
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let nextIndex = 0;
  const runWorker = async () => {
    while (!isCancelled?.()) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= items.length) {
        return;
      }
      await worker(items[current], current);
    }
  };
  await Promise.all(Array.from({ length: limit }, () => runWorker()));
}
