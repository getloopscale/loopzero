/**
 * LoopZero brand logo — the official purple logo from the loopzero-business asset repository.
 *
 * Embedded as base64 PNG (see ./assets/logo-data.ts) so the devtools UI has
 * zero external asset dependency.
 *
 * NEVER use dangerouslySetInnerHTML in any devtools component — see plan EC-20.
 */
import { LOOPZERO_LOGO_BASE64 } from '../assets/logo-data.js'

interface LoopZeroLogoProps {
  size?: number
}

export function LoopZeroLogo({ size = 18 }: Readonly<LoopZeroLogoProps>) {
  return (
    <img
      src={LOOPZERO_LOGO_BASE64}
      alt="LoopZero"
      width={size}
      height={size}
      style={{
        display: 'inline-block',
        flexShrink: 0,
      }}
    />
  )
}
