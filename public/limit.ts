export function limiter(
  n: number,
  { newestFirst = false }: { newestFirst?: boolean } = {},
): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  const next = (): void => {
    if (active >= n) return;
    const go = newestFirst ? waiting.pop() : waiting.shift();
    if (go) go();
  };
  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      waiting.push(() => {
        active++;
        let p: Promise<T>;
        try {
          p = task();
        } catch (error) {
          p = Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
        p.then(resolve, reject).finally(() => {
          active--;
          next();
        });
      });
      queueMicrotask(next);
    });
}
