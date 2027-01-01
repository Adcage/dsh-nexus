#!/usr/bin/env node

/**
 * Type-check and build this bundle against every host line it supports.
 *
 * A bundle is installed into whatever DSH version a profile runs. The default gate
 * (`pnpm check`) pins one line; this matrix proves the same sources compile,
 * build and pass the offline suite in a clean install of every supported host line.
 *
 * Each line is exercised in a throwaway copy of the working tree: dependency
 * versions and the lockfile are rewritten per line, so the repository's own
 * install is never touched.
 *
 * Usage: node scripts/typecheck-matrix.mjs [--keep] [--run] [--line=0.3.0-rc.5]
 * @module dsh-nexus/scripts/typecheck-matrix
 */

import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'

/** The package root. */
const ROOT = resolve(import.meta.dirname, '..')

/** One supported host line and the versions that line needs. */
const LINES = [
  {
    name: '0.3.0-rc.5',
    host: '0.3.0-rc.5',
    cordis: '~4.2.1',
    loader: '~1.2.1',
    group: '~1.2.1',
    schemastery: '~3.20.1',
    zod: '4.6.6',
    testSources: true,
    drop: [],
  },
]

/** Directories that belong to one install, not to the sources under test. */
const SKIP = new Set([
  'node_modules', '.git', 'lib', 'dist', '.dev-home', '.superpowers', 'docs', 'tmp', 'debug', '.pi', '.matrix',
])

/**
 * Copy the working tree into a fresh directory beside the repository.
 *
 * The copy stays on the repository's own volume on purpose: the Windows sandbox
 * backend enforces the workspace fence with ACLs, and a copy under `%TEMP%`
 * inherits permissions that make two filesystem-policy cases pass where the real
 * deps deny the write. Running beside the sources keeps the run comparable.
 * @returns the copy's path.
 */
function copyTree() {
  // Sibling of the repository, never inside it: a copy cannot be made into itself.
  const scratch = join(dirname(ROOT), '.nexus-matrix')
  mkdirSync(scratch, { recursive: true })
  const target = mkdtempSync(join(scratch, 'run-'))
  cpSync(ROOT, target, {
    recursive: true,
    filter: (source) => !SKIP.has(source.slice(ROOT.length + 1).split(/[\\/]/)[0]),
  })
  return target
}

/**
 * Rewrite one copy's dependency pins for a host line.
 * @param dir - the copy.
 * @param line - the line to pin.
 */
function pin(dir, line) {
  const path = join(dir, 'package.json')
  const pkg = JSON.parse(readFileSync(path, 'utf8'))
  pkg.dependencies.zod = line.zod
  // Preserve the distributable's engine range; pinning it here would hide
  // a package that tests successfully but cannot be installed on that host.
  const named = {
    '@deepseek-ai/cordis': line.cordis,
    '@deepseek-ai/cordis-plugin-loader': line.loader,
    '@deepseek-ai/cordis-plugin-group': line.group,
    '@deepseek-ai/schemastery': line.schemastery,
  }
  for (const [name, version] of Object.entries(pkg.devDependencies)) {
    // Only the host's own packages move with the line; toolchain versions stay.
    if (!name.startsWith('@deepseek-ai/')) continue
    if (line.drop.includes(name)) {
      delete pkg.devDependencies[name]
      continue
    }
    pkg.devDependencies[name] = named[name] ?? (name === '@deepseek-ai/dsh-fs-patch' ? line.fsPatch : undefined) ?? line.host
  }
  writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`)
  // A lock from one line silently reinstalls that line's packages.
  rmSync(join(dir, 'pnpm-lock.yaml'), { force: true })
  if (!line.testSources) {
    writeFileSync(join(dir, 'tsconfig.matrix.json'), `${JSON.stringify({
      extends: './tsconfig.json',
      include: ['src'],
      exclude: ['src/client'],
    }, null, 2)}\n`)
  }
}

/** Windows resolves `pnpm` only through a shell (the `.cmd` shim is not an
 * executable image), so every command runs through one there. */
const SHELL = process.platform === 'win32'

/**
 * Run one command in a copy, returning its captured output.
 * @param dir - the copy.
 * @param command - executable.
 * @param args - arguments.
 */
function run(dir, command, args, extraEnv = {}) {
  const result = execFileSync(command, args, {
    cwd: dir,
    encoding: 'utf8',
    shell: SHELL,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, CI: '1', ...extraEnv },
  })
  return result ?? ''
}

/** Check one host line. */
function check(line, keep, runSuite) {
  const dir = copyTree()
  const started = Date.now()
  try {
    pin(dir, line)
    run(dir, 'pnpm', ['install', '--ignore-scripts', '--strict-peer-dependencies=false'])
    const steps = line.testSources
      ? [['typecheck (host + tests)', 'exec', ['tsc', '-p', 'tsconfig.json']]]
      : [['typecheck (src)', 'exec', ['tsc', '-p', 'tsconfig.matrix.json']]]
    steps.push(['typecheck (client)', 'exec', ['tsc', '-p', 'tsconfig.client.json']])
    steps.push(['build', 'run', ['build']])
    if (runSuite) steps.push(['offline suite', 'exec', ['vitest', 'run']])
    for (const [label, mode, args] of steps) {
      // The suite reads the host line it runs against, so version-pinned cases
      // compare against the line instead of the repository's own pin.
      run(dir, 'pnpm', mode === 'exec' ? ['exec', ...args] : args, { NEXUS_MATRIX_HOST: line.host })
      process.stdout.write(`  ✓ ${line.name} ${label}\n`)
    }
    return { line, ok: true, seconds: (Date.now() - started) / 1000 }
  } catch (error) {
    const detail = `${error.stdout ?? ''}${error.stderr ?? ''}${error.message ?? ''}`
      .trim().split('\n').slice(-14).join('\n')
    process.stdout.write(`  ✗ ${line.name}\n${detail}\n`)
    return { line, ok: false, seconds: (Date.now() - started) / 1000 }
  } finally {
    if (keep) process.stdout.write(`  (kept ${dir})\n`)
    else rmSync(dir, { recursive: true, force: true })
  }
}

const keep = process.argv.includes('--keep')
const runSuite = process.argv.includes('--run')
const only = process.argv.find((arg) => arg.startsWith('--line='))?.slice('--line='.length)
const selected = only === undefined ? LINES : LINES.filter((line) => line.name === only)
if (selected.length === 0) throw new Error(`no host line named ${only}`)
process.stdout.write(`Host-line matrix in the working tree copy:\n`)
const results = selected.map((line) => check(line, keep, runSuite))
process.stdout.write('\n')
for (const { line, ok, seconds } of results) {
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${line.name.padEnd(14)} ${seconds.toFixed(1)}s\n`)
}
if (results.some(({ ok }) => !ok)) process.exitCode = 1
