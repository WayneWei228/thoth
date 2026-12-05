export interface StartedSession {
  id: string;
  already?: boolean;
}

export interface LocalNewIo<R extends StartedSession> {
  ownApp: boolean;
  start: (args: Record<string, unknown> & { ownApp: boolean }) => Promise<R>;
  poll: () => Promise<unknown>;
  deliver: (id: string, text: string) => Promise<unknown>;
  log: (line: string) => void;
}

export async function startLocalNew<R extends StartedSession>(
  body: Record<string, unknown>,
  io: LocalNewIo<R>,
): Promise<{ result: R; queued: Promise<void> }> {
  const result = await io.start({ ...body, ownApp: io.ownApp });
  const first = typeof body['text'] === 'string' ? body['text'].trim() : '';
  const queued = first
    ? io
        .poll()
        .then(() => io.deliver(result.id, first))
        .then(
          () => undefined,
          (e: unknown) => {
            io.log(
              `new: ${result.id}: the first message was not delivered: ${e instanceof Error ? e.message : String(e)}`,
            );
          },
        )
    : Promise.resolve();
  return { result, queued };
}
