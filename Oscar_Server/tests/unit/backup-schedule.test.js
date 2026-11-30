// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The backup timer runs an installed copy, not the checkout's file (#1510).
 *
 * oscar-backup-schedule.sh copies oscar-backup.sh and oscar-backup-status.sh
 * outside the checkout, owned by root, and points the systemd unit at the
 * copy: a checkout that moves to a release never changes what the timer
 * runs. The script is run here with a sudo, a systemctl and an install of the
 * test's own (bash; OSCAR_TEST_BASH=1 runs it on Windows under Git Bash).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPTS = path.resolve(__dirname, '../../../OSCAR_Deploy/scripts');
const SCHEDULE_SH = path.join(SCRIPTS, 'oscar-backup-schedule.sh');
const text = fs.readFileSync(SCHEDULE_SH, 'utf8');

const hasBash = (process.platform !== 'win32' || process.env.OSCAR_TEST_BASH === '1')
  && spawnSync('bash', ['-c', 'command -v cmp && command -v tee'], { encoding: 'utf8' }).status === 0;
const bashTest = hasBash ? test : test.skip;

describe('oscar-backup-schedule.sh, as written', () => {
  test('the unit names the installed copy, and the copies are made as root\'s files', () => {
    expect(text).toMatch(/^ExecStart=\$INSTALLED_SH$/m);
    expect(text).not.toMatch(/^ExecStart=\$BACKUP_SH$/m);
    expect(text).toContain('INSTALL_DIR="${OSCAR_BACKUP_INSTALL_DIR:-/usr/local/lib/oscar-backup}"');
    expect(text).toContain('$SUDO install -d -m 0755 -o root -g root "$INSTALL_DIR"');
    expect(text).toContain('$SUDO install -m 0755 -o root -g root "$BACKUP_SH" "$INSTALLED_SH"');
    expect(text).toContain('$SUDO install -m 0755 -o root -g root "$SCRIPT_DIR/oscar-backup-status.sh" "$INSTALL_DIR/oscar-backup-status.sh"');
  });

  test('the backup still finds its status script beside itself, so the two copies go together', () => {
    const backup = fs.readFileSync(path.join(SCRIPTS, 'oscar-backup.sh'), 'utf8');
    expect(backup).toContain('STATUS_SH="$(cd "$(dirname "$0")" && pwd)/oscar-backup-status.sh"');
  });
});

describe('oscar-backup-schedule.sh, run', () => {
  const made = [];
  afterAll(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

  function place() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-backup-schedule-'));
    made.push(root);
    const bin = path.join(root, 'bin');
    const dirs = { root, bin, lib: path.join(root, 'lib'), systemd: path.join(root, 'systemd'), home: path.join(root, 'home'), data: path.join(root, 'data') };
    for (const dir of [bin, dirs.systemd, dirs.home, dirs.data]) fs.mkdirSync(dir);
    const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    stub('sudo', 'exec "$@"');
    stub('systemctl', 'printf \'%s\\n\' "$*" >> "$STUB_DIR/systemctl.log"; exit 0');
    // install, without the owner it cannot give here: the folder made, the file copied.
    stub('install', [
      'printf \'%s\\n\' "$*" >> "$STUB_DIR/install.log"',
      'if [ "$1" = -d ]; then mkdir -p "${!#}"; exit 0; fi',
      'n=$#; src="${@:n-1:1}"; dst="${!#}"',
      'cp "$src" "$dst"',
    ].join('\n'));
    return dirs;
  }

  function run(dirs, action) {
    const r = spawnSync('bash', [SCHEDULE_SH, action], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dirs.bin}${path.delimiter}${process.env.PATH}`,
        HOME: dirs.home,
        STUB_DIR: dirs.root,
        OSCAR_BACKUP_INSTALL_DIR: dirs.lib,
        OSCAR_SYSTEMD_DIR: dirs.systemd,
        OSCAR_DATA_DIR: dirs.data,
        OSCAR_BACKUP_USER: 'oscar',
      },
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  }
  const log = (dirs, name) => (fs.existsSync(path.join(dirs.root, name)) ? fs.readFileSync(path.join(dirs.root, name), 'utf8').trim().split('\n') : []);
  const unitOf = (dirs) => fs.readFileSync(path.join(dirs.systemd, 'oscar-backup.service'), 'utf8');

  bashTest('weekly: the two scripts are copied, and the timer runs the copy, never the checkout\'s file', () => {
    const dirs = place();
    const r = run(dirs, 'weekly');
    expect(r.code).toBe(0);
    const installed = `${dirs.lib}/oscar-backup.sh`;
    expect(unitOf(dirs)).toContain(`ExecStart=${installed}\n`);
    expect(unitOf(dirs)).not.toContain('OSCAR_Deploy');
    expect(unitOf(dirs)).toContain('User=oscar\n');
    for (const name of ['oscar-backup.sh', 'oscar-backup-status.sh']) {
      expect(fs.readFileSync(path.join(dirs.lib, name), 'utf8')).toBe(fs.readFileSync(path.join(SCRIPTS, name), 'utf8'));
    }
    const installs = log(dirs, 'install.log');
    expect(installs).toHaveLength(3);
    expect(installs[0]).toBe(`-d -m 0755 -o root -g root ${dirs.lib}`);
    for (const line of installs.slice(1)) expect(line.startsWith('-m 0755 -o root -g root ')).toBe(true);
    expect(fs.readFileSync(path.join(dirs.systemd, 'oscar-backup.timer'), 'utf8')).toContain('OnCalendar=Mon *-*-* 02:30:00');
    expect(log(dirs, 'systemctl.log')).toContain('enable --now oscar-backup.timer');
    expect(r.out).toContain(`runs ${installed} as oscar`);
  });

  bashTest('status says when the checkout\'s file is no longer the installed one', () => {
    const dirs = place();
    expect(run(dirs, 'monthly').code).toBe(0);
    expect(run(dirs, 'status').out).not.toContain('NOTE:');
    fs.appendFileSync(path.join(dirs.lib, 'oscar-backup.sh'), '\n# an older copy\n');
    const r = run(dirs, 'status');
    expect(r.code).toBe(0);
    expect(r.out).toContain(`the timer runs: ${dirs.lib}/oscar-backup.sh`);
    expect(r.out).toContain('oscar-backup.sh differs from the installed');
    expect(r.out).not.toContain('oscar-backup-status.sh differs');
  });

  bashTest('status names a timer that still runs the checkout\'s file, as one installed before did', () => {
    const dirs = place();
    fs.writeFileSync(path.join(dirs.systemd, 'oscar-backup.service'), '[Service]\nType=oneshot\nExecStart=/opt/OSCAR/OSCAR_Deploy/scripts/oscar-backup.sh\n');
    const r = run(dirs, 'status');
    expect(r.code).toBe(0);
    expect(r.out).toContain('the timer runs: /opt/OSCAR/OSCAR_Deploy/scripts/oscar-backup.sh');
    expect(r.out).toContain('that is not the installed copy');
  });

  bashTest('on-demand removes the timer and the copies', () => {
    const dirs = place();
    expect(run(dirs, 'daily').code).toBe(0);
    const r = run(dirs, 'on-demand');
    expect(r.code).toBe(0);
    expect(fs.existsSync(path.join(dirs.systemd, 'oscar-backup.service'))).toBe(false);
    expect(fs.existsSync(path.join(dirs.systemd, 'oscar-backup.timer'))).toBe(false);
    expect(fs.existsSync(dirs.lib)).toBe(false);
  });

  bashTest('a word that is no frequency installs nothing', () => {
    const dirs = place();
    const r = run(dirs, 'hourly');
    expect(r.code).toBe(2);
    expect(log(dirs, 'install.log')).toEqual([]);
    expect(fs.existsSync(path.join(dirs.systemd, 'oscar-backup.service'))).toBe(false);
  });
});
