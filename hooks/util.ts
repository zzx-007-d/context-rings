// An error's own message, without the "Error: " String() would put before it.
export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))
