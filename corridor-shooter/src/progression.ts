import type { GameState } from './game';

export const guns = ['手枪', '冲锋枪', '突击步枪', '轻机枪', '加特林'];
export const perks = {
  power: '伤害 +15%',
  speed: '射速 +12%',
  recruit: '招募 +20%',
  pierce: '穿透 +1',
  blast: '爆炸范围 +25%',
  defense: '漏怪压力 −15%',
  medic: '每10杀 +2兵',
  salvage: '拆桶 +30%',
};
export type Perk = keyof typeof perks;
export function progression() {
  return {
    gun: 1,
    parts: 0,
    xp: 0,
    level: 1,
    pressure: 0,
    breaches: 0,
    bosses: 0,
    perks: { power: 0, speed: 0, recruit: 0, pierce: 0, blast: 0, defense: 0, medic: 0, salvage: 0 },
    choices: [] as Perk[],
    choiceTicks: 0,
    cursor: 0,
    air: 0,
    ally: 0,
    double: 0,
    explosive: 0,
    notice: '',
    noticeUntil: 0,
  };
}
export function notify(s: GameState, message: string) {
  s.notice = message;
  s.noticeUntil = s.tick + 100;
}
export const needed = (s: GameState) => Math.min(4, Math.ceil(s.gun / 2));
export const threshold = (s: GameState) => 24 + 12 * s.level;
export function upgrade(s: GameState) {
  if (++s.parts >= needed(s)) {
    s.parts = 0;
    s.gun++;
    notify(s, '全队升级 · ' + gunName(s));
  } else notify(s, '武器零件 ' + s.parts + '/' + needed(s));
}
export const gunName = (s: GameState) => guns[Math.min(4, s.gun - 1)] + ' ' + s.gun + '级';
export function firepower(s: GameState) {
  const base = [1, 1.5, 2.2, 3.2, 4.8][s.gun - 1] ?? 4.8 + Math.sqrt(s.gun - 5);
  return base * (1 + 0.15 * s.perks.power) * (s.double > s.tick ? 2 : 1);
}
export function offer(s: GameState, roll: () => number) {
  if (s.xp < threshold(s) || s.choices.length) return;
  const caps: Partial<Record<Perk, number>> = { speed: 4, pierce: 3, blast: 3, defense: 4 };
  const pool = (Object.keys(perks) as Perk[]).filter((k) => s.perks[k] < (caps[k] ?? Infinity));
  while (s.choices.length < 3) s.choices.push(...pool.splice(Math.floor(roll() * pool.length), 1));
  s.choiceTicks = 180;
  s.cursor = 0;
}
export function select(s: GameState, movement: number) {
  s.cursor = Math.max(-1, Math.min(1, s.cursor + movement));
  if (--s.choiceTicks) return;
  const k = s.choices[Math.round(s.cursor) + 1];
  s.perks[k]++;
  s.xp -= threshold(s);
  s.level++;
  s.choices = [];
  notify(s, perks[k]);
}
