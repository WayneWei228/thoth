export const PROBE_JXA = String.raw`ObjC.import('AppKit');
ObjC.bindFunction('AXIsProcessTrusted', ['bool', []]);
ObjC.bindFunction('CGPreflightScreenCaptureAccess', ['bool', []]);
ObjC.bindFunction('getpid', ['int', []]);
function responsible() {
  try {   // private libsystem call; no app above this process: it is its own responsible process
    ObjC.bindFunction('responsibility_get_pid_responsible_for_pid', ['int', ['int']]);
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier($.responsibility_get_pid_responsible_for_pid($.getpid()));
    return app.isNil() || app.bundleURL.isNil() ? '' : ObjC.unwrap(app.bundleURL.path);
  } catch (e) { return ''; }
}
JSON.stringify({ accessibility: $.AXIsProcessTrusted() ? 'granted' : 'denied',
  screen_recording: $.CGPreflightScreenCaptureAccess() ? 'granted' : 'denied', responsible: responsible() });
`;

export function probeCommand(): string[] {
  return ['/usr/bin/osascript', '-l', 'JavaScript', '-e', PROBE_JXA];
}
