/**
 * Operating-system integration: where data lives, desktop notifications, opening the
 * browser, keeping the computer awake during market hours, and start-at-login on Windows.
 */
import { spawn } from 'node:child_process';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const PLATFORM = process.platform;
export const IS_WINDOWS = PLATFORM === 'win32';
export const IS_MAC = PLATFORM === 'darwin';

/** Per-user data folder (config, cache, alerts, log). MACD_DATA_DIR overrides it. */
export function defaultDataDir() {
  if (process.env.MACD_DATA_DIR) return process.env.MACD_DATA_DIR;
  if (IS_WINDOWS) return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'MACD Monitor');
  if (IS_MAC) return join(homedir(), 'Library', 'Application Support', 'MACD Monitor');
  return join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'macd-monitor');
}

function runDetached(command, args, options = {}) {
  const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true, ...options });
  child.on('error', () => {}); // a missing helper (e.g. notify-send) must not crash the app
  child.unref();
  return child;
}

export function openBrowser(url) {
  if (IS_WINDOWS) runDetached('cmd', ['/c', 'start', '', url]);
  else if (IS_MAC) runDetached('open', [url]);
  else runDetached('xdg-open', [url]);
}

const xmlEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const appleScriptEscape = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/** Shows a desktop notification with a sound. Never throws. */
export function desktopNotify(title, body) {
  if (IS_WINDOWS) {
    // A Windows toast via PowerShell; "reminder" keeps it on screen until dismissed.
    const toast = `<toast scenario="reminder"><visual><binding template="ToastGeneric"><text>${xmlEscape(title)}</text><text>${xmlEscape(body)}</text></binding></visual>`
      + '<audio src="ms-winsoundevent:Notification.Reminder"/><actions><action content="Dismiss" arguments="dismiss" activationType="system"/></actions></toast>';
    const script = [
      '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null',
      '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null',
      '$x = New-Object Windows.Data.Xml.Dom.XmlDocument',
      `$x.LoadXml('${toast.replace(/'/g, "''")}')`,
      "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($x))",
    ].join('; ');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    runDetached('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded]);
  } else if (IS_MAC) {
    runDetached('osascript', ['-e', `display notification "${appleScriptEscape(body)}" with title "${appleScriptEscape(title)}" sound name "Glass"`]);
  } else {
    runDetached('notify-send', ['--urgency=critical', title, body]);
  }
}

/** Sends a phone push via ntfy.sh. Never throws. */
export function phonePush(topic, title, body, log) {
  fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
    method: 'POST',
    body,
    headers: { Title: title, Tags: 'chart_with_upwards_trend', Priority: 'high' },
    signal: AbortSignal.timeout(10_000),
  }).catch((err) => log(`Phone push failed: ${err.message}`));
}

/**
 * Keeps the computer from sleeping while `on` is true.
 * Windows: SetThreadExecutionState. macOS: a `caffeinate` child tied to this process.
 */
export function createSleepGuard(log) {
  let active = false;
  let kernel32 = null;
  let caffeinate = null;

  return async function setAwake(on) {
    if (on === active) return;
    try {
      if (IS_WINDOWS) {
        if (!kernel32) {
          const { dlopen, FFIType } = await import('bun:ffi');
          kernel32 = dlopen('kernel32.dll', { SetThreadExecutionState: { args: [FFIType.u32], returns: FFIType.u32 } });
        }
        const ES_CONTINUOUS = 0x80000000;
        const ES_SYSTEM_REQUIRED = 0x00000001;
        kernel32.symbols.SetThreadExecutionState(on ? ES_CONTINUOUS | ES_SYSTEM_REQUIRED : ES_CONTINUOUS);
      } else if (IS_MAC) {
        if (on) caffeinate = runDetached('caffeinate', ['-i', '-w', String(process.pid)]);
        else if (caffeinate) {
          caffeinate.kill();
          caffeinate = null;
        }
      }
      log(on ? 'Keeping the computer awake for market hours' : 'Market hours over: the computer may sleep normally');
    } catch (err) {
      log(`Could not change the sleep setting (${err.message})`);
    }
    active = on;
  };
}

/** Start-at-login on Windows: a small .cmd file in the user's Startup folder. Null elsewhere. */
export function createAutostart() {
  if (!IS_WINDOWS) return { supported: false, isOn: () => null, set: () => null };
  const startupDir = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  const file = join(startupDir, 'MACD Monitor.cmd');
  return {
    supported: true,
    isOn: () => existsSync(file),
    set(on) {
      if (on) writeFileSync(file, `@echo off\r\nstart "" "${process.execPath}" --background\r\n`);
      else if (existsSync(file)) unlinkSync(file);
      return existsSync(file);
    },
  };
}

/**
 * On Windows a compiled app opens a console window. Relaunch once without it and
 * let this copy exit. Returns true when the caller should exit.
 */
export function relaunchWithoutConsole(args, log) {
  if (!IS_WINDOWS || args.includes('--child') || process.env.MACD_NO_HIDE) return false;
  try {
    spawn(process.execPath, [...args, '--child'], { detached: true, windowsHide: true, stdio: 'ignore' }).unref();
    return true;
  } catch (err) {
    log(`Could not hide the console window (${err.message}); running visibly`);
    return false;
  }
}
