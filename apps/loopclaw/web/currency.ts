import { useI18n } from 'loopzero-ui'

/**
 * A cost in US dollars, written the way the page's language writes money ("US$ 0,0008" in
 * Portuguese, "$0.0008" in English). Every page that shows a cost uses it, so a reply and the usage
 * page never spell the same figure two ways (#58).
 */
export function useUsd(): (amount: number) => string {
  const { formatNumber } = useI18n()
  return (amount) =>
    formatNumber(amount, { style: 'currency', currency: 'USD', maximumSignificantDigits: 3 })
}
