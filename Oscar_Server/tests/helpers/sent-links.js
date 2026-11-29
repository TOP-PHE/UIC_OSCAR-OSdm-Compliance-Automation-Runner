// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The links OSCAR sends by e-mail, as a test reads them (#1477).
 *
 * The database keeps a link's token as its SHA-256 (utils/linkTokens.js): a
 * test can no longer read a token there and build the link. It reads the
 * link where the server hands it to the mailer, which is also what its owner
 * receives: the first sign-in link (AccessRequests.noticeActivated) and the
 * password reset link (mailer.sendPasswordResetEmail, as the server's own
 * helpers call it).
 *
 * const links = watchSentLinks();        // in beforeAll
 * links.tokenFor('ada@example.org');     // the token of the last link sent there
 * links.restore();                       // in afterAll
 */

const AccessRequests = require('../../src/utils/accessRequests');
const mailer = require('../../src/utils/mailer');

function watchSentLinks() {
  const byAddress = new Map();
  const keep = (to, url) => {
    if (to && url) byAddress.set(String(to).toLowerCase(), String(url));
  };
  const real = { activated: AccessRequests.noticeActivated, reset: mailer.sendPasswordResetEmail };
  const spies = [
    jest.spyOn(AccessRequests, 'noticeActivated').mockImplementation((user, companyName, url) => {
      keep(user?.email, url);
      return real.activated(user, companyName, url);
    }),
    jest.spyOn(mailer, 'sendPasswordResetEmail').mockImplementation((mail) => {
      keep(mail?.to, mail?.resetUrl);
      return real.reset(mail);
    }),
  ];
  const urlFor = (email) => byAddress.get(String(email).toLowerCase());
  return {
    urlFor,
    tokenFor: (email) => {
      const url = urlFor(email);
      return url ? new URL(url).searchParams.get('token') : undefined;
    },
    restore: () => { for (const spy of spies) spy.mockRestore(); },
  };
}

module.exports = { watchSentLinks };
