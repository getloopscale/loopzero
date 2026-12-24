/**
 * The versions of this repository's packages at the moment this `create-loopzero` was built. The
 * build inlines them (`tsup.config.ts`), and `create-loopzero` is built after `changeset version`,
 * so a published scaffolder carries the versions released with it (getloopscale/loopzero#424).
 * `loopzero-sdk`, which lives in another repository, comes from the floor `loopzero` declares for it.
 * Run from source, nothing is inlined and the template's own pins stand.
 */
declare const __FIRST_PARTY_VERSIONS__: Readonly<Record<string, string>> | undefined

const BUILT_WITH: Readonly<Record<string, string>> =
  typeof __FIRST_PARTY_VERSIONS__ === 'undefined' ? {} : __FIRST_PARTY_VERSIONS__

/**
 * Point every first-party dependency of a scaffolded `package.json` at `^<version>`, the version
 * that shipped with this scaffolder. A caret on 0.x pins the minor, so a template left at an older
 * minor would install an older framework line than the one just released.
 *
 * A prerelease version is skipped: a scaffolded app is a new consumer and belongs on the stable
 * line, which the template's pin already names.
 */
export function pinFirstPartyVersions(
  manifest: string,
  versions: Readonly<Record<string, string>> = BUILT_WITH,
): string {
  return manifest
    .split('\n')
    .map((line) => {
      // One dependency per line, as the template writes them. The closing quote bounds the name,
      // so `loopzero` never matches `"loopzero-agents"`.
      const indent = line.slice(0, line.length - line.trimStart().length)
      const match = /^"([^"]+)"(\s*:\s*)"[^"]*"(.*)$/.exec(line.trimStart())
      if (match === null) return line
      const [, name = '', separator = '', rest = ''] = match
      const version: string | undefined = Object.hasOwn(versions, name) ? versions[name] : undefined
      if (version === undefined || version.includes('-')) return line
      return `${indent}"${name}"${separator}"^${version}"${rest}`
    })
    .join('\n')
}
