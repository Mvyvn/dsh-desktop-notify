// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/** Remove build output before a full build, so a stale module cannot be packed. */

import { rmSync } from 'node:fs'
import { join } from 'node:path'

rmSync(join(process.cwd(), 'lib'), { recursive: true, force: true })
