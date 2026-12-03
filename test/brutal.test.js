// Derribos y rodadas del jugador, la AK-47 y la dificultad desde la oleada 3.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BULL, PLAYER_BASE, WAVES, WEAPON_ORDER, WEAPONS } from '../js/core/config.ts';
import { Director, waveCounts } from '../js/sim/director.ts';
import { Player } from '../js/sim/player.ts';
import { silent } from './helpers.js';

const mundo = { world: { collide: () => {} }, sfx: silent };

test('aventado fuerte, rueda por el suelo y no camina mientras rueda', () => {
  const p = new Player(500, 500);
  p.kx = PLAYER_BASE.rollKnock + 200;
  p.move(1 / 60, 0, 1, false, mundo);
  assert.ok(p.rollT > 0, 'rueda');
  assert.ok(Math.abs(p.rollA) < 0.01, 'hacia donde lo empujaron');
  // pasado el tiempo de la rodada vuelve a caminar
  for (let i = 0; i < 60; i++) p.move(1 / 60, 0, 1, false, mundo);
  assert.equal(p.rollT, 0);
  assert.ok(p.vy > 50, 'ya camina');
});

test('derribado (cornada del toro): no camina ni dispara hasta levantarse', () => {
  const p = new Player(500, 500);
  p.downT = BULL.down;
  for (let i = 0; i < 20; i++) p.move(1 / 60, 1, 0, false, mundo);
  assert.ok(Math.abs(p.vx) < 1, 'en el suelo no camina');
  assert.ok(p.downT > 0 && p.downT < BULL.down);
  for (let i = 0; i < 80; i++) p.move(1 / 60, 1, 0, false, mundo);
  assert.equal(p.downT, 0);
  assert.ok(p.vx > 50, 'se levantó y camina');
});

test('la AK-47 está en la tienda de todos los modos, al final de la lista de la red', () => {
  const ak = WEAPONS.ak47;
  assert.ok(ak.price > WEAPONS.ar.price && ak.price < WEAPONS.autoshotgun.price, 'precio coherente');
  assert.ok(ak.damage > WEAPONS.ar.damage, 'pega más que el fusil de asalto');
  assert.ok(ak.spread > WEAPONS.ar.spread, 'pero es menos precisa');
  assert.ok(!ak.escape);
  assert.equal(WEAPON_ORDER.at(-1), 'ak47');
});

test('desde la oleada 3 hay más zombis, con más vida y más rápidos', () => {
  const d = new Director();
  const m = WAVES.count;
  const w = WAVES.hardFrom;
  // la tercera oleada trae claramente más que la segunda
  assert.ok(waveCounts(w, m, null).total > waveCounts(w - 1, m, null).total * 1.6);
  assert.ok(d.hpAt(w + 5) > d.hpAt(w));
  assert.ok(d.speedAt(w + 5) > d.speedAt(w));
  assert.equal(d.hpAt(1), WAVES.hp, 'las dos primeras, sin cambios');
});
