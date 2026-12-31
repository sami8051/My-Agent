import test from 'node:test';
import assert from 'node:assert/strict';
import { greetingForHour, orbitLogoSlots } from '../src/lib/orbit.ts';
import { ownerInitial } from '../src/lib/avatar.ts';

test('greetingForHour picks the time of day', () => {
  assert.equal(greetingForHour(0), 'Good morning.');
  assert.equal(greetingForHour(11), 'Good morning.');
  assert.equal(greetingForHour(12), 'Good afternoon.');
  assert.equal(greetingForHour(17), 'Good afternoon.');
  assert.equal(greetingForHour(18), 'Good evening.');
  assert.equal(greetingForHour(23), 'Good evening.');
  assert.equal(greetingForHour(25), 'Good morning.');
  assert.equal(greetingForHour(-1), 'Good evening.');
});

test('orbit logos sit on the two outer circles inside the drawing', () => {
  const base = {
    width: 393,
    height: 336,
    centerX: 196.5,
    centerY: 336 * 0.56,
    midRadius: 134,
    outerRadius: 190,
    margin: 25,
  };
  const slots = orbitLogoSlots({ ...base, count: 5 });
  assert.equal(slots.length, 5);
  assert.ok(slots.some((slot) => slot.ring === 'mid'));
  assert.ok(slots.some((slot) => slot.ring === 'outer'));
  for (const slot of slots) {
    const radius = slot.ring === 'mid' ? base.midRadius : base.outerRadius;
    const radians = (slot.theta * Math.PI) / 180;
    const x = base.centerX + radius * Math.sin(radians);
    const y = base.centerY - radius * Math.cos(radians);
    assert.ok(x - base.margin >= 0, `${x} stays off the left edge`);
    assert.ok(x + base.margin <= base.width, `${x} stays off the right edge`);
    assert.ok(y - base.margin >= 0, `${y} stays off the top edge`);
    assert.ok(y + base.margin <= base.height, `${y} stays above the text`);
  }
  assert.deepEqual(orbitLogoSlots({ ...base, count: 0 }), []);
  assert.equal(orbitLogoSlots({ ...base, count: 20 }).length, 5);
});

test('orbit logos are skipped when a narrow drawing has no room for them', () => {
  const slots = orbitLogoSlots({
    count: 5,
    width: 300,
    height: 260,
    centerX: 150,
    centerY: 140,
    midRadius: 110,
    outerRadius: 156,
    margin: 25,
  });
  for (const slot of slots) {
    const radius = slot.ring === 'mid' ? 110 : 156;
    const radians = (slot.theta * Math.PI) / 180;
    const x = 150 + radius * Math.sin(radians);
    const y = 140 - radius * Math.cos(radians);
    assert.ok(x - 25 >= 0 && x + 25 <= 300);
    assert.ok(y - 25 >= 0 && y + 25 <= 260);
  }
});

test('ownerInitial uses the first letter when a server sends a name', () => {
  const base = {
    threadId: 't',
    messages: [],
    turns: [],
    configuration: { provider: 'openai', model: 'm', llmReady: true, modelReconnect: false, integrationsReady: true, conversationResetEnabled: false },
  } as unknown as Parameters<typeof ownerInitial>[0];
  assert.equal(ownerInitial(null), null);
  assert.equal(ownerInitial(base), null);
  assert.equal(ownerInitial({ ...base, ownerName: 'dana' } as typeof base), 'D');
  assert.equal(
    ownerInitial({
      ...base,
      configuration: { ...base.configuration, owner: { name: '  omar' } },
    } as typeof base),
    'O',
  );
  assert.equal(ownerInitial({ ...base, ownerName: '   ' } as typeof base), null);
});
