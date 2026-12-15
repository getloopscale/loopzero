import type { Card } from './card.js'

/** Where cards are kept. Each method takes effect whole or not at all. */
export interface BoardStore {
  /** Save a card, or return the one that has its `key` already. */
  insertCard(card: Card): Promise<{ card: Card; created: boolean }>
  getCard(id: string): Promise<Card | undefined>
  /** The oldest first. */
  listCards(filter?: { phase?: string }): Promise<Card[]>
  /** Put `next` in place of `previous`. `false` when the card is no longer `previous`. */
  replaceCard(previous: Card, next: Card): Promise<boolean>
}

/** Cards in this process's memory: lost on a restart, and unknown to another instance. */
export function createInMemoryBoardStore(): BoardStore {
  const cards = new Map<string, Card>()
  return {
    insertCard: (card) => {
      const same = [...cards.values()].find(({ key }) => key !== undefined && key === card.key)
      if (same === undefined) cards.set(card.id, card)
      return Promise.resolve({ card: same ?? card, created: same === undefined })
    },
    getCard: (id) => Promise.resolve(cards.get(id)),
    listCards: ({ phase } = {}) =>
      Promise.resolve([...cards.values()].filter((card) => (phase ?? card.phase) === card.phase)),
    replaceCard: (previous, next) => {
      const current = cards.get(previous.id)
      const unchanged = current?.revision === previous.revision
      if (unchanged) cards.set(previous.id, next)
      return Promise.resolve(unchanged)
    },
  }
}
