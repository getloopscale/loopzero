/**
 * The entry-point load gate (`check-pack-entry-points-load.mjs`) must say WHY `npm install` of a
 * tarball failed.
 *
 * Release run 38473703093 failed for `loopzero-agents` with only
 * `Command failed: npm install /tmp/load-.../loopzero-agents-15.1.1.tgz /tmp/load-siblings-...`: the
 * gate printed the first 110 characters of `err.message`, and those were filled by the argv, so
 * npm's own error never reached the log. A rerun passed, and nobody could tell a registry hiccup
 * from a package that does not install.
 *
 * The gate now prints npm's whole stderr, and retries the install once, printing the first failure
 * in full when the retry succeeds, so a transient error stays visible without failing the release.
 */
import { describe, expect, it } from 'vitest'

import {
  describeCommandFailure,
  missingPackage,
  peerSpecs,
  siblingPeerOverrides,
  specForMissing,
  runWithOneRetry,
} from '../../scripts/describe-command-failure.mjs'

const LONG_ARGV = `npm install ${'/tmp/load-siblings-abcdef/loopzero-presenter-1.0.0.tgz '.repeat(6)}`
const NPM_STDERR = [
  'npm error code ECONNRESET',
  'npm error network aborted',
  'npm error A complete log of this run can be found in: /home/runner/.npm/_logs/debug-0.log',
].join('\n')

/** The shape `execFileSync` throws: the argv in `message`, npm's output in `stderr`. */
function execFailure(): Error & { stderr: Buffer; status: number } {
  return Object.assign(new Error(`Command failed: ${LONG_ARGV}\n${NPM_STDERR}`), {
    stderr: Buffer.from(NPM_STDERR),
    status: 1,
  })
}

describe('the entry-point gate reports why an install failed', () => {
  it('test_the_failure_description_carries_every_line_of_npm_stderr', () => {
    const text = describeCommandFailure(execFailure())

    for (const line of NPM_STDERR.split('\n')) expect(text).toContain(line)
    expect(text).toContain('exit code 1')
  })

  it('test_a_failure_with_no_stderr_falls_back_to_the_whole_message', () => {
    const err = new Error(`Command failed: ${LONG_ARGV}\nspawn npm ETIMEDOUT`)

    expect(describeCommandFailure(err)).toContain('spawn npm ETIMEDOUT')
  })

  it('test_a_transient_failure_is_retried_once_and_its_first_error_is_logged', () => {
    const logged: string[] = []
    let calls = 0

    const result = runWithOneRetry(
      () => {
        calls += 1
        if (calls === 1) throw execFailure()
        return 'installed'
      },
      (line) => logged.push(line),
    )

    expect(result).toBe('installed')
    expect(calls).toBe(2)
    expect(logged.join('\n')).toContain('npm error code ECONNRESET')
  })

  it('test_a_failure_that_repeats_throws_with_both_descriptions', () => {
    let calls = 0
    const attempt = () => {
      calls += 1
      throw execFailure()
    }

    expect(() => runWithOneRetry(attempt, () => {})).toThrow(/ECONNRESET[\s\S]*ECONNRESET/)
    expect(calls).toBe(2)
  })
})

describe('the entry-point gate installs the peers a consumer owes', () => {
  it('test_a_required_loopzero_peer_not_packed_installs_at_its_declared_range', () => {
    const specs = peerSpecs(
      {
        peerDependencies: {
          'loopzero-sdk': '>=12.0.0 <14',
          'loopzero-gateway': '>=0.30.0 <1',
          'bonjour-service': '1.4.4',
          react: '>=18',
        },
        peerDependenciesMeta: { 'loopzero-gateway': { optional: true } },
      },
      new Set(),
    )

    expect(specs).toContain('loopzero-sdk@>=12.0.0 <14')
    expect(specs).toContain('react@18')
    expect(specs.some((s) => s.startsWith('loopzero-gateway'))).toBe(false)
  })

  it('test_a_packed_sibling_peer_is_left_to_its_tarball', () => {
    const specs = peerSpecs(
      { peerDependencies: { loopzero: '>=0.9.0 <1.0.0', 'loopzero-agents': '^1.0.0' } },
      new Set(['loopzero', 'loopzero-agents']),
    )

    expect(specs).toEqual([])
  })
})

describe('the entry-point gate supplies what an entry imports and the consumer owes', () => {
  const manifest = {
    peerDependencies: { 'loopzero-gateway': '>=0.30.0 <1', 'loopzero-sdk': '>=12.0.0 <14' },
    peerDependenciesMeta: { 'loopzero-gateway': { optional: true } },
  }
  const tarballs = new Map([['loopzero-presenter', '/tmp/presenter.tgz']])

  it('test_the_missing_package_is_read_from_node_stderr', () => {
    expect(
      missingPackage(
        "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'loopzero-gateway' imported",
      ),
    ).toBe('loopzero-gateway')
    expect(missingPackage('SyntaxError: boom')).toBeUndefined()
  })

  it('test_an_optional_peer_is_installed_at_its_range_and_a_packed_sibling_from_its_tarball', () => {
    expect(specForMissing('loopzero-gateway', manifest, tarballs)).toBe(
      'loopzero-gateway@>=0.30.0 <1',
    )
    expect(specForMissing('loopzero-presenter', manifest, tarballs)).toBe('/tmp/presenter.tgz')
  })

  it('test_an_undeclared_dependency_is_not_supplied', () => {
    expect(specForMissing('left-pad', manifest, tarballs)).toBeUndefined()
    expect(specForMissing('loopzero-sdk', manifest, tarballs)).toBeUndefined()
  })
})

describe('a required peer this run also packs', () => {
  const manifests = new Map<string, object>([
    ['loopzero-next', { peerDependencies: { loopzero: '>=0.9.0 <1.0.0', next: '^16' } }],
    [
      'loopzero',
      {
        dependencies: { 'loopzero-http': '^0.1.0', zod: '^4' },
        peerDependencies: { 'loopzero-agents': '>=0.8.0' },
        peerDependenciesMeta: { 'loopzero-agents': { optional: true } },
      },
    ],
    ['loopzero-http', {}],
    ['loopzero-agents', {}],
    [
      'loopzero-host',
      { dependencies: { loopzero: '^0.8.0' }, peerDependencies: { loopzero: '*' } },
    ],
  ])
  const tarballs = new Map([...manifests.keys()].map((name) => [name, `/tmp/${name}.tgz`]))

  it('comes from its tarball, with the siblings it depends on', () => {
    expect(siblingPeerOverrides('loopzero-next', manifests, tarballs)).toEqual({
      loopzero: 'file:/tmp/loopzero.tgz',
      'loopzero-http': 'file:/tmp/loopzero-http.tgz',
    })
  })

  it('is left to the install when the package also depends on it', () => {
    expect(siblingPeerOverrides('loopzero-host', manifests, tarballs)).toEqual({
      'loopzero-http': 'file:/tmp/loopzero-http.tgz',
    })
  })
})
