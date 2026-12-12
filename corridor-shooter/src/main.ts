import './style.css';
import { GameAudio } from './audio';
import { CONFIG } from './config';
import { createGame, step } from './game';
import { Renderer } from './renderer';

function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error('缺少页面元素 ' + id);
  return node as T;
}

const game = element<HTMLElement>('game');
const canvas = element<HTMLCanvasElement>('field');
const mute = element<HTMLButtonElement>('mute');
const start = element<HTMLButtonElement>('start');
const restart = element<HTMLButtonElement>('restart');
const result = element<HTMLElement>('result');
const survival = element<HTMLElement>('survival');
const kills = element<HTMLElement>('kills');
const cause = element<HTMLElement>('cause');
const renderer = new Renderer(canvas);
const audio = new GameAudio();

const bestKey = 'corridor-shooter-endless-best-seconds';
const secondsPerTick = 1 / CONFIG.tickRate;
const leftKeys = ['KeyA', 'ArrowLeft'];
const rightKeys = ['KeyD', 'ArrowRight'];
const pressed = new Set<string>();
const input = { axis: 0, drag: 0 };
let drag: { pointerId: number; x: number } | undefined;
let best = readBest();
let state = newGame();
let running = false;
let previousTime: number | undefined;
let accumulator = 0;

function newGame() {
  return createGame(crypto.getRandomValues(new Uint32Array(1))[0], CONFIG);
}

function readBest(): number {
  try {
    const stored = Number(localStorage.getItem(bestKey));
    return Number.isSafeInteger(stored) && stored > 0 ? stored : 0;
  } catch {
    return 0;
  }
}

function updateBest(): void {
  const seconds = Math.floor(state.tick / CONFIG.tickRate);
  if (seconds <= best) return;
  best = seconds;
  try {
    localStorage.setItem(bestKey, String(best));
  } catch {
    // Keep the record for this page session when browser storage is unavailable.
  }
}

function begin(): void {
  if (running) return;
  audio.unlock();
  if (state.deathCause) state = newGame();
  running = true;
  accumulator = 0;
  previousTime = undefined;
  renderer.reset();
  start.hidden = true;
  result.hidden = true;
}

function endDrag(): void {
  const pointerId = drag?.pointerId;
  drag = undefined;
  if (pointerId !== undefined && game.hasPointerCapture(pointerId)) {
    game.releasePointerCapture(pointerId);
  }
}

function finish(): void {
  running = false;
  pressed.clear();
  input.drag = 0;
  endDrag();
  const seconds = Math.floor(state.tick / CONFIG.tickRate);
  survival.textContent = seconds + ' 秒';
  kills.textContent = String(state.kills);
  element('chapter').textContent=state.chapter+' / '+state.bosses;
  element('breaches').textContent=state.breaches+' 次';
  cause.textContent = state.deathCause==='breach'?'漏怪过多，防线失守':state.deathCause === 'gate' ? '负数门耗尽兵力' : '正面接触丧尸';
  result.hidden = false;
  restart.focus();
}

game.addEventListener('pointerdown', (event) => {
  if (drag || !event.isPrimary || event.button !== 0 || state.deathCause || mute.contains(event.target as Node)) return;
  begin();
  drag = { pointerId: event.pointerId, x: event.clientX };
  game.setPointerCapture(event.pointerId);
});

game.addEventListener('pointermove', (event) => {
  if (!drag || drag.pointerId !== event.pointerId) return;
  const runwayWidth = canvas.getBoundingClientRect().width * CONFIG.view.nearWidth;
  if (runwayWidth > 0) input.drag += (event.clientX - drag.x) * 2 * CONFIG.dragGain / runwayWidth;
  drag.x = event.clientX;
});

for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
  game.addEventListener(type, (event) => {
    if (drag?.pointerId === event.pointerId) endDrag();
  });
}

window.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
  const movement = leftKeys.includes(event.code) || rightKeys.includes(event.code);
  const activate = event.code === 'Space' || event.code === 'Enter';
  if (activate && event.target === mute) return;
  if (movement || activate) event.preventDefault();

  if (state.deathCause) {
    if (activate && !event.repeat) begin();
  } else if (!running && !event.repeat && (movement || activate || event.key.length === 1)) {
    begin();
  }
  if (running && movement) pressed.add(event.code);
});
window.addEventListener('keyup', (event) => pressed.delete(event.code));

function clearInput(): void {
  pressed.clear();
  input.drag = 0;
  endDrag();
  previousTime = undefined;
  accumulator = 0;
}

window.addEventListener('blur', clearInput);
document.addEventListener('visibilitychange', clearInput);

start.addEventListener('click', begin);
restart.addEventListener('click', begin);
mute.addEventListener('click', () => {
  audio.unlock();
  const muted = audio.toggleMute();
  mute.setAttribute('aria-pressed', String(muted));
  mute.textContent = muted ? '开启声音' : '静音';
});

new ResizeObserver(() => renderer.resize()).observe(canvas);
renderer.resize();

function frame(timestamp: number): void {
  const now = timestamp / 1000;
  if (running) {
    if (previousTime !== undefined) accumulator += Math.min(now - previousTime, CONFIG.maxFrameSeconds);
    while (accumulator >= secondsPerTick && running) {
      accumulator -= secondsPerTick;
      input.axis = Number(rightKeys.some((key) => pressed.has(key))) - Number(leftKeys.some((key) => pressed.has(key)));
      step(state, input, CONFIG);
      input.drag = 0;
      renderer.consume(state.events, now);
      audio.consume(state.events);
      if (state.deathCause) finish();
    }
    updateBest();
  }
  previousTime = now;
  renderer.draw(state, best, now);
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
