const ESC = '\u001B';
const QUERY = new RegExp(
  [
    String.raw`${ESC}\[[>=]?\d*c`,
    String.raw`${ESC}\[\??[56]n`,
    String.raw`${ESC}\[>\d*q`,
    String.raw`${ESC}\[\??\d+\$p`,
    String.raw`${ESC}\[(?:1[134-9]|2[01])(?:;\d+)?t`,
    String.raw`${ESC}\[\?u`,
    String.raw`${ESC}\](?:1[0-9]|4;\d+|52;[^;\u0007${ESC}]*);\?(?:\u0007|${ESC}\\)`,
    String.raw`${ESC}P(?:\+q|\$q)[^${ESC}]*${ESC}\\`,
  ].join('|'),
  'g',
);
const OPEN_TAIL = new RegExp(
  String.raw`${ESC}(?:\[[\d;>=?$]*|\][^\u0007${ESC}]*|P[^${ESC}]*|\][^\u0007]*${ESC}|P[^${ESC}]*${ESC})?$`,
);
const MAX_TAIL = 512;

export function queryFilter(): (chunk: string) => string {
  let held = '';
  return (chunk) => {
    const text = held + chunk;
    held = '';
    const tail = OPEN_TAIL.exec(text);
    let body = text;
    if (tail && tail[0].length <= MAX_TAIL) {
      held = tail[0];
      body = text.slice(0, tail.index);
    }
    return body.replaceAll(QUERY, '');
  };
}
