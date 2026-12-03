// Director de oleadas: decide cuántos zombis salen, de qué tipo y por dónde.
import {
  COLOSO,
  BOSS,
  BOSSES,
  EVENT_ORDER,
  EVENTS,
  MAX_ALIVE,
  ROCK,
  DEMON,
  SPECIALS,
  SPECIAL_ORDER,
  START,
  WORLD_SIZE,
  WAVES,
  ZOMBIES,
} from '../core/config.ts';
import type { EventDef } from '../core/config.ts';
import { rand, randInt } from '../core/util.ts';
import type { GameHost, Vec } from '../core/types.d.ts';
import { bossFor, bossLoop, spawnBoss } from './bosses.ts';

/** Lo que ve un jugador: caja centrada en (x, y) de medio ancho hw y medio alto hh. */
export interface View {
  x: number;
  y: number;
  hw: number;
  hh: number;
}

/** Zombis de cada tipo que trae una oleada (normal ya descuenta los super blindados que lo sustituyen). */
export interface WaveCounts {
  normal: number;
  swat: number;
  sprinter: number;
  fat: number;
  heavy: number;
  bull: number;
  rock: number;
  demon: number;
  /** zombis con habilidades (SPECIALS) */
  spitter: number;
  screamer: number;
  digger: number;
  jumper: number;
  /** colosos, los muros caminantes (COLOSO) */
  coloso: number;
  /** el jefe de la oleada (1) o ninguno */
  boss?: number;
  total: number;
}

// Composición de la oleada w con escala m (WAVES.count por el factor de grupo) y ronda especial ev.
// hordas masivas: 5 veces más normales y velocistas que antes; el 20% de los normales llega como
// policía SWAT. WAVES.count: rondas más cortas; los tipos especiales que tocan salen al menos de a uno.
export function waveCounts(w: number, m: number, ev: EventDef | null): WaveCounts {
  const few = (n: number) => (n > 0 ? Math.max(1, Math.round(m * n)) : 0);
  // arranque suave: las primeras oleadas traen menos normales y velocistas, y la primera sin SWAT
  const early = START.size[w - 1] ?? 1;
  // desde la oleada WAVES.hardFrom, más zombis
  const hard = w >= WAVES.hardFrom ? WAVES.hardCount : 1;
  const normalTotal = Math.round(hard * m * early * 5 * (32 + w * 18 + Math.floor(Math.pow(w, 1.8))));
  // asedio blindado: más policías SWAT entre los normales
  let swat = w < START.swatFrom ? 0 : Math.round(normalTotal * (ev?.swat ?? 0.2));
  let normal = normalTotal - swat;
  let sprinter = Math.round(hard * m * early * 5 * (3 + Math.floor((w - 1) * 3.5)));
  let fat = few(w >= 2 ? Math.floor((w - 1) * 2) : 0);
  // después de la oleada 10 llegan los super blindados: el 7% de toda la horda (en lugar de normales)
  let heavy = w > 10 ? Math.round((normalTotal + sprinter + fat) * 0.07) : 0;
  // toros desde la oleada 3: pocos, pero embisten
  let bull = few(w >= 3 ? 2 + Math.floor((w - 3) * 2) : 0);
  // rocosos desde la oleada ROCK.from: pocos, lentos y muy duros
  let rock = few(w >= ROCK.from ? ROCK.first + Math.floor((w - ROCK.from) * ROCK.per) : 0);
  // demonios rojos desde la oleada DEMON.from: pocos, rapidísimos y duros
  let demon = few(w >= DEMON.from ? DEMON.first + Math.floor((w - DEMON.from) * DEMON.per) : 0);
  // zombis con habilidades (SPECIALS): cada uno desde su oleada, pocos y cada vez más
  const sp = (k: (typeof SPECIAL_ORDER)[number]) => {
    const S = SPECIALS[k];
    return few(w >= S.from ? S.first + Math.floor((w - S.from) * S.per) : 0);
  };
  // colosos (muros caminantes) desde la oleada COLOSO.from: al frente, con escudo
  let coloso = w >= COLOSO.from ? Math.min(COLOSO.max, COLOSO.first + Math.floor((w - COLOSO.from) * COLOSO.per)) : 0;
  let spitter = sp('spitter');
  let screamer = sp('screamer');
  let digger = sp('digger');
  let jumper = sp('jumper');
  if (ev?.size) {
    // estampida: una horda más chica, toda de velocistas y toros
    const total = Math.round((normalTotal + sprinter + fat + bull) * ev.size);
    bull = Math.max(few(2), Math.round(total * (ev.bulls ?? 0)));
    sprinter = total - bull;
    normal = swat = fat = heavy = rock = demon = spitter = screamer = digger = jumper = coloso = 0;
  }
  normal -= heavy;
  return {
    normal,
    swat,
    sprinter,
    fat,
    heavy,
    bull,
    rock,
    demon,
    spitter,
    screamer,
    digger,
    jumper,
    coloso,
    total: normal + swat + sprinter + fat + heavy + bull + rock + demon + spitter + screamer + digger + jumper + coloso,
  };
}

export class Director {
  declare wave: number;
  declare state: string;
  declare timer: number;
  declare queue: string[];
  declare spawnT: number;
  declare waveSize: number;
  /** partida de grupo en línea (lo pone el servidor): menos zombis y más duros */
  declare coop?: boolean;
  /** multiplicador de zombis en línea (NET.crowd) */
  declare crowd?: number;
  declare waveT: number;
  declare straggleT: number;
  /** ronda especial en curso (una clave de EVENTS.types) o '' */
  declare event: string;
  /** false: sin rondas especiales (pruebas) */
  declare events: boolean;
  /** las últimas rondas especiales, para no repetir tipo (ver EVENTS.gap) */
  declare recent: string[];
  /** la oleada anterior fue especial: esta no puede serlo */
  declare lastEvent: string;
  constructor() {
    this.wave = 0;
    this.state = 'break';
    this.timer = 3;
    this.queue = [];
    this.spawnT = 0;
    this.waveSize = 0;
    this.event = '';
    this.events = true;
    this.recent = [];
    this.lastEvent = '';
  }

  /** Datos de la ronda especial en curso, o null. */
  get eventDef(): EventDef | null {
    return (this.event && EVENTS.types[this.event]) || null;
  }

  // ¿Será especial la oleada w? Nunca dos seguidas ni un tipo de las últimas EVENTS.gap.
  rollEvent(w: number) {
    const last = this.lastEvent;
    this.lastEvent = '';
    if (!this.events || w < EVENTS.from || last || Math.random() >= EVENTS.chance) return '';
    const pool = EVENT_ORDER.filter((id) => !this.recent.includes(id));
    const id = pool[randInt(0, pool.length - 1)];
    this.recent.push(id);
    if (this.recent.length > EVENTS.gap) this.recent.shift();
    this.lastEvent = id;
    return id;
  }

  get hpMult() {
    return this.hpAt(this.wave);
  }
  get speedMult() {
    return this.speedAt(this.wave) * (this.eventDef?.speed ?? 1);
  }
  /** Vida de los zombis de la oleada w (en grupo: 1,4 veces, pero la mitad de zombis; ver startWave). */
  hpAt(w: number) {
    return WAVES.hp * (1 + Math.max(0, w - (WAVES.hardFrom - 1)) * WAVES.hpStep) * (this.coop ? 1.4 : 1);
  }
  /** Velocidad de los zombis de la oleada w (sin ronda especial). */
  speedAt(w: number) {
    return WAVES.speed * (1 + Math.min(WAVES.speedMax, Math.max(0, w - (WAVES.hardFrom - 1)) * WAVES.speedUp));
  }

  /** Cuántos zombis de cada tipo traería la oleada w con la escala de esta partida (sin ronda especial). */
  composition(w: number): WaveCounts {
    const boss = bossFor(w);
    const c = waveCounts(w, (this.coop ? this.crowd || 0.5 : 1) * WAVES.count * (boss ? BOSS.support : 1), null);
    return boss ? { ...c, boss: 1, total: c.total + 1 } : c;
  }

  startWave(game: GameHost) {
    this.wave++;
    const w = this.wave;
    // en grupo: la mitad de zombis que en solitario (eran demasiados)
    // en línea: crowd crece con el número de jugadores (ver NET.crowd)
    const m = (this.coop ? this.crowd || 0.5 : 1) * WAVES.count;
    // cada BOSS.every oleadas llega un jefe: con menos horda y nunca en una ronda especial
    const boss = bossFor(w);
    this.event = boss ? '' : this.rollEvent(w);
    const ev = this.eventDef;
    const {
      normal: normals,
      swat: swats,
      sprinter: sprinters,
      fat: fats,
      heavy: heavies,
      bull: bulls,
      rock: rocks,
      demon: demons,
      coloso: colosos,
      ...specials
    } = waveCounts(w, boss ? m * BOSS.support : m, ev);
    const q: string[] = [];
    for (let i = 0; i < normals; i++) q.push('normal');
    for (let i = 0; i < heavies; i++) q.splice(randInt(0, q.length), 0, 'heavy');
    for (let i = 0; i < sprinters; i++) q.splice(randInt(Math.floor(q.length * 0.1), q.length), 0, 'sprinter');
    for (let i = 0; i < swats; i++) q.splice(randInt(0, q.length), 0, 'swat');
    for (let i = 0; i < fats; i++) q.splice(randInt(Math.floor(q.length * 0.2), q.length), 0, 'fat');
    for (let i = 0; i < bulls; i++) q.splice(randInt(Math.floor(q.length * 0.15), q.length), 0, 'bull');
    for (let i = 0; i < rocks; i++) q.splice(randInt(Math.floor(q.length * 0.1), q.length), 0, 'rock');
    for (let i = 0; i < demons; i++) q.splice(randInt(Math.floor(q.length * 0.1), q.length), 0, 'demon');
    // los de habilidades, repartidos desde el primer décimo de la oleada
    for (const k of SPECIAL_ORDER)
      for (let i = 0; i < specials[k]; i++) q.splice(randInt(Math.floor(q.length * 0.1), q.length), 0, k);
    // los colosos van al frente (los demás caminan detrás de ellos)
    for (let i = 0; i < colosos; i++) q.unshift('coloso');
    // el jefe sale en la primera ráfaga
    if (boss) q.unshift(boss);
    this.queue = q;
    this.waveSize = q.length;
    this.waveT = 0;
    this.spawnT = 0.3;
    this.state = 'active';
    this.straggleT = 0;
    const bd = boss ? (BOSSES as Record<string, { name: string; tip: string }>)[boss] : null;
    game.banner(
      bd
        ? `Oleada ${w} · ¡${bd.name}!${bossLoop(w) ? ` ×${BOSS.loop ** bossLoop(w)}` : ''}`
        : ev
          ? `Oleada ${w} · ${ev.name}`
          : `Oleada ${w}`,
      bd
        ? bd.tip
        : ev
          ? ev.desc
          : w === 3
            ? 'Llegan los toros: esquiva sus embestidas'
            : w === ROCK.from
              ? 'Llegan los rocosos: lo destrozan todo a su paso'
              : w === 11
                ? 'Llegan los super blindados'
                : heavies
                  ? 'Super blindados en la horda'
                  : w === 1
                    ? 'Calienta motores: llegan pocos'
                    : w === 2
                      ? 'Llegan los policías SWAT y los gordos'
                      : fats
                        ? 'Cuidado con los gordos'
                        : 'Sobrevive',
    );
    game.sfx.wave();
  }

  // Lo llama el botón INICIAR SIGUIENTE RONDA.
  nextRound(game: GameHost) {
    if (this.state !== 'waiting') return false;
    this.startWave(game);
    return true;
  }

  update(dt: number, game: GameHost) {
    // modo Huida: no hay oleadas, el reparto lo hace sim/escape.ts
    if (this.state === 'waiting' || this.state === 'escape') return;
    if (this.state === 'break') {
      this.timer -= dt;
      if (this.timer <= 0) this.startWave(game);
      return;
    }
    const alive = game.horde.list.length;
    // toda la cola sale en los primeros WAVES.spawnTime s: cada ráfaga pone al día lo que toca
    this.waveT = (this.waveT || 0) + dt;
    this.spawnT -= dt;
    if (this.queue.length && this.spawnT <= 0) {
      this.spawnT = WAVES.burst;
      const due =
        Math.ceil(this.waveSize * Math.min(1, this.waveT / WAVES.spawnTime)) - (this.waveSize - this.queue.length);
      const room = MAX_ALIVE - alive;
      if (due > 0 && room > 0) this.spawnGroup(game, Math.min(due, room));
    }
    // la ronda termina al eliminar al último zombi (el dorado no cuenta); la siguiente espera al jugador
    if (!this.queue.length && !game.horde.list.some((z) => z.type !== 'golden' && !z.dead)) {
      // el dorado que quede escapa con la oleada
      for (const z of game.horde.list) if (z.type === 'golden' && !z.dead) game.onGoldenExpired(z);
      // la ronda especial termina con la oleada (la niebla se va, vuelven las farolas)
      this.event = '';
      this.state = 'waiting';
      game.onWaveCleared();
      return;
    }
    this.herdStragglers(dt, game);
  }

  // Lo que ve cada jugador vivo: caja { x, y, hw, hh }. El de este equipo usa su cámara real;
  // los demás (servidor) mandan su media pantalla (vw, vh) y nunca se toma menos
  // que WAVES.view, por si aún no llegó o la mandan mal.
  views(game: GameHost): View[] {
    const [vw, vh] = WAVES.view;
    const out: View[] = [];
    if (game.targets) {
      for (const p of game.targets)
        if (p.alive) out.push({ x: p.x, y: p.y, hw: Math.max(vw, p.vw || 0), hh: Math.max(vh, p.vh || 0) });
      return out;
    }
    const cam = game.camera;
    const p = game.player;
    if (p && p.alive) out.push({ x: cam.x, y: cam.y, hw: cam.viewW / 2, hh: cam.viewH / 2 });
    if (!out.length && p) out.push({ x: cam.x, y: cam.y, hw: cam.viewW / 2, hh: cam.viewH / 2 });
    return out;
  }

  // ¿Algún jugador vería un círculo de radio r en (x, y)? (con margen por la cámara que sigue a la mira)
  seen(views: View[], x: number, y: number, r: number) {
    const m = r + 40;
    for (const v of views) if (Math.abs(x - v.x) < v.hw + m && Math.abs(y - v.y) < v.hh + m) return true;
    return false;
  }

  // Cuántos px le faltan a un círculo de radio r en (x, y) para entrar en la vista de alguien (0: ya se ve).
  outside(views: View[], x: number, y: number, r: number) {
    const m = r + 40;
    let best = Number.POSITIVE_INFINITY;
    for (const v of views) {
      const ox = Math.max(0, Math.abs(x - v.x) - v.hw - m);
      const oy = Math.max(0, Math.abs(y - v.y) - v.hh - m);
      best = Math.min(best, Math.hypot(ox, oy));
    }
    return best;
  }

  // ¿Hay ruta desde (x, y) hasta algún jugador? En el servidor cada jugador tiene su propio campo.
  canReach(game: GameHost, x: number, y: number) {
    const world = game.world;
    if (game.targets) {
      for (const p of game.targets) if (p.alive && p.field && world.reachable(x, y, p.field)) return true;
      return false;
    }
    return world.reachable(x, y);
  }

  // Durante toda la ronda: el zombi que nadie ve y quedó lejos de todos (WAVES.lost) o atascado
  // vuelve a salir por fuera del equipo (ver edgePoint), por un punto con ruta. Nunca a la vista.
  herdStragglers(dt: number, game: GameHost) {
    this.straggleT = (this.straggleT || 0) + dt;
    if (this.straggleT < WAVES.straggle) return;
    this.straggleT = 0;
    const views = this.views(game);
    if (!views.length) return;
    const lost = WAVES.lost * WAVES.lost;
    let moved = 0;
    for (const z of game.horde.list) {
      if (moved >= 60) break;
      if (z.dead || z.type === 'golden' || z.bs !== 'walk' || this.seen(views, z.x, z.y, z.r)) continue;
      let far = true;
      for (const v of views) if ((z.x - v.x) ** 2 + (z.y - v.y) ** 2 < lost) far = false;
      if (!far && z.stuck < 2) continue;
      for (let t = 0; t < 16; t++) {
        const c = this.edgePoint(game, rand(60, 160), views, t < 10);
        if (c.x < 80 || c.y < 80 || c.x > WORLD_SIZE - 80 || c.y > WORLD_SIZE - 80) continue;
        if (
          game.world.pointBlocked(c.x, c.y, z.r + 2) ||
          game.world.baseSpot(c.x, c.y) ||
          this.seen(views, c.x, c.y, z.r) ||
          !this.canReach(game, c.x, c.y)
        )
          continue;
        z.x = c.x;
        z.y = c.y;
        // salto, no paso: el choque con muros no cuenta desde donde estaba
        z.ox = undefined;
        z.oy = undefined;
        z.stuck = 0;
        z.anchor = -2;
        z.chkX = c.x;
        z.chkY = c.y;
        moved++;
        break;
      }
    }
  }

  // Punto al azar justo fuera de la caja que encierra las vistas de todo el equipo, por cualquier
  // lado: así nadie aparece entre dos jugadores separados. Con team = false (respaldo, cuando
  // esa orilla cae fuera del mapa) usa la vista de un solo jugador al azar.
  edgePoint(game: GameHost, margin: number, views: View[] = this.views(game), team = true): Vec {
    let v = views[randInt(0, views.length - 1)];
    if (!v) {
      const f = game.spawnFocus();
      v = { x: f.x, y: f.y, hw: WAVES.view[0], hh: WAVES.view[1] };
    } else if (team && views.length > 1) {
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const u of views) {
        x0 = Math.min(x0, u.x - u.hw);
        y0 = Math.min(y0, u.y - u.hh);
        x1 = Math.max(x1, u.x + u.hw);
        y1 = Math.max(y1, u.y + u.hh);
      }
      v = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, hw: (x1 - x0) / 2, hh: (y1 - y0) / 2 };
    }
    const hw = v.hw + margin;
    const hh = v.hh + margin;
    const per = 4 * (hw + hh);
    let t = rand(0, per);
    if (t < 2 * hw) return { x: v.x - hw + t, y: v.y - hh };
    t -= 2 * hw;
    if (t < 2 * hh) return { x: v.x + hw, y: v.y - hh + t };
    t -= 2 * hh;
    if (t < 2 * hw) return { x: v.x + hw - t, y: v.y + hh };
    t -= 2 * hw;
    return { x: v.x - hw, y: v.y + hh - t };
  }

  // Cada ráfaga (n zombis) se reparte en grupitos por las orillas, siempre fuera de la vista de todos.
  // Lo que no quepa sale en la siguiente ráfaga.
  spawnGroup(game: GameHost, n: number) {
    const world = game.world;
    const views = this.views(game);
    let left = Math.min(this.queue.length, n);
    let tries = 0;
    while (left > 0 && this.queue.length && tries < 40) {
      tries++;
      const c = this.edgePoint(game, rand(70, 180), views, tries <= 28);
      if (c.x < 80 || c.y < 80 || c.x > WORLD_SIZE - 80 || c.y > WORLD_SIZE - 80) continue;
      if (world.pointBlocked(c.x, c.y, 18) || world.baseSpot(c.x, c.y) || !this.canReach(game, c.x, c.y)) continue;
      const cluster = Math.min(left, randInt(2, 5));
      for (let i = 0; i < cluster && this.queue.length; i++) {
        const type = this.queue[0];
        const big = (ZOMBIES as Record<string, { radius: number; boss?: boolean }>)[type];
        const r =
          big?.boss || type === 'coloso'
            ? big.radius + 4
            : type === 'rock'
              ? 36
              : type === 'fat' || type === 'heavy' || type === 'bull' || type === 'demon'
                ? 24
                : type === 'sprinter'
                  ? 12
                  : 15;
        for (let t = 0; t < 6; t++) {
          const x = c.x + rand(-45, 45);
          const y = c.y + rand(-45, 45);
          if (
            world.pointBlocked(x, y, r + 2) ||
            world.baseSpot(x, y) ||
            !this.canReach(game, x, y) ||
            this.seen(views, x, y, r)
          )
            continue;
          this.spawnOne(game, type, x, y);
          this.queue.shift();
          left--;
          break;
        }
      }
    }
    if (left <= 0 || !this.queue.length) return;
    // si el jugador está encerrado por barricadas no hay ruta: aparecer igualmente, fuera de la base
    // (luego la asedian). Si la base es más grande que la vista, cada intento busca más lejos.
    for (let attempt = 0; attempt < 30 && left > 0 && this.queue.length; attempt++) {
      const c = this.edgePoint(game, rand(70, 180) + attempt * 45, views, attempt % 2 === 0);
      if (c.x < 80 || c.y < 80 || c.x > WORLD_SIZE - 80 || c.y > WORLD_SIZE - 80) continue;
      if (world.pointBlocked(c.x, c.y, 26) || world.baseSpot(c.x, c.y) || this.seen(views, c.x, c.y, 26)) continue;
      const type = this.queue.shift();
      if (!type) break;
      this.spawnOne(game, type, c.x, c.y);
      left--;
    }
  }

  // Un zombi de la cola: los de oleada con la vida y velocidad de la ronda; el jefe con la suya.
  spawnOne(game: GameHost, type: string, x: number, y: number) {
    if ((ZOMBIES as Record<string, { boss?: boolean }>)[type]?.boss) spawnBoss(game, type, x, y, bossLoop(this.wave));
    else game.horde.spawn(type, x, y, this.hpMult, this.speedMult);
  }
}
