#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Dependency-direction guard for src/.
 *
 * The rule set is intentionally small and explicit: every layer may import
 * itself and the layers below it, plus the capabilities listed in ALLOWED.
 * The message names the fix, because the message is what a future agent sees.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, relative, resolve, sep } from 'node:path'
import { importSpecs } from './check-layers-lib.mjs'

const ROOT = resolve(process.argv[2] ?? 'src')

const ALLOWED = {
  shared: { local: ['shared'], node: false, external: false },
  domain: { local: ['domain', 'shared'], node: false, external: false },
  host: { local: ['host', 'domain', 'shared'], node: true, external: true },
  client: { local: ['client', 'shared'], node: false, external: false },
  // The entry only re-exports the loader surface: host values and the shared
  // API types the DSH shell consumes.
  entry: { local: ['host', 'shared'], node: false, external: false },
}

const LAYER_DIRS = new Set(['shared', 'domain', 'host', 'client'])

const violations = []

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      walk(path)
      continue
    }
    if (!entry.name.endsWith('.ts')) continue
    checkFile(path)
  }
}

function layerOf(relPath) {
  const parts = relPath.split('/')
  if (parts.length === 1) return 'entry'
  return LAYER_DIRS.has(parts[0]) ? parts[0] : 'outside'
}

function classify(spec, fileRel) {
  if (spec.startsWith('.')) {
    const absolute = resolve(ROOT, dirname(fileRel), spec)
    if (!absolute.startsWith(`${ROOT}${sep}`) && absolute !== ROOT) return { kind: 'outside' }
    const targetRel = relative(ROOT, absolute).split(sep).join('/')
    return { kind: 'local', layer: layerOf(targetRel) }
  }
  if (isBuiltin(spec) || spec.startsWith('node:')) return { kind: 'node' }
  return { kind: 'external' }
}

function ruleFor(from) {
  return ALLOWED[from] ?? null
}


function checkFile(file) {
  const fileRel = relative(ROOT, file).split(sep).join('/')
  const from = layerOf(fileRel)
  const rule = ruleFor(from)
  if (rule === null) {
    violations.push({
      file: fileRel,
      line: 1,
      message: `未知层 ${from}；只允许 shared/domain/host/client 或 src 入口`,
    })
    return
  }

  const source = readFileSync(file, 'utf8')
  for (const { spec, line } of importSpecs(source)) {
    const target = classify(spec, fileRel)
    if (target.kind === 'local') {
      if (!rule.local.includes(target.layer)) {
        violations.push({
          file: fileRel,
          line,
          message: `${from} 不能 import ${target.layer}（${spec}）；把共享部分下移到 shared，或通过端口注入`,
        })
      }
      continue
    }
    if (target.kind === 'node' && !rule.node) {
      violations.push({
        file: fileRel,
        line,
        message: `${from} 不能 import node 内置模块（${spec}）；把 IO 放到 host 适配器`,
      })
      continue
    }
    if (target.kind === 'external' && !rule.external) {
      violations.push({
        file: fileRel,
        line,
        message: `${from} 不能 import 三方包（${spec}）；通过 host 端口或 shared 纯类型隔离`,
      })
      continue
    }
    if (target.kind === 'outside') {
      violations.push({ file: fileRel, line, message: `import 越出 src：${spec}` })
    }
  }
}

if (!statSync(ROOT, { throwIfNoEntry: false })) {
  console.log(`SKIP ${ROOT} 不存在`)
  process.exit(0)
}

walk(ROOT)

if (violations.length === 0) {
  console.log('PASS dependency direction')
  process.exit(0)
}

for (const violation of violations) {
  console.log(`${violation.file}:${violation.line}: ${violation.message}`)
}
console.log(`\n${violations.length} 处依赖方向违规；修复位置见上。`)
process.exit(1)
