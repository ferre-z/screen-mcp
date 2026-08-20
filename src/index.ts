#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { readFileSync } from 'node:fs';

import {
  captureFullscreen,
  captureRegion,
  captureWindow,
  findWindow,
  listWindows,
} from './capture.js';
import type { WindowInfo } from './capture.js';
import { analyzeImage, getGeminiClient } from './gemini.js';

const server = new McpServer(
  {
    name: 'screen-mcp',
    version: '0.1.0',
    description:
      'MCP server providing screen capture (region, window, fullscreen) via grim on ' +
      'Hyprland/Wayland, and image analysis via the Gemini API.',
  },
  {
    instructions:
      'MCP server providing screen capture (region, window, fullscreen) via grim on ' +
      'Hyprland/Wayland, and image analysis via the Gemini API. Requires grim, slurp, ' +
      'and hyprctl (Omarchy/Hyprland). Set GEMINI_API_KEY for image analysis tools.',
  },
);

// ─── helper ──────────────────────────────────────────────────────────────

function toImageContent(buffer: Buffer, mimeType = 'image/png') {
  return {
    type: 'image' as const,
    data: buffer.toString('base64'),
    mimeType,
  };
}

function errorContent(msg: string) {
  return {
    content: [{ type: 'text' as const, text: `Error: ${msg}` }],
    isError: true as const,
  };
}

// ─── list_windows ────────────────────────────────────────────────────────

server.registerTool(
  'list_windows',
  {
    title: 'List Windows',
    description:
      'List all visible windows on the Hyprland desktop via hyprctl. ' +
      'Use the returned address with screenshot_window, or use "focused" to ' +
      'target the active window.',
    inputSchema: z.object({
      workspace: z.string().optional().describe('Filter to a specific workspace ID or name'),
    }),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  async ({ workspace }) => {
    try {
      const windows = await listWindows();
      const filtered = workspace
        ? windows.filter((w) => String(w.workspace) === workspace)
        : windows;

      const lines = filtered.map((w: WindowInfo) => {
        const focus = w.focused ? '[focused]' : '[       ]';
        return (
          `${focus} ws:${w.workspace} "${w.title}" (${w.class}) ` +
          `at [${w.at[0]},${w.at[1]}] size ${w.size[0]}x${w.size[1]} ` +
          `-- address: ${w.address}`
        );
      });

      return {
        content: [
          {
            type: 'text',
            text: `Found ${filtered.length} window(s):\n${lines.join('\n')}`,
          },
        ],
      };
    } catch (e) {
      return errorContent((e as Error).message);
    }
  },
);

// ─── screenshot_region ──────────────────────────────────────────────────

server.registerTool(
  'screenshot_region',
  {
    title: 'Screenshot Region',
    description:
      'Capture a rectangular screen region by pixel coordinates using grim ' +
      '(Wayland wlroots screencopy). Coordinates are in layout pixels. ' +
      'Returns the image inline as base64.',
    inputSchema: z.object({
      x: z.number().int().min(0).describe('Top-left X coordinate in pixels'),
      y: z.number().int().min(0).describe('Top-left Y coordinate in pixels'),
      width: z.number().int().positive().describe('Region width in pixels'),
      height: z.number().int().positive().describe('Region height in pixels'),
      include_cursor: z.boolean().default(false).describe('Include the mouse cursor in the screenshot'),
      scale: z.number().positive().max(1).optional().describe('Downscale factor (e.g. 0.5 for half resolution) to reduce image size'),
    }),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  async ({ x, y, width, height, include_cursor, scale }) => {
    try {
      const buffer = await captureRegion(x, y, width, height, { includeCursor: include_cursor, scale });
      return { content: [toImageContent(buffer)] };
    } catch (e) {
      return errorContent((e as Error).message);
    }
  },
);

// ─── screenshot_window ──────────────────────────────────────────────────

server.registerTool(
  'screenshot_window',
  {
    title: 'Screenshot Window',
    description:
      'Capture a specific window by title, class, address, or the keyword "focused". ' +
      'Uses hyprctl to resolve the window and grim -T to capture it. ' +
      'Returns the image inline as base64.',
    inputSchema: z.object({
      window: z
        .string()
        .min(1)
        .describe(
          'Window to capture: "focused" for the active window, an exact address (0x...), ' +
            'or a substring matched against window title and class',
        ),
      include_cursor: z.boolean().default(false).describe('Include the mouse cursor in the screenshot'),
    }),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  async ({ window, include_cursor }) => {
    try {
      const w = await findWindow(window);
      const buffer = await captureWindow(w, { includeCursor: include_cursor });
      return { content: [toImageContent(buffer)] };
    } catch (e) {
      return errorContent((e as Error).message);
    }
  },
);

// ─── screenshot_fullscreen ───────────────────────────────────────────────

server.registerTool(
  'screenshot_fullscreen',
  {
    title: 'Screenshot Fullscreen',
    description: 'Capture the entire screen using grim. Returns the image inline as base64.',
    inputSchema: z.object({
      include_cursor: z.boolean().default(false).describe('Include the mouse cursor in the screenshot'),
    }),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  async ({ include_cursor }) => {
    try {
      const buffer = await captureFullscreen({ includeCursor: include_cursor });
      return { content: [toImageContent(buffer)] };
    } catch (e) {
      return errorContent((e as Error).message);
    }
  },
);

// ─── analyze_image ───────────────────────────────────────────────────────

server.registerTool(
  'analyze_image',
  {
    title: 'Analyze Image (Gemini)',
    description:
      'Send an image to the Gemini API for visual reasoning. ' +
      'Useful when the calling model has no native image encoder. ' +
      'Provide either a base64-encoded image or a local file path.',
    inputSchema: z.object({
      image: z.string().optional().describe('Base64-encoded image data'),
      image_path: z.string().optional().describe('Path to a local image file'),
      mime_type: z.string().default('image/png').describe('MIME type of the image (e.g. image/png, image/jpeg)'),
      prompt: z.string().min(1).describe('What to analyze or ask about the image'),
      model: z.string().optional().describe('Gemini model to use (default: gemini-2.5-flash)'),
    }),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
    },
  },
  async ({ image, image_path, mime_type, prompt, model }) => {
    try {
      let buffer: Buffer;
      if (image_path) {
        buffer = readFileSync(image_path);
      } else if (image) {
        buffer = Buffer.from(image, 'base64');
      } else {
        return errorContent('Either "image" (base64) or "image_path" must be provided');
      }
      const text = await analyzeImage(buffer, prompt, { mimeType: mime_type, model });
      return { content: [{ type: 'text', text }] };
    } catch (e) {
      return errorContent((e as Error).message);
    }
  },
);

// ─── screenshot_and_analyze ──────────────────────────────────────────────

server.registerTool(
  'screenshot_and_analyze',
  {
    title: 'Screenshot & Analyze',
    description:
      'Capture a screen region and immediately send it to Gemini for analysis in a single call. ' +
      'Combines screenshot_region and analyze_image. Useful for agents without native vision.',
    inputSchema: z.object({
      x: z.number().int().min(0).describe('Top-left X coordinate in pixels'),
      y: z.number().int().min(0).describe('Top-left Y coordinate in pixels'),
      width: z.number().int().positive().describe('Region width in pixels'),
      height: z.number().int().positive().describe('Region height in pixels'),
      prompt: z.string().min(1).describe('What to analyze or ask about the screenshot'),
      include_cursor: z.boolean().default(false).describe('Include the mouse cursor in the screenshot'),
      scale: z.number().positive().max(1).optional().describe('Downscale factor for the screenshot before sending to Gemini'),
      model: z.string().optional().describe('Gemini model to use (default: gemini-2.5-flash)'),
    }),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
    },
  },
  async ({ x, y, width, height, prompt, include_cursor, scale, model }) => {
    try {
      const buffer = await captureRegion(x, y, width, height, {
        includeCursor: include_cursor,
        scale,
      });
      const text = await analyzeImage(buffer, prompt, { model });
      return { content: [{ type: 'text', text }] };
    } catch (e) {
      return errorContent((e as Error).message);
    }
  },
);

// ─── bootstrap ───────────────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('screen-mcp: server running on stdio');
}

main().catch((error) => {
  console.error('screen-mcp: fatal error:', error);
  process.exit(1);
});
