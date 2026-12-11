// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * Comment-aware import extraction for `check-layers.mjs`.
 *
 * Kept in its own module so the guard's parsing can be tested without
 * spawning a process (the test runner may deny child processes on Windows).
 */

/**
 * Blank out comments while keeping line breaks, so a commented-out import
 * cannot satisfy or violate the guard and reported lines stay accurate.
 * String literals are copied verbatim, so `//` inside a URL is not a comment.
 */
export function stripComments(source) {
  let output = ''
  let index = 0
  while (index < source.length) {
    const char = source[index]
    const next = source[index + 1]
    if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') {
        output += ' '
        index += 1
      }
      continue
    }
    if (char === '/' && next === '*') {
      output += '  '
      index += 2
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        output += source[index] === '\n' ? '\n' : ' '
        index += 1
      }
      if (index < source.length) {
        output += '  '
        index += 2
      }
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      const quote = char
      output += char
      index += 1
      while (index < source.length) {
        const inner = source[index]
        if (inner === '\\') {
          output += source.slice(index, index + 2)
          index += 2
          continue
        }
        output += inner
        index += 1
        if (inner === quote) break
      }
      continue
    }
    output += char
    index += 1
  }
  return output
}

const STATIC_IMPORT_RE =
  /(?:^|[\n;])\s*(?:import|export)\s+(?:type\s+)?[\s\S]*?\bfrom\s*['"]([^'"]+)['"]/g
const SIDE_EFFECT_IMPORT_RE = /(?:^|[\n;])\s*import\s*['"]([^'"]+)['"]/g
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g

/** Parse import/export/dynamic-import specifiers from comment-free source. */
export function importSpecs(source) {
  const code = stripComments(source)
  const specs = []
  const collect = (pattern) => {
    for (const match of code.matchAll(pattern)) {
      const spec = match[1]
      if (spec === undefined) continue
      // STATIC/SIDE_EFFECT anchors may consume the preceding newline, which
      // belongs to the previous line; count from the import itself.
      const offset = match[0].startsWith('\n') ? 1 : 0
      const line = code.slice(0, (match.index ?? 0) + offset).split('\n').length
      specs.push({ spec, line })
    }
  }
  collect(STATIC_IMPORT_RE)
  collect(SIDE_EFFECT_IMPORT_RE)
  collect(DYNAMIC_IMPORT_RE)
  return specs
}
