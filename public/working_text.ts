export const WORKING = 'Claude is working';

export function spokenWorking(step: string): string {
  return step === '' ? WORKING : step;
}
