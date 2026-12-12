import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, step, CONFIG } from './engine.mjs';
const game = () => createGame(42, CONFIG);
const move = (s, drag = 0) => step(s, { axis: 0, drag }, CONFIG);
test('漏怪只结算一次，正面碰撞只扣兵', () => {
  const s = game();
  s.pressure = 95;
  s.armyCount = 100;
  s.enemies = [-0.8, 0].map((x, id) => ({
    x,
    id: 500 + id,
    z: 0.1,
    prevZ: 0.1,
    hp: 50,
    maxHp: 50,
    kind: 'normal',
    damage: 3,
    spent: false,
  }));
  move(s);
  move(s);
  assert.equal(s.breaches, 1);
  assert.equal(s.pressure, 6);
  assert.equal(s.armyCount, 46);
});
test('强化选择暂停时间且不改站位，重开清空成长', () => {
  const s = game();
  s.xp = 36;
  move(s, 0.31);
  assert.equal(new Set(s.choices).size, 3);
  const perk = s.choices[0];
  for (let i = 0; i < 180; i++) move(s, -0.1);
  assert.equal(s.tick, 1);
  assert.equal(s.playerX, 0.31);
  assert.equal(s.perks[perk], 1);
  assert.equal(game().perks[perk], 0);
});
test('双红门只结算一侧，射击能翻蓝', () => {
  const s = game();
  s.elapsed = 240;
  move(s, 0.5);
  assert.ok(s.gates.every((g) => g.value < 0) && s.gates.length === 2);
  for (let i = 0; i < 334; i++) move(s);
  assert.ok(s.armyCount > 10);
  assert.ok(!s.gates.some((g) => g.rowId === 1));
  assert.equal(s.events.filter((e) => e.type === 'GATE_CONSUMED').length, 1);
});
test('首领存活时延长章节，击杀后发放补给并进入下一章', () => {
  const s = game();
  s.chapter = 3;
  s.elapsed = 2880;
  move(s);
  const boss = s.enemies.find((e) => e.kind === 'boss');
  s.elapsed = 3601;
  move(s);
  assert.equal(s.chapter, 3);
  boss.hp = 1;
  s.enemies = [boss];
  s.air = s.tick + 181;
  move(s);
  assert.equal(s.bosses, 1);
  while (s.choices.length) move(s);
  move(s);
  assert.equal(s.chapter, 4);
  assert.equal(s.gun, 2);
});
test('零件升级不随临时武器失效', () => {
  const s = game();
  s.weapon = 'LASER';
  s.weaponUntil = 20;
  s.barrels.push({
    id: 999,
    x: 0,
    z: 12,
    prevZ: 12,
    radiusX: 0.14,
    radiusZ: 1,
    hp: 1,
    maxHp: 1,
    rewardKind: 'PART',
    rewardValue: 0,
    spent: false,
  });
  for (let i = 0; i < 25; i++) move(s);
  assert.equal(s.weapon, 'RIFLE');
  assert.equal(s.gun, 2);
});
