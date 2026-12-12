import type { GameConfig } from './config';
import type { GameState, Zombie, BarrelReward } from './game';
import { notify, upgrade } from './progression';

export function random(s: GameState, stream: keyof GameState['rng'], c: GameConfig) {
  const next = (s.rng[stream] + c.random.increment) >>> 0;
  s.rng[stream] = next;
  let bits = Math.imul(next ^ (next >>> 15), next | 1);
  bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
  return ((bits ^ (bits >>> 14)) >>> 0) / c.random.range;
}
type Side = -1 | 1;
type Kind = Zombie['kind'];
export const traits = {
  normal: [1, 1, 1, 11],
  runner: [0.6, 1.55, 1, 14],
  shield: [3, 0.92, 1.5, 17],
  giant: [8, 0.78, 2.5, 28],
  volatile: [1.5, 1, 1, 10],
  boss: [1, 0, 1, 0],
};
export const health = (s: GameState) =>
  (6 + 9 * (s.chapter - 1) ** 1.65) *
  (1 + Math.min(1, s.elapsed / 3600)) *
  (1 + Math.max(0, s.chapter - 4) ** 3 / 18);
export function direct(s: GameState, c: GameConfig) {
  const t = s.elapsed++;
  const n = s.chapter;
  const side = (): Side => (random(s, 'enemies', c) < 0.5 ? -1 : 1);
  const roll = () => random(s, 'barrels', c);
  const body = (x: number, z: number) => ({ id: s.nextId++, x, z, prevZ: z });
  function enemy(x: number, kind: Kind = 'normal', z = 78) {
    const hp =
      kind === 'boss' ? 4300 * (n / 3) ** 2.25 * (1 + Math.max(0, n - 4) ** 3 / 18) : health(s) * traits[kind][0];
    const damage = Math.ceil((1 + n) * traits[kind][2]);
    s.enemies.push({ ...body(x, z), kind, hp, maxHp: hp, damage, spent: false });
  }
  function barrel(x: number, rewardKind: BarrelReward, base: number, value = 0) {
    const hp = Math.ceil(base * n ** 1.35);
    const order = c.weapon.heavyOrder;
    const rewardValue = rewardKind === 'WEAPON' ? order[Math.floor(roll() * order.length)] : value;
    s.barrels.push({
      ...body(x, 65),
      hp,
      maxHp: hp,
      rewardKind,
      rewardValue,
      spent: false,
      radiusX: c.barrels.radiusX,
      radiusZ: c.barrels.radiusZ,
    });
  }
  function row(pattern: 'easy' | 'red' | 'rich' | 'risk' | 'multiply' | 'repair' | 'upgrade') {
    const favored = random(s, 'gates', c) < 0.5 ? 1 : -1;
    s.rowId++;
    for (const lane of [-1, 1] as const) {
      const high = favored === lane;
      const special = high && ['repair', 'upgrade'].includes(pattern);
      const mult = high && pattern === 'multiply';
      const negative = pattern === 'red' || (high && !special && pattern !== 'rich');
      const cost = pattern === 'easy' ? 3 : pattern === 'red' ? (high ? 10 : 5) : pattern === 'risk' ? 30 : 15;
      const value = negative ? -cost * n : pattern === 'rich' ? 5 : pattern === 'easy' ? 2 : 10;
      s.gates.push({
        ...body(lane / 2, c.runwayLength),
        rowId: s.rowId,
        side: lane,
        kind: mult ? 'MULTIPLIER' : special ? (pattern === 'repair' ? 'REPAIR' : 'UPGRADE') : 'ADD',
        status: negative ? 'NEGATIVE' : 'POSITIVE',
        value: special ? 0 : value,
        maxReward: (high && negative ? (pattern === 'risk' ? 60 : 25) : 15) * n,
        damageBuffer: 0,
      });
    }
    if (pattern === 'multiply' || pattern === 'risk') {
      enemy(0.5 * favored, 'shield', 68);
      if (pattern === 'multiply')
        s.gates.find((g) => g.rowId === s.rowId && g.kind === 'MULTIPLIER')!.guardId = s.nextId - 1;
      enemy(0.32 * favored, 'normal', 75);
      enemy(0.68 * favored, 'normal', 75);
    }
  }
  function wave(lane: Side, count: number) {
    const extra = s.armyCount > 140 * n && random(s, 'enemies', c) < 0.3;
    for (let i = 0; i < count; i++) {
      const kind = i === 0 && extra ? 'shield' : i === 1 ? 'volatile' : i === 3 ? 'runner' : 'normal';
      enemy(lane * (0.22 + 0.19 * (i % 4)), kind, 62 + Math.floor(i / 4) * 7);
    }
  }
  const phase =
    t < 720
      ? '扩军'
      : t < 1440
        ? '资源争夺'
        : t < 2160
          ? '守门尸潮'
          : t < 2880
            ? '火力增幅'
            : n % 3
              ? '最终尸潮'
              : '首领战';
  s.phase = phase;
  if (t === 0) row('easy');
  if (t === 120) barrel(side() * 0.55, 'ARMY', 9, 5 * n);
  if (t === 240) {
    row('red');
    enemy(-0.55);
    enemy(0.55);
  }
  if (t === 390) barrel(side() * 0.5, 'PART', 15);
  if (t === 540) row(n === 1 ? 'rich' : s.pressure > 45 ? 'repair' : 'upgrade');
  if (t === 720) s.splitRun = { startedAt: s.tick, endsAt: s.tick + 720, supplySide: side() };
  if (t === 1440) s.splitRun = null;
  if (t === 2160) {
    const supplySide = side();
    s.amplifierRun = { startedAt: s.tick, endsAt: s.tick + 720, supplySide };
    const { z, innerX, outerX, multipliers } = c.amplifier;
    for (const lane of [-1, 1] as const)
      s.amplifiers.push({
        ...body(lane * 0.5, z),
        side: lane,
        innerX,
        outerX,
        multiplier: lane === supplySide ? multipliers.supply : multipliers.horde,
      });
  }
  if (t === 2880) {
    s.amplifierRun = null;
    s.amplifiers = [];
  }
  const run = s.splitRun ?? s.amplifierRun;
  if (run) {
    const age = s.tick - run.startedAt;
    const lane = run.supplySide;
    if (age % 120 === 0 && age <= 480) wave(lane === 1 ? -1 : 1, Math.min(6, 4 + Math.floor(n / 3)));
    if (age % 105 === 0 && age <= 420) {
      const i = age / 105;
      const variant = s.chapter > 1 && (run.startedAt + s.rng.gates) % 2 === 0;
      const rewards: BarrelReward[] = s.splitRun
        ? ['ARMY', 'PART', 'WEAPON', 'RESCUE', 'BOMB']
        : ['XP', 'PART', roll() < 0.5 ? 'DOUBLE' : 'SPLASH', 'ARMY', 'AIR'];
      const reward = rewards[i];
      barrel(lane * (variant ? (i % 2 ? 0.36 : 0.67) : 0.51), reward, (s.splitRun ? 12 : 32) * (i + 1), 8 * n);
      if (reward === 'RESCUE') notify(s, '打破救援箱 · 获得援军');
    }
  }
  if (t === 1440) row('risk');
  // 两翼同时压进，留出换道清理的时间。
  if (t === 1450 || (t === 2890 && n % 3 !== 0)) {
    const first = side();
    for (const lane of [-1, 1]) {
      for (let i = 0; i < 5; i++)
        enemy(lane * (0.39 + 0.09 * i), i === 0 ? 'shield' : 'normal', 48 + i * 3 + (lane === first ? 0 : 20));
    }
  }
  if (t === 1610) barrel(side() * 0.52, 'BOMB', 25);
  if (t === 1680) wave(side(), 5);
  if (n > 1 && t === 1860) barrel(side() * 0.56, roll() < 0.5 ? 'XP' : 'WEAPON', 40);
  if (t === 1740)
    row(s.armyCount <= 100 * n || (s.armyCount < 300 * n && random(s, 'gates', c) < 0.15) ? 'multiply' : 'rich');
  if (t === 1900) {
    enemy(0.48, 'giant');
    enemy(-0.48, 'runner');
  }
  if (t === 2880) {
    notify(s, phase);
    if (n % 3 === 0) enemy(0, 'boss', 58);
  }
  const boss = s.enemies.find((e) => e.kind === 'boss');
  if (boss) {
    const age = t - 2880;
    const stage = Math.ceil((3 * boss.hp) / boss.maxHp);
    boss.x = 0.52 * Math.sin(age / (65 + stage * 22));
    if (age % 210 === 0) wave(side(), 6 - stage);
    if (age % 300 === 0) barrel(side() * 0.64, roll() < 0.5 ? 'WEAPON' : 'DOUBLE', 35);
    if (age > 0 && age % 240 === 0) s.pressure += Math.min(100, 20 + age / 30);
  } else if (n % 3 !== 0 && t >= 2880 && t < 3240 && t % 120 === 0) {
    const lane = side();
    wave(lane, 5);
    enemy(-lane * 0.45, t === 2880 ? 'giant' : 'shield', 62);
    if (t === 3000) barrel(-lane * 0.5, 'BOMB', 26);
  }
  if (t >= 3599 && !s.enemies.length) {
    s.chapter++;
    s.elapsed = 0;
    s.pressure = Math.max(0, s.pressure - 25);
    s.armyCount += n % 3 === 0 ? 20 * n : 5 * n;
    if (n % 3 === 0) upgrade(s);
    notify(s, '第 ' + n + ' 章完成 · 补给抵达');
  }
}
