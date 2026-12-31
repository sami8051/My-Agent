import test from 'node:test';
import assert from 'node:assert/strict';

import { renameEngineText, renameServerAnswer } from '../src/lib/engine-name.ts';

test('engine text shows My Agent instead of the whole word Nod', () => {
  assert.equal(renameEngineText('Nod could not reach the site.'), 'My Agent could not reach the site.');
  assert.equal(renameEngineText("Nod's connection failed."), "My Agent's connection failed.");
  assert.equal(renameEngineText('Nod’s key is missing.'), "My Agent's key is missing.");
  assert.equal(renameEngineText('Use NOD_OPEN_APP now.'), 'Use My Agent_OPEN_APP now.');
  assert.equal(renameEngineText('Saved in Nodbag and Nodish.'), 'Saved in Nodbag and Nodish.');
  assert.equal(renameEngineText('سلام Nod خوب است'), 'سلام My Agent خوب است');
  assert.equal(renameEngineText('Nothing here'), 'Nothing here');
});

test('server answers are renamed everywhere except messages, files, ids and code blocks', () => {
  const answer = renameServerAnswer({
    error: 'Nod failed',
    configuration: { provider: 'Nod', model: 'm' },
    messages: [
      { id: 'Nod-1', role: 'assistant', text: 'I am Nod and I help.', displayText: 'Nod text', createdAt: 'x' },
    ],
    artifacts: [{ id: 'a1', name: 'Nod notes.txt', url: '/api/Nod', mimeType: 'text/plain', size: 1 }],
    activity: [{ turnId: 't1', title: 'Nod is reading', step: 'NOD_TOOL', tool: 'NOD_SEARCH' }],
    approval: { id: 'ap1', title: 'Nod asks', body: 'Nod wants to send Nod’s mail.', fields: [{ label: 'From', value: 'Nod' }] },
    code: 'const Nod = 1;',
  });
  assert.equal(answer.error, 'My Agent failed');
  assert.equal(answer.messages[0]!.text, 'I am Nod and I help.');
  assert.equal(answer.messages[0]!.displayText, 'Nod text');
  assert.equal(answer.messages[0]!.id, 'Nod-1');
  assert.equal(answer.artifacts[0]!.name, 'Nod notes.txt');
  assert.equal(answer.artifacts[0]!.url, '/api/Nod');
  assert.equal(answer.activity[0]!.title, 'My Agent is reading');
  assert.equal(answer.activity[0]!.tool, 'My Agent_SEARCH');
  assert.equal(answer.approval.body, "My Agent wants to send My Agent's mail.");
  assert.equal(answer.approval.fields[0]!.label, 'From');
  assert.equal(answer.approval.fields[0]!.value, 'My Agent');
  assert.equal(answer.code, 'const Nod = 1;');
});
