/** Why something did not work, or nothing. */
export const Problem = ({ children }: { children: string | undefined }) =>
  children === undefined ? null : (
    <p role="alert" className="break-words text-destructive text-sm">
      {children}
    </p>
  )
