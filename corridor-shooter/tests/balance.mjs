import { createGame, step, CONFIG } from './engine.mjs';
export function run(mode, seed, limit = 180) {
  const s = createGame(seed, CONFIG);
  let x = 0;
  while (!s.deathCause && s.tick < limit * 60) {
    if (s.tick % 12 === 0) {
      const side = (s.splitRun ?? s.amplifierRun)?.supplySide ?? 1;
      x = { center: 0, right: 0.55, supply: 0.55 * side, horde: s.splitRun || s.amplifierRun ? -0.55 * side : 0.55 }[mode];
      if (mode === 'active') {
        const foe = s.enemies.slice().sort((a, b) => a.z - b.z)[0];
        const box = s.barrels[0];
        const gate = s.gates.slice(0, 2).sort((a, b) => b.value - a.value)[0];
        x = foe && foe.z < 31 ? foe.x : box && box.z < 57 ? box.x : (foe?.x ?? gate?.x ?? 0.5);
      }
    }
    step(s, { axis: 0, drag: s.choices.length ? 0 : Math.max(-0.023, Math.min(0.023, x - s.playerX)) }, CONFIG);
  }
  return [s.tick / 60, s.kills, s.breaches, s.gun, s.bosses, s.armyCount];
}
for (const mode of ['center', 'right', 'supply', 'horde', 'active']) {
  const rows = Array.from({ length: Number(process.argv[2] ?? 30) }, (_, i) =>
    run(mode, i + 1, Number(process.argv[3] ?? 180)),
  );
  const medians=rows[0].map((_,i)=>{
    const sorted=rows.map(r=>r[i]).sort((a,b)=>a-b);
    return (sorted[Math.floor((rows.length-1)/2)]+sorted[Math.floor(rows.length/2)])/2;
  });
  console.log(mode,'存活180秒',rows.filter(r=>r[0]>=180).length,'中位数（秒、击杀、失守、武器等级、首领击杀、剩余兵力）',medians);
}
