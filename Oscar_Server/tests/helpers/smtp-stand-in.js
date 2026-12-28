// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * A stand-in mail server for the tests, on the loopback address: the mail
 * library itself talks SMTP to it, so nothing of the library is replaced.
 * It takes one message per connection the way a relay does (greeting, EHLO,
 * STARTTLS, AUTH, MAIL FROM, RCPT TO, DATA, QUIT), keeps what the client
 * sent, and delivers nothing.
 *
 * smtpStandIn(options) answers the stand-in once it listens:
 *   starttls   { key, cert }: STARTTLS is offered, and no AUTH before it;
 *              with neither this nor tlsFirst the stand-in has no TLS: AUTH
 *              is offered at once and a STARTTLS command is refused (502)
 *   tlsFirst   { key, cert }: TLS from the first byte (SMTP_SECURE=true)
 *   mechanisms what AUTH offers (default PLAIN and LOGIN)
 *   accounts   { user: pass }: who may sign in (default: anyone)
 *   refused    recipients answered 550
 *   closeAt    the connection is closed without an answer at that moment:
 *              'connect', or a command's first word ('EHLO', 'MAIL', 'DATA'),
 *              or 'message' (once the message has arrived)
 *   port       the port it listens on (default: one the system chooses)
 *   address    the loopback address it listens on (default 127.0.0.1): one
 *              of 127.0.0.0/8, any other is refused
 *
 * stand.port       the port it listens on
 * stand.address    the address it listens on
 * stand.sessions   one entry per connection: { wire, user, pass, from, to,
 *                  message, tls }. wire is every line the client sent, in
 *                  order, with '(TLS starts)' where the connection became
 *                  encrypted; a line that carries a password is kept as the
 *                  client sent it, so that a test can say where it was sent.
 * stand.close()    closes it and every connection still open.
 */

const net = require('node:net');
const tls = require('node:tls');

const NAME = 'mail.stand-in.test';
const LOOPBACK = '127.0.0.1';
// An address of this machine alone: 127.0.0.0/8, written as four numbers.
const isLoopback = address => /^127(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(address);
const b64 = text => Buffer.from(text, 'base64').toString('utf8');
// What AUTH LOGIN asks, as SMTP writes it: the word in base64.
const asks = word => `334 ${Buffer.from(word).toString('base64')}`;
const addressOf = line => (/<([^>]*)>/.exec(line) || [null, ''])[1];

function capabilities(options, session) {
  const lines = [NAME, 'SIZE 10485760'];
  if (options.starttls && !session.tls) lines.push('STARTTLS');
  else lines.push(`AUTH ${(options.mechanisms || ['PLAIN', 'LOGIN']).join(' ')}`);
  return lines.map((line, i) => `250${i === lines.length - 1 ? ' ' : '-'}${line}`);
}

function signedIn(options, session) {
  const { accounts } = options;
  const ok = !accounts || (Object.hasOwn(accounts, session.user) && accounts[session.user] === session.pass);
  return ok ? '235 2.7.0 Authentication successful' : '535 5.7.8 Authentication credentials invalid';
}

// What a command is answered: lines to send, and what the connection does
// next. A Map: the word comes from the client, and is a command only if it is
// one of these.
const COMMANDS = new Map(Object.entries({
  EHLO: (options, session) => ({ lines: capabilities(options, session) }),
  STARTTLS: (options, session) => {
    // Asked of a mail server that has none, or a second time: refused.
    if (!options.starttls || session.tls) return { lines: ['502 5.5.1 Command not implemented'] };
    return { lines: ['220 2.0.0 Ready to start TLS'], then: 'tls' };
  },
  AUTH: (options, session, line) => {
    const [, mechanism, first] = line.split(' ');
    if (mechanism === 'PLAIN') {
      [, session.user, session.pass] = b64(first || '').split('\0');
      return { lines: [signedIn(options, session)] };
    }
    return { lines: [asks('Username:')], then: 'login-user' };
  },
  MAIL: (options, session, line) => { session.from = addressOf(line); return { lines: ['250 2.1.0 Ok'] }; },
  RCPT: (options, session, line) => {
    const address = addressOf(line);
    if ((options.refused || []).includes(address)) return { lines: [`550 5.1.1 <${address}>: Recipient address rejected`] };
    session.to.push(address);
    return { lines: ['250 2.1.5 Ok'] };
  },
  DATA: () => ({ lines: ['354 End data with <CR><LF>.<CR><LF>'], then: 'message' }),
  RSET: () => ({ lines: ['250 2.0.0 Ok'] }),
  QUIT: () => ({ lines: ['221 2.0.0 Bye'], then: 'end' }),
}));

// The two lines of AUTH LOGIN, then the message until the line of one dot.
const MODES = {
  'login-user': (options, session, line) => { session.user = b64(line); return { lines: [asks('Password:')], then: 'login-pass' }; },
  'login-pass': (options, session, line) => { session.pass = b64(line); return { lines: [signedIn(options, session)], then: 'command' }; },
  message: (options, session, line) => {
    if (line !== '.') { session.body.push(line); return { lines: [] }; }
    session.message = session.body.join('\r\n');
    if (options.closeAt === 'message') return { lines: [], then: 'drop' };
    return { lines: [`250 2.0.0 Ok: queued as STANDIN${session.to.length}`], then: 'command' };
  },
  command: (options, session, line) => {
    const word = line.split(' ')[0].toUpperCase();
    if (options.closeAt === word) return { lines: [], then: 'drop' };
    const answer = COMMANDS.get(word);
    if (typeof answer === 'function') return answer(options, session, line);
    return { lines: ['502 5.5.2 Command not recognised'] };
  },
};

function serve(options, socket, session, sockets) {
  let mode = 'command';
  let pending = '';
  let stream = socket;
  const say = lines => { if (lines.length) stream.write(`${lines.join('\r\n')}\r\n`); };
  const listen = (to) => {
    stream = to;
    sockets.add(to);
    to.on('error', () => {});
    to.on('data', (chunk) => {
      pending += chunk.toString('utf8');
      for (let at = pending.indexOf('\r\n'); at !== -1; at = pending.indexOf('\r\n')) {
        const line = pending.slice(0, at);
        pending = pending.slice(at + 2);
        if (mode !== 'message') session.wire.push(line);
        const { lines, then } = MODES[mode](options, session, line);
        say(lines);
        if (then === 'drop') return socket.destroy();
        if (then === 'end') return stream.end();
        if (then === 'tls') return startTls();
        if (then) mode = then;
      }
    });
  };
  function startTls() {
    socket.removeAllListeners('data');
    pending = '';
    session.tls = true;
    session.wire.push('(TLS starts)');
    listen(new tls.TLSSocket(socket, { isServer: true, secureContext: tls.createSecureContext(options.starttls) }));
  }
  listen(socket);
  say([`220 ${NAME} ESMTP stand-in`]);
}

function smtpStandIn(options = {}) {
  const sessions = [];
  const sockets = new Set();
  const onConnection = (socket) => {
    const session = { wire: [], user: null, pass: null, from: null, to: [], body: [], message: null, tls: Boolean(options.tlsFirst) };
    sessions.push(session);
    if (options.closeAt === 'connect') return socket.destroy();
    return serve(options, socket, session, sockets);
  };
  // A client that starts no TLS is waited for two seconds, then its
  // connection is closed: a test of a setting read wrong fails then, not at
  // its time limit.
  const server = options.tlsFirst
    ? tls.createServer({ ...options.tlsFirst, handshakeTimeout: 2000 }, onConnection)
    : net.createServer(onConnection);
  server.on('connection', socket => sockets.add(socket));
  server.on('tlsClientError', (_err, socket) => socket.destroy());
  const close = () => new Promise((resolve) => {
    for (const socket of sockets) socket.destroy();
    server.close(() => resolve());
  });
  const address = options.address || LOOPBACK;
  return new Promise((resolve, reject) => {
    // The stand-in is reached from this machine only, whatever it is asked.
    if (!isLoopback(address)) { reject(new Error(`the stand-in mail server listens on a loopback address only, not on ${address}`)); return; }
    server.once('error', reject);
    server.listen(options.port || 0, address, () => resolve({ port: server.address().port, address, sessions, close }));
  });
}

module.exports = { smtpStandIn, NAME };
