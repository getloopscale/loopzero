/** No card with this id on the board. */
export class CardNotFoundError extends Error {
  override readonly name = 'CardNotFoundError'
  constructor(readonly cardId: string) {
    super(`No card "${cardId}" on the board.`)
  }
}

/** The card's phase does not lead to the one asked for. The card stays where it is. */
export class MoveRejectedError extends Error {
  override readonly name = 'MoveRejectedError'
  constructor(
    readonly cardId: string,
    readonly from: string,
    readonly to: string,
    readonly allowed: readonly string[],
  ) {
    const options = allowed.length > 0 ? allowed.map((key) => `"${key}"`).join(', ') : 'nowhere'
    super(
      `Card "${cardId}" cannot go from "${from}" to "${to}". From there it goes to: ${options}.`,
    )
  }
}
