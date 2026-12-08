// Starfruit Derby — an original floodlit 5-a-side soccer game.
// Azure Comets (you) vs Crimson Foxes (AI). Canvas 2D, no assets, no network.
// Match simulation, AI, input and drawing live here; shared constants are in
// config.js and every synthesised sound is in sound.js.
import { W, H, PITCH, GOAL_H, TEAMS, FORMATION, AD_BOARDS, clamp, dist, lerp } from './config.js';
import { createSound } from './sound.js';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const $ = (id) => document.getElementById(id);
const sfx = createSound();

// Deterministic seed for screenshot scenes; live play reseeds from the clock.
const params = new URLSearchParams(location.search);
let seed = Number(params.get('seed') || 7);
function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }

let state = 'menu'; // menu | playing | goal | paused | ended
let players = [];
let ball = { x: W / 2, y: H / 2, vx: 0, vy: 0, owner: null, lastTouch: 0, spin: 0, trail: [] };
let score = [0, 0], shots = [0, 0], possession = [0, 0];
let clockSec = 0, matchSec = 120, half = 1, attackDir = [1, -1]; // team0 attacks right first
let selected = null, charge = 0, charging = false, stamina = 1;
let bannerTimer = 0, goalTimer = 0, confetti = [], difficulty = 1;
let momentum = 0; // -1 Foxes on top .. +1 Comets on top, shown as a live meter
let mouse = { x: W * 0.75, y: H / 2, down: false };
let commentary = '';
const keys = new Set();

function homePos(team, slot) {
  const dir = attackDir[team];
  const ownGoalX = dir === 1 ? PITCH.x : PITCH.x + PITCH.w;
  return {
    x: ownGoalX + dir * slot.x * PITCH.w,
    y: PITCH.y + slot.y * PITCH.h,
  };
}

function makePlayers() {
  players = [];
  for (let team = 0; team < 2; team++) {
    FORMATION.forEach((slot, i) => {
      const p = homePos(team, slot);
      players.push({
        team, slot, i, x: p.x, y: p.y, vx: 0, vy: 0, face: attackDir[team],
        speed: slot.role === 'GK' ? 235 : 252 + (i % 3) * 14,
        cooldown: 0, kickAnim: 0, runPhase: rnd() * 6.28, dive: 0,
        runTarget: null, runTimer: 0, // one-two / through-ball run into space
      });
    });
  }
  selected = players.find((p) => p.team === 0 && p.slot.role === 'FW');
}

function kickoff(concededTeam) {
  makePlayers();
  ball = { x: W / 2, y: PITCH.y + PITCH.h / 2, vx: 0, vy: 0, owner: null, lastTouch: concededTeam, spin: 0, trail: [] };
  const taker = players.find((p) => p.team === concededTeam && p.slot.role === 'FW');
  taker.x = W / 2 - attackDir[concededTeam] * 26;
  taker.y = ball.y;
  if (concededTeam === 0) selected = taker;
  charge = 0; charging = false;
}

function resetMatch() {
  score = [0, 0]; shots = [0, 0]; possession = [0, 0];
  clockSec = 0; half = 1; attackDir = [1, -1]; stamina = 1; confetti = []; momentum = 0;
  kickoff(0);
  syncHud();
}

function showBanner(text, seconds = 1.6) {
  const el = $('banner');
  el.textContent = text;
  el.hidden = false;
  bannerTimer = seconds;
}

function syncHud() {
  $('homeScore').textContent = score[0];
  $('awayScore').textContent = score[1];
  const matchMinute = Math.min(90, Math.floor((clockSec / matchSec) * 90));
  const matchSecond = Math.floor((((clockSec / matchSec) * 90) % 1) * 60);
  $('clock').textContent = `${String(matchMinute).padStart(2, '0')}:${String(matchSecond).padStart(2, '0')}`;
  $('halfLabel').textContent = state === 'ended' ? 'FULL TIME' : half === 1 ? '1ST HALF' : '2ND HALF';
  const total = possession[0] + possession[1];
  const pct = total ? Math.round((possession[0] / total) * 100) : 50;
  $('stats').textContent = `Shots ${shots[0]}–${shots[1]} · Possession ${pct}%`;
}

// ---------- input ----------
addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
  if (k === 'p' && (state === 'playing' || state === 'paused')) togglePause();
  if (k === 'm') toggleSound();
  if (state !== 'playing') return;
  if ((k === 'j' || k === ' ') && !keys.has(k)) {
    if (e.shiftKey && k === 'j') doThroughBall(); else doPass();
  }
  if (k === 'u' && !keys.has(k)) doThroughBall();
  if (k === 'k' && !keys.has(k) && ball.owner === selected) { charging = true; charge = 0; }
  if (k === 'l' && !keys.has(k)) doTackleOrSwitch();
  keys.add(k);
});
addEventListener('keyup', (e) => {
  const k = e.key.toLowerCase();
  keys.delete(k);
  if (k === 'k' && charging) { charging = false; doShoot(charge); charge = 0; }
});
canvas.addEventListener('pointermove', (e) => {
  const r = canvas.getBoundingClientRect();
  mouse.x = ((e.clientX - r.left) / r.width) * W;
  mouse.y = ((e.clientY - r.top) / r.height) * H;
});
canvas.addEventListener('pointerdown', (e) => {
  mouse.down = true;
  if (state === 'playing' && ball.owner === selected) doPass(mouse);
});
addEventListener('pointerup', () => { mouse.down = false; });

function togglePause() {
  state = state === 'paused' ? 'playing' : 'paused';
  showBanner(state === 'paused' ? '⏸ PAUSED' : '▶ PLAY', 0.9);
}
function toggleSound() {
  $('soundBtn').textContent = sfx.toggle() ? '🔊 Sound on' : '🔇 Sound off';
}

// Live commentary line in the footer: the last big moment, with its minute.
function commentate(text) {
  const minute = Math.min(90, Math.floor((clockSec / matchSec) * 90));
  commentary = `${minute}' ${text}`;
  $('hint').textContent = `🎙 ${commentary}`;
}
$('soundBtn').addEventListener('click', toggleSound);

function startMatch() {
  difficulty = Number($('difficulty').value);
  matchSec = Number($('length').value);
  seed = (Date.now() % 2147483647) || 7;
  resetMatch();
  $('menu').hidden = true;
  $('endCard').hidden = true;
  state = 'playing';
  showBanner('⚽ KICK OFF!', 1.2);
  commentate('We are under way at the Starfruit Bowl!');
  sfx.whistle(1);
}
$('kickoff').addEventListener('click', startMatch);
$('again').addEventListener('click', startMatch);

// ---------- actions ----------
function kickBall(from, tx, ty, power, lift = 0) {
  const dx = tx - ball.x, dy = ty - ball.y;
  const d = Math.hypot(dx, dy) || 1;
  ball.vx = (dx / d) * power;
  ball.vy = (dy / d) * power;
  ball.owner = null;
  ball.lastTouch = from.team;
  ball.spin = lift;
  from.kickAnim = 0.28;
  from.cooldown = 0.35;
}

function doPass(targetPoint = null) {
  const p = selected;
  if (!p || ball.owner !== p) return;
  const mates = players.filter((q) => q.team === 0 && q !== p && q.slot.role !== 'GK');
  let target;
  if (targetPoint) {
    target = mates.reduce((best, q) => (dist(q, targetPoint) < dist(best, targetPoint) ? q : best), mates[0]);
  } else {
    // Prefer the teammate best aligned with movement / facing, slightly ahead.
    const aim = moveVector();
    const ax = aim.x || p.face, ay = aim.y;
    target = mates.reduce((best, q) => {
      const scoreQ = ((q.x - p.x) * ax + (q.y - p.y) * ay) - dist(p, q) * 0.25;
      const scoreB = ((best.x - p.x) * ax + (best.y - p.y) * ay) - dist(p, best) * 0.25;
      return scoreQ > scoreB ? q : best;
    }, mates[0]);
  }
  const lead = 0.32;
  const tx = target.x + target.vx * lead, ty = target.y + target.vy * lead;
  kickBall(p, tx, ty, clamp(dist(p, target) * 2.4, 330, 620));
  startOneTwoRun(p); // passer spins into space for the return ball
  selected = target;
  sfx.pass();
}

// One-two: after passing, sprint beyond your marker so the return is on.
function startOneTwoRun(p) {
  const dir = attackDir[p.team];
  p.runTarget = {
    x: clamp(p.x + dir * 210, PITCH.x + 40, PITCH.x + PITCH.w - 40),
    y: clamp(p.y + (p.y < H / 2 ? 90 : -90), PITCH.y + 50, PITCH.y + PITCH.h - 50),
  };
  p.runTimer = 1.7;
}

// Through ball (U / Shift+J): slide it into space for the furthest runner.
function doThroughBall() {
  const p = selected;
  if (!p || ball.owner !== p) return;
  const dir = attackDir[0];
  const mates = players.filter((q) => q.team === 0 && q !== p && q.slot.role !== 'GK');
  const runner = mates.reduce((best, q) =>
    ((q.x - p.x) * dir > (best.x - p.x) * dir ? q : best), mates[0]);
  const space = {
    x: clamp(runner.x + dir * 190, PITCH.x + 50, PITCH.x + PITCH.w - 50),
    y: clamp(runner.y + (runner.y < H / 2 ? 70 : -70), PITCH.y + 56, PITCH.y + PITCH.h - 56),
  };
  runner.runTarget = space;
  runner.runTimer = 2.0;
  kickBall(p, space.x, space.y, clamp(dist(p, space) * 2.7, 430, 760));
  startOneTwoRun(p);
  selected = runner;
  momentum = clamp(momentum + 0.18, -1, 1);
  commentate(`Through ball! No.${runner.slot.num} is in behind!`);
  sfx.pass();
}

function doShoot(power01) {
  const p = selected;
  if (!p || ball.owner !== p) return;
  const goalX = attackDir[0] === 1 ? PITCH.x + PITCH.w : PITCH.x;
  const goalY = PITCH.y + PITCH.h / 2;
  // Aim with the mouse when it points at the attacking half, else pick a corner.
  let tx = goalX, ty = goalY + (mouse.y < goalY ? -GOAL_H * 0.34 : GOAL_H * 0.34);
  if (Math.sign(mouse.x - p.x) === attackDir[0] && Math.abs(mouse.x - goalX) < 260) {
    tx = goalX; ty = clamp(mouse.y, goalY - GOAL_H / 2 + 8, goalY + GOAL_H / 2 - 8);
  }
  const power = 560 + power01 * 620;
  const wobble = power01 > 0.86 ? (rnd() - 0.5) * 90 : (rnd() - 0.5) * 22;
  kickBall(p, tx, ty + wobble, power, power01);
  shots[0]++;
  momentum = clamp(momentum + 0.22, -1, 1);
  sfx.kick();
  syncHud();
}

function doTackleOrSwitch() {
  if (ball.owner && ball.owner.team === 1) {
    const carrier = ball.owner;
    const tackler = players.filter((p) => p.team === 0 && p.slot.role !== 'GK')
      .reduce((best, p) => (dist(p, carrier) < dist(best, carrier) ? p : best));
    selected = tackler;
    if (dist(tackler, carrier) < 52 && tackler.cooldown <= 0) {
      tackler.cooldown = 0.8;
      tackler.kickAnim = 0.3;
      sfx.tackle();
      if (rnd() < 0.72) {
        ball.owner = tackler;
        ball.lastTouch = 0;
        carrier.cooldown = 0.7;
        showBanner('💪 WON IT BACK!', 0.8);
        commentate('Comets win it back in midfield!');
      } else {
        // Poke it loose.
        kickBall(tackler, ball.x + (rnd() - 0.5) * 220, ball.y + (rnd() - 0.5) * 220, 300);
      }
    }
  } else if (!ball.owner || ball.owner.team === 0) {
    // Switch to the outfield player nearest the ball (not the carrier).
    const pool = players.filter((p) => p.team === 0 && p.slot.role !== 'GK' && p !== ball.owner);
    selected = pool.reduce((best, p) => (dist(p, ball) < dist(best, ball) ? p : best), pool[0]);
  }
}

function moveVector() {
  let x = 0, y = 0;
  if (keys.has('a') || keys.has('arrowleft')) x -= 1;
  if (keys.has('d') || keys.has('arrowright')) x += 1;
  if (keys.has('w') || keys.has('arrowup')) y -= 1;
  if (keys.has('s') || keys.has('arrowdown')) y += 1;
  const d = Math.hypot(x, y);
  return d ? { x: x / d, y: y / d } : { x: 0, y: 0 };
}

// ---------- AI ----------
function aiTarget(p, dt) {
  const dir = attackDir[p.team];
  // One-two / through-ball run: attack the space, ignore formation.
  if (p.runTimer > 0 && p.runTarget && ball.owner !== p) return p.runTarget;
  const home = homePos(p.team, p.slot);
  const ballShiftX = (ball.x - W / 2) * 0.34;
  const ballShiftY = (ball.y - (PITCH.y + PITCH.h / 2)) * 0.16;

  if (p.slot.role === 'GK') {
    const goalX = dir === 1 ? PITCH.x : PITCH.x + PITCH.w;
    const danger = Math.abs(ball.x - goalX) < 300;
    return {
      x: goalX + dir * (danger ? 58 : 34),
      y: clamp(lerp(PITCH.y + PITCH.h / 2, ball.y, danger ? 0.72 : 0.42),
        PITCH.y + PITCH.h / 2 - GOAL_H / 2 - 26, PITCH.y + PITCH.h / 2 + GOAL_H / 2 + 26),
    };
  }

  if (ball.owner === p) {
    // Dribble toward goal, veering away from the nearest opponent.
    const goalX = dir === 1 ? PITCH.x + PITCH.w : PITCH.x;
    const goalY = PITCH.y + PITCH.h / 2;
    const foe = nearestFoe(p);
    let tx = goalX, ty = goalY + Math.sin(clockSec * 1.7 + p.i) * 90;
    if (foe && dist(p, foe) < 120) ty += (p.y < foe.y ? -1 : 1) * 130;
    return { x: tx, y: ty };
  }

  const mates = players.filter((q) => q.team === p.team && q.slot.role !== 'GK');
  const presser = mates.reduce((best, q) => (dist(q, ball) < dist(best, ball) ? q : best), mates[0]);
  const second = mates.filter((q) => q !== presser)
    .reduce((best, q) => (dist(q, ball) < dist(best, ball) ? q : best), mates[0]);

  if (!ball.owner && dist(p, ball) < 260 && (p === presser || p.team === 1)) return { x: ball.x, y: ball.y };
  if (ball.owner && ball.owner.team !== p.team && p === presser) return { x: ball.owner.x, y: ball.owner.y };
  if (ball.owner && ball.owner.team !== p.team && p === second) {
    return { x: (ball.x + home.x) / 2, y: (ball.y + home.y) / 2 };
  }
  // Support: formation shifted with play; forwards make runs when we have it.
  let tx = home.x + ballShiftX, ty = home.y + ballShiftY;
  if (ball.owner && ball.owner.team === p.team && p.slot.role === 'FW') {
    tx += dir * 150; ty += Math.sin(clockSec * 1.3 + p.i * 2) * 70;
  }
  return { x: clamp(tx, PITCH.x + 24, PITCH.x + PITCH.w - 24), y: clamp(ty, PITCH.y + 24, PITCH.y + PITCH.h - 24) };
}

function nearestFoe(p) {
  const foes = players.filter((q) => q.team !== p.team && q.slot.role !== 'GK');
  return foes.reduce((best, q) => (dist(p, q) < dist(p, best) ? q : best), foes[0]);
}

function aiDecide(p, dt) {
  if (ball.owner !== p || p.cooldown > 0) return;
  const dir = attackDir[p.team];
  const goalX = dir === 1 ? PITCH.x + PITCH.w : PITCH.x;
  const goalY = PITCH.y + PITCH.h / 2;
  const toGoal = Math.hypot(goalX - p.x, goalY - p.y);
  const foe = nearestFoe(p);
  const pressured = foe && dist(p, foe) < 86;

  if (p.slot.role === 'GK') {
    const mate = players.filter((q) => q.team === p.team && q.slot.role === 'MF')[0];
    kickBall(p, mate.x, mate.y, 560);
    if (p.team === 0) selected = mate;
    sfx.pass();
    return;
  }
  if (toGoal < 305 && rnd() < dt * (pressured ? 1.1 : 0.55)) {
    const corner = goalY + (rnd() < 0.5 ? -1 : 1) * GOAL_H * (0.22 + rnd() * 0.2);
    kickBall(p, goalX, corner + (rnd() - 0.5) * 34, 760 + rnd() * 260, 0.6);
    p.cooldown = 1.4;
    shots[p.team]++;
    sfx.kick();
    syncHud();
    return;
  }
  if (pressured && rnd() < dt * 2.4) {
    const mates = players.filter((q) => q.team === p.team && q !== p && q.slot.role !== 'GK');
    const open = mates.reduce((best, q) => {
      const room = dist(q, nearestFoe(q));
      return room > dist(best, nearestFoe(best)) ? q : best;
    }, mates[0]);
    kickBall(p, open.x + open.vx * 0.3, open.y + open.vy * 0.3, clamp(dist(p, open) * 2.4, 340, 600));
    if (p.team === 0) selected = open;
    sfx.pass();
    return;
  }
}

// Foxes hunt your carrier: called for every Fox who does not hold the ball.
function foxTackle(p) {
  if (p.team !== 1 || p.slot.role === 'GK') return;
  if (!ball.owner || ball.owner.team !== 0 || p.cooldown > 0) return;
  if (dist(p, ball.owner) >= 46) return;
  p.cooldown = 1.15 / difficulty;
  p.kickAnim = 0.3;
  if (rnd() < 0.40 * difficulty) {
    ball.owner = p;
    ball.lastTouch = 1;
    charging = false; charge = 0;
    sfx.tackle();
    showBanner('🦊 FOXES STEAL IT!', 0.8);
    commentate('Foxes steal it — Comets must regroup!');
  }
}

// ---------- simulation ----------
function step(dt) {
  if (bannerTimer > 0) { bannerTimer -= dt; if (bannerTimer <= 0) $('banner').hidden = true; }
  updateConfetti(dt);
  if (state === 'goal') {
    goalTimer -= dt;
    if (goalTimer <= 0) { state = 'playing'; kickoff(lastConceded); }
    return;
  }
  if (state !== 'playing') return;

  clockSec += dt;
  if (half === 1 && clockSec >= matchSec / 2) {
    half = 2; attackDir = [-1, 1];
    showBanner('⏱ HALF TIME — SIDES SWITCHED', 2);
    commentate(`Half time: Comets ${score[0]}–${score[1]} Foxes. Sides switched.`);
    sfx.whistle(2);
    kickoff(1);
  }
  if (clockSec >= matchSec) return endMatch();
  if (ball.owner) possession[ball.owner.team] += dt;
  momentum *= Math.pow(0.55, dt); // pressure fades unless you keep attacking
  if (ball.owner) momentum = clamp(momentum + (ball.owner.team === 0 ? 0.05 : -0.05) * dt, -1, 1);
  if (charging) charge = clamp(charge + dt * 1.15, 0, 1);

  const sprinting = (keys.has('shift')) && stamina > 0.02;
  stamina = clamp(stamina + (sprinting && (moveVector().x || moveVector().y) ? -dt * 0.32 : dt * 0.16), 0, 1);

  for (const p of players) {
    p.cooldown = Math.max(0, p.cooldown - dt);
    p.kickAnim = Math.max(0, p.kickAnim - dt);
    p.dive = Math.max(0, (p.dive || 0) - dt);
    p.runTimer = Math.max(0, (p.runTimer || 0) - dt);
    let tx, ty, speedMul = 1;
    if (p === selected) {
      const mv = moveVector();
      tx = p.x + mv.x * 100; ty = p.y + mv.y * 100;
      speedMul = sprinting ? 1.42 : 1;
      if (!mv.x && !mv.y) { p.vx *= 0.7; p.vy *= 0.7; }
    } else {
      const t = aiTarget(p, dt);
      tx = t.x; ty = t.y;
      speedMul = p.team === 1 ? difficulty : 0.97;
      if (p.runTimer > 0) speedMul *= 1.38; // bursting into space
      if (ball.owner === p) speedMul *= 0.92;
    }
    const dx = tx - p.x, dy = ty - p.y, d = Math.hypot(dx, dy);
    const arrive = clamp(d / 46, 0, 1);
    const sp = p.speed * speedMul * arrive;
    if (d > 2) {
      p.vx = (dx / d) * sp; p.vy = (dy / d) * sp;
      if (Math.abs(dx) > 4) p.face = Math.sign(dx);
    } else { p.vx *= 0.6; p.vy *= 0.6; }
    p.x = clamp(p.x + p.vx * dt, PITCH.x - 34, PITCH.x + PITCH.w + 34);
    p.y = clamp(p.y + p.vy * dt, PITCH.y - 20, PITCH.y + PITCH.h + 20);
    p.runPhase += Math.hypot(p.vx, p.vy) * dt * 0.055;
    if (p !== selected) { aiDecide(p, dt); foxTackle(p); }
    // Your goalkeeper distributes on his own so play never stalls.
    if (ball.owner && ball.owner.team === 0 && ball.owner.slot.role === 'GK') aiDecide(ball.owner, dt);
  }
  // Gentle separation so players do not stack.
  for (let i = 0; i < players.length; i++) for (let j = i + 1; j < players.length; j++) {
    const a = players[i], b = players[j];
    const d = dist(a, b);
    if (d > 0 && d < 30) {
      const push = (30 - d) / 2, ux = (b.x - a.x) / d, uy = (b.y - a.y) / d;
      a.x -= ux * push; a.y -= uy * push; b.x += ux * push; b.y += uy * push;
    }
  }

  stepBall(dt);
  syncHud();
}

let lastConceded = 0;
function stepBall(dt) {
  if (ball.owner) {
    const o = ball.owner;
    const ahead = 24;
    const tx = o.x + (o.vx ? o.vx / (Math.hypot(o.vx, o.vy) || 1) : o.face) * ahead;
    const ty = o.y + (o.vy ? o.vy / (Math.hypot(o.vx, o.vy) || 1) : 0) * ahead + 8;
    ball.x = lerp(ball.x, tx, clamp(dt * 14, 0, 1));
    ball.y = lerp(ball.y, ty, clamp(dt * 14, 0, 1));
    ball.vx = o.vx; ball.vy = o.vy;
  } else {
    ball.x += ball.vx * dt;
    ball.y += ball.vy * dt;
    const friction = Math.pow(0.32, dt); // rolling resistance
    ball.vx *= friction; ball.vy *= friction;
    ball.spin *= Math.pow(0.4, dt);
    // Pick up a loose ball.
    const speed = Math.hypot(ball.vx, ball.vy);
    for (const p of players) {
      if (p.cooldown > 0.12) continue;
      const reach = p.slot.role === 'GK' ? 34 : 27;
      if (dist(p, ball) < reach) {
        if (p.slot.role === 'GK' && speed > 520 && rnd() < 0.45) {
          // Parried away!
          ball.vx = attackDir[p.team] * (260 + rnd() * 200);
          ball.vy = (rnd() - 0.5) * 520;
          ball.lastTouch = p.team; p.dive = 0.5; sfx.post();
          momentum = clamp(momentum + (p.team === 0 ? 0.3 : -0.3), -1, 1);
          showBanner('🧤 SAVED!', 0.9);
          sfx.save();
          commentate(`What a save by the ${TEAMS[p.team].short} keeper!`);
        } else {
          ball.owner = p; ball.lastTouch = p.team; ball.vx = 0; ball.vy = 0;
          if (p.team === 0 && p.slot.role !== 'GK') selected = p;
          if (p.slot.role === 'GK') p.cooldown = Math.max(p.cooldown, 0.55);
        }
        break;
      }
    }
  }
  ball.trail.push({ x: ball.x, y: ball.y });
  if (ball.trail.length > 14) ball.trail.shift();

  const midY = PITCH.y + PITCH.h / 2;
  const inMouth = Math.abs(ball.y - midY) < GOAL_H / 2;
  // Goals
  if (ball.x < PITCH.x - 16 && inMouth) return onGoal(attackDir[0] === 1 ? 1 : 0);
  if (ball.x > PITCH.x + PITCH.w + 16 && inMouth) return onGoal(attackDir[0] === 1 ? 0 : 1);
  // Posts
  for (const gx of [PITCH.x, PITCH.x + PITCH.w]) for (const gy of [midY - GOAL_H / 2, midY + GOAL_H / 2]) {
    if (Math.hypot(ball.x - gx, ball.y - gy) < 13 && Math.hypot(ball.vx, ball.vy) > 180) {
      ball.vx *= -0.62; ball.vy += (ball.y < gy ? -1 : 1) * 130; sfx.post();
      showBanner('🥅 OFF THE POST!', 0.9);
      commentate('Off the post! So close.');
    }
  }
  // Out of bounds: throw-in / corner / goal kick, kept brisk.
  if (ball.y < PITCH.y - 8 || ball.y > PITCH.y + PITCH.h + 8) {
    return restart(ball.lastTouch === 0 ? 1 : 0, clamp(ball.x, PITCH.x + 60, PITCH.x + PITCH.w - 60),
      ball.y < PITCH.y ? PITCH.y + 26 : PITCH.y + PITCH.h - 26, 'THROW-IN');
  }
  if (ball.x < PITCH.x - 10 || ball.x > PITCH.x + PITCH.w + 10) {
    const leftSide = ball.x < PITCH.x;
    const defendingTeam = (attackDir[0] === 1) === leftSide ? 0 : 1;
    if (ball.lastTouch === defendingTeam) {
      const atk = 1 - defendingTeam;
      return restart(atk, leftSide ? PITCH.x + 42 : PITCH.x + PITCH.w - 42,
        ball.y < midY ? PITCH.y + 42 : PITCH.y + PITCH.h - 42, '🚩 CORNER!');
    }
    const gk = players.find((p) => p.team === defendingTeam && p.slot.role === 'GK');
    ball.owner = gk; ball.vx = 0; ball.vy = 0; gk.cooldown = 0.7;
    ball.x = gk.x + attackDir[defendingTeam] * 26; ball.y = gk.y;
    showBanner('GOAL KICK', 0.9);
    commentate(`Goal kick — ${TEAMS[defendingTeam].short} keeper to restart.`);
  }
}

function restart(team, x, y, label) {
  const taker = players.filter((p) => p.team === team && p.slot.role !== 'GK')
    .reduce((best, p) => (dist(p, { x, y }) < dist(best, { x, y }) ? p : best));
  taker.x = x - attackDir[team] * 24; taker.y = y;
  ball.x = x; ball.y = y; ball.vx = 0; ball.vy = 0;
  ball.owner = taker; ball.lastTouch = team; taker.cooldown = 0.45;
  if (team === 0) selected = taker;
  showBanner(label, 0.9);
  commentate(`${label.replace(/[^A-Z -]/g, '').trim()} to the ${TEAMS[team].name}.`);
  sfx.whistle(1);
}

function onGoal(team) {
  score[team]++;
  momentum = team === 0 ? 1 : -1;
  lastConceded = 1 - team;
  state = 'goal';
  goalTimer = 2.6;
  ball.owner = null; ball.vx *= 0.25; ball.vy *= 0.25;
  showBanner(team === 0 ? '⚽ GOAL! COMETS!' : '🦊 GOAL — FOXES', 2.4);
  commentate(team === 0 ? 'GOAL! The Comets strike — the away end erupts!' : 'Goal for the Foxes. Comets to respond.');
  sfx.goal(); sfx.whistle(1);
  for (let i = 0; i < 130; i++) {
    confetti.push({
      x: ball.x, y: ball.y, vx: (rnd() - 0.5) * 520, vy: -rnd() * 420 - 60,
      life: 1.6 + rnd(), hue: [45, 199, 350, 140][i % 4], size: 4 + rnd() * 6, rot: rnd() * 6.28,
    });
  }
  syncHud();
}

function endMatch() {
  state = 'ended';
  sfx.whistle(3);
  const title = score[0] > score[1] ? '🏆 Comets win the Derby!'
    : score[0] < score[1] ? '🦊 Foxes take it…' : '🤝 Honours even';
  $('endTitle').textContent = title;
  $('endScore').textContent = `${score[0]} — ${score[1]}`;
  const total = possession[0] + possession[1];
  const pct = total ? Math.round((possession[0] / total) * 100) : 50;
  $('endStats').textContent = `Shots ${shots[0]}–${shots[1]} · Possession ${pct}% · ${TEAMS[0].name} vs ${TEAMS[1].name}`;
  $('endCard').hidden = false;
  syncHud();
}

function updateConfetti(dt) {
  for (const c of confetti) {
    c.life -= dt; c.x += c.vx * dt; c.y += c.vy * dt; c.vy += 620 * dt; c.rot += dt * 7;
  }
  confetti = confetti.filter((c) => c.life > 0);
}

// ---------- drawing ----------
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawPitch() {
  // Tiered stands: stepped bands, stair aisles, then the crowd on top.
  ctx.fillStyle = '#0a1c30'; ctx.fillRect(0, 0, W, H);
  for (let tier = 0; tier < 3; tier++) {
    ctx.fillStyle = ['#102a44', '#0d243c', '#0a1e33'][tier];
    ctx.fillRect(0, tier * 24, W, 24);
    ctx.fillRect(0, H - 72 + tier * 24, W, 24);
  }
  ctx.fillStyle = 'rgba(148,197,255,0.20)';
  for (let x = 120; x < W; x += 240) { ctx.fillRect(x, 0, 14, 72); ctx.fillRect(x, H - 72, 14, 72); }
  // Floodlight pylons washing the corners.
  for (const [fx, fy] of [[26, 26], [W - 26, 26], [26, H - 26], [W - 26, H - 26]]) {
    const beam = ctx.createRadialGradient(fx, fy, 4, fx, fy, 300);
    beam.addColorStop(0, 'rgba(255,244,190,0.34)'); beam.addColorStop(1, 'rgba(255,244,190,0)');
    ctx.fillStyle = beam; ctx.beginPath(); ctx.arc(fx, fy, 300, 0, 6.29); ctx.fill();
    ctx.fillStyle = '#fef9c3';
    for (let i = 0; i < 4; i++) ctx.fillRect(fx - 12 + i * 7, fy - 4, 5, 8);
  }
  const crowdBounce = state === 'goal' ? Math.abs(Math.sin(performance.now() / 130)) * 7 : 0;
  for (let i = 0; i < 900; i++) {
    const x = (i * 137.5) % W;
    const y = (i % 2 ? 8 + ((i * 53) % 58) : H - 66 + ((i * 41) % 58)) - crowdBounce * ((i % 3) / 2);
    ctx.fillStyle = `hsl(${(i * 47) % 360} 65% ${42 + (i % 5) * 7}%)`;
    ctx.fillRect(x, y, 5, 5);
  }
  // Ad boards
  AD_BOARDS.forEach((text, i) => {
    const x = 70 + i * 232;
    ctx.fillStyle = i % 2 ? '#f4c542' : '#e0f2fe';
    roundRect(x, 52, 214, 26, 6); ctx.fill();
    ctx.fillStyle = '#12314f'; ctx.font = '900 16px system-ui'; ctx.textAlign = 'center';
    ctx.fillText(text, x + 107, 70);
  });
  // Grass stripes
  for (let i = 0; i < 12; i++) {
    ctx.fillStyle = i % 2 ? '#1e7a3c' : '#238a44';
    ctx.fillRect(PITCH.x - 44 + i * ((PITCH.w + 88) / 12), PITCH.y - 6, (PITCH.w + 88) / 12 + 1, PITCH.h + 12);
  }
  const glow = ctx.createRadialGradient(W / 2, H / 2, 120, W / 2, H / 2, 760);
  glow.addColorStop(0, 'rgba(255,255,220,0.13)'); glow.addColorStop(1, 'rgba(0,0,0,0.20)');
  ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(255,255,255,0.92)'; ctx.lineWidth = 3;
  ctx.strokeRect(PITCH.x, PITCH.y, PITCH.w, PITCH.h);
  ctx.beginPath(); ctx.moveTo(W / 2, PITCH.y); ctx.lineTo(W / 2, PITCH.y + PITCH.h); ctx.stroke();
  ctx.beginPath(); ctx.arc(W / 2, PITCH.y + PITCH.h / 2, 92, 0, 6.29); ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(W / 2, PITCH.y + PITCH.h / 2, 5, 0, 6.29); ctx.fill();
  for (const side of [0, 1]) {
    const gx = side === 0 ? PITCH.x : PITCH.x + PITCH.w;
    const dir = side === 0 ? 1 : -1;
    ctx.strokeRect(side === 0 ? gx : gx - 150, PITCH.y + PITCH.h / 2 - 150, 150, 300);
    ctx.strokeRect(side === 0 ? gx : gx - 62, PITCH.y + PITCH.h / 2 - 78, 62, 156);
    ctx.beginPath(); ctx.arc(gx + dir * 108, PITCH.y + PITCH.h / 2, 4, 0, 6.29); ctx.fill();
    ctx.beginPath(); ctx.arc(gx + dir * 108, PITCH.y + PITCH.h / 2, 62, dir === 1 ? -0.93 : 2.21, dir === 1 ? 0.93 : 4.07); ctx.stroke();
    // Corner arcs (quarter circles inside the pitch)
    for (const cy of [PITCH.y, PITCH.y + PITCH.h]) {
      const top = cy === PITCH.y;
      const start = dir === 1 ? (top ? 0 : -Math.PI / 2) : (top ? Math.PI / 2 : Math.PI);
      ctx.beginPath(); ctx.arc(gx, cy, 16, start, start + Math.PI / 2); ctx.stroke();
      // Corner flag
      ctx.strokeStyle = '#f4c542'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(gx, cy); ctx.lineTo(gx, cy + (top ? -14 : 14)); ctx.stroke();
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.moveTo(gx, cy + (top ? -14 : 14));
      ctx.lineTo(gx + dir * 11, cy + (top ? -10 : 10));
      ctx.lineTo(gx, cy + (top ? -6 : 6));
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.92)'; ctx.lineWidth = 3;
    }
    drawGoal(gx, dir);
  }
}

function drawGoal(gx, dir) {
  const midY = PITCH.y + PITCH.h / 2;
  const depth = 40;
  const x0 = dir === 1 ? gx - depth : gx;
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  ctx.fillRect(x0, midY - GOAL_H / 2, depth, GOAL_H);
  ctx.strokeStyle = 'rgba(255,255,255,0.45)'; ctx.lineWidth = 1;
  for (let i = 1; i < 5; i++) {
    ctx.beginPath(); ctx.moveTo(x0 + (depth / 5) * i, midY - GOAL_H / 2);
    ctx.lineTo(x0 + (depth / 5) * i, midY + GOAL_H / 2); ctx.stroke();
  }
  for (let i = 1; i < 8; i++) {
    const y = midY - GOAL_H / 2 + (GOAL_H / 8) * i;
    ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x0 + depth, y); ctx.stroke();
  }
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(gx, midY - GOAL_H / 2); ctx.lineTo(gx, midY + GOAL_H / 2);
  ctx.stroke();
  ctx.fillStyle = '#f4c542';
  for (const gy of [midY - GOAL_H / 2, midY + GOAL_H / 2]) {
    ctx.beginPath(); ctx.arc(gx, gy, 6, 0, 6.29); ctx.fill();
  }
}

function drawPlayer(p) {
  const team = TEAMS[p.team];
  if (p.dive > 0) { // keeper at full stretch toward the parried ball
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(clamp((ball.y - p.y) / 160, -0.9, 0.9) * (p.dive / 0.5));
    ctx.translate(-p.x, -p.y);
  }
  const speed = Math.hypot(p.vx, p.vy);
  const bob = Math.sin(p.runPhase * 2) * clamp(speed / 60, 0, 3.4);
  if (speed > 250) { // speed lines when a runner is at full tilt
    ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 2.5; ctx.lineCap = 'round';
    const ux = p.vx / speed, uy = p.vy / speed;
    for (const off of [-13, 0, 13]) {
      ctx.beginPath();
      ctx.moveTo(p.x - ux * 24 - uy * off, p.y - 8 - uy * 24 + ux * off);
      ctx.lineTo(p.x - ux * (44 + speed / 14) - uy * off, p.y - 8 - uy * (44 + speed / 14) + ux * off);
      ctx.stroke();
    }
  }
  // Shadow
  ctx.fillStyle = 'rgba(0,0,0,0.30)';
  ctx.beginPath(); ctx.ellipse(p.x, p.y + 24, 19, 6, 0, 0, 6.29); ctx.fill();
  if (p === selected && state !== 'menu') {
    ctx.strokeStyle = '#fde047'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.ellipse(p.x, p.y + 23, 24 + Math.sin(performance.now() / 180) * 2, 8, 0, 0, 6.29); ctx.stroke();
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - 46); ctx.lineTo(p.x - 8, p.y - 58); ctx.lineTo(p.x + 8, p.y - 58);
    ctx.closePath(); ctx.fill();
  }
  const legSwing = Math.sin(p.runPhase * 2) * clamp(speed / 28, 0, 9);
  // Legs + boots
  ctx.strokeStyle = team.skin[p.i]; ctx.lineWidth = 7; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(p.x - 6, p.y + 8); ctx.lineTo(p.x - 6 + legSwing, p.y + 22); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(p.x + 6, p.y + 8); ctx.lineTo(p.x + 6 - legSwing, p.y + 22); ctx.stroke();
  ctx.fillStyle = '#111827';
  ctx.beginPath(); ctx.arc(p.x - 6 + legSwing, p.y + 23, 4.5, 0, 6.29); ctx.fill();
  ctx.beginPath(); ctx.arc(p.x + 6 - legSwing, p.y + 23, 4.5, 0, 6.29); ctx.fill();
  // Shorts
  ctx.fillStyle = p.slot.role === 'GK' ? '#111827' : team.shorts;
  roundRect(p.x - 13, p.y - 2 + bob * 0.3, 26, 15, 5); ctx.fill();
  // Arms
  ctx.strokeStyle = team.skin[p.i]; ctx.lineWidth = 6;
  const armSwing = p.kickAnim > 0 ? -12 : Math.sin(p.runPhase * 2) * clamp(speed / 40, 0, 6);
  ctx.beginPath(); ctx.moveTo(p.x - 13, p.y - 16 + bob * 0.3); ctx.lineTo(p.x - 20, p.y - 2 + armSwing); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(p.x + 13, p.y - 16 + bob * 0.3); ctx.lineTo(p.x + 20, p.y - 2 - armSwing); ctx.stroke();
  // Shirt with sash
  ctx.fillStyle = p.slot.role === 'GK' ? '#f4c542' : team.kit;
  roundRect(p.x - 15, p.y - 26 + bob * 0.3, 30, 27, 9); ctx.fill();
  ctx.save();
  roundRect(p.x - 15, p.y - 26 + bob * 0.3, 30, 27, 9); ctx.clip();
  ctx.fillStyle = team.trim;
  ctx.beginPath();
  ctx.moveTo(p.x - 15, p.y - 8 + bob * 0.3); ctx.lineTo(p.x + 15, p.y - 24 + bob * 0.3);
  ctx.lineTo(p.x + 15, p.y - 14 + bob * 0.3); ctx.lineTo(p.x - 15, p.y + 2 + bob * 0.3);
  ctx.closePath(); ctx.fill();
  ctx.restore();
  ctx.fillStyle = '#fff'; ctx.font = '900 13px system-ui'; ctx.textAlign = 'center';
  ctx.fillText(String(p.slot.num), p.x, p.y - 8 + bob * 0.3);
  // Head + hair
  ctx.fillStyle = team.skin[p.i];
  ctx.beginPath(); ctx.arc(p.x, p.y - 36 + bob * 0.3, 10.5, 0, 6.29); ctx.fill();
  ctx.fillStyle = ['#1f2937', '#6b3410', '#111', '#92400e', '#374151'][p.i];
  ctx.beginPath(); ctx.arc(p.x, p.y - 40 + bob * 0.3, 10.5, Math.PI, 6.29); ctx.fill();
  if (ball.owner === p) {
    ctx.fillStyle = 'rgba(253,224,71,0.95)';
    ctx.beginPath(); ctx.arc(p.x + 18, p.y - 42, 4, 0, 6.29); ctx.fill();
  }
  if (state !== 'menu' && (p === selected || ball.owner === p)) {
    const label = `${TEAMS[p.team].short} ${p.slot.num} · ${p.slot.role}`;
    ctx.font = '800 11px system-ui';
    const w = ctx.measureText(label).width + 14;
    ctx.fillStyle = 'rgba(6,22,39,0.78)';
    roundRect(p.x - w / 2, p.y + 28, w, 18, 9); ctx.fill();
    ctx.fillStyle = '#e0f2fe'; ctx.textAlign = 'center';
    ctx.fillText(label, p.x, p.y + 41);
  }
  if (p.dive > 0) ctx.restore();
}

function drawBall() {
  // Trail
  ball.trail.forEach((t, i) => {
    ctx.fillStyle = `rgba(255,255,255,${(i / ball.trail.length) * 0.16})`;
    ctx.beginPath(); ctx.arc(t.x, t.y, 4 + i * 0.35, 0, 6.29); ctx.fill();
  });
  const lift = clamp(Math.hypot(ball.vx, ball.vy) / 90, 0, 9) * (ball.spin || 0);
  ctx.fillStyle = 'rgba(0,0,0,0.32)';
  ctx.beginPath(); ctx.ellipse(ball.x, ball.y + 11, 11, 4, 0, 0, 6.29); ctx.fill();
  const by = ball.y - lift;
  const grad = ctx.createRadialGradient(ball.x - 4, by - 5, 2, ball.x, by, 13);
  grad.addColorStop(0, '#ffffff'); grad.addColorStop(1, '#cbd5e1');
  ctx.fillStyle = grad;
  ctx.beginPath(); ctx.arc(ball.x, by, 11.5, 0, 6.29); ctx.fill();
  ctx.strokeStyle = '#334155'; ctx.lineWidth = 1.4; ctx.stroke();
  ctx.fillStyle = '#17202b';
  const rot = performance.now() / 240 + ball.x / 30;
  for (let i = 0; i < 5; i++) {
    const a = rot + (i / 5) * 6.29;
    ctx.beginPath(); ctx.arc(ball.x + Math.cos(a) * 6.4, by + Math.sin(a) * 6.4, 2.7, 0, 6.29); ctx.fill();
  }
  ctx.beginPath(); ctx.arc(ball.x, by, 3.2, 0, 6.29); ctx.fill();
}

// Is the passing lane to a teammate clear of Foxes? Drives the lane colour.
function laneIsOpen(from, to) {
  return players.every((q) => {
    if (q.team !== 1 || q.slot.role === 'GK') return true;
    const t = clamp(((q.x - from.x) * (to.x - from.x) + (q.y - from.y) * (to.y - from.y)) /
      ((to.x - from.x) ** 2 + (to.y - from.y) ** 2 || 1), 0, 1);
    return Math.hypot(q.x - lerp(from.x, to.x, t), q.y - lerp(from.y, to.y, t)) > 44;
  });
}

// Dotted passing lanes to every teammate: green is on, red is screened.
function drawPassingLanes() {
  if (state !== 'playing' || !selected || ball.owner !== selected || charging) return;
  for (const mate of players) {
    if (mate.team !== 0 || mate === selected || mate.slot.role === 'GK') continue;
    const open = laneIsOpen(selected, mate);
    ctx.strokeStyle = open ? 'rgba(74,222,128,0.55)' : 'rgba(248,113,113,0.30)';
    ctx.lineWidth = open ? 3 : 2;
    ctx.setLineDash([3, 11]);
    ctx.beginPath(); ctx.moveTo(ball.x, ball.y); ctx.lineTo(mate.x, mate.y + 10); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = open ? 'rgba(74,222,128,0.9)' : 'rgba(248,113,113,0.55)';
    ctx.beginPath(); ctx.arc(mate.x, mate.y + 10, 5, 0, 6.29); ctx.fill();
  }
}

// Dashed arrows where one-two / through-ball runners are heading.
function drawRunArrows() {
  for (const p of players) {
    if (!p.runTimer || p.runTimer <= 0 || !p.runTarget || ball.owner === p) continue;
    ctx.strokeStyle = 'rgba(125,211,252,0.75)'; ctx.lineWidth = 3;
    ctx.setLineDash([8, 7]);
    ctx.beginPath(); ctx.moveTo(p.x, p.y + 16); ctx.lineTo(p.runTarget.x, p.runTarget.y + 16); ctx.stroke();
    ctx.setLineDash([]);
    const a = Math.atan2(p.runTarget.y - p.y, p.runTarget.x - p.x);
    ctx.fillStyle = 'rgba(125,211,252,0.9)';
    ctx.beginPath();
    ctx.moveTo(p.runTarget.x + Math.cos(a) * 12, p.runTarget.y + 16 + Math.sin(a) * 12);
    ctx.lineTo(p.runTarget.x + Math.cos(a + 2.5) * 11, p.runTarget.y + 16 + Math.sin(a + 2.5) * 11);
    ctx.lineTo(p.runTarget.x + Math.cos(a - 2.5) * 11, p.runTarget.y + 16 + Math.sin(a - 2.5) * 11);
    ctx.closePath(); ctx.fill();
  }
}

// Live momentum meter: who is on top right now, Comets right, Foxes left.
function drawMomentumMeter() {
  const x = W - 342, y = H - 52, w = 230;
  ctx.fillStyle = 'rgba(6,22,39,0.72)';
  roundRect(x, y, w, 36, 10); ctx.fill();
  ctx.font = '800 11px system-ui'; ctx.textAlign = 'left';
  ctx.fillStyle = '#fda4af'; ctx.fillText('FOX', x + 10, y + 15);
  ctx.fillStyle = '#bfdbfe'; ctx.textAlign = 'right'; ctx.fillText('COM', x + w - 10, y + 15);
  ctx.fillStyle = '#fde68a'; ctx.textAlign = 'center'; ctx.fillText('MOMENTUM', x + w / 2, y + 15);
  ctx.fillStyle = '#1e3a5f'; roundRect(x + 12, y + 21, w - 24, 9, 5); ctx.fill();
  const mid = x + w / 2, fill = (w / 2 - 12) * Math.abs(momentum);
  ctx.fillStyle = momentum >= 0 ? '#38bdf8' : '#fb7185';
  roundRect(momentum >= 0 ? mid : mid - fill, y + 21, Math.max(fill, 3), 9, 5); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.fillRect(mid - 1, y + 19, 2, 13);
}

function drawHudExtras() {
  drawPassingLanes();
  drawRunArrows();
  drawMomentumMeter();
  // Stamina + shot charge, bottom-left over the pitch.
  ctx.fillStyle = 'rgba(6,22,39,0.72)';
  roundRect(112, H - 52, 230, 36, 10); ctx.fill();
  ctx.fillStyle = '#bfdbfe'; ctx.font = '800 12px system-ui'; ctx.textAlign = 'left';
  ctx.fillText('SPRINT', 124, H - 38);
  ctx.fillStyle = '#1e3a5f'; roundRect(182, H - 46, 146, 10, 5); ctx.fill();
  ctx.fillStyle = stamina > 0.25 ? '#38bdf8' : '#fb7185';
  roundRect(182, H - 46, 146 * stamina, 10, 5); ctx.fill();
  if (charging) {
    ctx.fillStyle = 'rgba(6,22,39,0.78)';
    roundRect(W / 2 - 150, H - 58, 300, 42, 12); ctx.fill();
    ctx.fillStyle = '#fde68a'; ctx.font = '900 14px system-ui'; ctx.textAlign = 'center';
    ctx.fillText('SHOT POWER', W / 2, H - 42);
    ctx.fillStyle = '#1e3a5f'; roundRect(W / 2 - 132, H - 36, 264, 12, 6); ctx.fill();
    ctx.fillStyle = charge > 0.86 ? '#ef4444' : '#f59e0b';
    roundRect(W / 2 - 132, H - 36, 264 * charge, 12, 6); ctx.fill();
  }
  // Shot trajectory: dotted arc from ball to aim point, rising with charge.
  if (charging && ball.owner === selected) {
    const steps = 22;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = lerp(ball.x, mouse.x, t);
      const y = lerp(ball.y, mouse.y, t) - Math.sin(t * Math.PI) * (18 + charge * 46);
      ctx.fillStyle = `rgba(253,224,71,${0.25 + t * 0.65})`;
      ctx.beginPath(); ctx.arc(x, y, 2.4 + t * 2.6, 0, 6.29); ctx.fill();
    }
  }
  // Aim marker
  if (state === 'playing' && ball.owner === selected) {
    ctx.strokeStyle = 'rgba(253,224,71,0.85)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(mouse.x, mouse.y, 12, 0, 6.29); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(mouse.x - 18, mouse.y); ctx.lineTo(mouse.x - 6, mouse.y);
    ctx.moveTo(mouse.x + 6, mouse.y); ctx.lineTo(mouse.x + 18, mouse.y);
    ctx.moveTo(mouse.x, mouse.y - 18); ctx.lineTo(mouse.x, mouse.y - 6);
    ctx.moveTo(mouse.x, mouse.y + 6); ctx.lineTo(mouse.x, mouse.y + 18);
    ctx.stroke();
  }
  for (const c of confetti) {
    ctx.save(); ctx.translate(c.x, c.y); ctx.rotate(c.rot);
    ctx.fillStyle = `hsl(${c.hue} 90% 62%)`;
    ctx.fillRect(-c.size / 2, -c.size / 4, c.size, c.size / 2);
    ctx.restore();
  }
}

function draw() {
  drawPitch();
  const sorted = [...players].sort((a, b) => a.y - b.y);
  for (const p of sorted) drawPlayer(p);
  drawBall();
  if (state !== 'menu') drawHudExtras();
}

// ---------- screenshot scenes (?shot=start|play|goal|end&seed=1) ----------
function setupShot(name) {
  difficulty = 1; matchSec = 120;
  resetMatch();
  if (name === 'start') { state = 'menu'; return; }
  $('menu').hidden = true;
  if (name === 'play') {
    state = 'playing';
    clockSec = 41; score = [1, 1]; shots = [4, 3]; possession = [24, 17];
    // Mid-attack tableau: Comets' No.9 carrying it toward the Foxes' box.
    const fw = players.find((p) => p.team === 0 && p.slot.role === 'FW');
    fw.x = 880; fw.y = 392; fw.vx = 190; fw.vy = -40; selected = fw;
    ball.owner = fw; ball.x = 908; ball.y = 402;
    const spots = [[150, 360], [430, 250], [430, 480], [650, 360], null,
      [1130, 360], [960, 238], [985, 500], [790, 300], [720, 470]];
    players.forEach((p, i) => { if (spots[i]) { p.x = spots[i][0]; p.y = spots[i][1]; } });
    charging = true; charge = 0.62;
    momentum = 0.68;
    // No.8 makes the one-two run beyond the ball, arrow and all.
    const mf = players.find((p) => p.team === 0 && p.slot.role === 'MF');
    mf.x = 672; mf.y = 528; mf.vx = 330; mf.vy = 60;
    mf.runTarget = { x: 945, y: 562 }; mf.runTimer = 1.6;
    commentate("No.9 drives at the Foxes' box — lining one up!");
    mouse = { x: 1175, y: 318, down: false };
  } else if (name === 'goal') {
    state = 'goal'; goalTimer = 99;
    clockSec = 52; score = [2, 1]; shots = [7, 5]; possession = [44, 34];
    ball.x = PITCH.x + PITCH.w + 22; ball.y = 338; ball.owner = null;
    const fw = players.find((p) => p.team === 0 && p.slot.role === 'FW');
    fw.x = 1010; fw.y = 330; selected = fw;
    for (let i = 0; i < 150; i++) {
      confetti.push({ x: 1080 + rnd() * 170, y: 190 + rnd() * 300, vx: 0, vy: 0,
        life: 99, hue: [45, 199, 350, 140][i % 4], size: 5 + rnd() * 6, rot: rnd() * 6.28 });
    }
    showBanner('⚽ GOAL! COMETS!', 99);
    commentate('GOAL! The Comets strike — the away end erupts!');
  } else if (name === 'end') {
    state = 'ended';
    clockSec = matchSec; score = [3, 2]; shots = [9, 7]; possession = [63, 57];
    endMatch();
  }
  syncHud();
}

// Menu attract mode: teams in formation behind the title.
resetMatch();
const shot = params.get('shot');
if (shot) setupShot(shot);

let last = performance.now();
function frame(now) {
  const dt = clamp((now - last) / 1000, 0, 0.05);
  last = now;
  if (!shot) step(dt);
  else if (bannerTimer > 90) { /* frozen tableau for screenshots */ }
  draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
