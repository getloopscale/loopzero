import { resolve } from 'node:path'

import { runInstall } from './install.js'
import { detectPkgManager } from './pkg-manager.js'

import { scaffold } from './index.js'

export function main(): void {
  const args = process.argv.slice(2)
  const positionalArgs = args.filter((a) => !a.startsWith('--'))
  const projectName = positionalArgs[0]

  if (!projectName) {
    console.error('Usage: create-loopzero <project-name> [--template=name] [--bare]')
    console.error('')
    console.error('Example:')
    console.error('  npx create-loopzero my-app')
    console.error('  npx create-loopzero my-app --template=dashboard')
    console.error('  npx create-loopzero my-app --bare    (skip @getloopscale/ui defaults)')
    process.exit(1)
  }

  // Parse --template flag
  const templateFlag = args.find((a) => a.startsWith('--template='))
  const templateName = templateFlag ? templateFlag.split('=')[1] : 'default'

  // Parse --bare flag (only applies to default template)
  const bare = args.includes('--bare')

  const targetDir = resolve(process.cwd(), projectName)

  try {
    const suffix = bare ? ' [--bare: skipping LoopZeroUI defaults]' : ''
    console.log(
      `\nCreating LoopZero project "${projectName}" (template: ${templateName})${suffix}...\n`,
    )

    scaffold(targetDir, projectName, templateName, { bare })

    const pkgManager = detectPkgManager()
    console.log(`Installing dependencies with ${pkgManager}...\n`)
    runInstall(targetDir, pkgManager)

    console.log(`\n  ✓ Project created at ${targetDir}\n`)
    console.log(`  Next steps:\n`)
    console.log(`    cd ${projectName}`)
    console.log(`    ${pkgManager === 'npm' ? 'npx' : pkgManager} loopzero dev\n`)
  } catch (err) {
    console.error(`\n  ✗ ${(err as Error).message}\n`)
    process.exit(1)
  }
}

// Auto-execute when run as script
main()
