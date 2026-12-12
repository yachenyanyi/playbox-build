import { CONFIG } from './config';
import type { GameEvent } from './game';

type Tone = {
  wave: OscillatorType;
  from: number;
  to: number;
  duration: number;
  volume: number;
  delay?: number;
};

const sound = CONFIG.sound;

export class GameAudio {
  private context?: AudioContext;
  private output?: GainNode;
  private muted = false;
  private noiseBuffer?: AudioBuffer;
  private nextAmpSound = 0;

  unlock(): void {
    if (!this.context) {
      if (!window.AudioContext) return;
      this.context = new AudioContext();
      this.output = this.context.createGain();
      this.output.gain.value = this.muted ? 0 : sound.master;
      this.output.connect(this.context.createDynamicsCompressor()).connect(this.context.destination);
    }
    if (this.context.state === 'suspended') void this.context.resume().catch(() => {});
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.context && this.output) {
      this.output.gain.setTargetAtTime(this.muted ? 0 : sound.master, this.context.currentTime, sound.muteFade);
    }
    return this.muted;
  }

  private tone({ wave, from, to, duration, volume, delay = 0 }: Tone): void {
    const context = this.context;
    const output = this.output;
    if (!context || !output || context.state !== 'running' || this.muted) return;

    const start = context.currentTime + delay;
    const oscillator = context.createOscillator();
    const envelope = context.createGain();
    oscillator.type = wave;
    oscillator.frequency.setValueAtTime(from, start);
    oscillator.frequency.exponentialRampToValueAtTime(to, start + duration);
    envelope.gain.setValueAtTime(sound.floor, start);
    envelope.gain.exponentialRampToValueAtTime(volume, start + sound.attack);
    envelope.gain.exponentialRampToValueAtTime(sound.floor, start + duration);
    oscillator.connect(envelope).connect(output);
    oscillator.start(start);
    oscillator.stop(start + duration);
  }

  private noise({ duration, cutoff, volume }: typeof sound.barrelCrack): void {
    const context = this.context;
    const output = this.output;
    if (!context || !output || this.muted || context.state !== 'running') return;

    if (!this.noiseBuffer) {
      const length = Math.ceil(context.sampleRate * Math.max(sound.explosionNoise.duration, sound.barrelCrack.duration));
      this.noiseBuffer = context.createBuffer(1, length, context.sampleRate);
      const samples = this.noiseBuffer.getChannelData(0);
      for (let index = 0; index < samples.length; index++) samples[index] = Math.random() * 2 - 1;
    }
    const start = context.currentTime;
    const source = context.createBufferSource();
    source.buffer = this.noiseBuffer;
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoff, start);
    const envelope = context.createGain();
    envelope.gain.setValueAtTime(sound.floor, start);
    envelope.gain.exponentialRampToValueAtTime(volume, start + sound.attack);
    envelope.gain.exponentialRampToValueAtTime(sound.floor, start + duration);
    source.connect(filter).connect(envelope).connect(output);
    source.start(start);
    source.stop(start + duration);
  }

  private chord({ pitches, duration, volume, spacing, glide }: typeof sound.flip): void {
    for (const [index, pitch] of pitches.entries()) {
      this.tone({ wave: 'triangle', from: pitch, to: pitch * glide, duration, volume, delay: index * spacing });
    }
  }

  consume(events: readonly GameEvent[]): void {
    if (events.length === 0 || this.muted || this.context?.state !== 'running') return;
    const played = new Set<GameEvent['type']>();
    for (const event of events) {
      if (played.has(event.type)) continue;
      played.add(event.type);
      switch (event.type) {
        case 'VOLLEY_FIRED':
          this.tone(event.weapon === 'LASER' ? sound.laserFire : event.weapon === 'GATLING' ? sound.gatlingFire
            : event.weapon === 'SHOTGUN' ? sound.shotgunFire : sound.volley);
          break;
        case 'GATE_HIT': {
          const { gateBase, gateStep, gateMax, gatePitchCurve, gatePitchRise, gateDuration, gateVolume } = sound;
          const pitch = Math.min(gateMax, gateBase + Math.atan((event.value ?? 0) / gatePitchCurve) * gatePitchCurve * gateStep);
          this.tone({ wave: 'sine', from: pitch, to: pitch * gatePitchRise, duration: gateDuration, volume: gateVolume });
          break;
        }
        case 'GATE_FLIPPED':
          this.chord(sound.flip);
          break;
        case 'BARREL_HIT':
          this.tone(sound.barrelHit);
          break;
        case 'BARREL_BROKEN':
          this.noise(sound.barrelCrack);
          this.chord(sound.breakChord);
          break;
        case 'EXPLOSION':
          this.noise(sound.explosionNoise);
          this.tone(sound.explosionBass);
          break;
        case 'WEAPON_UP':
          this.tone(sound.weaponUp);
          break;
        case 'BULLET_AMPLIFIED':
          if (this.context.currentTime >= this.nextAmpSound) {
            this.nextAmpSound = this.context.currentTime + sound.ampCooldown;
            this.tone(sound.amp);
          }
          break;
        case 'ENEMY_KILLED':
          this.tone(sound.kill);
          break;
        case 'ARMY_DAMAGED':
          this.tone(sound.damage);
          break;
        case 'GAME_OVER':
          this.chord(sound.death);
          break;
      }
    }
  }
}
