export function expand(fmt: string, lookup: (name: string) => string | undefined): string {
  return fmt.replaceAll(/##|#\{([^}]*)\}/g, (m: string, name: string | undefined) =>
    m === '##' ? '#' : (lookup(name ?? '') ?? ''),
  );
}
