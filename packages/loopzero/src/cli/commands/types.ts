import { writeGeneratedTypes } from '../generated-types.js'

interface TypesCommandOptions {
  cwd: string
  print?: (line: string) => void
  printError?: (line: string) => void
}

/**
 * `loopzero types`: write the generated declarations under `node_modules/.loopzero/` and print
 * each path, so a CI job or an editor can typecheck without running `dev` or `build` first.
 * Returns the exit code.
 */
export async function typesCommand(options: TypesCommandOptions): Promise<0 | 1> {
  const print =
    options.print ??
    ((line: string): void => {
      console.log(line)
    })
  const printError =
    options.printError ??
    ((line: string): void => {
      console.error(line)
    })
  try {
    const { written } = await writeGeneratedTypes({ projectRoot: options.cwd })
    for (const path of written) print(`  ✓ ${path}`)
    return 0
  } catch (err) {
    const name = err instanceof Error ? err.name : 'Error'
    const message = err instanceof Error ? err.message : String(err)
    printError(`\n  ✗ ${name}: ${message}\n`)
    return 1
  }
}
