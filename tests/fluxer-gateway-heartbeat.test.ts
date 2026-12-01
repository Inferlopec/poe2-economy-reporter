import assert from "node:assert/strict";
import { test } from "node:test";
import { FluxerGateway } from "../dist/fluxer/gateway.js";

class MockSocket extends EventTarget {
  sent: {op: number; d: unknown}[] = [];
  closed: number | null = null;
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  close(code = 1000) { this.closed = code; }
  emit(payload: unknown) { this.dispatchEvent(new MessageEvent("message", {data: JSON.stringify(payload)})); }
  closeWith(code: number) { this.dispatchEvent(new CloseEvent("close", {code})); }
}

const ready = {version: 1, user: {id: "102", bot: true}, session_id: "gateway-session"};
const turn = () => new Promise<void>(resolve => setImmediate(resolve));

function start(sockets: MockSocket[], interval: number,
  message: (data: Record<string, unknown>) => Promise<void> | undefined = () => undefined) {
  const controller = new AbortController();
  const gateway = new FluxerGateway({gateway: async () => ({
    url: new URL("wss://fluxer.example/gateway"), version: "test",
  })}, {
    token: "token", guild: "100", ready() {}, message, log() {},
    open() { const socket = new MockSocket(); sockets.push(socket); return socket; },
    wait: async () => {},
  });
  const worker = gateway.run(controller.signal);
  return {controller, worker, hello(socket: MockSocket) {
    socket.emit({op: 10, d: {heartbeat_interval: interval}});
  }};
}

test("server heartbeat near the Hello cadence is answered without a periodic timeout race", async t => {
  t.mock.timers.enable({apis: ["setTimeout", "setInterval", "Date"]});
  const sockets: MockSocket[] = [];
  const {controller, worker, hello} = start(sockets, 41_250);
  try {
    await turn();
    const socket = sockets[0]!;
    hello(socket);
    t.mock.timers.tick(41_248);
    socket.emit({op: 1, d: null});
    assert.deepEqual(socket.sent.slice(-1), [{op: 1, d: null}]);
    t.mock.timers.tick(2);
    assert.equal(socket.sent.filter(frame => frame.op === 1).length, 1);
    assert.equal(socket.closed, null);
    t.mock.timers.tick(1);
    socket.emit({op: 11});
    t.mock.timers.tick(14_999);
    assert.equal(socket.closed, null, "ACK must cancel its original deadline");
  } finally {
    controller.abort();
    await worker;
  }
});

test("a missing ACK deadline is independent of repeated server heartbeat requests", async t => {
  t.mock.timers.enable({apis: ["setTimeout", "setInterval", "Date"]});
  const sockets: MockSocket[] = [];
  const {controller, worker, hello} = start(sockets, 100);
  try {
    await turn();
    const socket = sockets[0]!;
    hello(socket);
    t.mock.timers.tick(100);
    assert.equal(socket.sent.at(-1)?.op, 1);
    t.mock.timers.tick(5_000);
    socket.emit({op: 1});
    t.mock.timers.tick(5_000);
    socket.emit({op: 1});
    t.mock.timers.tick(4_999);
    assert.equal(socket.closed, null);
    t.mock.timers.tick(1);
    assert.equal(socket.closed, 4000);
  } finally {
    controller.abort();
    await worker;
  }
});

test("close code 4009 resumes after the active command and replays only unprocessed commands", async t => {
  t.mock.timers.enable({apis: ["setTimeout", "setInterval", "Date"]});
  const sockets: MockSocket[] = [];
  const command = Promise.withResolvers<void>();
  const handled: unknown[] = [];
  const {controller, worker, hello} = start(sockets, 41_250, data => {
    handled.push(data.id);
    return data.id === "active" ? command.promise : undefined;
  });
  try {
    await turn();
    const first = sockets[0]!;
    hello(first);
    first.emit({op: 0, t: "READY", s: 7, d: ready});
    first.emit({op: 0, t: "MESSAGE_CREATE", s: 8, d: {id: "active"}});
    first.emit({op: 0, t: "MESSAGE_CREATE", s: 9, d: {id: "queued"}});
    await turn();
    first.emit({op: 1, d: null});
    assert.deepEqual(first.sent.at(-1), {op: 1, d: 7});
    first.closeWith(4009);
    await turn();
    assert.equal(sockets.length, 1);
    assert.deepEqual(handled, ["active"]);
    command.resolve();
    await turn();
    const second = sockets[1]!;
    hello(second);
    assert.deepEqual(second.sent[0], {
      op: 6, d: {token: "token", session_id: "gateway-session", seq: 8},
    });
    second.emit({op: 0, t: "MESSAGE_CREATE", s: 8, d: {id: "active"}});
    second.emit({op: 0, t: "MESSAGE_CREATE", s: 9, d: {id: "queued"}});
    second.emit({op: 0, t: "RESUMED", s: 9, d: {}});
    await turn();
    assert.deepEqual(handled, ["active", "queued"]);
    t.mock.timers.tick(15_000);
    assert.equal(second.closed, null, "the old socket's ACK timer must not leak into its replacement");
  } finally {
    command.resolve();
    controller.abort();
    await worker;
  }
});
