import { execFile } from 'node:child_process';

const GRIM_MAX_BUFFER = 50 * 1024 * 1024; // 50MB for full-screen PNG captures

export interface WindowInfo {
  address: string;
  stableId: string;
  title: string;
  class: string;
  workspace: number;
  at: [number, number];
  size: [number, number];
  focused: boolean;
  monitor: string;
}

export interface CaptureOptions {
  includeCursor?: boolean;
  scale?: number;
}

function runGrim(args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      'grim',
      args,
      { encoding: null, maxBuffer: GRIM_MAX_BUFFER },
      (error, stdout, stderr) => {
        if (error) {
          const msg =
            error.code === 'ENOENT'
              ? `grim is not installed or not on PATH`
              : `grim failed (exit ${error.code ?? '?'})`;
          reject(new Error(`${msg}${stderr ? `: ${stderr.toString().trim()}` : ''}`));
        } else {
          resolve(stdout as Buffer);
        }
      },
    );
  });
}

/** Capture the full screen via grim (Wayland wlroots screencopy). */
export async function captureFullscreen(opts: CaptureOptions = {}): Promise<Buffer> {
  const args = ['-t', 'png'];
  if (opts.includeCursor) args.push('-c');
  args.push('-');
  return runGrim(args);
}

/** Capture a rectangular region given in layout pixels. */
export async function captureRegion(
  x: number,
  y: number,
  width: number,
  height: number,
  opts: CaptureOptions = {},
): Promise<Buffer> {
  const geometry = `${x},${y} ${width}x${height}`;
  const args: string[] = ['-g', geometry, '-t', 'png'];
  if (opts.includeCursor) args.push('-c');
  if (opts.scale) args.push('-s', String(opts.scale));
  args.push('-');
  return runGrim(args);
}

/** Capture a single window. Tries `grim -T <stableId>` first (toplevel handle),
 *  falls back to `grim -g` with the window geometry if the toplevel handle
 *  is not found (e.g. on compositors without ext-foreign-toplevel). */
export async function captureWindow(
  window: WindowInfo,
  opts: CaptureOptions = {},
): Promise<Buffer> {
  const args: string[] = ['-t', 'png'];
  if (opts.includeCursor) args.push('-c');
  args.push('-');

  // Primary: capture by toplevel handle (stableId from hyprctl)
  const toplevelArgs = ['-T', window.stableId, ...args];
  try {
    return await runGrim(toplevelArgs);
  } catch {
    // Fallback: capture by geometry (at + size from hyprctl)
    const geometry = `${window.at[0]},${window.at[1]} ${window.size[0]}x${window.size[1]}`;
    const geomArgs = ['-g', geometry, ...args];
    return runGrim(geomArgs);
  }
}

/** List all windows via `hyprctl clients -j`. */
export async function listWindows(): Promise<WindowInfo[]> {
  return new Promise((resolve, reject) => {
    execFile('hyprctl', ['clients', '-j'], (error, stdout, stderr) => {
      if (error) {
        const msg =
          error.code === 'ENOENT'
            ? 'hyprctl is not installed or not on PATH — this server requires an Omarchy/Hyprland system'
            : `hyprctl failed (exit ${error.code ?? '?'})`;
        reject(new Error(`${msg}${stderr ? `: ${stderr.toString().trim()}` : ''}`));
        return;
      }
      try {
        const clients = JSON.parse(stdout.toString());
        resolve(
          clients.map((c: any) => ({
            address: c.address || '',
            stableId: c.stableId || c.address || '',
            title: c.title || '(no title)',
            class: c.class || c.initialClass || '',
            workspace: typeof c.workspace === 'object' ? c.workspace.id || 0 : c.workspace || 0,
            at: (c.at as [number, number]) || [0, 0],
            size: (c.size as [number, number]) || [0, 0],
            focused: c.focusHistoryID === 0,
            monitor: c.monitor || '',
          })),
        );
      } catch (e) {
        reject(new Error(`Failed to parse hyprctl output: ${(e as Error).message}`));
      }
    });
  });
}

/**
 * Resolve a window query to a WindowInfo.
 * - "focused" returns the currently focused window
 * - A hex address (0x...) matches exactly against window.address
 * - Otherwise substring match against title and class (case-insensitive)
 */
export async function findWindow(query: string): Promise<WindowInfo> {
  const windows = await listWindows();

  if (query === 'focused' || query === 'focus') {
    const focused = windows.find((w) => w.focused);
    if (!focused) throw new Error('No focused window found');
    return focused;
  }

  // Exact address match (e.g. 0x557ba78d29c0)
  if (query.startsWith('0x')) {
    const exact = windows.find((w) => w.address === query);
    if (exact) return exact;
  }

  // Substring match on title or class
  const lower = query.toLowerCase();
  const match = windows.find(
    (w) => w.title.toLowerCase().includes(lower) || w.class.toLowerCase().includes(lower),
  );

  if (!match) {
    const available = windows
      .slice(0, 20)
      .map((w) => `  "${w.title}" (${w.class}) [${w.address}]`)
      .join('\n');
    throw new Error(
      `No window found matching "${query}". Available windows:\n${available}${windows.length > 20 ? `\n... and ${windows.length - 20} more` : ''}`,
    );
  }

  return match;
}
