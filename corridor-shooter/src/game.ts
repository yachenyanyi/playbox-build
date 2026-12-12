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
  side: -1 | 1;
  kind: 'ADD' | 'MULTIPLIER';
  status: GateStatus;
  value: number;
  maxReward: number;
  damageBuffer: number;
}

export interface Zombie extends Body {
  hp: number;
  maxHp: number;
  damage: number;
  spent: boolean;
}

type Side = -1 | 1;
export type BarrelReward = 'ARMY' | 'WEAPON' | 'BOMB';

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

export type EventType = 'VOLLEY_FIRED' | 'GATE_HIT' | 'GATE_FLIPPED' | 'GATE_CONSUMED'
  | 'ENEMY_HIT' | 'ENEMY_KILLED' | 'ARMY_DAMAGED' | 'GAME_OVER'
  | 'BARREL_HIT' | 'BARREL_BROKEN' | 'EXPLOSION' | 'WEAPON_UP' | 'BULLET_AMPLIFIED';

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

export interface GameState {
  tick: number;
  playerX: number;
  armyCount: number;
  kills: number;
  deathCause: 'gate' | 'zombie' | null;
  rng: { gates: number; enemies: number; barrels: number };
  weapon: Weapon;
  weaponUntil: number;
  nextVolleyTick: number;
  splitRun: (LaneRun & { weaponIndex: number }) | null;
  amplifierRun: LaneRun | null;
  nextSplitTick: number;
  nextAmplifierTick: number;
  nextSpecialTick: number;
  nextId: number;
  nextGateTick: number;
  nextOpeningWave: number;
  rowId: number;
  advancedRows: number;
  multiplierStage: number;
  stageMultipliers: number;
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
      gates: (seed ^ config.random.gatesSalt) >>> 0,
      enemies: (seed ^ config.random.enemiesSalt) >>> 0,
      barrels: (seed ^ config.random.barrelsSalt) >>> 0,
    },
    weapon: 'RIFLE',
    weaponUntil: 0,
    nextVolleyTick: 1,
    splitRun: null,
    amplifierRun: null,
    nextSplitTick: config.split.firstTick,
    nextAmplifierTick: config.amplifier.firstTick,
    nextSpecialTick: 1,
    nextId: 1,
    nextGateTick: 1,
    nextOpeningWave: config.enemies.firstOpeningWave,
    rowId: 0,
    advancedRows: 0,
    multiplierStage: -1,
    stageMultipliers: 0,
    bullets: [],
    gates: [],
    enemies: [],
    barrels: [],
    amplifiers: [],
    events: [],
  };
}

function random(state: GameState, stream: keyof GameState['rng'], config: GameConfig): number {
  const next = (state.rng[stream] + config.random.increment) >>> 0;
  state.rng[stream] = next;
  let bits = Math.imul(next ^ (next >>> 15), next | 1);
  bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
  return ((bits ^ (bits >>> 14)) >>> 0) / config.random.range;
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

function spawnEnemy(state: GameState, x: number, z: number, hp: number, damage: number): void {
  state.enemies.push({ id: state.nextId++, x, z, prevZ: z, hp, maxHp: hp, damage, spent: false });
}

function spawnRow(state: GameState, config: GameConfig): void {
  const { gates, enemies, runwayLength } = config;
  const opening = state.tick <= enemies.openingTicks;
  const favoredSide = random(state, 'gates', config) < 0.5 ? -1 : 1;
  let multiplier = false;
  let guarded = false;
  state.rowId++;
  if (!opening) {
    state.advancedRows++;
    const stage = Math.floor((state.tick - enemies.openingTicks - 1) / gates.stageTicks);
    if (stage !== state.multiplierStage) {
      state.multiplierStage = stage;
      state.stageMultipliers = 0;
    }
    multiplier = state.advancedRows % gates.multiplierEvery === 0
      && state.stageMultipliers < gates.multipliersPerStage;
    if (multiplier) state.stageMultipliers++;
    guarded = multiplier || state.advancedRows % (enemies.freeFormations.length + 1) === 1;
  }

  for (const side of [-1, 1] as const) {
    const favored = side === favoredSide;
    const isMultiplier = favored && multiplier;
    const positive = !isMultiplier && (opening ? favored : !favored);
    const penalty = opening ? gates.earlyPenalty
      : gates.regularPenalty + Math.floor(random(state, 'gates', config) * gates.penaltyRange);
    const maxReward = opening ? gates.earlyReward
      : favored && guarded ? gates.guardReward : gates.regularReward;

    state.gates.push({
      id: state.nextId++,
      x: side / 2,
      z: runwayLength,
      prevZ: runwayLength,
      rowId: state.rowId,
      side,
      kind: isMultiplier ? 'MULTIPLIER' : 'ADD',
      status: positive ? 'POSITIVE' : 'NEGATIVE',
      value: positive ? gates.startingReward : -penalty,
      maxReward,
      damageBuffer: 0,
    });
  }

  if (opening) return;
  const formation = guarded ? enemies.formations.GATE_GUARD_HORDE
    : enemies.formations[enemies.freeFormations[
      Math.floor(random(state, 'enemies', config) * enemies.freeFormations.length)
    ]];
  const side = guarded ? favoredSide : random(state, 'enemies', config) < 0.5 ? -1 : 1;
  const hp = enemyHp(state, config);
  const damage = enemyDamage(state, config);
  for (const point of formation) {
    spawnEnemy(state, point.x * side, runwayLength - enemies.guardLead + point.offset, hp, damage);
  }
}

function enemyHp(state: GameState, config: GameConfig): number {
  const { enemies } = config;
  const seconds = Math.max(0, state.tick - enemies.openingTicks) / config.tickRate;
  return enemies.baseHp + enemies.hpPerSecond * Math.pow(seconds, enemies.hpCurve);
}

function enemyDamage(state: GameState, config: GameConfig): number {
  const { enemies } = config;
  return enemies.baseDamage + Math.floor(Math.max(0, state.tick - enemies.openingTicks) / enemies.damageStepTicks);
}

function pickSide(state: GameState, stream: keyof GameState['rng'], config: GameConfig): Side {
  return random(state, stream, config) < 0.5 ? -1 : 1;
}

function spawnBarrel(
  state: GameState, config: GameConfig, x: number, z: number,
  supply: { hp: number; reward: BarrelReward; value: number }, weaponIndex?: number,
): void {
  const { barrels, weapon } = config;
  const { heavyOrder } = weapon;
  const age = Math.max(0, state.tick - config.enemies.openingTicks) / config.tickRate;
  const hp = Math.round(supply.hp * (1 + Math.sqrt(age) * barrels.hpScalePerSecond));
  const rewardValue = supply.reward === 'WEAPON'
    ? heavyOrder[weaponIndex ?? Math.floor(random(state, 'barrels', config) * heavyOrder.length)]
    : supply.value;
  state.barrels.push({
    id: state.nextId++, x, z, prevZ: z, hp, maxHp: hp,
    radiusX: barrels.radiusX, radiusZ: barrels.radiusZ, rewardKind: supply.reward, rewardValue, spent: false,
  });
}

function spawnHorde(
  state: GameState, config: GameConfig, side: Side,
  profile: { wave: readonly { x: number; offset: number }[]; waveDepth: number; waveHpScale: number },
): void {
  const hp = enemyHp(state, config) * profile.waveHpScale;
  const damage = enemyDamage(state, config);
  for (const point of profile.wave) {
    spawnEnemy(state, side * point.x, profile.waveDepth + point.offset, hp, damage);
  }
}

function startSpecialRun(state: GameState, config: GameConfig): void {
  if (state.tick === state.splitRun?.endsAt) state.splitRun = null;
  if (state.tick === state.amplifierRun?.endsAt) {
    state.amplifierRun = null;
    state.amplifiers.length = 0;
  }
  if (state.splitRun || state.amplifierRun || state.tick < state.nextSpecialTick) return;

  const { split, amplifier } = config;
  if (state.tick >= state.nextSplitTick && state.nextSplitTick <= state.nextAmplifierTick) {
    const endsAt = state.tick + split.durationTicks;
    state.splitRun = {
      startedAt: state.tick, endsAt, supplySide: pickSide(state, 'enemies', config),
      weaponIndex: Math.floor(random(state, 'barrels', config) * config.weapon.heavyOrder.length),
    };
    state.nextSplitTick = state.tick + split.periodTicks;
    state.nextSpecialTick = endsAt + amplifier.quietTicks;
  } else if (state.tick >= state.nextAmplifierTick) {
    const endsAt = state.tick + amplifier.durationTicks;
    const supplySide = pickSide(state, 'enemies', config);
    state.amplifierRun = { startedAt: state.tick, endsAt, supplySide };
    state.nextAmplifierTick = state.tick + amplifier.periodTicks;
    state.nextSpecialTick = endsAt + amplifier.quietTicks;
    const { z, innerX, outerX, multipliers } = amplifier;
    for (const side of [-1, 1] as const) {
      state.amplifiers.push({
        id: state.nextId++, x: side * (innerX + outerX) / 2, z, prevZ: z, side, innerX, outerX,
        multiplier: side === supplySide ? multipliers.supply : multipliers.horde,
      });
    }
  }
}

function spawnSpecialTargets(state: GameState, config: GameConfig): void {
  if (state.splitRun) {
    const { split, weapon } = config;
    const { startedAt, supplySide, weaponIndex } = state.splitRun;
    const elapsed = state.tick - startedAt;
    if (elapsed % split.barrelSpacingTicks === 0) {
      const supply = split.supplies[elapsed / split.barrelSpacingTicks];
      if (supply) {
        const index = (weaponIndex + supply.value) % weapon.heavyOrder.length;
        const x = supply.reward === 'BOMB' ? split.bombX : split.barrelX;
        spawnBarrel(state, config, supplySide * x, split.barrelDepth, supply, index);
      }
    }
    if (elapsed % split.waveSpacingTicks === 0 && elapsed / split.waveSpacingTicks < split.waveCount) {
      spawnHorde(state, config, supplySide === 1 ? -1 : 1, split);
    }
  }
  if (state.amplifierRun) {
    const { amplifier } = config;
    const { startedAt, supplySide } = state.amplifierRun;
    const elapsed = state.tick - startedAt;
    const supply = amplifier.supplies.find((entry) => entry.tick === elapsed);
    if (supply) spawnBarrel(state, config, supplySide * amplifier.barrelX, amplifier.barrelDepth, supply);
    if (elapsed % amplifier.waveSpacingTicks === 0 && elapsed / amplifier.waveSpacingTicks < amplifier.waveCount) {
      spawnHorde(state, config, supplySide === 1 ? -1 : 1, amplifier);
    }
  }
}

function spawnAndFire(state: GameState, config: GameConfig): void {
  const { enemies, gates, weapon } = config;
  startSpecialRun(state, config);
  spawnSpecialTargets(state, config);
  const approachingSplit = state.tick >= Math.max(state.nextSplitTick, state.nextSpecialTick) - config.split.approachTicks
    && state.nextSplitTick <= state.nextAmplifierTick;
  if (state.tick === state.nextGateTick) {
    if (!state.splitRun && !state.amplifierRun && !approachingSplit) spawnRow(state, config);
    state.nextGateTick += gates.intervalTicks;
  }
  if (state.tick === state.nextOpeningWave && state.tick < enemies.openingTicks) {
    const side = pickSide(state, 'enemies', config);
    for (const [index, x] of enemies.openingPositions.entries()) {
      const damage = index === 0 ? enemies.openingFirstDamage : enemies.openingDamage;
      spawnEnemy(state, x * side, enemies.openingDepth + enemies.openingOffsets[index], enemies.openingHp, damage);
    }
    state.nextOpeningWave += enemies.openingInterval;
  }
  const openingSupply = config.barrels.opening.find((entry) => entry.tick === state.tick);
  if (openingSupply) {
    spawnBarrel(state, config, pickSide(state, 'barrels', config) * openingSupply.x, openingSupply.depth, openingSupply);
  }

  if (state.weapon !== 'RIFLE' && state.tick >= state.weaponUntil) state.weapon = 'RIFLE';
  if (state.tick < state.nextVolleyTick) return;

  const profile = weapon.profiles[state.weapon];
  const tier = config.view.tiers.find((entry) => state.armyCount >= entry.min) ?? config.view.tiers[config.view.tiers.length - 1];
  const dps = weapon.baseDps * Math.pow(Math.max(1, state.armyCount) / weapon.baseArmy, weapon.alpha);
  const damage = dps * profile.interval / config.tickRate / profile.lanes;
  for (let lane = 0; lane < profile.lanes; lane++) {
    const factor = profile.lanes > 1 ? 2 * lane / (profile.lanes - 1) - 1 : 0;
    const x = state.playerX + factor * (tier.spread + profile.spreadBonus);
    state.bullets.push({
      id: state.nextId++, x, prevX: x, z: 0, prevZ: 0,
      slope: factor * profile.fan / config.runwayLength, damage, weapon: state.weapon,
      hitsRemaining: profile.pierce, hitIds: profile.pierce > 1 ? [] : undefined, amplified: false, spent: false,
    });
  }
  state.nextVolleyTick = state.tick + profile.interval;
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
  const { unitHp, flipReward, multiplier } = config.gates;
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
  emit(state, 'ENEMY_KILLED', enemy);
}

function damageBarrel(state: GameState, barrel: Barrel, damage: number, config: GameConfig): void {
  const hit = Math.min(barrel.hp, damage);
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
    state.events.push({ type: 'WEAPON_UP', id: barrel.id, x: barrel.x, z: barrel.z, amount: 0, weapon: rewardValue });
  } else if (reward === 'BOMB') {
    const { bombRadiusX, bombRadiusZ, bombMinDamage, bombEnemyHpScale } = config.barrels;
    const blastDamage = Math.max(bombMinDamage, enemyHp(state, config) * bombEnemyHpScale);
    emit(state, 'EXPLOSION', barrel);
    for (const enemy of state.enemies) {
      if (enemy.spent || Math.abs(enemy.x - barrel.x) > bombRadiusX || Math.abs(enemy.z - barrel.z) > bombRadiusZ) continue;
      damageEnemy(state, enemy, blastDamage);
    }
  }
}

function impactDamage(bullet: Bullet, time: number, config: GameConfig): number {
  const { profiles, shotgunFullDamageDepth, shotgunFalloffDepth } = config.weapon;
  const bonus = profiles[bullet.weapon].damage;
  if (bullet.weapon !== 'SHOTGUN') return bullet.damage * bonus;
  const depth = interpolate(bullet.prevZ, bullet.z, time);
  const falloff = Math.max(0, Math.min(1, (depth - shotgunFullDamageDepth) / (shotgunFalloffDepth - shotgunFullDamageDepth)));
  return bullet.damage * (bonus - (bonus - 1) * falloff);
}

function amplifyBullet(state: GameState, bullet: Bullet, gate: AmplifierGate, time: number, config: GameConfig): void {
  bullet.amplified = true;
  bullet.amplifierFactor = gate.multiplier;
  const x = interpolate(bullet.prevX, bullet.x, time);
  state.events.push({ type: 'BULLET_AMPLIFIED', id: gate.id, x, z: gate.z, amount: gate.multiplier });
  const { cloneOffset, cloneDamage } = config.amplifier;
  for (let index = 1; index < gate.multiplier; index++) {
    const offset = cloneOffset * (gate.multiplier === 2 ? -gate.side : index === 1 ? -1 : 1);
    const clone: Bullet = {
      ...bullet, id: state.nextId++, x: bullet.x + offset, prevX: bullet.prevX + offset,
      damage: bullet.damage * cloneDamage, hitIds: bullet.hitIds?.slice(),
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
      const time = encounterTime(bullet, enemy, config.enemies.radiusX, config.enemies.radiusZ, from);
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
      damageGate(state, target, damage, config);
      bullet.spent = true;
    } else if ('rewardKind' in target) {
      damageBarrel(state, target, damage, config);
      bullet.spent = true;
    } else {
      damageEnemy(state, target, damage);
      bullet.hitIds?.push(target.id);
      bullet.hitsRemaining--;
      bullet.spent = bullet.hitsRemaining <= 0;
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
    if (gate.status === 'MULTIPLIER_LOCKED') {
      state.armyCount *= gate.value;
    } else if (gate.value < 0) {
      damageArmy(state, -gate.value, 'gate');
    } else {
      state.armyCount += gate.value;
    }
    gate.status = 'CONSUMED';
    for (const sibling of state.gates) {
      if (sibling.rowId === gate.rowId && sibling !== gate) sibling.status = 'EXPIRED';
    }
    state.events.push({
      type: 'GATE_CONSUMED', id: gate.id, x: state.playerX, z: 0, amount: state.armyCount - previous,
    });
    if (state.deathCause) return;
  }
  for (const enemy of state.enemies) {
    if (enemy.spent || enemy.z > config.enemies.contactZ || enemy.prevZ < 0) continue;
    if (Math.abs(enemy.x - state.playerX) > config.coreRadius + config.enemies.radiusX) continue;
    enemy.spent = true;
    damageArmy(state, enemy.damage, 'zombie');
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

  state.tick++;
  const edge = 1 - config.coreRadius;
  const movement = input.axis * config.keyboardSpeed / config.tickRate + input.drag;
  state.playerX = Math.max(-edge, Math.min(edge, state.playerX + movement));

  advanceBullets(state, config);
  advance(state.gates, -config.gates.speed / config.tickRate);
  advance(state.enemies, -config.enemies.speed / config.tickRate);
  advance(state.barrels, -config.barrels.speed / config.tickRate);

  spawnAndFire(state, config);
  resolveBullets(state, config);
  resolveDefense(state, config);

  for (const gate of state.gates) {
    if (activeGate(gate) && gate.z <= 0) gate.status = 'EXPIRED';
  }
  retain(state.gates, activeGate);
  retain(state.enemies, (enemy) => !enemy.spent && enemy.z >= 0);
  retain(state.barrels, (barrel) => !barrel.spent && barrel.z > 0
    && (barrel.z > config.enemies.contactZ + barrel.radiusZ
      || Math.abs(barrel.x - state.playerX) > config.coreRadius + barrel.radiusX));
  retain(state.bullets, (bullet) => !bullet.spent && bullet.z <= config.runwayLength && Math.abs(bullet.x) <= 1);
  if (state.deathCause) emitAtPlayer(state, 'GAME_OVER');
}
