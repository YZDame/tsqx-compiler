import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DEFAULT_SEMANTIC_THEME, TsqxThemePreset } from './themes';

export interface WarmJobSpec {
  sizeExpr: string;
  body: string;
  /** 1-indexed line in the original generated .asy where `body` begins. */
  bodyStartLine: number;
}

export interface WarmAsyCompileRequest {
  asySource: string;
  asyFilePath: string;
  targetPdfPath: string;
  theme: TsqxThemePreset;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface WarmAsyCompileResult {
  usedWarmWorker: boolean;
  stderr: string;
}

export interface WarmWorkerConfig {
  asyPath: string;
  ldgeoPath?: string;
  idleTimeoutMs?: number;
  maxJobsBeforeRecycle?: number;
}

const STANDARD_PREAMBLE_MARKERS = [
  'settings.tex="pdflatex";',
  'import geometry;',
] as const;

const DISALLOWED_IN_WARM_BODY_RE = /^\s*(?:import\s|access\s|include\s|usepackage\s*\(|settings\.(?:tex|outformat)\s*=)/m;

const WARM_BOOT_PREAMBLE = `
settings.interactiveView = false;
settings.batchView = false;
settings.outformat = "pdf";
settings.tex = "pdflatex";
usepackage("amsmath");
usepackage("amssymb");
import geometry;
void filldraw(picture pic = currentpicture, conic g, pen fillpen=defaultpen, pen drawpen=defaultpen)
    { filldraw(pic, (path) g, fillpen, drawpen); }
void fill(picture pic = currentpicture, conic g, pen p=defaultpen)
    { filldraw(pic, (path) g, p); }
pair foot(pair P, pair A, pair B) { return foot(triangle(A,B,P).VC); }
pair orthocenter(pair A, pair B, pair C) { return orthocentercenter(A,B,C); }
pair centroid(pair A, pair B, pair C) { return (A+B+C)/3; }
path CP(pair P, pair A) { return circle(P, abs(A-P)); }
path CR(pair P, real r) { return circle(P, r); }
pair IP(path p, path q) { return intersectionpoints(p,q)[0]; }
pair OP(path p, path q) { return intersectionpoints(p,q)[1]; }
path Line(pair A, pair B, real a=0.6, real b=a) { return (a*(A-B)+A)--(b*(B-A)+B); }
`.trim();

/**
 * Determine whether a generated `.asy` file can safely execute inside a warm
 * `asy` session (preloaded with `geometry` + `ldgeo` + `pdflatex`).
 * Returns `undefined` if custom top-level directives require a cold isolated process.
 */
export function extractWarmJobSpec(asySource: string): WarmJobSpec | undefined {
  for (const marker of STANDARD_PREAMBLE_MARKERS) {
    if (!asySource.includes(marker)) {
      return undefined;
    }
  }
  const normalized = asySource.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const sizeIndex = lines.findIndex(line => /^size\([^)]*\);\s*$/.test(line.trim()));
  if (sizeIndex < 0) {
    return undefined;
  }
  const sizeExpr = lines[sizeIndex].trim();
  // Only skip the exact stock v2 tail. Custom directives still require isolation.
  const v2Tail = ['usepackage("amsmath");', 'usepackage("amssymb");',
    'settings.tex="pdflatex";', 'settings.outformat="pdf";'];
  const isV2 = sizeIndex === 1 && lines[0] === 'import geometry;' &&
    v2Tail.every((line, index) => lines[sizeIndex + 1 + index] === line);
  const bodyIndex = sizeIndex + 1 + (isV2 ? v2Tail.length : 0);
  const body = lines.slice(bodyIndex).join('\n');
  if (DISALLOWED_IN_WARM_BODY_RE.test(body)) {
    return undefined;
  }
  // Inline standalone ldgeo blocks redefine symbols; run those cold if ever compiled.
  if (body.includes('// --- Begin inlined ldgeo.asy')) {
    return undefined;
  }
  return {
    sizeExpr,
    body,
    bodyStartLine: bodyIndex + 1,
  };
}

function escapeAsyString(value: string): string {
  return value.replace(/\\/g, '/').replace(/"/g, '\\"');
}

function themeSetupStatement(theme: TsqxThemePreset, hasLdgeo: boolean): string {
  if (theme !== 'none' && hasLdgeo) {
    return `applytheme("${theme}");`;
  }
  return 'defaultpen(0.5); dotfactor=6;';
}

/**
 * Persistent warm Asymptote worker that keeps `plain.asy`, `geometry.asy`,
 * `ldgeo.asy`, and Asymptote's internal `pdflatex` measurement pipe alive across
 * compilations (~2.1x faster on every warm compile with identical PDF output).
 */
export class WarmAsyWorker {
  private proc: ChildProcessWithoutNullStreams | undefined;
  private workDir: string | undefined;
  private configKey = '';
  private hasLdgeo = false;
  private jobSeq = 0;
  private jobsCompleted = 0;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;

  private stdoutBuffer = '';
  private stderrBuffer = '';
  private activeMarker: string | undefined;
  private activeResolve: (() => void) | undefined;
  private activeReject: ((error: Error) => void) | undefined;

  constructor(private config: WarmWorkerConfig) {}

  updateConfig(config: WarmWorkerConfig): void {
    const nextKey = `${config.asyPath}\0${config.ldgeoPath ?? ''}`;
    this.config = config;
    if (this.proc && nextKey !== this.configKey) {
      void this.recycle();
    }
  }

  isAlive(): boolean {
    return this.proc !== undefined && !this.proc.killed && this.proc.exitCode === null;
  }

  async compile(request: WarmAsyCompileRequest): Promise<WarmAsyCompileResult> {
    if (this.disposed) {
      return { usedWarmWorker: false, stderr: '' };
    }
    const spec = extractWarmJobSpec(request.asySource);
    if (!spec) {
      return { usedWarmWorker: false, stderr: '' };
    }
    if (request.theme !== 'none' && (!this.config.ldgeoPath || !fs.existsSync(this.config.ldgeoPath))) {
      return { usedWarmWorker: false, stderr: '' };
    }

    let result!: WarmAsyCompileResult;
    const run = this.queue.then(async () => {
      result = await this.executeSerialized(request, spec);
    });
    this.queue = run.catch(() => undefined);
    await run;
    return result;
  }

  private async executeSerialized(
    request: WarmAsyCompileRequest,
    spec: WarmJobSpec
  ): Promise<WarmAsyCompileResult> {
    request.signal?.throwIfAborted();
    this.clearIdleTimer();
    const maxJobs = this.config.maxJobsBeforeRecycle ?? 150;
    if (this.jobsCompleted >= maxJobs) {
      await this.recycle();
    }

    try {
      await this.ensureStarted(request.timeoutMs, request.signal);
    } catch {
      await this.recycle();
      return { usedWarmWorker: false, stderr: '' };
    }

    const seq = ++this.jobSeq;
    const workDir = this.workDir!;
    const outPrefix = `out_${seq}`;
    const jobFile = path.join(workDir, `job_${seq}.asy`);
    const outPdf = path.join(workDir, `${outPrefix}.pdf`);
    const headerLines = [
      '{',
      'picture _tsqx_pic;',
      'currentpicture = _tsqx_pic;',
      themeSetupStatement(request.theme, this.hasLdgeo),
      spec.sizeExpr,
    ];
    const jobContent = `${headerLines.join('\n')}\n${spec.body}\nshipout("${outPrefix}");\n}\n`;
    await fs.promises.writeFile(jobFile, jobContent, 'utf8');

    const marker = `__TSQX_WARM_DONE_${seq}__`;
    this.stderrBuffer = '';
    try {
      await this.sendAndWait(`include "${escapeAsyString(jobFile)}";\nwrite("${marker}");\n`, marker, request.timeoutMs, request.signal);
      const stderr = this.remapStderr(this.stderrBuffer, jobFile, request.asyFilePath, headerLines.length, spec.bodyStartLine);
      const stat = await fs.promises.stat(outPdf).catch(() => undefined);
      if (!stat || stat.size === 0) {
        const failure = new Error(stderr.trim() || 'Warm Asymptote worker produced no PDF') as Error & { stderr?: string };
        failure.stderr = stderr;
        await this.recycle();
        throw failure;
      }
      await moveFileAtomic(outPdf, request.targetPdfPath);
      this.jobsCompleted += 1;
      await this.cleanupJobArtifacts(workDir, seq);
      this.scheduleIdleShutdown();
      return { usedWarmWorker: true, stderr };
    } catch (error) {
      const remappedStderr = this.remapStderr(this.stderrBuffer, jobFile, request.asyFilePath, headerLines.length, spec.bodyStartLine);
      await this.recycle();
      const failure = (error instanceof Error ? error : new Error(String(error))) as Error & { stderr?: string };
      if (remappedStderr && !failure.stderr) {
        failure.stderr = remappedStderr;
      }
      throw failure;
    }
  }

  private async ensureStarted(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    if (this.isAlive() && this.workDir) {
      return;
    }
    await this.recycle();

    const workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-warm-asy-'));
    const bootFile = path.join(workDir, 'boot.asy');
    await fs.promises.writeFile(bootFile, `${WARM_BOOT_PREAMBLE}\n`, 'utf8');

    const hasLdgeo = Boolean(this.config.ldgeoPath && fs.existsSync(this.config.ldgeoPath));
    const args: string[] = [];
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (hasLdgeo && this.config.ldgeoPath) {
      const ldgeoDir = path.dirname(this.config.ldgeoPath);
      const existingDir = process.env.ASYMPTOTE_DIR;
      env.ASYMPTOTE_DIR = existingDir ? `${ldgeoDir}${path.delimiter}${existingDir}` : ldgeoDir;
      args.push('-autoimport', path.basename(this.config.ldgeoPath, '.asy'), '-u', DEFAULT_SEMANTIC_THEME);
    }
    args.push('-q', '-noV', '-nointeractiveView');

    const proc = spawn(this.config.asyPath, args, {
      cwd: workDir,
      env,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.proc = proc;
    this.workDir = workDir;
    this.hasLdgeo = hasLdgeo;
    this.configKey = `${this.config.asyPath}\0${this.config.ldgeoPath ?? ''}`;
    this.jobsCompleted = 0;
    this.stdoutBuffer = '';
    this.stderrBuffer = '';

    proc.stdout.on('data', (chunk: Buffer) => {
      if (this.proc !== proc) {
        return;
      }
      this.stdoutBuffer += chunk.toString('utf8');
      if (this.activeMarker && this.stdoutBuffer.includes(this.activeMarker)) {
        const resolve = this.activeResolve;
        this.activeMarker = undefined;
        this.activeResolve = undefined;
        this.activeReject = undefined;
        this.stdoutBuffer = '';
        resolve?.();
      }
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      if (this.proc !== proc) {
        return;
      }
      this.stderrBuffer += chunk.toString('utf8');
    });
    proc.on('error', (error) => {
      if (this.proc !== proc) {
        return;
      }
      const reject = this.activeReject;
      this.activeMarker = undefined;
      this.activeResolve = undefined;
      this.activeReject = undefined;
      reject?.(error);
    });
    proc.on('close', (code) => {
      if (this.proc !== proc) {
        return;
      }
      this.proc = undefined;
      if (this.activeReject) {
        const reject = this.activeReject;
        this.activeMarker = undefined;
        this.activeResolve = undefined;
        this.activeReject = undefined;
        const err = new Error(`Asymptote worker exited with code ${code}`) as Error & { stderr?: string; exitCode?: number | null };
        err.stderr = this.stderrBuffer;
        err.exitCode = code;
        reject(err);
      }
    });

    await this.sendAndWait(`include "${escapeAsyString(bootFile)}";\nwrite("__TSQX_WARM_BOOT__");\n`, '__TSQX_WARM_BOOT__', Math.min(timeoutMs, 15_000), signal);
  }

  private sendAndWait(command: string, marker: string, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      if (!this.proc || !this.isAlive()) {
        reject(new Error('Asymptote worker is not running'));
        return;
      }
      const onAbort = () => this.activeReject?.(new Error('Asymptote worker aborted'));
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const timer = setTimeout(() => {
        if (this.activeMarker === marker) {
          this.activeMarker = undefined;
          this.activeResolve = undefined;
          this.activeReject = undefined;
          const err = new Error(`Process timed out after ${timeoutMs}ms`) as Error & { timedOut?: boolean; stderr?: string };
          err.timedOut = true;
          err.stderr = this.stderrBuffer;
          cleanup();
          reject(err);
        }
      }, timeoutMs);

      this.activeMarker = marker;
      this.activeResolve = () => {
        cleanup();
        resolve();
      };
      this.activeReject = (error: Error) => {
        cleanup();
        reject(error);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.proc.stdin.write(command, (writeErr) => {
        if (writeErr && this.activeReject) {
          const r = this.activeReject;
          this.activeMarker = undefined;
          this.activeResolve = undefined;
          this.activeReject = undefined;
          r(writeErr);
        }
      });
    });
  }

  private remapStderr(
    stderr: string,
    jobFile: string,
    originalAsyPath: string,
    headerLineCount: number,
    bodyStartLine: number
  ): string {
    if (!stderr) {
      return '';
    }
    const escapedJob = jobFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedJobSlash = jobFile.replace(/\\/g, '/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const lineRe = new RegExp(`(?:${escapedJob}|${escapedJobSlash}):\\s*(\\d+)(?:[.:](\\d+))?:`, 'g');
    return stderr.replace(lineRe, (_match, rawLine: string, rawCol?: string) => {
      const jobLine = Number.parseInt(rawLine, 10);
      const mappedLine = Math.max(1, jobLine - headerLineCount + bodyStartLine - 1);
      return rawCol ? `${originalAsyPath}: ${mappedLine}.${rawCol}:` : `${originalAsyPath}: ${mappedLine}:`;
    });
  }

  private async cleanupJobArtifacts(workDir: string, seq: number): Promise<void> {
    const prefixes = [`job_${seq}.asy`, `out_${seq}_`, `out_${seq}.`];
    try {
      const entries = await fs.promises.readdir(workDir);
      await Promise.all(
        entries
          .filter(name => prefixes.some(prefix => name.startsWith(prefix)))
          .map(name => fs.promises.rm(path.join(workDir, name), { force: true }).catch(() => undefined))
      );
    } catch {
      // Ignore cleanup errors in temp directory.
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  private scheduleIdleShutdown(): void {
    this.clearIdleTimer();
    const idleMs = this.config.idleTimeoutMs ?? 180_000;
    if (idleMs <= 0) {
      return;
    }
    this.idleTimer = setTimeout(() => {
      void this.recycle();
    }, idleMs);
    this.idleTimer.unref?.();
  }

  async recycle(): Promise<void> {
    this.clearIdleTimer();
    const proc = this.proc;
    const workDir = this.workDir;
    this.proc = undefined;
    this.workDir = undefined;
    this.activeMarker = undefined;
    this.activeResolve = undefined;
    this.activeReject = undefined;
    this.jobsCompleted = 0;

    if (proc) {
      try {
        proc.stdin.end();
      } catch {
        // Ignore broken stdin pipe.
      }
      try {
        proc.kill();
      } catch {
        // Ignore already-exited process.
      }
    }
    if (workDir) {
      await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  dispose(): void {
    this.disposed = true;
    void this.recycle();
  }
}

export interface BatchCompileJob {
  id: string;
  asySource: string;
  targetPdfPath: string;
  theme: TsqxThemePreset;
}

export interface BatchCompileOptions {
  asyPath: string;
  ldgeoPath?: string;
  timeoutMs: number;
  maxWorkers?: number;
  isCancelled?: () => boolean;
  onJobDone?: (id: string, ok: boolean) => void;
}

/**
 * Compile multiple eligible TSQX figures in parallel batched Asymptote sessions,
 * amortizing `plain.asy` + `geometry.asy` + `ldgeo.asy` + interactive `pdflatex` startup
 * across each worker slice. Returns IDs of jobs that succeeded; failed slices are
 * returned as `failedIds` so the caller can isolate them per-file for exact diagnostics.
 */
export async function compileBatchWithAsyPool(
  jobs: readonly BatchCompileJob[],
  options: BatchCompileOptions
): Promise<{ succeededIds: Set<string>; failedIds: string[] }> {
  const succeededIds = new Set<string>();
  const failedIds: string[] = [];
  if (jobs.length === 0) {
    return { succeededIds, failedIds };
  }

  const eligible: Array<{ job: BatchCompileJob; spec: WarmJobSpec }> = [];
  for (const job of jobs) {
    const spec = extractWarmJobSpec(job.asySource);
    if (!spec) {
      failedIds.push(job.id);
    } else {
      eligible.push({ job, spec });
    }
  }
  if (eligible.length === 0) {
    return { succeededIds, failedIds };
  }

  const hasLdgeo = Boolean(options.ldgeoPath && fs.existsSync(options.ldgeoPath));
  const cpuCount = Math.max(1, os.cpus().length);
  const workerCount = Math.min(options.maxWorkers ?? cpuCount, eligible.length);
  const slices: Array<typeof eligible> = Array.from({ length: workerCount }, () => []);
  eligible.forEach((item, index) => {
    slices[index % workerCount].push(item);
  });

  await Promise.all(slices.map(async (slice, workerIdx) => {
    if (options.isCancelled?.()) {
      for (const item of slice) {
        failedIds.push(item.job.id);
      }
      return;
    }

    const workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), `tsqx-batch-${workerIdx}-`));
    try {
      const chunks: string[] = [WARM_BOOT_PREAMBLE];
      slice.forEach((item, idx) => {
        chunks.push(
          `{`,
          `picture _tsqx_p; currentpicture = _tsqx_p;`,
          themeSetupStatement(item.job.theme, hasLdgeo),
          item.spec.sizeExpr,
          item.spec.body,
          `shipout("fig_${idx}");`,
          `}`
        );
      });
      const batchAsyPath = path.join(workDir, 'driver.asy');
      await fs.promises.writeFile(batchAsyPath, `${chunks.join('\n')}\n`, 'utf8');

      const args: string[] = [];
      const env: NodeJS.ProcessEnv = { ...process.env };
      if (hasLdgeo && options.ldgeoPath) {
        const ldgeoDir = path.dirname(options.ldgeoPath);
        const existingDir = process.env.ASYMPTOTE_DIR;
        env.ASYMPTOTE_DIR = existingDir ? `${ldgeoDir}${path.delimiter}${existingDir}` : ldgeoDir;
        args.push('-autoimport', path.basename(options.ldgeoPath, '.asy'), '-u', DEFAULT_SEMANTIC_THEME);
      }
      args.push('-noV', batchAsyPath);

      const ok = await runBatchProcess(options.asyPath, args, {
        cwd: workDir,
        env,
        timeoutMs: Math.max(options.timeoutMs, slice.length * 10_000),
        isCancelled: options.isCancelled,
      });

      if (!ok) {
        for (const item of slice) {
          failedIds.push(item.job.id);
        }
        return;
      }

      for (let idx = 0; idx < slice.length; idx += 1) {
        const item = slice[idx];
        const generatedPdf = path.join(workDir, `fig_${idx}.pdf`);
        try {
          const stat = await fs.promises.stat(generatedPdf);
          if (stat.size > 0) {
            await moveFileAtomic(generatedPdf, item.job.targetPdfPath);
            succeededIds.add(item.job.id);
            options.onJobDone?.(item.job.id, true);
          } else {
            failedIds.push(item.job.id);
          }
        } catch {
          failedIds.push(item.job.id);
        }
      }
    } finally {
      await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }));

  return { succeededIds, failedIds };
}

function runBatchProcess(
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; isCancelled?: () => boolean }
): Promise<boolean> {
  return new Promise(resolve => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (cancelPoll) {
        clearInterval(cancelPoll);
      }
      resolve(ok);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(false);
    }, options.timeoutMs);
    const cancelPoll = options.isCancelled
      ? setInterval(() => {
        if (options.isCancelled?.()) {
          child.kill();
          finish(false);
        }
      }, 150)
      : undefined;

    child.on('error', () => finish(false));
    child.on('close', code => finish(code === 0));
  });
}

async function moveFileAtomic(sourcePath: string, destinationPath: string): Promise<void> {
  const dir = path.dirname(destinationPath);
  await fs.promises.mkdir(dir, { recursive: true });
  try {
    await fs.promises.rename(sourcePath, destinationPath);
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'EXDEV') {
      const tempPath = path.join(dir, `.${path.basename(destinationPath)}.${process.pid}.${Date.now()}.tmp`);
      await fs.promises.copyFile(sourcePath, tempPath);
      try {
        await fs.promises.rename(tempPath, destinationPath);
      } catch (winErr: unknown) {
        const winCode = (winErr as NodeJS.ErrnoException)?.code;
        if (process.platform === 'win32' && (winCode === 'EEXIST' || winCode === 'EPERM')) {
          await fs.promises.rm(destinationPath, { force: true });
          await fs.promises.rename(tempPath, destinationPath);
        } else {
          await fs.promises.rm(tempPath, { force: true }).catch(() => undefined);
          throw winErr;
        }
      }
      await fs.promises.rm(sourcePath, { force: true }).catch(() => undefined);
      return;
    }
    if (process.platform === 'win32' && (code === 'EEXIST' || code === 'EPERM')) {
      await fs.promises.rm(destinationPath, { force: true });
      await fs.promises.rename(sourcePath, destinationPath);
      return;
    }
    throw error;
  }
}
