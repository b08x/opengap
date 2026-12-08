import { randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { resolveWithin } from './vibe.js';

export interface PlannedVibeFile {
  /** Path relative to the Vibe home directory (POSIX or platform-joined). */
  relPath: string;
  /** Exact bytes to install. */
  content: Buffer;
}

export type VibeConflictReason =
  | 'content-differs'
  | 'file-dir-collision'
  | 'dir-file-collision';

export interface VibeInstallConflict {
  relPath: string;
  reason: VibeConflictReason;
}

export class VibeInstallConflictError extends Error {
  readonly vibeHome: string;
  readonly conflicts: VibeInstallConflict[];

  constructor(vibeHome: string, conflicts: VibeInstallConflict[]) {
    const lines = conflicts.map((c) => `  - ${c.relPath} (${c.reason})`);
    super(
      `Refusing to overwrite differing files in ${vibeHome}:\n` +
        `${lines.join('\n')}\n` +
        'Re-run with --force to replace differing files.',
    );
    this.name = 'VibeInstallConflictError';
    this.vibeHome = vibeHome;
    this.conflicts = conflicts;
  }
}

export interface VibeInstallFilesOptions {
  force?: boolean;
  /** Testability seam for simulating a mid-install write failure. */
  writeFileFn?: (destPath: string, content: Buffer) => void;
}

export interface VibeInstallFilesResult {
  vibeHome: string;
  written: string[];
  overwritten: string[];
  skippedIdentical: string[];
}

/**
 * Resolve the user's Vibe home directory.
 * Respects VIBE_HOME when set and non-empty; otherwise defaults to ~/.vibe.
 */
export function resolveVibeHome(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.VIBE_HOME?.trim();
  if (explicit) return resolve(explicit);
  const home = env.HOME?.trim() || homedir();
  return join(resolve(home), '.vibe');
}

/**
 * Recursively collect all files inside a skill directory into memory.
 * Refuses symlinks anywhere inside the skill tree so installed plugins never
 * carry unexpected symlink targets.
 */
export function collectSkillTreeFiles(
  pluginRelRoot: string,
  skillName: string,
  sourceDir: string,
): PlannedVibeFile[] {
  const sourceAbs = resolve(sourceDir);
  assertNoSymlinkAt(sourceAbs, `skills/${skillName}`);
  const out: PlannedVibeFile[] = [];
  walkSkillDir(sourceAbs, sourceAbs, join(pluginRelRoot, 'skills', skillName), out);
  out.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return out;
}

function walkSkillDir(
  rootAbs: string,
  currentAbs: string,
  destRelPrefix: string,
  out: PlannedVibeFile[],
): void {
  const entries = readdirSync(currentAbs, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const entryAbs = join(currentAbs, entry.name);
    const relFromSkill = relative(rootAbs, entryAbs);
    const stat = lstatSync(entryAbs);
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing symlink inside skill directory: ${relFromSkill}`);
    }
    if (stat.isDirectory()) {
      walkSkillDir(rootAbs, entryAbs, join(destRelPrefix, entry.name), out);
    } else if (stat.isFile()) {
      out.push({
        relPath: join(destRelPrefix, entry.name),
        content: readFileSync(entryAbs),
      });
    }
  }
}

function lstatIfExists(targetPath: string) {
  try {
    return lstatSync(targetPath);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw err;
  }
}

function assertNoSymlinkAt(targetPath: string, label: string): void {
  const stat = lstatIfExists(targetPath);
  if (stat?.isSymbolicLink()) {
    throw new Error(`Refusing symlink at ${label}: ${targetPath}`);
  }
}

/**
 * Preflight all planned destinations for duplicate paths, lexical containment,
 * symlink containment, file/directory collisions, and byte-level conflicts,
 * then stage and write with rollback on failure.
 */
export function installPlannedVibeFiles(
  vibeHome: string,
  files: PlannedVibeFile[],
  options: VibeInstallFilesOptions = {},
): VibeInstallFilesResult {
  const rootAbs = resolve(vibeHome);
  assertUniquePlannedPaths(files);
  assertVibeHomeSafe(rootAbs);

  const conflicts: VibeInstallConflict[] = [];
  const toCreate: Array<{ file: PlannedVibeFile; dest: string }> = [];
  const toOverwrite: Array<{ file: PlannedVibeFile; dest: string }> = [];
  const skippedIdentical: string[] = [];

  for (const file of files) {
    const dest = resolveWithin(rootAbs, file.relPath);
    const status = inspectDestination(rootAbs, dest, file);
    if (status === 'identical') {
      skippedIdentical.push(file.relPath);
    } else if (status === 'create') {
      toCreate.push({ file, dest });
    } else if (status === 'content-differs') {
      if (options.force) {
        toOverwrite.push({ file, dest });
      } else {
        conflicts.push({ relPath: file.relPath, reason: 'content-differs' });
      }
    } else {
      conflicts.push({ relPath: file.relPath, reason: status });
    }
  }

  if (conflicts.length > 0) {
    throw new VibeInstallConflictError(rootAbs, conflicts);
  }

  const writeTargets = [...toCreate, ...toOverwrite];
  if (writeTargets.length > 0) {
    commitWithRollback(rootAbs, writeTargets, options.writeFileFn ?? atomicWriteFile);
  }

  return {
    vibeHome: rootAbs,
    written: toCreate.map((x) => x.file.relPath),
    overwritten: toOverwrite.map((x) => x.file.relPath),
    skippedIdentical,
  };
}

function assertUniquePlannedPaths(files: PlannedVibeFile[]): void {
  const seen = new Set<string>();
  for (const f of files) {
    if (seen.has(f.relPath)) {
      throw new Error(`Duplicate destination path in Vibe export: ${f.relPath}`);
    }
    seen.add(f.relPath);
  }
}

function assertVibeHomeSafe(rootAbs: string): void {
  const stat = lstatIfExists(rootAbs);
  if (!stat) return;
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to install into symlinked Vibe home: ${rootAbs}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`Vibe home path is not a directory: ${rootAbs}`);
  }
}

type DestinationStatus =
  | 'create'
  | 'identical'
  | 'content-differs'
  | 'file-dir-collision'
  | 'dir-file-collision';

function inspectDestination(
  rootAbs: string,
  dest: string,
  file: PlannedVibeFile,
): DestinationStatus {
  const rel = relative(rootAbs, dest);
  const parts = rel.split(sep).filter(Boolean);
  const rootReal = existsSync(rootAbs) ? realpathSync(rootAbs) : null;

  let current = rootAbs;
  for (let i = 0; i < parts.length - 1; i++) {
    current = join(current, parts[i]);
    const stat = lstatIfExists(current);
    if (!stat) break;
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing symlink in destination path: ${current}`);
    }
    if (!stat.isDirectory()) {
      return 'file-dir-collision';
    }
    if (rootReal !== null) {
      const currentReal = realpathSync(current);
      if (currentReal !== rootReal && !currentReal.startsWith(rootReal + sep)) {
        throw new Error(`Destination escapes Vibe home via symlink: ${current}`);
      }
    }
  }

  const destStat = lstatIfExists(dest);
  if (!destStat) {
    return 'create';
  }
  if (destStat.isSymbolicLink()) {
    throw new Error(`Refusing to overwrite symlink destination: ${dest}`);
  }
  if (destStat.isDirectory()) {
    return 'dir-file-collision';
  }

  const existingBytes = readFileSync(dest);
  return existingBytes.equals(file.content) ? 'identical' : 'content-differs';
}

function commitWithRollback(
  rootAbs: string,
  targets: Array<{ file: PlannedVibeFile; dest: string }>,
  writeFn: (destPath: string, content: Buffer) => void,
): void {
  const backups = new Map<string, Buffer>();
  const createdFiles: string[] = [];
  const createdDirs: string[] = [];

  for (const { dest } of targets) {
    if (existsSync(dest)) {
      backups.set(dest, readFileSync(dest));
    }
  }

  try {
    ensureDirTracked(rootAbs, createdDirs);
    for (const { file, dest } of targets) {
      ensureDirTracked(dirname(dest), createdDirs);
      const isNew = !backups.has(dest);
      writeFn(dest, file.content);
      if (isNew) createdFiles.push(dest);
    }
  } catch (err) {
    for (const created of createdFiles) {
      try {
        if (existsSync(created)) unlinkSync(created);
      } catch {
        /* best-effort rollback */
      }
    }
    for (const [dest, original] of backups.entries()) {
      try {
        atomicWriteFile(dest, original);
      } catch {
        /* best-effort rollback */
      }
    }
    for (let i = createdDirs.length - 1; i >= 0; i--) {
      try {
        rmdirSync(createdDirs[i]);
      } catch {
        /* directory not empty or already gone */
      }
    }
    throw err;
  }
}

function ensureDirTracked(dirPath: string, createdDirs: string[]): void {
  if (existsSync(dirPath)) return;
  const parent = dirname(dirPath);
  if (parent !== dirPath) {
    ensureDirTracked(parent, createdDirs);
  }
  mkdirSync(dirPath);
  createdDirs.push(dirPath);
}

function atomicWriteFile(destPath: string, content: Buffer): void {
  const tmpPath = `${destPath}.opengap-tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    writeFileSync(tmpPath, content);
    renameSync(tmpPath, destPath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
    throw err;
  }
}
