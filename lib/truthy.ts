export const ne = (s: string | null | undefined): s is string => s !== undefined && s !== null && s !== '';

export const truthy = (v: unknown): boolean => Boolean(v);

export const text = (v: unknown): string => String(v);
