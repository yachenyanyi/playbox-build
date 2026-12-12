import {gunName,needed,threshold,perks} from './progression';
import { CONFIG, type Weapon } from './config';
import { gateContains } from './game';
import type { AmplifierGate, Barrel, Bullet, GameEvent, GameState, Gate, Zombie } from './game';

type Point = { x: number; y: number; scale: number };
type Flash = { type: GameEvent['type']; until: number };
type Caption = { x: number; z: number; label: string; color: string; born: number };

type WorldEffect = { x: number; z: number; born: number; kind: 'burst' | 'explosion' | 'echo' };

const { view } = CONFIG;
const displayNumber = new Intl.NumberFormat('zh-CN');
const palette = {
  ink: '#edf8fa',
  cyan: '#80efff',
  muted: '#a0bcca',
  line: '#6a9eb2',
  negative: '#ff8e89',
  positive: '#80f9c2',
  gold: '#ffd47b',
};

export class Renderer {
  private width = 1;
  private height = 1;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly flashes = new Map<number, Flash>();
  private captions: Caption[] = [];
  private effects: WorldEffect[] = [];
  private muzzle: { until: number; weapon: Weapon } | undefined;
  private shake: { until: number; duration: number; pixels: number } | undefined;
  private readonly motion = window.matchMedia('(prefers-reduced-motion: reduce)');

  constructor(private readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('无法初始化画布');
    this.ctx = ctx;
  }

  resize(): void {
    const { width, height } = this.canvas.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, CONFIG.view.maxPixelRatio);
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.canvas.width = Math.round(this.width * ratio);
    this.canvas.height = Math.round(this.height * ratio);
    this.ctx.setTransform(this.canvas.width / this.width, 0, 0, this.canvas.height / this.height, 0, 0);
  }

  reset(): void {
    this.flashes.clear();
    this.captions = [];
    this.effects = [];
    this.muzzle = undefined;
    this.shake = undefined;
  }

  consume(events: readonly GameEvent[], now: number): void {
    if (events.length === 0) return;
    const amounts = new Map<string, number>();
    for (const event of events) {
      if (event.type === 'ENEMY_HIT' || event.type === 'GATE_HIT') {
        const key = event.type + event.id;
        amounts.set(key, (amounts.get(key) ?? 0) + event.amount);
      }
    }
    for (const event of events) {
      if (event.type === 'BULLET_AMPLIFIED') {
        this.flashes.set(event.id, { type: event.type, until: now + view.amplifierFlashSeconds });
        continue;
      }
      if (event.type === 'VOLLEY_FIRED') {
        this.muzzle = { until: now + view.muzzleSeconds, weapon: event.weapon ?? 'RIFLE' };
        continue;
      }
      if (event.type === 'BARREL_BROKEN' || event.type === 'EXPLOSION' || event.type === 'ENEMY_KILLED') {
        const kind = event.type === 'EXPLOSION' ? 'explosion' : event.type === 'ENEMY_KILLED' ? 'echo' : 'burst';
        if (kind !== 'burst' || event.reward !== 'BOMB') {
          this.effects.push({ x: event.x, z: event.z, born: now, kind });
        }
        if (kind !== 'echo' && (kind !== 'burst' || event.reward !== 'BOMB')) {
          const duration = kind === 'explosion' ? view.explosionSeconds : view.burstSeconds;
          const pixels = kind === 'explosion' ? view.bombShakePixels : view.shakePixels;
          if (!this.shake || this.shake.until <= now || this.shake.pixels <= pixels) {
            this.shake = { until: now + duration, duration, pixels };
          }
        }
      }
      if (event.type === 'BARREL_HIT' || event.type === 'GATE_HIT'
        || event.type === 'GATE_FLIPPED' || event.type === 'ENEMY_HIT'
        || event.type === 'ENEMY_KILLED' || event.type === 'ARMY_DAMAGED') {
        const flash = this.flashes.get(event.id);
        if (flash?.type !== 'GATE_FLIPPED' || flash.until <= now || event.type !== 'GATE_HIT') {
          this.flashes.set(event.id, { type: event.type, until: now + CONFIG.view.flashSeconds });
        }
      }

      const key = event.type + event.id;
      const amount = amounts.get(key) ?? event.amount;
      let label = '';
      let color: string = palette.ink;
      switch (event.type) {
        case 'ENEMY_HIT':
          if (amounts.delete(key)) label = '−' + amount.toFixed(1);
          break;
        case 'GATE_HIT':
          if (amounts.delete(key) && amount > 0 && !events.some((other) => other.id === event.id
            && other.type === 'GATE_FLIPPED')) label = '+' + amount;
          color = palette.positive;
          break;
        case 'GATE_FLIPPED':
          label = '已翻转';
          color = palette.gold;
          break;
        case 'GATE_CONSUMED':
          if (event.amount > 0) label = '+' + displayNumber.format(event.amount);
          color = palette.positive;
          break;
        case 'BARREL_BROKEN':
          if (event.reward === 'ARMY') label = '+' + displayNumber.format(event.amount) + ' 兵力';
          color = palette.positive;
          break;
        case 'WEAPON_UP':
          if (event.weapon) {
            const profile = CONFIG.weapon.profiles[event.weapon];
            label = profile.name;
            color = profile.color;
          }
          break;
        case 'EXPLOSION':
          label = '爆破';
          color = view.rewardStyles.BOMB.color;
          break;
        case 'ARMY_DAMAGED':
          label = '−' + Math.abs(event.amount);
          color = palette.negative;
          break;
      }

      if (label) {
        this.captions.push({ x: event.x, z: event.z, label, color, born: now });
      }
    }
  }

  private project(x: number, z: number): Point {
    const depth = Math.max(0, Math.min(1, z / CONFIG.runwayLength));
    const far = CONFIG.view.farWidth;
    const scale = 1 / (1 + depth * (1 / far - 1));
    const distance = (1 - scale) / (1 - far);
    const halfWidth = this.width * CONFIG.view.nearWidth * scale / 2;
    const nearY = this.height * CONFIG.view.defenseY;
    const farY = this.height * CONFIG.view.horizonY;
    return { x: this.width / 2 + x * halfWidth, y: nearY + (farY - nearY) * distance, scale };
  }

  private line(from: Point, to: Point, color: string, width: number): void {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
  }

  private drawRunway(state: Readonly<GameState>, nearest: Gate | undefined): void {
    const { ctx, width, height } = this;
    const horizon = this.project(0, CONFIG.runwayLength);
    const nearLeft = this.project(-1, 0);
    const nearRight = this.project(1, 0);
    const farLeft = this.project(-1, CONFIG.runwayLength);
    const farRight = this.project(1, CONFIG.runwayLength);

    const sky = ctx.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, '#0b1421');
    sky.addColorStop(0.28, '#203c4e');
    sky.addColorStop(0.55, '#111f2e');
    sky.addColorStop(1, '#09131e');
    ctx.fillStyle = sky;
    ctx.fillRect(-view.bombShakePixels, -view.bombShakePixels,
      width + view.bombShakePixels * 2, height + view.bombShakePixels * 2);

    const light = ctx.createRadialGradient(horizon.x, horizon.y, 0, horizon.x, horizon.y, width * 0.55);
    light.addColorStop(0, '#91d0db50');
    light.addColorStop(1, '#91d0db00');
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, width, height);

    const floor = ctx.createLinearGradient(0, horizon.y, 0, nearLeft.y);
    floor.addColorStop(0, '#315467');
    floor.addColorStop(1, '#192c3b');
    ctx.fillStyle = floor;
    ctx.beginPath();
    ctx.moveTo(farLeft.x, farLeft.y);
    ctx.lineTo(farRight.x, farRight.y);
    ctx.lineTo(nearRight.x, nearRight.y);
    ctx.lineTo(nearLeft.x, nearLeft.y);
    ctx.closePath();
    ctx.fill();

    for (const side of [-1, 1]) {
      this.line(this.project(side, 0), this.project(side, CONFIG.runwayLength), '#83ccdf82', 2);
      this.line(this.project(side * 0.89, 0), this.project(side * 0.89, CONFIG.runwayLength), '#7db7ce27', 1);
    }
    const spacing = CONFIG.view.stripeSpacing;
    const travel = state.tick * CONFIG.gates.speed / CONFIG.tickRate % spacing;
    for (let z = spacing - travel; z < CONFIG.runwayLength; z += spacing) {
      this.line(this.project(-1, z), this.project(1, z), '#93c1d33b', 1);
      for (const side of [-1, 1]) {
        this.line(this.project(side * 0.93, z), this.project(side, z), '#a5dae89c', 2);
      }
    }
    this.line(nearLeft, nearRight, '#87d9ecab', 2);
    if (state.splitRun) this.drawSplitRail(state.tick, state.splitRun.startedAt, state.splitRun.endsAt);

    ctx.setLineDash([6, 8]);
    this.line(this.project(0, 0), horizon, '#91bdd04d', 1);
    this.line(this.project(state.playerX, 0), this.project(state.playerX, CONFIG.runwayLength), '#baffed9e', 1.5);
    ctx.setLineDash([]);

    if (nearest) {
      const aim = this.project(state.playerX, nearest.z);
      const left = this.project(nearest.side === -1 ? -1 : 0, nearest.z);
      const right = this.project(nearest.side === -1 ? 0 : 1, nearest.z);
      this.line(left, right, '#baffedb8', 4);
      ctx.fillStyle = '#e4fff4';
      ctx.beginPath();
      ctx.ellipse(aim.x, aim.y, 8 * aim.scale, 3 * aim.scale, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private polygon(points: readonly Point[], color: string): void {
    const { ctx } = this;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let index = 1; index < points.length; index++) ctx.lineTo(points[index].x, points[index].y);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  }

  private drawSplitRail(tick: number, startedAt: number, endsAt: number): void {
    const { railSpeed, railHalfWidth } = CONFIG.split;
    const travel = (tick - startedAt) * railSpeed / CONFIG.tickRate;
    const far = Math.min(CONFIG.runwayLength, (endsAt - tick) * railSpeed / CONFIG.tickRate);
    const stripe = view.stripeSpacing / 3;
    const base = (side: number, z: number) => this.project(side * railHalfWidth, z);
    const top = (side: number, z: number) => {
      const point = base(side, z);
      return { ...point, y: point.y - 11 * point.scale };
    };

    this.polygon([base(-1, 0), base(1, 0), base(1, far), base(-1, far)], '#090f17bc');
    for (const side of [-1, 1]) {
      this.polygon([base(side, 0), top(side, 0), top(side, far), base(side, far)], '#584727');
      this.line(top(side, 0), top(side, far), '#ffe7a0', 1);
    }
    let index = Math.floor(travel / stripe);
    for (let start = index * stripe - travel; start < far; start += stripe, index++) {
      const a = Math.max(0, start);
      const b = Math.min(far, start + stripe);
      const slant = Math.min(far, a + stripe * 0.52);
      this.polygon([top(-1, a), top(1, slant), top(1, Math.min(far, b + stripe * 0.52)), top(-1, b)],
        index % 2 === 0 ? '#ffd365' : '#252935');
    }
    this.polygon([base(-1, 0), base(1, 0), top(1, 0), top(-1, 0)], '#b78c40');
  }

  private drawAmplifier(gate: Readonly<AmplifierGate>, now: number): void {
    const { ctx } = this;
    const left = this.project(gate.side * (gate.side < 0 ? gate.outerX : gate.innerX), gate.z);
    const right = this.project(gate.side * (gate.side < 0 ? gate.innerX : gate.outerX), gate.z);
    const color = view.amplifierColors[gate.multiplier];
    const scale = left.scale;
    const height = 47 * scale;
    const width = right.x - left.x;
    const flash = this.flashes.get(gate.id);
    const intensity = flash ? Math.max(0, (flash.until - now) / view.amplifierFlashSeconds) : 0;
    const center = (left.x + right.x) / 2;
    const pulse = 0.7 + Math.sin(now * 5 + gate.side) * 0.13 + intensity * 0.17;

    ctx.save();
    ctx.translate(center, left.y);
    const field = ctx.createLinearGradient(0, -height, 0, 0);
    field.addColorStop(0, color + '40');
    field.addColorStop(0.6, color + '0c');
    field.addColorStop(1, color + '66');
    ctx.fillStyle = field;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5 * scale;
    ctx.shadowColor = color;
    ctx.shadowBlur = 10 + intensity * 8;
    ctx.globalAlpha = pulse;
    ctx.beginPath();
    ctx.roundRect(-width / 2, -height, width, height, 6 * scale);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
    ctx.fillStyle = color;
    for (const side of [-1, 1]) {
      const x = side * (width / 2 - 4 * scale);
      ctx.fillRect(x - 2 * scale, -height + 5 * scale, 4 * scale, height - 10 * scale);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${27 * scale}px system-ui, sans-serif`;
    ctx.lineWidth = 4 * scale;
    ctx.strokeStyle = '#17192e';
    ctx.strokeText('×' + gate.multiplier, 0, -height * 0.54);
    ctx.fillText('×' + gate.multiplier, 0, -height * 0.54);
    ctx.restore();
  }

  private drawBarrel(barrel: Readonly<Barrel>): void {
    const { ctx } = this;
    const point = this.project(barrel.x, barrel.z);
    const scale = point.scale * Math.min(1.1, this.width / 365);
    const hit = this.flashes.get(barrel.id)?.type === 'BARREL_HIT';
    const style = barrel.rewardKind === 'BOMB' ? view.rewardStyles.BOMB
      : barrel.rewardKind === 'ARMY' ? view.rewardStyles.ARMY
      : CONFIG.weapon.profiles[typeof barrel.rewardValue === 'string' ? barrel.rewardValue : 'RIFLE'];

    ctx.save();
    ctx.translate(point.x, point.y);
    ctx.scale(scale, scale);
    ctx.fillStyle = '#050f1ab5';
    ctx.beginPath();
    ctx.ellipse(0, 0, 24, 6, 0, 0, Math.PI * 2);
    ctx.fill();

    const casing = ctx.createLinearGradient(-21, 0, 21, 0);
    casing.addColorStop(0, '#202d37');
    casing.addColorStop(0.32, style.color + '93');
    casing.addColorStop(1, '#18232e');
    ctx.fillStyle = hit ? '#eaf8ff' : casing;
    ctx.strokeStyle = '#122030';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(-21, -47, 42, 47, [8, 8, 10, 10]);
    ctx.fill();
    ctx.stroke();

    for (const y of [-42, -8]) {
      ctx.fillStyle = '#162434';
      ctx.fillRect(-22, y, 44, 5);
      ctx.fillStyle = style.color + 'aa';
      ctx.fillRect(-21, y, 42, 1);
    }
    ctx.fillStyle = '#15222f';
    ctx.beginPath();
    ctx.roundRect(-17, -35, 34, 23, 4);
    ctx.fill();
    ctx.fillStyle = '#fbffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 17px system-ui, sans-serif';
    ctx.fillText(String(Math.ceil(barrel.hp)), 0, -23, 31);
    ctx.fillStyle = style.color;
    ctx.fillRect(-16, -14, 32 * barrel.hp / barrel.maxHp, 2);

    const label = barrel.rewardKind === 'ARMY' ? '+' + barrel.rewardValue
      : barrel.rewardKind === 'BOMB' ? view.rewardStyles.BOMB.label
      : barrel.rewardKind==='WEAPON'?style.mark:({PART:'升级',AIR:'空袭',DOUBLE:'双倍',SPLASH:'溅射',RESCUE:'救援',XP:'经验'})[barrel.rewardKind];
    ctx.strokeStyle = style.color;
    ctx.fillStyle = '#112334';
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (barrel.rewardKind === 'ARMY') {
      ctx.moveTo(-16, -76);
      ctx.lineTo(16, -76);
      ctx.lineTo(14, -60);
      ctx.lineTo(0, -51);
      ctx.lineTo(-14, -60);
      ctx.closePath();
    } else {
      ctx.roundRect(-24, -77, 48, 23, 8);
    }
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = style.color;
    ctx.font = '800 13px system-ui, sans-serif';
    ctx.fillText(barrel.rewardKind === 'BOMB' ? style.mark + ' ' + label : label, 0, -65, 42);
    ctx.restore();
  }

  private drawGate(gate: Readonly<Gate>, aimed: boolean, now: number): void {
    const { ctx } = this;
    const { x, y, scale } = this.project(gate.x, gate.z);
    const flash = this.flashes.get(gate.id);
    const remaining = flash ? (flash.until - now) / CONFIG.view.flashSeconds : 0;
    const hit = flash?.type === 'GATE_HIT' ? remaining : 0;
    const locked = gate.status === 'MULTIPLIER_LOCKED';
    const negative = gate.status === 'NEGATIVE';
    const multiplier = gate.kind === 'MULTIPLIER';
    const color = multiplier ? palette.gold : negative ? palette.negative : palette.positive;
    const width = this.width * CONFIG.view.nearWidth * scale / 2 - 8 * scale;
    const scaleY = scale * (1 - hit * 0.09);
    const height = 67 * scaleY;

    ctx.save();
    ctx.translate(x, y - 3 * scale);
    const fill = ctx.createLinearGradient(0, -height, 0, 0);
    fill.addColorStop(0, locked ? '#6a5427' : negative ? '#672f3c' : '#1d574a');
    fill.addColorStop(1, locked ? '#302718ed' : negative ? '#391b29ed' : '#122f2eed');
    ctx.fillStyle = fill;
    ctx.strokeStyle = flash?.type === 'GATE_FLIPPED' ? '#ffffff' : color;
    ctx.lineWidth = (aimed ? 2.6 : 1.5) * scale;
    if (aimed || flash?.type === 'GATE_FLIPPED') {
      ctx.shadowColor = color;
      ctx.shadowBlur = 17 * scale;
    }
    ctx.beginPath();
    ctx.roundRect(-width / 2, -height, width, height, 7 * scale);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;

    ctx.fillStyle = color;
    ctx.fillRect(-width / 2 + 6 * scale, -height + 9 * scale, 2 * scale, height - 18 * scale);
    ctx.fillRect(width / 2 - 8 * scale, -height + 9 * scale, 2 * scale, height - 18 * scale);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${29 * scaleY}px system-ui, sans-serif`;
    const label = gate.kind==='UPGRADE'?'零件':gate.kind==='REPAIR'?'修复':locked ? '×' + gate.value : negative ? '−' + Math.abs(gate.value) : '+' + gate.value;
    ctx.fillText(label, 0, -height * (multiplier && negative ? 0.34 : 0.48));
    if (multiplier && negative) {
      ctx.font = `700 ${12 * scaleY}px system-ui, sans-serif`;
      ctx.fillText('×' + CONFIG.gates.multiplier + (gate.guardId?' 先破盾':' 锁'), 0, -height * 0.75);
    }
    ctx.restore();
  }

  private drawZombie(enemy: Readonly<Zombie>, now: number): void {
    const { ctx } = this;
    const { x, y, scale } = this.project(enemy.x, enemy.z);
    const unit = scale * Math.min(1.24, this.width / 390);
    const hit = this.flashes.get(enemy.id)?.type === 'ENEMY_HIT';

    ctx.save();
    ctx.translate(x, y);
    const size=enemy.kind==='boss'?2.25:enemy.kind==='giant'?1.35:1;
    ctx.scale(unit*size,unit*size);

    ctx.fillStyle = '#0912179e';
    ctx.beginPath();
    ctx.ellipse(0, 0, 18, 5, 0, 0, Math.PI * 2);
    ctx.fill();

    const stride = Math.sin(now * 9 + enemy.id) * 3;
    ctx.strokeStyle = hit ? '#fff' : '#343c45';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-5, -13);
    ctx.lineTo(-8, -4 + stride);
    ctx.moveTo(5, -13);
    ctx.lineTo(8, -4 - stride);
    ctx.stroke();

    ctx.fillStyle = hit ? '#fff' : '#776858';
    ctx.beginPath();
    ctx.roundRect(-11, -33, 22, 21, 5);
    ctx.fill();
    ctx.strokeStyle = hit ? '#fff' : '#a1a782';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(-8, -28);
    ctx.lineTo(-17, -18 + stride);
    ctx.moveTo(9, -28);
    ctx.lineTo(17, -20 - stride);
    ctx.stroke();

    ctx.fillStyle = hit ? '#fff' : '#a7b68d';
    ctx.beginPath();
    ctx.roundRect(-8, -45, 16, 15, 5);
    ctx.fill();
    if (!hit) {
      ctx.fillStyle = '#2a3835';
      ctx.fillRect(-5, -40, 3, 2);
      ctx.fillRect(2, -40, 3, 2);
    }

    if(enemy.kind!=='normal'){
      ctx.font='bold 16px system-ui';
      ctx.textAlign='center';
      ctx.fillStyle='#ffdf83';
      ctx.fillText(({runner:'快',giant:'巨',shield:'盾',volatile:'爆',boss:'首领'})[enemy.kind],0,-61);
    }
    if (enemy.hp < enemy.maxHp) {
      ctx.fillStyle = '#111d24';
      ctx.fillRect(-12, -52, 24, 3);
      ctx.fillStyle = hit ? '#fff' : palette.negative;
      ctx.fillRect(-12, -52, 24 * enemy.hp / enemy.maxHp, 3);
    }
    ctx.restore();
  }

  private drawBullet(bullet: Readonly<Bullet>): void {
    const { ctx } = this;
    const profile = CONFIG.weapon.profiles[bullet.weapon];
    const tailZ = Math.max(0, bullet.z - profile.tail);
    const tip = this.project(bullet.x, bullet.z);
    const tail = this.project(bullet.x - bullet.slope * (bullet.z - tailZ), tailZ);
    tip.y -= 11 * tip.scale;
    tail.y -= 11 * tail.scale;
    if (tip.x === tail.x && tip.y === tail.y) return;

    const color = bullet.amplifierFactor ? view.amplifierColors[bullet.amplifierFactor] : profile.color;
    const width = profile.width * tip.scale * (bullet.amplified ? 1.25 : 1);
    const trail = ctx.createLinearGradient(tail.x, tail.y, tip.x, tip.y);
    trail.addColorStop(0, color + '00');
    trail.addColorStop(0.56, color + '8c');
    trail.addColorStop(1, color);
    ctx.lineCap = 'round';
    ctx.strokeStyle = trail;
    ctx.lineWidth = width * 2.5;
    ctx.globalAlpha = 0.42;
    ctx.beginPath();
    ctx.moveTo(tail.x, tail.y);
    ctx.lineTo(tip.x, tip.y);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.lineWidth = width;
    ctx.stroke();

    const core = ctx.createLinearGradient(tail.x, tail.y, tip.x, tip.y);
    core.addColorStop(0, profile.core + '00');
    core.addColorStop(0.6, profile.core + '44');
    core.addColorStop(1, profile.core);
    ctx.strokeStyle = core;
    ctx.lineWidth = width * 0.48;
    ctx.stroke();
  }

  private effectDuration(kind: WorldEffect['kind']): number {
    if (kind === 'explosion') return view.explosionSeconds;
    return kind === 'echo' ? view.zombieEchoSeconds : view.burstSeconds;
  }

  private drawEffects(now: number): void {
    const { ctx } = this;
    for (const effect of this.effects) {
      const progress = (now - effect.born) / this.effectDuration(effect.kind);
      const point = this.project(effect.x, effect.z);
      ctx.save();
      if (effect.kind === 'echo') {
        const drift = (this.motion.matches ? view.reducedMotionScale : 1) * progress;
        ctx.translate(point.x, point.y - drift * 22 * point.scale);
        ctx.scale(point.scale, point.scale);
        ctx.rotate(drift * 0.42 * (effect.x < 0 ? 1 : -1));
        ctx.globalAlpha = 0.72 * (1 - progress);
        ctx.fillStyle = '#edfbff';
        ctx.beginPath();
        ctx.roundRect(-10, -31, 20, 21, 4);
        ctx.roundRect(-7, -46, 14, 15, 5);
        ctx.fillRect(-10, -13, 5, 11);
        ctx.fillRect(5, -13, 5, 11);
        ctx.fill();
      } else {
        const bomb = effect.kind === 'explosion';
        const spread = 1 - Math.pow(1 - progress, 2);
        const radiusX = bomb ? CONFIG.barrels.bombRadiusX : view.barrelRingRadius;
        const radiusZ = bomb ? CONFIG.barrels.bombRadiusZ : CONFIG.barrels.radiusZ * 3;
        const side = this.project(effect.x + radiusX, effect.z);
        const far = this.project(effect.x, effect.z + radiusZ);
        const x = Math.max(1, (side.x - point.x) * spread);
        const y = Math.max(1, (point.y - far.y) * spread);
        ctx.globalAlpha = 1 - progress;
        ctx.shadowBlur = bomb ? 18 : 8;
        ctx.shadowColor = bomb ? '#ff8b47' : '#71ffdd';
        ctx.strokeStyle = bomb ? '#ffb25d' : '#adffdc';
        ctx.fillStyle = bomb ? '#ff9d5528' : '#8af3c522';
        ctx.lineWidth = bomb ? 4 : 2;
        ctx.beginPath();
        ctx.ellipse(point.x, point.y, x, y, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = bomb ? '#fff2b9' : '#eefffa';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private drawSoldier(x: number, y: number, size: number, color: string, armor: string, firing: Weapon | undefined): void {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size, size);
    ctx.fillStyle = '#070f18a0';
    ctx.beginPath();
    ctx.ellipse(0, 1, 11, 4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = armor;
    ctx.fillRect(-6, -11, 4, 11);
    ctx.fillRect(2, -11, 4, 11);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(-8, -23, 16, 15, 4);
    ctx.fill();
    ctx.fillStyle = armor;
    ctx.fillRect(-5, -18, 10, 7);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(-6, -33, 12, 11, 4);
    ctx.fill();
    ctx.fillStyle = '#152c3c';
    ctx.fillRect(-4, -29, 8, 3);
    ctx.fillRect(7, -27, 4, 12);
    if (firing) {
      const { color, core } = CONFIG.weapon.profiles[firing];
      ctx.fillStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = 7;
      ctx.beginPath();
      ctx.moveTo(9, -38);
      ctx.lineTo(11, -31);
      ctx.lineTo(16, -31);
      ctx.lineTo(12, -27);
      ctx.lineTo(13, -23);
      ctx.lineTo(9, -26);
      ctx.lineTo(5, -24);
      ctx.lineTo(6, -29);
      ctx.lineTo(3, -32);
      ctx.lineTo(7, -32);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = core;
      ctx.fillRect(8, -32, 2, 5);
    }
    ctx.restore();
  }

  private drawArmy(state: Readonly<GameState>, now: number): void {
    if (state.armyCount === 0) return;
    const tierIndex = CONFIG.view.tiers.findIndex((entry) => state.armyCount >= entry.min);
    const tier = CONFIG.view.tiers[tierIndex];
    const count = Math.min(state.armyCount, tier.count);
    const origin = this.project(state.playerX, 0);
    const left = this.project(state.playerX - CONFIG.coreRadius, 0);
    const right = this.project(state.playerX + CONFIG.coreRadius, 0);
    const flash = this.flashes.get(0)?.type;
    this.line(left, right, flash === 'ARMY_DAMAGED' ? palette.negative : palette.positive, 3);

    const muzzle = this.muzzle && this.muzzle.until > now ? this.muzzle.weapon : undefined;
    const columns = Math.ceil(Math.sqrt(count * 1.7));
    const spacing = Math.min(16, this.width * 0.038);
    const size = Math.min(1.08, this.width / 420) * (1 + (CONFIG.view.tiers.length - 1 - tierIndex) * 0.08);
    for (let row = 0; row * columns < count; row++) {
      const rowCount = Math.min(columns, count - row * columns);
      for (let col = 0; col < rowCount; col++) {
        const offset = (col - (rowCount - 1) / 2) * spacing;
        this.drawSoldier(origin.x + offset, origin.y + 13 + row * Math.min(12, this.height * 0.019), size, tier.color, tier.armor, row === 0 ? muzzle : undefined);
      }
    }
  }

  private drawCaptions(now: number): void {
    const { ctx } = this;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 15px system-ui, sans-serif';
    for (const caption of this.captions) {
      const point = this.project(caption.x, caption.z);
      const progress = (now - caption.born) / CONFIG.view.floatSeconds;
      ctx.globalAlpha = 1 - progress;
      ctx.fillStyle = caption.color;
      ctx.strokeStyle = '#0a161e';
      ctx.lineWidth = 3;
      const y = point.y - 34 * point.scale - progress * 31;
      ctx.strokeText(caption.label, point.x, y);
      ctx.fillText(caption.label, point.x, y);
    }
    ctx.restore();
  }

  private drawHud(state: Readonly<GameState>, best: number): void {
    const { ctx, width } = this;
    const inset = 16;
    const panelWidth = (width - inset * 2) / 4;
    ctx.fillStyle = '#0b1825e8';
    ctx.strokeStyle = '#50788d90';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(inset, 65, width - inset * 2, 59, 10);
    ctx.fill();
    ctx.stroke();

    const seconds = Math.floor(state.tick / CONFIG.tickRate);
    const metrics = [
      ['兵力', displayNumber.format(state.armyCount)],
      ['生存', seconds + ' 秒'],
      ['击杀', displayNumber.format(state.kills)],
      ['最高纪录', best + ' 秒'],
    ];
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    for (const [index, [label, value]] of metrics.entries()) {
      const x = inset + (index + 0.5) * panelWidth;
      if (index > 0) {
        ctx.fillStyle = '#597a8a40';
        ctx.fillRect(inset + index * panelWidth, 78, 1, 32);
      }
      ctx.fillStyle = palette.muted;
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.fillText(label, x, 82, panelWidth - 8);
      ctx.fillStyle = index === 0 ? palette.cyan : palette.ink;
      ctx.font = '800 20px system-ui, sans-serif';
      ctx.fillText(value, x, 105, panelWidth - 8);
    }
  }

  private drawStatus(state: Readonly<GameState>): void {
    const { ctx, width, height } = this;
    const s=state;
    const lane=(s.splitRun??s.amplifierRun)?.supplySide;
    const boss=s.enemies.find(e=>e.kind==='boss');
    const panel=(y:number,label:string,color='#e6f5ff')=>{
      ctx.fillStyle='#0b1825ef';
      ctx.fillRect(16,y,width-32,21);
      ctx.fillStyle=color;
      ctx.font='bold 12px system-ui';
      ctx.textAlign='center';
      ctx.textBaseline='middle';
      ctx.fillText(label,width/2,y+10,width-40);
    };
    const side=lane?(lane===1?'右':'左')+(s.splitRun?'补给':'×2')+' / '+(lane===1?'左':'右')+(s.splitRun?'尸潮':'×3'):'';
    panel(126,'第'+s.chapter+'章 · '+s.phase+' '+side+'   防线压力 '+Math.floor(s.pressure)+'/100',s.pressure>=70?'#ff8686':'#a9ffdf');
    panel(147,gunName(s)+'  零件 '+s.parts+'/'+needed(s)+'    Lv.'+s.level+'  经验 '+s.xp+'/'+threshold(s));
    ctx.fillStyle='#7de3bd';
    ctx.fillRect(16,168,(width-32)*Math.min(1,s.elapsed/3600),2);
    if(boss){
      const hp=boss.hp/boss.maxHp*3;
      panel(171,'首领 ×'+Math.ceil(hp)+'   '+Math.ceil(boss.hp)+' / '+boss.maxHp,'#ff9999');
      ctx.fillStyle='#ff6262';
      ctx.fillRect(16,192,(width-32)*(hp-Math.ceil(hp)+1),4);
    }
    const buffs=Object.entries({援军:s.ally,空袭:s.air,双倍:s.double,溅射:s.explosive})
      .filter(([,end])=>end>s.tick).map(([k,end])=>k+Math.ceil((end-s.tick)/60)+'秒');
    if(buffs.length) panel(height-70,buffs.join(' · '),'#ffda91');
    if(s.noticeUntil>s.tick) panel(height-94,s.notice,'#ffda91');
    else if(s.tick<300) panel(height-94,'左右移动射门 · 漏怪积压到 100 会损兵');
    if(s.choices.length){
      const y=height*.42;
      panel(y,'左右滑动选强化 · '+Math.ceil(s.choiceTicks/60)+' 秒后确认');
      s.choices.forEach((k,i)=>{
        const active=Math.round(s.cursor)+1===i;
        ctx.fillStyle=active?'#a2ffdb':'#142433';
        ctx.fillRect(i*width/3+2,y+24,width/3-4,52);
        ctx.fillStyle=active?'#112332':'white';
        ctx.fillText(perks[k],(i+.5)*width/3,y+50,width/3-10);
      });
    }

    if (state.weapon !== 'RIFLE') {
      const top = height - 46;
      const profile = CONFIG.weapon.profiles[state.weapon];
      const remaining = Math.max(0, state.weaponUntil - state.tick);
      const panelWidth = Math.min(width - 32, 246);
      const left = (width - panelWidth) / 2;
      ctx.fillStyle = '#0b1825f5';
      ctx.strokeStyle = profile.color + '9c';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(left, top, panelWidth, 35, 7);
      ctx.fill();
      ctx.stroke();
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.font = '800 12px system-ui, sans-serif';
      ctx.fillStyle = profile.color;
      ctx.fillText(profile.name, left + 9, top + 12, panelWidth - 65);
      ctx.textAlign = 'right';
      ctx.fillStyle = palette.ink;
      ctx.fillText(Math.ceil(remaining / CONFIG.tickRate) + ' 秒', left + panelWidth - 9, top + 12);
      ctx.fillStyle = profile.color + '32';
      ctx.fillRect(left + 9, top + 25, panelWidth - 18, 3);
      ctx.fillStyle = profile.color;
      ctx.fillRect(left + 9, top + 25, (panelWidth - 18) * remaining / CONFIG.weapon.heavyDurationTicks, 3);
    }
  }

  draw(state: Readonly<GameState>, best: number, now: number): void {
    for (const [id, flash] of this.flashes) {
      if (flash.until <= now) this.flashes.delete(id);
    }
    this.captions = this.captions.filter((caption) => now - caption.born < CONFIG.view.floatSeconds);

    let nearest: Gate | undefined;
    for (const gate of state.gates) {
      if (gateContains(gate.side, state.playerX) && (!nearest || gate.z < nearest.z)) nearest = gate;
    }
    this.effects = this.effects.filter((effect) => now - effect.born < this.effectDuration(effect.kind));
    const { ctx } = this;
    ctx.save();
    if (this.shake && this.shake.until > now) {
      const decay = (this.shake.until - now) / this.shake.duration;
      const strength = Math.max(0, decay) * this.shake.pixels * (this.motion.matches ? view.reducedMotionScale : 1);
      ctx.translate(Math.sin(now * 96) * strength, Math.cos(now * 81) * strength * 0.62);
    }
    this.drawRunway(state, nearest);

    const entities = [
      ...state.gates.map((gate) => ({ z: gate.z, gate })),
      ...state.enemies.map((enemy) => ({ z: enemy.z, enemy })),
      ...state.barrels.map((barrel) => ({ z: barrel.z, barrel })),
      ...state.amplifiers.map((amplifier) => ({ z: amplifier.z, amplifier })),
    ];
    entities.sort((a, b) => b.z - a.z);
    for (const entity of entities) {
      if ('gate' in entity) this.drawGate(entity.gate, entity.gate === nearest, now);
      else if ('barrel' in entity) this.drawBarrel(entity.barrel);
      else if ('amplifier' in entity) this.drawAmplifier(entity.amplifier, now);
      else this.drawZombie(entity.enemy, now);
    }
    ctx.save();
    for (const bullet of state.bullets) this.drawBullet(bullet);
    ctx.restore();
    this.drawArmy(state, now);
    this.drawEffects(now);
    this.drawCaptions(now);
    ctx.restore();
    this.drawHud(state, best);
    this.drawStatus(state);
  }
}
