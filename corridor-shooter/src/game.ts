import { direct, health, random, traits } from './director';
import { progression, upgrade, firepower, notify, offer, select } from './progression';
import type { GameConfig, HeavyWeapon, Weapon } from './config';

export interface PlayerInput {
  axis: number;
  drag: number;
}

interface Body {
  id: number;
  x: number;
  z: number;
  prevZ: number;
}

export type GateStatus = 'NEGATIVE' | 'POSITIVE' | 'MULTIPLIER_LOCKED' | 'CONSUMED' | 'EXPIRED';

export interface Gate extends Body {
  rowId: number;
  guardId?: number;
  side: -1 | 1;
  kind: 'ADD' | 'MULTIPLIER' | 'REPAIR' | 'UPGRADE';
  status: GateStatus;
  value: number;
  maxReward: number;
  damageBuffer: number;
}

export interface Zombie extends Body {
  kind: 'normal' | 'runner' | 'giant' | 'shield' | 'volatile' | 'boss';
  hp: number;
  maxHp: number;
  damage: number;
  spent: boolean;
}

type Side = -1 | 1;
export type BarrelReward = 'ARMY' | 'WEAPON' | 'BOMB' | 'PART' | 'RESCUE' | 'XP' | 'AIR' | 'DOUBLE' | 'SPLASH';

export interface Barrel extends Body {
  hp: number;
  maxHp: number;
  radiusX: number;
  radiusZ: number;
  rewardKind: BarrelReward;
  rewardValue: number | HeavyWeapon;
  spent: boolean;
}

export interface AmplifierGate extends Body {
  side: Side;
  multiplier: 2 | 3;
  innerX: number;
  outerX: number;
}

interface LaneRun {
  startedAt: number;
  endsAt: number;
  supplySide: Side;
}

export interface Bullet extends Body {
  prevX: number;
  slope: number;
  weapon: Weapon;
  damage: number;
  hitsRemaining: number;
  hitIds?: number[];
  amplified: boolean;
  amplifierFactor?: AmplifierGate['multiplier'];
  spent: boolean;
}

export type EventType =
  | 'VOLLEY_FIRED'
  | 'GATE_HIT'
  | 'GATE_FLIPPED'
  | 'GATE_CONSUMED'
  | 'ENEMY_HIT'
  | 'ENEMY_KILLED'
  | 'ARMY_DAMAGED'
  | 'GAME_OVER'
  | 'BARREL_HIT'
  | 'BARREL_BROKEN'
  | 'EXPLOSION'
  | 'WEAPON_UP'
  | 'BULLET_AMPLIFIED';

export interface GameEvent {
  type: EventType;
  id: number;
  x: number;
  z: number;
  amount: number;
  value?: number;
  weapon?: Weapon;
  reward?: BarrelReward;
}

export interface GameState extends ReturnType<typeof progression> {
  chapter: number;
  elapsed: number;
  phase: string;
  tick: number;
  playerX: number;
  armyCount: number;
  kills: number;
  deathCause: 'gate' | 'zombie' | 'breach' | null;
  rng: { perks: number; gates: number; enemies: number; barrels: number };
  weapon: Weapon;
  weaponUntil: number;
  nextVolleyTick: number;
  splitRun: LaneRun | null;
  amplifierRun: LaneRun | null;
  nextId: number;
  rowId: number;
  bullets: Bullet[];
  gates: Gate[];
  enemies: Zombie[];
  barrels: Barrel[];
  amplifiers: AmplifierGate[];
  events: GameEvent[];
}

export function createGame(seed: number, config: GameConfig): GameState {
  return {
    tick: 0,
    playerX: 0,
    armyCount: config.startArmy,
    kills: 0,
    deathCause: null,
    rng: {
      perks: seed >>> 0,
      gates: (seed ^ config.random.gatesSalt) >>> 0,
      enemies: (seed ^ config.random.enemiesSalt) >>> 0,
      barrels: (seed ^ config.random.barrelsSalt) >>> 0,
    },
    weapon: 'RIFLE',
    weaponUntil: 0,
    nextVolleyTick: 1,
    splitRun: null,
    amplifierRun: null,
    ...progression(),
    chapter: 1,
    elapsed: 0,
    phase: '扩军',
    nextId: 1,
    rowId: 0,
    bullets: [],
    gates: [],
    enemies: [],
    barrels: [],
    amplifiers: [],
    events: [],
  };
}

function emit(state: GameState, type: EventType, body: Body, amount = 0, value?: number): void {
  state.events.push({ type, id: body.id, x: body.x, z: body.z, amount, value });
}

function emitAtPlayer(state: GameState, type: EventType, amount = 0): void {
  state.events.push({ type, id: 0, x: state.playerX, z: 0, amount });
}

export function gateContains(side: Gate['side'], x: number): boolean {
  return side === -1 ? x >= -1 && x < 0 : x >= 0 && x <= 1;
}

function activeGate(gate: Gate): boolean {
  return gate.status !== 'CONSUMED' && gate.status !== 'EXPIRED';
}

function spawnAndFire(state: GameState, config: GameConfig) {
  direct(state, config);
  const { weapon } = config;
  if (state.air > state.tick && (state.air - state.tick) % 180 === 0) {
    for (const e of state.enemies) if (!e.spent) damageEnemy(state, e, health(state) * 2);
    emitAtPlayer(state, 'EXPLOSION');
    notify(state, '空袭抵达');
  }
  if (state.ally > state.tick && state.tick % 30 === 0) {
    const target = state.enemies.filter((e) => !e.spent).sort((a, b) => a.z - b.z)[0];
    if (target) damageEnemy(state, target, health(state) * 0.75);
  }
  if (state.weapon !== 'RIFLE' && state.tick >= state.weaponUntil) state.weapon = 'RIFLE';
  if (state.tick < state.nextVolleyTick) return;

  const profile = weapon.profiles[state.weapon];
  const tier =
    config.view.tiers.find((entry) => state.armyCount >= entry.min) ??
    config.view.tiers[config.view.tiers.length - 1];
  const dps =
    weapon.baseDps * Math.pow(Math.max(1, state.armyCount) / weapon.baseArmy, weapon.alpha) * firepower(state);
  const interval = Math.max(
    2,
    Math.round(profile.interval / (1 + 0.12 * state.perks.speed + 0.08 * Math.min(4, state.gun - 1))),
  );
  const pierce = profile.pierce + state.perks.pierce;
  const damage = (dps * profile.interval) / config.tickRate / profile.lanes;
  for (let lane = 0; lane < profile.lanes; lane++) {
    const factor = profile.lanes > 1 ? (2 * lane) / (profile.lanes - 1) - 1 : 0;
    const x = state.playerX + factor * (tier.spread + profile.spreadBonus);
    state.bullets.push({
      id: state.nextId++,
      x,
      prevX: x,
      z: 0,
      prevZ: 0,
      slope: (factor * profile.fan) / config.runwayLength,
      damage,
      weapon: state.weapon,
      hitsRemaining: pierce,
      hitIds: pierce > 1 ? [] : undefined,
      amplified: false,
      spent: false,
    });
  }
  state.nextVolleyTick = state.tick + interval;
  state.events.push({ type: 'VOLLEY_FIRED', id: 0, x: state.playerX, z: 0, amount: 0, weapon: state.weapon });
}

function advance(bodies: Body[], distance: number): void {
  for (const body of bodies) {
    body.prevZ = body.z;
    body.z += distance;
  }
}

function advanceBullets(state: GameState, config: GameConfig): void {
  for (const bullet of state.bullets) {
    const distance = config.weapon.profiles[bullet.weapon].speed / config.tickRate;
    bullet.prevZ = bullet.z;
    bullet.prevX = bullet.x;
    bullet.z += distance;
    bullet.x += distance * bullet.slope;
  }
}

function axisEntry(start: number, end: number, radius: number): number {
  if (Math.abs(start) <= radius) return 0;
  if (start < -radius && end >= -radius) return (-radius - start) / (end - start);
  if (start > radius && end <= radius) return (radius - start) / (end - start);
  return Infinity;
}

function interpolate(start: number, end: number, t: number): number {
  return start + (end - start) * t;
}

function encounterTime(bullet: Bullet, target: Body, radiusX: number, radiusZ: number, from: number): number {
  const z0 = bullet.prevZ - target.prevZ;
  const z1 = bullet.z - target.z;
  const x0 = bullet.prevX - target.x;
  const x1 = bullet.x - target.x;
  const enter = Math.max(from, axisEntry(z0, z1, radiusZ), axisEntry(x0, x1, radiusX));
  const exit = 1 - Math.max(axisEntry(z1, z0, radiusZ), axisEntry(x1, x0, radiusX));
  return enter <= exit ? enter : Infinity;
}

function damageGate(state: GameState, gate: Gate, damage: number, config: GameConfig): void {
  if (gate.kind === 'REPAIR' || gate.kind === 'UPGRADE') return;
  const { flipReward, multiplier } = config.gates;
  const unitHp = config.gates.unitHp * state.chapter ** 0.7;
  const previous = gate.value;
  let flipped = false;
  if (gate.status === 'NEGATIVE') {
    gate.damageBuffer += damage;
    const units = Math.min(-gate.value, Math.floor(gate.damageBuffer / unitHp));
    gate.value += units;
    gate.damageBuffer -= units * unitHp;
    if (gate.value === 0) {
      flipped = true;
      if (gate.kind === 'MULTIPLIER') {
        gate.status = 'MULTIPLIER_LOCKED';
        gate.value = multiplier;
        gate.damageBuffer = 0;
      } else {
        gate.status = 'POSITIVE';
        gate.value = flipReward;
      }
    }
  } else if (gate.status === 'POSITIVE') {
    gate.damageBuffer += damage;
  }

  if (gate.status === 'POSITIVE') {
    const units = Math.min(gate.maxReward - gate.value, Math.floor(gate.damageBuffer / unitHp));
    gate.value += units;
    gate.damageBuffer = gate.value === gate.maxReward ? 0 : gate.damageBuffer - units * unitHp;
  }
  emit(state, 'GATE_HIT', gate, gate.value - previous, gate.value);
  if (flipped) emit(state, 'GATE_FLIPPED', gate, 0, gate.value);
}

function damageEnemy(state: GameState, enemy: Zombie, damage: number): void {
  emit(state, 'ENEMY_HIT', enemy, Math.min(damage, enemy.hp));
  enemy.hp -= damage;
  if (enemy.hp > 0) return;
  enemy.spent = true;
  state.kills++;
  if (enemy.kind === 'boss') state.bosses++;
  state.xp += enemy.kind === 'boss' ? 60 : enemy.kind === 'giant' ? 12 : enemy.kind === 'shield' ? 6 : 2;
  state.pressure = Math.max(0, state.pressure - 0.7);
  if (state.kills % 10 === 0) state.armyCount += 2 * state.perks.medic;
  if (enemy.kind === 'volatile') blast(state, enemy, health(state) * 1.2, 0.26);

  emit(state, 'ENEMY_KILLED', enemy);
}

function blast(s: GameState, center: Body, damage: number, radius = 0.55) {
  emit(s, 'EXPLOSION', center);
  const scale = 1 + 0.25 * s.perks.blast;
  for (const e of s.enemies)
    if (
      !e.spent &&
      e !== center &&
      Math.abs(e.x - center.x) <= radius * scale &&
      Math.abs(e.z - center.z) <= 16 * scale
    )
      damageEnemy(s, e, damage);
}

function damageBarrel(state: GameState, barrel: Barrel, damage: number, config: GameConfig): void {
  const hit = Math.min(barrel.hp, damage * (1 + 0.3 * state.perks.salvage));
  barrel.hp -= hit;
  emit(state, 'BARREL_HIT', barrel, hit, barrel.hp);
  if (barrel.hp > 0) return;

  barrel.spent = true;
  const { rewardKind: reward, rewardValue } = barrel;
  const armyGain = reward === 'ARMY' && typeof rewardValue === 'number' ? rewardValue : 0;
  state.events.push({ type: 'BARREL_BROKEN', id: barrel.id, x: barrel.x, z: barrel.z, amount: armyGain, reward });
  if (reward === 'ARMY') {
    state.armyCount += armyGain;
  } else if (reward === 'WEAPON' && typeof rewardValue === 'string') {
    if (state.weapon !== rewardValue) state.nextVolleyTick = Math.min(state.nextVolleyTick, state.tick + 1);
    state.weapon = rewardValue;
    state.weaponUntil = state.tick + config.weapon.heavyDurationTicks;
    state.events.push({
      type: 'WEAPON_UP',
      id: barrel.id,
      x: barrel.x,
      z: barrel.z,
      amount: 0,
      weapon: rewardValue,
    });
  } else if (reward === 'PART') upgrade(state);
  else if (reward === 'BOMB') blast(state, barrel, health(state) * 3, config.barrels.bombRadiusX);
  else if (reward === 'XP') state.xp += 25;
  else if (reward === 'RESCUE') {
    state.ally = state.tick + 900;
    state.armyCount += 5 * state.chapter;
    notify(state, '救援成功 · 援军参战 15秒');
  } else if (reward === 'AIR') state.air = state.tick + 541;
  else if (reward === 'DOUBLE') state.double = state.tick + 480;
  else if (reward === 'SPLASH') state.explosive = state.tick + 600;
}

function impactDamage(bullet: Bullet, time: number, config: GameConfig): number {
  const { profiles, shotgunFullDamageDepth, shotgunFalloffDepth } = config.weapon;
  const bonus = profiles[bullet.weapon].damage;
  if (bullet.weapon !== 'SHOTGUN') return bullet.damage * bonus;
  const depth = interpolate(bullet.prevZ, bullet.z, time);
  const falloff = Math.max(
    0,
    Math.min(1, (depth - shotgunFullDamageDepth) / (shotgunFalloffDepth - shotgunFullDamageDepth)),
  );
  return bullet.damage * (bonus - (bonus - 1) * falloff);
}

function amplifyBullet(
  state: GameState,
  bullet: Bullet,
  gate: AmplifierGate,
  time: number,
  config: GameConfig,
): void {
  bullet.amplified = true;
  bullet.amplifierFactor = gate.multiplier;
  const x = interpolate(bullet.prevX, bullet.x, time);
  state.events.push({ type: 'BULLET_AMPLIFIED', id: gate.id, x, z: gate.z, amount: gate.multiplier });
  const { cloneOffset, cloneDamage } = config.amplifier;
  for (let index = 1; index < gate.multiplier; index++) {
    const offset = cloneOffset * (gate.multiplier === 2 ? -gate.side : index === 1 ? -1 : 1);
    const clone: Bullet = {
      ...bullet,
      id: state.nextId++,
      x: bullet.x + offset,
      prevX: bullet.prevX + offset,
      damage: bullet.damage * cloneDamage,
      hitIds: bullet.hitIds?.slice(),
    };
    state.bullets.push(clone);
    // Resolve only the part of this tick after the split.
    resolveBullet(state, clone, config, time);
  }
}

function resolveBullet(state: GameState, bullet: Bullet, config: GameConfig, from: number): void {
  const stepZ = bullet.z - bullet.prevZ;
  if (stepZ <= 0) return;
  from = Math.max(from, axisEntry(bullet.prevX, bullet.x, 1));
  const until = Math.min(1 - axisEntry(bullet.x, bullet.prevX, 1), (config.runwayLength - bullet.prevZ) / stepZ);
  while (!bullet.spent && from <= until) {
    let nearest = Infinity;
    let target: Zombie | Barrel | Gate | AmplifierGate | undefined;

    for (const enemy of state.enemies) {
      if (enemy.spent || bullet.hitIds?.includes(enemy.id)) continue;
      const time = encounterTime(
        bullet,
        enemy,
        enemy.kind === 'boss' ? 0.29 : config.enemies.radiusX,
        config.enemies.radiusZ,
        from,
      );
      if (time < nearest) {
        nearest = time;
        target = enemy;
      }
    }
    for (const barrel of state.barrels) {
      if (barrel.spent) continue;
      const time = encounterTime(bullet, barrel, barrel.radiusX, barrel.radiusZ, from);
      if (time < nearest) {
        nearest = time;
        target = barrel;
      }
    }
    for (const gate of state.gates) {
      if (!activeGate(gate)) continue;
      const time = axisEntry(bullet.prevZ - gate.prevZ, bullet.z - gate.z, 0);
      if (time >= from && time < nearest && gateContains(gate.side, interpolate(bullet.prevX, bullet.x, time))) {
        nearest = time;
        target = gate;
      }
    }
    if (!bullet.amplified) {
      for (const amplifier of state.amplifiers) {
        if (bullet.prevZ >= amplifier.z || bullet.z < amplifier.z) continue;
        const time = (amplifier.z - bullet.prevZ) / stepZ;
        const laneX = amplifier.side * interpolate(bullet.prevX, bullet.x, time);
        if (time >= from && time < nearest && laneX >= amplifier.innerX && laneX <= amplifier.outerX) {
          nearest = time;
          target = amplifier;
        }
      }
    }
    if (!target || nearest > until) return;

    const damage = impactDamage(bullet, nearest, config);
    if ('multiplier' in target) {
      amplifyBullet(state, bullet, target, nearest, config);
    } else if ('rowId' in target) {
      const guardId = target.guardId;
      if (!guardId || !state.enemies.some((e) => e.id === guardId && !e.spent))
        damageGate(state, target, damage, config);
      bullet.spent = true;
    } else if ('rewardKind' in target) {
      damageBarrel(state, target, damage, config);
      bullet.spent = true;
    } else {
      damageEnemy(state, target, damage);
      if (state.explosive > state.tick) blast(state, target, damage * 0.45, 0.34);
      if (target.kind === 'shield' && !target.spent) bullet.spent = true;
      bullet.hitIds?.push(target.id);
      bullet.hitsRemaining--;
      bullet.spent ||= bullet.hitsRemaining <= 0;
    }
    from = nearest;
  }
}

function resolveBullets(state: GameState, config: GameConfig): void {
  const originalCount = state.bullets.length;
  for (let index = 0; index < originalCount; index++) resolveBullet(state, state.bullets[index], config, 0);
}

function damageArmy(state: GameState, amount: number, cause: NonNullable<GameState['deathCause']>): void {
  const loss = Math.min(amount, state.armyCount);
  state.armyCount -= loss;
  emitAtPlayer(state, 'ARMY_DAMAGED', -loss);
  if (state.armyCount === 0) state.deathCause = cause;
}

function resolveDefense(state: GameState, config: GameConfig): void {
  for (const gate of state.gates) {
    if (!activeGate(gate) || gate.prevZ <= 0 || gate.z > 0 || !gateContains(gate.side, state.playerX)) continue;
    const previous = state.armyCount;
    if (gate.kind === 'REPAIR') {
      state.pressure = 0;
      notify(state, '防线已修复');
    } else if (gate.kind === 'UPGRADE') upgrade(state);
    else if (gate.status === 'MULTIPLIER_LOCKED') {
      state.armyCount *= gate.value;
    } else if (gate.value < 0) {
      damageArmy(state, -gate.value, 'gate');
    } else {
      state.armyCount += Math.floor(gate.value * (1 + 0.2 * state.perks.recruit));
    }
    gate.status = 'CONSUMED';
    for (const sibling of state.gates) {
      if (sibling.rowId === gate.rowId && sibling !== gate) sibling.status = 'EXPIRED';
    }
    state.events.push({
      type: 'GATE_CONSUMED',
      id: gate.id,
      x: state.playerX,
      z: 0,
      amount: state.armyCount - previous,
    });
    if (state.deathCause) return;
  }
  for (const enemy of state.enemies) {
    if (enemy.spent || enemy.z > config.enemies.contactZ || enemy.prevZ < 0) continue;
    if (Math.abs(enemy.x - state.playerX) <= config.coreRadius + config.enemies.radiusX) {
      enemy.spent = true;
      damageArmy(state, enemy.damage, 'zombie');
      if (state.deathCause) return;
    } else if (enemy.z < 0) {
      enemy.spent = true;
      state.pressure += traits[enemy.kind][3] * (1 - 0.15 * state.perks.defense);
    }
  }
  while (state.pressure >= 100) {
    state.pressure -= 100;
    state.breaches++;
    damageArmy(
      state,
      Math.max(8 * state.chapter + 18 * state.breaches, Math.ceil(state.armyCount * 0.52)),
      'breach',
    );
    notify(state, '防线失守 · 兵力受损');
    if (state.deathCause) return;
  }
}

function retain<T>(items: T[], keep: (item: T) => boolean): void {
  let count = 0;
  for (const item of items) {
    if (keep(item)) items[count++] = item;
  }
  items.length = count;
}

export function step(state: GameState, input: PlayerInput, config: GameConfig): void {
  state.events.length = 0;
  if (state.deathCause) return;

  const edge = 1 - config.coreRadius;
  const movement = (input.axis * config.keyboardSpeed) / config.tickRate + input.drag;
  if (state.choices.length) return select(state, movement);
  state.tick++;
  state.playerX = Math.max(-edge, Math.min(edge, state.playerX + movement));

  advanceBullets(state, config);
  advance(state.gates, -config.gates.speed / config.tickRate);
  for (const e of state.enemies) {
    e.prevZ = e.z;
    e.z -= (config.enemies.speed * traits[e.kind][1]) / config.tickRate;
  }
  advance(state.barrels, -config.barrels.speed / config.tickRate);

  spawnAndFire(state, config);
  resolveBullets(state, config);
  resolveDefense(state, config);

  for (const gate of state.gates) {
    if (activeGate(gate) && gate.z <= 0) gate.status = 'EXPIRED';
  }
  retain(state.gates, activeGate);
  retain(state.enemies, (enemy) => !enemy.spent && enemy.z >= 0);
  for (const gate of state.gates) {
    if (gate.guardId && !state.enemies.some((e) => e.id === gate.guardId)) gate.guardId = undefined;
  }
  retain(
    state.barrels,
    (barrel) =>
      !barrel.spent &&
      barrel.z > 0 &&
      (barrel.z > config.enemies.contactZ + barrel.radiusZ ||
        Math.abs(barrel.x - state.playerX) > config.coreRadius + barrel.radiusX),
  );
  retain(state.bullets, (bullet) => !bullet.spent && bullet.z <= config.runwayLength && Math.abs(bullet.x) <= 1);
  if (!state.deathCause) offer(state, () => random(state, 'perks', config));
  if (state.deathCause) emitAtPlayer(state, 'GAME_OVER');
}
