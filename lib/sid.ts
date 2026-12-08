export const UUID_SID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
export const OPENCODE_SID = /^ses_[\dA-Za-z]{26}$/;

export const isSid = (s: unknown): s is string => typeof s === 'string' && (UUID_SID.test(s) || OPENCODE_SID.test(s));
