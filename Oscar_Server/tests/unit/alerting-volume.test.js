// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * alerting-volume.test.js — #1649: on a Docker host the server writes
 * Alertmanager's file on a volume the two containers share, and that volume
 * is the server's to write whichever container Docker creates first.
 *
 * Four things hold it, and this file keeps them together:
 *  - the server image owns /etc/oscar-managed (a new, empty volume takes the
 *    owner of the folder it is first mounted on);
 *  - the compose file mounts the volume there for the server, and read-only
 *    with `nocopy` for Alertmanager, so that Alertmanager's image never puts
 *    its own files, owned by its own user, in a new volume;
 *  - the Server Admin Guide gives the one step of an installation made
 *    earlier, and the page and the server's error name that section;
 *  - ci/alerting-volume.sh tries it all on a real Docker (no Docker runs
 *    here), started by smoke.sh from the step of ci-kubernetes.yml that runs
 *    the VPS's compose file.
 */

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replaceAll('\r\n', '\n');

const metrics = yaml.load(read('OSCAR_Deploy/docker-compose.metrics.yml'));
const base = yaml.load(read('OSCAR_Deploy/docker-compose.yml'));
const dockerfile = read('Oscar_Server/Dockerfile');
const guide = read('Documentation/Server_Operations/OSCAR - Server Admin Guide.md');
const script = read('OSCAR_Deploy/kubernetes/ci/alerting-volume.sh');
const smoke = read('OSCAR_Deploy/kubernetes/ci/smoke.sh');

const FOLDER = '/etc/oscar-managed';
const FILE = `${FOLDER}/alertmanager.yml`;
// A mount, whichever way the compose file writes it.
const mountOf = (volume) => (typeof volume === 'string'
  ? { type: 'volume', source: volume.split(':')[0], target: volume.split(':')[1], options: volume.split(':')[2] || '' }
  : volume);
const sharedMount = (service) => service.volumes.map(mountOf).filter((m) => m.source === 'alertmanager-config');
// Every part is in the text, each after the one before (a part that is
// missing must fail, not compare as "before everything").
function expectInOrder(text, parts) {
  let from = 0;
  for (const part of parts) {
    const found = text.indexOf(part, from);
    expect([part, found > -1]).toEqual([part, true]);
    from = found + part.length;
  }
}

describe('the compose file: one volume, written by the server, read by Alertmanager', () => {
  const alertmanager = metrics.services.alertmanager;

  test('the server mounts it read-write on the folder its image owns, and is told the file there', () => {
    expect(sharedMount(metrics.services.oscar)).toEqual([{ type: 'volume', source: 'alertmanager-config', target: FOLDER, options: '' }]);
    expect(metrics.services.oscar.environment.ALERTMANAGER_CONFIG_PATH).toBe(FILE);
    expect(Object.keys(metrics.volumes)).toContain('alertmanager-config');
    // The module's own default is the same file.
    const source = read('Oscar_Server/src/utils/alertmanagerConfig.js');
    expect(source).toContain(`process.env.ALERTMANAGER_CONFIG_PATH || '${FILE}'`);
  });

  test('Alertmanager mounts it read-only, and nothing of its image is copied into it', () => {
    expect(sharedMount(alertmanager)).toEqual([{
      type: 'volume', source: 'alertmanager-config', target: '/etc/alertmanager', read_only: true, volume: { nocopy: true },
    }]);
  });

  test('Alertmanager reads the file the server writes, and keeps its own storage elsewhere', () => {
    expect(alertmanager.command).toContain('--config.file=/etc/alertmanager/alertmanager.yml');
    expect(path.posix.basename(FILE)).toBe('alertmanager.yml');
    expect(alertmanager.command).toContain('--storage.path=/alertmanager');
    expect(alertmanager.volumes).toContain('alertmanager-data:/alertmanager');
  });

  test('Alertmanager starts again by itself: created before the file is written, it ends until it is there', () => {
    expect(alertmanager.restart).toBe('unless-stopped');
    // Not held back by the server's health: it must come up when the server does not.
    expect(alertmanager.depends_on).toBeUndefined();
  });

  test('the server\'s root is read-only: the volume is its one place to write that file', () => {
    expect(base.services.oscar.read_only).toBe(true);
    expect(base.services.oscar.cap_drop).toEqual(['ALL']);
  });
});

describe('the server\'s start', () => {
  test('it writes the file only with the shared volume, through seedAtStart, and waits for nothing', () => {
    const server = read('Oscar_Server/src/server.js');
    const listen = server.slice(server.indexOf('httpServers.push(app.listen(PORT'), server.indexOf('// The internal port (#1130)'));
    expect(listen.length).toBeGreaterThan(200);
    expect(listen).toMatch(/if \(process\.env\.ALERTMANAGER_CONFIG_PATH\) \{\n\s+void require\('\.\/utils\/alertmanagerConfig'\)\.seedAtStart\(log\);\n\s+\}/);
    expect(listen).not.toContain('applyConfig');
    expect(listen).not.toContain('await ');
  });
});

describe('the server image owns the folder a new volume is first mounted on', () => {
  const lines = dockerfile.split('\n').map((l) => l.trim());
  const at = (start) => lines.findIndex((l) => l.startsWith(start));

  test('the folder is made, given to the server\'s user and to group 0, read by the others, before USER', () => {
    const made = at(`RUN mkdir -p ${FOLDER}`);
    const owned = at('chown -R node:node ');
    const group = at('chgrp -R 0 ');
    const rights = at('chmod -R g=u ');
    const others = at(`chmod o=rx ${FOLDER}`);
    const user = at('USER 1000');
    expect(made).toBeGreaterThan(-1);
    for (const line of [owned, group, rights]) {
      expect(line).toBeGreaterThan(made);
      expect(lines[line].split(/\s+/)).toContain(FOLDER);
    }
    expect(others).toBeGreaterThan(rights);
    expect(user).toBeGreaterThan(others);
  });

  test('the CI script expects exactly that owner and those rights in the volume', () => {
    // node is uid 1000; group 0 with the owner's rights; the others read and enter.
    expect(script).toContain('[ "$seen" = "1000:0 775" ]');
    expect(script).toContain(`in_server stat -c '%u:%g %a' "$folder"`);
  });
});

describe('the Server Admin Guide: no step for a new installation, one for an earlier one', () => {
  const section = (number) => {
    const start = guide.indexOf(`### ${number} `);
    const next = guide.slice(start + 5).search(/\n#{2,3} /);
    return start === -1 ? '' : guide.slice(start, next === -1 ? guide.length : start + 5 + next);
  };
  const INSPECT = `--format '{{range .Mounts}}{{if eq .Destination "${FOLDER}"}}{{.Source}}{{end}}{{end}}'`;
  const CHOWN = 'sudo chown 1000:65534 "$DIR" "$DIR/alertmanager.yml"';

  test('14.3 says a new installation needs no step, and where the state is read', () => {
    const setup = section('14.3');
    expect(setup).toContain('A new installation needs no step on the machine for that file');
    expect(setup).toContain('never replaced by the one that sends nothing');
    expect(setup).toContain('Read the line at the top of the **Alerting** section');
    expect(setup).toContain('14.7');
  });

  test('14.7 gives the step: the volume\'s folder and its file to uid 1000, group 65534, then Apply', () => {
    const step = section('14.7');
    expect(step.length).toBeGreaterThan(1500);
    expect(step).toContain(`DIR=$(sudo docker inspect oscar ${INSPECT})`);
    expect(step).toContain(CHOWN);
    expect(step.indexOf(CHOWN)).toBeGreaterThan(step.indexOf('docker inspect oscar'));
    expect(step.indexOf('click **Apply alerting config**')).toBeGreaterThan(step.indexOf(CHOWN));
  });

  test('14.7 says how to check: the state line, then the test alert of 14.4', () => {
    const step = section('14.7');
    const check = step.slice(step.indexOf('**Check:**'));
    expect(check).toContain('The file Alertmanager\nreads is the one OSCAR wrote from these settings');
    expect(check).toContain('test alert of 14.4');
    expect(section('14.4')).toContain('"alertname": "OscarTestAlert"');
  });

  test('the troubleshooting entry of a refused write quotes the server\'s own words and names the step', () => {
    const entry = section('9.10');
    expect(entry).toContain(`Could not write ${FILE}: EACCES: permission denied`);
    expect(entry).toContain('section 14.7');
    const source = read('Oscar_Server/src/utils/alertmanagerConfig.js');
    expect(source).toContain('Could not write ${out.configPath}: ${err.message}.');
    expect(source).toContain('(Server Admin Guide, section 14.7)');
  });

  test('every line the page can show is in 14.7\'s table, and the sections the page names exist', () => {
    const page = read('Oscar_Server/public/js/admin.js');
    const note = page.slice(page.indexOf('function alertingFileNote('), page.indexOf('function alertingFileHtml('));
    const titles = [...note.matchAll(/(?:recipients|silent|not_oscars|missing|unreadable|not_shared): \{ warn: (?:true|false), html: '<strong>([^<]+)<\/strong>/g)].map((m) => m[1]);
    expect(titles).toHaveLength(6);
    const table = section('14.7');
    for (const title of titles) expect([title, table.includes(`*${title}*`)]).toEqual([title, true]);
    expect(note).toContain('section 14.4');
    expect(note).toContain('section 14.7');
    expect(section('14.4')).not.toBe('');
    expect(table).toContain('***The server\'s user cannot write it***');
    expect(table).toContain('***The last write or reload failed***');
  });

  test('the CI script runs the guide\'s own step, on its own container', () => {
    expect(script).toContain(`DIR=$(docker inspect "$server" ${INSPECT})`);
    expect(script).toContain(CHOWN);
    // Before the step the write is refused and said; after it, Apply goes through.
    expectInOrder(script, [
      'step "3. a volume that holds Alertmanager\'s own file',
      '[ "$(file_state)" = "not_oscars false" ]',
      'grep -qF "Could not write $config_path" "$work/server.log"',
      '[ "$(apply)" != ok ]',
      CHOWN,
      '[ "$(apply)" = ok ] || fail "after the guide\'s step',
      '[ "$(file_state)" = "recipients true" ]',
    ]);
  });
});

describe('the check on a real Docker (ci/alerting-volume.sh)', () => {
  test('it reads the mounts, the image and the command from the compose files themselves', () => {
    expect(script).toContain('-f docker-compose.yml -f docker-compose.metrics.yml config --format json');
    expect(script).toContain('select(.type == "volume" and .source == "alertmanager-config")');
    expect(script).toContain('(if .read_only == true then ",readonly" else "" end)');
    expect(script).toContain('(if .volume.nocopy == true then ",volume-nocopy" else "" end)');
    for (const value of ['.services.alertmanager.image', '.services.alertmanager.restart', '.services.alertmanager.command[]',
      '.services.oscar.environment.ALERTMANAGER_CONFIG_PATH', '.services.oscar.environment.ALERTMANAGER_RELOAD_URL']) {
      expect([value, script.includes(`pick '${value}'`)]).toEqual([value, true]);
    }
    // The answer of `config` holds the values of .env: removed once read, never shown.
    expect(script).toContain('rm -f "$work/compose.json"');
    expect(script).not.toMatch(/cat "\$work\/compose\.json"/);
  });

  test('both orders on a new volume, then a volume of an earlier installation', () => {
    const first = script.indexOf('step "1. a new volume, the server first');
    const second = script.indexOf('step "2. a new volume, Alertmanager first');
    const third = script.indexOf('step "3. a volume that holds Alertmanager\'s own file');
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
    expect(third).toBeGreaterThan(second);
    const one = script.slice(first, second);
    const two = script.slice(second, third);
    // 1: the server, which writes, then Alertmanager, which starts on the file.
    expectInOrder(one, [
      'start_server "$prefix-1"',
      'written_by_server',
      'start_alertmanager "$am" "$prefix-1" "$am_mount"',
      'wait_ready "$am" 60',
      'loaded "$am" "$work/loaded"',
      'read_only_for_alertmanager',
    ]);
    // 2: Alertmanager, nothing of its image copied into the volume, then the
    // server, which writes; Alertmanager then starts by itself.
    expectInOrder(two, [
      'start_alertmanager "$am" "$prefix-2" "$am_mount"',
      'seen=$(entries "$prefix-2")',
      '[ "$seen" = 0 ]',
      'start_server "$prefix-2"',
      'written_by_server',
      'wait_ready "$am" 180',
      'loaded "$am" "$work/loaded"',
      'read_only_for_alertmanager',
    ]);
    // The volume of each case is a new one, made by the first container on it.
    expect(script).not.toContain('docker volume create');
  });

  test('the state it reads is the one Server Config shows, by the server\'s own code', () => {
    expect(script).toContain("require('/app/src/utils/alertmanagerConfig').alertingFile()");
    expect(script).toContain("require('/app/src/utils/alertmanagerConfig').applyConfig()");
    const am = require('../../src/utils/alertmanagerConfig');
    expect(typeof am.alertingFile).toBe('function');
    expect(typeof am.applyConfig).toBe('function');
    // The two marks it looks for in the file are the module's.
    expect(script).toContain(`grep -q '^${am.OSCAR_MARK}'`);
    expect(script).toContain(`grep -q '^${am.SILENT_MARK}'`);
  });

  test('the server it starts is the compose file\'s: read-only, no capability, the same variables', () => {
    for (const flag of ['--read-only', '--cap-drop ALL', '--security-opt no-new-privileges:true', '--tmpfs /tmp:']) {
      expect([flag, script.includes(flag)]).toEqual([flag, true]);
    }
    const environment = base.services.oscar.environment;
    for (const name of ['BRU_CMD', 'COLLECTION_PATH', 'COMPATIBILITY_FILE', 'HOME']) {
      expect([name, script.includes(`-e ${name}=${environment[name]}`)]).toEqual([name, true]);
    }
  });

  test('smoke.sh starts it on a Docker host only, with the image of the server it has just driven', () => {
    const call = smoke.slice(smoke.indexOf('# #1649, on a Docker host only'));
    expect(call).toContain('if [ -n "${OSCAR_CONTAINER:-}" ]; then');
    expect(call).toContain('OSCAR_SERVER_IMAGE=$(docker inspect "$OSCAR_CONTAINER" --format \'{{.Config.Image}}\')');
    expect(call).toContain('bash "$(dirname "$0")/alerting-volume.sh"');
    expect(script).toContain(': "${OSCAR_SERVER_IMAGE:?}"');
  });

  test('a step of ci-kubernetes.yml runs smoke.sh on the VPS\'s compose file, with its .env in place', () => {
    const workflow = read('.github/workflows/ci-kubernetes.yml');
    const step = workflow.slice(workflow.indexOf('- name: The VPS\'s compose file, read-only, runs a scenario (#1446)'));
    const run = step.slice(0, step.indexOf('\n      - name: ', 10));
    expect(run).toContain('cd OSCAR_Deploy');
    expect(run).toContain('cp .env.example .env');
    expect(run).toMatch(/OSCAR_CONTAINER=oscar [^\n]*kubernetes\/ci\/smoke\.sh/);
    // Both the image and the compose files are among what starts the workflow.
    for (const watched of ["'Oscar_Server/Dockerfile'", "'OSCAR_Deploy/docker-compose*.yml'", "'OSCAR_Deploy/kubernetes/**'"]) {
      expect([watched, workflow.includes(`- ${watched}`)]).toEqual([watched, true]);
    }
  });
});
