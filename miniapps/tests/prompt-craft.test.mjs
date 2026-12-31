import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PICTURE_PROMPT_CRAFT, VIDEO_PROMPT_CRAFT } from '../src/prompt-craft.mjs';
import { MAX_PROMPT_CHARS } from '../src/media-common.mjs';
import * as mcp from '../src/mcp.mjs';

test('picture and video tools carry the prompt rules, and a long prompt fits', () => {
  const tools = mcp.TOOLS;
  assert.ok(Array.isArray(tools), 'the tool list is exported');
  assert.ok(tools.find((tool) => tool.name === 'picture_make').description.endsWith(PICTURE_PROMPT_CRAFT));
  assert.ok(tools.find((tool) => tool.name === 'video_make').description.endsWith(VIDEO_PROMPT_CRAFT));
  assert.ok(MAX_PROMPT_CHARS >= 2500);
});

test('the engine cuts tool descriptions at 4,000 characters, so ours are shorter', () => {
  for (const tool of mcp.TOOLS) assert.ok(tool.description.length <= 4000, `${tool.name}: ${tool.description.length}`);
});
