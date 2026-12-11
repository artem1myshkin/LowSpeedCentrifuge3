'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { createActor, SimulatedClock } = require('xstate');

const { createElmoTransport, startElmoTransport } = require('../src/elmoTransport');
const { LEAN_POLL } = require('../src/poll');

// All actors created by the harness are stopped after the suite. The UDP machine recovers
// from a timeout back to connected.idle (not a terminal fault), so an un-stopped actor would
// loop on real `after` timers forever and keep the test process alive. Watchdog delays are
// set far beyond the suite runtime so no real timer fires mid-run; the timeout path is
// exercised via the injectable ELMO.TIMEOUT event instead.
const createdActors = [];
after(() => {
  for (const a of createdActors) {
    try { a.stop(); } catch (_) { /* already stopped */ }
  }
});

function makeHarness(opts = {}) {
  const calls = { sendCmd: [], forwardResp: [], emitEvent: [], status: [] };
  let clock = opts.startNow == null ? 1000000 : opts.startNow;
  const effects = {
    sendCmd: (cmd) => calls.sendCmd.push(cmd),
    forwardResp: (raw, topic) => calls.forwardResp.push({ raw, topic }),
    emitEvent: (evt) => calls.emitEvent.push(evt),
    setStatus: (st) => calls.status.push(st),
    now: () => opts.clock ? opts.clock.now() : clock,
    timeoutMs: opts.timeoutMs == null ? 600000 : opts.timeoutMs,
    connectTimeoutMs: 600000,
    reconnectMs: 600000,
    statePeriodMs: 1000,
    initialFullState: opts.initialFullState === true,
  };
  if (opts.maxMisses != null) effects.maxMisses = opts.maxMisses;
  if (opts.soReadyTimeoutMs != null) effects.soReadyTimeoutMs = opts.soReadyTimeoutMs;
  if (opts.motionPollDelayMs != null) effects.motionPollDelayMs = opts.motionPollDelayMs;
  if (opts.motionDoneTimeoutMs != null) effects.motionDoneTimeoutMs = opts.motionDoneTimeoutMs;
  const input = { resolution: opts.resolution || 'high' };
  if (opts.pollConfig) input.pollConfig = opts.pollConfig;
  const actor = createActor(createElmoTransport(effects), opts.clock ? { input, clock: opts.clock } : { input }).start();
  createdActors.push(actor);
  return { actor, calls, setClock: (v) => { clock = v; }, value: () => actor.getSnapshot().value, ctx: () => actor.getSnapshot().context };
}

function acked(calls) { return calls.emitEvent.filter((e) => e.type === 'CMD.ACKED'); }
function completed(calls) { return calls.emitEvent.filter((e) => e.type === 'CMD.COMPLETED'); }
function failed(calls) { return calls.emitEvent.filter((e) => e.type === 'CMD.FAILED'); }
function badPoll(calls) { return calls.emitEvent.filter((e) => e.type === 'POLL.BAD_FRAME'); }

// ELMO answers one datagram per parameter, so each logical poll feeds N atomic ELMO.RESP
// events (one per requested field). The transport reassembles the parts into a single raw
// frame for downstream.
function feedDataPoll(h, opts = {}) {
  h.actor.send({ type: 'ELMO.RESP', raw: opts.tm || 'TM;1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.px || 'PX;2;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.vx || 'VX;0;' });
}

function feedFastSeekPoll(h, opts = {}) {
  h.actor.send({ type: 'ELMO.RESP', raw: opts.vx || 'VX;0;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.px || 'PX;2;' });
}

function feedFastDataPoll(h, opts = {}) {
  h.actor.send({ type: 'ELMO.RESP', raw: opts.tm || 'TM;1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.px || 'PX;2;' });
}

function feedStatePoll(h, opts = {}) {
  h.actor.send({ type: 'ELMO.RESP', raw: opts.mo || 'MO;0;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.so || 'SO;0;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.sr || 'SR;100663616;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.ms || 'MS;3;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.ol1 || 'OL[1];0;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.vh2 || 'VH[2];34952533;' });
}

test('analogParam adds the pressure input to the periodic state poll', () => {
  const { buildPollEnvelope, buildStatePoll } = require('../src/poll');
  const env = buildPollEnvelope({ id: 'p', role: 'state', options: { analogParam: 'AN[1]' } });
  assert.deepEqual(env.cmds, ['MO', 'SO', 'SR', 'MS', 'OL[1]', 'VH[2]', 'AN[1]']);
  assert.deepEqual(env.required, ['mo', 'so', 'sr', 'ms', 'ol1', 'vh2', 'an1']);
  assert.equal(buildStatePoll({ analogParam: 'AN[1]' }), 'MO;SO;SR;MS;OL[1];VH[2];AN[1];');
  // without the option the poll is unchanged
  assert.deepEqual(buildPollEnvelope({ id: 'p', role: 'state' }).cmds, ['MO', 'SO', 'SR', 'MS', 'OL[1]', 'VH[2]']);
});

function feedFullStatePoll(h, opts = {}) {
  h.actor.send({ type: 'ELMO.RESP', raw: opts.ms || 'MS;3;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.mo || 'MO;0;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.so || 'SO;0;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.sr || 'SR;100663616;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.af || 'AF;0;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.ol1 || 'OL[1];1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.ol2 || 'OL[2];1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.vh2 || 'VH[2];6553600;' });
}

function feedMotionStatusPoll(h, opts = {}) {
  h.actor.send({ type: 'ELMO.RESP', raw: opts.ms || 'MS;2;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.tm || 'TM;100;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.px || 'PX;10;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.vx || 'VX;1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: opts.sr || 'SR;0;' });
}

// Drive to connected.awaiting with one command in flight.
function connectedWithCmd(opts) {
  const h = makeHarness(opts);
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'cmdA', kind: 'cmd', cmd: 'JV=100', meta: { topic: 'set_velocity' } } });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  return h;
}

test('offline -> connecting (probe) -> connected -> sends first queued cmd', () => {
  const h = makeHarness();
  assert.equal(h.value(), 'offline');

  h.actor.send({ type: 'UI.CMD', envelope: { id: 'cmdA', kind: 'cmd', cmd: 'JV=100;BG', meta: { topic: 'set_velocity' } } });
  assert.equal(h.value(), 'connecting');
  assert.deepEqual(h.calls.sendCmd, ['TM']); // single-register probe datagram sent on connect

  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  assert.deepEqual(h.value(), { connected: 'awaiting' });
  assert.equal(h.ctx().inFlight.id, 'cmdA');
  assert.deepEqual(h.calls.sendCmd, ['TM', 'JV=100']); // first atomic command dispatched
  assert.deepEqual(h.ctx().inFlight.cmds, ['JV=100', 'BG']);
});

test('ELMO.RESP acks the in-flight cmd, forwards raw with restored topic', () => {
  const h = connectedWithCmd();
  h.calls.forwardResp.length = 0;
  h.calls.emitEvent.length = 0;

  h.actor.send({ type: 'ELMO.RESP', raw: ';' });
  assert.deepEqual(h.value(), { connected: 'idle' });
  assert.equal(h.ctx().inFlight, null);
  assert.deepEqual(h.calls.forwardResp, [{ raw: ';', topic: 'set_velocity' }]);
  assert.equal(acked(h.calls).length, 1);
  assert.equal(acked(h.calls)[0].id, 'cmdA');
});

test('command batches are sent atomically and reassembled before forwarding', () => {
  const h = makeHarness();
  h.actor.send({
    type: 'UI.CMD',
    envelope: { id: 'cmdBatch', kind: 'cmd', cmd: 'AC=1;DC=2;JV=3;BG', meta: { topic: 'set_velocity' } },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'AC=1');

  h.actor.send({ type: 'ELMO.RESP', raw: 'AC;1;' });
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'DC=2');
  h.actor.send({ type: 'ELMO.RESP', raw: 'DC;2;' });
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'JV=3');
  h.actor.send({ type: 'ELMO.RESP', raw: 'JV;3;' });
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'BG');

  h.calls.forwardResp.length = 0;
  h.calls.emitEvent.length = 0;
  h.actor.send({ type: 'ELMO.RESP', raw: ';' });

  assert.deepEqual(h.value(), { connected: 'idle' });
  assert.equal(h.calls.forwardResp.length, 1);
  assert.equal(h.calls.forwardResp[0].topic, 'set_velocity');
  assert.equal(h.calls.forwardResp[0].raw, 'AC;1;DC;2;JV;3;;');
  assert.equal(acked(h.calls).length, 1);
  assert.equal(acked(h.calls)[0].id, 'cmdBatch');
  assert.equal(acked(h.calls)[0].raw, 'AC;1;DC;2;JV;3;;');
});

test('command batch waits for SO=1 after MO=1 before continuing', async () => {
  const h = makeHarness({ motionPollDelayMs: 5 });
  h.actor.send({
    type: 'UI.CMD',
    envelope: { id: 'init', kind: 'cmd', cmd: 'MO=1;PR=1;BG', meta: { topic: 'driveInit' } },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'MO=1');

  h.actor.send({ type: 'ELMO.RESP', raw: 'MO;1;' });
  assert.deepEqual(h.value(), { connected: { waitingForSoReady: 'polling' } });
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'SO');

  h.actor.send({ type: 'ELMO.RESP', raw: 'SO;0;' });
  // SO still 0: SR is read between SO reads (amplifier fault check), then the pause.
  assert.deepEqual(h.value(), { connected: { waitingForSoReady: 'checkingSr' } });
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'SR');
  h.actor.send({ type: 'ELMO.RESP', raw: 'SR;0;' });
  assert.deepEqual(h.value(), { connected: { waitingForSoReady: 'pause' } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(h.value(), { connected: { waitingForSoReady: 'polling' } });
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'SO');

  h.actor.send({ type: 'ELMO.RESP', raw: 'SO;1;' });
  assert.deepEqual(h.value(), { connected: 'awaiting' });
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'PR=1');

  h.actor.send({ type: 'ELMO.RESP', raw: 'PR;1;' });
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'BG');
  h.actor.send({ type: 'ELMO.RESP', raw: ';' });

  assert.equal(acked(h.calls).at(-1).id, 'init');
  assert.equal(acked(h.calls).at(-1).raw, 'MO;1;SO;1;PR;1;;');
  assert.deepEqual(h.value(), { connected: 'awaiting' });
  assert.equal(h.ctx().inFlight.pollRole, 'state');
});

test('waitForMotionDone command completes only after MS reports motion done', async () => {
  const h = makeHarness({ motionPollDelayMs: 5, motionDoneTimeoutMs: 1000 });
  h.actor.send({
    type: 'UI.CMD',
    envelope: {
      id: 'init',
      kind: 'cmd',
      cmd: 'MO=1;PR=1;BG',
      meta: { topic: 'driveInit', waitForMotionDone: true },
    },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'MO;1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'SO;1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'PR;1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: ';' });

  assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'MS');
  assert.equal(acked(h.calls).filter((e) => e.id === 'init').length, 0);
  assert.equal(completed(h.calls).length, 0);

  feedMotionStatusPoll(h, { ms: 'MS;2;', tm: 'TM;100;', px: 'PX;10;', vx: 'VX;5;' });
  assert.deepEqual(h.value(), { connected: 'motionPollPause' });
  assert.equal(h.calls.forwardResp.at(-1).topic, 'poll_data');
  assert.equal(h.calls.forwardResp.at(-1).raw, 'MS;2;TM;100;PX;10;VX;5;SR;0;');
  assert.equal(h.ctx().ms, 2);
  assert.equal(h.ctx().tm, 100);
  assert.equal(h.ctx().px, 10);
  assert.equal(h.ctx().vx, 5);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'MS');

  h.calls.forwardResp.length = 0;
  feedMotionStatusPoll(h, { ms: 'MS;0;', tm: 'TM;200;', px: 'PX;20;', vx: 'VX;0;' });

  assert.equal(completed(h.calls).at(-1).id, 'init');
  assert.equal(completed(h.calls).at(-1).topic, 'driveInit');
  assert.equal(completed(h.calls).at(-1).raw, 'MS;0;TM;200;PX;20;VX;0;SR;0;');
  assert.equal(h.calls.forwardResp[0].topic, 'poll_data');
  assert.equal(h.calls.forwardResp[0].raw, 'MS;0;TM;200;PX;20;VX;0;SR;0;');
  assert.equal(h.ctx().inFlight.pollRole, 'state');
});

test('lost reply during waitForMotionDone re-polls after TIMEOUT instead of hanging (homing freeze 2026-11-11)', async () => {
  const h = makeHarness({ motionPollDelayMs: 5, motionDoneTimeoutMs: 60000, timeoutMs: 30 });
  h.actor.send({
    type: 'UI.CMD',
    envelope: { id: 'init', kind: 'cmd', cmd: 'PR=1;BG', meta: { topic: 'driveInit', waitForMotionDone: true } },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'PR;1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: ';' });
  assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });

  // MS answered, the TM reply datagram is lost.
  h.actor.send({ type: 'ELMO.RESP', raw: 'MS;2;' });
  assert.deepEqual(h.value(), { connected: 'waitingForMotionPollPart' });
  const sentBefore = h.calls.sendCmd.length;
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });
  assert.equal(h.ctx().missCount, 1);
  assert.equal(h.calls.sendCmd[sentBefore], 'MS');
  assert.equal(failed(h.calls).length, 0);

  // The next motion poll answers fully: the wait goes on and completes normally.
  h.calls.forwardResp.length = 0;
  feedMotionStatusPoll(h, { ms: 'MS;0;', tm: 'TM;200;', px: 'PX;20;', vx: 'VX;0;' });
  assert.equal(completed(h.calls).at(-1).id, 'init');
  assert.equal(h.calls.forwardResp[0].topic, 'poll_data');
});

test('no reply at all during waitForMotionDone fails the command and stops the drive after motionMaxMisses', async () => {
  const h = makeHarness({ motionPollDelayMs: 2, motionDoneTimeoutMs: 60000, timeoutMs: 10 });
  h.actor.send({
    type: 'UI.CMD',
    envelope: { id: 'init', kind: 'cmd', cmd: 'PR=1;BG', meta: { topic: 'driveInit', waitForMotionDone: true } },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'PR;1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: ';' });
  assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(failed(h.calls).at(-1).reason, 'motion_timeout');
  assert.ok(h.calls.sendCmd.includes('ST'));
  assert.ok(h.calls.sendCmd.includes('MO=0'));
});

test('waitForMotionDone accepts non-moving MS only when PA target is reached', async () => {
  const h = makeHarness({ motionPollDelayMs: 5, motionDoneTimeoutMs: 1000 });
  h.actor.send({
    type: 'UI.CMD',
    envelope: {
      id: 'init-pa',
      kind: 'cmd',
      cmd: 'PA=1000;BG',
      meta: {
        topic: 'driveInit',
        waitForMotionDone: true,
        targetPosition: 1000,
        positionToleranceTicks: 5,
        velocityToleranceTicks: 2,
      },
    },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'PA;1000;' });
  h.actor.send({ type: 'ELMO.RESP', raw: ';' });

  assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });

  feedMotionStatusPoll(h, { ms: 'MS;3;', tm: 'TM;100;', px: 'PX;900;', vx: 'VX;0;' });
  assert.equal(completed(h.calls).length, 0);
  assert.deepEqual(h.value(), { connected: 'motionPollPause' });

  await new Promise((resolve) => setTimeout(resolve, 20));
  feedMotionStatusPoll(h, { ms: 'MS;3;', tm: 'TM;200;', px: 'PX;1003;', vx: 'VX;0;' });

  assert.equal(completed(h.calls).at(-1).id, 'init-pa');
  assert.equal(completed(h.calls).at(-1).topic, 'driveInit');
});

test('operator stop aborts waitForMotionDone command and preempts the queue', () => {
  const h = makeHarness({ motionPollDelayMs: 5, motionDoneTimeoutMs: 1000 });
  h.actor.send({
    type: 'UI.CMD',
    envelope: {
      id: 'init',
      kind: 'cmd',
      cmd: 'MO=1;PR=1;BG',
      meta: { topic: 'driveInit', waitForMotionDone: true },
    },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'MO;1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'SO;1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'PR;1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: ';' });
  assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });

  h.actor.send({
    type: 'UI.CMD',
    envelope: { id: 'stop', kind: 'cmd', cmd: 'ST', meta: { topic: 'drive_stop' } },
  });

  assert.equal(failed(h.calls).at(-1).id, 'init');
  assert.equal(failed(h.calls).at(-1).reason, 'operator_aborted');
  assert.equal(h.ctx().inFlight.id, 'stop');
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'ST');
});

test('driveInit batch forwards echoes before waits and resolves PA from the fresh PX read', () => {
  const h = makeHarness({ motionPollDelayMs: 5, motionDoneTimeoutMs: 1000 });
  h.actor.send({
    type: 'UI.CMD',
    envelope: {
      id: 'init-full',
      kind: 'cmd',
      cmd: 'MO=0;OL[1]=1;CA[18]=6553600;MO=1;SP=91022;PX;PA=@PX+6553600;BG',
      meta: {
        topic: 'driveInit',
        waitForMotionDone: true,
        targetPosition: 999, // stale precomputed fallback; must be patched from the PX read
        positionToleranceTicks: 5,
        velocityToleranceTicks: 2,
      },
    },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'MO;0;' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'OL[1];1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'CA[18];6553600;' });

  // Entering the SO wait forwards the echoes collected so far (incl. OL[1]) downstream, so
  // ResponseParser switches the resolution context before the init revolution, not after it.
  h.calls.forwardResp.length = 0;
  h.actor.send({ type: 'ELMO.RESP', raw: 'MO;1;' });
  assert.deepEqual(h.value(), { connected: { waitingForSoReady: 'polling' } });
  assert.equal(h.calls.forwardResp.length, 1);
  assert.equal(h.calls.forwardResp[0].topic, 'driveInit');
  assert.match(h.calls.forwardResp[0].raw, /OL\[1\];1;/);

  h.actor.send({ type: 'ELMO.RESP', raw: 'SO;1;' });
  assert.equal(h.calls.sendCmd.at(-1), 'SP=91022');
  h.actor.send({ type: 'ELMO.RESP', raw: 'SP;91022;' });
  assert.equal(h.calls.sendCmd.at(-1), 'PX');

  // The PX read right before PA resolves the dynamic target; meta is patched for motion-done.
  h.actor.send({ type: 'ELMO.RESP', raw: 'PX;1000;' });
  assert.equal(h.calls.sendCmd.at(-1), 'PA=6554600');
  assert.equal(h.ctx().inFlight.meta.targetPosition, 6554600);
  assert.equal(h.ctx().inFlight.meta.basePosition, 1000);

  h.actor.send({ type: 'ELMO.RESP', raw: 'PA;6554600;' });
  assert.equal(h.calls.sendCmd.at(-1), 'BG');

  h.calls.forwardResp.length = 0;
  h.actor.send({ type: 'ELMO.RESP', raw: ';' });
  assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });
  assert.equal(h.calls.forwardResp[0].topic, 'driveInit');
  assert.match(h.calls.forwardResp[0].raw, /PA;6554600;/);

  feedMotionStatusPoll(h, { ms: 'MS;0;', tm: 'TM;200;', px: 'PX;6554600;', vx: 'VX;0;' });
  assert.equal(completed(h.calls).at(-1).id, 'init-full');
  assert.equal(completed(h.calls).at(-1).meta.targetPosition, 6554600);
});

test('rejected batch part (ELMO "?") emits CMD.PART_REJECTED and the batch continues', () => {
  const h = makeHarness();
  h.actor.send({
    type: 'UI.CMD',
    envelope: { id: 'range', kind: 'cmd', cmd: 'OL[1]=1;CA[18]=6553600', meta: { topic: 'set_resolution' } },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });

  h.actor.send({ type: 'ELMO.RESP', raw: ':?' });
  const rejected = h.calls.emitEvent.filter((e) => e.type === 'CMD.PART_REJECTED');
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].cmd, 'OL[1]=1');
  assert.equal(rejected[0].topic, 'set_resolution');
  assert.equal(rejected[0].raw, ':?');
  assert.equal(h.calls.sendCmd.at(-1), 'CA[18]=6553600'); // batch still advances

  h.actor.send({ type: 'ELMO.RESP', raw: 'CA[18];6553600;' });
  assert.equal(acked(h.calls).at(-1).id, 'range');
});

test('single MO=1 command waits for SO=1 before ack', () => {
  const h = makeHarness();
  h.actor.send({
    type: 'UI.CMD',
    envelope: { id: 'motor-on', kind: 'cmd', cmd: 'MO=1', meta: { topic: 'motor_on' } },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'MO;1;' });
  assert.deepEqual(h.value(), { connected: { waitingForSoReady: 'polling' } });
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'SO');

  h.actor.send({ type: 'ELMO.RESP', raw: 'SO;1;' });

  assert.equal(acked(h.calls).at(-1).id, 'motor-on');
  assert.equal(acked(h.calls).at(-1).raw, 'MO;1;SO;1;');
  assert.deepEqual(h.value(), { connected: 'awaiting' });
  assert.equal(h.ctx().inFlight.pollRole, 'state');
});

test('SO wait timeout fails command and sends emergency stop', async () => {
  const h = makeHarness({ soReadyTimeoutMs: 5 });
  h.actor.send({
    type: 'UI.CMD',
    envelope: { id: 'init-timeout', kind: 'cmd', cmd: 'MO=1;PR=1', meta: { topic: 'driveInit' } },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'MO;1;' });
  assert.deepEqual(h.value(), { connected: { waitingForSoReady: 'polling' } });

  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.deepEqual(h.value(), { connected: 'idle' });
  assert.equal(h.ctx().inFlight, null);
  assert.equal(failed(h.calls).at(-1).id, 'init-timeout');
  assert.equal(failed(h.calls).at(-1).reason, 'so_timeout');
  assert.match(failed(h.calls).at(-1).message, /SO did not become 1/);
  assert.deepEqual(h.calls.sendCmd.slice(-2), ['ST', 'MO=0']);
});

test('single in-flight: a second cmd waits until the first is dispatched', () => {
  const h = connectedWithCmd();
  const sentBefore = h.calls.sendCmd.length;

  h.actor.send({ type: 'UI.CMD', envelope: { id: 'cmdB', kind: 'cmd', cmd: 'JV=200', meta: { topic: 'set_velocity' } } });
  assert.deepEqual(h.value(), { connected: 'awaiting' });
  assert.equal(h.ctx().inFlight.id, 'cmdA'); // still A
  assert.equal(h.calls.sendCmd.length, sentBefore); // B not sent yet

  h.actor.send({ type: 'ELMO.RESP', raw: 'ok-A' });
  assert.deepEqual(h.value(), { connected: 'awaiting' });
  assert.equal(h.ctx().inFlight.id, 'cmdB'); // now B
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'JV=200');
});

test('operator stop aborts a regular in-flight command and preempts queued work', () => {
  const h = connectedWithCmd();

  h.actor.send({ type: 'UI.CMD', envelope: { id: 'cmdB', kind: 'cmd', cmd: 'JV=200', meta: { topic: 'set_velocity' } } });
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'stop', kind: 'cmd', cmd: 'ST', meta: { topic: 'drive_stop' } } });

  assert.equal(failed(h.calls).at(-1).id, 'cmdA');
  assert.equal(failed(h.calls).at(-1).reason, 'operator_aborted');
  assert.deepEqual(h.value(), { connected: 'awaiting' });
  assert.equal(h.ctx().inFlight.id, 'stop');
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'ST');
  assert.equal(h.ctx().queue[0].id, 'cmdB');
});

test('request timeout fails the in-flight cmd and keeps the link up (no socket reset)', () => {
  const h = connectedWithCmd();

  h.actor.send({ type: 'ELMO.TIMEOUT' });
  // UDP: a single miss is not fatal — back to idle, ready to poll/command again.
  assert.deepEqual(h.value(), { connected: 'idle' });
  assert.equal(failed(h.calls).length, 1);
  assert.equal(failed(h.calls)[0].id, 'cmdA');
  assert.equal(h.ctx().inFlight, null); // stale request cleared
  assert.equal(h.ctx().missCount, 1);
});

test('declares link offline after maxMisses consecutive reply timeouts', () => {
  const h = makeHarness({ maxMisses: 2, startNow: 500 }); // lean poll only (one in-flight chain)
  h.actor.send({ type: 'CONNECT' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe' }); // connected.idle

  h.actor.send({ type: 'POLL.TICK' });               // poll in flight
  assert.deepEqual(h.value(), { connected: 'awaiting' });
  h.actor.send({ type: 'ELMO.TIMEOUT' });            // miss 1 -> back to idle
  assert.deepEqual(h.value(), { connected: 'idle' });
  assert.equal(h.ctx().missCount, 1);

  h.actor.send({ type: 'POLL.TICK' });               // poll in flight again
  h.actor.send({ type: 'ELMO.TIMEOUT' });            // miss 2 -> offline
  assert.equal(h.value(), 'offline');
});

test('offline recovers and resets miss count on CONNECT + probe reply', () => {
  const h = makeHarness({ maxMisses: 1, startNow: 500 });
  h.actor.send({ type: 'CONNECT' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe' });
  h.actor.send({ type: 'POLL.TICK' });
  h.actor.send({ type: 'ELMO.TIMEOUT' }); // maxMisses=1 -> offline immediately
  assert.equal(h.value(), 'offline');

  h.actor.send({ type: 'CONNECT' });
  assert.equal(h.value(), 'connecting');
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe2' });
  assert.deepEqual(h.value(), { connected: 'idle' });
  assert.equal(h.ctx().missCount, 0);
});

test('connect enqueues one full-state initialization poll when enabled', () => {
  const h = makeHarness({ initialFullState: true });
  h.actor.send({ type: 'CONNECT' });
  assert.deepEqual(h.calls.sendCmd, ['TM']);

  h.actor.send({ type: 'ELMO.RESP', raw: 'TM;1;' });
  assert.deepEqual(h.value(), { connected: 'awaiting' });
  assert.equal(h.ctx().inFlight.pollRole, 'full_state');
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'MS');

  h.calls.forwardResp.length = 0;
  feedFullStatePoll(h);
  assert.equal(h.calls.forwardResp.length, 1);
  assert.equal(h.calls.forwardResp[0].topic, 'poll_state');
  assert.equal(h.ctx().resolution, 'low');
});

test('POLL.TICK enqueues a lean poll (no ack on poll response)', () => {
  const h = makeHarness({ startNow: 500 }); // < statePeriodMs since lastExtendedAt=0 -> lean
  h.actor.send({ type: 'CONNECT' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe' });
  assert.deepEqual(h.value(), { connected: 'idle' });

  h.actor.send({ type: 'POLL.TICK' });
  assert.deepEqual(h.value(), { connected: 'awaiting' });
  assert.equal(h.ctx().inFlight.kind, 'poll');
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'TM'); // first atomic command

  h.calls.forwardResp.length = 0;
  feedDataPoll(h);
  assert.deepEqual(h.value(), { connected: 'idle' });
  assert.equal(acked(h.calls).length, 0); // polls are not acked
  assert.equal(h.calls.forwardResp[0].topic, 'poll_data'); // restored logical topic
  assert.equal(h.calls.forwardResp[0].raw, 'TM;1;PX;2;VX;0;'); // reassembled from atomic parts
});

test('POLL.TICK enqueues an extended poll past statePeriod and records lastExtendedAt', () => {
  const h = makeHarness({ startNow: 2000 }); // >= statePeriodMs since lastExtendedAt=0
  h.actor.send({ type: 'CONNECT' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe' });

  h.actor.send({ type: 'POLL.TICK' });
  assert.equal(h.ctx().inFlight.pollRole, 'data');
  assert.equal(h.ctx().queue.length, 1);
  assert.equal(h.ctx().queue[0].pollRole, 'state');
  assert.deepEqual(h.ctx().queue[0].cmds, ['MO', 'SO', 'SR', 'MS', 'OL[1]', 'VH[2]']);
  assert.equal(h.ctx().lastExtendedAt, 2000);

  feedDataPoll(h);
  // After data poll completes, the state poll's first atomic command is sent.
  const cmd = h.calls.sendCmd[h.calls.sendCmd.length - 1];
  assert.equal(cmd, 'MO');
});

test('fast raw polling uses TM/PX data poll and keeps the periodic state poll', () => {
  const h = makeHarness({
    startNow: 2000,
    pollConfig: {
      isRecording: true,
      isRecordingRaw: true,
      rawDataEnabled: true,
      fastRawPollHz: 30,
    },
  });
  h.actor.send({ type: 'CONNECT' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe' });

  h.actor.send({ type: 'POLL.TICK' });
  assert.equal(h.ctx().inFlight.pollRole, 'fast_data');
  assert.deepEqual(h.ctx().inFlight.cmds, ['TM', 'PX']);
  assert.equal(h.ctx().inFlight.priority, 2.5);
  assert.equal(h.ctx().lastFastPollStartedAt, 2000);
  assert.equal(h.ctx().queue.length, 1); // MO/SO/SR/MS still refreshed at statePeriod during raw recording
  assert.equal(h.ctx().queue[0].pollRole, 'state');
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'TM');

  h.calls.forwardResp.length = 0;
  feedFastDataPoll(h, { tm: 'TM;100;', px: 'PX;-10;' });
  assert.equal(h.calls.forwardResp.length, 1);
  assert.equal(h.calls.forwardResp[0].topic, 'poll_data');
  assert.equal(h.calls.forwardResp[0].raw, 'TM;100;PX;-10;');
});

test('low resolution uses 10 Hz TM/PX poll for derived velocity without raw recording', () => {
  const h = makeHarness({
    startNow: 2000,
    resolution: 'low',
    pollConfig: {
      isRecording: false,
      isRecordingRaw: false,
      rawDataEnabled: false,
      lowVelocityPollHz: 10,
    },
  });
  h.actor.send({ type: 'CONNECT' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe' });

  h.actor.send({ type: 'POLL.TICK' });
  assert.equal(h.ctx().fastRawActive, false);
  assert.equal(h.ctx().lowVelocityPollActive, true);
  assert.equal(h.ctx().inFlight.pollRole, 'fast_data');
  assert.deepEqual(h.ctx().inFlight.cmds, ['TM', 'PX']);
  assert.equal(h.ctx().queue.length, 1);
  assert.equal(h.ctx().queue[0].pollRole, 'state');
});

test('full-state low range response activates low velocity poll path', () => {
  const h = makeHarness({ startNow: 2000, initialFullState: true });
  h.actor.send({ type: 'CONNECT' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'TM;1;' });
  feedFullStatePoll(h, { ol1: 'OL[1];1;' });

  assert.equal(h.ctx().resolution, 'low');
  assert.equal(h.ctx().lowVelocityPollActive, true);
  assert.equal(h.ctx().vh2, 6553600);

  // The one-shot init_params poll (KP[2]) queued on connect goes out right after full-state.
  assert.equal(h.ctx().inFlight.pollRole, 'init_params');
  h.actor.send({ type: 'ELMO.RESP', raw: 'KP[2];0.00001;' });
  assert.equal(h.ctx().kp2, 0.00001);

  h.actor.send({ type: 'POLL.TICK' });
  assert.equal(h.ctx().inFlight.pollRole, 'fast_data');
  assert.deepEqual(h.ctx().inFlight.cmds, ['TM', 'PX']);
});

test('fast raw polling stays on TM/PX at 30 Hz', () => {
  const h = makeHarness({
    startNow: 2000,
    pollConfig: {
      isRecording: true,
      isRecordingRaw: true,
      rawDataEnabled: true,
      fastRawPollHz: 30,
      fastStableSamples: 2,
      fastStableToleranceTicks: 0,
    },
  });
  h.actor.send({ type: 'CONNECT' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe' });

  h.actor.send({ type: 'POLL.TICK' });
  assert.equal(h.ctx().inFlight.pollRole, 'fast_data');
  assert.deepEqual(h.ctx().inFlight.cmds, ['TM', 'PX']);
  feedFastDataPoll(h, { tm: 'TM;100;', px: 'PX;3;' });
  assert.equal(h.calls.forwardResp.length, 1);
  assert.equal(h.calls.forwardResp[0].topic, 'poll_data');
  assert.equal(h.calls.forwardResp[0].raw, 'TM;100;PX;3;');
});

test('invalid fast poll part emits bad frame and schedules full-state diagnostics', () => {
  const h = makeHarness({
    startNow: 2000,
    pollConfig: {
      isRecording: true,
      isRecordingRaw: true,
      rawDataEnabled: true,
      fastRawPollHz: 30,
    },
  });
  h.actor.send({ type: 'CONNECT' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe' });
  h.actor.send({ type: 'POLL.TICK' });
  assert.equal(h.ctx().inFlight.pollRole, 'fast_data');

  // We asked for TM (part 0), got a stale/cross-attributed PX datagram instead.
  h.actor.send({ type: 'ELMO.RESP', raw: 'PX;2;' });
  assert.equal(badPoll(h.calls).length, 1);
  assert.equal(badPoll(h.calls)[0].role, 'fast_data');
  assert.deepEqual(badPoll(h.calls)[0].missing, ['tm']);
  assert.equal(badPoll(h.calls)[0].cmd, 'TM');
  assert.equal(h.ctx().inFlight.pollRole, 'full_state');
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'MS');
});

test('poll dedup: only one poll in flight/queue at a time', () => {
  const h = makeHarness({ startNow: 500 });
  h.actor.send({ type: 'CONNECT' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe' });

  h.actor.send({ type: 'POLL.TICK' }); // -> poll in flight (awaiting)
  assert.equal(h.ctx().inFlight.kind, 'poll');
  h.actor.send({ type: 'POLL.TICK' }); // deduped: inFlight is already a poll
  assert.equal(h.ctx().queue.length, 0);
});

test('ingests VX/OL[1] from a poll response and enables low-range 10 Hz cadence', () => {
  const { computePollDelayMs } = require('../src/poll');
  const h = makeHarness({ startNow: 500 });
  h.actor.send({ type: 'CONNECT' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe' });   // connected.idle
  h.actor.send({ type: 'POLL.TICK' });                  // lean poll in flight (awaiting)
  assert.equal(h.ctx().inFlight.kind, 'poll');

  // High speed (low range, 180 deg/s) — the VX part also carries OL[1] and MS scalars; the
  // reassembled raw includes everything and ingestResp picks it up.
  feedDataPoll(h, { vx: 'VX;-3276800;OL[1]=1;MS=0;' });
  const c = h.ctx();
  assert.equal(c.vx, -3276800);
  assert.equal(c.resolution, 'low');
  assert.equal(c.omegaSource, 'measured');
  assert.equal(computePollDelayMs(c), 100);
});

test('drops invalid data poll frames and emits POLL.BAD_FRAME', () => {
  const h = makeHarness({ startNow: 500 });
  h.actor.send({ type: 'CONNECT' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe' });
  h.actor.send({ type: 'POLL.TICK' });
  assert.equal(h.ctx().inFlight.pollRole, 'data');

  // First atomic part is 'TM'; reply with a stale fragment missing TM.
  h.actor.send({ type: 'ELMO.RESP', raw: 'VX;9.000000e+00;\r;' });
  assert.equal(h.calls.forwardResp.length, 0);
  assert.equal(badPoll(h.calls).length, 1);
  assert.deepEqual(badPoll(h.calls)[0].missing, ['tm']);
  assert.equal(badPoll(h.calls)[0].cmd, 'TM');
  assert.equal(h.ctx().tm, undefined);
});

test('forwards valid state poll frames on poll_state topic', () => {
  const h = makeHarness({ startNow: 2000 });
  h.actor.send({ type: 'CONNECT' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe' });
  h.actor.send({ type: 'POLL.TICK' });
  feedDataPoll(h);
  assert.equal(h.ctx().inFlight.pollRole, 'state');

  h.calls.forwardResp.length = 0;
  feedStatePoll(h);
  assert.equal(h.calls.forwardResp.length, 1);
  assert.equal(h.calls.forwardResp[0].topic, 'poll_state');
  assert.equal(h.calls.forwardResp[0].raw, 'MO;0;SO;0;SR;100663616;MS;3;OL[1];0;VH[2];34952533;');
  assert.equal(badPoll(h.calls).length, 0);
  assert.equal(h.ctx().ms, 3);
  assert.equal(h.ctx().mo, 0);
  assert.equal(h.ctx().so, 0);
  assert.equal(h.ctx().sr, 100663616);
});

test('ingests observed ELMO CR-separated scalar response and returns to measured speed', () => {
  const h = makeHarness({ startNow: 500 });
  h.actor.send({ type: 'CONNECT' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe' });
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'jv', kind: 'cmd', cmd: 'JV=1', meta: { setpointDegS: 360 } } });
  assert.equal(h.ctx().omegaSource, 'setpoint');

  h.actor.send({ type: 'ELMO.RESP', raw: 'ok' }); // command ack -> dispatch -> poll can run
  h.actor.send({ type: 'POLL.TICK' });
  feedDataPoll(h, { vx: 'VX\r0.000000e+00;OL[1]\r1;MS\r0;SO\r1;SR\r105120016;' });

  const c = h.ctx();
  assert.equal(c.vx, 0);
  assert.equal(c.resolution, 'low');
  assert.equal(c.ms, 0);
  assert.equal(c.so, 1);
  assert.equal(c.sr, 105120016);
  assert.equal(c.omegaSource, 'measured');
});

test('setpoint hint sets omegaSource before first VX poll', () => {
  const h = connectedWithCmd();
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'jv', kind: 'cmd', cmd: 'JV=1;BG', meta: { topic: 'set_velocity', setpointDegS: 360 } } });
  const c = h.ctx();
  assert.equal(c.omegaSource, 'setpoint');
  assert.equal(c.setpointDegS, 360);
});

test('MO command ack enqueues a minimal MO/SO/SR confirmation poll', () => {
  const h = connectedWithCmd();
  h.calls.forwardResp.length = 0;

  h.actor.send({ type: 'ELMO.RESP', raw: ';' });
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'mo', kind: 'cmd', cmd: 'MO=1', meta: { topic: 'motor_on' } } });
  h.actor.send({ type: 'ELMO.RESP', raw: 'MO;1;' });
  assert.deepEqual(h.value(), { connected: { waitingForSoReady: 'polling' } });
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'SO');

  h.actor.send({ type: 'ELMO.RESP', raw: 'SO;1;' });

  assert.equal(h.ctx().inFlight.pollRole, 'state');
  assert.deepEqual(h.ctx().inFlight.cmds, ['MO', 'SO', 'SR', 'MS', 'OL[1]', 'VH[2]']);
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'MO');

  h.calls.forwardResp.length = 0;
  feedStatePoll(h, { mo: 'MO;1;', so: 'SO;1;' });
  assert.equal(h.calls.forwardResp[0].topic, 'poll_state');
  assert.equal(h.calls.forwardResp[0].raw, 'MO;1;SO;1;SR;100663616;MS;3;OL[1];0;VH[2];34952533;');
});

test('OL command ack enqueues full-state confirmation poll', () => {
  const h = connectedWithCmd();
  h.actor.send({ type: 'ELMO.RESP', raw: ';' });
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'brake', kind: 'cmd', cmd: 'OL[2]=0', meta: { topic: 'bun_brake' } } });
  h.actor.send({ type: 'ELMO.RESP', raw: 'OL[2];0;' });

  assert.equal(h.ctx().inFlight.pollRole, 'full_state');
  assert.deepEqual(h.ctx().inFlight.cmds, ['MS', 'MO', 'SO', 'SR', 'AF', 'OL[1]', 'OL[2]', 'VH[2]']);
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'MS');
});

test('OL command with prior MO=0 still enqueues full-state confirmation poll', () => {
  const h = connectedWithCmd();
  h.actor.send({ type: 'ELMO.RESP', raw: ';' });
  h.actor.send({
    type: 'UI.CMD',
    envelope: { id: 'range', kind: 'cmd', cmd: 'MO=0;OL[1]=1;CA[18]=6553600', meta: { topic: 'set_resolution' } },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'MO;0;' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'OL[1];1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'CA[18];6553600;' });

  assert.equal(h.ctx().inFlight.pollRole, 'full_state');
  assert.deepEqual(h.ctx().inFlight.cmds, ['MS', 'MO', 'SO', 'SR', 'AF', 'OL[1]', 'OL[2]', 'VH[2]']);
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'MS');
});

test('startElmoTransport returns a started actor in offline with given resolution', () => {
  const actor = startElmoTransport({ sendCmd: () => {} }, { resolution: 'low' });
  assert.equal(actor.getSnapshot().value, 'offline');
  assert.equal(actor.getSnapshot().context.resolution, 'low');
  actor.stop();
});

test('operator stop aborts an in-flight poll immediately', () => {
  const h = makeHarness({ startNow: 500 });
  h.actor.send({ type: 'CONNECT' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe' }); // connected.idle

  h.actor.send({ type: 'POLL.TICK' }); // poll in flight (awaiting TM part)
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'cmdX', kind: 'cmd', cmd: 'ST', meta: { topic: 'drive_stop' } } });
  assert.equal(h.ctx().inFlight.id, 'cmdX');
  assert.equal(h.ctx().queue.length, 0);
  assert.equal(h.calls.sendCmd[h.calls.sendCmd.length - 1], 'ST');
  assert.equal(failed(h.calls).length, 0);
});

test('LEAN_POLL constant lists the data fields', () => {
  // Vestigial display constant; the transport sends data poll as atomic TM, PX, VX commands.
  assert.equal(LEAN_POLL, 'TM;PX;VX;');
});

test('SO wait re-polls SO after a lost reply datagram instead of waiting for the SO timeout', () => {
  const h = makeHarness({ motionPollDelayMs: 5 });
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'mo', kind: 'cmd', cmd: 'MO=1', meta: { topic: 'motor_on' } } });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'MO;1;' });
  assert.deepEqual(h.value(), { connected: { waitingForSoReady: 'polling' } });
  const sent = h.calls.sendCmd.length;

  h.actor.send({ type: 'ELMO.TIMEOUT' });
  assert.deepEqual(h.value(), { connected: { waitingForSoReady: 'polling' } });
  assert.equal(h.calls.sendCmd.length, sent + 1);
  assert.equal(h.calls.sendCmd.at(-1), 'SO');
  assert.equal(h.ctx().missCount, 1);
  assert.equal(failed(h.calls).length, 0);

  h.actor.send({ type: 'ELMO.RESP', raw: 'SO;1;' });
  assert.equal(h.ctx().missCount, 0);
  assert.equal(acked(h.calls).at(-1).id, 'mo');
});

test('motion wait tolerates lost datagrams up to motionMaxMisses before the safety stop', async () => {
  const h = makeHarness({ motionPollDelayMs: 5, motionDoneTimeoutMs: 100000, maxMisses: 3 });
  h.actor.send({
    type: 'UI.CMD',
    envelope: { id: 'init', kind: 'cmd', cmd: 'PR=1;BG', meta: { topic: 'driveInit', waitForMotionDone: true } },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'PR;1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: ';' });
  assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });

  for (let i = 1; i <= 5; i++) {
    h.actor.send({ type: 'ELMO.TIMEOUT' });
    assert.deepEqual(h.value(), { connected: 'motionPollPause' }, 'miss #' + i + ' must only pause');
    assert.equal(h.ctx().missCount, i);
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });
  }
  assert.equal(failed(h.calls).length, 0);
  assert.ok(!h.calls.sendCmd.includes('ST'));

  h.actor.send({ type: 'ELMO.TIMEOUT' });
  assert.equal(h.value(), 'offline');
  assert.equal(failed(h.calls).at(-1).reason, 'motion_timeout');
  assert.deepEqual(h.calls.sendCmd.slice(-2), ['ST', 'MO=0']);
});

test('motion poll frame carries SR for homing bit-7 tracking', () => {
  const h = makeHarness({ motionPollDelayMs: 5, motionDoneTimeoutMs: 100000 });
  h.actor.send({
    type: 'UI.CMD',
    envelope: { id: 'init', kind: 'cmd', cmd: 'PR=1;BG', meta: { topic: 'driveInit', waitForMotionDone: true } },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'PR;1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: ';' });
  assert.equal(h.ctx().motionPollCmds.at(-1), 'SR');
  feedMotionStatusPoll(h, { ms: 'MS;2;', sr: 'SR;128;' });
  assert.equal(h.ctx().sr, 128);
  assert.equal(h.calls.forwardResp.at(-1).raw, 'MS;2;TM;100;PX;10;VX;1;SR;128;');
});

test('waitForMotionDone ignores MS=0 before meta.minMotionMs has elapsed', async () => {
  const h = makeHarness({ motionPollDelayMs: 5, motionDoneTimeoutMs: 100000, startNow: 10000 });
  h.actor.send({
    type: 'UI.CMD',
    envelope: { id: 'init', kind: 'cmd', cmd: 'PR=1;BG', meta: { topic: 'driveInit', waitForMotionDone: true, minMotionMs: 3000 } },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'PR;1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: ';' });
  assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });

  h.setClock(10500);
  feedMotionStatusPoll(h, { ms: 'MS;0;' });
  assert.equal(completed(h.calls).length, 0, 'stale MS=0 right after BG must not complete');
  assert.deepEqual(h.value(), { connected: 'motionPollPause' });
  await new Promise((resolve) => setTimeout(resolve, 15));

  h.setClock(14000);
  feedMotionStatusPoll(h, { ms: 'MS;0;' });
  assert.equal(completed(h.calls).at(-1).id, 'init');
});

test('motor_on with a leading ST does not preempt an in-flight command', () => {
  const h = connectedWithCmd();
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'mo', kind: 'cmd', cmd: 'ST;MO=1;MO;SO;SR', meta: { topic: 'motor_on' } } });
  assert.equal(h.ctx().inFlight.id, 'cmdA');
  assert.equal(failed(h.calls).length, 0);
  assert.equal(h.ctx().queue[0].id, 'mo');
  assert.equal(h.ctx().queue[0].priority, 3);
});

test('lost reply to a setter part of a motion batch re-sends the part instead of failing the homing', () => {
  const h = makeHarness({ motionPollDelayMs: 5, motionDoneTimeoutMs: 100000 });
  h.actor.send({
    type: 'UI.CMD',
    envelope: { id: 'init', kind: 'cmd', cmd: 'HM[1]=1;PR=1;BG', meta: { topic: 'driveInit', waitForMotionDone: true } },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  assert.equal(h.calls.sendCmd.at(-1), 'HM[1]=1');
  h.actor.send({ type: 'ELMO.TIMEOUT' });              // HM[1]=1 echo lost
  assert.equal(h.calls.sendCmd.at(-1), 'HM[1]=1', 'the same part is sent again');
  assert.equal(failed(h.calls).length, 0);
  const lost = h.calls.emitEvent.filter((e) => e.type === 'CMD.PART_LOST');
  assert.equal(lost.length, 1);
  assert.equal(lost[0].cmd, 'HM[1]=1');
  assert.equal(lost[0].action, 'resend');
  h.actor.send({ type: 'ELMO.RESP', raw: 'HM[1];1;' });
  assert.equal(h.calls.sendCmd.at(-1), 'PR=1');
  assert.equal(h.ctx().missCount, 0);
});

test('lost BG echo of a motion batch enters the motion wait (the axis may already turn)', () => {
  const h = makeHarness({ motionPollDelayMs: 5, motionDoneTimeoutMs: 100000 });
  h.actor.send({
    type: 'UI.CMD',
    envelope: { id: 'init', kind: 'cmd', cmd: 'HM[1]=1;PR=1;BG', meta: { topic: 'driveInit', waitForMotionDone: true } },
  });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'HM[1];1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'PR;1;' });
  assert.equal(h.calls.sendCmd.at(-1), 'BG');
  h.calls.forwardResp.length = 0;
  h.actor.send({ type: 'ELMO.TIMEOUT' });              // BG echo lost
  assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });
  assert.equal(h.calls.sendCmd.filter((c) => c === 'BG').length, 1, 'BG is never re-sent');
  assert.equal(h.calls.sendCmd.at(-1), 'MS');
  assert.equal(failed(h.calls).length, 0);
  assert.equal(h.calls.emitEvent.filter((e) => e.type === 'CMD.PART_LOST').at(-1).action, 'motion_wait');
  assert.equal(h.calls.forwardResp[0].topic, 'driveInit', 'collected echoes still reach the parser');
  feedMotionStatusPoll(h, { ms: 'MS;2;' });
  assert.deepEqual(h.value(), { connected: 'motionPollPause' });
  assert.equal(failed(h.calls).length, 0);
});

test('a plain command batch (no motion wait) still fails on a lost reply', () => {
  const h = makeHarness({});
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'c', kind: 'cmd', cmd: 'SP=1;AC=2', meta: { topic: 'set_motion' } } });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.TIMEOUT' });
  assert.equal(failed(h.calls).at(-1).reason, 'timeout');
  assert.equal(h.calls.emitEvent.filter((e) => e.type === 'CMD.PART_LOST').length, 0);
});

function startScenarioMotion({ homing = false, target = -10, initialVx = 0, loseEcho = false } = {}) {
  const clock = new SimulatedClock();
  clock.increment(1000);
  const h = makeHarness({ clock, timeoutMs: 1000 });
  const meta = homing
    ? { topic: 'driveInit', homing: true, homingSrBit: 7, waitForMotionDone: true }
    : { topic: 'set_jp', targetVelocity: target };
  const setup = homing ? ['HM[1]=1', 'SR', 'PR=100'] : ['AC=5', 'JP=' + target];
  const cmds = [...setup, 'PX', 'VX', 'BG', ...(homing ? [] : ['JP', 'MS', 'VX'])];
  const reply = raw => h.actor.send({ type: 'ELMO.RESP', raw });
  h.actor.send({ type: 'UI.CMD', envelope: { cmds, meta: { ...meta, verifyMotionStart: true } } });
  reply('probe-ok');
  for (const cmd of setup) {
    assert.equal(h.calls.sendCmd.at(-1), cmd);
    reply(cmd === 'SR' ? 'SR;128;' : cmd + ';');
  }
  reply('PX;100;');
  reply('VX;' + initialVx + ';');
  assert.equal(h.calls.sendCmd.at(-1), 'BG');
  if (loseEcho) clock.increment(1000);
  else reply(';');
  function sample(fields = {}) {
    const values = { MO: 1, SO: 1, MS: 0, TM: clock.now(), PX: 100, VX: initialVx, SR: homing ? 128 : 0, ...fields };
    for (const [key, value] of Object.entries(values)) {
      assert.equal(h.calls.sendCmd.at(-1), key);
      reply(key + ';' + value + ';');
    }
  }
  return { ...h, clock, sample, reply, bgCount: () => h.calls.sendCmd.filter(cmd => cmd === 'BG').length };
}

test('lost scenario BG retries after 5 s at rest; velocity feedback releases the original command once', () => {
  const h = startScenarioMotion({ loseEcho: true });
  h.reply('BG;'); // late echo is not the requested MO frame
  h.sample();
  h.clock.increment(4999);
  h.sample();
  assert.equal(h.bgCount(), 1);
  h.clock.increment(500);
  h.sample();
  assert.equal(h.bgCount(), 2);
  assert.equal(h.calls.emitEvent.at(-1).type, 'CMD.MOTION_RETRY');
  h.reply(';');
  h.sample({ PX: 99, VX: -2, MS: 2 });
  assert.equal(h.calls.sendCmd.at(-1), 'JP');
  h.reply('JP;-10;'); h.reply('MS;2;'); h.reply('VX;-2;');
  assert.equal(acked(h.calls).length, 1);
  assert.equal(failed(h.calls).length, 0);
  assert.equal(h.calls.sendCmd.filter(c => c === 'JP=-10').length, 1);
});

test('lost homing BG echo with travel or a captured index never repeats the relative movement', () => {
  for (const fields of [{ PX: 102, MS: 2 }, { SR: 0 }]) {
    const h = startScenarioMotion({ homing: true, loseEcho: true });
    h.sample(fields);
    assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });
    assert.equal(h.bgCount(), 1);
    assert.equal(h.calls.sendCmd.filter(c => c === 'PR=100').length, 1);
  }
});

test('stationary armed homing retries BG twice then fails and stops without re-arming PR/HM', () => {
  const h = startScenarioMotion({ homing: true });
  for (let i = 0; i < 3; i++) {
    h.sample();
    h.clock.increment(5000);
    h.sample();
    if (i < 2) { assert.equal(h.calls.sendCmd.at(-1), 'BG'); h.reply(';'); }
  }
  assert.equal(h.bgCount(), 3);
  assert.equal(h.calls.sendCmd.filter(c => c === 'HM[1]=1').length, 1);
  assert.equal(completed(h.calls).length, 0);
  assert.equal(failed(h.calls).at(-1).reason, 'motion_start_timeout');
  assert.deepEqual(h.calls.sendCmd.slice(-2), ['ST', 'MO=0']);
});

test('stop, drive fault and missing fresh telemetry prevent a delayed BG', () => {
  const stopped = startScenarioMotion();
  stopped.sample();
  stopped.actor.send({ type: 'UI.CMD', envelope: { cmd: 'ST', meta: { topic: 'drive_stop' } } });
  stopped.clock.increment(20000);
  assert.equal(stopped.bgCount(), 1);
  assert.equal(failed(stopped.calls)[0].reason, 'operator_aborted');

  const fault = startScenarioMotion();
  fault.sample({ SR: 7 });
  assert.equal(failed(fault.calls)[0].reason, 'drive_unavailable');
  assert.equal(fault.bgCount(), 1);

  const stale = startScenarioMotion();
  stale.sample({ TM: 99 });
  stale.clock.increment(6000);
  stale.sample({ TM: 99 });
  stale.clock.increment(14000);
  assert.equal(stale.bgCount(), 1);
  assert.equal(failed(stale.calls)[0].reason, 'motion_start_timeout');
});

test('reversing and zero setpoints recognise deceleration without replaying BG', () => {
  for (const target of [-100, 0]) {
    const h = startScenarioMotion({ initialVx: 100, target });
    h.sample({ VX: 90, PX: 120, MS: 2 });
    assert.equal(h.calls.sendCmd.at(-1), 'JP');
    assert.equal(h.bgCount(), 1);
  }
});

test('a partial poll that saw homing travel prevents a later BG, even if PX returns to its baseline', () => {
  const h = startScenarioMotion({ homing: true });
  for (const raw of ['MO;1;', 'SO;1;', 'MS;2;', 'TM;1;', 'PX;101;']) h.reply(raw);
  h.actor.send({ type: 'ELMO.TIMEOUT' });
  h.clock.increment(5500);
  h.sample();
  assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });
  assert.equal(h.bgCount(), 1);
});

test('a lost scenario speed setter is resent before BG; an explicit rejection stops the command', () => {
  const h = makeHarness();
  h.actor.send({ type: 'UI.CMD', envelope: { cmds: ['JV=10', 'PX', 'VX', 'BG', 'MS'], meta: {
    topic: 'set_jv', verifyMotionStart: true, targetVelocity: 10,
  } } });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.TIMEOUT' });
  assert.deepEqual(h.calls.sendCmd.slice(-2), ['JV=10', 'JV=10']);
  h.actor.send({ type: 'ELMO.RESP', raw: ':?' });
  assert.equal(failed(h.calls).at(-1).reason, 'command_rejected');
  assert.ok(!h.calls.sendCmd.includes('BG'));
});

test('motor_on: MO=1 rejected with "?" fails at once, stops the drive and drops queued motion starts (stand 2026-11-12)', () => {
  const h = makeHarness({ motionPollDelayMs: 5 });
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'on', kind: 'cmd', cmd: 'ST;MO=1;MO;SO;SR', meta: { topic: 'motor_on' } } });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'ST;' });
  assert.equal(h.calls.sendCmd.at(-1), 'MO=1');
  // the operator presses "set speed" while ON is still in flight
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'jv', kind: 'cmd', cmd: 'AC=1;DC=1;JV=1000;BG;JV;JP', meta: { topic: 'set_jv' } } });
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'sp', kind: 'cmd', cmd: 'SP=5;AC=1;DC=1;SP;AC;DC', meta: { topic: 'set_motion_params' } } });
  h.actor.send({ type: 'ELMO.RESP', raw: 'MO=1;?;' });
  const f = failed(h.calls);
  assert.equal(f.find((e) => e.id === 'on').reason, 'motor_on_rejected');
  assert.equal(f.find((e) => e.id === 'jv').reason, 'motor_not_on');
  assert.ok(!f.some((e) => e.id === 'sp'), 'parameter writes stay queued');
  assert.ok(h.calls.sendCmd.includes('MO=0'));
  assert.ok(!h.calls.sendCmd.includes('JV=1000'), 'JV/BG never runs');
  assert.ok(!h.calls.sendCmd.some((c) => c === 'SO'), 'no 30 s SO wait');
  assert.ok(h.calls.emitEvent.some((e) => e.type === 'CMD.PART_REJECTED' && e.cmd === 'MO=1'));
});

test('motor_on: amplifier fault in SR during the SO wait ends the wait after two reads', () => {
  const h = makeHarness({ motionPollDelayMs: 5, soReadyTimeoutMs: 600000 });
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'on', kind: 'cmd', cmd: 'ST;MO=1;MO;SO;SR', meta: { topic: 'motor_on' } } });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'ST;' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'MO=1;' });
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'jv', kind: 'cmd', cmd: 'JV=1000;BG', meta: { topic: 'set_jv' } } });
  h.actor.send({ type: 'ELMO.RESP', raw: 'SO;0;' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'SR;5;' });           // first faulty read: not trusted yet
  assert.deepEqual(h.value(), { connected: { waitingForSoReady: 'pause' } });
  assert.equal(failed(h.calls).length, 0);
  return new Promise((resolve) => setTimeout(resolve, 20)).then(() => {
    h.actor.send({ type: 'ELMO.RESP', raw: 'SO;0;' });
    h.actor.send({ type: 'ELMO.RESP', raw: 'SR;5;' });
    const on = failed(h.calls).find((e) => e.id === 'on');
    assert.equal(on.reason, 'drive_fault');
    assert.equal(on.code, 5);
    assert.equal(failed(h.calls).find((e) => e.id === 'jv').reason, 'motor_not_on');
    assert.deepEqual(h.calls.sendCmd.slice(-2), ['ST', 'MO=0']);
  });
});

test('motor_on: a single faulty SR read followed by a clean one keeps waiting for SO', async () => {
  const h = makeHarness({ motionPollDelayMs: 5, soReadyTimeoutMs: 600000 });
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'on', kind: 'cmd', cmd: 'MO=1;SO', meta: { topic: 'motor_on' } } });
  h.actor.send({ type: 'ELMO.RESP', raw: 'probe-ok' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'MO=1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'SO;0;' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'SR;5;' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  h.actor.send({ type: 'ELMO.RESP', raw: 'SO;0;' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'SR;0;' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  h.actor.send({ type: 'ELMO.RESP', raw: 'SO;0;' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'SR;5;' });
  assert.equal(failed(h.calls).length, 0, 'the fault counter restarts after a clean SR');
  await new Promise((resolve) => setTimeout(resolve, 20));
  h.actor.send({ type: 'ELMO.RESP', raw: 'SO;1;' });
  h.actor.send({ type: 'ELMO.RESP', raw: 'SO;1;' });
  assert.equal(acked(h.calls).at(-1).id, 'on');
});

// ---------------------------------------------------------------------------------------------
// Homing arming check (stand 2026-12-11): the drive echoed HM[1]=1, SR bit 7 stayed 0 and the
// axis made a full revolution with the search inactive. Replies use the stand form PARAM<CR>VALUE.
// ---------------------------------------------------------------------------------------------
const HOMING_BATCH = ['PX', 'HM[1]=0', 'HM[3]=3', 'HM[4]=2', 'HM[5]=0', 'HM[1]=1', 'PX', 'SR', 'SP=5', 'AC=1', 'DC=1', 'PR=100', 'SR', 'BG'];

// srValues: the SR value for each SR read, in order (the last one repeats). 144 = SO + bit 7.
function startHomingBatch({ srValues, cmds = HOMING_BATCH, meta = {}, effects = {} }) {
  const clock = new SimulatedClock();
  clock.increment(1000);
  const h = makeHarness({ clock, timeoutMs: 1000, motionPollDelayMs: 500, ...effects });
  let srRead = 0;
  let pxRead = 0;
  const reply = (raw) => h.actor.send({ type: 'ELMO.RESP', raw });
  // Answer the part in flight like the drive. Returns the command that was answered.
  function answer() {
    const cmd = h.calls.sendCmd.at(-1);
    if (cmd === 'SR') reply('SR\r' + srValues[Math.min(srRead++, srValues.length - 1)] + ';');
    else if (cmd === 'PX') reply('PX\r' + (pxRead++ === 0 ? 2912711 : 0) + ';');
    else if (cmd === 'SO') reply('SO\r1;');
    else reply(cmd + ';');
    return cmd;
  }
  // Answer parts until `stop` is the part in flight, or the transport stops sending.
  function runUntil(stop, limit = 60) {
    for (let i = 0; i < limit; i++) {
      if (h.calls.sendCmd.at(-1) === stop) return true;
      const before = h.calls.sendCmd.length;
      answer();
      if (h.calls.sendCmd.length === before) return false;
    }
    throw new Error('runUntil: limit');
  }
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'init', kind: 'cmd', cmds, meta: { topic: 'driveInit', homing: true, homingSrBit: 7, waitForMotionDone: true, ...meta } } });
  reply('probe-ok');
  const count = (cmd) => h.calls.sendCmd.filter((c) => c === cmd).length;
  const rearms = () => h.calls.emitEvent.filter((e) => e.type === 'CMD.HOMING_REARM');
  const unarmed = () => h.calls.emitEvent.filter((e) => e.type === 'CMD.HOMING_UNARMED');
  return { ...h, clock, reply, answer, runUntil, count, rearms, unarmed };
}

test('homing: an SR bit that is late gets one re-read after the settle time, no second HM[1]=1', () => {
  const h = startHomingBatch({ srValues: [16, 144] });
  assert.equal(h.runUntil('SR'), true);
  const sent = h.calls.sendCmd.length;
  h.answer();                                   // SR = 16: bit 7 is 0
  assert.deepEqual(h.value(), { connected: 'homingArmSettle' });
  assert.equal(h.calls.sendCmd.length, sent, 'nothing is sent during the settle time');
  h.clock.increment(99);
  assert.equal(h.calls.sendCmd.length, sent);
  h.clock.increment(1);
  assert.equal(h.calls.sendCmd.at(-1), 'SR', 'the same SR read is sent again');
  h.answer();                                   // SR = 144: armed
  assert.equal(h.calls.sendCmd.at(-1), 'SP=5');
  assert.equal(h.count('HM[1]=1'), 1);
  assert.equal(h.rearms().length, 0);
  assert.equal(h.runUntil('BG'), true);
  h.answer();
  assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });
  assert.equal(failed(h.calls).length, 0);
});

test('homing: SR bit 7 stays 0 after HM[1]=1 -> the arming sequence is repeated from HM[1]=0, then the revolution starts', () => {
  const h = startHomingBatch({ srValues: [16, 16, 144] });
  h.runUntil('SR'); h.answer();                 // 16
  h.clock.increment(100); h.answer();           // re-read: 16 -> re-arm
  assert.deepEqual(h.value(), { connected: 'homingArmSettle' });
  assert.equal(h.rearms().length, 1);
  const evt = h.rearms()[0];
  assert.equal(evt.attempt, 1);
  assert.equal(evt.limit, 3);
  assert.equal(evt.sr, 16);
  assert.equal(evt.bit, 7);
  assert.equal(evt.pxBefore, 2912711, 'PX read before HM[1]=1');
  assert.equal(evt.pxAfter, 0, 'PX read after HM[1]=1');
  assert.equal(evt.topic, 'driveInit');
  h.clock.increment(100);
  assert.equal(h.calls.sendCmd.at(-1), 'HM[1]=0', 'the batch goes back to HM[1]=0: the sequence of a second search');
  assert.equal(h.runUntil('BG'), true);
  assert.equal(h.count('HM[1]=0'), 2);
  assert.equal(h.count('HM[3]=3'), 2);
  assert.equal(h.count('HM[1]=1'), 2);
  assert.equal(h.count('PX'), 3, 'PX: before the sequence, and after each HM[1]=1');
  assert.equal(h.count('PR=100'), 1);
  assert.equal(h.count('BG'), 1);
  h.calls.forwardResp.length = 0;
  h.answer();                                   // BG echo
  assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });
  const raw = h.calls.forwardResp[0].raw;
  assert.equal(raw.split('HM[1]=1').length - 1, 1, 'the forwarded echoes hold one pass only: ' + raw);
  assert.equal(raw.split('HM[1]=0').length - 1, 1, raw);
  assert.ok(raw.indexOf('PX\r2912711;') === 0, 'the PX read before the sequence is kept: ' + raw);
  assert.ok(!/SR\r16;/.test(raw), 'the SR reads of the failed pass are dropped: ' + raw);
  assert.ok(/SR\r144;/.test(raw));
  assert.equal(failed(h.calls).length, 0);
});

test('homing: a batch without HM[1]=0 repeats from HM[1]=1', () => {
  const cmds = ['HM[3]=3', 'HM[1]=1', 'SR', 'PR=100', 'BG'];
  const h = startHomingBatch({ srValues: [16, 16, 144], cmds });
  h.runUntil('SR'); h.answer();
  h.clock.increment(100); h.answer();
  h.clock.increment(100);
  assert.equal(h.calls.sendCmd.at(-1), 'HM[1]=1');
  assert.equal(h.runUntil('BG'), true);
  assert.equal(h.count('HM[3]=3'), 1);
  assert.equal(h.count('HM[1]=1'), 2);
  assert.equal(h.rearms()[0].pxBefore, undefined, 'no PX read in the batch');
});

test('homing, operator search: the search never arms -> CMD.HOMING_UNARMED, the revolution runs as before the check existed', () => {
  const h = startHomingBatch({ srValues: [16] });
  for (let i = 0; i < 40; i++) {
    if (h.runUntil('BG')) break;
    h.clock.increment(100);
  }
  assert.equal(h.count('HM[1]=1'), 4, 'the first try and 3 repeats');
  assert.equal(h.rearms().length, 3);
  assert.equal(h.unarmed().length, 1);
  const evt = h.unarmed()[0];
  assert.equal(evt.attempts, 4);
  assert.equal(evt.sr, 16);
  assert.equal(evt.bit, 7);
  assert.equal(evt.topic, 'driveInit');
  assert.equal(h.count('PR=100'), 1, 'the rest of the batch is sent once');
  assert.equal(h.count('SR'), 9, '8 reads for the 4 tries, then the read before BG decides nothing');
  assert.equal(h.count('BG'), 1);
  h.answer();                                   // BG echo
  assert.deepEqual(h.value(), { connected: 'waitingForMotionDone' });
  assert.equal(failed(h.calls).length, 0);
  assert.equal(h.unarmed().length, 1, 'reported once');
});

test('homing, scenario: the search never arms -> homing_not_armed before BG, the axis does not turn', () => {
  const cmds = HOMING_BATCH.slice(0, -1).concat(['PX', 'VX', 'BG']);
  const h = startHomingBatch({ srValues: [16], cmds, meta: { verifyMotionStart: true } });
  for (let i = 0; i < 40 && failed(h.calls).length === 0; i++) {
    if (!h.runUntil('BG')) h.clock.increment(100);
    else break;
  }
  assert.equal(h.count('BG'), 0, 'BG is never sent');
  assert.equal(h.count('PR=100'), 0);
  assert.equal(h.count('HM[1]=1'), 4, 'the first try and 3 repeats');
  assert.equal(h.rearms().length, 3);
  assert.deepEqual(h.rearms().map((e) => [e.pxBefore, e.pxAfter]), [[2912711, 0], [0, 0], [0, 0]],
    'PX before a repeat is the read after the previous HM[1]=1');
  const fail = failed(h.calls).at(-1);
  assert.equal(fail.reason, 'homing_not_armed');
  assert.equal(fail.beforeBg, true);
  assert.equal(fail.attempts, 4);
  assert.equal(fail.sr, 16);
  assert.equal(fail.topic, 'driveInit');
  assert.equal(h.unarmed().length, 0);
  assert.equal(h.count('ST'), 0, 'no stop: nothing moved, the motor stays as it was');
  assert.equal(h.count('MO=0'), 0);
  assert.deepEqual(h.value(), { connected: 'idle' });
  assert.equal(h.ctx().inFlight, null);
});

test('homing: the search drops out between HM[1]=1 and BG -> the second SR read arms it again', () => {
  // SR reads: after HM[1]=1 -> armed; before BG -> 0, re-read 0; after the repeat -> armed, armed.
  const h = startHomingBatch({ srValues: [144, 16, 16, 144, 144] });
  h.runUntil('SR'); h.answer();
  assert.equal(h.calls.sendCmd.at(-1), 'SP=5');
  h.runUntil('SR'); h.answer();                 // before BG: 16
  assert.deepEqual(h.value(), { connected: 'homingArmSettle' });
  h.clock.increment(100); h.answer();           // re-read: 16 -> re-arm
  assert.equal(h.rearms().length, 1);
  h.clock.increment(100);
  assert.equal(h.calls.sendCmd.at(-1), 'HM[1]=0');
  assert.equal(h.runUntil('BG'), true);
  assert.equal(h.count('BG'), 1);
  assert.equal(h.count('PR=100'), 2, 'the setters after HM[1]=1 are sent again');
  assert.equal(failed(h.calls).length, 0);
});

test('homing: a stop during the settle time ends the command; HM[1]=1 is not sent again', () => {
  const h = startHomingBatch({ srValues: [16] });
  h.runUntil('SR'); h.answer();
  assert.deepEqual(h.value(), { connected: 'homingArmSettle' });
  h.actor.send({ type: 'UI.CMD', envelope: { id: 'stop', kind: 'cmd', cmd: 'ST', meta: { topic: 'drive_stop' } } });
  assert.equal(failed(h.calls).at(-1).reason, 'operator_aborted');
  assert.equal(failed(h.calls).at(-1).id, 'init');
  assert.equal(h.calls.sendCmd.at(-1), 'ST');
  h.clock.increment(1000);
  assert.equal(h.count('HM[1]=1'), 1);
  assert.equal(h.count('BG'), 0);
});

test('homing: full init - the SO reply of MO=1 keeps its place when the batch goes back to HM[1]=0', () => {
  const cmds = ['MO=1', 'OL[1]', 'PX', 'HM[1]=0', 'HM[1]=1', 'PX', 'SR', 'PR=100', 'SR', 'BG'];
  const h = startHomingBatch({ srValues: [16, 16, 144], cmds, meta: { initMode: 'full' } });
  h.runUntil('SR'); h.answer();
  h.clock.increment(100); h.answer();
  assert.equal(h.rearms().length, 1);
  assert.equal(h.rearms()[0].pxBefore, 2912711);
  h.clock.increment(100);
  assert.equal(h.runUntil('BG'), true);
  h.calls.forwardResp.length = 0;
  h.answer();
  const raw = h.calls.forwardResp[0].raw;
  assert.ok(raw.indexOf('MO=1;') === 0, raw);
  assert.ok(/SO\r1;/.test(raw), 'the SO reply is kept: ' + raw);
  assert.ok(/OL\[1\];/.test(raw), raw);
  assert.equal(raw.split('HM[1]=1').length - 1, 1, raw);
  assert.equal(raw.split('HM[1]=0').length - 1, 1, raw);
  assert.equal(h.count('HM[1]=0'), 2);
  assert.equal(h.count('MO=1'), 1, 'MO=1 is not sent again');
});

test('homing: an SR read that does not parse, or a batch without meta.homing, decides nothing', () => {
  const h = startHomingBatch({ srValues: ['?'] });
  h.runUntil('SR'); h.answer();                 // "SR\r?;" - no number
  assert.equal(h.calls.sendCmd.at(-1), 'SP=5');
  assert.equal(h.rearms().length, 0);

  const plain = startHomingBatch({ srValues: [16], meta: { homing: false } });
  assert.equal(plain.runUntil('BG'), true);
  assert.equal(plain.count('HM[1]=1'), 1);
  assert.equal(plain.rearms().length, 0);
});
