// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * envFile.js — what a run's Bruno environment file says
 *
 * Each run gets an environment file of its own: the provider's endpoint, the
 * data file's address, the schema's, the scenario to run. serverUrls() says
 * where Bruno reaches this server (data file, schema, token refresh), and
 * buildEnvYml() writes the file's text. Every value goes through
 * yamlQuoted(), and every variable is the two lines of envVar(): nothing is
 * pasted into that file as it came. The file carries no credential.
 *
 * It was part of runner.js until #1728 and moved as it was. The runner's
 * stage that writes the file (writeEnvironment()) adds the run's own
 * variables with envVar(), whose name is always a literal: of this file or
 * of that stage.
 */

const net = require('node:net');
const { isolationMode } = require('./launcher');
// The runner's own logger name, as before the move: the one line this file
// writes (schemaUrlFor()) is found in the log where it was.
const log = require('../utils/logger').child({ module: 'runner' });

// v1.11.115: default to the schema OSCAR serves itself (loopback — Bruno
// runs inside the same container as the server). Previously an unset
// JSON_SCHEMA_URL produced an empty json_schema env var and every run
// failed datafile validation with "Missing env var json_schema". The
// loopback route exists since v1.11.112 and always matches the running
// collection, so it is the correct out-of-the-box value.
// Where Bruno reaches this server (data file, schema, token refresh): the
// loopback, as Bruno runs on this machine; with RUN_ISOLATION=isolated and
// RUN_SERVER_URL set, the server's address on the runner agent's network.
function withoutTrailingSlashes(url) {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end--;
  return url.slice(0, end);
}
// Whether an address names this machine (localhost, 127.0.0.0/8, ::1).
function onLoopback(url) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]'
    || (host.startsWith('127.') && net.isIPv4(host));
}
// JSON_SCHEMA_URL on the loopback (the value the deployment files gave
// until 1.11.523) names the machine Bruno runs on. Once Bruno runs on the
// runner agent or in a run pod (RUN_SERVER_URL set), nothing answers there:
// every run logged "Error loading the schema: connect ECONNREFUSED
// 127.0.0.1:3001" and the data file went unchecked. Such an address is
// replaced by this server's on RUN_SERVER_URL; any other (a schema hosted
// elsewhere) is kept. Said once in the server's log.
let loopbackSchemaWarned = false;
function schemaUrlFor(isolatedBase, loopback) {
  const configured = process.env.JSON_SCHEMA_URL;
  const own = `${loopback}/json_validator/datafile.schema.json`;
  if (!configured) return own;
  if (!isolatedBase || !onLoopback(configured)) return configured;
  if (!loopbackSchemaWarned) {
    loopbackSchemaWarned = true;
    log.warn({ configured, used: own },
      'JSON_SCHEMA_URL names the loopback, which is not where runs reach this server: using RUN_SERVER_URL instead (remove JSON_SCHEMA_URL from the settings)');
  }
  return own;
}
function serverUrls() {
  const port = process.env.PORT || 3001;
  const isolatedBase = ['isolated', 'pod'].includes(isolationMode()) && process.env.RUN_SERVER_URL
    ? withoutTrailingSlashes(process.env.RUN_SERVER_URL) : '';
  const loopback = isolatedBase || `http://127.0.0.1:${port}`;
  return {
    data: isolatedBase || `http://localhost:${port}`,
    loopback,
    schema: schemaUrlFor(isolatedBase, loopback),
  };
}

// ── One way to write a value into the Bruno environment file (tracker NEW-02) ─
// The file is YAML, and a value used to be pasted between two double quotes as
// it came. A scenario code is free text a tester stores: one holding a quote
// and a line break closed its scalar and added variables of its own, a second
// api_base among them. Bruno uses the last one, so the run's requests, token
// included, went to an address the tester chose — and the run may be a
// colleague's, or the Test Manager's "run all".
//
// Every value now goes through yamlQuoted(). It writes a YAML double-quoted
// scalar on one line that holds printable ASCII only: JSON.stringify escapes
// the quote, the backslash and the control characters, and everything from DEL
// upwards is written as \uXXXX (some YAML parsers treat U+0085, U+2028 and
// U+2029 as line breaks). Each escape it uses is valid in YAML and reads back
// as the same character, so the value Bruno sees is exactly the one given. A
// value with nothing to escape is written byte for byte as before.
function yamlQuoted(value) {
  return JSON.stringify(String(value))
    .replaceAll(/[\u007f-\uffff]/g, (c) => String.raw`\u` + c.codePointAt(0).toString(16).padStart(4, '0'));
}

// The two lines of one variable. `name` is always a literal of this file.
function envVar(name, value) {
  return [`  - name: ${name}`, `    value: ${yamlQuoted(value)}`];
}

// ── Generate Bruno environment .yml ──────────────────────────────────────────
// IMPORTANT: Do NOT use "secret: true" for any variable here.
// Bruno CLI does not read "value" from secret-flagged entries in .yml files —
// it expects secret values to be stored in a separate encrypted secrets store.
// Since this env file is ephemeral (deleted immediately after the run), there
// is no security risk in writing credentials as plain variables.
function buildEnvYml(envName, apiBase, requestor, datafileUrl, scenarioOverride, extraHeaders, traceSettings) {
  // #306: this file deliberately carries NO credentials. The access token,
  // Ocp-Apim-Subscription-Key and oauth_extra travel via the Bruno child
  // process's environment (OSCAR_* vars set at spawn time in executeRun) and
  // are seeded into Bruno's runtime vars by the collection's before-request
  // hook (opencollection.yml, bru.getProcessEnv) — so no secret ever touches
  // disk, even if the worker dies between the env-file write and cleanup.
  const lines = [
    `name: ${yamlQuoted(envName)}`,
    `variables:`,
    ...envVar('api_base', apiBase),
    ...envVar('library_base', './library-bruno/'),
    ...envVar('data_base', datafileUrl),
    ...envVar('json_schema', serverUrls().schema),
    ...envVar('scenariosToRunIndex', '0'),
  ];
  if (requestor) {
    lines.push(...envVar('requestor', requestor));
  }
  if (scenarioOverride) {
    lines.push(...envVar('scenario_override', scenarioOverride));
  }
  if (Array.isArray(extraHeaders) && extraHeaders.length > 0) {
    // Issue #426 — company-wide dedicated headers. Passed through as a JSON
    // string for the collection's before-request hook to parse + inject (the
    // hook resolves any {{var}} templates in the values).
    lines.push(...envVar('__extraHeaders', JSON.stringify(extraHeaders)));
  }
  if (traceSettings) {
    // #1070: the Test Framework's W3C trace context, its tracestate template
    // already parsed (runSettingsOf): Bruno would fill in a "{{" itself.
    lines.push(...envVar('__traceContext', JSON.stringify(traceSettings)));
  }
  return lines.join('\n') + '\n';
}

module.exports = { serverUrls, yamlQuoted, envVar, buildEnvYml };
